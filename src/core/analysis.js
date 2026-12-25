// First pass: what is in every 10 ms frame, and what does the noise look like.
import { SR, HOP, TILE, N_LONG, BINS } from './const.js';
import { stft, istft, sqrtHann } from './fft.js';
import { prefilter, framePeaks, kWeight, winEnergy, bands, smooth, db, clamp, quantile } from './dsp.js';
import { spectralGain, applyGain } from './spectral.js';
import { speechProb } from './vad.js';

export const WL = sqrtHann(N_LONG, HOP);
const U = winEnergy(WL) * (N_LONG / 2); // turns sum|X|^2 into mean square
export const NB = 24, EB = 40;
export const BE = bands(BINS, NB), EE = bands(BINS, EB, 80, 16000);
const GRP = 10; // frames averaged for minimum statistics
const MINQ = 0.12, MINBIAS = 1.62; // 12% quantile of 100 ms averages -> mean, measured on white noise

export function longSpec(x, frames) { return stft(x, N_LONG, HOP, WL, frames); }
export function longInverse(S, n) { return istft(S, WL, n); }

/** minimum-statistics noise estimate on a coarse time grid */
function minStats(P, T) {
  const G = Math.floor(T / GRP), avg = new Float32Array(G * BINS);
  for (let g = 0; g < G; g++) {
    const o = g * BINS;
    for (let t = g * GRP; t < (g + 1) * GRP; t++) for (let k = 0, i = t * BINS; k < BINS; k++) avg[o + k] += P[i + k];
    for (let k = 0; k < BINS; k++) avg[o + k] /= GRP;
  }
  const step = 25, R = 50, out = [], tmp = new Float32Array(2 * R + 1); // every 2.5 s, +-5 s
  for (let c = 0; c < G + step; c += step) {
    const a = Math.max(0, Math.min(c, G - 1) - R), b = Math.min(G, c + R + 1), N = new Float32Array(BINS);
    for (let k = 0; k < BINS; k++) {
      let n = 0; for (let g = a; g < b; g++) tmp[n++] = avg[g * BINS + k];
      N[k] = quantile(tmp, n, MINQ) * MINBIAS;
    }
    out.push(N);
  }
  return (t) => out[Math.min(out.length - 1, Math.round(t / (step * GRP)))];
}

/**
 * x: 48 kHz mono incl. context; pre/core: frames of leading context and of payload.
 * Mutates x.
 */
export async function analyzeBlock({ ort, vad, hum }, x, pre, core, firstFrame) {
  const T = Math.floor(x.length / HOP);
  const pk = framePeaks(x, core, pre * HOP);
  prefilter(x, hum);
  const S = longSpec(x, T), P = new Float32Array(T * BINS);
  for (let i = 0; i < P.length; i++) P[i] = S.re[i] ** 2 + S.im[i] ** 2;
  const noise = minStats(P, T);

  // band excess over the noise floor
  const act = new Float32Array(T), lvl = new Float32Array(T), nlv = new Float32Array(T), K = kWeight(BINS);
  for (let t = 0; t < T; t++) {
    const N = noise(t), o = t * BINS; let a = 0, e = 0, ne = 0, top = 0;
    for (let k = 1; k < BINS; k++) { e += P[o + k] * K[k]; ne += N[k] * K[k]; }
    lvl[t] = db((2 * e) / U / 2); nlv[t] = db((2 * ne) / U / 2);
    for (let b = 0; b < NB; b++) {
      let s = 0, n = 0; for (let k = BE[b]; k < BE[b + 1]; k++) { s += P[o + k]; n += N[k]; }
      const w = BE[b + 1] - BE[b], z = db(s / (n + 1e-20)) - (2.2 + 5.5 / Math.sqrt(w));
      if (z > 0) { a += z; top = Math.max(top, z); }
    }
    act[t] = a / NB + 0.12 * top;
  }

  // two looks at speech: as recorded, and lightly cleaned with the level evened out
  const G = spectralGain(S, noise, { floorDb: -14, over: 1 });
  const d = longInverse(applyGain(S, G), x.length);
  const agc = (y) => {
    const e = new Float32Array(T);
    for (let t = 0; t < T; t++) { let s = 0; for (let i = t * HOP; i < (t + 1) * HOP; i++) s += y[i] * y[i]; e[t] = s / HOP; }
    const m = smooth(e, 80), q = Float32Array.from(m).sort()[Math.floor(T * 0.1)];
    let g0 = 0; const z = new Float32Array(y.length);
    for (let t = 0; t < T; t++) {
      const g1 = Math.min(3000, 0.07 / Math.sqrt(m[t] + q + 1e-12)); if (!t) g0 = g1;
      for (let i = 0; i < HOP; i++) z[t * HOP + i] = clamp(y[t * HOP + i] * (g0 + ((g1 - g0) * i) / HOP), -1, 1);
      g0 = g1;
    }
    return z;
  };
  const pr = await speechProb(ort, vad, agc(x), T), pd = await speechProb(ort, vad, agc(d), T);

  // learn the noise from frames that hold nothing else
  const busy = new Uint8Array(T);
  for (let t = 0; t < T; t++) if (pr[t] > 0.15 || pd[t] > 0.15 || act[t] > 0.75) for (let i = Math.max(0, t - 25); i < Math.min(T, t + 26); i++) busy[i] = 1;
  const tiles = [];
  for (let c = 0; c < core; c += TILE) {
    const N = new Float32Array(BINS), Q = new Float32Array(EB); let n = 0, m = 0;
    const end = Math.min(core, c + TILE), sp = new Float64Array(EB);
    for (let t = pre + c; t < pre + end; t++) {
      const o = t * BINS;
      if (!busy[t]) { n++; for (let k = 0; k < BINS; k++) N[k] += P[o + k]; }
      if (Math.max(pr[t], pd[t]) > 0.5) { m++; const M = noise(t); for (let b = 0; b < EB; b++) for (let k = EE[b]; k < EE[b + 1]; k++) sp[b] += P[o + k] - M[k]; }
    }
    if (n) for (let k = 0; k < BINS; k++) N[k] /= n;
    if (m) for (let b = 0; b < EB; b++) Q[b] = Math.max(0, sp[b] / m);
    tiles.push({ t: firstFrame + c, n, psd: N, min: noise(pre + (c + end) / 2).slice(), sn: m, sp: Q });
  }
  const cut = (a) => a.slice(pre, pre + core);
  return { pk, pr: cut(pr), pd: cut(pd), act: cut(act), lvl: cut(lvl), nlv: cut(nlv), tiles };
}

/** Noise profile that may drift over the recording. Returns fn(frame) -> PSD on a 2 s grid. */
export function noiseModel(tiles) {
  const grid = 200, memo = new Map();
  return (frame) => {
    const g = Math.round(frame / grid);
    let N = memo.get(g); if (N) return N;
    N = new Float32Array(BINS); const c = g * grid - TILE / 2;
    for (let tau = 600; ; tau *= 2) {
      let W = 0, last = tau > 20000;
      const use = [];
      for (const t of tiles) { const w = Math.exp(-Math.abs(t.t - c) / tau); if (w > 0.01 && t.n) { use.push([t, w * t.n]); W += w * t.n; } }
      if (W > 150 || (last && W > 30)) { for (const [t, w] of use) for (let k = 0; k < BINS; k++) N[k] += (w / W) * t.psd[k]; break; }
      if (last) { // no clean noise anywhere: fall back to minimum statistics
        let V = 0; for (const t of tiles) { const w = Math.exp(-Math.abs(t.t - c) / 1500); V += w; for (let k = 0; k < BINS; k++) N[k] += w * t.min[k]; }
        for (let k = 0; k < BINS; k++) N[k] /= V || 1; break;
      }
    }
    if (memo.size > 400) memo.clear();
    memo.set(g, N); return N;
  };
}

/** mean K-weighted level of a PSD in dBFS-like LUFS */
export function psdLevel(N) { const K = kWeight(BINS); let e = 0; for (let k = 1; k < BINS; k++) e += N[k] * K[k]; return db(e / U); }
