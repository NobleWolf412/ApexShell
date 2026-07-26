// Apex — the capability hub: direct main->main doors between modules and
// extensions. The bus CANNOT do this job: main-side bus.post() delivers to the
// renderer + sinks only, never to main's own handlers (the relay trap that
// killed briefConvene, 2026-07-25). Anything one main-side module offers to
// another registers here as a named function; callers look it up at CALL time,
// so provider/consumer load order never matters.
//
// Soft by design: calling a capability nobody provides returns null — a
// missing optional integration (e.g. the wiki extension removed) must never
// take a caller down.
'use strict';

const providers = new Map();   // name -> fn

function provide(name, fn) {
  if (typeof name === 'string' && name && typeof fn === 'function')
    providers.set(name, fn);
}

function call(name, arg) {
  const fn = providers.get(name);
  if (!fn) return null;
  try { return fn(arg); }
  catch (e) { console.error('[hub] ' + name + ' failed:', e.message); return null; }
}

const has = (name) => providers.has(name);

// drills only — lets a test reset the singleton between cases
function _reset() { providers.clear(); }

module.exports = { provide, call, has, _reset };
