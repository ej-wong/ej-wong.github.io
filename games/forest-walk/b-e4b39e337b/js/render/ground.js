// Faceted meadow (flat at z = 0, one colour per triangle) that follows the robot in whole tiles,
// a plain under-plane to the horizon, and instanced grass tufts and flower patches.
// MuJoCo coordinates (z up); everything here lives in the renderer's z-up world group.
import * as THREE from 'three';
import { hash, srgb } from './util.js';

const CELL = 1.6;               // facet grid (m), as the P scenes' faceted_ground
const N = 16;                   // cells per tile side
export const TILE = CELL * N;   // the pattern repeats every TILE metres
const K = 3;                    // tiles drawn on each side of the robot's tile
const SHADES = [srgb(74, 120, 50), srgb(68, 112, 46), srgb(80, 127, 55), srgb(63, 105, 43)];
const FACET_FADE = [22, 70];    // facet colours blend to the mean colour over this distance (m)
const DECOR_FADE = [24, 36];    // tufts and flowers shrink away over this distance (m)
const DECOR_TILES = 2;          // decor drawn on each side of the robot's tile
const TUFTS_PER_TILE = 90, FLOWERS_PER_TILE = 7;

export const MEAN_COLOR = SHADES.reduce((c, s) => c.add(s), new THREE.Color(0, 0, 0)).multiplyScalar(1 / SHADES.length);

function jitter(i, j) {
  const a = ((i % N) + N) % N, b = ((j % N) + N) % N;
  return [(hash(a, b, 1) - 0.5) * 0.6 * CELL, (hash(a, b, 2) - 0.5) * 0.6 * CELL];
}

function facetGeometry() {
  const lo = -K * N, hi = (K + 1) * N;
  const vx = (i, j) => {
    const rim = i === lo || i === hi || j === lo || j === hi;
    const [dx, dy] = rim ? [0, 0] : jitter(i, j);
    return [i * CELL + dx, j * CELL + dy, 0];
  };
  const pos = [], col = [];
  for (let i = lo; i < hi; i++) {
    for (let j = lo; j < hi; j++) {
      const a = vx(i, j), b = vx(i + 1, j), c = vx(i + 1, j + 1), d = vx(i, j + 1);
      const tris = (i + j) % 2 === 0 ? [[a, b, c], [a, c, d]] : [[a, b, d], [b, c, d]];
      tris.forEach((t, k) => {
        const s = SHADES[Math.floor(hash(((i % N) + N) % N, ((j % N) + N) % N, 7 + k) * SHADES.length)];
        for (const p of t) { pos.push(...p); col.push(s.r, s.g, s.b); }
      });
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  const n = new Float32Array(pos.length);
  for (let k = 2; k < n.length; k += 3) n[k] = 1;
  g.setAttribute('normal', new THREE.BufferAttribute(n, 3));
  return g;
}

// Facet colours fade to the mean colour with distance (no far-field shimmer).
function facetMaterial() {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 });
  m.onBeforeCompile = (s) => {
    s.uniforms.uMean = { value: MEAN_COLOR };
    s.vertexShader = 'varying float vFacetFade;\n' + s.vertexShader.replace('#include <project_vertex>',
      `#include <project_vertex>\n vFacetFade = smoothstep(${FACET_FADE[0].toFixed(1)}, ${FACET_FADE[1].toFixed(1)}, -mvPosition.z);`);
    s.fragmentShader = 'uniform vec3 uMean;\nvarying float vFacetFade;\n' + s.fragmentShader.replace('#include <color_fragment>',
      '#include <color_fragment>\n diffuseColor.rgb = mix(diffuseColor.rgb, uMean, vFacetFade);');
  };
  m.customProgramCacheKey = () => 'facets';
  return m;
}

// Instanced decor material: per-instance hide (0..1) and a shrink with distance from the camera.
function decorMaterial(src, camXY) {
  const m = src.clone();
  m.onBeforeCompile = (s) => {
    s.uniforms.uCam = camXY;
    s.vertexShader = 'uniform vec2 uCam;\nattribute float aHide;\n' + s.vertexShader.replace('#include <begin_vertex>',
      `#include <begin_vertex>
       float dCam = length(instanceMatrix[3].xy - uCam);
       transformed *= (1.0 - aHide) * (1.0 - smoothstep(${DECOR_FADE[0].toFixed(1)}, ${DECOR_FADE[1].toFixed(1)}, dCam));`);
  };
  m.customProgramCacheKey = () => 'decor';
  return m;
}

export class Ground {
  constructor(world, models) {
    this.mesh = new THREE.Mesh(facetGeometry(), facetMaterial());
    this.mesh.receiveShadow = true;
    world.add(this.mesh);
    const under = new THREE.Mesh(new THREE.PlaneGeometry(9000, 9000),
      new THREE.MeshStandardMaterial({ color: MEAN_COLOR, roughness: 0.95, metalness: 0 }));
    under.position.z = -0.03;  // below the facets: any sub-pixel crack shows grass, never sky
    world.add(under);
    this.under = under;
    this.camXY = { value: new THREE.Vector2() };
    this.tile = null;
    this.decor = [];
    const kinds = [['tuft_a', TUFTS_PER_TILE / 2, 0.75, 1.15], ['tuft_b', TUFTS_PER_TILE / 2, 0.75, 1.15],
      ['flowers_a', FLOWERS_PER_TILE / 2, 0.8, 1.1], ['flowers_b', FLOWERS_PER_TILE / 2, 0.8, 1.1]];
    const tiles = (2 * DECOR_TILES + 1) ** 2;
    kinds.forEach(([name, perTile, s0, s1], kind) => {
      const src = models[name];
      src.updateMatrixWorld(true);
      const parts = [];
      src.traverse((o) => { if (o.isMesh) parts.push(o); });
      const count = Math.round(perTile) * tiles;
      const hide = new THREE.InstancedBufferAttribute(new Float32Array(count), 1);
      const meshes = parts.map((p) => {
        const g = p.geometry.clone().applyMatrix4(p.matrixWorld);
        g.setAttribute('aHide', hide);
        const im = new THREE.InstancedMesh(g, decorMaterial(p.material, this.camXY), count);
        im.receiveShadow = true;
        im.frustumCulled = false;
        world.add(im);
        return im;
      });
      this.decor.push({ kind, perTile: Math.round(perTile), s0, s1, meshes, hide, xy: new Float32Array(count * 2) });
    });
  }

  // Re-centre on the robot's tile (the pattern repeats, so nothing visibly moves).
  follow(rx, ry, camX, camY) {
    this.camXY.value.set(camX, camY);
    const ti = Math.floor(rx / TILE), tj = Math.floor(ry / TILE);
    this.under.position.set(Math.round(rx), Math.round(ry), -0.03);
    if (this.tile && this.tile[0] === ti && this.tile[1] === tj) return false;
    this.tile = [ti, tj];
    this.mesh.position.set(ti * TILE, tj * TILE, 0);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), z = new THREE.Vector3(0, 0, 1);
    for (const d of this.decor) {
      let k = 0;
      for (let a = -DECOR_TILES; a <= DECOR_TILES; a++) {
        for (let b = -DECOR_TILES; b <= DECOR_TILES; b++) {
          const ox = (ti + a) * TILE, oy = (tj + b) * TILE;
          for (let n = 0; n < d.perTile; n++) {
            const x = ox + hash(d.kind, n, 11) * TILE, y = oy + hash(d.kind, n, 12) * TILE;
            const s = d.s0 + (d.s1 - d.s0) * hash(d.kind, n, 13);
            q.setFromAxisAngle(z, hash(d.kind, n, 14) * Math.PI * 2);
            m.compose(new THREE.Vector3(x, y, 0), q, new THREE.Vector3(s, s, s));
            for (const im of d.meshes) im.setMatrixAt(k, m);
            d.xy[2 * k] = x; d.xy[2 * k + 1] = y;
            k++;
          }
        }
      }
      for (const im of d.meshes) im.instanceMatrix.needsUpdate = true;
    }
    return true;
  }

  // Hide decor inside obstacles and the goal: cover(x, y) -> 0..1 (1 = fully hidden).
  hideWhere(cover) {
    for (const d of this.decor) {
      const arr = d.hide.array;
      let changed = false;
      for (let k = 0; k < arr.length; k++) {
        const h = cover(d.xy[2 * k], d.xy[2 * k + 1]);
        if (Math.abs(h - arr[k]) > 1e-3) { arr[k] = h; changed = true; }
      }
      if (changed) d.hide.needsUpdate = true;
    }
  }
}
