import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { Config, findElectron, modeFromConfig, normalizeMode } from '../index.js';

// Tests call the production player and I/O helpers. No browser or React install
// is needed, and no alternate animation implementation is used in the harness.
const source = await readFile(new URL('../client.js', import.meta.url), 'utf8');
const EPOCH = 1_800_000_000_000;
const flush = () => new Promise((resolve) => setImmediate(resolve));
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function events() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { listeners.get(type)?.delete(fn); },
    dispatch(type, detail = {}) { for (const fn of [...(listeners.get(type) || [])]) fn({ type, ...detail }); },
    get listenerCount() { return [...listeners.values()].reduce((sum, set) => sum + set.size, 0); },
  };
}
function scheduler() {
  let now = 0, nextId = 0;
  const timers = new Map();
  return {
    get now() { return now; },
    get size() { return timers.size; },
    setTimeout(fn, delay = 0) {
      const id = ++nextId;
      timers.set(id, { fn, due: now + delay });
      return id;
    },
    setInterval(fn, delay) {
      const id = ++nextId, repeat = Math.max(1, delay);
      timers.set(id, { fn, due: now + repeat, repeat });
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    clearInterval(id) { timers.delete(id); },
    async advance(delta) {
      const end = now + delta;
      for (let count = 0; ; count++) {
        assert.ok(count < 1000, 'timer scheduling must not busy-loop');
        const next = [...timers.entries()].filter(([, item]) => item.due <= end)
          .sort((a, b) => a[1].due - b[1].due || a[0] - b[0])[0];
        if (!next) break;
        const [id, item] = next;
        now = item.due;
        if (item.repeat) item.due += item.repeat;
        else timers.delete(id);
        item.fn();
        await flush();
      }
      now = end;
      await flush();
    },
  };
}
function runtime({ fetch, Image, React = { createElement() {} } } = {}) {
  const timers = scheduler();
  const window = events(), document = events();
  document.hidden = false;
  let rawTime = 0, nextRaf = 0, plugin;
  const rafs = new Map();
  const requestAnimationFrame = (fn) => { const id = ++nextRaf; rafs.set(id, fn); return id; };
  const cancelAnimationFrame = (id) => rafs.delete(id);
  Object.assign(window, {
    innerWidth: 1280, innerHeight: 800, Image,
    setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout,
    setInterval: timers.setInterval, clearInterval: timers.clearInterval,
    requestAnimationFrame, cancelAnimationFrame,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    __ModuleLoader__: { load(def) { plugin = def.factory(() => React); } },
  });
  vm.runInNewContext(source, {
    window, document, fetch, Image, AbortController, console,
    location: { protocol: 'http:' },
    Date: class extends Date { static now() { return EPOCH + timers.now; } },
    performance: { now: () => rawTime },
    setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout,
    setInterval: timers.setInterval, clearInterval: timers.clearInterval,
    requestAnimationFrame, cancelAnimationFrame,
  }, { filename: 'client.js' });
  assert.ok(plugin?.motion, 'the plugin exposes its production motion helpers');
  return {
    plugin, motion: plugin.motion, timers, window, document, rafs,
    get rawTime() { return rawTime; },
    paintAt(t) {
      rawTime = t;
      const due = [...rafs.values()]; rafs.clear();
      for (const fn of due) fn(t);
    },
    setHidden(value) { document.hidden = value; document.dispatch('visibilitychange'); },
  };
}
function player(phase = 'idle', options = {}) {
  const h = runtime();
  const clock = h.motion.createClock();
  const spriteRef = { current: { style: {}, dataset: {} } };
  const stageRef = { current: { style: {}, dataset: {} } };
  const machineRef = { current: { phase, until: Infinity, data: { started: clock.now() } } };
  const posRef = { current: { x: 400, y: 300 } };
  const stop = h.motion.startPlayer({
    spriteRef, stageRef, machineRef, posRef, slotsRef: { current: {} },
    scale: 0.55, petW: 192 * 0.55, petH: 208 * 0.55,
    setPaint() {}, clock, ...options,
  });
  assert.equal(typeof stop, 'function');
  const cell = () => {
    const parts = spriteRef.current.style.backgroundPosition.split(' ').map(parseFloat);
    return { row: Math.round(-parts[1] / 208) || 0, col: Math.round(-parts[0] / 192) || 0 };
  };
  const advance = (ms, hz = 60) => {
    const end = h.rawTime + ms;
    while (h.rawTime < end - 1e-7) h.paintAt(Math.min(end, h.rawTime + 1000 / hz));
    return cell();
  };
  h.paintAt(0);
  return { ...h, clock, spriteRef, stageRef, machineRef, posRef, stop, cell, advance, paintAt: h.paintAt, setHidden: h.setHidden };
}

test('the current eight-frame timings and atlas geometry remain unchanged', async () => {
  const { LOOP, loopTotalMs } = runtime().motion;
  assert.equal(loopTotalMs(LOOP.waving), 880);
  assert.equal(loopTotalMs(LOOP.jumping), 760);
  assert.deepEqual(Array.from(LOOP.review.durations), [220, 240, 180, 260, 160, 260, 180, 220]);
  for (const [name, loop] of Object.entries(LOOP)) {
    assert.equal(loop.frames, 8, name + ' retains eight columns');
    assert.ok(loop.row >= 0 && loop.row < 11);
    if (loop.durations) assert.equal(loop.durations.length, loop.frames);
  }
  const png = await readFile(new URL('../assets/atlas.png', import.meta.url));
  assert.equal(png.subarray(1, 4).toString(), 'PNG');
  assert.equal(png.readUInt32BE(16), 192 * 8);
  assert.equal(png.readUInt32BE(20), 208 * 11);
});

test('the desktop carrier shares the production atlas vocabulary and frame sampler', () => {
  const { plugin } = runtime();
  const vocabulary = plugin.vocabulary;
  assert.ok(vocabulary, 'client.js exposes the desktop vocabulary');
  assert.equal(vocabulary.cellW, 192);
  assert.equal(vocabulary.cellH, 208);
  assert.equal(vocabulary.atlasW, 1536);
  assert.equal(vocabulary.atlasH, 2288);
  assert.equal(vocabulary.loop.runningLeft.mirror, undefined);
  assert.equal(vocabulary.loop.runningLeft.row, 2);
  assert.equal(vocabulary.loop.runningRight.row, 1);
  assert.equal(vocabulary.sampleFrame(vocabulary.loop.failed, 0, true), 0);
  assert.equal(vocabulary.sampleFrame(vocabulary.loop.failed, 10_000, true), 7);
  assert.equal(vocabulary.sampleFrame(vocabulary.loop.waving, vocabulary.loopTotalMs(vocabulary.loop.waving), false), 0);
  assert.equal(vocabulary.staging.grassMs, 1100);
});

test('the plugin registers a row configuration page and a volatile mode schema', () => {
  const { plugin } = runtime();
  const registrations = new Map();
  plugin.apply({
    slots: {
      inject(_name, register) { register(); },
      register(metadata, component) { registrations.set(metadata.name + ':' + (metadata.key ?? metadata.id), component); },
    },
    locale: { register() { return () => {}; } },
    effect(fn) { return fn(); },
  });
  assert.equal(typeof registrations.get('plugins.row.config:@local/nuozi-pet#nuozi-pet'), 'function');
  assert.equal(typeof registrations.get('shell.overlay:nuozi-pet'), 'function');
  assert.equal(modeFromConfig(Config({ mode: 'desktop' })), 'desktop');
  assert.equal(modeFromConfig(Config({})), 'dsh');
  assert.equal(normalizeMode('unexpected'), 'dsh');
});

test('Electron resolution fails clearly when the optional runtime is absent', async () => {
  const empty = await mkdtemp(join(tmpdir(), 'nuozi-no-electron-'));
  const previous = process.env.NUOZI_ELECTRON_PATH;
  delete process.env.NUOZI_ELECTRON_PATH;
  try {
    await assert.rejects(findElectron(empty), /electron-not-installed/);
  } finally {
    if (previous !== undefined) process.env.NUOZI_ELECTRON_PATH = previous;
    await rm(empty, { recursive: true, force: true });
  }
});

test('atlas requests use a versioned URL instead of reusing the old immutable cache key', (t) => {
  const h = player(); t.after(h.stop);
  const match = /url\(["']?([^"')]+)/.exec(h.spriteRef.current.style.backgroundImage);
  assert.ok(match, 'the actual painter requests the atlas');
  const url = new URL(match[1], 'http://test.invalid');
  assert.equal(url.pathname, '/nuozi-pet/assets/atlas.png');
  assert.ok(h.motion.ASSET_VERSION);
  assert.equal(url.searchParams.get('v'), String(h.motion.ASSET_VERSION));
});

test('a new instance of the same jump or wave starts its own complete cycle', (t) => {
  for (const [phase, elapsed] of [['jumping', 600], ['waving', 400]]) {
    const h = player(phase); t.after(h.stop);
    h.advance(elapsed);
    assert.ok(h.cell().col > 0, 'the previous action has visibly progressed');
    h.machineRef.current = { phase, until: h.clock.now() + 2000, data: { started: h.clock.now() } };
    h.advance(1);
    assert.equal(h.cell().col, 0, phase + ' restarts from the opening pose');
  }
});

test('two-cycle reactions finish on their last pose while the state tick catches up', (t) => {
  for (const [phase, loopName] of [['waving', 'waving'], ['busy', 'running']]) {
    const h = player(phase); t.after(h.stop);
    const cycle = h.motion.loopTotalMs(h.motion.LOOP[loopName]);
    h.machineRef.current.until = cycle * 2;
    h.advance(cycle + 20);
    assert.equal(h.cell().col, 0, phase + ' still plays its intended second cycle');
    h.advance(cycle - 40);
    assert.equal(h.cell().col, 7);
    h.advance(70);
    assert.equal(h.cell().col, 7, phase + ' does not flash its opening pose after the deadline');
  }
});

test('a delayed render does not jump from takeoff straight to the final landing pose', (t) => {
  const h = player('jumping'); t.after(h.stop);
  h.advance(220);
  assert.equal(h.cell().col, 2);
  const before = h.clock.now();
  h.paintAt(2200);
  assert.ok(h.clock.now() - before <= 50.001);
  assert.ok(h.cell().col < 5, 'the jump has not skipped its air poses');
  const observed = new Set([h.cell().col]);
  for (let i = 0; i < 50; i++) observed.add(h.advance(1000 / 60).col);
  for (const col of [3, 4, 5, 6, 7]) assert.ok(observed.has(col), 'jump pose ' + col + ' is displayed');
});

test('hidden time and explicit clock resets preserve the current visible pose', (t) => {
  const h = player('jumping'); t.after(h.stop);
  h.advance(220);
  const before = h.clock.now(), cell = h.cell();
  h.setHidden(true); h.paintAt(30220);
  assert.equal(h.clock.now(), before);
  h.setHidden(false); h.paintAt(30240);
  assert.equal(h.clock.now(), before, 'the first visible frame resets the elapsed-time baseline');
  assert.deepEqual(h.cell(), cell);
  h.paintAt(30260);
  assert.ok(h.clock.now() > before);
  const next = h.clock.now(); h.clock.reset(); h.paintAt(60260);
  assert.equal(h.clock.now(), next);
});

test('equal visible time moves the pet equally at 60 Hz and 120 Hz', (t) => {
  const positions = [60, 120].map((hz) => {
    const h = player('walk'); t.after(h.stop);
    h.machineRef.current.speed = 65; h.machineRef.current.direction = 1;
    h.advance(1000, hz);
    return h.posRef.current.x;
  });
  assert.ok(positions[0] > 450);
  assert.ok(Math.abs(positions[0] - positions[1]) < 0.01);
});

function spriteTransform(h) {
  const transform = h.spriteRef.current.style.transform;
  const match = /^translate3d\(([^)]+)\) scale\(([-\d.]+), ([-\d.]+)\)$/.exec(transform);
  assert.ok(match, 'the production sprite has a complete translate and scale transform');
  return { translate: match[1], liftY: parseFloat(match[1].split(',')[1]), x: Number(match[2]), y: Number(match[3]) };
}

test('left and right walking use independent eight-frame rows at 95 ms without flipping either image', (t) => {
  const right = player(), left = player();
  t.after(right.stop); t.after(left.stop);
  for (const [h, direction] of [[right, 1], [left, -1]]) {
    h.machineRef.current = { phase: 'walk', direction, speed: 0, until: Infinity, data: {} };
    h.advance(1);
  }
  for (let frame = 0; frame <= 8; frame++) {
    for (const h of [right, left]) h.advance(frame === 0 ? 47 : 95);
    assert.deepEqual(right.cell(), { row: 1, col: frame % 8 });
    assert.deepEqual(left.cell(), { row: 2, col: frame % 8 }, 'left uses its own gait row, including the loop return');
    const r = spriteTransform(right), l = spriteTransform(left);
    assert.ok(r.x > 0 && l.x > 0, 'both rows preserve their drawn orientation and lettering');
    assert.equal(l.x, r.x, 'both directions preserve horizontal size and transition easing');
    assert.equal(l.y, r.y, 'both directions preserve vertical size and transition easing');
    assert.equal(l.translate, r.translate, 'both directions retain the same center and ground position');
    assert.equal(left.stageRef.current.style.transform, right.stageRef.current.style.transform);
  }
});

test('walking, dragging, and both pacing states select independent directional rows and preserve travel direction', (t) => {
  for (const phase of ['walk', 'drag', 'working', 'waiting']) {
    const h = player(); t.after(h.stop);
    const data = phase === 'drag' ? { direction: -1 } : {};
    if (phase === 'working' || phase === 'waiting') {
      data.pace = { anchorX: 400, startX: 400, targetX: 100, speed: 60,
        pauseUntil: 0, returning: false, moving: true, dir: -1 };
    }
    h.machineRef.current = { phase, direction: -1, speed: 60, until: Infinity, data };
    h.advance(100);
    assert.equal(h.cell().row, 2, phase + ' samples the independent left-facing row');
    assert.ok(spriteTransform(h).x > 0, phase + ' preserves the left-facing drawing');
    if (phase === 'drag') assert.equal(h.posRef.current.x, 400, 'the painter does not move a held pet');
    else assert.ok(h.posRef.current.x < 400, phase + ' still travels left');
    const beforeTurn = h.posRef.current.x;
    if (data.pace) data.pace.targetX = 700;
    else if (phase === 'drag') data.direction = 1;
    else h.machineRef.current.direction = 1;
    h.advance(32);
    assert.equal(h.cell().row, 1);
    assert.ok(spriteTransform(h).x > 0, phase + ' preserves the right-facing drawing after turning');
    if (phase !== 'drag') assert.ok(h.posRef.current.x > beforeTurn, phase + ' travels right after turning');
  }
});

test('leaving the independent left gait selects the next action without flipping its image', (t) => {
  const h = player(); t.after(h.stop);
  for (const phase of ['idle', 'look', 'error', 'dad']) {
    h.machineRef.current = { phase: 'walk', direction: -1, speed: 0, until: Infinity, data: {} };
    h.advance(16);
    assert.equal(h.cell().row, 2, 'the preceding gait uses the independent left row');
    assert.ok(spriteTransform(h).x > 0, 'the preceding left gait is not mirrored');
    const started = h.clock.now();
    const data = { started, failAt: started + h.motion.GRASS_MS };
    if (phase === 'look') data.sweep = h.motion.buildLookSweep(800);
    h.machineRef.current = { phase, until: started + 5000, data };
    h.advance(16);
    assert.ok(spriteTransform(h).x > 0, phase + ' retains its drawn orientation');
    assert.ok(spriteTransform(h).y > 0);
    if (phase === 'idle') assert.equal(h.cell().row, 0);
    if (phase === 'look') assert.ok(h.cell().row === 9 || h.cell().row === 10);
    if (phase === 'error') assert.match(h.spriteRef.current.dataset.show, /grass\.png/);
    if (phase === 'dad') assert.match(h.spriteRef.current.dataset.show, /dad-0\.png/);
  }
});

test('the jump visibly rises 29.7px at default scale and lands within the existing 760ms cycle', (t) => {
  const h = player('jumping'); t.after(h.stop);
  const check = (advance, expectedY, col) => {
    h.advance(advance);
    assert.ok(Math.abs(spriteTransform(h).liftY - expectedY) < 0.011);
    assert.deepEqual(h.cell(), { row: 4, col });
  };
  check(180, 0, 2);
  check(95, -29.7 / Math.sqrt(2), 3);
  check(95, -29.7, 4);
  check(95, -29.7 / Math.sqrt(2), 4);
  check(95, 0, 6);
  check(200, 0, 7);
});

test('jump height follows display scale and respects the top viewport margin', (t) => {
  const scaled = player('jumping', { scale: 0.72, petW: 192 * 0.72, petH: 208 * 0.72 });
  t.after(scaled.stop);
  scaled.advance(370);
  assert.equal(spriteTransform(scaled).liftY, -38.88);

  for (const [top, expectedLift] of [[12, -8], [4, 0]]) {
    const h = player('jumping'); t.after(h.stop);
    h.posRef.current.y = top;
    h.advance(370);
    assert.equal(spriteTransform(h).liftY, expectedLift);
    assert.ok(top + spriteTransform(h).liftY >= 4, 'the sprite box stays inside the viewport');
    h.advance(190);
    assert.equal(spriteTransform(h).liftY, 0, 'limited jumps still finish the same landing');
  }
});

test('reduced-motion preference keeps the new jump lift disabled while retaining jump poses', (t) => {
  const h = player('jumping'); t.after(h.stop);
  h.window.matchMedia = () => ({ matches: true });
  h.advance(370);
  assert.equal(spriteTransform(h).liftY, 0);
  assert.deepEqual(h.cell(), { row: 4, col: 4 });
  h.advance(390);
  assert.equal(spriteTransform(h).liftY, 0);
  assert.deepEqual(h.cell(), { row: 4, col: 7 });
});

test('all production animation rows stay within the valid eight-column atlas grid', (t) => {
  for (const phase of ['idle', 'working', 'waiting', 'typing', 'waving', 'jumping', 'busy', 'walk']) {
    const h = player(phase); t.after(h.stop);
    for (let i = 0; i < 150; i++) {
      const { row, col } = h.advance(1000 / 60);
      assert.ok(Number.isInteger(row) && row >= 0 && row < 11, phase + ' row');
      assert.ok(Number.isInteger(col) && col >= 0 && col < 8, phase + ' column');
    }
  }
});

function poller() {
  const requests = [], states = [], errors = [];
  const h = runtime({ fetch(url, options) {
    const req = { ...deferred(), url, options };
    options.signal.addEventListener('abort', () => req.reject(new Error('Aborted')), { once: true });
    requests.push(req); return req.promise;
  } });
  const stop = h.motion.startHostPolling({ onState: (v) => states.push(v), onError: (v) => errors.push(v), pollMs: 1000 });
  return { ...h, requests, states, errors, stop,
    fail(i) { requests[i].reject(new Error('Offline')); },
    respond(i, body = { working: false }) { requests[i].resolve({ ok: true, json: async () => body }); },
  };
}

test('polling never overlaps an in-flight request or its pending JSON body', async (t) => {
  const h = poller(); t.after(h.stop);
  assert.equal(h.requests.length, 1);
  await h.timers.advance(2000);
  h.window.dispatch('online'); h.document.dispatch('visibilitychange');
  assert.equal(h.requests.length, 1);
  const body = deferred();
  h.requests[0].resolve({ ok: true, json: () => body.promise });
  await flush(); h.window.dispatch('online');
  assert.equal(h.requests.length, 1);
  body.resolve({ working: true, rev: 4 }); await flush();
  assert.equal(h.states.at(-1).rev, 4);
  await h.timers.advance(999); assert.equal(h.requests.length, 1);
  await h.timers.advance(1); assert.equal(h.requests.length, 2);
});

test('one continuous outage emits one error, and success resets the outage latch', async (t) => {
  const h = poller(); t.after(h.stop);
  for (let i = 0; i < 3; i++) {
    if (i) await h.timers.advance(1000);
    h.fail(i); await flush(); h.window.dispatch('offline');
  }
  assert.equal(h.errors.filter(Boolean).length, 1);
  await h.timers.advance(1000); h.respond(3, { working: true, rev: 10 }); await flush();
  assert.equal(h.errors.at(-1), null);
  await h.timers.advance(1000); h.fail(4); await flush();
  assert.equal(h.errors.filter(Boolean).length, 2);
  assert.equal(h.states.at(-1).rev, 10);
});

test('stopping polling aborts outstanding work and prevents late state writes', async () => {
  const h = poller();
  const body = deferred();
  h.requests[0].resolve({ ok: true, json: () => body.promise }); await flush();
  h.stop();
  assert.equal(h.requests[0].options.signal.aborted, true);
  body.resolve({ rev: 999 }); await flush();
  await h.timers.advance(10000);
  assert.equal(h.states.length, 0);
  assert.equal(h.errors.length, 0);
  assert.equal(h.requests.length, 1);
  assert.equal(h.window.listenerCount + h.document.listenerCount, 0);
});

test('a hung request times out and a later successful poll recovers', async (t) => {
  const h = poller(); t.after(h.stop);
  await h.timers.advance(4999); assert.equal(h.requests[0].options.signal.aborted, false);
  await h.timers.advance(1); assert.equal(h.requests[0].options.signal.aborted, true);
  assert.equal(h.errors.filter(Boolean).length, 1);
  await h.timers.advance(1000); h.respond(1); await flush();
  assert.equal(h.errors.at(-1), null);
  assert.equal(h.states.length, 1);
});

function assets() {
  const images = new Map();
  class FakeImage {
    constructor() { this.complete = false; this.naturalWidth = 0; this.decoding = null; }
    set src(url) { this.url = url; images.set(new URL(url, 'http://test.invalid').pathname.split('/').at(-1), this); }
    get src() { return this.url; }
    decode() { return this.decoding?.promise || Promise.resolve(); }
  }
  const h = runtime({ Image: FakeImage });
  return { ...h, images,
    preload(options) { return h.motion.preloadAssets((name) => '/assets/' + name, options); },
    async load(name, decoding) {
      const img = images.get(name); assert.ok(img, name + ' was requested');
      img.complete = true; img.naturalWidth = 192; img.decoding = decoding;
      img.onload?.(); await flush();
    },
  };
}

test('atlas readiness is reported after decode, before slow optional images finish', async () => {
  const h = assets(), progress = [], decoding = deferred();
  const completion = h.preload({ timeoutMs: 2000, onProgress: (items) => progress.push(Array.from(items, (item) => item.name)) });
  await h.load('atlas.png', decoding);
  assert.equal(progress.length, 0, 'download alone must not claim decoded readiness');
  decoding.resolve(); await flush();
  assert.ok(progress.some((names) => names.includes('atlas.png')));
  await h.timers.advance(2000);
  const result = await completion;
  assert.deepEqual(Array.from(result, (item) => item.name), ['atlas.png']);
  assert.equal(h.timers.size, 0);
});

test('missing optional images resolve with available assets; a missing atlas rejects', async () => {
  const good = assets();
  const completion = good.preload({ timeoutMs: 1000 });
  await good.load('atlas.png'); await good.load('grass.png');
  await good.timers.advance(1000);
  assert.deepEqual(Array.from(await completion, (item) => item.name).sort(), ['atlas.png', 'grass.png']);
  const bad = assets();
  const failed = bad.preload({ timeoutMs: 1000 });
  const rejection = assert.rejects(failed, /atlas|图集|加载失败/i);
  await bad.load('grass.png'); await bad.timers.advance(1000);
  await rejection;
});

// Minimal hook and DOM plumbing runs the actual slot component. Tests observe
// its rendered sprite and public event handlers, never private hook positions.
function hookRenderer() {
  const hooks = [], nodes = new Map();
  let cursor = 0, Component, active = false, queued = false, commits = [];
  const sameDeps = (a, b) => a && b && a.length === b.length && a.every((value, i) => Object.is(value, b[i]));
  const requestRender = () => {
    if (!active || queued) return;
    queued = true;
    Promise.resolve().then(() => { queued = false; if (active) render(); });
  };
  const effect = (kind, callback, deps) => {
    const index = cursor++, previous = hooks[index];
    if (previous && sameDeps(previous.deps, deps)) return;
    const current = hooks[index] = { deps, cleanup: previous?.cleanup };
    commits.push({ kind, run() { current.cleanup?.(); current.cleanup = callback(); } });
  };
  const React = {
    createElement(type, props, ...children) { return { type, props: props || {}, children }; },
    useRef(value) { const index = cursor++; return hooks[index] ||= { current: value }; },
    useState(initial) {
      const index = cursor++;
      if (!hooks[index]) {
        const state = hooks[index] = { value: typeof initial === 'function' ? initial() : initial };
        state.set = (next) => {
          const value = typeof next === 'function' ? next(state.value) : next;
          if (!Object.is(value, state.value)) { state.value = value; requestRender(); }
        };
      }
      return [hooks[index].value, hooks[index].set];
    },
    useEffect: (callback, deps) => effect('passive', callback, deps),
    useLayoutEffect: (callback, deps) => effect('layout', callback, deps),
  };
  function commit(tree) {
    if (!tree || typeof tree !== 'object') return;
    const { props, children } = tree;
    if (props.ref) {
      let node = props.ref.current;
      if (!node) {
        const captures = new Set();
        node = { ...events(), style: {}, dataset: {},
          setPointerCapture: (id) => captures.add(id),
          hasPointerCapture: (id) => captures.has(id),
          releasePointerCapture: (id) => captures.delete(id),
        };
        props.ref.current = node;
      }
      node.props = props;
      node.__ref = props.ref;
      Object.assign(node.style, props.style);
      if (props['data-mode'] !== undefined) node.dataset.mode = props['data-mode'];
      nodes.set(props.className, node);
    }
    for (const child of children.flat(Infinity)) commit(child);
  }
  function render() {
    cursor = 0; commits = [];
    const tree = Component();
    if (!tree) {
      for (const node of nodes.values()) if (node.__ref) node.__ref.current = null;
      nodes.clear();
    } else {
      commit(tree);
    }
    for (const kind of ['layout', 'passive']) {
      for (const entry of commits) if (entry.kind === kind) entry.run();
    }
  }
  return { React, nodes,
    mount(component) { Component = component; active = true; render(); },
    stop() { active = false; for (const hook of hooks) hook?.cleanup?.(); },
  };
}

async function mountedPet() {
  const renderer = hookRenderer();
  let host = { now: EPOCH, working: false }, responsesPaused = false;
  class DecodedImage {
    constructor() { this.complete = true; this.naturalWidth = 192; }
    set src(value) { this.url = value; Promise.resolve().then(() => this.onload?.()); }
    decode() { return Promise.resolve(); }
  }
  const h = runtime({ React: renderer.React, Image: DecodedImage,
    fetch(url, { signal }) {
      if (!responsesPaused) return Promise.resolve({ ok: true, json: async () => host });
      return new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('Aborted')), { once: true }));
    },
  });
  const stored = new Map();
  h.window.localStorage = { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) };
  let Component;
  h.plugin.apply({
    slots: {
      inject(name, register) { register(); },
      register(metadata, component) { if (metadata.name === 'shell.overlay') Component = component; },
    },
    locale: { register() { return () => {}; } },
    effect(fn) { return fn(); },
  });
  assert.equal(typeof Component, 'function', 'the production shell slot supplies the component');
  renderer.mount(Component);
  await flush(); h.paintAt(0); await flush();
  const stage = () => renderer.nodes.get('nuozi-pet-stage');
  const sprite = () => renderer.nodes.get('nuozi-pet-sprite');
  assert.ok(stage() && sprite(), 'decoded assets make the real component visible');
  const snapshot = () => {
    const parts = sprite().style.backgroundPosition.split(' ').map(parseFloat);
    return { time: h.timers.now, mode: stage().dataset.mode, src: sprite().style.backgroundImage,
      row: Math.round(-parts[1] / 208) || 0, col: Math.round(-parts[0] / 192) || 0 };
  };
  const frames = [];
  return { ...h, stage, sprite, frames, snapshot, stop: renderer.stop,
    async host(snapshot) {
      host = { now: EPOCH + h.timers.now, ...snapshot };
      h.window.dispatch('online'); await flush();
    },
    pauseResponses() { responsesPaused = true; },
    async advance(ms) {
      const end = h.timers.now + ms;
      while (h.timers.now < end) {
        const step = Math.min(10, end - h.timers.now);
        h.paintAt(h.timers.now + step);
        await h.timers.advance(step);
        frames.push(snapshot());
      }
      return snapshot();
    },
  };
}

test('the component queues one repeat jump and lets the current jump land first', async (t) => {
  const h = await mountedPet(); t.after(h.stop);
  h.stage().props.onDoubleClick();
  await h.advance(220);
  assert.equal(h.snapshot().col, 2);
  for (let i = 0; i < 3; i++) h.stage().props.onDoubleClick();
  await h.advance(530);
  assert.equal(h.snapshot().mode, 'jumping');
  assert.equal(h.snapshot().col, 7, 'repeated clicks do not restart the airborne jump');
  await h.advance(70);
  assert.equal(h.snapshot().mode, 'jumping');
  assert.equal(h.snapshot().col, 0, 'the queued jump starts after landing');
  await h.advance(740);
  assert.equal(h.snapshot().col, 7, 'the queued jump also reaches its landing pose');
  await h.advance(580);
  assert.equal(h.snapshot().mode, 'idle', 'multiple clicks queue only one extra jump');
});

test('an error waits for landing and plays a full local reaction despite its old event timestamp', async (t) => {
  const h = await mountedPet(); t.after(h.stop);
  h.stage().props.onDoubleClick();
  await h.advance(220);
  await h.host({ error: { kind: 'command', at: EPOCH - 3000 } });
  await h.advance(530);
  assert.equal(h.snapshot().mode, 'jumping');
  assert.equal(h.snapshot().col, 7);
  await h.advance(70);
  assert.equal(h.snapshot().mode, 'error');
  assert.match(h.snapshot().src, /grass\.png/);
  await h.advance(1000);
  assert.match(h.snapshot().src, /grass\.png/, 'event age does not shorten the local keypose hold');
  await h.advance(120);
  assert.match(h.snapshot().src, /atlas\.png/);
  assert.deepEqual({ row: h.snapshot().row, col: h.snapshot().col }, { row: 5, col: 0 }, 'the collapse begins at its first frame');
});

test('a scale-only host update resizes the stage and an already displayed grass image', async (t) => {
  const h = await mountedPet(); t.after(h.stop);
  const error = { kind: 'command', at: EPOCH };
  await h.host({ error }); await h.advance(120);
  const originalSource = h.snapshot().src;
  assert.match(originalSource, /grass\.png/);
  assert.equal(h.stage().style.width, '106px');
  await h.host({ error, cfg: { scale: 0.7 } }); await h.advance(120);
  assert.equal(h.snapshot().src, originalSource, 'the visible asset remains the same');
  assert.equal(h.stage().style.width, '134px');
  assert.equal(h.stage().style.height, '146px');
  assert.ok(Math.abs(parseFloat(h.sprite().style.width) - 146 * 1.55) < 0.001);
  assert.ok(Math.abs(parseFloat(h.sprite().style.height) - 146 * 1.5) < 0.001);
});

test('a stale host snapshot does not repeatedly greet the same user message', async (t) => {
  const h = await mountedPet(); t.after(h.stop);
  await h.host({ now: EPOCH, userAt: EPOCH }); h.pauseResponses();
  await h.advance(120);
  assert.equal(h.snapshot().mode, 'waving');
  await h.advance(1800);
  assert.equal(h.snapshot().mode, 'idle', 'the initial two-cycle greeting finishes');
  await h.advance(2200);
  assert.equal(h.frames.filter((frame) => frame.time >= 2000 && frame.mode === 'waving').length, 0);
});

test('returning from desktop mode restores the in-window pet', async (t) => {
  const h = await mountedPet(); t.after(h.stop);
  await h.host({ cfg: { mode: 'desktop', desktopReady: true, desktopError: null } });
  await h.timers.advance(150); await flush();
  assert.equal(h.stage(), undefined, 'the overlay unmounts while the desktop carrier is ready');
  await h.host({ cfg: { mode: 'dsh', desktopReady: false, desktopError: null } });
  await h.timers.advance(150); await flush();
  assert.ok(h.stage() && h.sprite(), 'the overlay renders again after switching back');
});
