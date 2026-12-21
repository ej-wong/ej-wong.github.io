// P049 forest game: the G1 in MuJoCo (WASM) with the HL + LL policy, stepped at 50 Hz.
// A port of deployment/p049_wasd_game/play.py (Game) without running (no Shift+W). See README.md.

import loadMujoco from './vendor/mujoco-3.17.0/mujoco.js';
import { Policy, loadTensors } from './policy.js';
import { Rng, sampleCourse, heightScan } from './course.js';

const f32 = Math.fround;
const FWD_NONE = 0, FWD_WALK = 1, FWD_S = 3; // play.py's indices (FWD_RUN = 2 is not used)
const TURN_NONE = 0, TURN_A = 1, TURN_D = 2;
const FWD_OF = { none: FWD_NONE, walk: FWD_WALK, back: FWD_S };
const TURN_OF = { none: TURN_NONE, left: TURN_A, right: TURN_D };
const MAX_CATCH_UP_S = 0.25;
const TWO_PI = 2 * Math.PI;

// ------------------------------------------------------------------ math (quaternions wxyz), as play.py
function quatRotate(w, x, y, z, v0, v1, v2, out) {
  const t0 = 2 * (y * v2 - z * v1), t1 = 2 * (z * v0 - x * v2), t2 = 2 * (x * v1 - y * v0);
  out[0] = v0 + w * t0 + (y * t2 - z * t1);
  out[1] = v1 + w * t1 + (z * t0 - x * t2);
  out[2] = v2 + w * t2 + (x * t1 - y * t0);
  return out;
}

function headingOf(q, o = 0) {
  const d = quatRotate(q[o], q[o + 1], q[o + 2], q[o + 3], 1, 0, 0, [0, 0, 0]);
  return Math.atan2(d[1], d[0]);
}

function quatMul(a, b) {
  const [w1, x1, y1, z1] = a, [w2, x2, y2, z2] = b;
  return [w1 * w2 - x1 * x2 - y1 * y2 - z1 * z2, w1 * x2 + x1 * w2 + y1 * z2 - z1 * y2,
    w1 * y2 - x1 * z2 + y1 * w2 + z1 * x2, w1 * z2 + x1 * y2 - y1 * x2 + z1 * w2];
}

export function wrap(a) { // Python's (a + pi) % (2 pi) - pi
  let m = (a + Math.PI) % TWO_PI;
  if (m !== 0 && m < 0) m += TWO_PI;
  return m - Math.PI;
}

// ------------------------------------------------------------------ loading
const IS_NODE = typeof process !== 'undefined' && !!(process.versions && process.versions.node)
  && typeof window === 'undefined';

async function fetchBytes(url) {
  if (IS_NODE && url.protocol === 'file:') {
    const { readFile } = await import('node:fs/promises');
    const b = await readFile(url);
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  }
  const r = await fetch(url);
  if (!r.ok) throw new Error(`could not load ${url} (${r.status})`);
  return r.arrayBuffer();
}

// One MuJoCo WASM module for every game on the page (a failed load is retried on the next call).
let mujocoModule = null;
function getMujoco() {
  if (!mujocoModule) mujocoModule = loadMujoco().catch((e) => { mujocoModule = null; throw e; });
  return mujocoModule;
}

// opts.base: URL of the folder that holds sim/ (default: found from this module's URL).
// opts.seed: course seed (default: random). opts.onProgress(fraction, label): optional.
// opts.model: model file relative to sim/ (default model.mjb; the checks load play.py's box logs).
export async function createGame(opts = {}) {
  let simUrl = new URL('./', import.meta.url);
  if (opts.base !== undefined && opts.base !== null) {
    const pageBase = typeof document !== 'undefined' ? document.baseURI : simUrl.href;
    simUrl = new URL('sim/', new URL(opts.base, pageBase));
  }
  const progress = opts.onProgress || (() => {});
  const text = async (name) => new TextDecoder().decode(await fetchBytes(new URL(name, simUrl)));
  progress(0, 'loading');
  const [mj, cfgText, manText, policyBuf, mjb] = await Promise.all([
    getMujoco(), text('game.json'), text('policy.json'), fetchBytes(new URL('policy.bin', simUrl)),
    fetchBytes(new URL(opts.model || 'model.mjb', simUrl)),
  ]);
  progress(0.9, 'starting');
  const cfg = JSON.parse(cfgText);
  const version = typeof mj.mj_versionString === 'function' ? mj.mj_versionString() : '?';
  if (version !== cfg.mujoco_version) throw new Error(`MuJoCo ${version} loaded; model.mjb needs ${cfg.mujoco_version}`);
  const vfs = new mj.MjVFS();
  let model;
  try {
    vfs.addBuffer('model.mjb', new Uint8Array(mjb));
    model = mj.MjModel.mj_loadModel('model.mjb', vfs);
  } finally {
    vfs.delete();
  }
  if (!model) throw new Error('could not load model.mjb');
  const policy = new Policy(loadTensors(JSON.parse(manText), policyBuf), cfg);
  let seed = opts.seed;
  if (seed === undefined || seed === null) {
    const a = new Uint32Array(1);
    if (globalThis.crypto && globalThis.crypto.getRandomValues) globalThis.crypto.getRandomValues(a);
    else a[0] = Math.floor(Math.random() * 2 ** 32);
    seed = a[0];
  }
  const game = new Game(mj, model, cfg, policy, seed >>> 0);
  progress(1, 'ready');
  return game;
}

// ------------------------------------------------------------------ the game
export class Game {
  constructor(mj, model, cfg, policy, seed) {
    this.mj = mj;
    this.model = model;
    this.data = new mj.MjData(model);
    this.cfg = cfg;
    this.policy = policy;
    this.seed = seed;
    this.rng = new Rng(seed);
    const S = (this.S = cfg.scenario);
    this.dt = cfg.dt;
    this.decimation = cfg.decimation;
    this.speeds = [0, S.walk_speed, S.run_speed, S.s_speed];
    this.turnRates = [0, S.turn_rate, -S.turn_rate];
    this.holdSteps = cfg.hold_steps;
    this.grid = Float64Array.from(cfg.scan_grid.flat());
    this.nScan = cfg.scan_grid.length;
    this.qadr = cfg.qadr; this.vadr = cfg.vadr; this.actOfDof = cfg.act_of_dof;
    this.nDof = cfg.qadr.length;
    this.pelvis = cfg.pelvis; this.head = cfg.head;
    this.pelvisRoot = this.model.body_rootid[this.pelvis];
    this.robotBodies = new Set(cfg.robot_bodies);
    this.treeGeoms = new Set([...cfg.pillar_slots, ...cfg.log_slots].map((s) => s.geom));
    // Logs collide as horizontal cylinders (model.mjb) or as play.py's boxes (the checks' model).
    const cyl = mj.mjtGeom.mjGEOM_CYLINDER.value;
    this.roundLogs = cfg.log_slots.map((s) => model.geom_type[s.geom] === cyl);
    // MuJoCo never recomputes a body's bounding volume, which culls contacts: each trunk / log body
    // has one node, equal to its geom's box when compiled (at the largest size), kept equal here.
    this.slotBvh = new Map();
    for (const { geom } of [...cfg.pillar_slots, ...cfg.log_slots]) {
      const b = model.geom_bodyid[geom], adr = model.body_bvhadr[b];
      let same = model.body_bvhnum[b] === 1 && model.body_geomnum[b] === 1;
      for (let k = 0; same && k < 6; k++) same = Math.abs(model.bvh_aabb[6 * adr + k] - model.geom_aabb[6 * geom + k]) < 1e-9;
      if (same) this.slotBvh.set(geom, adr);
    }
    // MuJoCo resets the data by itself on a bad qpos / qvel / qacc; counted in these warnings.
    this.badWarnings = ['mjWARN_BADQPOS', 'mjWARN_BADQVEL', 'mjWARN_BADQACC'].map((w) => mj.mjtWarning[w].value);
    this.disposed = false;
    this.defaultDof = Float32Array.from(cfg.default_dof_pos);
    this.pdOffset = Float32Array.from(cfg.pd_action_offset);
    this.actionScale = Float32Array.from(cfg.action_scale);
    this.nProp = this.policy.nProp;
    this.nHl = 1 + 3 + 3 + 3 + 2 * this.nDof + policy.numCodes + 4 + this.nScan;
    this._ll = new Float32Array(this.nProp);
    this._hl = new Float32Array(this.nHl);
    this._v3 = [0, 0, 0];
    this._vel = new Float64Array(6);
    this.bodyNames = cfg.body_names.slice();
    this.geoms = cfg.visual_geoms.map((g) => ({ ...g, bodyName: cfg.body_names[g.body] }));
    this.stats = { falls: 0, touches: 0, goals: 0, decisions: 0, steps: 0 };
    this.fwd = FWD_NONE; this.turn = TURN_NONE;
    this.switches = 0;
    this.courseId = 0;
    this.acc = 0;
    this.pending = [];
    for (const f of ['setInput', 'update', 'restart', 'newCourse']) this[f] = this[f].bind(this); // safe as callbacks
    this.restart();
    this._badSeen = this._badCount();
  }

  // ---------------------------------------------------------------- public interface
  setInput(input) {
    const { fwd, turn } = input || {};
    this.fwd = Object.prototype.hasOwnProperty.call(FWD_OF, fwd) ? FWD_OF[fwd] : FWD_NONE;
    this.turn = Object.prototype.hasOwnProperty.call(TURN_OF, turn) ? TURN_OF[turn] : TURN_NONE;
  }

  get input() {
    return { fwd: ['none', 'walk', 'run', 'back'][this.fwd], turn: ['none', 'left', 'right'][this.turn] };
  }

  // Advance whole 20 ms steps for dtSeconds of wall time; returns [{type}] events.
  update(dtSeconds) {
    if (this.disposed) return [];
    const dt = Number.isFinite(dtSeconds) && dtSeconds > 0 ? dtSeconds : 0;
    this.acc = Math.min(this.acc + dt, MAX_CATCH_UP_S);
    const events = this.pending;
    this.pending = [];
    while (this.acc >= this.dt - 1e-9) {
      this.acc -= this.dt;
      for (const e of this.step()) events.push(e);
    }
    if (this.acc < 0) this.acc = 0;
    return events;
  }

  get xpos() { return this.data.xpos; }
  get xquat() { return this.data.xquat; }
  get theta() { return this._theta; }
  get hl() {
    return { code: this.code, holdTotal: this.holdS, holdLeft: Math.max(this.holdLeft, 0) * this.dt,
      switches: this.switches };
  }
  get course() { return this._course; }

  restart() {
    this.spawn(0, 0, 0);
    this._newCourse([0, 0], 0);
    this.switches = 0;
  }

  // A new course from where the robot stands, laid out ahead along the travel direction.
  newCourse() {
    const p = this.rootPos();
    this._newCourse([p[0], p[1]], this._theta);
  }

  _newCourse(start, heading) {
    this.courseStart = start;
    const c = sampleCourse(() => this.rng.random(), start, heading, this.S, this.cfg.course_spread);
    this.placeCourse(c.goal, c.pillars, c.logs);
  }

  // ---------------------------------------------------------------- course
  _setGeom(geom, s0, s1, s2, h0, h1, h2) {
    const m = this.model;
    const size = m.geom_size, aabb = m.geom_aabb;
    size[3 * geom] = s0; size[3 * geom + 1] = s1; size[3 * geom + 2] = s2;
    m.geom_rbound[geom] = Math.sqrt(h0 * h0 + h1 * h1 + h2 * h2);
    aabb[6 * geom] = 0; aabb[6 * geom + 1] = 0; aabb[6 * geom + 2] = 0;
    aabb[6 * geom + 3] = h0; aabb[6 * geom + 4] = h1; aabb[6 * geom + 5] = h2;
    const adr = this.slotBvh.get(geom);
    if (adr !== undefined) {
      const bvh = m.bvh_aabb;
      for (let k = 0; k < 6; k++) bvh[6 * adr + k] = aabb[6 * geom + k];
    }
  }

  placeCourse(goal, pillars, logs) {
    this.goal = goal; this.pillars = pillars; this.logs = logs;
    this._applyCourse();
    this.courseId += 1;
    this._course = {
      id: this.courseId,
      goal: goal === null ? null : [goal[0], goal[1]],
      trunks: pillars.map((p) => ({ x: p[0], y: p[1], r: p[2], h: p[4] - p[3] })),
      logs: logs.map((b) => ({ x: b[0], y: b[1], yaw: b[2], hl: b[3], hw: b[4], h: b[6] - b[5] })),
    };
    this.pending.push({ type: 'newCourse' });
  }

  // The current course's mocap poses and slot geom sizes into the model and data.
  _applyCourse() {
    const d = this.data, cfg = this.cfg, hide = cfg.hide_z;
    const mp = d.mocap_pos, mq = d.mocap_quat;
    const { goal, pillars, logs } = this;
    cfg.pillar_slots.forEach(({ mocap, geom }, i) => {
      if (i < pillars.length) {
        const [x, y, r, z0, z1] = pillars[i];
        const h = (z1 - z0) / 2;
        this._setGeom(geom, r, h, 0, r, r, h);
        mp[3 * mocap] = x; mp[3 * mocap + 1] = y; mp[3 * mocap + 2] = z0 + h;
      } else {
        mp[3 * mocap] = 0; mp[3 * mocap + 1] = 0; mp[3 * mocap + 2] = hide;
      }
    });
    cfg.log_slots.forEach(({ mocap, geom }, i) => {
      if (i < logs.length) {
        const [x, y, yaw, hl, hw, z0, z1] = logs[i];
        const h = (z1 - z0) / 2; // = hw: the log lies on the ground
        if (this.roundLogs[i]) this._setGeom(geom, hw, hl, 0, hw, hw, hl); // radius, half length; axis on yaw
        else this._setGeom(geom, hl, hw, h, hl, hw, h);
        mp[3 * mocap] = x; mp[3 * mocap + 1] = y; mp[3 * mocap + 2] = z0 + h;
        mq[4 * mocap] = Math.cos(yaw / 2); mq[4 * mocap + 1] = 0; mq[4 * mocap + 2] = 0; mq[4 * mocap + 3] = Math.sin(yaw / 2);
      } else {
        mp[3 * mocap] = 0; mp[3 * mocap + 1] = 0; mp[3 * mocap + 2] = hide;
      }
    });
    const g = cfg.goal_mocap;
    if (goal === null) { mp[3 * g] = 0; mp[3 * g + 1] = 0; mp[3 * g + 2] = hide; }
    else { mp[3 * g] = goal[0]; mp[3 * g + 1] = goal[1]; mp[3 * g + 2] = 0; }
  }

  clearCourse() {
    this.placeCourse(null, [], []);
    this.courseStart = [0, 0];
  }

  // ---------------------------------------------------------------- episodes
  // The exported standing reset state, moved to (x, y) and turned to face yaw.
  spawn(x, y, yaw) {
    const cfg = this.cfg, d = this.data;
    const q = cfg.reset_qpos.slice(), v = cfg.reset_qvel.slice();
    const rot = [Math.cos(wrap(yaw - headingOf(q, 3)) / 2), 0, 0, Math.sin(wrap(yaw - headingOf(q, 3)) / 2)];
    const qr = quatMul(rot, q.slice(3, 7));
    q[3] = qr[0]; q[4] = qr[1]; q[5] = qr[2]; q[6] = qr[3];
    q[0] = x; q[1] = y;
    const vr = quatRotate(rot[0], rot[1], rot[2], rot[3], v[0], v[1], v[2], [0, 0, 0]);
    v[0] = vr[0]; v[1] = vr[1]; v[2] = vr[2];
    d.qpos.set(q);
    d.qvel.set(v);
    d.ctrl.fill(0);
    d.qfrc_applied.fill(0);
    this.mj.mj_forward(this.model, d);
    this._theta = this.heading();
    this.lastAction = new Float32Array(this.nDof);
    this.prevCode = -1; this.codeSteps = 0; this.code = 0; this.holdLeft = 0;
    this.holdS = 0;
    this.touching = false;
  }

  respawnAtCourseStart() {
    const s = this.courseStart;
    const goal = this.goal !== null ? this.goal : [s[0] + 1, s[1]];
    this.spawn(s[0], s[1], Math.atan2(goal[1] - s[1], goal[0] - s[0]));
  }

  // ---------------------------------------------------------------- state and observations
  rootPos() {
    const x = this.data.xpos, p = 3 * this.pelvis;
    return [x[p], x[p + 1], x[p + 2]];
  }

  heading() { return headingOf(this.data.xquat, 4 * this.pelvis); }

  // Pelvis angular and linear velocity at its centre of mass, world frame (mj_objectVelocity, flg_local 0).
  rootVelocity() {
    const d = this.data, b = this.pelvis, r = this.pelvisRoot;
    const cvel = d.cvel, xi = d.xipos, sc = d.subtree_com, out = this._vel;
    const w0 = cvel[6 * b], w1 = cvel[6 * b + 1], w2 = cvel[6 * b + 2];
    const d0 = xi[3 * b] - sc[3 * r], d1 = xi[3 * b + 1] - sc[3 * r + 1], d2 = xi[3 * b + 2] - sc[3 * r + 2];
    out[0] = w0; out[1] = w1; out[2] = w2;
    out[3] = cvel[6 * b + 3] - (d1 * w2 - d2 * w1);
    out[4] = cvel[6 * b + 4] - (d2 * w0 - d0 * w2);
    out[5] = cvel[6 * b + 5] - (d0 * w1 - d1 * w0);
    return out;
  }

  // [gravity in the root frame | root angular velocity in the root frame | dof_pos - default | dof_vel | last action]
  llObs(out = this._ll) {
    const d = this.data, xq = d.xquat, o = 4 * this.pelvis;
    const w = xq[o], x = -xq[o + 1], y = -xq[o + 2], z = -xq[o + 3];
    const vel = this.rootVelocity();
    const v = this._v3;
    quatRotate(w, x, y, z, 0, 0, -1, v);
    out[0] = v[0]; out[1] = v[1]; out[2] = v[2];
    quatRotate(w, x, y, z, vel[0], vel[1], vel[2], v);
    out[3] = v[0]; out[4] = v[1]; out[5] = v[2];
    const qpos = d.qpos, qvel = d.qvel, n = this.nDof;
    for (let i = 0; i < n; i++) {
      out[6 + i] = f32(f32(qpos[this.qadr[i]]) - this.defaultDof[i]);
      out[6 + n + i] = qvel[this.vadr[i]];
      out[6 + 2 * n + i] = this.lastAction[i];
    }
    return out;
  }

  command() { return [this.speeds[this.fwd], this.turnRates[this.turn]]; }

  // [proprio | held code one-hot | v* / run speed, theta* in the heading frame, A/D | obstacle height scan]
  hlObs(out = this._hl) {
    const d = this.data, xq = d.xquat, o = 4 * this.pelvis, S = this.S;
    const h = this.heading();
    const vel = this.rootVelocity();
    const p = this.rootPos();
    const c = Math.cos(h), s = Math.sin(h);
    out[0] = (p[2] - 0.7) / 0.2;
    out[1] = (c * vel[3] + s * vel[4]) / 2.0; out[2] = (-s * vel[3] + c * vel[4]) / 2.0; out[3] = vel[5] / 2.0;
    out[4] = (c * vel[0] + s * vel[1]) / 4.0; out[5] = (-s * vel[0] + c * vel[1]) / 4.0; out[6] = vel[2] / 4.0;
    const v = quatRotate(xq[o], -xq[o + 1], -xq[o + 2], -xq[o + 3], 0, 0, -1, this._v3);
    out[7] = v[0]; out[8] = v[1]; out[9] = v[2];
    const qpos = d.qpos, qvel = d.qvel, n = this.nDof;
    const k005 = f32(0.05);
    for (let i = 0; i < n; i++) {
      out[10 + i] = qpos[this.qadr[i]];
      out[10 + n + i] = f32(f32(qvel[this.vadr[i]]) * k005);
    }
    let k = 10 + 2 * n;
    const N = this.policy.numCodes;
    out.fill(0, k, k + N);
    if (this.prevCode >= 0) out[k + this.prevCode] = 1;
    k += N;
    const [vStar, rate] = this.command();
    const rel = this._theta - h;
    out[k] = vStar / S.run_speed; out[k + 1] = Math.cos(rel); out[k + 2] = Math.sin(rel); out[k + 3] = rate / S.turn_rate;
    k += 4;
    if (this.fwd === FWD_WALK) {
      heightScan(this.pillars, this.logs, p[0], p[1], h, this.grid, S.scan_step / 2, out, k);
    } else { // training met obstacles only under W / Shift+W; other keys saw open ground
      out.fill(0, k, k + this.nScan);
    }
    return out;
  }

  // ---------------------------------------------------------------- stepping
  // One 20 ms control step: HL decision when the hold ran out, LL action, physics; returns events.
  step() {
    if (this.disposed) return [];
    const d = this.data;
    const ll = this.llObs();
    if (this.holdLeft <= 0) {
      const r = this.policy.decide(this.hlObs(), ll, this.prevCode, this.codeSteps);
      if (this.prevCode >= 0 && r.code !== this.prevCode) this.switches += 1;
      this.code = r.code;
      this.holdLeft = this.holdSteps[r.hold];
      this.holdS = this.holdLeft * this.dt;
      this.stats.decisions += 1;
    }
    this.holdLeft -= 1;
    const action = this.policy.llAction(ll, this.code);
    const ctrl = d.ctrl;
    for (let i = 0; i < this.nDof; i++) ctrl[this.actOfDof[i]] = f32(this.pdOffset[i] + f32(this.actionScale[i] * action[i]));
    for (let i = 0; i < this.decimation; i++) this.mj.mj_step(this.model, d);
    this.lastAction.set(action);
    this.codeSteps = this.code === this.prevCode ? this.codeSteps + 1 : 1;
    this.prevCode = this.code;
    this._theta = wrap(this._theta + this.command()[1] * this.dt);
    this.stats.steps += 1;

    const events = [];
    const bad = this._badCount();
    if (bad !== this._badSeen || !this._finite()) {
      // MuJoCo reset the data by itself (robot at the origin, trunks and logs hidden), or the state
      // is not finite: restore the course and respawn as after a fall.
      this._badSeen = bad;
      this.stats.falls += 1;
      this.stats.resets = (this.stats.resets || 0) + 1;
      events.push({ type: 'fall' });
      this._applyCourse();
      this.respawnAtCourseStart();
      return events;
    }
    const x = d.xpos;
    if (x[3 * this.pelvis + 2] < this.cfg.fall_pelvis_height || x[3 * this.head + 2] < this.cfg.fall_head_height) {
      this.stats.falls += 1;
      events.push({ type: 'fall' });
      this.respawnAtCourseStart();
      return events;
    }
    const touching = this._touchingTree();
    if (touching && !this.touching) {
      this.stats.touches += 1;
      events.push({ type: 'touch' });
    }
    this.touching = touching;
    if (this.goal !== null) {
      const p = this.rootPos();
      const gx = this.goal[0] - p[0], gy = this.goal[1] - p[1];
      if (Math.sqrt(gx * gx + gy * gy) < this.S.arrive_radius) {
        this.stats.goals += 1;
        events.push({ type: 'goal' });
        this.newCourse();
        events.push(...this.pending);
        this.pending = [];
      }
    }
    return events;
  }

  // MuJoCo's bad qpos / qvel / qacc warnings so far (each one comes with an automatic data reset).
  // data.warning is the data's own vector: delete its items (copies), never the vector.
  _badCount() {
    const w = this.data.warning;
    let n = 0;
    for (const i of this.badWarnings) {
      const s = w.get(i);
      n += s.number;
      s.delete();
    }
    return n;
  }

  _finite() {
    const q = this.data.qpos, v = this.data.qvel;
    for (let i = 0; i < q.length; i++) if (!Number.isFinite(q[i])) return false;
    for (let i = 0; i < v.length; i++) if (!Number.isFinite(v[i])) return false;
    return true;
  }

  _touchingTree() {
    const d = this.data, n = d.ncon;
    if (n === 0) return false;
    const bodyOf = this.model.geom_bodyid, trees = this.treeGeoms, robot = this.robotBodies;
    const contacts = d.contact;
    try {
      const m = Math.min(n, contacts.size());
      for (let i = 0; i < m; i++) {
        const c = contacts.get(i);
        const g1 = c.geom1, g2 = c.geom2;
        c.delete();
        if ((trees.has(g1) && robot.has(bodyOf[g2])) || (trees.has(g2) && robot.has(bodyOf[g1]))) return true;
      }
    } finally {
      contacts.delete();
    }
    return false;
  }

  // Free this game's WASM objects (model and data); afterwards update() returns [] and the state
  // getters must not be read. The shared MuJoCo module stays loaded for other games.
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.data.delete();
    this.model.delete();
    this.data = null;
    this.model = null;
  }
}
