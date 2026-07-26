// Apex — the code-graph lane. graphify builds a dependency/symbol graph of a
// repo into <project>/graphify-out/ (graph.json + GRAPH_REPORT.md). Seats reach
// it two ways: the graphify MCP server's tools (already user-scoped, so every
// seat inherits them) and the repo-brief pointer seats.js adds to their kickoff.
//
// This module owns only the BUILD side: is there a graph, is it stale, and the
// operator-driven refresh. Deliberately ON DEMAND — `graphify update` walks the
// whole tree, so it runs when the operator asks, never on a timer or a watcher.
// It needs no LLM (pure AST re-extraction), so a refresh costs seconds, not tokens.
'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

// Directories that never contain source worth graphing. Walking node_modules on
// a status check would cost more than the rebuild it is meant to advise about.
const SKIP_DIRS = new Set([
  'node_modules', '.git', 'graphify-out', 'dist', 'build', 'out', 'coverage',
  '.serena', '.claude', '.worktrees', '.venv', 'venv', '__pycache__', '.next', '.cache',
]);
const CODE_EXT = new Set([
  '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.py', '.go', '.rs', '.rb', '.php',
  '.java', '.kt', '.swift', '.cs', '.c', '.h', '.cc', '.cpp', '.hpp', '.css', '.html',
  '.md', '.json', '.yml', '.yaml', '.sh', '.ps1',
]);
const MAX_SCAN = 6000;          // hard ceiling: a status check must stay instant
const REFRESH_TIMEOUT_MS = 10 * 60 * 1000;

let deps = null;                // { bus, log, activeProject }
let running = null;             // { child, project, started }

const outDir = (project) => path.join(project, 'graphify-out');
const graphFile = (project) => path.join(outDir(project), 'graph.json');

// Newest source mtime under the project, bounded. Returns 0 when nothing scans.
function newestSourceMs(root) {
  let newest = 0, scanned = 0;
  const walk = (dir) => {
    if (scanned >= MAX_SCAN) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (scanned >= MAX_SCAN) return;
      if (e.name.startsWith('.') && e.isDirectory() && !SKIP_DIRS.has(e.name)) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name)) continue;
        walk(full);
      } else if (CODE_EXT.has(path.extname(e.name).toLowerCase())) {
        scanned += 1;
        try { const m = fs.statSync(full).mtimeMs; if (m > newest) newest = m; } catch { /* vanished */ }
      }
    }
  };
  walk(root);
  return newest;
}

// Cheap, honest status. Never parses graph.json (multi-MB); the manifest is the
// per-file index graphify itself keeps, so its key count IS the indexed total.
function status(project) {
  const base = { project: project || '', running: !!running, present: false };
  if (!project) return base;
  let st;
  try { st = fs.statSync(graphFile(project)); } catch { return base; }
  let indexed = 0;
  try {
    indexed = Object.keys(JSON.parse(
      fs.readFileSync(path.join(outDir(project), 'manifest.json'), 'utf8'))).length;
  } catch { /* manifest optional */ }
  const newest = newestSourceMs(project);
  return {
    ...base,
    present: true,
    builtMs: st.mtimeMs,
    ageMs: Date.now() - st.mtimeMs,
    indexed,
    // stale = a source file has changed since the graph was written
    stale: newest > st.mtimeMs,
  };
}

function post(project) {
  if (!deps) return;
  deps.bus.post('graphifyState', status(project || deps.activeProject()));
}

function refresh(project) {
  if (!deps) return;
  const target = project || deps.activeProject();
  if (running) { deps.bus.post('toast', { text: 'A graph rebuild is already running.' }); return; }
  if (!target || !fs.existsSync(target)) {
    deps.bus.post('toast', { text: 'Pick a project first — no folder to graph.' });
    return;
  }
  let child;
  try {
    // shell:true — graphify is a .exe on PATH; Windows resolution needs it
    child = spawn('graphify', ['update', target], { cwd: target, shell: true });
  } catch (e) {
    deps.bus.post('toast', { text: 'Could not start graphify: ' + e.message });
    return;
  }
  running = { child, project: target, started: Date.now() };
  deps.bus.post('graphifyState', { ...status(target), running: true, phase: 'running' });
  deps.bus.post('toast', { text: 'Rebuilding the code graph for ' + path.basename(target) + '…' });

  let tail = '';
  const take = (b) => { tail = (tail + b.toString()).slice(-4000); deps.log('[graphify] ' + b.toString().trim()); };
  child.stdout.on('data', take);
  child.stderr.on('data', take);

  const timer = setTimeout(() => {
    deps.log('[graphify] timeout — killing');
    try { child.kill(); } catch { /* already gone */ }
  }, REFRESH_TIMEOUT_MS);

  const done = (code) => {
    if (!running) return;                       // already settled
    clearTimeout(timer);
    running = null;
    // graphify reports its own totals on the last useful line
    const hit = /Rebuilt:\s*([\d,]+)\s*nodes,\s*([\d,]+)\s*edges/i.exec(tail);
    const okRun = code === 0;
    deps.bus.post('graphifyState', { ...status(target), phase: okRun ? 'done' : 'error',
                                     summary: hit ? (hit[1] + ' nodes, ' + hit[2] + ' edges') : '',
                                     error: okRun ? '' : ('graphify exited ' + code) });
    deps.bus.post('toast', {
      text: okRun
        ? ('Code graph updated' + (hit ? ' — ' + hit[1] + ' nodes, ' + hit[2] + ' edges' : '') + '.')
        : ('Graph rebuild failed (exit ' + code + '). See the seats log.'),
    });
  };
  child.on('close', done);
  child.on('error', (e) => { deps.log('[graphify] spawn error: ' + e.message); done(-1); });
}

function register(d) {
  deps = Object.assign({ log: () => {}, activeProject: () => '' }, d);
  deps.bus.on('graphifyStatus', (m) => post(m && m.project));
  deps.bus.on('graphifyRefresh', (m) => refresh(m && m.project));
}

function dispose() {
  if (running) { try { running.child.kill(); } catch { /* shutting down */ } running = null; }
}

module.exports = { register, dispose, _drill: { status, newestSourceMs, SKIP_DIRS } };
