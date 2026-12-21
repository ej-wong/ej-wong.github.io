// Trees and logs of the current course, their swap animation on a new course, and the occluder
// fade: a tree or log that truly hides the robot from the camera turns see-through as a whole
// object (rule ported from scene_obstacle_avoidance._blocking, plus the crown and logs).
import * as THREE from 'three';
import { hash } from './util.js';

const CANOPY_BOTTOM = 1.75;                    // m, lowest foliage (G1 head tops out near 1.35 m)
const CROWNS = [                               // model, bottom tier radius (unscaled, m), tiers
  ['crown_a', 0.64, 5], ['crown_b', 0.60, 6], ['crown_c', 0.68, 4], ['crown_d', 0.56, 5]];

// Crown radius at height zl above its lowest foliage (unscaled): stacked 7-sided cone tiers, the
// bottom one 0.85 m tall, each next 7 % shorter, 78 % of the radius, starting half a tier higher,
// the top one 1.35x taller (p_trees README); flat sides at cos(pi/7) of the corner radius.
function crownRadius(R0, tiers, zl) {
  let r = 0, b = 0, h = 0.85, R = R0;
  for (let i = 0; i < tiers; i++) {
    const hh = i === tiers - 1 ? h * 1.35 : h;
    if (zl >= b && zl <= b + hh) r = Math.max(r, R * (1 - (zl - b) / hh));
    b += hh / 2; h *= 0.93; R *= 0.78;
  }
  return r * Math.cos(Math.PI / 7);
}
function crownHeight(tiers) {
  let b = 0, h = 0.85;
  for (let i = 0; i < tiers - 1; i++) { b += h / 2; h *= 0.93; }
  return b + 1.35 * h;
}
const APPEAR_S = 0.7;                          // new course fades in, old one out, over this
export const FADE = {
  opacity: 0.25,      // opacity of an object hiding the robot
  fadeS: 0.3,         // seconds to fade fully in or out
  holdS: 0.4,         // stays faded this long after it stops hiding the robot
  margin: 0.06,       // clearance a sight line must keep from the object (m)
  heights: [0.35, 0.8, 1.2],  // points on the robot the camera must see, above the ground (m)
  leadS: 0.15,        // also keep the view clear to where the robot will be this far ahead
  leadDepth: 0.3,     // lead lines count only for objects this much nearer the camera than the robot (m)
  robotClear: 0.4,    // sight-line points this close to the robot are ignored (m)
  nearCamera: 0.25,   // a tree whose crown or trunk is this close to the camera fades (camera inside it)
  samples: 40,
};

class Prop {
  constructor(kind, group, shape) {
    this.kind = kind;
    this.group = group;
    this.shape = shape;
    this.appear = 0;
    this.target = 1;
    this.level = 1;            // occluder fade level (1 = opaque)
    this.blockUntil = -1;
    this.floor = FADE.opacity; // level while blocking: FADE.opacity, or 0 while the camera is inside it
  }
  get opacity() { return this.appear * this.level; }

  // Whether a point lies in the shape grown by m (trunk cylinder + crown tiers, or log box).
  inside(x, y, z, m) {
    const s = this.shape;
    if (this.kind === 'tree') {
      const d = Math.hypot(x - s.x, y - s.y);
      if (z > -m && z < CANOPY_BOTTOM + m && d < s.r + m) return true;
      if (z > CANOPY_BOTTOM - m && z < s.top + m) {
        const zl = Math.min(Math.max((z - CANOPY_BOTTOM) / s.s, 0), crownHeight(s.tiers));
        return d < crownRadius(s.R0, s.tiers, zl) * s.s + m;
      }
      return false;
    }
    const dx = x - s.x, dy = y - s.y, c = Math.cos(s.yaw), n = Math.sin(s.yaw);
    return Math.abs(c * dx + n * dy) < s.hl + m && Math.abs(-n * dx + c * dy) < s.hw + m && z > -m && z < s.h + m;
  }
}

export class Course {
  constructor(world, models) {
    this.world = world;
    this.models = models;
    this.props = [];
    this.id = null;
    this.time = 0;
  }

  _instance(name) {
    const o = this.models[name].clone();
    // Shadows from the sunlit faces: no light leaks under the overhang where a prop meets the ground.
    o.traverse((c) => { if (c.isMesh) { c.castShadow = true; c.receiveShadow = true; c.material.shadowSide = THREE.FrontSide; } });
    return o;
  }

  // course: {id, trunks: [{x, y, r, h}], logs: [{x, y, yaw, hl, hw, h}]}; instant skips the fade-in.
  set(course, instant = false) {
    if (course.id === this.id) return;
    this.id = course.id;
    for (const p of this.props) p.target = 0;
    for (const t of course.trunks) {
      const pick = Math.floor(hash(Math.round(t.x * 100), Math.round(t.y * 100), 3) * CROWNS.length);
      const yaw = hash(Math.round(t.x * 100), Math.round(t.y * 100), 4) * Math.PI * 2;
      const [crown, R0, tiers] = CROWNS[pick];
      const s = 0.8 + 1.6 * t.r;
      const g = new THREE.Group();
      g.position.set(t.x, t.y, 0);
      g.rotation.z = yaw;
      const trunk = this._instance('trunk');
      trunk.scale.set(t.r, t.r, 1);
      const top = this._instance(crown);
      top.position.z = CANOPY_BOTTOM;
      top.scale.setScalar(s);
      g.add(trunk, top);
      this.world.add(g);
      const p = new Prop('tree', g, { x: t.x, y: t.y, r: t.r, R0, tiers, s, top: CANOPY_BOTTOM + crownHeight(tiers) * s });
      if (instant) p.appear = 1;
      this.props.push(p);
    }
    for (const b of course.logs) {
      const g = this._instance('log');
      g.position.set(b.x, b.y, 0);
      g.rotation.z = b.yaw;
      g.scale.set(2 * b.hl, b.hw, b.hw);
      this.world.add(g);
      const p = new Prop('log', g, { x: b.x, y: b.y, yaw: b.yaw, hl: b.hl, hw: b.hw, h: 2 * b.hw });
      if (instant) p.appear = 1;
      this.props.push(p);
    }
  }

  // Props hiding the robot from eye (nearer the camera than the robot, a sight line blocked) -> their faded level.
  blocking(eye, look, robot, vel) {
    const fx = look[0] - eye[0], fy = look[1] - eye[1];
    const norm = Math.hypot(fx, fy) || 1;
    const depthOf = (x, y) => ((x - eye[0]) * fx + (y - eye[1]) * fy) / norm;
    const robotDepth = depthOf(robot[0], robot[1]);
    const lx = robot[0] + vel[0] * FADE.leadS, ly = robot[1] + vel[1] * FADE.leadS;
    const targets = [];
    for (const h of FADE.heights) targets.push([robot[0], robot[1], h, false], [lx, ly, h, true]);
    const out = new Map();
    for (const p of this.props) {
      if (p.target === 0) continue;
      const s = p.shape;
      if (p.kind === 'tree' && p.inside(eye[0], eye[1], eye[2], FADE.nearCamera)) {
        out.set(p, 0);  // camera inside the crown or trunk: fade out fully
        continue;
      }
      const depth = depthOf(s.x, s.y);
      if (depth >= robotDepth) continue;
      search: for (const [tx, ty, tz, lead] of targets) {
        if (lead && depth > robotDepth - FADE.leadDepth) continue;
        for (let i = 0; i <= FADE.samples; i++) {
          const u = i / FADE.samples;
          const px = eye[0] + u * (tx - eye[0]), py = eye[1] + u * (ty - eye[1]), pz = eye[2] + u * (tz - eye[2]);
          const away = Math.min(Math.hypot(px - robot[0], py - robot[1]), Math.hypot(px - tx, py - ty)) > FADE.robotClear;
          if (away && p.inside(px, py, pz, FADE.margin)) { out.set(p, FADE.opacity); break search; }
        }
      }
    }
    return out;
  }

  // Advance swap and occluder fades; returns props drawn see-through, as [{prop, opacity}].
  update(dt, view) {
    this.time += dt;
    if (view) {
      for (const [p, floor] of this.blocking(view.eye, view.look, view.robot, view.vel)) {
        if (this.time > p.blockUntil) p.floor = floor; else p.floor = Math.min(p.floor, floor);
        p.blockUntil = this.time + FADE.holdS;
      }
    }
    const step = dt / FADE.fadeS;
    for (const p of this.props) {
      p.level = this.time <= p.blockUntil ? Math.max(p.floor, p.level - step) : Math.min(1, p.level + step);
      p.appear = p.target > p.appear ? Math.min(1, p.appear + dt / APPEAR_S) : Math.max(0, p.appear - dt / APPEAR_S);
    }
    for (const p of this.props.filter((q) => q.target === 0 && q.appear === 0)) this.world.remove(p.group);
    this.props = this.props.filter((q) => !(q.target === 0 && q.appear === 0));
    for (const p of this.props) p.group.visible = p.opacity > 0;
    return this.props.filter((p) => p.opacity > 0 && p.opacity < 1);
  }

  // How much a ground point is covered by present obstacles (decor there shrinks away).
  cover(x, y) {
    let h = 0;
    for (const p of this.props) {
      if (p.appear <= 0) continue;
      if (p.inside(x, y, 0.05, 0.12)) h = Math.max(h, p.appear);
    }
    return h;
  }
}
