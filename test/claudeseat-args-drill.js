// Apex — headless drill for the Claude lane's CLI argument builder. Guards the
// permission-mode compatibility mapping: the `claude` CLI renamed the old
// `manual` mode to `default` and now REJECTS `manual`, so buildArgs must never
// emit it. No Electron, no spawn.
'use strict';

const assert = require('assert');
const { buildArgs } = require('../main/engine/claudeSeat');

let pass = 0;
const ok = (label) => { console.log('PASS  ' + label); pass++; };

// The CLI's own allowlist (from its error message when an invalid value is passed).
const VALID = new Set(['acceptEdits', 'auto', 'bypassPermissions', 'default', 'dontAsk', 'plan']);
const modeOf = (opts) => {
  const a = buildArgs(Object.assign({ tools: '' }, opts));
  return a[a.indexOf('--permission-mode') + 1];
};

// 1. the bug: internal `manual` must translate to the CLI's `default`
assert.equal(modeOf({ permissionMode: 'manual' }), 'default', 'manual -> default');
ok('1 internal `manual` maps to the CLI `default` (never the rejected `manual`)');

// 2. absent permissionMode also falls back to a valid mode
assert.equal(modeOf({}), 'default', 'undefined -> default');
ok('2 missing permission mode falls back to `default`');

// 3. every other Apex mode is already a valid CLI value and passes through untouched
for (const m of ['auto', 'acceptEdits', 'dontAsk', 'bypassPermissions']) {
  assert.equal(modeOf({ permissionMode: m }), m, m + ' passes through');
}
ok('3 auto/acceptEdits/dontAsk/bypassPermissions pass through unchanged');

// 4. whatever buildArgs emits is ALWAYS a value the CLI accepts
for (const m of ['manual', undefined, 'auto', 'acceptEdits', 'dontAsk', 'bypassPermissions']) {
  assert.ok(VALID.has(modeOf({ permissionMode: m })), 'emitted mode for ' + m + ' is CLI-valid');
}
ok('4 buildArgs never emits a permission-mode the CLI would reject');

// 5. model boundary: the CLI resolves opus/sonnet/haiku aliases but NOT `fable`
//    (wire-verified 2026-07-25: `--model fable` -> "may not exist or you may not
//    have access"; `--model claude-fable-5` -> answers). Translate at the boundary.
const modelOf = (opts) => {
  const a = buildArgs(Object.assign({ tools: '' }, opts));
  const i = a.indexOf('--model');
  return i === -1 ? null : a[i + 1];
};
assert.equal(modelOf({ model: 'fable' }), 'claude-fable-5', 'fable -> full id');
for (const m of ['opus', 'sonnet', 'haiku']) {
  assert.equal(modelOf({ model: m }), m, m + ' passes through');
}
assert.equal(modelOf({}), null, 'no model -> no --model arg');
ok('5 `fable` maps to claude-fable-5 at the CLI boundary; real aliases pass through');

// 6. MCP tool budget: `--tools ""` strips only BUILT-IN tools — MCP schemas ride
//    every turn regardless (wire-measured 2026-07-25: a "tool-less" War Room
//    disposable still carried 45 MCP tools). Denial is per-SERVER-prefix.
const deniedIn = (opts) => {
  const a = buildArgs(Object.assign({ tools: '' }, opts));
  const i = a.indexOf('--disallowed-tools');
  return i === -1 ? [] : a[i + 1].split(',');
};
const NON_CODE = ['mcp__claude_ai_Gmail', 'mcp__claude_ai_Google_Calendar',
                  'mcp__claude_ai_Google_Drive', 'mcp__claude_ai_Sentry'];

for (const s of NON_CODE) {
  assert.ok(deniedIn({}).includes(s), 'disposable denies ' + s);
  assert.ok(deniedIn({ tools: undefined }).includes(s), 'working seat denies ' + s);
}
ok('6 personal-productivity MCP servers are denied on every seat');

// 7. A WORKING seat keeps code intelligence; a DISPOSABLE keeps nothing.
const working = deniedIn({ tools: undefined });
assert.ok(!working.includes('mcp__graphify'), 'working seat keeps graphify');
assert.ok(!working.includes('mcp__serena'), 'working seat keeps serena');
const disposable = deniedIn({ tools: '' });
assert.ok(disposable.includes('mcp__graphify'), 'disposable sheds graphify');
assert.ok(disposable.includes('mcp__serena'), 'disposable sheds serena');
ok('7 working seats keep graphify/serena; disposables shed every MCP server');

// 8. A bare "mcp__" would match NOTHING (verified against the CLI) — the denial
//    list must always carry full server prefixes.
for (const entry of deniedIn({}).concat(deniedIn({ tools: undefined })))
  assert.ok(entry.length > 'mcp__'.length && entry.startsWith('mcp__'),
    'denial entry is a real server prefix: ' + entry);
ok('8 every denial entry is a full server prefix, never a bare "mcp__"');

console.log('\nclaudeseat args drill: PASS (' + pass + '/8)');
