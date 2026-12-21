// P049 policy in plain JS (float32 weights, float32 rounding as in play.py's numpy Policy).
// HL: scan CNN + MLP residual on the frozen code + hold prior; LL: the frozen K low level.

const f32 = Math.fround;

// y = act(W x + b) for every layer but the last; W [out, in] row-major.
function linear(W, b, x, nIn, nOut, out) {
  for (let i = 0; i < nOut; i++) {
    const r = i * nIn;
    let s0 = 0, s1 = 0, s2 = 0, s3 = 0, j = 0;
    for (; j + 3 < nIn; j += 4) {
      s0 += W[r + j] * x[j];
      s1 += W[r + j + 1] * x[j + 1];
      s2 += W[r + j + 2] * x[j + 2];
      s3 += W[r + j + 3] * x[j + 3];
    }
    for (; j < nIn; j++) s0 += W[r + j] * x[j];
    out[i] = f32(f32(s0 + s1 + s2 + s3) + b[i]);
  }
  return out;
}

function relu(x) {
  for (let i = 0; i < x.length; i++) if (!(x[i] > 0)) x[i] = 0;
  return x;
}

function elu(x) {
  for (let i = 0; i < x.length; i++) if (!(x[i] > 0)) x[i] = f32(Math.expm1(Math.min(x[i], 0)));
  return x;
}

// log_softmax over x[off, off + n) into out[off, off + n) (float32 steps as numpy).
function logSoftmax(x, out, off = 0, n = x.length) {
  let m = -Infinity;
  for (let i = 0; i < n; i++) if (x[off + i] > m) m = x[off + i];
  let s = 0;
  for (let i = 0; i < n; i++) s += f32(Math.exp(f32(x[off + i] - m)));
  const ls = f32(Math.log(f32(s)));
  for (let i = 0; i < n; i++) out[off + i] = f32(f32(x[off + i] - m) - ls);
  return out;
}

function argmax(x, off = 0, n = x.length) {
  let k = 0, best = x[off];
  for (let i = 1; i < n; i++) if (x[off + i] > best) { best = x[off + i]; k = i; }
  return k;
}

// torch Conv2d: x [C, H, W] -> [O, H', W'].
function conv2d(x, C, H, Wd, w, b, O, K, stride, pad) {
  const Ho = Math.floor((H + 2 * pad - K) / stride) + 1, Wo = Math.floor((Wd + 2 * pad - K) / stride) + 1;
  const out = new Float32Array(O * Ho * Wo);
  for (let o = 0; o < O; o++) {
    for (let i = 0; i < Ho; i++) {
      for (let j = 0; j < Wo; j++) {
        let s = 0;
        for (let c = 0; c < C; c++) {
          for (let ki = 0; ki < K; ki++) {
            const y = i * stride + ki - pad;
            if (y < 0 || y >= H) continue;
            for (let kj = 0; kj < K; kj++) {
              const xx = j * stride + kj - pad;
              if (xx < 0 || xx >= Wd) continue;
              s += w[((o * C + c) * K + ki) * K + kj] * x[(c * H + y) * Wd + xx];
            }
          }
        }
        out[(o * Ho + i) * Wo + j] = f32(f32(s) + b[o]);
      }
    }
  }
  return { out, Ho, Wo };
}

class Mlp {
  constructor(T, prefix, n) {
    this.layers = [];
    for (let i = 0; i < n; i++) {
      const w = T[`${prefix}${i}.w`], b = T[`${prefix}${i}.b`];
      this.layers.push({ w: w.data, b: b.data, nOut: w.shape[0], nIn: w.shape[1], buf: new Float32Array(w.shape[0]) });
    }
    this.nIn = this.layers[0].nIn;
    this.nOut = this.layers[n - 1].nOut;
  }

  run(x, act) {
    const L = this.layers;
    for (let i = 0; i < L.length; i++) {
      const l = L[i];
      linear(l.w, l.b, x, l.nIn, l.nOut, l.buf);
      if (i < L.length - 1) act(l.buf);
      x = l.buf;
    }
    return x; // the last layer's buffer (overwritten by the next call)
  }
}

export class Policy {
  // tensors: {name: {data: Float32Array, shape}}; cfg: game.json.
  constructor(tensors, cfg) {
    const T = tensors;
    this.T = T;
    this.priorMu = new Mlp(T, 'll.prior_mu.', 3);
    this.priorLogvar = new Mlp(T, 'll.prior_logvar.', 3);
    this.trunk = new Mlp(T, 'll.trunk.', 4);
    this.hlHead = new Mlp(T, 'hl.head.', 3);
    this.chNet = new Mlp(T, 'ch.net.', 3);
    this.numCodes = cfg.num_codes;
    this.numHolds = cfg.hold_steps.length;
    this.scanShape = cfg.scan_shape;
    this.dt = cfg.dt;
    this.clamp = f32(cfg.ll.norm_clamp);
    this.logvarLo = cfg.ll.prior_logvar_clamp[0];
    this.logvarHi = cfg.ll.prior_logvar_clamp[1];
    this.chClamp = cfg.code_hold.clamp;
    this.holdClip = cfg.code_hold.hold_clip_s;
    const std = (v, eps) => Float32Array.from(v, (x) => f32(Math.sqrt(f32(x + f32(eps)))));
    this.muStd = std(T['ll.prior_mu.var'].data, cfg.ll.norm_eps);
    this.lvStd = std(T['ll.prior_logvar.var'].data, cfg.ll.norm_eps);
    this.chStd = std(T['ch.obs_var'].data, cfg.code_hold.eps);
    const nProp = T['ll.prior_mu.mean'].shape[0];
    this.nProp = nProp;
    this.latentDim = T['ll.codebook'].shape[1];
    this._normBuf = new Float32Array(nProp);
    this._trunkIn = new Float32Array(this.trunk.nIn);
    this._chIn = new Float32Array(this.chNet.nIn);
    this._hlIn = new Float32Array(this.hlHead.nIn);
    this.action = new Float32Array(this.trunk.nOut);
  }

  _norm(x, mean, std, clamp) {
    const out = this._normBuf;
    for (let i = 0; i < out.length; i++) {
      const v = f32(f32(x[i] - mean[i]) / std[i]);
      out[i] = v < -clamp ? -clamp : v > clamp ? clamp : v;
    }
    return out;
  }

  // K low level: D(s, mu_p(s) + sigma_p(s) * e_code) -> raw action [29] (a reused buffer).
  llAction(prop, code) {
    const T = this.T, n = this.nProp, L = this.latentDim;
    const inp = this._trunkIn;
    inp.set(prop.subarray ? prop.subarray(0, n) : prop.slice(0, n), 0);
    const mu = this.priorMu.run(this._norm(prop, T['ll.prior_mu.mean'].data, this.muStd, this.clamp), relu);
    for (let i = 0; i < L; i++) inp[n + i] = mu[i];
    const lv = this.priorLogvar.run(this._norm(prop, T['ll.prior_logvar.mean'].data, this.lvStd, this.clamp), relu);
    const cb = T['ll.codebook'].data;
    for (let i = 0; i < L; i++) {
      const c = lv[i] < this.logvarLo ? this.logvarLo : lv[i] > this.logvarHi ? this.logvarHi : lv[i];
      const sigma = f32(Math.exp(f32(0.5 * c)));
      inp[n + i] = f32(inp[n + i] + f32(sigma * cb[code * L + i]));
    }
    this.action.set(this.trunk.run(inp, relu));
    return this.action;
  }

  // Frozen predictor: log p(code) [32] and log p(hold | code) [32 * 13].
  codeHoldPrior(prop, prevCode, codeSteps) {
    const T = this.T, n = this.nProp, N = this.numCodes, H = this.numHolds;
    const x = this._chIn;
    x.set(this._norm(prop, T['ch.obs_mean'].data, this.chStd, this.chClamp), 0);
    x.fill(0, n, n + N + 1);
    if (prevCode >= 0) {
      x[n + prevCode] = 1;
      x[n + N] = f32(Math.min(codeSteps * this.dt, this.holdClip));
    }
    const out = this.chNet.run(x, relu);
    const code = logSoftmax(out.slice(0, N), new Float32Array(N));
    const hold = new Float32Array(N * H);
    for (let c = 0; c < N; c++) logSoftmax(out.subarray(N + c * H, N + (c + 1) * H), hold.subarray(c * H, (c + 1) * H));
    return { code, hold };
  }

  // HL actor: code offsets [32] and hold offsets [32 * 13].
  hlOffsets(obs) {
    const T = this.T, [C, Hs, Ws] = this.scanShape, N = this.numCodes;
    const nVec = obs.length - C * Hs * Ws;
    const scan = obs.subarray(nVec);
    const cv = (x, c, h, w, name, stride, pad) => {
      const wt = T[`hl.${name}.w`];
      const r = conv2d(x, c, h, w, wt.data, T[`hl.${name}.b`].data, wt.shape[0], wt.shape[2], stride, pad);
      elu(r.out);
      return { x: r.out, c: wt.shape[0], h: r.Ho, w: r.Wo };
    };
    let a = cv(scan, C, Hs, Ws, 'conv0', 2, 2);
    a = cv(a.x, a.c, a.h, a.w, 'conv1', 2, 1);
    a = cv(a.x, a.c, a.h, a.w, 'conv2', 2, 1);
    const pw = T['hl.proj.w'];
    const feat = elu(linear(pw.data, T['hl.proj.b'].data, a.x, pw.shape[1], pw.shape[0], new Float32Array(pw.shape[0])));
    const inp = this._hlIn;
    inp.set(obs.subarray(0, nVec), 0);
    inp.set(feat, nVec);
    const out = this.hlHead.run(inp, elu);
    return { code: out.slice(0, N), hold: out.slice(N) };
  }

  // Greedy code and hold bin, plus both log-prob tables (for checks).
  decide(obs, prop, prevCode, codeSteps) {
    const N = this.numCodes, H = this.numHolds;
    const prior = this.codeHoldPrior(prop, prevCode, codeSteps);
    const off = this.hlOffsets(obs);
    const codeSum = new Float32Array(N), holdSum = new Float32Array(N * H);
    for (let i = 0; i < N; i++) codeSum[i] = f32(off.code[i] + prior.code[i]);
    for (let i = 0; i < N * H; i++) holdSum[i] = f32(off.hold[i] + prior.hold[i]);
    const codeLp = logSoftmax(codeSum, new Float32Array(N));
    const holdLp = new Float32Array(N * H);
    for (let c = 0; c < N; c++) logSoftmax(holdSum, holdLp, c * H, H);
    const code = argmax(codeLp);
    return { code, hold: argmax(holdLp, code * H, H), codeLp, holdLp };
  }
}

// policy.json + policy.bin -> {name: {data, shape}}
export function loadTensors(manifest, buffer) {
  const all = new Float32Array(buffer, 0, manifest.count);
  const out = {};
  for (const [name, t] of Object.entries(manifest.tensors)) {
    const size = t.shape.reduce((a, b) => a * b, 1);
    out[name] = { data: all.subarray(t.offset, t.offset + size), shape: t.shape };
  }
  return out;
}
