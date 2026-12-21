// Overlay UI: title, arrow-key cluster (lights up held keys, pressable on touch screens), restart
// button, toasts, the click-to-play / paused card and the high-level skill dial.
// Animations run on the app clock (update(dt)), not CSS transitions, so captures are exact.
const ARROW = {
  up: 'M12 5l6.5 7h-4.5v7h-4v-7h-4.5z', down: 'M12 19l-6.5-7h4.5v-7h4v7h4.5z',
  left: 'M5 12l7-6.5v4.5h7v4h-7v4.5z', right: 'M19 12l-7 6.5v-4.5h-7v-4h7v-4.5z',
};
const svgArrow = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
const TOAST_S = 2.2;

function el(tag, cls, html = '') {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  e.innerHTML = html;
  return e;
}

export class UI {
  constructor(root, { numCodes = 32 } = {}) {
    this.root = root;
    this.numCodes = numCodes;
    this.time = 0;
    this.toasts = [];
    this.pressed = new Set();      // keys pressed on screen (touch / mouse)
    const scale = () => {  // UI scale from the frame size (1 at 1280 x 720)
      const u = Math.min(1.3, Math.max(0.68, Math.min(innerWidth / 1280, innerHeight / 720)));
      document.documentElement.style.setProperty('--u', u.toFixed(3));
    };
    scale();
    addEventListener('resize', scale);

    this.title = el('div', 'panel title', '<div class="t1">Obstacle Avoidance</div><div class="t2">Guide the robot to each beacon</div>');
    this.restartBtn = el('button', 'panel restart', `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5a7 7 0 1 1-6.6 4.7l1.9.6A5 5 0 1 0 12 7v3L7.5 6 12 2z"/></svg><span>Restart</span><kbd>R</kbd>`);
    this.restartBtn.title = 'Restart (R)';
    this.keys = el('div', 'panel keys');
    const cluster = el('div', 'cluster');
    this.caps = {};
    for (const k of ['up', 'left', 'down', 'right']) {
      const b = el('button', `cap cap-${k}`, svgArrow(ARROW[k]));
      b.setAttribute('aria-label', { up: 'walk', down: 'walk back', left: 'turn left', right: 'turn right' }[k]);
      const on = (ev) => { ev.preventDefault(); this.pressed.add(k); b.setPointerCapture?.(ev.pointerId); };
      const off = () => this.pressed.delete(k);
      b.addEventListener('pointerdown', on);
      b.addEventListener('pointerup', off);
      b.addEventListener('pointercancel', off);
      b.addEventListener('lostpointercapture', off);
      b.addEventListener('contextmenu', (ev) => ev.preventDefault());  // long press on phones
      this.caps[k] = b;
      cluster.appendChild(b);
    }
    this.keys.append(cluster, el('div', 'legend', '<span><b>&uarr;</b> walk</span><span><b>&darr;</b> back</span><span><b>&larr; &rarr;</b> turn</span>'));
    this.toastBox = el('div', 'toasts');
    this.joy = this.makeJoystick();
    // Touch devices get the joystick, also where the browser does not report a coarse pointer.
    const touch = () => matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0 || 'ontouchstart' in window;
    document.documentElement.classList.toggle('touch', touch());
    root.append(this.title, this.restartBtn, this.keys, this.joy, this.toastBox);

    const ticks = Array.from({ length: numCodes }, (_, i) => {
      const a = (i / numCodes) * 2 * Math.PI - Math.PI / 2;
      const x0 = 32 + 25 * Math.cos(a), y0 = 32 + 25 * Math.sin(a), x1 = 32 + 29 * Math.cos(a), y1 = 32 + 29 * Math.sin(a);
      return `<line class="tick" data-i="${i}" x1="${x0.toFixed(2)}" y1="${y0.toFixed(2)}" x2="${x1.toFixed(2)}" y2="${y1.toFixed(2)}"/>`;
    }).join('');
    this.skill = el('div', 'panel skill', `
      <svg class="dial" viewBox="0 0 64 64" aria-hidden="true">${ticks}
        <circle class="track" cx="32" cy="32" r="20"/>
        <circle class="hold" cx="32" cy="32" r="20" pathLength="100" transform="rotate(-90 32 32)"/>
        <text class="code" x="32" y="33">0</text></svg>
      <div class="skill-text"><div class="s1">Skill <b class="code-n">0</b></div><div class="s2">chosen by the policy</div>
        <div class="s3">held <span class="hold-s">0</span> ms</div></div>`);
    root.appendChild(this.skill);
    this.tickEls = [...this.skill.querySelectorAll('.tick')];
    this.holdEl = this.skill.querySelector('.hold');
    this.codeText = this.skill.querySelector('.code');
    this.codeN = this.skill.querySelector('.code-n');
    this.holdS = this.skill.querySelector('.hold-s');
    this.lastCode = -1;

    this.overlay = el('div', 'overlay', `
      <div class="card">
        <div class="o-title">Obstacle Avoidance</div>
        <div class="o-sub">Steer a simulated humanoid through the forest to each beacon.</div>
        <button class="play" aria-label="Play"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7.5 5.5v13l11-6.5z"/></svg></button>
        <div class="o-state">Click to play</div>
        <div class="o-keys"><span class="mini">${svgArrow(ARROW.up)}</span> walk
          <span class="mini">${svgArrow(ARROW.down)}</span> back
          <span class="mini">${svgArrow(ARROW.left)}</span><span class="mini">${svgArrow(ARROW.right)}</span> turn
          <span class="mini txt">R</span> restart</div>
        <div class="o-progress"><div class="bar"></div></div>
      </div>`);
    root.appendChild(this.overlay);
    this.playBtn = this.overlay.querySelector('.play');
    this.stateEl = this.overlay.querySelector('.o-state');
    this.barEl = this.overlay.querySelector('.bar');
  }

  // Touch screens: a thumb joystick instead of the arrow cluster. It feeds the same discrete keys
  // (walk/back, turn left/right) the policy was trained on, through this.pressed.
  makeJoystick() {
    const joy = el('div', 'joy', '<div class="joy-ring"></div><div class="joy-knob"></div>');
    const knob = joy.querySelector('.joy-knob');
    const DEAD = 0.32;  // fraction of the radius before a direction counts
    let id = null, cx = 0, cy = 0, r = 1;
    const set = (dx, dy) => {
      const d = Math.hypot(dx, dy), m = Math.min(1, d / r), ux = d ? dx / d : 0, uy = d ? dy / d : 0;
      knob.style.transform = `translate(calc(-50% + ${(ux * m * r).toFixed(1)}px), calc(-50% + ${(uy * m * r).toFixed(1)}px))`;
      const nx = ux * m, ny = uy * m;
      for (const k of ['up', 'down', 'left', 'right']) this.pressed.delete(k);
      if (ny < -DEAD) this.pressed.add('up');
      if (ny > DEAD) this.pressed.add('down');
      if (nx < -DEAD) this.pressed.add('left');
      if (nx > DEAD) this.pressed.add('right');
      joy.classList.toggle('active', id !== null);
    };
    joy.addEventListener('pointerdown', (ev) => {
      ev.preventDefault();
      const b = joy.getBoundingClientRect();
      cx = b.left + b.width / 2; cy = b.top + b.height / 2; r = b.width * 0.36;
      id = ev.pointerId;
      joy.setPointerCapture?.(ev.pointerId);
      set(ev.clientX - cx, ev.clientY - cy);
    });
    joy.addEventListener('pointermove', (ev) => { if (ev.pointerId === id) set(ev.clientX - cx, ev.clientY - cy); });
    const end = (ev) => { if (ev.pointerId !== id) return; id = null; set(0, 0); };
    joy.addEventListener('pointerup', end);
    joy.addEventListener('pointercancel', end);
    joy.addEventListener('lostpointercapture', end);
    joy.addEventListener('contextmenu', (ev) => ev.preventDefault());
    this.resetJoy = () => { id = null; set(0, 0); };
    return joy;
  }

  // mode: 'loading' | 'start' | 'paused' | 'error' | null (hidden); progress 0..1 while loading.
  setOverlay(mode, progress = 0, message = '') {
    this.overlay.style.display = mode ? '' : 'none';
    this.overlay.dataset.mode = mode || '';
    this.playBtn.disabled = mode !== 'start' && mode !== 'paused';
    if (mode === 'loading') this.stateEl.textContent = `Loading… ${Math.floor(progress * 100)} %`;
    if (mode === 'start') this.stateEl.textContent = matchMedia('(pointer: coarse)').matches ? 'Tap to play' : 'Click to play';
    if (mode === 'paused') this.stateEl.textContent = 'Paused · click to resume';
    if (mode === 'error') this.stateEl.textContent = message;
    this.barEl.style.width = `${(progress * 100).toFixed(1)}%`;
  }

  toast(text, kind = 'info') {
    const t = el('div', `toast toast-${kind}`, `<span class="dot"></span>${text}`);
    this.toastBox.appendChild(t);
    this.toasts.push({ el: t, born: this.time });
  }

  // held: set of 'up' | 'down' | 'left' | 'right'; hl: {code, holdTotal, holdLeft} or null.
  update(dt, held, hl) {
    this.time += dt;
    for (const k of Object.keys(this.caps)) this.caps[k].classList.toggle('on', held.has(k));
    this.toasts = this.toasts.filter((t) => {
      const age = this.time - t.born;
      if (age > TOAST_S) { t.el.remove(); return false; }
      const a = Math.min(1, age / 0.18, (TOAST_S - age) / 0.35);
      t.el.style.opacity = a.toFixed(3);
      t.el.style.transform = `translateY(${((1 - Math.min(1, age / 0.18)) * -8).toFixed(1)}px)`;
      return true;
    });
    if (hl) {
      if (hl.code !== this.lastCode) {
        this.tickEls[this.lastCode]?.classList.remove('on');
        this.tickEls[hl.code]?.classList.add('on');
        this.codeText.textContent = String(hl.code);
        this.codeN.textContent = String(hl.code);
        this.lastCode = hl.code;
      }
      const f = hl.holdTotal > 0 ? Math.max(0, Math.min(1, hl.holdLeft / hl.holdTotal)) : 0;
      this.holdEl.style.strokeDasharray = `${(f * 100).toFixed(2)} 100`;
      this.holdS.textContent = Math.round(hl.holdTotal * 1000);
    }
  }
}
