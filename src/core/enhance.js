// Neural speech enhancement: DPDFNet-2, 48 kHz (Ceva, Apache-2.0), in the block layout
// made by tools/export_dpdfnet_block.py. It only attenuates and filters what is in the
// recording; it does not generate speech.
import { HOP } from './const.js';
import { vorbisWindow, stft, istft } from './fft.js';

export const WS = vorbisWindow(960);
const BINS = 481, DF = 96, BLK = 100, WNORM = 1 / 960, A = 0.98;
const STATES = { erb0: [40, 64], erb1: [40, 64], df0: [48, 64], df1: [48, 64], enc: [1, 256], gd0: [1, 256], gd1: [1, 256], df0d: [1, 256], df1d: [1, 256] };

/** starting point of the running feature averages, read from the frames themselves */
function initNorm(S) {
  const mu = new Float32Array(BINS), s = new Float32Array(DF), n = Math.min(S.frames, 50);
  for (let t = 0; t < n; t++) for (let k = 0, o = t * BINS; k < BINS; k++) {
    const m = Math.hypot(S.re[o + k], S.im[o + k]) * WNORM; mu[k] += (10 * Math.log10(m + 1e-10)) / n; if (k < DF) s[k] += m / n;
  }
  return { mu, s };
}

export const shortSpec = (x, frames) => stft(x, 960, HOP, WS, frames);
export const shortInverse = (S, n) => istft(S, WS, n);

/** S: short-window STFT. Returns the enhanced STFT, frame-aligned with the input. */
export async function enhance(ort, session, S, tick) {
  const T = S.frames, { mu, s } = initNorm(S);
  const erb = new Float32Array((T + 6) * BINS), spec = new Float32Array((T + 6) * DF * 2);
  for (let t = 0; t < T; t++) for (let k = 0, o = t * BINS; k < BINS; k++) {
    const r = S.re[o + k] * WNORM, i = S.im[o + k] * WNORM, m = Math.sqrt(r * r + i * i), d = 10 * Math.log10(m + 1e-10);
    mu[k] = A * mu[k] + (1 - A) * d; erb[(t + 6) * BINS + k] = (d - mu[k]) / 40;
    if (k < DF) { s[k] = A * s[k] + (1 - A) * m; const g = 1 / Math.sqrt(s[k] + 1e-12), q = ((t + 6) * DF + k) * 2; spec[q] = r * g; spec[q + 1] = i * g; }
  }
  const feeds = {}, mask = new Float32Array(T * BINS), coef = new Float32Array(T * DF * 10);
  for (const [n, [b, h]] of Object.entries(STATES)) feeds['h_' + n] = new ort.Tensor('float32', new Float32Array(b * h), [1, b, h]);
  for (let c = 0; c < T; c += BLK) {
    const n = Math.min(BLK, T - c), sp = new Float32Array(2 * (n + 6) * DF);
    for (let i = 0, m = (n + 6) * DF, o = c * DF * 2; i < m; i++) { sp[i] = spec[o + 2 * i]; sp[m + i] = spec[o + 2 * i + 1]; }
    feeds.erb = new ort.Tensor('float32', erb.slice(c * BINS, (c + n + 6) * BINS), [1, 1, n + 6, BINS]);
    feeds.spec = new ort.Tensor('float32', sp, [1, 2, n + 6, DF]);
    const r = await session.run(feeds);
    mask.set(r.mask.data, c * BINS); coef.set(r.coefs.data, c * DF * 10);
    for (const k of Object.keys(STATES)) feeds['h_' + k] = r['hn_' + k];
    r.mask.dispose?.(); r.coefs.dispose?.();
    if (tick) await tick();
  }
  // the network looks two frames ahead: mask and filter for frame j are its output at j+2
  const mr = new Float32Array(T * BINS), mi = new Float32Array(T * BINS);
  for (let j = 0; j < T; j++) { const o = j * BINS, q = Math.min(T - 1, j + 2) * BINS; for (let k = 0; k < BINS; k++) { mr[o + k] = S.re[o + k] * mask[q + k]; mi[o + k] = S.im[o + k] * mask[q + k]; } }
  const re = mr.slice(), im = mi.slice();
  for (let j = 0; j < T; j++) {
    const q = Math.min(T - 1, j + 2) * DF * 10;
    for (let k = 0; k < DF; k++) {
      let a = 0, b = 0;
      for (let u = 0; u < 5; u++) { const f = j + u - 2; if (f < 0 || f >= T) continue; const o = f * BINS + k, c = q + k * 10 + u * 2; a += mr[o] * coef[c] - mi[o] * coef[c + 1]; b += mr[o] * coef[c + 1] + mi[o] * coef[c]; }
      re[j * BINS + k] = a; im[j * BINS + k] = b;
    }
  }
  return { ...S, re, im };
}
