// Goal marker: a flat target on the ground (outer edge = arrive radius) and a symbol floating
// between the robot's head (1.35 m) and the lowest foliage (1.75 m), so nothing can pass through
// the robot or a crown: gold rings with chevrons and a faceted gem. On arrival it bursts and lifts
// away; a new goal drops in. Transparent parts (ripples) are additive, so their draw order never matters.
import * as THREE from 'three';
import { srgb, smooth, easeOutBack, clamp } from './util.js';

const SYMBOL_Z = 1.585, BOB = 0.012;
const IN_S = 0.6, IN_DELAY = 0.25, COLLECT_S = 0.8, OUT_S = 0.4, RIPPLE_S = 1.8;

function decal(mat) {
  mat.polygonOffset = true;
  mat.polygonOffsetFactor = -2;
  mat.polygonOffsetUnits = -8;
  return mat;
}

function ringGeo(r0, r1, seg = 96, a0 = 0, a1 = Math.PI * 2) {
  return new THREE.RingGeometry(r0, r1, seg, 1, a0, a1 - a0);
}

const COLORS = {
  gold: () => new THREE.MeshStandardMaterial({ color: srgb(255, 190, 60), emissive: srgb(255, 150, 30), emissiveIntensity: 0.25, roughness: 0.45, metalness: 0.0 }),
  white: () => new THREE.MeshStandardMaterial({ color: srgb(250, 248, 240), roughness: 0.6 }),
};

// Ground target: gold outer and inner rings, four white chevrons pointing in (x-y plane, z up).
function groundTarget(R) {
  const g = new THREE.Group();
  const add = (geo, mat) => { const m = new THREE.Mesh(geo, decal(mat)); m.receiveShadow = true; g.add(m); };
  add(ringGeo(0.84 * R, R), COLORS.gold());
  add(ringGeo(0.44 * R, 0.52 * R), COLORS.gold());
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * Math.PI * 2 + Math.PI / 4;
    const shape = new THREE.Shape();
    const p = (r, t) => [r * R * Math.cos(a) - t * R * Math.sin(a), r * R * Math.sin(a) + t * R * Math.cos(a)];
    shape.moveTo(...p(0.6, 0)); shape.lineTo(...p(0.76, -0.13)); shape.lineTo(...p(0.76, -0.06));
    shape.lineTo(...p(0.66, 0)); shape.lineTo(...p(0.76, 0.06)); shape.lineTo(...p(0.76, 0.13));
    add(new THREE.ShapeGeometry(shape), COLORS.white());
  }
  g.position.z = 0.002;
  return g;
}

// Floating symbol: faceted gem (six-sided bipyramid with a table) with a soft glow.
function symbol() {
  const g = new THREE.Group();
  const pts = [];
  const n = 6;
  const ring = (r, z, ph) => Array.from({ length: n }, (_, k) => new THREE.Vector3(r * Math.cos(ph + (k / n) * 2 * Math.PI), r * Math.sin(ph + (k / n) * 2 * Math.PI), z));
  const top = ring(0.085, 0.11, Math.PI / 6), girdle = ring(0.155, 0.04, 0), apex = new THREE.Vector3(0, 0, -0.13);
  const tableC = new THREE.Vector3(0, 0, 0.11);
  for (let k = 0; k < n; k++) {
    const j = (k + 1) % n;
    pts.push(tableC, top[k], top[j]);                 // table
    pts.push(girdle[k], girdle[j], top[k]);           // crown facets
    pts.push(top[k], girdle[j], top[j]);
    pts.push(apex, girdle[j], girdle[k]);             // pavilion
  }
  const geo = new THREE.BufferGeometry().setFromPoints(pts);
  geo.computeVertexNormals();
  const mat = COLORS.gold();
  mat.emissiveIntensity = 0.35;
  const mesh = new THREE.Mesh(geo, mat);
  mesh.castShadow = true;
  g.add(mesh, halo());
  return g;
}

// Soft additive glow behind the symbol (camera-facing).
let haloTex = null;
function halo() {
  if (!haloTex) {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const x = c.getContext('2d'), gr = x.createRadialGradient(64, 64, 0, 64, 64, 64);
    gr.addColorStop(0, 'rgba(255,214,120,0.85)'); gr.addColorStop(0.35, 'rgba(255,190,80,0.35)'); gr.addColorStop(1, 'rgba(255,170,60,0)');
    x.fillStyle = gr; x.fillRect(0, 0, 128, 128);
    haloTex = new THREE.CanvasTexture(c);
    haloTex.colorSpace = THREE.SRGBColorSpace;
  }
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: haloTex, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, opacity: 0.7, fog: true }));
  s.scale.set(0.62, 0.62, 1);
  s.renderOrder = 3;
  return s;
}

function ripple(R) {
  const m = new THREE.Mesh(ringGeo(0.9, 1.0, 96), decal(new THREE.MeshBasicMaterial({
    color: srgb(255, 205, 110), transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false })));
  m.position.z = 0.003;
  m.renderOrder = 2;
  return m;
}

class Marker {
  constructor(R, x, y, instant) {
    this.R = R;
    this.group = new THREE.Group();
    this.group.position.set(x, y, 0);
    this.ground = groundTarget(R);
    this.sym = symbol();
    this.pulse = ripple(R);
    this.burst = ripple(R);
    this.group.add(this.ground, this.sym, this.pulse, this.burst);
    this.state = instant ? 'idle' : 'in';
    this.t = instant ? 1e3 : 0;
    this.phase = 0;
    this.spin = Math.atan2(y, x) * 3;
  }

  update(dt) {
    this.t += dt;
    this.phase += dt;
    let ground = 1, lift = 0, scale = 1, spinRate = 1.1, burst = -1;
    if (this.state === 'in') {
      const u = clamp((this.t - IN_DELAY) / IN_S, 0, 1);
      ground = clamp(easeOutBack(u), 0, 1.2);
      const v = clamp((this.t - IN_DELAY - 0.1) / IN_S, 0, 1);
      lift = 0.7 * (1 - smooth(v));
      scale = smooth(v);
      if (u >= 1 && v >= 1) this.state = 'idle';
    } else if (this.state === 'collect') {
      const u = clamp(this.t / COLLECT_S, 0, 1);
      ground = u < 0.35 ? 1 + 0.2 * smooth(u / 0.35) : 1.2 * (1 - smooth((u - 0.35) / 0.65));
      lift = 0.9 * smooth(u);
      scale = 1 - smooth(clamp((u - 0.2) / 0.8, 0, 1));
      spinRate = 1.1 + 9 * u;
      burst = u;
    } else if (this.state === 'out') {
      const u = clamp(this.t / OUT_S, 0, 1);
      ground = 1 - smooth(u);
      scale = 1 - smooth(u);
    }
    this.spin += spinRate * dt;
    this.ground.scale.setScalar(Math.max(ground, 1e-4));
    this.sym.position.z = SYMBOL_Z + BOB * Math.sin(this.phase * 2.4) + lift;
    this.sym.rotation.z = this.spin;
    this.sym.scale.setScalar(Math.max(scale, 1e-4));
    this.sym.visible = scale > 1e-3;
    const p = (this.phase % RIPPLE_S) / RIPPLE_S;  // idle pulse: a ring growing to the edge
    this.pulse.scale.setScalar(this.R * (0.25 + 0.75 * p));
    this.pulse.material.opacity = this.state === 'idle' ? 0.45 * Math.sin(Math.PI * p) : 0;
    this.burst.visible = burst >= 0;
    if (burst >= 0) {
      this.burst.scale.setScalar(this.R * (1 + 1.6 * smooth(burst)));
      this.burst.material.opacity = 0.9 * (1 - burst);
    }
    this.ground.visible = ground > 1e-3;
    return !((this.state === 'collect' && this.t >= COLLECT_S) || (this.state === 'out' && this.t >= OUT_S));
  }

  leave(collected) { this.state = collected ? 'collect' : 'out'; this.t = 0; }

  // Free GPU memory (the shared halo texture and three's shared sprite quad stay).
  dispose() {
    this.group.traverse((o) => {
      if (o.isMesh) { o.geometry.dispose(); o.material.dispose(); }
      else if (o.isSprite) o.material.dispose();
    });
  }
  presence() { return this.state === 'in' ? clamp((this.t - IN_DELAY) / IN_S, 0, 1) : this.state === 'idle' ? 1 : 0; }
}

export class Goals {
  constructor(world, radius = 0.5) {
    this.world = world;
    this.R = radius;
    this.current = null;
    this.leaving = [];
    this.key = null;
  }

  // goal [x, y] or null; collected: the previous goal was reached.
  set(goal, { collected = false, instant = false } = {}) {
    const key = goal ? `${goal[0].toFixed(3)},${goal[1].toFixed(3)}` : null;
    if (key === this.key) return;
    this.key = key;
    if (this.current) { this.current.leave(collected); this.leaving.push(this.current); }
    this.current = null;
    if (goal) {
      this.current = new Marker(this.R, goal[0], goal[1], instant);
      this.world.add(this.current.group);
    }
  }

  update(dt) {
    if (this.current) this.current.update(dt);
    this.leaving = this.leaving.filter((m) => {
      const alive = m.update(dt);
      if (!alive) { this.world.remove(m.group); m.dispose(); }
      return alive;
    });
  }

  // How much decor at (x, y) should hide (the target stays clean).
  cover(x, y) {
    const m = this.current;
    if (!m) return 0;
    const d = Math.hypot(x - m.group.position.x, y - m.group.position.y);
    return d < this.R + 0.15 ? m.presence() : 0;
  }
}
