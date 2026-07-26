// Apex — seats module (main side). Adopts the Phase-1 engine into the app:
// registers the bus verbs, injects the storage adapter (history index), and
// re-announces on every renderer (re)load — the R23 architecture doing its
// job: the view is a projection, the engine owns the truth.
'use strict';

const path = require('path');
const fs = require('fs');
const os = require('os');
const bus = require('./bus');
const store = require('./store');
const artifacts = require('./artifacts');
const todo = require('./todo');
const seams = require('./seams');
const briefs = require('./briefs');
const hub = require('./hub');
const { chooseDirectory } = require('./extensionServices');
const { createSeatHost } = require('./engine/seatHost');
const { SEAT_WRAPUP_PROMPT } = require('./engine/claudeSeat');
const transcripts = require('./engine/transcripts');

const TRANSCRIPTS_ROOT = path.join(os.homedir(), '.claude', 'projects');

// ---- seat presets: the shell ships ZERO named seats. Extensions register a
// named rail button + kickoff prompt + optional working directory/wrap prompt.
const presets = new Map();   // name -> { name, letter, title, kickoff, cwd }
let cwdOverride = null;      // extension-set default cwd
let wrapOverride = null;     // extension-set End-Session wrap prompt
let announcePresets = () => {};

function presetNameConflict(owner, name) {
  const normalized = name.toLowerCase();
  if (normalized === 'seat')
    return { name, reason: 'reserved by Apex' };
  for (const [existingName, preset] of presets) {
    if (existingName.toLowerCase() === normalized && preset.owner !== owner)
      return { name, reason: 'owned by another extension' };
  }
  return null;
}

function validatePresetNames(owner, names) {
  if (typeof owner !== 'string' || !owner) throw new Error('Preset owner is required.');
  if (!Array.isArray(names)) throw new Error('Preset names must be an array.');
  return names.map((name) => {
    if (typeof name !== 'string' || !name.trim())
      throw new Error('Preset name must be a non-empty string.');
    return name.trim();
  });
}

const extensionApi = {
  registerPreset(p) {
    if (p && typeof p.name === 'string' && p.name && p.name.toLowerCase() !== 'seat') {
      presets.set(p.name, p);
      announcePresets();
    }
  },
  checkPresetNames(owner, names) {
    return validatePresetNames(owner, names)
      .map((name) => presetNameConflict(owner, name))
      .filter(Boolean);
  },
  replacePresetGroup(owner, items) {
    if (!Array.isArray(items)) throw new Error('Preset group must be an array.');
    const names = validatePresetNames(owner, items.map((preset) => preset && preset.name));
    const accepted = [];
    const skipped = [];
    const seen = new Set();
    for (let index = 0; index < items.length; index++) {
      const preset = items[index];
      if (!preset || typeof preset !== 'object')
        throw new Error('Preset group contains an invalid preset.');
      const name = names[index];
      const normalized = name.toLowerCase();
      const conflict = presetNameConflict(owner, name);
      if (conflict) {
        skipped.push(conflict);
      } else if (seen.has(normalized)) {
        skipped.push({ name, reason: 'duplicated in this preset group' });
      } else {
        accepted.push({ ...preset, name, owner });
        seen.add(normalized);
      }
    }
    for (const [name, preset] of presets) {
      if (preset.owner === owner) presets.delete(name);
    }
    for (const preset of accepted) presets.set(preset.name, preset);
    announcePresets();
    return {
      registered: accepted.map((preset) => preset.name),
      skipped,
    };
  },
  setDefaultCwd(dir) { if (dir && fs.existsSync(dir)) cwdOverride = dir; },
  setWrapPrompt(text) { if (typeof text === 'string' && text) wrapOverride = text; },
  startDisposable(options) {
    if (!host) throw new Error('Seat engine is unavailable.');
    return host.createDisposable(options || {});
  },
  // Read a session's transcript straight off disk. Returns
  // { file, messages, context } or nulls when missing; never throws. Extensions
  // that want to digest a chat (e.g. wiki bridge) use this to skip building
  // their own transcript reader.
  readTranscript(sessionId, cap = 200) {
    return transcripts.backfill(sessionId, TRANSCRIPTS_ROOT, cap);
  },
};

// Bare default: the configured workspace folder (seatconfig `_workspace`),
// else the user's home. Extensions may override it.
function defaultCwd() {
  if (cwdOverride) return cwdOverride;
  try {
    const ws = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'))._workspace;
    if (typeof ws === 'string' && ws && fs.existsSync(ws)) return ws;
  } catch { /* no config yet */ }
  return os.homedir();
}
const seatCwd = (persona) => (presets.get(persona) || {}).cwd || defaultCwd();

// ---- workspaces: WHERE the agents work ------------------------------------
// `_workspace` is the active project (defaultCwd reads it); `_workspaces` is the
// remembered list behind the picker. The list existed in seatconfig.json for
// months with nothing reading or writing it and no UI — every seat silently
// landed in a scratch dir (or, for personas, their own package folder).
const readWorkspaces = () => {
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch { /* defaults */ }
  const seen = new Set();
  const list = [];
  for (const w of Array.isArray(cfg._workspaces) ? cfg._workspaces : []) {
    const p = w && typeof w.path === 'string' ? w.path : '';
    if (!p || seen.has(p.toLowerCase())) continue;
    seen.add(p.toLowerCase());
    list.push({ name: (w.name && String(w.name)) || path.basename(p) || p,
                path: p, missing: !fs.existsSync(p) });
  }
  return { list, active: typeof cfg._workspace === 'string' ? cfg._workspace : '' };
};

function postWorkspaces() {
  const { list, active } = readWorkspaces();
  bus.post('workspaceList', { workspaces: list, active, resolved: defaultCwd() });
}

// Set the active project (and remember it in the list). Returns false when the
// path is not a usable directory — a bad cwd must never reach a spawn.
function setWorkspace(dir, label) {
  if (typeof dir !== 'string' || !dir) return false;
  let stat = null;
  try { stat = fs.statSync(dir); } catch { return false; }
  if (!stat.isDirectory()) return false;
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch { /* fresh */ }
  cfg._workspace = dir;
  if (!Array.isArray(cfg._workspaces)) cfg._workspaces = [];
  if (!cfg._workspaces.some((w) => w && typeof w.path === 'string' &&
                                   w.path.toLowerCase() === dir.toLowerCase()))
    cfg._workspaces.push({ name: label || path.basename(dir) || dir, path: dir });
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2));
  cwdOverride = null;   // an explicit pick outranks any extension-set override
  return true;
}

// Per-persona launch config (J21/J23): `current` = live dials for the next
// launch, `default` = that persona's saved default. Moved home to app/ when
// the extension era was archived (2026-07-12, the operator's "proven").
const CONFIG_FILE = path.resolve(__dirname, '..', 'seatconfig.json');
function launchFor(persona) {
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch { /* defaults */ }
  // File shape (J21/J23, flat): { "<persona>": {current, default}, "_default": {...} }
  const p = cfg[persona] || {};
  const base = cfg._default || {};
  // 'default' anywhere in the layer stack means "not set here — fall through"
  const val = (x) => (x && x !== 'default') ? x : undefined;
  const pick = (k) =>
    val(p.current && p.current[k]) || val(p.default && p.default[k]) || val(base[k]);
  const launch = {};
  const model = pick('model'), effort = pick('effort');
  // Defaults store the codex TIER as a composite ('codex-sol' etc., J80):
  // split here so 'codex' stays the lane marker downstream — a tier in
  // launch.model would spawn `claude --model sol` (the J69 trap).
  if (model && model.startsWith('codex-')) {
    launch.model = 'codex';
    launch.codexModel = model.slice('codex-'.length);
  } else if (model) launch.model = model;
  if (effort) launch.effort = effort;
  // Explicit always; `manual` unless the config really says otherwise (J28).
  launch.permissionMode = pick('permissions') || 'manual';
  return launch;
}

let host = null;
let createFromMessage = null;

// ---- memory spine: wrap capture + repo briefing ----------------------------
// wrapWatch: seatId -> 'armed' (wrap requested) | 'sent' (the wrap turn's user
// echo has posted; the NEXT result is the close-out reply). The engine posts a
// synthetic seatEvt user turn only for wraps (seatHost seatWrap), which is what
// lets this stay precise even when a wrap lands behind an in-flight turn.
const wrapWatch = new Map();

// After a wrap turn completes, lift the seat's close-out reply off its transcript
// and feed it to the wiki sink (hub door — soft no-op when the wiki is absent).
// Pure code: the wrap turn was already paid for by End Session; this just stops
// its summary evaporating with the closed tab.
function captureWrap(seatId) {
  setTimeout(() => {
    try {
      const entry = host.list().find((s) => s.id === seatId);
      if (!entry || !entry.sessionId) return;
      const bf = transcripts.backfill(entry.sessionId, TRANSCRIPTS_ROOT, 40);
      const msgs = (bf && bf.messages) || [];
      let last = msgs.length - 1;
      while (last >= 0 && msgs[last].type === 'user') last -= 1;   // trailing user turns can't be the reply
      if (last < 1) return;
      const userBefore = msgs.slice(0, last).reverse().find((x) => x.type === 'user');
      const wrapText = wrapOverride || SEAT_WRAPUP_PROMPT;
      // the reply only counts when it actually answers the wrap prompt — an
      // in-flight turn that finished after the wrap click must not be archived
      if (!userBefore || !userBefore.text.startsWith(wrapText.slice(0, 40))) return;
      const reply = (msgs[last].text || '').trim();
      if (reply.length < 60) return;                                // a shrug isn't memory
      const stem = hub.call('wiki.ingest', {
        title: 'Session wrap — ' + (entry.title || entry.persona || 'Seat'),
        text: reply,
      });
      if (stem) bus.post('toast', { text: 'Session wrap archived to wiki: ' + stem });
    } catch { /* capture is best-effort; closing the seat must never fail */ }
  }, 1200);   // the CLI flushes the transcript at turn end; give it a beat
}

// One appended paragraph for seats that already launch with a kickoff: where
// this repo's knowledge graph and the operator's shared wiki live. Pure
// mechanical pointers (~40 tokens) — the seat decides whether to read them.
// Never invents a kickoff for blank seats (that would spend a model turn).
function repoBriefing(cwd) {
  const lines = [];
  try {
    if (cwd && fs.existsSync(path.join(cwd, 'graphify-out', 'graph.json')))
      lines.push('This repo has a knowledge graph: graphify-out/GRAPH_REPORT.md (overview) and ' +
        'graphify-out/graph.json (full graph). Consult it before broad code exploration.');
  } catch { /* unreadable repo — skip */ }
  try {
    const pages = path.join(__dirname, '..', 'state', 'extensions', 'wiki', 'store', 'wiki');
    if (fs.existsSync(pages) && fs.readdirSync(pages).some((f) => f.endsWith('.md')))
      lines.push('The operator\'s shared wiki (durable decisions and project history) lives at: ' +
        pages + ' — search it when past context would help.');
  } catch { /* no wiki yet — skip */ }
  return lines.length ? '\n\n<apex-repo-brief>\n' + lines.join('\n') + '\n</apex-repo-brief>' : '';
}
const withBriefing = (kickoff, cwd) => (kickoff ? kickoff + repoBriefing(cwd) : null);

function register() {
  store.purgeLogs();                  // wire logs are debug-only; drop stale files
  const wireLog = store.openLog('seats');
  host = createSeatHost({
    apexRoot: defaultCwd(),          // fallback only — every create passes cwd
    wrapPrompt: () => wrapOverride,  // lazy: extensions register after us
    emit: (m) => {
      todo.onSeatEvent(m);                         // seat lifecycle → todo tracker (J90)
      seams.onSeatEvent(m);                        // seat lifecycle → seam channels
      briefs.onSeatEvent(m);                       // seat lifecycle → brief (builder sessionId)
      // wrap watcher: the engine's synthetic user echo marks the wrap turn's
      // start; the next result is its reply — capture it for the wiki sink
      if (m.type === 'seatEvt' && wrapWatch.has(m.id)) {
        const phase = wrapWatch.get(m.id);
        if (m.m.type === 'user' && phase === 'armed') wrapWatch.set(m.id, 'sent');
        else if (m.m.type === 'result' && phase === 'sent') { wrapWatch.delete(m.id); captureWrap(m.id); }
        else if (m.m.type === 'dead') wrapWatch.delete(m.id);
      }
      if (m.type === 'seatEvt' && m.m.type === 'artifactCandidate') {
        artifacts.candidate(m.id, m.m.path);       // app-level concern, not engine
        return;
      }
      if (m.type === 'seatEvt' && m.m.type === 'localUsage') {
        // exact Ollama token counts → the usage trackers (app-level, like artifacts)
        require('./usage').localTokens(m.m.promptTokens, m.m.evalTokens);
        return;
      }
      bus.post(m.type, m);
    },
    log: (l) => wireLog(l),
    record: (persona, sessionId, title) => {
      store.recordChat(persona, sessionId, title);
      // push, don't wait for a reload — the rail dropdown reads live state
      bus.post('seatHistory', { history: store.chatHistory() });
    },
    onChange: () => bus.post('seatList', { seats: host.list() }),
    // learned context windows survive a restart — without this, resumed chats'
    // meters stay blank until the first completed turn (the operator, 2026-07-13)
    windowsFile: path.join(__dirname, '..', 'state', 'model-windows.json'),
  });

  // per-seat todo tracker (J90): bus verbs + the state dir; engine untouched
  todo.register({ host, bus,
    stateDir: path.join(__dirname, '..', 'state', 'todo'),
    log: (l) => wireLog(l) });

  // seam channels: global multi-party lanes (mechanism-only port — no panel).
  // createSeat opens a FRESH persona seat for a seam recipient and returns the
  // seat id, seating the persona through the preset kickoff exactly like a
  // rail-button click (Codex-configured personas included). A UI can be wired
  // later against the seam* bus verbs register() exposes.
  seams.register({ host, bus,
    stateDir: path.join(__dirname, '..', 'state', 'seams'),
    log: (l) => wireLog(l),
    createSeat: (persona, title) => {
      const preset = presets.get(persona);
      if (!preset) return null;
      const launch = launchFor(persona);
      if (launch.model === 'codex') {
        return host.create(withBriefing(preset.kickoff || null, seatCwd(persona)), title || ('New chat - ' + persona),
          { persona, cwd: seatCwd(persona),
            launch: { model: 'codex', codexModel: launch.codexModel,
                      effort: launch.effort, permissionMode: launch.permissionMode } });
      }
      return host.create(withBriefing(preset.kickoff || null, seatCwd(persona)), title || ('New chat - ' + persona),
        { persona, cwd: seatCwd(persona), launch });
    } });

  // briefs: living spec artifacts that bind a war-room idea (or bare seed) to
  // ONE persistent builder seat. War Room's "Build →" posts briefCreate; the
  // brief owns the seat, seams convened from it feed spec diffs back on close.
  // createBuilderSeat is the door briefs.js drives to spawn its builder seat —
  // launch dials come from the persona's saved config (launchFor), the brief
  // text becomes the FIRST user turn (kickoff), and cwd is the brief's repo.
  briefs.register({ host, bus,
    stateDir: path.join(__dirname, '..', 'state', 'briefs'),
    log: (l) => wireLog(l),
    // direct main->main door into seams (bus posts from main never reach main
    // handlers, so briefConvene cannot drive seamCreate over the bus)
    createSeam: (msg) => seams.createSeam(msg),
    createBuilderSeat: (persona, title, cwd, firstUserText) => {
      const p = persona || 'Seat';
      const launch = launchFor(p);
      const useCwd = (cwd && fs.existsSync(cwd)) ? cwd
        : (presets.get(p) ? seatCwd(p) : defaultCwd());
      // The brief text rides in as the kickoff (first user turn — visible in
      // chat, revisable). Preset persona-seating is intentionally skipped:
      // the brief IS the seating context for a builder seat.
      return host.create(withBriefing(firstUserText || null, useCwd), title || ('Brief - ' + p),
        { persona: p, cwd: useCwd, launch });
    } });

  // view → engine (exact types — the engine validates its own set again).
  // seatPtyInput/seatPtyResize were in the ENGINE's claim set but never
  // registered here — every terminal keystroke died at the bus (2026-07-12).
  // seatSend detours through the todo brief: the seat's todo-file path rides
  // the FIRST user turn invisibly (the env-brief lane — '<' prefix).
  for (const t of ['seatPerm', 'seatStop', 'seatMode',
                   'seatModel', 'seatPtyInput', 'seatPtyResize', 'seatReplay'])
    bus.on(t, (msg) => host.handle(msg));
  // seatWrap is watched: the close-out reply gets archived to the wiki (memory spine)
  bus.on('seatWrap', (msg) => { wrapWatch.set(msg.id, 'armed'); host.handle(msg); });
  bus.on('seatSend', (msg) => host.handle(todo.briefOnFirstSend(msg)));
  bus.on('seatClose', (msg) => { artifacts.seatClosed(msg.id); todo.seatClosed(msg.id); seams.seatClosed(msg.id); briefs.seatClosed(msg.id); host.handle(msg); });

  createFromMessage = (msg) => {
    if (msg.terminal) {
      // The PTY lane (R25). Known tenants only — a bus message must never
      // pick an arbitrary executable to spawn.
      const t = { agy: { command: 'agy', title: 'agy — Gemini' },
                  claude: { command: 'claude', title: 'claude — terminal' },
                  codex: { command: 'codex', title: 'codex — terminal' },
                  cmd: { command: 'cmd.exe', title: 'cmd — shell' } }[msg.terminal];
      if (!t) return;
      host.create(null, t.title,
        { persona: t.title, cwd: defaultCwd(), launch: { mode: 'pty', command: t.command } });
      return;
    }
    const persona = msg.persona || '';
    const launch = Object.assign(launchFor(persona || 'Seat'), msg.launch || {});
    // blank seat configured to `agy` = the Gemini terminal (PTY is agy's only
    // viable shape — issue #76). The permissions dial maps to agy's OWN
    // verified flags (platform-watch, v1.1.1): manual = ask in-terminal
    // (agy's default), acceptEdits = --mode accept-edits, bypass =
    // --dangerously-skip-permissions. No live switch exists — launch-time only.
    // `codex` on the model dial = the OWNED Codex clean-view seat (R33 — the
    // app-server lane in engine/codexSeat.js: streamed chat, our permission
    // cards, resume, wrap). Works for blank AND persona seats — a persona
    // rides the Codex substrate via the ~/.codex/AGENTS.md chain (proven
    // 2026-07-14): cwd puts the thread in the tree, the kickoff goes in as
    // the first turn, the persona seats itself. Codex session ids are
    // namespaced ("codex:<threadId>") so history resume routes back here.
    // The raw TUI stays available under (+) → TERMINALS as the escape hatch.
    const codexResume = msg.resume && String(msg.resume).startsWith('codex:');
    if (codexResume || (launch.model === 'codex' && !msg.resume)) {
      const p = presets.get(persona);
      // resumed chats carry their earned title back in (the J-era "wall of
      // generic persona-name reset lesson applies to this lane too)
      let ctitle = (typeof msg.title === 'string' && msg.title) ? msg.title : (persona || 'Seat');
      if (msg.resume && !msg.title) {
        const hit = (store.chatHistory()[persona] || []).find((e) => e.sessionId === msg.resume);
        if (hit && hit.title) ctitle = hit.title;
      }
      host.create(
        withBriefing((p && !msg.resume) ? (p.kickoff || null) : null, seatCwd(persona)),
        ctitle,
        { persona: persona || 'Seat', cwd: seatCwd(persona), resume: msg.resume,
          launch: { model: 'codex', codexModel: launch.codexModel,
                    effort: launch.effort,
                    permissionMode: launch.permissionMode } });
      return;
    }
    // resuming a CLAUDE session while the dial sits on codex — the dial value
    // must not leak onto `claude --model`
    if (msg.resume && launch.model === 'codex') delete launch.model;
    if (!persona && launch.model === 'agy') {
      const agyArgs = launch.permissionMode === 'bypassPermissions'
        ? ['--dangerously-skip-permissions']
        : launch.permissionMode === 'acceptEdits' ? ['--mode', 'accept-edits'] : [];
      host.create(null, 'agy — Gemini',
        { persona: 'agy — Gemini', cwd: defaultCwd(),
          launch: { mode: 'pty', command: 'agy', args: agyArgs } });
      return;
    }
    // A RESUMED session already carries its persona in-history — re-sending
    // the seat-launch kickoff made it re-run the whole seating ritual
    // (the operator's report). Kickoff is for FRESH persona seats only.
    //
    // A resumed seat must also carry its EARNED TITLE back in. It used to start
    // at the bare persona name, and the engine records the starting title to
    // history on `init` — so every resume ERASED the chat's real name, and
    // `autoTitled` (true on resume) meant it never recovered. the operator's history was
    // a wall of repeated persona names.
    let title = (typeof msg.title === 'string' && msg.title) ? msg.title : (persona || 'Seat');
    if (msg.resume && !msg.title) {
      const hit = (store.chatHistory()[persona] || [])
        .find((e) => e.sessionId === msg.resume);
      if (hit && hit.title) title = hit.title;
    }
    // Kickoff comes from the preset (extension-registered). A RESUMED session
    // already carries its persona in-history — kickoff is for FRESH preset
    // seats only. An unknown/retired preset name still opens a plain seat.
    const preset = presets.get(persona);
    host.create(
      withBriefing((preset && !msg.resume) ? (preset.kickoff || null) : null, seatCwd(persona)),
      title,
      { persona: persona || 'Seat', cwd: seatCwd(persona), launch, resume: msg.resume });
  };
  bus.on('seatCreate', createFromMessage);

  // ---- workspace picker: the one place the operator says WHERE work happens
  bus.on('workspaceGet', () => postWorkspaces());
  bus.on('workspaceSet', (msg) => {
    if (!setWorkspace(msg && msg.path, msg && msg.name)) {
      bus.post('toast', { text: 'That folder is not available: ' + ((msg && msg.path) || '(none)') });
      postWorkspaces();
      return;
    }
    bus.post('toast', { text: 'Project: ' + path.basename(defaultCwd()) + ' — new seats open here.' });
    postWorkspaces();
  });
  bus.on('workspacePick', async () => {
    const { dialog } = require('electron');
    const dir = await chooseDirectory(dialog, { title: 'Choose the project folder agents work in' });
    if (!dir) return;
    if (!setWorkspace(dir)) { bus.post('toast', { text: 'Could not use that folder.' }); return; }
    bus.post('toast', { text: 'Project: ' + path.basename(dir) + ' — new seats open here.' });
    postWorkspaces();
  });
  bus.on('workspaceForget', (msg) => {
    const target = String((msg && msg.path) || '');
    if (!target) return;
    let cfg = {};
    try { cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch { return; }
    if (!Array.isArray(cfg._workspaces)) return;
    cfg._workspaces = cfg._workspaces.filter((w) =>
      !(w && typeof w.path === 'string' && w.path.toLowerCase() === target.toLowerCase()));
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2));
    postWorkspaces();   // the ACTIVE project is left alone: forgetting a row never moves work
  });

  bus.on('seatHistory', () =>
    bus.post('seatHistory', { history: store.chatHistory() }));
  // A reloaded window asks what survived; the roster was previously push-only.
  bus.on('seatList', () => bus.post('seatList', { seats: host.list() }));

  // Effort has no live control subtype we can verify — a change is a SEAMLESS
  // RESTART: same session resumed with the new flag, history restored by the
  // gate-proven backfill. Labeled as a restart in the UI, never disguised.
  // ALSO the only way into bypassPermissions (J44): the CLI accepts that mode at
  // launch only, so the dial hands it here rather than lying about a live switch.
  bus.on('seatRelaunch', (msg) => {
    const EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
    const PERMS = new Set(['manual', 'auto', 'acceptEdits', 'dontAsk', 'bypassPermissions']);
    const entry = host.list().find((s) => s.id === msg.id);
    if (!entry || entry.local || entry.pty || !entry.sessionId) {
      bus.post('toast', { text: 'no session to restart yet — give the seat a moment' });
      return;
    }
    if (msg.effort && !EFFORTS.has(msg.effort)) return;
    if (msg.permissions && !PERMS.has(msg.permissions)) return;
    if (!msg.effort && !msg.permissions) return;
    const { sessionId, persona, title, mode, model, codexModel, effort } = entry;
    artifacts.seatClosed(msg.id);
    todo.seatClosed(msg.id);   // the resumed seat re-binds the same file (J90)
    seams.seatClosed(msg.id);  // seam participants re-bind by session id
    host.handle({ type: 'seatClose', id: msg.id });
    bus.post('seatGone', { id: msg.id });
    setTimeout(() => {                       // past the kill backstop: transcript flushed
      const launch = { permissionMode: msg.permissions || mode };
      if (model) launch.model = model;
      if (codexModel) launch.codexModel = codexModel;   // tier survives a codex relaunch
      const eff = msg.effort || effort;      // a permissions restart must not drop effort
      if (eff) launch.effort = eff;
      host.create(null, title, { persona, cwd: seatCwd(persona), resume: sessionId, launch });
    }, 2500);
  });

  // ---- per-persona launch config (the AI-bar defaults panel) ----
  // 'default' is NOT a value (the operator's ruling): dials hold concrete settings
  // only; the panel shows RESOLVED values (current → default → _default).
  const readCfg = () => { try { return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch { return {}; } };
  const writeCfg = (cfg) => {
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2));
    wireLog('config write: ' + JSON.stringify(cfg));   // debug-ready: not-saving reports become diagnosable
  };
  const KEYS = ['model', 'effort', 'permissions'];
  const resolve = (cfg, persona, layer) => {   // layer: 'current' or 'default'
    const p = cfg[persona] || {}, base = cfg._default || {};
    const out = {};
    for (const k of KEYS) {
      out[k] = (layer === 'current' && p.current && p.current[k]) ||
               (p.default && p.default[k]) || base[k] || '';
    }
    // pre-J80 configs hold bare 'codex' — surface it as the tier it actually
    // launches (sol IS the plan default) so the panel's dial lands on a real option
    if (out.model === 'codex') out.model = 'codex-sol';
    return out;
  };
  const postCfg = (cfg) => {
    const view = {};
    for (const persona of [...presets.keys(), 'Seat'])
      view[persona] = { current: resolve(cfg, persona, 'current'),
                        default: resolve(cfg, persona, 'default') };
    bus.post('seatConfig', { config: view });
  };
  const postPresets = () => bus.post('seatPresets', {
    presets: [...presets.values()].map((p) => ({
      name: p.name, letter: p.letter || p.name[0].toUpperCase(),
      title: p.title || ('New chat - ' + p.name),
    })),
  });
  announcePresets = () => { postPresets(); postCfg(readCfg()); };
  bus.on('seatPresets', postPresets);
  bus.on('seatConfigGet', () => postCfg(readCfg()));
  bus.on('seatConfigSet', (msg) => {
    const OK = { model: new Set(['fable', 'opus', 'sonnet', 'haiku', 'qwen', 'agy',
                                 'codex', 'codex-sol', 'codex-terra', 'codex-luna']),
                 effort: new Set(['low', 'medium', 'high', 'xhigh', 'max']),
                 permissions: new Set(['manual', 'auto', 'acceptEdits', 'dontAsk', 'bypassPermissions']) };
    if (!msg.persona || !OK[msg.key] || !OK[msg.key].has(msg.value)) return;
    const cfg = readCfg();
    const p = cfg[msg.persona] || (cfg[msg.persona] = {});
    (p.current || (p.current = {}))[msg.key] = msg.value;
    writeCfg(cfg);
    postCfg(cfg);
  });
  bus.on('seatConfigDefault', (msg) => {      // resolved current becomes the default
    const cfg = readCfg();
    if (!cfg[msg.persona]) cfg[msg.persona] = {};
    cfg[msg.persona].default = resolve(cfg, msg.persona, 'current');
    writeCfg(cfg);
    postCfg(cfg);
  });
  bus.on('seatConfigReset', (msg) => {        // current ← resolved default
    const cfg = readCfg();
    if (!cfg[msg.persona]) cfg[msg.persona] = {};
    cfg[msg.persona].current = resolve(cfg, msg.persona, 'default');
    writeCfg(cfg);
    postCfg(cfg);
  });

  // Clicked path in chat → the working view (read-only render; the external
  // open stays behind the view's own ↗). Absolute existing paths only.
  bus.on('artifactOpen', (msg) => {
    if (msg.path && path.isAbsolute(msg.path) && fs.existsSync(msg.path))
      artifacts.candidate(msg.id, msg.path);
    else bus.post('toast', { text: 'path not found: ' + (msg.path || '(empty)') });
  });

  // (VS Code hand-off REMOVED 2026-07-12, the operator's ruling — the vscode:// door
  // only resumes sessions of the workspace VS Code already has open; anywhere
  // else it spawns a FRESH session. "I didn't ask for this." Git keeps the code.)

  // Renderer booted (or RELOADED): rebuild the projection — live seats plus
  // every unanswered permission request (R23, harness-proven gate 2b).
  bus.on('ready', () => {
    host.reannounce();
    postPresets();   // rail buttons rebuild before the roster lands
    postWorkspaces();   // the picker knows the active project on first paint
    bus.post('seatList', { seats: host.list() });
    bus.post('seatHistory', { history: store.chatHistory() });
  });
}

function snapshotForRestart() {
  const chats = [];
  const notRestored = [];
  if (!host) return { chats, notRestored };

  for (const seat of host.list()) {
    if (!seat.local && !seat.pty && seat.sessionId) {
      const launch = { permissionMode: seat.mode || 'manual' };
      if (seat.model) launch.model = seat.model;
      if (seat.codexModel) launch.codexModel = seat.codexModel;
      if (seat.effort) launch.effort = seat.effort;
      chats.push({
        persona: seat.persona || 'Seat',
        sessionId: seat.sessionId,
        title: seat.title || seat.persona || 'Seat',
        launch,
      });
    } else if (seat.pty) {
      notRestored.push(seat.title || 'terminal');
    } else if (seat.local) {
      notRestored.push(seat.title || 'local model');
    } else {
      notRestored.push((seat.title || 'Claude chat') + ' (session not ready)');
    }
  }
  return { chats, notRestored };
}

function restoreChats(entries) {
  if (!host || !createFromMessage) return 0;
  const MODELS = new Set(['fable', 'opus', 'sonnet', 'haiku']);
  const EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
  const PERMS = new Set(['manual', 'auto', 'acceptEdits', 'dontAsk', 'bypassPermissions']);
  let restored = 0;

  for (const saved of entries) {
    if (!saved || typeof saved.sessionId !== 'string' || !saved.sessionId) continue;
    const launch = {};
    const raw = saved.launch || {};
    if (MODELS.has(raw.model)) launch.model = raw.model;
    if (['sol', 'terra', 'luna'].includes(raw.codexModel)) launch.codexModel = raw.codexModel;
    if (EFFORTS.has(raw.effort)) launch.effort = raw.effort;
    launch.permissionMode = PERMS.has(raw.permissionMode) ? raw.permissionMode : 'manual';
    createFromMessage({
      persona: typeof saved.persona === 'string' ? saved.persona : 'Seat',
      resume: saved.sessionId,
      title: typeof saved.title === 'string' ? saved.title : '',
      launch,
    });
    restored++;
  }
  return restored;
}

function dispose() { if (host) host.disposeAll(); }

// Smoke-test affordance only (main.js APEX_SMOKE_PTY): mounts a real ConPTY
// seat headless so CSP/xterm regressions surface in the console-error trap.
function debugCreatePty() {
  if (host) host.create(null, 'smoke-pty',
    { persona: 'smoke-pty', cwd: defaultCwd(),
      launch: { mode: 'pty', command: 'cmd.exe', args: ['/k', 'echo APEX-PTY-SMOKE'] } });
}

module.exports = {
  register,
  dispose,
  defaultCwd,
  debugCreatePty,
  snapshotForRestart,
  restoreChats,
  extensionApi,
  _drill: { readWorkspaces, setWorkspace },
};
