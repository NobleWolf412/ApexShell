// Apex — LIVE seam cycle probe (spends real tokens; NOT part of the drill suite).
// Proves convene → discuss → close → fold-back end to end against the REAL
// seams/briefs modules and REAL persona seats, in scratch state dirs so it can
// never collide with the running app.
//
// Scoped on purpose: createBuilderSeat is stubbed. We are testing the SEAM
// machinery (spawn participants, deliver the join brief, fan messages out,
// summarize on close, land a spec diff) — the builder seat has its own drill.
//
// Every module is driven through a bus stub that captures the handlers each
// register() installs, then fires them exactly as a renderer post would. That
// keeps the production code path intact, including the shared 'seamClose' verb
// landing on seams first and briefs second (registration order).
//
// Usage: node test/seam-live-cycle.js
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const { createSeatHost } = require('../main/engine/seatHost');
const seams = require('../main/seams');
const briefs = require('../main/briefs');
const creator = require('../extensions/personas/lib/creator');

const PERSONA_WORKSPACE = 'C:/Users/macca/apex/personas';
const WANT = ['Architect', 'Auditor'];
const MIN_MESSAGES = 4;                      // operator opener + >= 3 persona turns
const DISCUSSION_WAIT_MS = 7 * 60 * 1000;
const SUMMARIZE_WAIT_MS = 3 * 60 * 1000;

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'apex-seam-live-'));
const seamsDir = path.join(scratch, 'seams');
const briefsDir = path.join(scratch, 'briefs');
fs.mkdirSync(seamsDir, { recursive: true });
fs.mkdirSync(briefsDir, { recursive: true });
const wireFile = path.join(scratch, 'wire.log');
const wire = (l) => { try { fs.appendFileSync(wireFile, l + '\n'); } catch { /* */ } };
const say = (m) => console.log('[' + new Date().toISOString().slice(11, 19) + '] ' + m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- the question we actually want ruled on -------------------------------
const SPEC = [
  '# Decide: should every plain seat be able to open a seam?',
  '',
  'Today only a Brief can convene personas (its "Convene…" button). A plain chat seat',
  'cannot — nothing tells it the seam file-door exists.',
  '',
  '## The proposal',
  'Add ~15 lines so EVERY seat is told (via the always-on system brief) that it may',
  'convene personas by dropping a `_new-<x>.json` request file into the seams state dir.',
  'Goal: architecture review inside a normal chat, without War Room ceremony.',
  '',
  '## Known objections (from an adversarial pass)',
  '1. FOLD-BACK HOLE: briefs.handleSeamClose resolves the owning brief and bails',
  '   (`if (!brief) return;`) when there is none. A seam convened from a plain chat has no',
  '   brief, so its ENTIRE discussion is discarded on close.',
  '2. SPEND: a seam spawns real tool-carrying seats. One sentence away from every chat',
  '   invites unprompted convening on trivial work. There is no duplicate-seam guard.',
  '3. MATURITY: the seam verbs were dead code until 2026-07-25; 3 tests, no real miles.',
  '',
  '## What we need from you',
  'A decision (ship / ship-with-changes / do not ship), the smallest scope that is safe,',
  'and specifically: how should a brief-less seam avoid discarding its own discussion?',
  'Keep seam messages short and land your position in your FIRST message.',
].join('\n');

// ---- real host + real workspace presets -----------------------------------
const presets = new Map();
for (const p of creator.listPresets(PERSONA_WORKSPACE)) presets.set(p.name, p);
say('workspace presets: ' + ([...presets.keys()].join(', ') || '(none)'));
for (const w of WANT) {
  if (!presets.has(w)) { console.error('MISSING preset: ' + w); process.exit(2); }
}

let host = null;
const handlers = new Map();
const bus = {
  on: (type, fn) => { if (!handlers.has(type)) handlers.set(type, []); handlers.get(type).push(fn); },
  post: (type, payload) => {
    wire('post ' + type + ' ' + JSON.stringify(payload).slice(0, 400));
    if (type === 'toast') say('  toast: ' + payload.text);
  },
};
// fire a verb the way a renderer post does: every registered handler, in order
const route = (type, payload) => (handlers.get(type) || []).forEach((fn) => fn(payload));

host = createSeatHost({
  apexRoot: scratch,
  wrapPrompt: () => null,
  log: wire,
  emit: (m) => {
    seams.onSeatEvent(m);
    briefs.onSeatEvent(m);
    if (m.type !== 'seatEvt') return;
    // unattended run: the participants only need to read/edit the seam JSON
    if (m.m.type === 'permission') {
      wire('AUTO-ALLOW ' + (m.m.tool || '?') + ' :: ' + String(m.m.detail || '').slice(0, 160));
      host.handle({ type: 'seatPerm', id: m.id, requestId: m.m.requestId, allow: true });
    }
    if (m.m.type === 'dead') say('  ! seat ' + m.id + ' died');
  },
  record: () => {},
  onChange: () => {},
});

seams.register({
  host, bus, stateDir: seamsDir, log: wire,
  createSeat: (persona, title) => {
    const preset = presets.get(persona);
    if (!preset) return null;
    return host.create(preset.kickoff || null, title || ('New chat - ' + persona), {
      persona, cwd: PERSONA_WORKSPACE,
      launch: { model: 'sonnet', permissionMode: 'acceptEdits' },
    });
  },
});

briefs.register({
  host, bus, stateDir: briefsDir, log: wire,
  createSeam: (msg) => seams.createSeam(msg),
  createBuilderSeat: () => 'stub-builder',   // scoped out (see header)
});

const readSeam = (id) => { try { return JSON.parse(fs.readFileSync(path.join(seamsDir, id + '.json'), 'utf8')); } catch { return null; } };
const listBriefs = () => fs.readdirSync(briefsDir).filter((f) => f.endsWith('.json') && !f.startsWith('_'))
  .map((f) => JSON.parse(fs.readFileSync(path.join(briefsDir, f), 'utf8')));

async function waitFor(pred, ms, why) {
  const t0 = Date.now();
  for (;;) {
    const v = pred();
    if (v) return v;
    if (Date.now() - t0 > ms) throw new Error('timeout: ' + why);
    await sleep(3000);
  }
}

(async () => {
  let failed = false;
  try {
    // 1 — create the brief through the real briefCreate handler
    say('creating brief (real briefCreate)…');
    route('briefCreate', { title: 'Seam door for plain seats', spec: SPEC, cwd: scratch, persona: 'Coder' });
    const brief = await waitFor(() => listBriefs()[0], 20000, 'brief file');
    say('brief: ' + brief.id + ' (status ' + brief.status + ')');

    // 2 — convene through the real briefConvene handler: REAL seats spawn here
    say('convening ' + WANT.join(' + ') + ' — real sonnet seats…');
    route('briefConvene', { id: brief.id, personas: WANT, note: 'Rule on this and keep it tight.' });
    const bound = await waitFor(() => { const b = listBriefs()[0]; return b && b.seamId ? b : null; }, 60000, 'brief bound to a seam');
    const seamId = bound.seamId;
    const s0 = readSeam(seamId);
    say('seam ' + seamId + ' — participants: ' + s0.participants.map((p) => p.label).join(', '));

    // 3 — let them talk, echoing each new message as it lands
    say('waiting for discussion (up to ' + Math.round(DISCUSSION_WAIT_MS / 60000) + ' min, need ' + MIN_MESSAGES + ')…');
    let lastCount = 0;
    await waitFor(() => {
      const s = readSeam(seamId);
      if (!s) return false;
      if (s.messages.length > lastCount) {
        for (const m of s.messages.slice(lastCount))
          say('  MSG ' + m.from + ': ' + m.text.replace(/\s+/g, ' ').slice(0, 150));
        lastCount = s.messages.length;
      }
      return s.messages.length >= MIN_MESSAGES;
    }, DISCUSSION_WAIT_MS, 'discussion stalled at ' + lastCount + ' msgs');
    say('discussion reached ' + lastCount + ' messages');

    // 4 — close: seams marks it closed, briefs summarizes into the spec.
    //     ONE routed verb, both handlers, production order.
    say('closing seam → expecting summarizer + spec diff…');
    const specBefore = listBriefs()[0].spec;
    route('seamClose', { seamId });

    await waitFor(() => {
      const b = listBriefs()[0];
      return b && (b.spec !== specBefore || b.history.some((h) => h.actor === 'summarizer'));
    }, SUMMARIZE_WAIT_MS, 'spec fold-back');

    const after = listBriefs()[0];
    const changed = after.spec !== specBefore;
    say('spec changed: ' + changed + ' | seam detached: ' + (after.seamId === ''));
    say('history: ' + after.history.map((h) => h.actor + '/' + h.action).join(', '));
    if (!changed) throw new Error('summarizer produced no spec change');

    console.log('\n=============== FOLDED-BACK SPEC ===============\n');
    console.log(after.spec);
    console.log('\n=============== SEAM TRANSCRIPT ===============\n');
    for (const m of readSeam(seamId).messages) console.log('--- ' + m.from + ' ---\n' + m.text + '\n');
  } catch (e) {
    failed = true;
    console.error('\nCYCLE ERROR: ' + e.message);
    const s = fs.readdirSync(seamsDir).filter((f) => f.endsWith('.json'));
    if (s.length) console.error('seam state: ' + fs.readFileSync(path.join(seamsDir, s[0]), 'utf8').slice(0, 1500));
  } finally {
    try { host.disposeAll(); } catch { /* */ }
    say('wire log: ' + wireFile);
    console.log(failed ? '\nSEAM LIVE CYCLE: FAIL' : '\nSEAM LIVE CYCLE: PASS');
    setTimeout(() => process.exit(failed ? 1 : 0), 1500);
  }
})();
