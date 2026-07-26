// Wiki Pipeline — main process. Wires the mechanical store to a token-spending
// compile step, and speaks the bus to the dock pane.
//
// Cost posture (design/wiki-pipeline-cost.md): intake/queue are pure code (free);
// the ONLY model spend is compile, one bounded entry at a time, and a queue with
// nothing in it spawns nothing. The compile seat is tool-less (text in/out) — the
// model reasons, this file writes the files.
'use strict';

const fs = require('fs');
const path = require('path');
const { Store } = require('./lib/store');
const { buildPrompt, parseOutput } = require('./lib/compile');

// Large entries (design/wiki-pipeline-cost.md §42-44) can run 15-45min end-to-end;
// a 6min ceiling made the queue thrash. 90min lets the outlier finish and still
// bounds a truly stuck seat.
const COMPILE_TIMEOUT_MS = 90 * 60 * 1000;

function register(ctx) {
  const root = path.join(ctx.stateDir, 'store');
  const store = Store(root);
  store.ensure();
  const cfgFile = path.join(ctx.stateDir, 'config.json');
  const loadCfg = () => { try { return JSON.parse(fs.readFileSync(cfgFile, 'utf8')); } catch { return {}; } };
  const saveCfg = (c) => { try { fs.writeFileSync(cfgFile, JSON.stringify(c, null, 2)); } catch { /* best effort */ } };

  let active = null;      // { controller, timer, stem } — the in-flight compile
  let stopAll = false;

  const nowIso = () => new Date().toISOString();
  const postStatus = () => ctx.bus.post('wikiStatus',
    Object.assign(store.status(), { compiling: !!active, voice: loadCfg().voice || '' }));

  // Compile ONE entry. Resolves with {stem, pages, skipped} or rejects.
  function compileOne(entry) {
    return new Promise((resolve, reject) => {
      if (!ctx.seats || typeof ctx.seats.startDisposable !== 'function')
        return reject(new Error('Seat engine unavailable — cannot compile.'));
      let text = '';
      try { text = store.readRaw(entry.stem); } catch (e) { return reject(e); }

      const kickoff = buildPrompt({
        store, entryStem: entry.stem, entryText: text, personaVoice: loadCfg().voice || '',
      });
      let finalText = '', deltaText = '', done = false;
      const finish = (fn) => { if (done) return; done = true; clearTimeout(timer); try { ctrl.close(); } catch { /* */ } active = null; fn(); };

      ctx.bus.post('wikiCompileStatus', { phase: 'running', stem: entry.stem, title: entry.title });

      const onEvent = (event) => {
        if (event.type === 'text') finalText += (finalText ? '\n\n' : '') + (event.text || '');
        else if (event.type === 'delta') deltaText += event.text || '';
        else if (event.type === 'result') {
          if (!event.ok) return finish(() => reject(new Error('Compile turn failed.')));
          const answer = (finalText || deltaText).trim();
          const parsed = parseOutput(answer);
          if (parsed.skip) {
            store.markCompiled(entry.stem, [], nowIso());   // record it so it leaves the queue
            return finish(() => resolve({ stem: entry.stem, pages: [], skipped: true }));
          }
          if (!parsed.files.length)
            return finish(() => reject(new Error('Compile produced no wiki file blocks.')));
          const written = [];
          for (const f of parsed.files) {
            try { written.push(store.writePage(f.path, f.content)); }
            catch (e) { ctx.log && ctx.log('wiki write failed: ' + e.message); }
          }
          if (!written.length) return finish(() => reject(new Error('No pages could be written.')));
          store.markCompiled(entry.stem, written, nowIso());
          finish(() => resolve({ stem: entry.stem, pages: written, skipped: false }));
        } else if (event.type === 'dead') {
          finish(() => reject(new Error('Compile seat exited before finishing.')));
        }
      };

      const ctrl = ctx.seats.startDisposable({ kickoff, onEvent });
      const timer = setTimeout(() => finish(() => reject(new Error('Compile timed out.'))), COMPILE_TIMEOUT_MS);
      active = { controller: ctrl, timer, stem: entry.stem };
    });
  }

  async function runQueue(all) {
    if (active) { ctx.bus.post('toast', { text: 'A compile is already running.' }); return; }
    stopAll = false;
    let q = store.queue();
    if (!q.length) { ctx.bus.post('toast', { text: 'Nothing to compile — queue is empty (no tokens spent).' }); postStatus(); return; }
    do {
      const entry = q[0];
      try {
        const r = await compileOne(entry);
        ctx.bus.post('wikiCompileStatus', {
          phase: 'done', stem: r.stem, pages: r.pages, skipped: r.skipped,
        });
      } catch (err) {
        ctx.bus.post('wikiCompileStatus', { phase: 'error', stem: entry.stem, error: err.message });
        ctx.bus.post('toast', { text: 'Compile failed: ' + err.message });
        break;   // leave the entry in the queue; don't thrash
      }
      postStatus();
      if (!all || stopAll) break;
      q = store.queue();
    } while (q.length);
    ctx.bus.post('wikiCompileStatus', { phase: 'idle' });
    postStatus();
  }

  // ---- hub capability: the memory sink -------------------------------------
  // Other main-side modules (war room, briefs, the seat-wrap capture) feed the
  // wiki through this DIRECT door — bus posts from main never reach main
  // handlers, so wikiIngest-over-bus was unreachable for them. Pure code, no
  // model spend: entries land in raw/ and wait for the operator-driven compile.
  if (ctx.hub && typeof ctx.hub.provide === 'function') {
    ctx.hub.provide('wiki.ingest', ({ title, text } = {}) => {
      const t = String(title || '').trim() || 'entry';
      const body = String(text || '');
      if (!body.trim()) return null;
      const stem = store.ingest(t, body);
      postStatus();
      return stem;
    });
  }

  // ---- bus verbs ----
  ctx.bus.on('wikiStatus', () => postStatus());
  ctx.bus.on('wikiIngest', (m) => {
    const title = (m && m.title || '').trim() || 'entry';
    const text = (m && m.text) || '';
    if (!text.trim()) { ctx.bus.post('toast', { text: 'Nothing to add — the entry is empty.' }); return; }
    const stem = store.ingest(title, text);
    ctx.bus.post('toast', { text: 'Added entry: ' + stem });
    postStatus();
  });
  ctx.bus.on('wikiCompileNext', () => runQueue(false));
  ctx.bus.on('wikiCompileAll', () => runQueue(true));

  // Transcript -> wiki bridge. Operator-driven: fire `wikiDigestSeat` with a
  // sessionId (and optional title) and a disposable haiku reads that chat's
  // JSONL transcript, writes a summary, and ingests it as a raw entry that the
  // usual compile flow can then promote. Kept manual (no seatClose auto-hook)
  // so throwaway seats don't spend tokens on close.
  ctx.bus.on('wikiDigestSeat', (m) => {
    const sessionId = String((m && m.sessionId) || '').trim();
    if (!sessionId) { ctx.bus.post('toast', { text: 'Digest needs a sessionId.' }); return; }
    if (typeof ctx.seats.readTranscript !== 'function') {
      ctx.bus.post('toast', { text: 'Transcript service unavailable — cannot digest.' });
      return;
    }
    const bf = ctx.seats.readTranscript(sessionId, 400);
    if (!bf || !bf.messages.length) {
      ctx.bus.post('toast', { text: 'No transcript found for that session.' });
      return;
    }
    // Cap at ~60k chars so the digest prompt itself stays bounded; the model
    // sees the tail of the chat, which is where decisions land.
    const joined = bf.messages
      .map((x) => (x.type === 'user' ? '**operator:** ' : '**seat:** ') + x.text)
      .join('\n\n');
    const trimmed = joined.length > 60000 ? joined.slice(-60000) : joined;
    const title = String((m && m.title) || '').trim() ||
      ('seat-' + sessionId.slice(0, 8));
    const prompt =
      'Digest this chat transcript into a concise wiki entry (200-500 words). ' +
      'Capture: what was decided, files/paths touched, outcomes, and any ' +
      'follow-ups. Skip small talk and tool chatter. Return ONLY markdown ' +
      '(no preamble, no code fence).\n\n' + trimmed;

    let buf = '', delta = '', done = false;
    const finish = (ok, text) => {
      if (done) return; done = true;
      try { ctrl.close(); } catch { /* */ }
      if (!ok || !text) {
        ctx.bus.post('toast', { text: 'Digest produced nothing.' });
        return;
      }
      const stem = store.ingest(title, text);
      ctx.bus.post('toast', { text: 'Digested → wiki entry: ' + stem });
      postStatus();
    };
    const ctrl = ctx.seats.startDisposable({
      model: 'haiku',
      onEvent: (ev) => {
        if (!ev || done) return;
        if (ev.type === 'text') buf += (buf ? '\n\n' : '') + (ev.text || '');
        else if (ev.type === 'delta') delta += ev.text || '';
        else if (ev.type === 'result') finish(ev.ok !== false, (buf || delta).trim());
        else if (ev.type === 'dead') finish(false, '');
      },
    });
    ctrl.send(prompt);
    ctx.bus.post('toast', { text: 'Digesting session ' + sessionId.slice(0, 8) + '…' });
  });

  ctx.bus.on('wikiStop', () => {
    stopAll = true;
    if (active) { try { active.controller.close(); } catch { /* */ } active = null; }
    ctx.bus.post('wikiCompileStatus', { phase: 'idle' });
    postStatus();
  });
  ctx.bus.on('wikiReadPage', (m) => {
    try { ctx.bus.post('wikiPage', { name: m.name, content: store.readPage(m.name) }); }
    catch (e) { ctx.bus.post('toast', { text: 'Cannot open page: ' + e.message }); }
  });
  ctx.bus.on('wikiSearch', (m) => {
    ctx.bus.post('wikiSearchResult', { term: m && m.term, results: store.searchPages(m && m.term) });
  });
  ctx.bus.on('wikiSetVoice', (m) => {
    const c = loadCfg(); c.voice = (m && m.persona || '').trim(); saveCfg(c);
    ctx.bus.post('toast', { text: c.voice ? ('Compile voice: ' + c.voice) : 'Compile voice cleared.' });
    postStatus();
  });
}

module.exports = { register, _internals: { COMPILE_TIMEOUT_MS } };
