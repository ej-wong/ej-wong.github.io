// Page bootstrap: renderer, UI, input and the live sim (sim/game.js). URL options: seed=<uint32>
// (fixed courses); for tools only: test=1 (window.__p049 exposes the game), capture=1 (also no
// animation loop; a driver steps frames), replay=<json url> (a recorded run instead of the sim).
import { GameRenderer } from './render/renderer.js';
import { UI } from './ui.js?v=2';
import { trackFetches, loadSizes } from './loading.js';

const params = new URLSearchParams(location.search);
const BASE = new URL('../', import.meta.url).href;  // folder holding js/, assets/, sim/ (a hashed folder in a build)
const CAPTURE = params.has('capture');
const MAX_FRAME_S = 0.05;  // longest frame time fed to the sim: slow frames slow the game, no bursts
const KEYMAP = { ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down', ArrowLeft: 'left', KeyA: 'left',
  ArrowRight: 'right', KeyD: 'right' };

async function makeGame() {
  if (params.get('replay')) {
    const { createReplay } = await import('./replay.js');
    return createReplay(params.get('replay'));
  }
  const { createGame } = await import('../sim/game.js');
  const seed = params.get('seed');
  return createGame({ base: BASE, seed: seed === null ? undefined : Number(seed) >>> 0 });
}

async function main() {
  window.__p049started?.();  // the page's no-module fallback stands down
  const canvas = document.getElementById('view');
  const ui = new UI(document.getElementById('ui'));
  ui.setOverlay('loading', 0);
  let renderer;
  try {
    renderer = new GameRenderer(canvas, { base: BASE, preserve: CAPTURE });
  } catch (err) {
    console.error(err);
    ui.setOverlay('error', 0, 'This browser cannot show the 3D view (WebGL 2 is needed).');
    return;
  }
  const resize = () => renderer.resize(canvas.clientWidth, canvas.clientHeight);
  resize();

  // Load the renderer's assets and the sim together, with byte progress on the overlay.
  let shown = 0, loading = true;
  const stop = trackFetches((f) => {
    shown = Math.max(shown, f);
    if (loading) ui.setOverlay('loading', shown);  // downloads still streaming after a failure stay silent
  }, BASE, await loadSizes(BASE));
  let game;
  try {
    [, game] = await Promise.all([renderer.load(), makeGame()]);
  } catch (err) {
    console.error(err);
    ui.setOverlay('error', 0, 'The game could not be loaded. Check the connection and reload the page.');
    return;
  } finally {
    loading = false;
    stop();
  }
  renderer.sync(game, []);

  // Input: arrow keys (WASD silently too), R restart, wheel zoom, on-screen keys.
  const held = new Set();
  let playing = false;
  const input = () => {
    const k = new Set([...held, ...ui.pressed]);
    const fwd = k.has('up') === k.has('down') ? 'none' : k.has('up') ? 'walk' : 'back';
    const turn = k.has('left') === k.has('right') ? 'none' : k.has('left') ? 'left' : 'right';
    return { k, fwd, turn };
  };
  const restart = () => { game.restart(); renderer.sync(game, [{ type: 'restart' }]); };
  const releaseAll = () => {  // keyboard and on-screen keys
    held.clear();
    ui.pressed.clear();
    ui.resetJoy?.();
    ui.update(0, held, game.hl);
  };
  addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;  // shortcuts; macOS drops keyups under Cmd
    if (KEYMAP[e.code]) { held.add(KEYMAP[e.code]); e.preventDefault(); }
    if (e.code === 'KeyR' && playing && !e.repeat) restart();
  });
  addEventListener('keyup', (e) => {
    if (e.key === 'Meta') releaseAll();
    else if (KEYMAP[e.code]) held.delete(KEYMAP[e.code]);
  });
  canvas.addEventListener('wheel', (e) => { if (playing) { renderer.zoom(e.deltaY > 0 ? 1.1 : 1 / 1.1); e.preventDefault(); } }, { passive: false });
  ui.restartBtn.addEventListener('click', () => { restart(); canvas.focus({ preventScroll: true }); });

  // Click to play; pause when the frame loses focus or is hidden (an embedded iframe needs focus for keys).
  let last = performance.now();
  const play = () => {
    releaseAll();
    playing = true;
    ui.setOverlay(null);
    canvas.focus({ preventScroll: true });
    last = performance.now();
  };
  const pause = () => {
    releaseAll();
    if (!playing) return;
    playing = false;
    ui.setOverlay('paused');
  };
  ui.overlay.addEventListener('click', () => { if (!playing) play(); });
  addEventListener('blur', pause);
  document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });

  const tick = (dt, draw = true) => {
    const { k, fwd, turn } = input();
    game.setInput({ fwd, turn });
    const events = game.update(dt);
    renderer.sync(game, events);
    for (const e of events) {
      if (e.type === 'goal') ui.toast('Goal reached');
      if (e.type === 'fall') ui.toast('Fell over · back to the start', 'warn');
    }
    ui.update(dt, k, game.hl);
    renderer.frame(dt, draw);
  };

  ui.setOverlay('start');
  renderer.frame(0);
  if (CAPTURE || params.has('test')) {
    window.__p049 = { game, renderer, ui, tick, held, play, playing: () => playing };
    window.__p049ready = true;
  }
  if (CAPTURE) return;
  new ResizeObserver(() => { resize(); if (!playing) renderer.frame(0); }).observe(canvas);
  const loop = (now) => {
    const dt = Math.min(MAX_FRAME_S, Math.max(0, (now - last) / 1000));
    last = now;
    if (playing) tick(dt);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  // Embedded on the website: the visitor already pressed Play there, so start right away.
  if (params.has('autoplay')) play();
}

main().catch((err) => {
  console.error(err);
  document.body.insertAdjacentHTML('beforeend', `<pre style="position:fixed;left:8px;bottom:8px;color:#fff">${err}</pre>`);
});
