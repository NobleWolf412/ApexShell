// Briefs drill — headless proof of the brief pipeline: create -> builder seat
// kickoff, seat init -> sessionId stamp, convene -> seam (direct door), seam
// close -> summarizer disposable -> spec diff. No model, no Electron: bus,
// host, and seams are stubs; truth is the JSON files in a scratch state dir.
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');

const briefs = require('../main/briefs');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'briefs-drill-'));
const stateDir = path.join(scratch, 'briefs');
const seamsDir = path.join(scratch, 'seams');
fs.mkdirSync(seamsDir, { recursive: true });

// ---- stubs -----------------------------------------------------------------
const posts = [];                 // main -> renderer traffic (briefList, toast)
const handlers = {};              // main-side verbs (as bus.on registers them)
const bus = {
  on: (t, fn) => { (handlers[t] || (handlers[t] = [])).push(fn); },
  post: (t, p) => { posts.push({ t, p }); },
};
const route = (t, p) => (handlers[t] || []).forEach((fn) => fn(p));  // renderer -> main
const lastPost = (t) => { for (let i = posts.length - 1; i >= 0; i--) if (posts[i].t === t) return posts[i].p; return null; };

// builder-seat spawns land here (what seats.js's createBuilderSeat would do)
const spawned = [];
const createBuilderSeat = (persona, title, cwd, firstUserText) => {
  const id = 's' + (spawned.length + 1);
  spawned.push({ id, persona, title, cwd, firstUserText });
  return id;
};

// direct seam door (what seats.js passes through from seams.createSeam)
const seamCalls = [];
let seamN = 0;
const createSeam = (msg) => {
  seamCalls.push(msg);
  const id = 'seam' + (++seamN);
  fs.writeFileSync(path.join(seamsDir, id + '.json'), JSON.stringify({
    id, title: msg.title, status: 'active', created: Date.now(),
    briefId: msg.briefId || '',
    participants: (msg.recipients || []).map((r) => ({ label: r.persona, persona: r.persona, sessionId: '', seen: 0 })),
    messages: msg.text ? [{ ts: Date.now(), from: 'Operator', text: msg.text }] : [],
  }, null, 2));
  return id;
};

// disposable summarizer seats land here; the drill answers them
const disposables = [];
const host = {
  createDisposable: ({ model, onEvent }) => {
    const d = { model, onEvent, sent: [], closed: false };
    disposables.push(d);
    return { send: (t) => d.sent.push(t), close: () => { d.closed = true; } };
  },
};

briefs.register({ host, bus, stateDir, log: () => {}, createBuilderSeat, createSeam });

// ---- 1: create -> builder seat with the spec as first turn ------------------
route('briefCreate', { title: 'Wire the widget', spec: '## Goal\nMake it hum.',
  cwd: scratch, persona: 'Coder', origin: { cardId: 'card-9' } });
assert.strictEqual(spawned.length, 1, 'builder seat spawned');
assert.strictEqual(spawned[0].cwd, scratch, 'seat opens in the brief cwd');
assert(spawned[0].firstUserText.includes('Make it hum.'), 'kickoff carries the spec');
assert(spawned[0].firstUserText.includes(stateDir), 'kickoff names the brief file');
let list = lastPost('briefList').briefs;
assert.strictEqual(list.length, 1);
const B = list[0];
assert.strictEqual(B.status, 'in-review', 'status advanced once the seat opened');
assert.strictEqual(B.builderSeatId, 's1');
assert.strictEqual(B.origin.cardId, 'card-9', 'war-room origin preserved');
console.log('1 OK  create -> builder seat, spec rides first turn, origin kept');

// a bad cwd is refused, not half-created
route('briefCreate', { title: 'Bad cwd', spec: 'x', cwd: path.join(scratch, 'nope') });
assert(/cwd not found/.test(lastPost('toast').text), 'bad cwd refused');
assert.strictEqual(lastPost('briefList').briefs.length, 1, 'no half-brief saved');
console.log('2 OK  nonexistent cwd refused cleanly');

// ---- 3: seat init -> builderSessionId stamped (crashed on seatBriefIndex before)
briefs.onSeatEvent({ type: 'seatEvt', id: 's1', m: { type: 'init', sessionId: 'sess-abc' } });
list = lastPost('briefList').briefs;
assert.strictEqual(list[0].builderSeatId, 's1');
const onDisk = JSON.parse(fs.readFileSync(path.join(stateDir, B.id + '.json'), 'utf8'));
assert.strictEqual(onDisk.builderSessionId, 'sess-abc', 'sessionId stamped to disk');
console.log('3 OK  seat init stamps builderSessionId (no seatBriefIndex crash)');

// ---- 4: convene -> seam created via the DIRECT door, brief binds immediately
route('briefConvene', { id: B.id, personas: ['Architect', 'Auditor'], note: 'poke holes' });
assert.strictEqual(seamCalls.length, 1, 'createSeam called directly (not a dead bus post)');
assert.strictEqual(seamCalls[0].briefId, B.id, 'seam stamped with the brief id');
assert(seamCalls[0].text.includes('Make it hum.'), 'seam opens with the current spec');
assert.deepStrictEqual(seamCalls[0].recipients.map((r) => r.persona), ['Architect', 'Auditor']);
list = lastPost('briefList').briefs;
assert.strictEqual(list[0].seamId, 'seam1', 'brief.seamId bound at convene time');
assert(list[0].history.some((h) => h.action === 'convene' && /Architect, Auditor/.test(h.note)),
  'convene history entry landed');
console.log('4 OK  convene -> seam via direct door, two-way binding + history');

// ---- 5: seam close -> summarizer disposable -> spec replaced ----------------
const seamFile = path.join(seamsDir, 'seam1.json');
const seam = JSON.parse(fs.readFileSync(seamFile, 'utf8'));
seam.status = 'closed';
seam.messages.push({ ts: Date.now(), from: 'Architect', text: 'Add a resonance damper.' });
fs.writeFileSync(seamFile, JSON.stringify(seam, null, 2));
route('seamClose', { seamId: 'seam1' });                 // what briefsView's button posts
assert.strictEqual(disposables.length, 1, 'summarizer disposable spawned');
assert.strictEqual(disposables[0].model, 'haiku');
assert(disposables[0].sent[0].includes('Add a resonance damper.'), 'summarizer sees the discussion');
assert(disposables[0].sent[0].includes('Make it hum.'), 'summarizer sees the current spec');
disposables[0].onEvent({ type: 'text', text: '## Goal\nMake it hum, with a resonance damper.' });
disposables[0].onEvent({ type: 'result', ok: true });
list = lastPost('briefList').briefs;
assert(/resonance damper/.test(list[0].spec), 'spec absorbed the discussion');
assert.strictEqual(list[0].seamId, '', 'seam detached after fold-back');
assert(list[0].history.some((h) => h.actor === 'summarizer' && h.action === 'update'),
  'summarizer history entry landed');
assert(disposables[0].closed, 'summarizer seat closed after its one job');
console.log('5 OK  seam close -> summarize -> spec diff + detach');

// ---- 6: operator edit + status round-trip ----------------------------------
route('briefUpdate', { id: B.id, spec: 'v3 spec', actor: 'operator', note: 'manual edit' });
route('briefStatus', { id: B.id, status: 'building', actor: 'operator' });
list = lastPost('briefList').briefs;
assert.strictEqual(list[0].spec, 'v3 spec');
assert.strictEqual(list[0].status, 'building');
console.log('6 OK  briefUpdate/briefStatus round-trip');

fs.rmSync(scratch, { recursive: true, force: true });
console.log('\nbriefs drill: PASS (6/6)');
