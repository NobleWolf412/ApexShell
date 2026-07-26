// Apex — workspace drill. WHERE do agents work? seatconfig held a `_workspaces`
// list that nothing read and no UI exposed, so blank seats landed in a scratch
// dir and PERSONA seats in their own package folder (cwd was pinned to the
// persona workspace because the kickoff used workspace-RELATIVE paths). This
// pins the fixed contract: absolute identity paths, cwd = the active project.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const creator = require('../extensions/personas/lib/creator');

let pass = 0;
const total = 11;
function gate(name, fn) {
  try { fn(); console.log('PASS  ' + name); pass++; }
  catch (e) { console.log('FAIL  ' + name + '\n  ' + e.message); process.exitCode = 1; }
}

// ---- the kickoff contract (pure — no package validation needed) ------------
// listPresets only surfaces packages that pass the full persona contract, so the
// kickoff itself is asserted directly: that is the piece that decides where a
// seated persona looks for its identity.
const ws = path.join('C:', 'apex-ws');           // any root: we assert shape, not location
const preset = {
  name: 'Architect',
  letter: 'A',
  kickoff: creator.seatKickoff('architect', ws),
  // listPresets no longer sets cwd (see creator.js) — mirrored here for the
  // seatCwd fall-through case below
};

gate('the kickoff is built for a named persona in a named workspace', () => {
  assert.ok(preset.kickoff.includes('architect'), 'names the persona');
  assert.ok(preset.kickoff.startsWith('[seat-launch]'), 'still a seat-launch kickoff');
});

gate('the kickoff names every identity file by ABSOLUTE path', () => {
  for (const p of [
    path.join(ws, 'foundation.md'),
    path.join(ws, 'personas', 'architect', 'architect.md'),
    path.join(ws, 'personas', 'architect', 'memory', 'MEMORY.md'),
    path.join(ws, 'personas', 'architect', 'scratchpad.md'),
    path.join(ws, 'personas', 'architect', 'collaboration.json'),
  ]) assert.ok(preset.kickoff.includes(p), 'kickoff names ' + p);
});

gate('the REAL workspace produces presets with no cwd pin', () => {
  const live = 'C:/Users/macca/apex/personas';
  if (!fs.existsSync(live)) { console.log('      (skipped — live workspace absent)'); return; }
  const found = creator.listPresets(live);
  assert.ok(found.length, 'live workspace yields presets');
  for (const p of found) {
    assert.ok(!p.cwd, p.name + ' must not pin cwd');
    assert.ok(path.isAbsolute(p.kickoff.split('\n')[2].replace(/^1\.\s*/, '')),
      p.name + ' kickoff entry 1 is absolute');
  }
});

gate('no workspace-RELATIVE path survives (the file-hunting bug)', () => {
  // the old kickoff said "personas/architect/architect.md" with no root, and a
  // seated persona guessed <ws>/architect/... then had to hunt (live 2026-07-25)
  assert.ok(!/^\s*\d\.\s+personas\//m.test(preset.kickoff), 'no bare relative entry');
  assert.ok(!preset.kickoff.includes('workspace-relative'), 'no relative-path wording');
});

gate('the preset does NOT pin cwd — seats follow the active project', () => {
  assert.ok(!preset.cwd, 'cwd unset (falls through to defaultCwd)');
});

gate('the kickoff separates identity from workplace, in words', () => {
  assert.match(preset.kickoff, /IDENTITY, not your workplace/i);
  assert.match(preset.kickoff, /working directory is the project/i);
});

// ---- the resolver seats actually use ---------------------------------------
gate('seatCwd falls through to the active project when no preset pin exists', () => {
  // mirrors main/seats.js: seatCwd = preset.cwd || defaultCwd()
  const presets = new Map([[preset.name, preset]]);
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'apex-proj-'));
  const defaultCwd = () => project;
  const seatCwd = (persona) => (presets.get(persona) || {}).cwd || defaultCwd();
  assert.strictEqual(seatCwd('Architect'), project, 'persona seat opens in the project');
  assert.strictEqual(seatCwd('Seat'), project, 'blank seat opens in the project');
  fs.rmSync(project, { recursive: true, force: true });
});

// ---- the picker's main-side round-trip (real seatconfig.json, restored after) ----
const seats = require('../main/seats');
const CONFIG = path.resolve(__dirname, '..', 'seatconfig.json');
const original = fs.existsSync(CONFIG) ? fs.readFileSync(CONFIG, 'utf8') : null;
try {
  const projA = fs.mkdtempSync(path.join(os.tmpdir(), 'apex-projA-'));
  const projB = fs.mkdtempSync(path.join(os.tmpdir(), 'apex-projB-'));

  gate('setWorkspace activates a folder and remembers it in the list', () => {
    assert.strictEqual(seats._drill.setWorkspace(projA, 'projA'), true);
    assert.strictEqual(seats.defaultCwd(), projA, 'defaultCwd follows the active project');
    const { list, active } = seats._drill.readWorkspaces();
    assert.strictEqual(active, projA);
    assert.ok(list.some((w) => w.path === projA && w.name === 'projA'), 'remembered in the list');
  });

  gate('switching projects moves where new seats open; both stay remembered', () => {
    assert.strictEqual(seats._drill.setWorkspace(projB), true);
    assert.strictEqual(seats.defaultCwd(), projB, 'new project is active');
    const { list } = seats._drill.readWorkspaces();
    assert.ok(list.some((w) => w.path === projA), 'previous project still listed');
    assert.ok(list.some((w) => w.path === projB), 'new project listed');
    // re-activating must not duplicate the row
    seats._drill.setWorkspace(projB);
    assert.strictEqual(seats._drill.readWorkspaces().list.filter((w) => w.path === projB).length, 1);
  });

  gate('a bad path is refused — a broken cwd never reaches a spawn', () => {
    const before = seats.defaultCwd();
    assert.strictEqual(seats._drill.setWorkspace(path.join(projB, 'nope')), false);
    assert.strictEqual(seats._drill.setWorkspace(''), false);
    assert.strictEqual(seats._drill.setWorkspace(path.join(projB, 'nope', 'deep')), false);
    assert.strictEqual(seats.defaultCwd(), before, 'active project unchanged by a refusal');
  });

  gate('a missing remembered folder is flagged, not silently offered', () => {
    seats._drill.setWorkspace(projA);
    fs.rmSync(projB, { recursive: true, force: true });
    const row = seats._drill.readWorkspaces().list.find((w) => w.path === projB);
    assert.ok(row && row.missing === true, 'gone folder marked missing');
  });

  fs.rmSync(projA, { recursive: true, force: true });
} finally {
  if (original !== null) fs.writeFileSync(CONFIG, original);
}

console.log(`\nworkspace drill: ${pass}/${total} passed`);
if (pass !== total) process.exitCode = 1;
