// Client half of the 糯籽 (Nuozi) desktop pet for DeepSeek Harness.
//
// Renders the pet in the frame-wide shell.overlay slot and links its action
// states to DSH working state (polled from the Host half's /nuozi-pet/state):
//
//   idle      no work (无任务) — standing breathing/blink loop with an
//             occasional spontaneous hoof-raise wave
//   working   any agent running (Running) — hard at thinking: review-style
//             think/inspect loop + smooth 16-way look sweeps + short pacing
//             strolls that return to the anchor, plus a regular row-7 busy-work
//             drama (处理中→思考→疲惫→惊醒→恢复工作)
//   waiting   approval / user question pending (Needs input) — the row-6
//             loop (standing and waiting, lifting a hoof, observing), plus
//             small impatient pacing strolls
//   typing    caret focused in the composer — reuses the waiting loop
//             while focused, only while the pet is otherwise free
//   (Ready)   a finished turn returns straight to idle — the think/inspect
//             row belongs to working now, so free time never fakes thinking
//   waving    user sent a message / pet was patted (8-frame wave cycle)
//   jumping   pet was double-clicked (8-frame jump + smooth vertical lift)
//   drag      held by the user — run loop matching the drag direction
//   error     offline / command error (Blocked-ish) — 握草 instant keypose,
//             then the failed collapse played once, held on its last frame
//   dad       hidden idle easter egg — small chance per idle check
//
// Offline is additionally detected in-page (window offline events, failed
// polls) so 断网 shows instantly even between polls.

window.__ModuleLoader__.load({
	id: '@local/nuozi-pet',
	factory(require) {
		const React = require('react');
		const h = React.createElement;

		// ---- atlas geometry (nuozi sprite v2.1, 8-frame aligned rows) -------
		const CELL_W = 192;
		const CELL_H = 208;
		const ATLAS_W = 1536;
		const ATLAS_H = 2288;
		const ROW = {
			idle: 0, runningRight: 1, runningLeft: 2, waving: 3, jumping: 4,
			failed: 5, waiting: 6, running: 7, review: 8,
		};

		// Per-frame variable durations give natural anticipation, hang-time,
		// crisp blinks, and comic beats without slideshow stiffness.
		const LOOP = {
			idle: {
				row: ROW.idle, frames: 8,
				durations: [260, 220, 280, 220, 260, 120, 200, 240],
			},
			// row-7 busy-work drama: 工作处理中 → 渐困 → 疲惫 → 惊醒 → 恢复工作
			running: {
				row: ROW.running, frames: 8,
				durations: [210, 220, 220, 210, 320, 160, 170, 220],
			},
			runningRight: { row: ROW.runningRight, frames: 8, ms: 95 },
			// Independent left-facing poses keep the scarf lettering readable.
			runningLeft: { row: ROW.runningLeft, frames: 8, ms: 95 },
			waving: {
				row: ROW.waving, frames: 8,
				durations: [90, 95, 120, 125, 125, 115, 100, 110],
			},
			jumping: {
				row: ROW.jumping, frames: 8,
				durations: [75, 105, 85, 95, 115, 85, 105, 95],
			},
			failed: {
				row: ROW.failed, frames: 8,
				// Give the low poses a short pause while keeping recovery brisk.
				durations: [220, 280, 340, 620, 360, 300, 260, 220],
			},
			waiting: {
				row: ROW.waiting, frames: 8,
				durations: [240, 170, 220, 240, 220, 210, 130, 220],
			},
			review: {
				row: ROW.review, frames: 8,
				durations: [220, 240, 180, 260, 160, 260, 180, 220],
			},
		};

		const loopTotalMs = (loop) => (
			loop.durations
				? loop.durations.reduce((a, b) => a + b, 0)
				: loop.frames * loop.ms
		);

		const sampleFrame = (loop, elapsed, oneShot) => {
			if (!loop.durations) {
				const raw = Math.floor(elapsed / loop.ms);
				return oneShot ? Math.min(raw, loop.frames - 1) : raw % loop.frames;
			}
			const total = loopTotalMs(loop);
			if (oneShot && elapsed >= total) return loop.frames - 1;
			let t = oneShot ? elapsed : (elapsed % total);
			for (let i = 0; i < loop.durations.length; i++) {
				if (t < loop.durations[i]) return i;
				t -= loop.durations[i];
			}
			return loop.frames - 1;
		};

		const WAVING_CYCLE_MS = loopTotalMs(LOOP.waving);   // 880ms
		const JUMPING_CYCLE_MS = loopTotalMs(LOOP.jumping); // 760ms

		// Easter-egg copy is rendered as text over the existing clean pose.
		// Each line keeps its original beat, followed by the 2↔5 blink loop.
		const DAD_SEQ_MS = 2740; // 200 stand + 170 sink + 170 lie + 1100 + 1100
		const DAD_HOLD_MS = 2600; // blink beats before a normal run ends
		// grass keypose hold before the failed collapse starts
		const GRASS_MS = 1100;

		// 16 look directions, clockwise from up (assembly-manifest.json).
		const LOOK_FRAMES = [];
		for (let i = 0; i < 16; i++) LOOK_FRAMES.push({ row: i < 8 ? 9 : 10, col: i % 8 });
		const LOOK_STEP_MS = 68;

		// Build a smooth head-turn sweep along adjacent valid angles (0..14),
		// turning out from front, holding briefly, then sweeping smoothly back.
		function buildLookSweep(holdMs) {
			const goRight = Math.random() < 0.5;
			const start = goRight ? 0 : 8;
			const target = goRight
				? Math.floor(rand(2, 7))   // right-side arc: 0 -> 1 -> ... -> target
				: Math.floor(rand(10, 15)); // left-side arc: 8 -> 9 -> ... -> target
			const outSteps = [];
			for (let idx = start; idx <= target; idx++) outSteps.push(idx);
			const backSteps = outSteps.slice(0, -1).reverse();
			const outMs = outSteps.length * LOOK_STEP_MS;
			const backMs = backSteps.length * LOOK_STEP_MS;
			return {
				outSteps,
				backSteps,
				outMs,
				holdMs,
				totalMs: outMs + holdMs + backMs,
			};
		}

		function sampleLookSweep(sweep, elapsed) {
			if (!sweep) return 0;
			if (elapsed < sweep.outMs) {
				const idx = clamp(Math.floor(elapsed / LOOK_STEP_MS), 0, sweep.outSteps.length - 1);
				return sweep.outSteps[idx];
			}
			if (elapsed < sweep.outMs + sweep.holdMs) {
				return sweep.outSteps[sweep.outSteps.length - 1];
			}
			const backElapsed = elapsed - sweep.outMs - sweep.holdMs;
			const idx = clamp(Math.floor(backElapsed / LOOK_STEP_MS), 0, Math.max(0, sweep.backSteps.length - 1));
			return sweep.backSteps[idx] ?? sweep.outSteps[0];
		}

		const STATE_URL = '/nuozi-pet/state';
		const ASSET_VERSION = '28762a40cb97';
		const ASSET = (name) => `/nuozi-pet/assets/${name}?v=${ASSET_VERSION}`;
		const POS_KEY = 'nuozi-pet:pos';
		const PRELOAD_ASSETS = [
			'atlas.png', 'grass.png',
			'dad-0.png', 'dad-1.png', 'dad-2.png', 'dad-3.png', 'dad-4.png', 'dad-5.png',
		];

		const rand = (min, max) => min + Math.random() * (max - min);
		const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

		const CSS = [
			'.nuozi-pet-root { position: fixed; left: 0; top: 0; z-index: 60; pointer-events: none; }',
			'.nuozi-pet-stage { position: relative; pointer-events: auto; touch-action: none;',
			'  user-select: none; -webkit-user-select: none; cursor: grab;',
			'  filter: drop-shadow(0 6px 10px rgba(0,0,0,.18)); }',
			'.nuozi-pet-stage[data-dragging="true"] { cursor: grabbing; }',
			'.nuozi-pet-sprite { position: absolute; bottom: 0; left: 50%;',
			'  transform-origin: bottom center; background-repeat: no-repeat;',
			'  will-change: transform; image-rendering: auto; }',
			'.nuozi-pet-img { position: absolute; left: 50%; bottom: 0; transform: translateX(-50%); }',
			'.nuozi-pet-bubble { position: absolute; left: 55%; bottom: 92%; transform-origin: 15% 85%;',
			'  background: #fff; color: #333; border: 2px solid #2c3e66; border-radius: 12px;',
			'  padding: 3px 10px; font-size: 13px; font-weight: 600; white-space: nowrap;',
			'  box-shadow: 0 2px 8px rgba(0,0,0,.15); pointer-events: none;',
			'  animation: nuozi-pet-pop .28s cubic-bezier(.2,1.6,.4,1) both; }',
			'.nuozi-pet-stage[data-mode="dad"] .nuozi-pet-bubble {',
			'  left: 50%; bottom: calc(100% + 8px); translate: -50% 0;',
			'  transform-origin: 50% 100%; }',
			'.nuozi-pet-bubble::after { content: ""; position: absolute; left: 14px; bottom: -7px;',
			'  width: 10px; height: 10px; background: #fff; border-right: 2px solid #2c3e66;',
			'  border-bottom: 2px solid #2c3e66; transform: rotate(45deg); }',
			'@keyframes nuozi-pet-pop { from { transform: scale(.3); opacity: 0; }',
			'  to { transform: scale(1); opacity: 1; } }',
			'.nuozi-pet-stage[data-mode="error"] { animation: nuozi-pet-shake .5s ease-in-out 2; }',
			'@keyframes nuozi-pet-shake { 0%,100% { translate: 0 0; } 25% { translate: -4px 0; }',
			'  55% { translate: 4px 0; } 80% { translate: -2px 0; } }',
			'.nuozi-pet-mode-menu { position: absolute; right: 0; bottom: calc(100% + 10px);',
			'  min-width: 168px; padding: 8px; border-radius: 10px; background: #fff; color: #333;',
			'  border: 1px solid rgba(0,0,0,.12); box-shadow: 0 8px 24px rgba(0,0,0,.18);',
			'  cursor: default; filter: none; }',
			'.nuozi-pet-mode-menu-title { padding: 2px 6px 6px; font-size: 11px; opacity: .6; }',
			'.nuozi-pet-mode-menu button { display: block; width: 100%; padding: 7px 9px;',
			'  border: 0; border-radius: 6px; background: transparent; color: inherit;',
			'  text-align: left; cursor: pointer; font: inherit; font-size: 13px; }',
			'.nuozi-pet-mode-menu button:hover { background: rgba(99,102,241,.1); }',
			'.nuozi-pet-mode-menu button[aria-checked="true"] { color: #4f46e5; font-weight: 600; }',
			'.nuozi-pet-mode-menu-status { padding: 6px; font-size: 11px; line-height: 1.4; opacity: .7; }',
			'@media (prefers-reduced-motion: reduce) {',
			'  .nuozi-pet-stage[data-mode="error"] { animation: none; } }',
		].join('\n');

		// Animation time advances only while the decoded sprite can be painted.
		// Wall-clock timestamps remain separate and are used only for host events.
		function createClock() {
			let time = 0;
			let previous = null;
			return {
				now: () => time,
				advance(timestamp) {
					const delta = previous === null ? 0 : clamp(timestamp - previous, 0, 50);
					previous = timestamp;
					time += delta;
					return delta;
				},
				reset() { previous = null; },
			};
		}

    function startHostPolling({ onState, onError, pollMs = 1000 }) {
      let stopped = false, inFlight = false, timer = 0, deadline = 0, abort = null, outage = null;
      function fail(kind) {
        if (!outage) { outage = { kind, at: Date.now() }; onError(outage); }
      }
      async function poll() {
        if (stopped || inFlight || document.hidden) return;
        clearTimeout(timer); inFlight = true; abort = new AbortController();
        deadline = setTimeout(() => abort?.abort(), 5000);
        try {
          const response = await fetch('/nuozi-pet/state', { cache: 'no-store', signal: abort.signal });
          if (!response.ok) throw new Error(String(response.status));
          const host = await response.json();
          if (!stopped) { onState(host); outage = null; onError(null); }
        } catch {
          if (!stopped && !document.hidden) fail('connection');
        } finally {
          clearTimeout(deadline); inFlight = false; abort = null;
          if (!stopped && !document.hidden) timer = setTimeout(poll, pollMs);
        }
      }
      const offline = () => fail('offline');
      const online = () => { outage = null; onError(null); poll(); };
      const visible = () => { if (!document.hidden) poll(); else clearTimeout(timer); };
      window.addEventListener('offline', offline); window.addEventListener('online', online);
      document.addEventListener('visibilitychange', visible);
      poll();
      return () => {
        stopped = true; clearTimeout(timer); clearTimeout(deadline); abort?.abort();
        window.removeEventListener('offline', offline); window.removeEventListener('online', online);
        document.removeEventListener('visibilitychange', visible);
      };
    }

    async function preloadAssets(assetURL, { onProgress, timeoutMs = 6000 } = {}) {
      const loaded = [];
      const results = await Promise.all(PRELOAD_ASSETS.map((name) => new Promise((resolve) => {
        const img = new Image();
        let settled = false;
        const finish = (image) => {
          if (settled) return;
          settled = true; clearTimeout(timeout);
          img.onload = null; img.onerror = null;
          if (image) { loaded.push({ name, image }); onProgress?.(loaded.slice()); }
          resolve({ name, image });
        };
        const timeout = setTimeout(() => finish(null), timeoutMs);
        img.onload = async () => {
          try { if (typeof img.decode === 'function') await img.decode(); finish(img); }
          catch { finish(img.complete && img.naturalWidth ? img : null); }
        };
        img.onerror = () => finish(null);
        img.src = assetURL(name);
      })));
      if (!results.find((r) => r.name === 'atlas.png')?.image) throw new Error('糯籽图集加载失败');
      return results.filter((r) => r.image);
    }

		function useHostState(pollMs) {
			const hostRef = React.useRef(null);
			const localErrRef = React.useRef(null);
			React.useEffect(() => startHostPolling({
				pollMs,
				onState: (host) => { hostRef.current = { ...host, receivedAt: Date.now() }; },
				onError: (error) => { localErrRef.current = error; },
			}), [pollMs]);
			return { hostRef, localErrRef };
		}

		// ---- composer focus (page-local signal) -------------------------------
		function useTypingTracker() {
			const typingRef = React.useRef(false);
			React.useEffect(() => {
				const isEditable = (el) => !!(el && el.tagName && (
					el.tagName === 'TEXTAREA'
					|| (el.tagName === 'INPUT' && /^(?:text|search|url|tel|email|password|number)$/.test(el.type || 'text'))
					|| el.isContentEditable
				));
				const sync = () => { typingRef.current = isEditable(document.activeElement); };
				const syncSoon = () => window.setTimeout(sync, 0);
				const onBlur = () => { typingRef.current = false; };
				window.addEventListener('focusin', sync, true);
				window.addEventListener('focusout', syncSoon, true);
				window.addEventListener('blur', onBlur);
				document.addEventListener('visibilitychange', sync);
				sync();
				return () => {
					window.removeEventListener('focusin', sync, true);
					window.removeEventListener('focusout', syncSoon, true);
					window.removeEventListener('blur', onBlur);
					document.removeEventListener('visibilitychange', sync);
				};
			}, []);
			return typingRef;
		}

		// ---- 60fps sprite painter + smooth movement + micro-transitions ------
		// Renders atlas at native integer pixel coordinates (192x208) and scales
		// via GPU transform so subpixel background-position jitter never occurs.
		function startPlayer({ spriteRef, stageRef, machineRef, posRef, slotsRef, scale, petW, petH, setPaint, clock = createClock(), assetURL = ASSET, onFrame, assetsRef }) {
				let raf = 0;
				let animKey = null;
				let animStart = clock.now();
				let animInstance = null;
				let transitionAt = 0;
				let lastMode = 'idle';
				let lastBubble = null;
				const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

				const applyStagePos = () => {
					const stage = stageRef.current;
					const pos = posRef.current;
					if (stage && pos) {
						stage.style.transform = `translate3d(${pos.x.toFixed(2)}px, ${pos.y.toFixed(2)}px, 0)`;
					}
				};

				const paint = (timestamp) => {
					raf = requestAnimationFrame(paint);
					if (document.hidden || !spriteRef.current) { clock.reset(); return; }
					const dt = clock.advance(timestamp) / 1000;
					const now = clock.now();
					const nowMs = now;
					onFrame?.({ now, dt });

					const m = machineRef.current;

					// ---- 60fps smooth walk / pace position integration --------
					if (m.phase === 'walk' && posRef.current) {
						const dist = (m.speed ?? 55) * dt * (m.direction ?? 1);
						const pos = posRef.current;
						pos.x = clamp(pos.x + dist, 4, Math.max(4, window.innerWidth - petW - 4));
						applyStagePos();
					}
					if ((m.phase === 'working' || m.phase === 'waiting') && m.data.pace && posRef.current) {
						const pace = m.data.pace;
						if (pace.pauseUntil) {
							if (nowMs >= pace.pauseUntil) {
								pace.targetX = pace.anchorX;
								pace.returning = true;
								pace.pauseUntil = 0;
								pace.startX = posRef.current.x;
							}
						} else {
							const tx = clamp(pace.targetX, 4, Math.max(4, window.innerWidth - petW - 4));
							const pos = posRef.current;
							const dx = tx - pos.x;
							const totalDist = Math.max(1, Math.abs(tx - (pace.startX ?? pace.anchorX)));
							const traveled = Math.abs(pos.x - (pace.startX ?? pace.anchorX));
							// Smooth ease-in / ease-out velocity ramp (avoids abrupt starts/stops)
							const rampIn = clamp(traveled / 18, 0.35, 1);
							const rampOut = clamp(Math.abs(dx) / 22, 0.3, 1);
							const speedFactor = totalDist < 24 ? 0.7 : Math.min(rampIn, rampOut);
							const stepPx = pace.speed * speedFactor * dt;
							if (Math.abs(dx) <= Math.max(0.6, stepPx)) {
								pos.x = tx;
								pace.moving = false;
								if (pace.returning) {
									m.data.pace = null;
									slotsRef.current.nextPace = nowMs + rand(10000, 24000);
								} else {
									pace.pauseUntil = nowMs + rand(1500, 3000);
								}
							} else {
								pos.x = clamp(pos.x + Math.sign(dx) * stepPx, 4, Math.max(4, window.innerWidth - petW - 4));
								pace.dir = dx > 0 ? 1 : -1;
								pace.moving = true;
							}
							applyStagePos();
						}
					}

					// ---- derive current visual display from machine state -----
					let d = { kind: 'anim', anim: 'idle' };
					let bubble = null;
					let mode = 'idle';
					switch (m.phase) {
						case 'working':
						case 'waiting':
						case 'typing': {
							const baseAnim = m.phase === 'working' ? 'review' : 'waiting';
							d = m.data.pace && m.data.pace.moving
								? { kind: 'anim', anim: (m.data.pace.dir ?? 1) > 0 ? 'runningRight' : 'runningLeft' }
								: { kind: 'anim', anim: baseAnim };
							mode = m.phase;
							break;
						}
						case 'busy': d = { kind: 'anim', anim: 'running' }; mode = 'working'; break;
						case 'waving': d = { kind: 'anim', anim: 'waving' }; mode = 'waving'; break;
						case 'jumping': d = { kind: 'anim', anim: 'jumping' }; mode = 'jumping'; break;
						case 'look': {
							const elapsed = Math.max(0, nowMs - (m.data.started ?? nowMs));
							const idx = sampleLookSweep(m.data.sweep, elapsed);
							const f = LOOK_FRAMES[idx] ?? LOOK_FRAMES[0];
							d = { kind: 'frame', row: f.row, col: f.col, key: 'look' };
							mode = 'look';
							break;
						}
						case 'walk':
						case 'drag':
							d = { kind: 'anim', anim: ((m.phase === 'drag' ? m.data.direction : m.direction) ?? 1) > 0 ? 'runningRight' : 'runningLeft' };
							mode = 'walk';
							break;
						case 'dad': {
							const started = m.data.started ?? (m.until - (DAD_SEQ_MS + DAD_HOLD_MS));
							const t = nowMs - started;
							let frame;
							if (t < 200) frame = 0;
							else if (t < 370) frame = 1;
							else if (t < 540) frame = 2;
							else if (t < 1640) frame = 3;
							else if (t < DAD_SEQ_MS) frame = 4;
							else frame = (t - DAD_SEQ_MS) % 2000 > 1750 ? 5 : 2;
							d = { kind: 'image', src: assetURL(`dad-${frame}.png`), w: petH * 1.62, h: petH * 1.62, key: 'dad' };
							bubble = frame === 3 ? '主人你在干嘛' : frame === 4 ? '要不要跟我玩' : null;
							mode = 'dad';
							break;
						}
						case 'error': {
							const errAt = m.data.started ?? nowMs;
							if (nowMs - errAt < GRASS_MS && (!assetsRef || assetsRef.current.has('grass.png'))) {
								d = { kind: 'image', src: assetURL('grass.png'), w: petH * 1.55, h: petH * 1.5, key: 'grass' };
								bubble = '握草！';
							} else {
								const failAt = m.data.failAt ?? errAt + GRASS_MS;
								const n = sampleFrame(LOOP.failed, Math.max(0, nowMs - failAt), true);
								d = { kind: 'frame', row: ROW.failed, col: n, key: 'failed' };
							}
							mode = d.key === 'grass' ? 'error' : 'failed';
							break;
						}
						default:
							d = { kind: 'anim', anim: 'idle' };
							break;
					}

					if (mode !== lastMode || bubble !== lastBubble) {
						lastMode = mode;
						lastBubble = bubble;
						setPaint({ mode, bubble });
					}

					const el = spriteRef.current;
					if (!el) return;

					const nextKey = d.kind === 'anim' ? d.anim : (d.key ?? d.kind);
					const timedAction = ['waving', 'jumping', 'busy', 'look', 'dad', 'error'].includes(m.phase);
					if (animKey !== nextKey || (timedAction && animInstance !== m)) {
						const prevKey = animKey;
						animKey = nextKey;
						animStart = timedAction && Number.isFinite(m.data.started) ? m.data.started : now;
						animInstance = m;
						// Subtle spring cushion on state transitions (skip initial paint)
						if (prevKey !== null && !reducedMotion()) {
							transitionAt = now;
						}
					}

					// Damped micro-squash/stretch on state transition (~150ms)
					let sx = 1;
					let sy = 1;
					if (transitionAt > 0) {
						const te = now - transitionAt;
						if (te < 160) {
							const p = te / 160;
							const env = Math.sin(p * Math.PI) * (1 - p * 0.45);
							sy = 1 - 0.04 * env;
							sx = 1 + 0.035 * env;
						} else {
							transitionAt = 0;
						}
					}

					if (d.kind === 'image') {
						if (el.dataset.show !== d.src) {
							el.dataset.show = d.src;
							el.style.backgroundImage = `url("${d.src}")`;
							el.style.backgroundSize = '100% 100%';
							el.style.backgroundPosition = '0 0';
						}
						el.style.width = `${d.w}px`;
						el.style.height = `${d.h}px`;
						el.style.transform = `translate3d(-50%, 0, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`;
						return;
					}

					if (el.dataset.show !== 'atlas') {
						el.dataset.show = 'atlas';
						el.style.backgroundImage = `url("${assetURL('atlas.png')}")`;
						el.style.width = `${CELL_W}px`;
						el.style.height = `${CELL_H}px`;
						el.style.backgroundSize = `${ATLAS_W}px ${ATLAS_H}px`;
					}

					let jumpLiftPx = 0;
					if (d.kind === 'frame') {
						el.style.backgroundPosition = `${-d.col * CELL_W}px ${-d.row * CELL_H}px`;
					} else {
						const loop = LOOP[d.anim];
						const elapsed = Math.max(0, now - animStart);
						const oneShot = d.anim === 'jumping';
						// The state tick can trail the last frame by up to 100 ms.
						// Hold the ending pose instead of briefly starting another cycle.
						const finished = (m.phase === 'waving' || m.phase === 'busy') && now >= m.until;
						const frame = finished ? loop.frames - 1 : sampleFrame(loop, elapsed, oneShot);
						el.style.backgroundPosition = `${-frame * CELL_W}px ${-loop.row * CELL_H}px`;

						// Smooth vertical lift synced to jumping air frames (F2..F5).
						if (d.anim === 'jumping' && !reducedMotion()) {
							const tNorm = clamp((elapsed - 180) / 380, 0, 1);
							if (tNorm > 0 && tNorm < 1) {
								const top = posRef.current?.y;
								const maxLift = Number.isFinite(top)
									? Math.min(54 * scale, Math.max(0, top - 4))
									: 54 * scale;
								jumpLiftPx = -Math.sin(tNorm * Math.PI) * maxLift;
							}
						}
					}

					el.style.transform = `translate3d(-50%, ${jumpLiftPx.toFixed(2)}px, 0) scale(${(scale * sx).toFixed(4)}, ${(scale * sy).toFixed(4)})`;
				};

				const resetClock = () => clock.reset();
				document.addEventListener('visibilitychange', resetClock);
				clock.reset();
				raf = requestAnimationFrame(paint);
				return () => {
					cancelAnimationFrame(raf);
					document.removeEventListener('visibilitychange', resetClock);
				};
		}

		function useSpritePainter(spriteRef, stageRef, machineRef, posRef, slotsRef, scale, petW, petH, setPaint, clock, assetsRef) {
			React.useEffect(() => startPlayer({ spriteRef, stageRef, machineRef, posRef, slotsRef,
				scale, petW, petH, setPaint, clock, assetsRef,
			}), [spriteRef, stageRef, machineRef, posRef, slotsRef, scale, petW, petH, setPaint, clock, assetsRef]);
		}

		const SETTINGS_NS = 'nuoziPetSettings';
		const SETTINGS_EN = {
			summary: 'Choose whether Nuozi lives inside the DSH window or on the whole desktop.',
			title: 'Pet display mode',
			description: 'DSH mode keeps Nuozi inside this window. Desktop mode starts a transparent, always-on-top native window that can roam across the whole desktop.',
			dsh: 'DSH window',
			desktop: 'Whole desktop',
			switchLabel: 'Use the desktop-wide pet window',
			save: 'Save',
			saving: 'Saving...',
			saved: 'Saved. The pet switched modes.',
			saveFailed: 'Could not save the mode. Please try again.',
			unavailable: 'This plugin is not loaded, so its mode cannot be configured right now.',
			starting: 'The desktop carrier is starting. The DSH pet remains visible until it is ready.',
			ready: 'The desktop carrier is running.',
			electronMissing: 'Desktop mode needs the optional Electron runtime. Run npm install in the plugin directory, then save again.',
			desktopFailed: 'The desktop carrier could not start. The DSH pet remains visible; check the plugin log for details.',
		};
		const SETTINGS_ZH = {
			summary: '选择糯籽活动在 DSH 窗口内，还是整个桌面。',
			title: '宠物显示模式',
			description: 'DSH 模式让糯籽留在当前窗口内；桌面模式会启动一个透明、置顶的原生窗口，让糯籽在整个桌面上活动。',
			dsh: 'DSH 窗口内',
			desktop: '整个桌面',
			switchLabel: '使用桌面全局宠物窗口',
			save: '保存',
			saving: '保存中...',
			saved: '已保存，糯籽已切换模式。',
			saveFailed: '保存失败，请重试。',
			unavailable: '插件当前未加载，暂时无法配置显示模式。',
			starting: '桌面载体正在启动，启动完成前仍显示 DSH 窗口内的糯籽。',
			ready: '桌面载体正在运行。',
			electronMissing: '桌面模式需要可选的 Electron 运行时。请在插件目录运行 npm install 后再保存。',
			desktopFailed: '桌面载体启动失败，当前仍显示 DSH 窗口内的糯籽；请查看插件日志。',
		};

		function NuoziSettings({ t, view, form }) {
			if (view === 'summary') return t('summary');
			const current = form?.state?.value?.mode ?? form?.state?.base?.mode ?? 'dsh';
			const [desktop, setDesktop] = React.useState(current === 'desktop');
			const [saving, setSaving] = React.useState(false);
			const [message, setMessage] = React.useState('');
			const [status, setStatus] = React.useState(null);
			React.useEffect(() => {
				let alive = true;
				fetch('/nuozi-pet/state', { cache: 'no-store' })
					.then((response) => response.ok ? response.json() : null)
					.then((next) => { if (alive) setStatus(next); })
					.catch(() => {});
				return () => { alive = false; };
			}, []);
			if (!form) return h('p', null, t('unavailable'));

			const dirty = (desktop ? 'desktop' : 'dsh') !== current;
			const save = async () => {
				setSaving(true);
				setMessage('');
				try {
					await form.mutate([{ op: 'set', path: ['mode'], value: desktop ? 'desktop' : 'dsh' }], form.state.revision);
					setMessage(t('saved'));
					const response = await fetch('/nuozi-pet/state', { cache: 'no-store' });
					if (response.ok) setStatus(await response.json());
				} catch {
					setMessage(t('saveFailed'));
				} finally {
					setSaving(false);
				}
			};
			const error = String(status?.cfg?.desktopError ?? '');
			const hint = !desktop ? t('description')
				: error.includes('electron') ? t('electronMissing')
					: status?.cfg?.desktopReady ? t('ready') : t('starting');

			return h('section', { className: 'nuozi-pet-settings' },
				h('style', null, SETTINGS_CSS),
				h('h4', null, t('title')),
				h('p', { className: 'nuozi-pet-settings-description' }, t('description')),
				h('label', { className: 'nuozi-pet-settings-switch' },
					h('input', {
						type: 'checkbox', role: 'switch', checked: desktop,
						onChange: (event) => setDesktop(event.target.checked), disabled: saving,
					}),
					h('span', { className: 'nuozi-pet-settings-track', 'aria-hidden': 'true' },
						h('span', { className: 'nuozi-pet-settings-thumb' }),
					),
					h('span', null, t('switchLabel')),
				),
				h('div', { className: 'nuozi-pet-settings-modes' },
					h('span', { className: !desktop ? 'is-active' : '' }, t('dsh')),
					h('span', { className: desktop ? 'is-active' : '' }, t('desktop')),
				),
				h('p', { className: 'nuozi-pet-settings-hint' }, hint),
				h('div', { className: 'nuozi-pet-settings-actions' },
					h('button', { type: 'button', onClick: save, disabled: !dirty || saving }, saving ? t('saving') : t('save')),
					message ? h('span', { role: 'status' }, message) : null,
				),
			);
		}

		const SETTINGS_CSS = `
.nuozi-pet-settings { display: grid; gap: 14px; max-width: 720px; }
.nuozi-pet-settings h4 { margin: 0; font-size: 15px; }
.nuozi-pet-settings-description, .nuozi-pet-settings-hint { margin: 0; line-height: 1.6; opacity: .78; font-size: 13px; }
.nuozi-pet-settings-switch { display: flex; align-items: center; gap: 10px; cursor: pointer; font-size: 14px; }
.nuozi-pet-settings-switch input { position: absolute; opacity: 0; width: 1px; height: 1px; }
.nuozi-pet-settings-track { position: relative; width: 40px; height: 22px; border-radius: 999px; background: color-mix(in srgb, currentColor 22%, transparent); transition: background .15s ease; flex: none; }
.nuozi-pet-settings-thumb { position: absolute; top: 3px; left: 3px; width: 16px; height: 16px; border-radius: 50%; background: currentColor; transition: transform .15s ease; }
.nuozi-pet-settings-switch input:checked + .nuozi-pet-settings-track { background: #6366f1; }
.nuozi-pet-settings-switch input:checked + .nuozi-pet-settings-track .nuozi-pet-settings-thumb { transform: translateX(18px); background: white; }
.nuozi-pet-settings-switch input:focus-visible + .nuozi-pet-settings-track { outline: 2px solid #6366f1; outline-offset: 3px; }
.nuozi-pet-settings-switch input:disabled + .nuozi-pet-settings-track { opacity: .55; }
.nuozi-pet-settings-modes { display: flex; gap: 8px; flex-wrap: wrap; }
.nuozi-pet-settings-modes span { padding: 5px 10px; border-radius: 999px; font-size: 12px; opacity: .62; border: 1px solid color-mix(in srgb, currentColor 18%, transparent); }
.nuozi-pet-settings-modes span.is-active { opacity: 1; border-color: #6366f1; color: #6366f1; }
.nuozi-pet-settings-actions { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.nuozi-pet-settings-actions button { padding: 7px 14px; border-radius: 8px; border: 1px solid #6366f1; background: #6366f1; color: white; cursor: pointer; }
.nuozi-pet-settings-actions button:disabled { opacity: .45; cursor: default; }
`;

		function NuoziPet() {
			const [cfg, setCfg] = React.useState({ scale: 0.55, dadChance: 0.15, dadCheckIntervalMs: 30000, errorHoldMs: 3200, mode: 'dsh', desktopReady: false, desktopError: null });
			const scale = cfg.scale;
			const petW = Math.round(CELL_W * scale);
			const petH = Math.round(CELL_H * scale);

			const { hostRef, localErrRef } = useHostState(1000);
			const typingRef = useTypingTracker();
			const spriteRef = React.useRef(null);
			const stageRef = React.useRef(null);
			const clockRef = React.useRef(null);
			if (!clockRef.current) clockRef.current = createClock();
			const clock = clockRef.current;
			const assetsRef = React.useRef(new Set());
			const assetImagesRef = React.useRef([]);
			const seenErrorsRef = React.useRef({ host: null, local: null });
			const seenUserAtRef = React.useRef(null);
			const pendingErrorRef = React.useRef(null);
			const errorCooldownRef = React.useRef(0);
			const clickTimerRef = React.useRef(null);
			const dragCleanupRef = React.useRef(null);

			// machine = { phase, until, data } — phase one of
			// idle|working|waiting|typing|waving|jumping|error|dad|look|walk|drag|busy
			const machineRef = React.useRef({ phase: 'idle', until: 0, data: { nextWave: clock.now() + rand(9000, 22000) } });
			const eggCheckRef = React.useRef(0);
			const [paint, setPaint] = React.useState({ mode: 'idle', bubble: null });
			const [modeMenuOpen, setModeMenuOpen] = React.useState(false);
			const [modeMenuError, setModeMenuError] = React.useState('');
			const posRef = React.useRef(null);
			const slotsRef = React.useRef({ base: null });

			useSpritePainter(spriteRef, stageRef, machineRef, posRef, slotsRef, scale, petW, petH, setPaint, clock, assetsRef);

			// position: restore from localStorage or anchor bottom-right
			React.useLayoutEffect(() => {
				const place = () => {
					let pos = posRef.current;
					if (!pos) {
						try { pos = JSON.parse(window.localStorage.getItem(POS_KEY) || 'null'); } catch { pos = null; }
					}
					if (!pos || !Number.isFinite(pos.x) || !Number.isFinite(pos.y)) {
						pos = { x: window.innerWidth - petW - 26, y: window.innerHeight - petH - 14 };
					}
					pos.x = clamp(pos.x, 4, Math.max(4, window.innerWidth - petW - 4));
					pos.y = clamp(pos.y, 4, Math.max(4, window.innerHeight - petH - 4));
					posRef.current = pos;
					if (stageRef.current) {
						stageRef.current.style.transform = `translate3d(${pos.x}px, ${pos.y}px, 0)`;
					}
				};
				place();
				window.addEventListener('resize', place);
				return () => window.removeEventListener('resize', place);
			}, [petW, petH]);

			const applyPosition = () => {
				const el = stageRef.current;
				const pos = posRef.current;
				if (el && pos) el.style.transform = `translate3d(${pos.x}px, ${pos.y}px, 0)`;
			};

			// ---- the action-state machine tick --------------------------------
			React.useEffect(() => {
				const tick = () => {
					const host = hostRef.current;
					// Mode changes must be consumed even while the overlay is unmounted.
					// Otherwise desktop -> DSH leaves desktopReady stuck true and the pet
					// never renders again because spriteRef is null.
					if (host?.cfg && ['scale', 'dadChance', 'dadCheckIntervalMs', 'errorHoldMs', 'mode', 'desktopReady', 'desktopError'].some(
						(key) => host.cfg[key] !== undefined && host.cfg[key] !== cfg[key])) {
						setCfg((prev) => ({ ...prev, ...host.cfg }));
					}
					if (document.hidden || !spriteRef.current) return;
					const now = clock.now();
					const wallNow = Date.now();
					const hostNow = Number.isFinite(host?.now)
						? host.now + Math.max(0, wallNow - (host.receivedAt ?? wallNow)) : wallNow;
					const errorHold = host?.cfg?.errorHoldMs ?? cfg.errorHoldMs;
					let m = machineRef.current;

					// Consume each source event once. Event age is wall time; its visual
					// timeline starts locally and never restarts during an error storm.
					let error = null;
					for (const [source, event, eventNow] of [
						['host', host?.error, hostNow],
						['local', localErrRef.current, wallNow],
					]) {
						if (!event || !Number.isFinite(event.at)) continue;
						const key = `${event.kind}:${event.at}`;
						if (seenErrorsRef.current[source] === key) continue;
						seenErrorsRef.current[source] = key;
						if (eventNow - event.at <= errorHold + 600 && eventNow - event.at >= -1000
							&& (!error || event.at > error.at)) error = event;
					}
					const working = !!host?.working;
					if (error && m.phase !== 'error') pendingErrorRef.current = error;
					const mayReact = m.phase !== 'drag' && !(m.phase === 'jumping' && now < m.until);
					if (pendingErrorRef.current && mayReact && m.phase !== 'error') {
						const event = pendingErrorRef.current;
						pendingErrorRef.current = null;
						if (now >= errorCooldownRef.current) {
							const duration = Math.max(errorHold + 500, GRASS_MS + loopTotalMs(LOOP.failed));
							machineRef.current = {
								phase: 'error', until: now + duration,
								data: { errAt: event.at, started: now, failAt: now + GRASS_MS },
							};
							errorCooldownRef.current = now + duration + 400;
							return;
						}
					}
					if (m.phase === 'error') {
						if (now < m.until) return;
						machineRef.current = m = { phase: 'idle', until: 0, data: { reschedule: true } };
					}
					if (m.phase === 'drag') return;

					// 2) base work state from the host
					let base = 'idle';
					if (host?.waiting) base = 'waiting';
					else if (working) base = 'working';
					else if (typingRef.current) base = 'typing';

					// 3) hidden idle easter egg
					if (m.phase === 'dad') {
						if (now < m.until) return;
						machineRef.current = { phase: 'idle', until: 0, data: { reschedule: true } };
					} else if ((base === 'idle' || base === 'waiting') && (m.phase === 'idle' || m.phase === 'waiting')) {
						if (eggCheckRef.current === 0) {
							eggCheckRef.current = now + rand(12000, 20000);
						} else if (now >= eggCheckRef.current && !document.hidden) {
							const interval = host?.cfg?.dadCheckIntervalMs ?? cfg.dadCheckIntervalMs;
							const chance = host?.cfg?.dadChance ?? cfg.dadChance;
							eggCheckRef.current = now + interval * rand(0.75, 1.35);
							if (Math.random() < chance && PRELOAD_ASSETS.filter((name) => name.startsWith('dad-')).every((name) => assetsRef.current.has(name))) {
								machineRef.current = { phase: 'dad', until: now + DAD_SEQ_MS + DAD_HOLD_MS, data: { started: now } };
								return;
							}
						}
					}

					// one-shot reactions
					if (m.phase === 'waving' || m.phase === 'jumping' || m.phase === 'look' || m.phase === 'walk' || m.phase === 'busy') {
						if (now < m.until) return;
					}
					if (m.phase === 'jumping' && (m.data.queuedJump || m.data.queuedWave)) {
						const phase = m.data.queuedJump ? 'jumping' : 'waving';
						machineRef.current = { phase, until: now + (phase === 'jumping' ? JUMPING_CYCLE_MS : WAVING_CYCLE_MS), data: { base, started: now } };
						return;
					}

					// user just sent a message: greet with 2 clean wave cycles
					if (host?.userAt && hostNow - host.userAt >= 0 && hostNow - host.userAt < 1600
						&& base !== 'working' && seenUserAtRef.current !== host.userAt) {
						seenUserAtRef.current = host.userAt;
						machineRef.current = { phase: 'waving', until: now + WAVING_CYCLE_MS * 2, data: { base, waveAt: host.userAt, started: now } };
						return;
					}

					if (base === 'idle') slotsRef.current.base = null;
					if (base !== 'idle') {
						const slots = slotsRef.current;
						if (slots.base !== base) {
							slots.base = base;
							if (base === 'working') {
								slots.nextPace = now + rand(5000, 12000);
								slots.nextLook = now + rand(4000, 11000);
								slots.nextBusy = now + rand(4500, 9000);
							} else {
								slots.nextPace = now + rand(4000, 10000);
								slots.nextLook = now + rand(4000, 10000);
							}
						}
						if (m.phase !== base) {
							machineRef.current = { phase: base, until: 0, data: { base } };
							return;
						}
						const d = m.data;
						// pacing slot
						if (base !== 'typing' && !d.pace && slots.nextPace !== undefined && now >= slots.nextPace
							&& !document.hidden && posRef.current
							&& !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
							const range = rand(60, 180) * (Math.random() < 0.5 ? -1 : 1);
							d.pace = {
								anchorX: posRef.current.x,
								startX: posRef.current.x,
								targetX: posRef.current.x + range,
								speed: rand(52, 72),
								pauseUntil: 0,
								returning: false,
								moving: false,
							};
						}
						// smooth 16-way head-turn sweep slot
						if (!d.pace && slots.nextLook !== undefined && now >= slots.nextLook && !document.hidden) {
							slots.nextLook = now + rand(4500, base === 'working' ? 11000 : 10000);
							const sweep = buildLookSweep(rand(750, 1350));
							machineRef.current = { phase: 'look', until: now + sweep.totalMs, data: { base, started: now, sweep } };
							return;
						}
						// busy-drama slot (row 7): 2 full smooth cycles
						if (base === 'working' && !d.pace && slots.nextBusy !== undefined
							&& now >= slots.nextBusy && !document.hidden) {
							slots.nextBusy = now + rand(4500, 9000);
							const busyMs = loopTotalMs(LOOP.running) * 2;
							machineRef.current = { phase: 'busy', until: now + busyMs, data: { base, started: now } };
							return;
						}
						return;
					}

					// idle sub-behaviour: breathing loop + occasional clean 2-cycle wave
					if (m.phase !== 'idle' || m.data.reschedule) {
						machineRef.current = {
							phase: 'idle', until: 0,
							data: { base: 'idle', nextWave: now + rand(9000, 22000) },
						};
					} else {
						const d = m.data;
						if (d.nextWave !== undefined && now >= d.nextWave) {
							machineRef.current = { phase: 'waving', until: now + WAVING_CYCLE_MS * 2, data: { base: 'idle', started: now } };
							return;
						}
					}
				};

				const timer = window.setInterval(tick, 100);
				return () => window.clearInterval(timer);
			}, [cfg]);

			// ---- drag / pat / double-click --------------------------------------
			React.useEffect(() => () => {
				window.clearTimeout(clickTimerRef.current);
				dragCleanupRef.current?.();
			}, []);

			const wave = () => {
				const m = machineRef.current;
				if (m.phase === 'error' || m.phase === 'dad' || m.phase === 'drag') return;
				if (m.phase === 'jumping') { m.data.queuedWave = true; return; }
				const now = clock.now();
				machineRef.current = { phase: 'waving', until: now + WAVING_CYCLE_MS,
					data: { base: m.data.base ?? 'idle', waveAt: m.data.waveAt, started: now } };
			};
			const onPointerDown = (event) => {
				if (event.button !== 0 || event.isPrimary === false || dragCleanupRef.current) return;
				const stage = stageRef.current;
				if (!stage || !posRef.current) return;
				const pointerId = event.pointerId;
				const start = { x: event.clientX, y: event.clientY, pos: { ...posRef.current } };
				let moved = false;
				let lastX = event.clientX;
				stage.dataset.dragging = 'true';
				stage.setPointerCapture(pointerId);
				const move = (ev) => {
					if (ev.pointerId !== pointerId) return;
					const vx = ev.clientX - lastX;
					lastX = ev.clientX;
					if (!moved && Math.abs(ev.clientX - start.x) + Math.abs(ev.clientY - start.y) <= 6) return;
					if (!moved) {
						moved = true;
						window.clearTimeout(clickTimerRef.current);
						start.x = ev.clientX; start.y = ev.clientY;
						start.pos = { ...posRef.current };
						machineRef.current = { phase: 'drag', until: Infinity, data: { direction: vx >= 0 ? 1 : -1 } };
					} else if (Math.abs(vx) > 0.5 && machineRef.current.phase === 'drag') {
						machineRef.current.data.direction = vx > 0 ? 1 : -1;
					}
					posRef.current = {
						x: clamp(start.pos.x + ev.clientX - start.x, 4, Math.max(4, window.innerWidth - petW - 4)),
						y: clamp(start.pos.y + ev.clientY - start.y, 4, Math.max(4, window.innerHeight - petH - 4)),
					};
					applyPosition();
				};
				const finish = (ev, cancelled = false) => {
					if (ev && ev.pointerId !== undefined && ev.pointerId !== pointerId) return;
					stage.removeEventListener('pointermove', move);
					stage.removeEventListener('pointerup', up);
					stage.removeEventListener('pointercancel', cancel);
					stage.removeEventListener('lostpointercapture', cancel);
					window.removeEventListener('blur', cancel);
					dragCleanupRef.current = null;
					delete stage.dataset.dragging;
					if (stage.hasPointerCapture(pointerId)) stage.releasePointerCapture(pointerId);
					if (moved) {
						try { window.localStorage.setItem(POS_KEY, JSON.stringify(posRef.current)); } catch { /* Storage may be disabled. */ }
						if (machineRef.current.phase === 'drag') machineRef.current = { phase: 'idle', until: 0, data: { reschedule: true } };
					} else if (!cancelled) {
						window.clearTimeout(clickTimerRef.current);
						clickTimerRef.current = window.setTimeout(wave, 250);
					}
				};
				const up = (ev) => finish(ev);
				const cancel = (ev) => finish(ev, true);
				dragCleanupRef.current = () => finish(null, true);
				stage.addEventListener('pointermove', move);
				stage.addEventListener('pointerup', up);
				stage.addEventListener('pointercancel', cancel);
				stage.addEventListener('lostpointercapture', cancel);
				window.addEventListener('blur', cancel);
			};

			const onDoubleClick = () => {
				window.clearTimeout(clickTimerRef.current);
				const m = machineRef.current;
				if (m.phase === 'error' || m.phase === 'dad' || m.phase === 'drag') return;
				if (m.phase === 'jumping') { m.data.queuedJump = true; delete m.data.queuedWave; return; }
				const now = clock.now();
				machineRef.current = { phase: 'jumping', until: now + JUMPING_CYCLE_MS,
					data: { base: m.data.base ?? 'idle', started: now } };
			};

			const onContextMenu = (event) => {
				event.preventDefault();
				setModeMenuError('');
				setModeMenuOpen((open) => !open);
			};

			const chooseMode = async (mode) => {
				setModeMenuError('');
				try {
					const response = await fetch('/nuozi-pet/mode', {
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ mode }),
					});
					if (!response.ok) throw new Error(String(response.status));
					setModeMenuOpen(false);
				} catch {
					setModeMenuError('切换失败，请在插件配置页重试');
				}
			};

			// Main atlas decode gates first paint; optional assets become usable
			// independently and have a finite load deadline.
			const [ready, setReady] = React.useState(false);
			React.useEffect(() => {
				let alive = true;
				let retry = null;
				const load = async () => {
					try {
						await preloadAssets(ASSET, { onProgress(images) {
							if (!alive) return;
							assetImagesRef.current = images;
							assetsRef.current = new Set(images.map((item) => item.name));
							if (assetsRef.current.has('atlas.png')) setReady(true);
						} });
					} catch {
						if (alive) retry = window.setTimeout(load, 3000);
					}
				};
				load();
				return () => { alive = false; window.clearTimeout(retry); };
			}, []);
			if (!ready || (cfg.mode === 'desktop' && cfg.desktopReady)) return null;

			const stagePos = posRef.current ?? { x: window.innerWidth - petW - 26, y: window.innerHeight - petH - 14 };
			const stageStyle = {
				width: `${petW}px`,
				height: `${petH}px`,
				willChange: 'transform',
				transform: `translate3d(${stagePos.x}px, ${stagePos.y}px, 0)`,
			};

			return h('div', { className: 'nuozi-pet-root' },
				h('style', null, CSS),
				h('div', {
					ref: stageRef,
					className: 'nuozi-pet-stage',
					style: stageStyle,
					'data-mode': paint.mode,
					title: '糯籽（拖动移动 · 双击跳跃 · 右键切换模式）',
					onPointerDown,
					onDoubleClick,
					onContextMenu,
				},
					paint.bubble ? h('div', { className: 'nuozi-pet-bubble', key: paint.bubble }, paint.bubble) : null,
					h('div', { ref: spriteRef, className: 'nuozi-pet-sprite', 'aria-hidden': 'true' }),
					modeMenuOpen ? h('div', {
						className: 'nuozi-pet-mode-menu',
						onPointerDown: (event) => event.stopPropagation(),
						onDoubleClick: (event) => event.stopPropagation(),
						onContextMenu: (event) => { event.preventDefault(); event.stopPropagation(); },
					},
						h('div', { className: 'nuozi-pet-mode-menu-title' }, '显示模式'),
						h('button', {
							type: 'button', role: 'menuitemradio', 'aria-checked': cfg.mode !== 'desktop',
							onClick: () => { void chooseMode('dsh'); },
						}, 'DSH 窗口内'),
						h('button', {
							type: 'button', role: 'menuitemradio', 'aria-checked': cfg.mode === 'desktop',
							onClick: () => { void chooseMode('desktop'); },
						}, '整个桌面'),
						modeMenuError ? h('div', { className: 'nuozi-pet-mode-menu-status' }, modeMenuError) : null,
						cfg.mode === 'desktop' && cfg.desktopError ? h('div', { className: 'nuozi-pet-mode-menu-status' }, cfg.desktopError) : null,
					) : null,
				),
			);
		}

		return {
			inject: ['slots', 'locale'],
			motion: { startPlayer, createClock, LOOP, loopTotalMs, buildLookSweep, ASSET_VERSION,
				GRASS_MS, DAD_SEQ_MS, DAD_HOLD_MS, preloadAssets, startHostPolling },
			vocabulary: {
				cellW: CELL_W, cellH: CELL_H, atlasW: ATLAS_W, atlasH: ATLAS_H,
				row: ROW, loop: LOOP, look: LOOK_FRAMES,
				sampleFrame, loopTotalMs,
				staging: { grassMs: GRASS_MS },
			},
			apply(ctx) {
				ctx.effect(() => ctx.locale.register(SETTINGS_NS, { zh: SETTINGS_ZH, en: SETTINGS_EN }), 'nuozi-pet: settings dictionaries');
				ctx.slots.inject('shell.overlay', () => ctx.slots.register(
					{ name: 'shell.overlay', id: 'nuozi-pet', order: 80, label: '糯籽 pet' },
					NuoziPet,
				));
				ctx.slots.inject('plugins.row.config', () => ctx.slots.register(
					{ name: 'plugins.row.config', key: '@local/nuozi-pet#nuozi-pet', locale: SETTINGS_NS },
					NuoziSettings,
				));
			},
		};
	},
});
