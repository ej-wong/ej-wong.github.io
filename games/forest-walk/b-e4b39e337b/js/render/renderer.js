// Game renderer: polygon sky, sun with a robot-following shadow map, faceted meadow, trees and
// logs, goal marker and the G1. It reads a game object with the sim interface
// (bodyNames, xpos, xquat, course, theta, hl) and never steps physics itself.
//
// See-through occluders are composited exactly as record_P.py does: the frame is rendered with
// every fading object, then without them group by group (nearest first), and blended as
// last pass + sum_k opacity_k * (pass k-1 - pass k), in linear HDR before tone mapping. Whole
// objects fade, shadows included, with no transparency sorting.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RGBELoader } from 'three/addons/loaders/RGBELoader.js';
import { Ground } from './ground.js';
import { Course } from './course.js';
import { Goals } from './goal.js';
import { Robot } from './robot.js';
import { m2t, wrap, damp, clamp, srgb } from './util.js';

const SUN = { azimuth: (215 * Math.PI) / 180, elevation: (43 * Math.PI) / 180 };  // MuJoCo frame, toward the sun
const SKY_SUN = { u: 1229.5 / 2048, v: 267.5 / 1024 };   // the sun's pixel in polygon_sky.hdr
const SHADOW = { half: 17, ahead: 7, size: 4096, bias: -0.0002, normalBias: 0.02, edge: 0.12 };
const CAMERA = { dist: 4.5, minDist: 2.5, maxDist: 9, pitch: (18 * Math.PI) / 180, lookZ: 0.7, tauPos: 0.3,
  tauYaw: 0.8,                       // s, each stage of the critically damped yaw ease (63 % of a turn in ~1.7 s)
  maxYawRate: (50 * Math.PI) / 180,  // rad/s
  goalHold: 1.5,                     // m, yaw holds still this close to the goal
  tauZoom: 0.15, vfov: 45, near: 0.1, far: 5000 };
const LOOK = { envDesaturate: 0.55, exposure: 1.0, sunColor: srgb(255, 244, 226), sunIntensity: 7.5, envIntensity: 2.0,
  skyIntensity: 1.0, fog: srgb(118, 142, 146), fogNear: 60, fogFar: 1400 };

// Shadows fade out toward the edge of the shadow map instead of stopping at a line.
let patched = false;
function patchShadowChunks() {
  if (patched) return;
  patched = true;
  const C = THREE.ShaderChunk;
  C.shadowmap_pars_fragment += `
#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
float shadowEdgeFade( vec4 c ) {
  vec3 p = c.xyz / c.w;
  float e = min( min( p.x, 1.0 - p.x ), min( p.y, 1.0 - p.y ) );
  return smoothstep( 0.0, ${SHADOW.edge.toFixed(3)}, e );
}
#endif
`;
  const a = '? getShadow( directionalShadowMap[ i ]';
  const b = 'vDirectionalShadowCoord[ i ] ) : 1.0;';
  if (!C.lights_fragment_begin.includes(a) || !C.lights_fragment_begin.includes(b)) throw new Error('three.js shadow chunk changed');
  C.lights_fragment_begin = C.lights_fragment_begin.replace(a, '? mix( 1.0, getShadow( directionalShadowMap[ i ]')
    .replace(b, 'vDirectionalShadowCoord[ i ] ), shadowEdgeFade( vDirectionalShadowCoord[ i ] ) ) : 1.0;');
}

class Compositor {
  constructor(renderer) {
    this.r = renderer;
    const opts = { type: THREE.HalfFloatType, depthBuffer: true };
    this.pass = new THREE.WebGLRenderTarget(1, 1, { ...opts, samples: 4 });
    this.acc = [new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false }),
      new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false })];
    this.cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const vs = 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
    this.accMat = new THREE.ShaderMaterial({
      uniforms: { tAcc: { value: null }, tPass: { value: null }, kAcc: { value: 0 }, kPass: { value: 1 } },
      vertexShader: vs, toneMapped: false, depthTest: false, depthWrite: false,
      fragmentShader: `uniform sampler2D tAcc, tPass; uniform float kAcc, kPass; varying vec2 vUv;
        void main(){ gl_FragColor = kAcc * texture2D(tAcc, vUv) + kPass * texture2D(tPass, vUv); }`,
    });
    this.outMat = new THREE.ShaderMaterial({
      uniforms: { tSrc: { value: null } }, vertexShader: vs, depthTest: false, depthWrite: false,
      fragmentShader: `uniform sampler2D tSrc; varying vec2 vUv;
        void main(){
          gl_FragColor = vec4(max(texture2D(tSrc, vUv).rgb, 0.0), 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
          float n = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
          gl_FragColor.rgb += (n - 0.5) / 255.0;
        }`,
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.accMat);
    this.quad.frustumCulled = false;
    this.quadScene = new THREE.Scene();
    this.quadScene.add(this.quad);
  }

  setSize(w, h) {
    this.pass.setSize(w, h);
    for (const t of this.acc) t.setSize(w, h);
  }

  _blit(mat, target) {
    this.quad.material = mat;
    this.r.setRenderTarget(target);
    this.r.render(this.quadScene, this.cam);
  }

  // groups: [{objects, alpha}] nearest first; objects are hidden pass by pass.
  render(scene, camera, groups) {
    const r = this.r;
    r.setRenderTarget(this.pass);
    r.render(scene, camera);
    let src = this.pass.texture;
    if (groups.length) {
      const n = groups.length;
      const coef = (k) => (k === 0 ? groups[0].alpha : k === n ? 1 - groups[n - 1].alpha : groups[k].alpha - groups[k - 1].alpha);
      let w = 0;
      this.accMat.uniforms.kAcc.value = 0;
      this.accMat.uniforms.tAcc.value = this.pass.texture;
      for (let k = 0; k <= n; k++) {
        if (k > 0) {
          for (const o of groups[k - 1].objects) o.visible = false;
          r.setRenderTarget(this.pass);
          r.render(scene, camera);
        }
        this.accMat.uniforms.tPass.value = this.pass.texture;
        this.accMat.uniforms.kPass.value = coef(k);
        this._blit(this.accMat, this.acc[w]);
        this.accMat.uniforms.tAcc.value = this.acc[w].texture;
        this.accMat.uniforms.kAcc.value = 1;
        w = 1 - w;
      }
      for (const g of groups) for (const o of g.objects) o.visible = true;
      src = this.acc[1 - w].texture;
    }
    this.outMat.uniforms.tSrc.value = src;
    this._blit(this.outMat, null);
  }
}

// Third-person camera: follows the robot's ground position at a fixed height and faces the goal
// (yaw eases toward the robot-to-goal bearing, rate capped); it never turns with the robot.
class CameraRig {
  constructor() {
    this.dist = CAMERA.dist;
    this.distTarget = CAMERA.dist;
    this.xy = null;
    this.yaw = 0;
    this.yawRate = 0;
    this.yawTarget = 0;
  }
  // Bearing from (x, y) to goal [x, y]; null without a goal or within goalHold of it.
  static bearing(x, y, goal) {
    if (!goal) return null;
    const dx = goal[0] - x, dy = goal[1] - y;
    return Math.hypot(dx, dy) > CAMERA.goalHold ? Math.atan2(dy, dx) : null;
  }
  // Jump to (x, y) facing the goal, or facing yaw when there is no bearing.
  snap(x, y, goal, yaw) {
    this.xy = [x, y];
    this.yaw = this.yawTarget = CameraRig.bearing(x, y, goal) ?? yaw;
    this.yawRate = 0;
  }
  zoom(factor) { this.distTarget = clamp(this.distTarget * factor, CAMERA.minDist, CAMERA.maxDist); }
  update(dt, x, y, goal) {
    if (!this.xy) this.snap(x, y, goal, this.yaw);
    this.xy = [damp(this.xy[0], x, CAMERA.tauPos, dt), damp(this.xy[1], y, CAMERA.tauPos, dt)];
    this.yawTarget = CameraRig.bearing(this.xy[0], this.xy[1], goal) ?? this.yawTarget;
    // Critically damped spring toward the target (exact step for any dt), turn rate capped.
    const w = 1 / CAMERA.tauYaw, e = Math.exp(-w * dt), cap = CAMERA.maxYawRate;
    const off = wrap(this.yaw - this.yawTarget);
    const k = (this.yawRate + w * off) * dt;
    this.yawRate = clamp((this.yawRate - w * k) * e, -cap, cap);
    this.yaw = wrap(this.yaw + clamp((off + k) * e - off, -cap * dt, cap * dt));
    this.dist = damp(this.dist, this.distTarget, CAMERA.tauZoom, dt);
    const c = Math.cos(CAMERA.pitch) * this.dist;
    const look = [this.xy[0], this.xy[1], CAMERA.lookZ];
    const eye = [look[0] - c * Math.cos(this.yaw), look[1] - c * Math.sin(this.yaw), look[2] + Math.sin(CAMERA.pitch) * this.dist];
    return { eye, look };
  }
}

export class GameRenderer {
  constructor(canvas, { base = './', preserve = false } = {}) {
    patchShadowChunks();
    this.base = base;
    const r = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance', alpha: false, preserveDrawingBuffer: preserve });
    r.toneMapping = THREE.NeutralToneMapping;
    r.toneMappingExposure = LOOK.exposure;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFSoftShadowMap;
    this.r = r;
    this.compositor = new Compositor(r);
    this.scene = new THREE.Scene();
    this.world = new THREE.Group();           // MuJoCo frame: z up
    this.world.rotation.x = -Math.PI / 2;
    this.scene.add(this.world);
    this.camera = new THREE.PerspectiveCamera(CAMERA.vfov, 16 / 9, CAMERA.near, CAMERA.far);
    this.rig = new CameraRig();
    this.cameraOverride = null;               // {eye: [x, y, z], look: [x, y, z], fov} in MuJoCo frame (stills)
    this.vel = [0, 0];
    this.lastPelvis = null;
    this.goal = null;                         // current goal [x, y] (MuJoCo frame) or null
    this.courseId = null;
    this.view = null;
  }

  async load(onProgress = () => {}) {
    const gltf = new GLTFLoader();
    const names = ['trunk', 'crown_a', 'crown_b', 'crown_c', 'crown_d', 'log', 'tuft_a', 'tuft_b', 'flowers_a', 'flowers_b', 'robot'];
    let done = 0;
    const total = names.length + 1;
    const tick = () => onProgress(++done / total);
    const models = {};
    const sky = new RGBELoader().loadAsync(`${this.base}assets/polygon_sky.hdr`).then((t) => { tick(); return t; });
    await Promise.all(names.map((n) => gltf.loadAsync(`${this.base}assets/${n}.glb`).then((g) => { models[n] = g.scene; tick(); })));
    this._setupSky(await sky);
    this._setupSun();
    this.ground = new Ground(this.world, models);
    this.course = new Course(this.world, models);
    this.goals = new Goals(this.world, 0.5);
    this.robot = new Robot(this.world, models.robot);
    // Black parts: neutral grey reflections, and both faces drawn (the head is open at the visor;
    // its dark inside shows there, as in MuJoCo's renders).
    this.robot.root.traverse((o) => {
      if (o.isMesh && o.material.name === 'g1_black') {
        o.material.side = THREE.DoubleSide;
        o.material.envMap = this.envGrey;
        o.material.envMapIntensity = LOOK.envIntensity;
        o.material.envMapRotation.set(0, this.skyTurn, 0);
        this.blackMat = o.material;
      }
    });
    // The head mesh is a ring with a tunnel through the visor; a dark core inside it (within the
    // head collision capsule, radius 0.068 m) keeps the meadow from showing through.
    const torso = this.robot.nodes.get('torso_link');
    if (torso && this.blackMat) {
      const core = new THREE.Mesh(new THREE.SphereGeometry(0.05, 24, 16), this.blackMat);
      core.position.set(0.01, 0, 0.415);
      core.receiveShadow = true;
      torso.add(core);
    }
  }

  _setupSky(tex) {
    tex.mapping = THREE.EquirectangularReflectionMapping;
    // Turn the sky about the vertical so its sun sits where the sun light comes from.
    const phiImg = (SKY_SUN.u - 0.5) * 2 * Math.PI;
    const phiWant = -SUN.azimuth;              // three.js azimuth of the MuJoCo direction
    this.skyTurn = phiImg - phiWant;
    this.scene.background = tex;
    this.scene.backgroundIntensity = LOOK.skyIntensity;
    this.scene.backgroundRotation.set(0, this.skyTurn, 0);
    // Image-based light from the sky with its sun clipped (the sun light covers it, with shadows):
    // half-way to grey for the scene (white stays white in shade), fully grey for the robot's black
    // parts, which show mostly reflections and would otherwise pick up the green meadow.
    const pmrem = new THREE.PMREMGenerator(this.r);
    const env = (desaturate) => {
      const src = tex.image.data, data = new Uint16Array(src.length);
      for (let i = 0; i < src.length; i += 4) {
        const c = [0, 1, 2].map((k) => Math.min(THREE.DataUtils.fromHalfFloat(src[i + k]), 1.5));
        const y = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
        for (let k = 0; k < 3; k++) data[i + k] = THREE.DataUtils.toHalfFloat(y + (c[k] - y) * (1 - desaturate));
        data[i + 3] = src[i + 3];
      }
      const t = new THREE.DataTexture(data, tex.image.width, tex.image.height, THREE.RGBAFormat, THREE.HalfFloatType);
      t.mapping = THREE.EquirectangularReflectionMapping;
      t.colorSpace = THREE.LinearSRGBColorSpace;
      t.minFilter = t.magFilter = THREE.LinearFilter;
      t.needsUpdate = true;
      const out = pmrem.fromEquirectangular(t).texture;
      t.dispose();
      return out;
    };
    this.scene.environment = env(LOOK.envDesaturate);
    this.scene.environmentIntensity = LOOK.envIntensity;
    this.scene.environmentRotation.set(0, this.skyTurn, 0);
    this.envGrey = env(1);
    pmrem.dispose();
    this.scene.fog = new THREE.Fog(LOOK.fog, LOOK.fogNear, LOOK.fogFar);
  }

  _setupSun() {
    const s = new THREE.DirectionalLight(LOOK.sunColor, LOOK.sunIntensity);
    s.castShadow = true;
    s.shadow.mapSize.set(SHADOW.size, SHADOW.size);
    const c = s.shadow.camera;
    c.left = c.bottom = -SHADOW.half;
    c.right = c.top = SHADOW.half;
    c.near = 1;
    c.far = 140;
    c.updateProjectionMatrix();
    s.shadow.bias = SHADOW.bias;
    s.shadow.normalBias = SHADOW.normalBias;
    this.scene.add(s, s.target);
    this.sun = s;
    const ce = Math.cos(SUN.elevation);
    this.sunDir = m2t(ce * Math.cos(SUN.azimuth), ce * Math.sin(SUN.azimuth), Math.sin(SUN.elevation)).normalize();
    this.sunU = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), this.sunDir).normalize();
    this.sunV = new THREE.Vector3().crossVectors(this.sunDir, this.sunU);
  }

  // Shadow box centred ahead of the view, snapped to whole shadow texels (no shimmer).
  _placeSun(look, yaw) {
    const c = m2t(look[0] + SHADOW.ahead * Math.cos(yaw), look[1] + SHADOW.ahead * Math.sin(yaw), 0);
    const texel = (2 * SHADOW.half) / SHADOW.size;
    const u = Math.round(c.dot(this.sunU) / texel) * texel, v = Math.round(c.dot(this.sunV) / texel) * texel;
    const l = c.dot(this.sunDir);
    const p = new THREE.Vector3().addScaledVector(this.sunU, u).addScaledVector(this.sunV, v).addScaledVector(this.sunDir, l);
    this.sun.target.position.copy(p);
    this.sun.position.copy(p).addScaledVector(this.sunDir, 70);
    this.sun.target.updateMatrixWorld();
  }

  resize(width, height, dpr = window.devicePixelRatio || 1) {
    this.empty = width < 1 || height < 1;  // hidden or collapsed frame: nothing is drawn
    if (this.empty) return;
    const ratio = Math.min(dpr, 2, Math.sqrt((3840 * 2160) / Math.max(1, width * height)));
    this.r.setPixelRatio(ratio);
    this.r.setSize(width, height, false);
    const v = this.r.getDrawingBufferSize(new THREE.Vector2());
    this.compositor.setSize(v.x, v.y);
    const aspect = width / Math.max(1, height);
    const minH = 2 * Math.atan(Math.tan((CAMERA.vfov * Math.PI) / 360) * 1.5);
    this.camera.aspect = aspect;
    this.camera.fov = Math.min(75, Math.max(CAMERA.vfov, (2 * Math.atan(Math.tan(minH / 2) / aspect) * 180) / Math.PI));
    this.camera.updateProjectionMatrix();
  }

  zoom(factor) { this.rig.zoom(factor); }

  // Read the game's state after game.update(); events from that call.
  sync(game, events = []) {
    const types = new Set(events.map((e) => e.type));
    let teleport = types.has('fall') || types.has('restart');
    const pel = game.bodyNames.indexOf('pelvis');
    const px = game.xpos[3 * pel], py = game.xpos[3 * pel + 1];
    if (this.lastPelvis && Math.hypot(px - this.lastPelvis[0], py - this.lastPelvis[1]) > 0.5) teleport = true;
    this.lastPelvis = [px, py];
    const first = this.courseId === null;
    if (types.has('goal')) this.goalReached = true;  // the next course may arrive in a later update
    if (types.has('restart') || types.has('fall')) this.goalReached = false;
    if (game.course && game.course.id !== this.courseId) {
      this.courseId = game.course.id;
      this.course.set(game.course, first);
      this.goals.set(game.course.goal, { collected: !!this.goalReached, instant: first });
      this.goalReached = false;
    }
    this.robot.push(game.bodyNames, game.xpos, game.xquat, teleport);
    this.goal = game.course ? game.course.goal : null;
    if (teleport || first) {
      this.rig.snap(px, py, this.goal, game.theta);
      this.vel = [0, 0];
    }
  }

  // Advance animations by dt (s) and draw (draw = false: advance only).
  frame(dt, draw = true) {
    this.robot.update(dt);
    const p = this.robot.pelvis();
    if (this.prevShown && dt > 0) {
      const k = 1 - Math.exp(-dt / 0.15);
      this.vel = [this.vel[0] + ((p.x - this.prevShown.x) / dt - this.vel[0]) * k, this.vel[1] + ((p.y - this.prevShown.y) / dt - this.vel[1]) * k];
    }
    this.prevShown = p.clone();
    let view = this.rig.update(dt, p.x, p.y, this.goal);
    let fov = null;
    if (this.cameraOverride) {
      view = { eye: this.cameraOverride.eye, look: this.cameraOverride.look };
      fov = this.cameraOverride.fov;
    }
    this.view = view;
    const fading = this.course.update(dt, { eye: view.eye, look: view.look, robot: [p.x, p.y], vel: this.vel });
    this.goals.update(dt);
    if (this.ground.follow(p.x, p.y, view.eye[0], view.eye[1]) || this.course.props.some((q) => q.appear > 0 && q.appear < 1)
        || this.goals.current?.state === 'in' || this.goals.leaving.length || this._decorDirty !== this.courseId) {
      this._decorDirty = this.courseId;
      this.ground.hideWhere((x, y) => Math.max(this.course.cover(x, y), this.goals.cover(x, y)));
    }
    this._placeSun(view.look, Math.atan2(view.look[1] - view.eye[1], view.look[0] - view.eye[0]));
    m2t(...view.eye, this.camera.position);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(m2t(...view.look));
    if (fov && this.camera.fov !== fov) { this.camera.fov = fov; this.camera.updateProjectionMatrix(); }
    // Fade groups: equal opacity together, most transparent first, so every blend weight stays >= 0
    // (no colour overshoot where groups overlap in depth, e.g. two courses crossfading).
    const groups = new Map();
    for (const q of fading) {
      const a = Math.round(q.opacity * 64) / 64;
      if (!groups.has(a)) groups.set(a, { alpha: a, objects: [] });
      groups.get(a).objects.push(q.group);
    }
    if (!draw || this.empty) return;
    const list = [...groups.values()].filter((g) => g.alpha < 1).sort((a, b) => a.alpha - b.alpha);
    for (const g of [...groups.values()].filter((g) => g.alpha >= 1)) for (const o of g.objects) o.visible = true;
    this.compositor.render(this.scene, this.camera, list);
  }
}
