// Memory-spine drill — headless proof of the hub (direct main->main doors) and
// the wiki-as-memory-sink integrations: hub.call('wiki.ingest') lands a real
// raw entry, and a brief reaching 'built' archives its spec through the same
// door. No model, no Electron.
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');

const hub = require('../main/hub');
const wiki = require('../extensions/wiki/main');
const briefs = require('../main/briefs');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'memhub-drill-'));
const wikiState = path.join(scratch, 'wiki');
const briefsState = path.join(scratch, 'briefs');
fs.mkdirSync(wikiState, { recursive: true });

const posts = [];
const handlers = {};
const bus = {
  on: (t, fn) => { (handlers[t] || (handlers[t] = [])).push(fn); },
  post: (t, p) => { posts.push({ t, p }); },
};
const route = (t, p) => (handlers[t] || []).forEach((fn) => fn(p));
const lastPost = (t) => { for (let i = posts.length - 1; i >= 0; i--) if (posts[i].t === t) return posts[i].p; return null; };

// ---- 1: hub semantics -------------------------------------------------------
hub._reset();
assert.strictEqual(hub.call('nobody.home', {}), null, 'missing capability is a soft null');
hub.provide('echo', (x) => x + '!');
assert.strictEqual(hub.call('echo', 'hi'), 'hi!');
hub.provide('boom', () => { throw new Error('kaput'); });
assert.strictEqual(hub.call('boom', {}), null, 'a throwing provider is contained, not fatal');
console.log('1 OK  hub: soft miss, call, contained throw');

// ---- 2: wiki registers the sink; a hub ingest lands a real raw entry --------
wiki.register({ bus, hub, stateDir: wikiState, seats: { startDisposable: () => ({ send() {}, close() {} }) } });
assert(hub.has('wiki.ingest'), 'wiki provided its sink on the hub');
const stem = hub.call('wiki.ingest', { title: 'War Room — test topic', text: '# Ideas\n1. hum louder' });
assert(stem, 'ingest returned a stem');
const raw = fs.readFileSync(path.join(wikiState, 'store', 'raw', stem + '.md'), 'utf8');
assert(/hum louder/.test(raw), 'entry body on disk');
const st = lastPost('wikiStatus');
assert(st && st.queue && st.queue.some((e) => e.stem === stem), 'entry visible in the compile queue');
assert.strictEqual(hub.call('wiki.ingest', { title: 'empty', text: '   ' }), null, 'blank text refused');
console.log('2 OK  wiki sink: hub ingest -> raw entry on disk + queued for compile');

// ---- 3: a brief reaching built archives its spec through the same door ------
briefs.register({
  bus, stateDir: briefsState, log: () => {},
  host: { createDisposable: () => ({ send() {}, close() {} }) },
  createSeam: () => 'seamX',
  createBuilderSeat: () => 's1',
});
route('briefCreate', { title: 'Damper unit', spec: 'Add the damper.', cwd: scratch });
const briefId = lastPost('briefList').briefs[0].id;
const before = fs.readdirSync(path.join(wikiState, 'store', 'raw')).length;
route('briefStatus', { id: briefId, status: 'built', actor: 'operator' });
const rawFiles = fs.readdirSync(path.join(wikiState, 'store', 'raw'));
assert.strictEqual(rawFiles.length, before + 1, 'built brief produced one wiki entry');
const builtEntry = rawFiles.map((f) => fs.readFileSync(path.join(wikiState, 'store', 'raw', f), 'utf8'))
  .find((t) => /Damper unit/.test(t));
assert(builtEntry && /Add the damper\./.test(builtEntry), 'entry carries the final spec');
assert(/Decision trail/.test(builtEntry), 'entry carries the history trail');
assert(/archived to wiki/.test((lastPost('toast') || {}).text || ''), 'operator told about the archive');
// a second status flip to the SAME value must not double-archive
route('briefStatus', { id: briefId, status: 'built', actor: 'operator' });
assert.strictEqual(fs.readdirSync(path.join(wikiState, 'store', 'raw')).length, before + 1, 'no duplicate archive');
console.log('3 OK  built brief -> spec + decision trail archived once');

fs.rmSync(scratch, { recursive: true, force: true });
console.log('\nmemory-hub drill: PASS (3/3)');
