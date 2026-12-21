// Forest course sampler and obstacle height scan, ported from play.py (sample_course, height_scan).

const f32 = Math.fround;

// Seeded uniform doubles in [0, 1) with 53 bits (sfc32, seeded by splitmix32).
export class Rng {
  constructor(seed) {
    let s = seed >>> 0;
    const sm = () => {
      s = (s + 0x9e3779b9) >>> 0;
      let z = s;
      z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
      z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
      return (z ^ (z >>> 16)) >>> 0;
    };
    this.a = sm(); this.b = sm(); this.c = sm(); this.d = sm();
    for (let i = 0; i < 16; i++) this.next32();
  }

  next32() {
    const t = (((this.a + this.b) >>> 0) + this.d) >>> 0;
    this.d = (this.d + 1) >>> 0;
    this.a = this.b ^ (this.b >>> 9);
    this.b = (this.c + (this.c << 3)) >>> 0;
    this.c = ((this.c << 21) | (this.c >>> 11)) >>> 0;
    this.c = (this.c + t) >>> 0;
    return t;
  }

  random() {
    return ((this.next32() >>> 5) * 67108864 + (this.next32() >>> 6)) / 9007199254740992;
  }
}

// numpy Generator.uniform: low + (high - low) * u, n values (or one number when n is undefined).
function uniformFrom(random) {
  return (low, high, n) => {
    if (n === undefined) return low + (high - low) * random();
    const out = new Float64Array(n);
    for (let i = 0; i < n; i++) out[i] = low + (high - low) * random();
    return out;
  };
}

// Distance from p to the segment a-b (as play.py's seg_dist).
function segDist(px, py, ax, ay, bx, by) {
  const abx = bx - ax, aby = by - ay;
  let t = ((px - ax) * abx + (py - ay) * aby) / Math.max(abx * abx + aby * aby, 1e-9);
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const dx = px - (ax + t * abx), dy = py - (ay + t * aby);
  return Math.sqrt(dx * dx + dy * dy);
}

const LINSPACE9 = Array.from({ length: 9 }, (_, i) => (i === 8 ? 1 : i * 0.125));

// One course from start: {goal [x, y], pillars [[x, y, r, z0, z1]], logs [[x, y, yaw, hl, hw, z0, z1]]}.
// random(): uniform [0, 1) doubles; with numpy's stream this reproduces play.py's sample_course exactly.
export function sampleCourse(random, start, heading, S, spread) {
  const U = uniformFrom(random);
  const dist = U(S.goal_distance_last[0], S.goal_distance_last[1]);
  const bearing = heading + U(-spread, spread);
  const al = [Math.cos(bearing), Math.sin(bearing)];
  const ac = [-al[1], al[0]];
  const cands = S.candidates, fhw = S.field_half_width, gap = S.min_gap;

  const nl = S.logs_last, lc = 4 * cands;
  const ends = []; // [p0x, p0y, p1x, p1y]
  const rad = new Float64Array(nl);
  const logOk = new Array(nl).fill(false);
  for (let j = 0; j < nl; j++) {
    const cu = U(0, 1, lc), cv = U(-fhw, fhw, lc);
    const phi = U(-Math.PI, Math.PI, lc);
    const half = U(S.log_length[0], S.log_length[1], lc);
    const cr = U(S.log_diameter[0], S.log_diameter[1], lc);
    let k = -1, p0x, p0y, p1x, p1y, ck;
    for (let i = 0; i < lc; i++) {
      const cx = cu[i] * dist, cy = cv[i];
      const h = half[i] / 2, r = cr[i] / 2;
      const axx = Math.cos(phi[i]) * h, axy = Math.sin(phi[i]) * h;
      const ax = cx - axx, ay = cy - axy, bx = cx + axx, by = cy + axy;
      if (i === 0) { p0x = ax; p0y = ay; p1x = bx; p1y = by; ck = r; }
      let ok = segDist(0, 0, ax, ay, bx, by) >= r + S.clear_start;
      ok = ok && segDist(dist, 0, ax, ay, bx, by) >= r + S.clear_goal;
      for (let m = 0; ok && m < j; m++) {
        if (!logOk[m]) continue;
        const e = ends[m];
        let d = Infinity;
        for (let q = 0; q < 9; q++) {
          const t = LINSPACE9[q];
          d = Math.min(d, segDist(ax + (bx - ax) * t, ay + (by - ay) * t, e[0], e[1], e[2], e[3]));
        }
        ok = d - r - rad[m] >= gap;
      }
      if (ok) { k = i; p0x = ax; p0y = ay; p1x = bx; p1y = by; ck = r; break; }
    }
    ends.push([p0x, p0y, p1x, p1y]);
    rad[j] = ck;
    logOk[j] = k >= 0;
  }

  const np = S.pillars_last;
  const pu = new Float64Array(np), pv = new Float64Array(np), pr = new Float64Array(np);
  const pilOk = new Array(np).fill(false);
  for (let j = 0; j < np; j++) {
    let cu, cv;
    if (j === 0) { // the blocker on the line A-B
      cu = U(0.35, 0.65, cands); cv = U(-S.blocker_offset, S.blocker_offset, cands);
    } else {
      cu = U(0, 1, cands); cv = U(-fhw, fhw, cands);
    }
    const cr = U(S.radius_range[0], S.radius_range[1], cands);
    let k = -1;
    for (let i = 0; i < cands; i++) {
      const x = cu[i] * dist, y = cv[i], r = cr[i];
      let ok = Math.hypot(x, y) >= r + S.clear_start;
      ok = ok && Math.hypot(x - dist, y) >= r + S.clear_goal;
      for (let m = 0; ok && m < nl; m++) {
        if (!logOk[m]) continue;
        const e = ends[m];
        ok = segDist(x, y, e[0], e[1], e[2], e[3]) - r - rad[m] >= gap;
      }
      for (let m = 0; ok && m < j; m++) {
        if (!pilOk[m]) continue;
        ok = Math.hypot(x - pu[m], y - pv[m]) - r - pr[m] >= gap;
      }
      if (ok) { k = i; break; }
    }
    const kk = k >= 0 ? k : 0;
    pu[j] = cu[kk] * dist; pv[j] = cv[kk]; pr[j] = cr[kk];
    pilOk[j] = k >= 0;
  }

  const pillars = [];
  for (let j = 0; j < np; j++) {
    if (!pilOk[j]) continue;
    pillars.push([start[0] + al[0] * pu[j] + ac[0] * pv[j], start[1] + al[1] * pu[j] + ac[1] * pv[j], pr[j], 0,
      S.pillar_height]);
  }
  const logs = [];
  for (let j = 0; j < nl; j++) {
    if (!logOk[j]) continue;
    const [ax, ay, bx, by] = ends[j];
    const mx = (ax + bx) / 2, my = (ay + by) / 2, dx = bx - ax, dy = by - ay;
    logs.push([start[0] + al[0] * mx + ac[0] * my, start[1] + al[1] * mx + ac[1] * my, bearing + Math.atan2(dy, dx),
      Math.sqrt(dx * dx + dy * dy) / 2, rad[j], 0, 2 * rad[j]]);
  }
  return { goal: [start[0] + al[0] * dist, start[1] + al[1] * dist], pillars, logs };
}

// Tallest ground-standing obstacle over each heading-aligned grid cell (0 where free), written to out.
export function heightScan(pillars, logs, rx, ry, yaw, grid, halfCell, out, off = 0, groundTol = 0.05) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const cf = f32(c), sf = f32(s);
  const G = grid.length / 2;
  for (let g = 0; g < G; g++) {
    const gx = grid[2 * g], gy = grid[2 * g + 1];
    const x = rx + f32(cf * gx) - f32(sf * gy);
    const y = ry + f32(sf * gx) + f32(cf * gy);
    let h = 0;
    for (const p of pillars) {
      if (p[3] < groundTol && Math.hypot(x - p[0], y - p[1]) < p[2] + halfCell) h = Math.max(h, p[4]);
    }
    for (const b of logs) {
      if (!(b[5] < groundTol)) continue;
      const dx = x - b[0], dy = y - b[1];
      const cb = Math.cos(b[2]), sb = Math.sin(b[2]);
      if (Math.abs(cb * dx + sb * dy) < b[3] + halfCell && Math.abs(-sb * dx + cb * dy) < b[4] + halfCell) {
        h = Math.max(h, b[6]);
      }
    }
    out[off + g] = h;
  }
  return out;
}
