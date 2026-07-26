// Apex — code-graph lane drill. Covers the status side (present / age / stale /
// indexed count) and the operator-driven refresh round-trip, including the guard
// rails: no project, double-run, and a bounded scan that never walks node_modules.
// The live rebuild leg is skipped unless the graphify CLI is on PATH.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const { execSync } = require('child_process');

const graphify = require('../main/graphify');

let pass = 0, planned = 0;
function gate(name, fn) {
  planned++;
  try { fn(); console.log('PASS  ' + name); pass++; }
  catch (e) { console.log('FAIL  ' + name + '\n  ' + e.message); process.exitCode = 1; }
}

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'apex-gf-drill-'));
const proj = path.join(scratch, 'proj');
fs.mkdirSync(path.join(proj, 'src'), { recursive: true });
fs.writeFileSync(path.join(proj, 'src', 'a.js'), 'module.exports = 1;\n');

const posts = [];
const handlers = {};
const bus = {
  on: (t, fn) => { (handlers[t] || (handlers[t] = [])).push(fn); },
  post: (t, p) => { posts.push({ t, p }); },
};
const route = (t, p) => (handlers[t] || []).forEach((fn) => fn(p));
const last = (t) => { for (let i = posts.length - 1; i >= 0; i--) if (posts[i].t === t) return posts[i].p; return null; };

let active = proj;
graphify.register({ bus, log: () => {}, activeProject: () => active });

gate('no graph yet → present:false, and it says so rather than guessing', () => {
  route('graphifyStatus', {});
  const s = last('graphifyState');
  assert.strictEqual(s.present, false);
  assert.strictEqual(s.running, false);
  assert.strictEqual(s.project, proj);
});

// fake a built graph: graph.json + the manifest graphify keeps per file
const outDir = path.join(proj, 'graphify-out');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'graph.json'), '{"nodes":[]}');
fs.writeFileSync(path.join(outDir, 'manifest.json'),
  JSON.stringify({ 'src/a.js': { mtime: 1 }, 'src/b.js': { mtime: 2 } }));

gate('a built graph reports age and the indexed-file count from the manifest', () => {
  route('graphifyStatus', {});
  const s = last('graphifyState');
  assert.strictEqual(s.present, true);
  assert.strictEqual(s.indexed, 2, 'manifest key count is the indexed total');
  assert.ok(s.ageMs >= 0 && s.ageMs < 60000, 'age is fresh');
});

gate('untouched sources → not stale', () => {
  route('graphifyStatus', {});
  assert.strictEqual(last('graphifyState').stale, false);
});

gate('a source edited AFTER the build → stale', () => {
  const future = new Date(Date.now() + 5000);
  fs.utimesSync(path.join(proj, 'src', 'a.js'), future, future);
  route('graphifyStatus', {});
  assert.strictEqual(last('graphifyState').stale, true, 'newer source marks the graph stale');
});

gate('a NEW file also marks it stale (not just edits to indexed files)', () => {
  const fresh = path.join(proj, 'src', 'brand-new.js');
  fs.writeFileSync(fresh, '// new\n');
  const future = new Date(Date.now() + 9000);
  fs.utimesSync(fresh, future, future);
  route('graphifyStatus', {});
  assert.strictEqual(last('graphifyState').stale, true);
});

gate('the scan skips node_modules (a status check must stay instant)', () => {
  const nm = path.join(proj, 'node_modules', 'junk');
  fs.mkdirSync(nm, { recursive: true });
  const planted = path.join(nm, 'huge.js');
  fs.writeFileSync(planted, '// vendor\n');
  const future = new Date(Date.now() + 60000);
  fs.utimesSync(planted, future, future);
  // rebuild the graph so nothing else is newer, then confirm the vendor file
  // (far in the future) does NOT drag the project into "stale"
  const now = new Date();
  for (const f of ['a.js', 'brand-new.js']) fs.utimesSync(path.join(proj, 'src', f), now, now);
  fs.writeFileSync(path.join(outDir, 'graph.json'), '{"nodes":[]}');
  route('graphifyStatus', {});
  assert.strictEqual(last('graphifyState').stale, false, 'node_modules is not part of staleness');
  assert.ok(graphify._drill.SKIP_DIRS.has('node_modules'));
  assert.ok(graphify._drill.SKIP_DIRS.has('graphify-out'), 'the output dir cannot make itself stale');
});

gate('refresh with no project set is refused, not spawned', () => {
  const before = active;
  active = '';
  posts.length = 0;
  route('graphifyRefresh', {});
  assert.match((last('toast') || {}).text || '', /Pick a project/i);
  active = before;
});

gate('refresh on a missing folder is refused', () => {
  const before = active;
  active = path.join(scratch, 'gone');
  posts.length = 0;
  route('graphifyRefresh', {});
  assert.match((last('toast') || {}).text || '', /Pick a project/i);
  active = before;
});

// ---- live leg: only when the real CLI is installed -------------------------
// MUST be async: the rebuild settles on the child's 'close' event, so a
// synchronous busy-wait would block the event loop and deadlock itself.
let haveCli = false;
try { execSync('graphify --help', { stdio: 'ignore', shell: true }); haveCli = true; } catch { /* absent */ }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  if (!haveCli) {
    console.log('SKIP  live rebuild (graphify CLI not on PATH)');
  } else {
    planned++;
    const liveProj = path.join(scratch, 'live');
    fs.mkdirSync(path.join(liveProj, 'src'), { recursive: true });
    fs.writeFileSync(path.join(liveProj, 'src', 'thing.js'),
      'function alpha(){ return beta(); }\nfunction beta(){ return 42; }\nmodule.exports={alpha,beta};\n');
    active = liveProj;
    posts.length = 0;
    route('graphifyRefresh', {});

    try {
      const started = last('graphifyState');
      assert.ok(started && started.running === true, 'refresh announces running immediately');

      // a second click while one runs must be refused, not spawn a rival
      posts.length = 0;
      route('graphifyRefresh', {});
      assert.match((last('toast') || {}).text || '', /already running/i);

      const t0 = Date.now();
      let final = null;
      while (Date.now() - t0 < 180000) {
        const s = last('graphifyState');
        if (s && s.running === false && (s.phase === 'done' || s.phase === 'error')) { final = s; break; }
        await sleep(500);
      }
      assert.ok(final, 'rebuild settled within 3 min');
      assert.strictEqual(final.phase, 'done', 'rebuild succeeded: ' + (final.error || ''));
      assert.ok(fs.existsSync(path.join(liveProj, 'graphify-out', 'graph.json')), 'graph.json written');
      assert.strictEqual(final.present, true);
      assert.strictEqual(final.stale, false, 'a fresh rebuild is not stale');
      console.log('PASS  live rebuild + double-run guard (' + (final.summary || 'no summary') + ')');
      pass++;
    } catch (e) {
      console.log('FAIL  live rebuild\n  ' + e.message);
      process.exitCode = 1;
    }
  }

  graphify.dispose();
  fs.rmSync(scratch, { recursive: true, force: true });
  console.log('\ngraphify drill: ' + pass + '/' + planned + ' passed');
  if (pass !== planned) process.exitCode = 1;
})();
