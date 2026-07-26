// Apex — hermetic API-error drill. A `<synthetic>` assistant message is the
// CLI's way of surfacing an upstream failure (server_error / overloaded) AFTER
// its own retries are exhausted. Apex used to render its "API Error: 500…" text
// as a normal assistant bubble — so a transient overload (the 2026-07-20 storm)
// looked like a real, permanent answer with no way back but retyping. This drill
// pins the honest contract: the LIVE lane emits a distinct `apiError` event (not
// a `text` bubble), a result carries its api status, and the BACKFILL lane drops
// stale synthetic errors so a reopened chat never resurrects a long-gone blip.
'use strict';

const assert = require('assert');
const { routeEvt } = require('../main/engine/seatHost');
const { parseBackfill } = require('../main/engine/transcripts');

let pass = 0;
const total = 6;
function gate(name, fn) {
  try { fn(); console.log('PASS  ' + name); pass++; }
  catch (e) { console.log('FAIL  ' + name + '\n  ' + e.message); process.exitCode = 1; }
}

// routeEvt(evt, post, log, learnWindow) — collect what it posts to the view.
function collect(evt) {
  const out = [];
  routeEvt(evt, (m) => out.push(m), () => {}, () => {});
  return out;
}

// The real shape from a live seat log (2026-07-20 00:01): a synthetic assistant
// message whose only content is the API-error text, with a top-level `error`.
const SYNTH_ERR = {
  type: 'assistant',
  error: 'server_error',
  message: {
    model: '<synthetic>',
    role: 'assistant',
    content: [{ type: 'text',
      text: 'API Error: 500 Internal server error. This is a server-side issue, ' +
            'usually temporary — try again in a moment. If it persists, check status.claude.com.' }],
    usage: { input_tokens: 0, output_tokens: 0 },
  },
};

gate('a synthetic API-error message becomes an apiError event, never a text bubble', () => {
  const out = collect(SYNTH_ERR);
  assert.ok(out.some((m) => m.type === 'apiError'), 'must emit apiError');
  assert.ok(!out.some((m) => m.type === 'text'), 'must NOT emit a text bubble for it');
  const ae = out.find((m) => m.type === 'apiError');
  assert.ok(/500/.test(ae.text), 'carries the error text for the banner');
  assert.strictEqual(ae.reason, 'server_error', 'carries the machine reason');
});

gate('a synthetic error emits no tool/artifact/context noise', () => {
  const out = collect(SYNTH_ERR);
  for (const t of ['tool', 'artifactCandidate', 'context', 'block', 'delta'])
    assert.ok(!out.some((m) => m.type === t), `no ${t} from a status message`);
});

gate('a REAL assistant text turn is unaffected (still a text bubble)', () => {
  const out = collect({
    type: 'assistant',
    message: { model: 'claude-opus-4-8', role: 'assistant',
      content: [{ type: 'text', text: 'Here is the answer.' }],
      usage: { input_tokens: 10 } },
  });
  assert.ok(out.some((m) => m.type === 'text' && m.text === 'Here is the answer.'),
    'genuine replies must still render');
  assert.ok(!out.some((m) => m.type === 'apiError'), 'a real turn is never an apiError');
});

gate('a failed result carries the api status; a good one reports zero', () => {
  const bad = collect({ type: 'result', is_error: true, api_error_status: 500, modelUsage: {} });
  const br = bad.find((m) => m.type === 'result');
  assert.strictEqual(br.ok, false, 'errored result is not ok');
  assert.strictEqual(br.apiErrorStatus, 500, 'status rides the result');
  const good = collect({ type: 'result', is_error: false, api_error_status: null, modelUsage: {} });
  const gr = good.find((m) => m.type === 'result');
  assert.strictEqual(gr.ok, true, 'clean result is ok');
  assert.strictEqual(gr.apiErrorStatus, 0, 'no status on a clean turn');
});

gate('backfill DROPS a stale synthetic error line (no resurrected bubble on reopen)', () => {
  const jsonl = [
    JSON.stringify({ type: 'user', message: { content: 'when I open studio it is cut off' } }),
    JSON.stringify({ type: 'assistant', message: { model: '<synthetic>',
      content: [{ type: 'text', text: 'API Error: 500 Internal server error. Try again in a moment.' }] } }),
    JSON.stringify({ type: 'assistant', message: { model: 'claude-opus-4-8',
      content: [{ type: 'text', text: 'Fixed it — the pane now fits.' }] } }),
  ].join('\n');
  const msgs = parseBackfill(jsonl);
  assert.ok(!msgs.some((m) => /API Error/.test(m.text || '')), 'stale synthetic error must be dropped');
  assert.ok(msgs.some((m) => m.type === 'user'), 'the real user turn survives');
  assert.ok(msgs.some((m) => m.text === 'Fixed it — the pane now fits.'), 'the real reply survives');
});

gate('backfill keeps a normal assistant turn (guard against over-filtering)', () => {
  const jsonl = JSON.stringify({ type: 'assistant', message: { model: 'claude-opus-4-8',
    content: [{ type: 'text', text: 'A perfectly ordinary answer.' }] } });
  const msgs = parseBackfill(jsonl);
  assert.strictEqual(msgs.length, 1, 'exactly one message');
  assert.strictEqual(msgs[0].text, 'A perfectly ordinary answer.');
});

console.log(`\nAPI-ERROR DRILL: ${pass}/${total} passed`);
if (pass !== total) process.exitCode = 1;
