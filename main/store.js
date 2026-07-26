// Apex — JSON state store + wire logs. Lives in app/state/ (gitignored, in
// the Apex tree — local state, never platform-locked; plan §3). Two jobs:
// the chat-history index (J16: capped per persona, survives restarts) and
// the seat wire log (the old "Apex Seat" output channel, now a file —
// debug-ready duty).
'use strict';

const fs = require('fs');
const path = require('path');

const STATE_DIR = path.join(__dirname, '..', 'state');
const LOG_DIR = path.join(STATE_DIR, 'logs');
const HISTORY_FILE = path.join(STATE_DIR, 'history.json');
const HISTORY_CAP = 12;   // per persona (J16)

function ensure(dir) { try { fs.mkdirSync(dir, { recursive: true }); } catch { /* exists */ } }

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJson(file, obj) {
  ensure(path.dirname(file));
  fs.writeFileSync(file, JSON.stringify(obj, null, 2));
}

/** Record (or retitle) a chat in the history index. */
function recordChat(persona, sessionId, title) {
  const h = readJson(HISTORY_FILE, {});
  const list = h[persona] || (h[persona] = []);
  const hit = list.find((e) => e.sessionId === sessionId);
  // A PLACEHOLDER MUST NEVER ERASE A REAL NAME. Seats record their starting
  // title on `init`, which on a resume was the bare persona — silently wiping
  // the name the chat had earned. Fixed at the source (seats.js passes the
  // stored title into a resume); this is the belt-and-braces (2026-07-13).
  if (hit) {
    const placeholder = !title || title === persona;
    if (!placeholder || !hit.title || hit.title === persona) hit.title = title;
    hit.ts = Date.now();
  }
  else {
    list.unshift({ sessionId, title, ts: Date.now() });
    if (list.length > HISTORY_CAP) list.length = HISTORY_CAP;
  }
  writeJson(HISTORY_FILE, h);
}

function chatHistory() { return readJson(HISTORY_FILE, {}); }

/** Append-only wire log, one file per day per name. Returns (line) => void. */
function openLog(name) {
  ensure(LOG_DIR);
  const file = path.join(LOG_DIR, `${name}-${new Date().toISOString().slice(0, 10)}.log`);
  const stream = fs.createWriteStream(file, { flags: 'a' });
  return (line) => {
    try { stream.write(new Date().toISOString().slice(11, 19) + ' ' + line + '\n'); }
    catch { /* a failed log line must never kill a seat */ }
  };
}

/**
 * Drop wire logs older than `days` days. Wire logs are debug-only (nothing
 * reads them back), so without a purge they accumulate indefinitely. Called
 * once at app start.
 */
function purgeLogs(days = 14) {
  let names = [];
  try { names = fs.readdirSync(LOG_DIR); } catch { return; }
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  for (const f of names) {
    if (!f.endsWith('.log')) continue;
    const p = path.join(LOG_DIR, f);
    try { if (fs.statSync(p).mtimeMs < cutoff) fs.unlinkSync(p); }
    catch { /* raced with a writer or already gone */ }
  }
}

module.exports = { recordChat, chatHistory, openLog, purgeLogs };
