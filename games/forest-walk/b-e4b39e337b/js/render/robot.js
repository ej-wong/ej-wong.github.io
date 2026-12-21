// The G1: one node per MuJoCo body (robot.glb, built by tools/build_assets.py), posed from the
// sim's world body poses (xpos, xquat wxyz). Poses are shown one control step late and
// interpolated, so a 50 Hz sim moves smoothly at any display rate.
import * as THREE from 'three';

const STEP_S = 0.02;

export class Robot {
  constructor(world, gltfScene) {
    this.root = gltfScene;
    this.root.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    world.add(this.root);
    this.nodes = new Map();
    for (const c of this.root.children) this.nodes.set(c.name, c);
    this.map = null;          // sim body index -> node
    this.names = null;
    this.prev = null;         // {pos, quat} of the previous sim step
    this.curr = null;
    this.since = 0;
    this._qa = new THREE.Quaternion();
    this._qb = new THREE.Quaternion();
  }

  // Take the sim's current state; returns true when it is a new step.
  push(names, xpos, xquat, teleport = false) {
    if (names !== this.names) {
      this.names = names;
      this.map = names.map((n) => this.nodes.get(n) || null);
      teleport = true;
    }
    if (this.curr && !teleport && arraysEqual(this.curr.pos, xpos)) return false;
    const snap = { pos: Float64Array.from(xpos), quat: Float64Array.from(xquat) };
    this.prev = teleport || !this.curr ? snap : this._shown();
    this.curr = snap;
    this.since = 0;
    return true;
  }

  // The pose currently displayed, as a snapshot (blending continues from it).
  _shown() {
    const n = this.names.length, pos = new Float64Array(n * 3), quat = new Float64Array(n * 4);
    const a = Math.min(1, this.since / STEP_S);
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < 3; k++) pos[3 * i + k] = this.prev.pos[3 * i + k] * (1 - a) + this.curr.pos[3 * i + k] * a;
      this._qa.set(this.prev.quat[4 * i + 1], this.prev.quat[4 * i + 2], this.prev.quat[4 * i + 3], this.prev.quat[4 * i]);
      this._qb.set(this.curr.quat[4 * i + 1], this.curr.quat[4 * i + 2], this.curr.quat[4 * i + 3], this.curr.quat[4 * i]);
      this._qa.slerp(this._qb, a);
      quat[4 * i] = this._qa.w; quat[4 * i + 1] = this._qa.x; quat[4 * i + 2] = this._qa.y; quat[4 * i + 3] = this._qa.z;
    }
    return { pos, quat };
  }

  // Advance display time and pose the nodes.
  update(dt) {
    if (!this.curr) return;
    this.since += dt;
    const a = Math.min(1, this.since / STEP_S);
    for (let i = 0; i < this.map.length; i++) {
      const node = this.map[i];
      if (!node) continue;
      const p = this.prev.pos, c = this.curr.pos;
      node.position.set(p[3 * i] + (c[3 * i] - p[3 * i]) * a, p[3 * i + 1] + (c[3 * i + 1] - p[3 * i + 1]) * a,
        p[3 * i + 2] + (c[3 * i + 2] - p[3 * i + 2]) * a);
      const q = this.prev.quat, r = this.curr.quat;
      this._qa.set(q[4 * i + 1], q[4 * i + 2], q[4 * i + 3], q[4 * i]);
      this._qb.set(r[4 * i + 1], r[4 * i + 2], r[4 * i + 3], r[4 * i]);
      node.quaternion.copy(this._qa.slerp(this._qb, a));
    }
  }

  // Pelvis position as shown.
  pelvis(out = new THREE.Vector3()) {
    const n = this.nodes.get('pelvis');
    return n ? out.copy(n.position) : out.set(0, 0, 0.79);
  }
}

function arraysEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
