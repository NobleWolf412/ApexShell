// Apex Shell — Briefs: living specs that bind a war-room idea (or a bare
// operator seed) to ONE persistent builder seat plus ad-hoc persona seams. A
// brief is the shared artifact both sides read and write, so the loop
//   spec -> seam discussion -> updated spec -> build
// never has to re-summarize itself out of transcripts. Truth lives in ONE
// JSON file per brief under state/briefs/ (same shape as todo/seams); the
// operator drives through bus verbs and the builder seat drives through file
// tools on the same file.
//
// Seat door (mirrors seams): a builder seat can request cross-cutting
// operations without holding a bus tap by dropping a `_convene-<briefId>.json`
// file carrying { personas: [...] }. The watcher routes it through the same
// handleConvene the operator UI drives.
//
// Seam <-> brief link: briefConvene spins up a seam whose opening operator
// message IS the current spec. When THAT seam closes, a disposable summarizer
// seat reads the seam transcript + current spec and emits an updated spec;
// the brief absorbs it as one history entry so the builder seat comes back to
// a diff it can act on, not a chat log to reparse.
'use strict';

const fs = require('fs');
const path = require('path');
const hub = require('./hub');   // direct main->main doors (wiki.ingest sink)

const STATUSES = new Set(['draft', 'in-review', 'approved', 'building', 'built']);
const MAX_SPEC = 32000;
const MAX_TITLE = 120;
const MAX_NOTE = 400;
const MAX_HISTORY = 64;

let deps = null;                  // {host, bus, stateDir, log, createBuilderSeat, createSeam}
const pendingFiles = new Map();   // filename -> debounce timer
const lastWrite = new Map();      // file -> serialized text (self-echo suppression)

const mintId = () =>
  'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

const str = (v, max) => typeof v === 'string' ? v.trim().slice(0, max) : '';

const fileFor = (id) => path.join(deps.stateDir, id + '.json');

function listFiles() {
  try {
    return fs.readdirSync(deps.stateDir)
      .filter((f) => f.endsWith('.json') && !f.startsWith('_'));
  } catch { return []; }
}

function sanitize(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const b = {
    id: str(raw.id, 40) || mintId(),
    title: str(raw.title, MAX_TITLE) || '(untitled brief)',
    status: STATUSES.has(raw.status) ? raw.status : 'draft',
    created: typeof raw.created === 'number' ? raw.created : Date.now(),
    cwd: str(raw.cwd, 600),
    spec: str(raw.spec, MAX_SPEC),
    builderSeatId: str(raw.builderSeatId, 40),
    builderSessionId: str(raw.builderSessionId, 80),
    seamId: str(raw.seamId, 40),
    origin: (raw.origin && typeof raw.origin === 'object') ? {
      warRoomSessionId: str(raw.origin.warRoomSessionId, 80),
      cardId: str(raw.origin.cardId, 80),
    } : null,
    history: [],
  };
  for (const h of Array.isArray(raw.history) ? raw.history.slice(-MAX_HISTORY) : []) {
    if (!h || typeof h !== 'object') continue;
    b.history.push({
      ts: typeof h.ts === 'number' ? h.ts : Date.now(),
      actor: str(h.actor, 40) || 'unknown',
      action: str(h.action, 40) || 'note',
      note: str(h.note, MAX_NOTE),
    });
  }
  return b;
}

function loadBrief(id) {
  try { return sanitize(JSON.parse(fs.readFileSync(fileFor(id), 'utf8'))); }
  catch { return null; }
}

function loadAll() {
  const out = [];
  for (const f of listFiles()) {
    const b = loadBrief(path.basename(f, '.json'));
    if (b) out.push(b);
  }
  out.sort((a, b) => b.created - a.created);
  return out;
}

function save(brief) {
  const file = fileFor(brief.id);
  const text = JSON.stringify(brief, null, 2);
  lastWrite.set(file, text);
  fs.writeFileSync(file, text);
}

function broadcast() {
  deps.bus.post('briefList', { briefs: loadAll().map((b) => ({
    id: b.id, title: b.title, status: b.status, created: b.created,
    cwd: b.cwd, spec: b.spec,
    builderSeatId: b.builderSeatId, seamId: b.seamId,
    origin: b.origin, history: b.history,
  })) });
}

function appendHistory(brief, actor, action, note) {
  brief.history.push({ ts: Date.now(), actor, action, note: str(note, MAX_NOTE) });
  if (brief.history.length > MAX_HISTORY)
    brief.history = brief.history.slice(-MAX_HISTORY);
}

// ---------- builder seat kickoff ----------
// The FIRST turn a builder seat sees is this envelope: the whole spec plus
// the file paths and the two file-door protocols (convene, direct edit). No
// preamble the operator can't ignore, but enough that the seat knows this is
// a brief-owned session and can hand work back to the personas without asking.
function builderBrief(brief) {
  const convenePath = path.join(deps.stateDir, '_convene-' + brief.id + '.json');
  return '<apex-brief>\n' +
    'You are the BUILDER SEAT for a brief titled "' + brief.title + '". A brief ' +
    'is the shared spec for a task; it lives in ONE file that you and any ' +
    'persona seams the operator convenes both read and write. Your job is to ' +
    'work the spec into working code (or refine it if it is still a design).\n' +
    'Brief file: ' + fileFor(brief.id) + '\n' +
    'To UPDATE the spec: edit the "spec" field of that JSON. Append a matching ' +
    'entry to "history" (actor:"builder", action:"update", note:"<one line>") ' +
    'so the loop stays auditable. Do not touch id/status/builderSeatId/seamId ' +
    'unless you are marking status ("building" when you start writing code, ' +
    '"built" when the change lands).\n' +
    'To CONVENE the personas on this spec: drop a JSON file at\n' +
    '  ' + convenePath + '\n' +
    'containing {"personas":["Architect","Auditor",...],"note":"what to ask"}. ' +
    'The app spawns a seam with those personas seeded with the current spec, ' +
    'they discuss, and when the seam closes an updated spec lands back on this ' +
    'brief as one history entry — you will see the diff, not the chat log.\n' +
    '</apex-brief>\n\n' +
    '# ' + brief.title + '\n\n' + (brief.spec || '(spec is empty — flesh it out first)');
}

// ---------- verbs ----------
const DEFAULT_BUILDER_PERSONA = 'Coder';

function handleCreate(msg) {
  const title = str(msg && msg.title, MAX_TITLE);
  if (!title) { deps.bus.post('toast', { text: 'brief needs a title' }); return; }
  const spec = str(msg && msg.spec, MAX_SPEC);
  const cwd = str(msg && msg.cwd, 600);
  if (cwd && !fs.existsSync(cwd)) {
    deps.bus.post('toast', { text: 'brief cwd not found: ' + cwd });
    return;
  }
  const persona = str(msg && msg.persona, 40) || DEFAULT_BUILDER_PERSONA;
  const brief = {
    id: mintId(), title, status: 'draft', created: Date.now(),
    cwd, spec, builderSeatId: '', builderSessionId: '', seamId: '',
    origin: (msg && msg.origin && typeof msg.origin === 'object') ? {
      warRoomSessionId: str(msg.origin.warRoomSessionId, 80),
      cardId: str(msg.origin.cardId, 80),
    } : null,
    history: [],
  };
  appendHistory(brief, 'operator', 'create', msg && msg.note);

  // Spawn the persistent builder seat. The spec rides the first user turn so
  // it shows up as chat content (visible, revisable) instead of an invisible
  // system-side kickoff — the operator wants to see what the seat sees.
  const seatId = deps.createBuilderSeat(
    persona, 'Brief: ' + title, cwd || null, builderBrief(brief));
  if (!seatId) {
    deps.bus.post('toast', { text: 'brief created but builder seat could not spawn — configure a persona or leave persona blank' });
    save(brief);
    broadcast();
    return;
  }
  brief.builderSeatId = seatId;
  brief.status = 'in-review';
  save(brief);
  broadcast();
  deps.bus.post('toast', { text: 'brief: ' + title + ' — builder seat opened' });
}

function handleUpdate(msg) {
  const brief = loadBrief(str(msg && msg.id, 40));
  if (!brief) return;
  const spec = str(msg && msg.spec, MAX_SPEC);
  if (!spec || spec === brief.spec) return;
  brief.spec = spec;
  appendHistory(brief, str(msg.actor, 40) || 'operator', 'update', msg.note);
  save(brief);
  broadcast();
}

function handleStatus(msg) {
  const brief = loadBrief(str(msg && msg.id, 40));
  if (!brief) return;
  const status = STATUSES.has(msg && msg.status) ? msg.status : null;
  if (!status || status === brief.status) return;
  brief.status = status;
  appendHistory(brief, str(msg.actor, 40) || 'operator', 'status', status);
  save(brief);
  broadcast();
  // memory spine: a BUILT brief is finished knowledge — archive its final spec
  // + decision trail into the wiki's raw queue (soft no-op if wiki absent)
  if (status === 'built') {
    const trail = brief.history.map((h) =>
      '- ' + new Date(h.ts).toISOString().slice(0, 16).replace('T', ' ') +
      ' · ' + h.actor + ' · ' + h.action + (h.note ? ' — ' + h.note : '')).join('\n');
    const stem = hub.call('wiki.ingest', {
      title: 'Brief built — ' + brief.title,
      text: '# ' + brief.title + '\n\n' + (brief.cwd ? '_Repo: ' + brief.cwd + '_\n\n' : '') +
        (brief.spec || '(empty spec)') + '\n\n## Decision trail\n' + trail,
    });
    if (stem) deps.bus.post('toast', { text: 'Built brief archived to wiki: ' + stem });
  }
}

function handleConvene(msg) {
  const brief = loadBrief(str(msg && msg.id, 40));
  if (!brief) return;
  const personas = Array.isArray(msg && msg.personas) ? msg.personas
    .map((p) => str(p, 40)).filter(Boolean).slice(0, 5) : [];
  if (!personas.length) {
    deps.bus.post('toast', { text: 'convene needs at least one persona' });
    return;
  }
  // Operator's opening turn = the current spec, so seam participants land with
  // the task in front of them. deps.createSeam is seams.js's own create handler,
  // handed in by seats.js — a DIRECT call, not a bus post: main-side bus.post()
  // only reaches the renderer + sinks, never main's own handlers, so posting
  // seamCreate from here would vanish unhandled (the relay trap).
  const seamTitle = 'Brief: ' + brief.title;
  const note = str(msg.note, MAX_NOTE);
  const opening = (note ? note + '\n\n' : '') +
    '# ' + brief.title + '\n\n' + (brief.spec || '(spec is empty)');
  const recipients = personas.map((persona) => ({ persona }));
  // briefId stamps the seam file so handleSeamClose can look the brief up
  // without scanning; the returned id binds the other direction immediately.
  const seamId = deps.createSeam({
    title: seamTitle, recipients, text: opening, briefId: brief.id,
  });
  if (!seamId) {
    deps.bus.post('toast', { text: 'convene failed — no persona seat could be opened' });
    return;
  }
  brief.seamId = seamId;
  appendHistory(brief, 'operator', 'convene',
    personas.join(', ') + (note ? ' — ' + note : ''));
  save(brief);
  broadcast();
}

// ---------- seam close -> auto-summarize spec diff ----------
// When a seam attached to a brief closes, spawn a disposable haiku seat that
// reads (spec + seam transcript) and emits a REPLACEMENT spec. We commit its
// output as one history entry so the builder seat sees a diff on next resume,
// not the raw discussion.
function handleSeamClose(msg) {
  const seamId = str(msg && msg.seamId, 40);
  if (!seamId) return;
  let seam = null;
  try {
    seam = JSON.parse(fs.readFileSync(
      path.join(deps.stateDir, '..', 'seams', seamId + '.json'), 'utf8'));
  } catch { return; }
  // Prefer the seam's own back-ref (set at convene time). Fall back to a scan
  // for pre-existing seams that predate the two-way link, and reconcile any
  // brief/seam disagreement in favour of the seam file (the writer of record).
  const briefIdFromSeam = str(seam && seam.briefId, 40);
  const brief = briefIdFromSeam
    ? loadBrief(briefIdFromSeam)
    : loadAll().find((b) => b.seamId === seamId);
  if (!brief) return;
  if (brief.seamId && brief.seamId !== seamId) {
    deps.log('brief ' + brief.id + ' seamId drifted: had ' + brief.seamId +
      ', reconciling to ' + seamId);
  }
  brief.seamId = seamId;
  if (!seam || !Array.isArray(seam.messages) || !seam.messages.length) {
    // nothing to summarize — just detach
    brief.seamId = '';
    appendHistory(brief, 'operator', 'convene-close', 'no messages');
    save(brief); broadcast();
    return;
  }
  const transcript = seam.messages
    .map((m) => '**' + m.from + ':** ' + m.text).join('\n\n');
  const promptText =
    'You are updating a project spec after a design discussion. ' +
    'Rewrite the SPEC below to incorporate the decisions in the DISCUSSION. ' +
    'Preserve unchanged sections verbatim. Return ONLY the new spec markdown ' +
    '(no preamble, no code fence). Be surgical, not expansive.\n\n' +
    '## CURRENT SPEC\n' + (brief.spec || '(empty)') + '\n\n' +
    '## DISCUSSION\n' + transcript;

  // Mirrors the war-room disposable pattern: buffer 'text' events, fall back
  // to accumulated 'delta' if the model streamed without a final text block.
  let buf = '', deltaBuf = '', done = false;
  const ctrl = deps.host.createDisposable({
    model: 'haiku',
    onEvent: (ev) => {
      if (done || !ev) return;
      if (ev.type === 'text') buf += (buf ? '\n\n' : '') + (ev.text || '');
      else if (ev.type === 'delta') deltaBuf += ev.text || '';
      else if (ev.type === 'result' || ev.type === 'dead') {
        done = true;
        try { ctrl.close(); } catch { /* */ }
        const fresh = loadBrief(brief.id);
        if (!fresh) return;
        const newSpec = str((buf || deltaBuf).trim(), MAX_SPEC);
        fresh.seamId = '';
        if (newSpec && newSpec !== fresh.spec) {
          fresh.spec = newSpec;
          appendHistory(fresh, 'summarizer', 'update',
            'seam close: ' + seam.messages.length + ' msgs -> spec diff');
        } else {
          appendHistory(fresh, 'summarizer', 'convene-close',
            'seam produced no spec change');
        }
        save(fresh);
        broadcast();
      }
    },
  });
  ctrl.send(promptText);
}

// ---------- seat-facing file door ----------
// Mirrors seams' `_new-<...>.json` pattern. A builder seat cannot post bus
// verbs; instead it drops one of these request files and the watcher routes
// it through the same handlers a UI drives.
function handleDoorFile(filename) {
  const file = path.join(deps.stateDir, filename);
  let req = null;
  try { req = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { return; }
  try { fs.unlinkSync(file); } catch { /* already gone */ }
  lastWrite.delete(file);
  if (filename.startsWith('_new-')) handleCreate(req);
  else if (filename.startsWith('_convene-')) {
    // filename encodes the brief id: _convene-<briefId>.json
    const id = filename.slice('_convene-'.length, -'.json'.length);
    handleConvene(Object.assign({ id }, req));
  }
}

// ---------- watcher ----------
// Any change to a brief.json (operator write via bus OR builder-seat direct
// edit) triggers a rebroadcast. Self-writes are suppressed via lastWrite.
function onDirChange(_evt, filename) {
  if (!filename || !filename.endsWith('.json')) return;
  clearTimeout(pendingFiles.get(filename));
  pendingFiles.set(filename, setTimeout(() => {
    pendingFiles.delete(filename);
    if (filename.startsWith('_')) { handleDoorFile(filename); return; }
    const file = path.join(deps.stateDir, filename);
    let text = null;
    try { text = fs.readFileSync(file, 'utf8'); } catch { /* deleted */ }
    if (text !== null && text === lastWrite.get(file)) return;   // our own echo
    broadcast();
  }, 250));
}

// ---------- seat lifecycle -> capture builderSessionId once init lands ----------
function onSeatEvent(m) {
  if (!deps) return;
  if (m.type === 'seatEvt' && m.m && m.m.type === 'init' && m.m.sessionId) {
    // Find the brief that just opened this seat and stamp its sessionId so a
    // future app restart can resume it deterministically.
    for (const b of loadAll()) {
      if (b.builderSeatId === m.id && !b.builderSessionId) {
        b.builderSessionId = m.m.sessionId;
        save(b);
        broadcast();
        return;
      }
    }
  }
}

function seatClosed(seatId) {
  // A builder seat can be re-launched (relaunch flow closes+reopens the same
  // session). Do NOT drop the brief link — the sessionId still resolves.
  // Nothing to do here for now; kept as a hook for later.
  void seatId;
}

function register(d) {
  deps = Object.assign({ log: () => {} }, d);
  if (typeof deps.createBuilderSeat !== 'function')
    throw new Error('briefs.register requires createBuilderSeat');
  if (typeof deps.createSeam !== 'function')
    throw new Error('briefs.register requires createSeam');
  fs.mkdirSync(deps.stateDir, { recursive: true });
  try { fs.watch(deps.stateDir, { persistent: false }, onDirChange); }
  catch (e) { deps.log('briefs watch failed: ' + e.message); }
  deps.bus.on('briefGet', () => broadcast());
  deps.bus.on('briefCreate', handleCreate);
  deps.bus.on('briefUpdate', handleUpdate);
  deps.bus.on('briefStatus', handleStatus);
  deps.bus.on('briefConvene', handleConvene);
  // fires when the RENDERER posts seamClose (briefsView's fold-back button) —
  // seams.js registered first, so the seam is already marked closed when we read it
  deps.bus.on('seamClose', handleSeamClose);
}

module.exports = { register, onSeatEvent, seatClosed };
