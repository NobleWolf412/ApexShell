// Apex — seat auto-title drill. The first real user turn names the chat, but
// invisible <apex-*> envelopes (todo brief, repo brief, seam brief/msg, the env
// reminder) ride that same turn as plumbing. Titling from the raw text made
// history a wall of "Architect — <apex-todo-brief> Seat todo li…" (2026-07-25).
// This pins the contract: the NAME comes from what the user actually typed.
'use strict';

const assert = require('assert');

let pass = 0;
const total = 7;
function gate(name, fn) {
  try { fn(); console.log('PASS  ' + name); pass++; }
  catch (e) { console.log('FAIL  ' + name + '\n  ' + e.message); process.exitCode = 1; }
}

// The exact titling logic from seatHost's seatSend case, isolated. Returns the
// title a seat would take, or null when the turn carries no user-authored text.
function titleFor(persona, text) {
  const named = text
    .replace(/<apex-[a-z-]+(?:\s[^>]*)?>[\s\S]*?<\/apex-[a-z-]+>/g, '')
    .replace(/^\s*<[^>]*>\s*/, '')
    .trim();
  if (text.includes('[seat-launch]') || !named) return null;
  const snip = named.replace(/\s+/g, ' ').slice(0, 30);
  return persona + ' — ' + snip + (named.length > 30 ? '…' : '');
}

// The real todo brief (main/todo.js briefText) — prepended to the FIRST send.
const TODO_BRIEF =
  '<apex-todo-brief>\n' +
  'Seat todo list — the user watches it live in a panel beside this chat: C:\\x\\y.json\n' +
  '- An <apex-todo-update> message means the user changed the list: re-read the file.\n' +
  '</apex-todo-brief>\n\n';

gate('a todo-briefed first turn is named by the USER text, not the envelope', () => {
  assert.strictEqual(titleFor('Architect', TODO_BRIEF + 'fix the printer'),
    'Architect — fix the printer');
});

gate('the envelope alone yields NO title (nothing user-authored to name it)', () => {
  assert.strictEqual(titleFor('Coder', TODO_BRIEF), null);
});

gate('a plain first turn still names the chat', () => {
  assert.strictEqual(titleFor('Auditor', 'audit the seam wiring'),
    'Auditor — audit the seam wiring');
});

gate('long user text is snipped at 30 chars with an ellipsis', () => {
  const t = titleFor('Seat', TODO_BRIEF + 'refactor the codex lane to share one app-server');
  assert.strictEqual(t, 'Seat — refactor the codex lane to sha…');   // exactly 30 chars of user text
});

gate('seam envelopes are plumbing too — the user line survives', () => {
  const seam = '<apex-seam-brief>\nYou have been joined to a SEAM titled "x".\n</apex-seam-brief>\n\n';
  assert.strictEqual(titleFor('Architect', seam + 'weigh in on the damper'),
    'Architect — weigh in on the damper');
});

gate('a [seat-launch] kickoff never becomes a title (with or without a repo brief)', () => {
  const kickoff = '[seat-launch] You are being seated as "architect".';
  const repoBrief = '\n\n<apex-repo-brief>\nThis repo has a knowledge graph.\n</apex-repo-brief>';
  assert.strictEqual(titleFor('Architect', kickoff), null);
  assert.strictEqual(titleFor('Architect', kickoff + repoBrief), null);
});

gate('an envelope with ATTRIBUTES is still plumbing (found in live history)', () => {
  // real shapes recovered from state/history.json, 2026-07-25
  const task = '<apex-task id="t-1784509914541-ab">\nDo the thing.\n</apex-task>\n\n';
  assert.strictEqual(titleFor('Coder', task + 'wire the allocator'),
    'Coder — wire the allocator');
  const handoff = '<apex-handoff-brief>\nThe user asked for X.\n</apex-handoff-brief>\n\n';
  assert.strictEqual(titleFor('Coder', handoff), null);
});

console.log(`\nseat title drill: ${pass}/${total} passed`);
if (pass !== total) process.exitCode = 1;
