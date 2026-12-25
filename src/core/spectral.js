// Classic noise reduction driven by a learned noise profile. No speech model here,
// so doors, footsteps and handling noises survive with their natural character.
//
// Log-spectral-amplitude gain (Ephraim-Malah) with decision-directed smoothing run
// forwards AND backwards in time (we have the file, so there is no need to be
// causal), combined with a presence probability from a small time-frequency
// neighbourhood. The neighbourhood is what stops watery "musical" noise.
import { clamp, expE1half } from './dsp.js';

/**
 * S: long-window STFT. noise(t) -> Float32Array PSD for frame t.
 * floorDb: gain where only noise is present. Returns the gain matrix (frames*bins).
 */
export function spectralGain(S, noise, { floorDb = -20, over = 1.15, dd = 0.94 } = {}) {
  const { re, im, frames: T, bins: B } = S;
  const G = new Float32Array(T * B), gam = new Float32Array(T * B);
  const gmin = Math.pow(10, floorDb / 20), ximin = 0.003;
  for (let t = 0; t < T; t++) {
    const N = noise(t), o = t * B;
    for (let k = 0; k < B; k++) gam[o + k] = Math.min(1e6, (re[o + k] ** 2 + im[o + k] ** 2) / (N[k] * over + 1e-20));
  }
  // local presence: mean of gamma over +-3 frames and a bandwidth that grows with frequency
  const pres = new Float32Array(T * B);
  {
    const acc = new Float64Array(B), cum = new Float64Array(B + 1), R = 3;
    for (let t = -R; t < T; t++) {
      if (t + R < T) for (let k = 0, o = (t + R) * B; k < B; k++) acc[k] += Math.min(400, gam[o + k]);
      if (t - R - 1 >= 0) for (let k = 0, o = (t - R - 1) * B; k < B; k++) acc[k] -= Math.min(400, gam[o + k]);
      if (t < 0) continue;
      const n = Math.min(T - 1, t + R) - Math.max(0, t - R) + 1;
      for (let k = 0; k < B; k++) cum[k + 1] = cum[k] + acc[k];
      for (let k = 0, o = t * B; k < B; k++) {
        const r = 2 + (k >> 6), a = Math.max(0, k - r), b = Math.min(B, k + r + 1);
        const g = Math.max(1e-3, (cum[b] - cum[a]) / ((b - a) * n));
        pres[o + k] = clamp((10 * Math.log10(g) - 1.6) / 3.2, 0, 1);
      }
    }
  }
  // sudden broadband onsets (a knock, a click) keep their attack
  const onset = new Float32Array(T);
  for (let t = 2; t < T; t++) {
    let a = 0, b = 0;
    for (let k = 20; k < B * 0.6; k += 2) { a += Math.min(400, gam[t * B + k]); b += Math.min(400, gam[(t - 2) * B + k]); }
    onset[t] = clamp((10 * Math.log10((a + 1) / (b + 1)) - 3) / 5, 0, 1);
  }
  for (const dir of [1, -1]) {
    const prev = new Float32Array(B);
    for (let i = 0; i < T; i++) {
      const t = dir > 0 ? i : T - 1 - i, o = t * B, on = Math.max(onset[t], t + 1 < T ? onset[t + 1] : 0);
      const a = dd * (1 - 0.6 * on);
      for (let k = 0; k < B; k++) {
        const g = gam[o + k];
        const xi = Math.max(ximin, a * prev[k] + (1 - a) * Math.max(0, g - 1));
        const r = xi / (1 + xi), h = Math.min(1, r * expE1half(r * g));
        prev[k] = h * h * g;
        G[o + k] += 0.5 * Math.log(h + 1e-6);
      }
    }
  }
  const lg = Math.log(gmin);
  for (let t = 0; t < T; t++) {
    const on = onset[t];
    for (let k = 0, o = t * B; k < B; k++) {
      let p = pres[o + k];
      if (on > 0 && gam[o + k] > 2) p = Math.max(p, on);
      G[o + k] = Math.exp(p * Math.max(G[o + k], lg) + (1 - p) * lg);
    }
  }
  return G;
}

export function applyGain(S, G) {
  const re = new Float32Array(S.re.length), im = new Float32Array(S.im.length);
  for (let i = 0; i < re.length; i++) { re[i] = S.re[i] * G[i]; im[i] = S.im[i] * G[i]; }
  return { ...S, re, im };
}
