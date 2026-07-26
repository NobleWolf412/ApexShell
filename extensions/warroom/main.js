// War Room — main process. Orchestrates five hidden disposable seats through a
// round-based deliberation and converges them on a ranked idea list.
//
// Cost posture: the moderator (this file + lib/session.js) sits between every
// utterance in plain code. Disposable seats are tool-less (text in / text out) —
// the personas think, this file relays bounded digests and reads any files they
// ask for. A hard token ceiling auto-stops the room; nothing here runs without an
// operator pressing Start.
'use strict';

const fs = require('fs');
const path = require('path');
const prompts = require('./lib/prompts');
const ideas = require('./lib/ideas');
const pack = require('./lib/pack');
const { createSession, phasesFor } = require('./lib/session');

const TURN_BACKSTOP_MS = 120000;   // a hung/quota-stalled persona is skipped, room survives
const DEFAULT_MODELS = Object.fromEntries(prompts.PERSONAS.map((p) => [p.key, p.model]));

let teardown = () => {};           // set by register so the module-level dispose can reach the live room

function register(ctx) {
  const cfgFile = path.join(ctx.stateDir, 'config.json');
  const sessDir = path.join(ctx.stateDir, 'sessions');
  try { fs.mkdirSync(sessDir, { recursive: true }); } catch { /* best effort */ }

  const loadCfg = () => {
    let c = {};
    try { c = JSON.parse(fs.readFileSync(cfgFile, 'utf8')); } catch { /* defaults */ }
    // charters: keyed by persona key; empty string = use code default
    const charters = {};
    if (c.charters && typeof c.charters === 'object') {
      for (const p of prompts.PERSONAS) {
        if (typeof c.charters[p.key] === 'string') charters[p.key] = c.charters[p.key];
      }
    }
    return {
      repo: typeof c.repo === 'string' ? c.repo : '',
      budget: Number.isFinite(c.budget) ? c.budget : 55000,
      rounds: c.rounds === 2 ? 2 : 3,
      models: Object.assign({}, DEFAULT_MODELS, c.models || {}),
      charters,
    };
  };
  const saveCfg = (c) => { try { fs.writeFileSync(cfgFile, JSON.stringify(c, null, 2)); } catch { /* */ } };

  // The one live room (one session at a time). `seats` = persona -> controller box.
  let room = null;

  const nowIso = () => new Date().toISOString();
  const today = () => new Date().toISOString().slice(0, 10);

  // ---- persisted-session rehydrate -----------------------------------------
  // persist() writes every room to sessions/<id>.json, but nothing ever read it
  // back — so the .md report survived a restart while the in-pane idea cards did
  // not. These helpers reload a finished session so its cards + transcript repaint.

  const stamp = (id) => Number(String(id).replace(/[^0-9]/g, '')) || 0;

  function listSessions() {
    let names = [];
    try { names = fs.readdirSync(sessDir).filter((f) => f.endsWith('.json')); } catch { return []; }
    const recs = [];
    for (const f of names) {
      try {
        const rec = JSON.parse(fs.readFileSync(path.join(sessDir, f), 'utf8'));
        if (rec && rec.id) recs.push(rec);
      } catch { /* skip a corrupt record, keep the rest */ }
    }
    recs.sort((a, b) => stamp(b.id) - stamp(a.id));   // newest first
    return recs;
  }

  // A finished session read back from disk. Read-only: it exposes just enough of
  // the live-session surface (snapshot + the status/budget/cards getters) for
  // postStatus and the report writer. The deliberation itself never resumes —
  // every driver method is an inert stub so a stray verb can't restart the room.
  function restoredSession(rec) {
    const totalRounds = phasesFor(rec.rounds).length;
    const cards = Array.isArray(rec.cards) ? rec.cards : [];
    const statements = (Array.isArray(rec.transcript) ? rec.transcript : [])
      .map((s) => ({ round: s.round, phase: s.phase, persona: s.persona, text: s.text }));
    const snap = {
      topic: rec.topic || '', status: 'done', phase: 'converge',
      round: totalRounds, totalRounds, estTokens: rec.estTokens || 0,
      budget: rec.budget || 0, speaking: null, statements, failures: [],
      stopReason: rec.stopReason || 'complete', cards,
    };
    return {
      nextStep: () => ({ type: 'done', reason: snap.stopReason, cards }),
      recordReply: () => ({ needsRepair: false }), recordFailure() {}, repair: () => null,
      pendingFetch: () => null, provideFetch() {}, interject() {}, wrapUp() {}, stop() {},
      snapshot: () => ({ ...snap, statements: statements.slice() }),
      get status() { return 'done'; },
      get estTokens() { return snap.estTokens; },
      get budget() { return snap.budget; },
      get cards() { return cards; },
    };
  }

  function restoreRoom(rec) {
    if (!rec || !rec.id) return false;
    const started = rec.started || nowIso();
    room = {
      id: rec.id, topic: rec.topic || '', started, date: started.slice(0, 10),
      repo: rec.repo || '', rounds: rec.rounds === 2 ? 2 : 3,
      models: Object.assign({}, DEFAULT_MODELS, rec.models || {}),
      session: restoredSession(rec), seats: {},
      cards: Array.isArray(rec.cards) ? rec.cards : [], reportPath: rec.reportPath || '',
    };
    return true;
  }

  function postHistory() {
    const sessions = listSessions().map((r) => ({
      id: r.id, topic: r.topic || '', started: r.started || '',
      count: Array.isArray(r.cards) ? r.cards.length : 0,
      stopReason: r.stopReason || '', current: !!(room && room.id === r.id),
    }));
    ctx.bus.post('warroomHistoryList', { sessions });
  }

  function postStatus() {
    const cfg = loadCfg();
    const base = {
      running: !!(room && room.session.status === 'running'),
      repo: cfg.repo, repoName: cfg.repo ? path.basename(cfg.repo) : '',
      models: cfg.models, budget: cfg.budget, rounds: cfg.rounds,
      charters: cfg.charters || {},
    };
    if (room) {
      const snap = room.session.snapshot();
      Object.assign(base, {
        id: room.id,
        // the LOADED session's repo — may differ from cfg.repo (the picker for the
        // NEXT session); Build→ briefs must target the room's own repo, not the picker's
        roomRepo: room.repo,
        topic: room.topic, phase: snap.phase, round: snap.round, totalRounds: snap.totalRounds,
        estTokens: snap.estTokens, sessionBudget: room.session.budget, speaking: snap.speaking,
        statements: snap.statements, stopReason: snap.stopReason,
        cards: room.cards || [], reportPath: room.reportPath || '',
      });
    }
    ctx.bus.post('warroomStatus', base);
  }

  function persist() {
    if (!room) return;
    const snap = room.session.snapshot();
    const rec = {
      id: room.id, topic: room.topic, started: room.started, status: snap.status,
      stopReason: snap.stopReason, estTokens: snap.estTokens, budget: room.session.budget,
      rounds: room.rounds, models: room.models, repo: room.repo, reportPath: room.reportPath || '',
      transcript: snap.statements, cards: room.cards || [],
    };
    try { fs.writeFileSync(path.join(sessDir, room.id + '.json'), JSON.stringify(rec, null, 2)); }
    catch { /* best effort */ }
  }

  // ---- one persona turn ----------------------------------------------------
  function spawnSeat(persona, model) {
    // Tag the box with its session identity: a late event from a stopped/closed
    // seat must never drive a NEWER room's turn (finishTurn ignores foreign boxes).
    const box = { ctrl: null, buf: '', delta: '', timer: null, pending: false, roomId: room ? room.id : null };
    const onEvent = (ev) => {
      if (!ev) return;
      if (ev.type === 'delta') { box.delta += ev.text || ''; ctx.bus.post('warroomDelta', { persona, text: ev.text || '' }); }
      else if (ev.type === 'text') { box.buf += (box.buf ? '\n\n' : '') + (ev.text || ''); }
      else if (ev.type === 'result') finishTurn(persona, box, ev.ok !== false);
      else if (ev.type === 'dead') finishTurn(persona, box, false);
    };
    box.ctrl = ctx.seats.startDisposable({ model, onEvent });
    return box;
  }

  function deliver(persona, promptText, model) {
    if (!room) return;
    let box = room.seats[persona];
    if (!box) { box = spawnSeat(persona, model || room.models[persona]); room.seats[persona] = box; }
    box.buf = ''; box.delta = ''; box.pending = true;
    box.timer = setTimeout(() => {
      ctx.bus.post('warroomDelta', { persona, text: '\n(timed out — skipped)\n' });
      finishTurn(persona, box, false);
    }, TURN_BACKSTOP_MS);
    ctx.bus.post('warroomSpeaking', { persona });
    box.ctrl.send(promptText);
  }

  function finishTurn(persona, box, ok) {
    if (!box.pending) return;               // stray/late event
    box.pending = false;
    if (box.timer) { clearTimeout(box.timer); box.timer = null; }
    // Belongs to a stopped/replaced session? Drop it — do NOT touch the live room.
    if (!room || box.roomId !== room.id) return;

    if (ok) {
      const reply = (box.buf || box.delta).trim();
      const info = room.session.recordReply(reply);
      ctx.bus.post('warroomStatement', { persona, text: reply.slice(0, prompts.SAY_CAP) });

      // The Auditor asked for files — read them (guarded) and hand them back so
      // its NEXT turn is grounded in real bytes.
      const pf = room.session.pendingFetch();
      if (pf) {
        const results = pack.readFetch(room.repo, pf.files);
        room.session.provideFetch(results);
        ctx.bus.post('warroomDelta', { persona: 'auditor', text: '\n[fetched: ' + pf.files.join(', ') + ']\n' });
      }
      // Converge reply with no parseable ideas → one quiet re-ask, same seat.
      if (info.needsRepair) {
        const rp = room.session.repair(info.persona);
        if (rp) { persist(); postStatus(); deliver(info.persona, rp); return; }
      }
    } else {
      room.session.recordFailure();
    }
    persist();
    postStatus();
    advance();
  }

  function advance() {
    if (!room || room.session.status === 'done') return;
    const step = room.session.nextStep();
    if (step.type === 'done') { finishSession(); return; }
    if (step.type === 'converge-now') {
      ctx.bus.post('toast', { text: 'War room hit its token budget — converging now.' });
      advance();
      return;
    }
    deliver(step.persona, step.prompt, step.model);
  }

  function reportTarget() {
    if (room.reportPath) return room.reportPath;           // re-export overwrites our own file
    const dir = path.join(room.repo, 'war-room');
    let file = path.join(dir, 'ideas-' + room.date + '.md');
    let n = 2;
    while (fs.existsSync(file)) { file = path.join(dir, 'ideas-' + room.date + '-' + n + '.md'); n += 1; }
    return file;
  }

  function writeReport() {
    if (!room || !room.repo) return null;
    const snap = room.session.snapshot();
    const md = ideas.renderReport({
      topic: room.topic, date: room.date, models: room.models,
      estTokens: snap.estTokens, budget: room.session.budget, rounds: room.rounds,
      stopReason: snap.stopReason, cards: room.cards, statements: snap.statements,
    });
    try {
      const file = reportTarget();
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, md);
      room.reportPath = file;
      room.reportMd = md;        // finishSession feeds this to the wiki sink
      return file;
    } catch (e) { ctx.bus.post('toast', { text: 'Could not write report: ' + e.message }); return null; }
  }

  function finishSession() {
    room.cards = room.session.cards.slice();
    // Invalidate every box BEFORE closing: a controller may emit a terminal event
    // as it closes, and a pending box must not resurrect into finishTurn.
    for (const box of Object.values(room.seats)) { box.pending = false; try { box.ctrl.close(); } catch { /* */ } if (box.timer) clearTimeout(box.timer); }
    const file = writeReport();
    persist();
    postStatus();
    postHistory();          // the just-finished room now shows in the picker
    // memory spine: the finished deliberation lands in the wiki's raw queue
    // (direct hub door — pure code, no model spend; soft no-op if wiki absent).
    // finishSession only runs for LIVE rooms, so a restored session never re-ingests.
    if (file && room.reportMd && ctx.hub && typeof ctx.hub.call === 'function') {
      const stem = ctx.hub.call('wiki.ingest', { title: 'War Room — ' + room.topic.slice(0, 80), text: room.reportMd });
      if (stem) ctx.bus.post('toast', { text: 'Deliberation archived to wiki: ' + stem });
    }
    const snap = room.session.snapshot();
    ctx.bus.post('warroomDone', {
      reason: snap.stopReason, count: room.cards.length,
      estTokens: snap.estTokens, reportPath: file || '',
    });
    ctx.bus.post('toast', {
      text: 'War room done — ' + room.cards.length + ' ideas, ~' +
        Math.round(snap.estTokens / 1000) + 'k tokens' + (file ? ' → ' + path.relative(room.repo, file) : '') + '.',
    });
  }

  // ---- bus verbs -----------------------------------------------------------
  ctx.bus.on('warroomStatus', () => postStatus());

  ctx.bus.on('warroomPickRepo', async () => {
    if (!ctx.pickDirectory) { ctx.bus.post('toast', { text: 'No folder picker available.' }); return; }
    const dir = await ctx.pickDirectory({ title: 'Choose the repo the War Room reasons about' });
    if (!dir) return;
    const cfg = loadCfg(); cfg.repo = dir; saveCfg(cfg);
    ctx.bus.post('toast', { text: 'War Room repo: ' + path.basename(dir) });
    postStatus();
  });

  ctx.bus.on('warroomConfig', (m) => {
    const cfg = loadCfg();
    if (m && m.models && typeof m.models === 'object') {
      for (const k of Object.keys(DEFAULT_MODELS)) {
        if (['haiku', 'sonnet', 'opus', 'fable'].includes(m.models[k])) cfg.models[k] = m.models[k];
      }
    }
    if (m && Number.isFinite(m.budget)) cfg.budget = Math.max(10000, Math.min(150000, Math.round(m.budget)));
    if (m && (m.rounds === 2 || m.rounds === 3)) cfg.rounds = m.rounds;
    if (m && m.charters && typeof m.charters === 'object') {
      if (!cfg.charters) cfg.charters = {};
      for (const p of prompts.PERSONAS) {
        if (typeof m.charters[p.key] === 'string') cfg.charters[p.key] = m.charters[p.key].trim();
      }
    }
    saveCfg(cfg);
    postStatus();
  });

  ctx.bus.on('warroomStart', (m) => {
    if (room && room.session.status === 'running') { ctx.bus.post('toast', { text: 'A war room is already running.' }); return; }
    if (!ctx.seats || typeof ctx.seats.startDisposable !== 'function') { ctx.bus.post('toast', { text: 'Seat engine unavailable.' }); return; }
    const topic = (m && m.topic || '').trim();
    if (!topic) { ctx.bus.post('toast', { text: 'Give the war room a topic or problem to chew on.' }); return; }
    const cfg = loadCfg();
    if (!cfg.repo || !fs.existsSync(cfg.repo)) { ctx.bus.post('toast', { text: 'Pick the repo the room reasons about first.' }); return; }

    const contextFiles = String((m && m.contextFiles) || '').split(/[\n,]+/).map((s) => s.trim()).filter(Boolean).slice(0, 3);
    let builtPack;
    try { builtPack = pack.buildPack(cfg.repo, contextFiles); }
    catch (e) { ctx.bus.post('toast', { text: 'Could not read the repo: ' + e.message }); return; }

    const session = createSession({ topic, config: { rounds: cfg.rounds, budget: cfg.budget, models: cfg.models, pack: builtPack, charters: cfg.charters } });
    room = {
      id: 'wr-' + Date.now(), topic, started: nowIso(), date: today(),
      repo: cfg.repo, rounds: cfg.rounds, models: cfg.models,
      session, seats: {}, cards: [], reportPath: '',
    };
    ctx.bus.post('warroomStarted', { topic, id: room.id });
    persist();
    postStatus();
    advance();
  });

  ctx.bus.on('warroomSay', (m) => {
    const text = (m && m.text || '').trim();
    if (!room || !text) return;
    if (room.session.status !== 'running') { ctx.bus.post('toast', { text: 'That session has ended — start a new one to keep going.' }); return; }
    room.session.interject(text);
    ctx.bus.post('warroomStatement', { persona: 'operator', text });
    ctx.bus.post('toast', { text: 'Sent to the room — it lands on the next turn.' });
  });

  ctx.bus.on('warroomWrapup', () => { if (room && room.session.status === 'running') { room.session.wrapUp(); ctx.bus.post('toast', { text: 'Wrapping up — the room converges now.' }); } });
  ctx.bus.on('warroomStop', () => {
    if (!room) return;
    if (room.session.status !== 'running') return;   // a restored/finished room has nothing to stop
    room.session.stop();
    advance();   // drives to finalize + report
  });

  ctx.bus.on('warroomIdeaStatus', (m) => {
    if (!room || !m || !m.id) return;
    const card = (room.cards || []).find((c) => c.id === m.id);
    if (!card) return;
    card.status = m.status === 'approved' ? 'approved' : m.status === 'dismissed' ? 'dismissed' : 'proposed';
    persist();
    postStatus();
    const verb = card.status === 'approved' ? 'Approved' : card.status === 'dismissed' ? 'Dismissed' : 'Cleared';
    ctx.bus.post('toast', { text: verb + ': ' + card.title });
  });

  ctx.bus.on('warroomExport', () => {
    if (!room) { ctx.bus.post('toast', { text: 'No session to export yet.' }); return; }
    const file = writeReport();
    if (file) { ctx.bus.post('toast', { text: 'Report written → ' + path.relative(room.repo, file) }); postStatus(); }
  });

  // ---- history picker ------------------------------------------------------
  ctx.bus.on('warroomHistory', () => postHistory());
  ctx.bus.on('warroomLoad', (m) => {
    if (!m || !m.id) return;
    if (room && room.session.status === 'running') { ctx.bus.post('toast', { text: 'A war room is running — stop it before loading another.' }); return; }
    let rec;
    try { rec = JSON.parse(fs.readFileSync(path.join(sessDir, String(m.id) + '.json'), 'utf8')); }
    catch { ctx.bus.post('toast', { text: 'Could not load that session.' }); return; }
    if (!restoreRoom(rec)) { ctx.bus.post('toast', { text: 'That session record is unreadable.' }); return; }
    ctx.bus.post('warroomStarted', { topic: room.topic, id: room.id });   // renderer resets the stream, postStatus repaints it
    postStatus();
    postHistory();
  });

  // On launch, rehydrate the most recent finished session so its ideas + transcript
  // are waiting in the pane (the .md report always survived; the UI cards didn't).
  // postStatus is request-driven — the renderer's first-paint warroomStatus repaints it.
  try { const recent = listSessions()[0]; if (recent) restoreRoom(recent); } catch { /* fresh start */ }

  // Let the module-level dispose() close any live seats on teardown.
  teardown = () => {
    if (!room) return;
    for (const box of Object.values(room.seats)) { try { box.ctrl.close(); } catch { /* */ } if (box.timer) clearTimeout(box.timer); }
  };
}

// Best-effort teardown if the app tears the extension down mid-session. Disposables
// self-clean their scratch dirs on exit; a hard quit lets the OS reap them anyway.
function dispose() { try { teardown(); } catch { /* */ } }

module.exports = { register, dispose, _internals: { TURN_BACKSTOP_MS, DEFAULT_MODELS } };
