import { SR, HOP } from './const.js';

export const db = (p) => 10 * Math.log10(p + 1e-20);
export const undb = (d) => Math.pow(10, d / 10);
export const amp = (d) => Math.pow(10, d / 20);
export const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
export const lerp = (a, b, t) => a + (b - a) * clamp(t, 0, 1);

/** RBJ biquads; returns [b0,b1,b2,a1,a2] */
export function biquad(type, f, q, gain = 0, sr = SR) {
  const w = (2 * Math.PI * f) / sr, c = Math.cos(w), al = Math.sin(w) / (2 * q), A = Math.pow(10, gain / 40);
  let b0, b1, b2, a0, a1, a2;
  if (type === 'hp') { b0 = (1 + c) / 2; b1 = -(1 + c); b2 = b0; a0 = 1 + al; a1 = -2 * c; a2 = 1 - al; }
  else if (type === 'lp') { b0 = (1 - c) / 2; b1 = 1 - c; b2 = b0; a0 = 1 + al; a1 = -2 * c; a2 = 1 - al; }
  else if (type === 'notch') { b0 = 1; b1 = -2 * c; b2 = 1; a0 = 1 + al; a1 = -2 * c; a2 = 1 - al; }
  else throw new Error(type);
  return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
}

export function runBiquad(x, [b0, b1, b2, a1, a2]) {
  let z1 = 0, z2 = 0;
  for (let i = 0; i < x.length; i++) {
    const v = x[i], y = b0 * v + z1;
    z1 = b1 * v - a1 * y + z2; z2 = b2 * v - a2 * y;
    x[i] = y;
  }
  return x;
}

/** DC and rumble filter plus hum notches, in place. `hum` is a list of frequencies. */
export function prefilter(x, hum) {
  let m = 0; for (let i = 0; i < x.length; i++) m += x[i];
  m /= x.length || 1;
  for (let i = 0; i < x.length; i++) x[i] -= m;
  runBiquad(x, biquad('hp', 62, 0.5412)); runBiquad(x, biquad('hp', 62, 1.3066));
  // constant 3 Hz wide notches: narrow enough to leave voices alone
  for (const f of hum || []) runBiquad(x, biquad('notch', f, Math.max(8, f / 3)));
  return x;
}

/** BS.1770 K-weighting as a power gain per FFT bin */
const kw = new Map();
export function kWeight(bins, sr = SR) {
  const key = bins; if (kw.has(key)) return kw.get(key);
  const sh = [[1.53512485958697, -2.69169618940638, 1.19839281085285], [1, -1.69065929318241, 0.73248077421585]];
  const hp = [[1, -2, 1], [1, -1.99004745483398, 0.99007225036621]];
  const mag = ([n, d], w) => { const e = (c) => { const r = c[0] + c[1] * Math.cos(w) + c[2] * Math.cos(2 * w), i = c[1] * Math.sin(w) + c[2] * Math.sin(2 * w); return r * r + i * i; }; return e(n) / e(d); };
  const o = new Float32Array(bins);
  for (let k = 1; k < bins; k++) { const w = (Math.PI * k) / (bins - 1); o[k] = mag(sh, w) * mag(hp, w); }
  kw.set(key, o); return o;
}

/** the same weighting on samples, in place */
export function kFilter(x) {
  runBiquad(x, [1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585]);
  return runBiquad(x, [1, -2, 1, -1.99004745483398, 0.99007225036621]);
}

/** power in dBFS (sine = -3) of frame t from a one-sided spectrum with window energy U */
export function winEnergy(win) { let u = 0; for (const v of win) u += v * v; return u; }

export function quantile(a, n, q) { // sorts the first n values of a (typed array)
  const s = a.subarray(0, n).sort(); return s[Math.min(n - 1, Math.floor(q * n))];
}

/** moving average, edges handled by shrinking */
export function smooth(x, r) {
  const n = x.length, y = new Float32Array(n), c = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) c[i + 1] = c[i] + x[i];
  for (let i = 0; i < n; i++) { const a = Math.max(0, i - r), b = Math.min(n, i + r + 1); y[i] = (c[b] - c[a]) / (b - a); }
  return y;
}

/** sliding minimum (dir -1) or maximum (dir 1) over [i-l, i+r] */
export function slide(x, l, r, dir) {
  const n = x.length, y = new Float32Array(n), q = new Int32Array(n); let h = 0, t = 0, e = 0;
  for (let i = 0; i < n; i++) {
    for (; e < n && e <= i + r; e++) { while (t > h && dir * x[q[t - 1]] <= dir * x[e]) t--; q[t++] = e; }
    while (q[h] < i - l) h++;
    y[i] = x[q[h]];
  }
  return y;
}

export function framePeaks(x, frames, off = 0) { // peak of samples in [t-0.5, t+0.5) hops
  const y = new Float32Array(frames);
  for (let t = 0; t < frames; t++) {
    let m = 0; const a = Math.max(0, off + t * HOP - HOP / 2), b = Math.min(x.length, off + t * HOP + HOP / 2);
    for (let i = a; i < b; i++) { const v = x[i] < 0 ? -x[i] : x[i]; if (v > m) m = v; }
    y[t] = m;
  }
  return y;
}

/** ERB-like band edges for a given FFT layout */
export function bands(bins, count, lo = 80, hi = 12000) {
  const e = (f) => 21.4 * Math.log10(1 + 0.00437 * f), inv = (v) => (Math.pow(10, v / 21.4) - 1) / 0.00437;
  const hz = SR / 2 / (bins - 1), out = [];
  for (let i = 0; i <= count; i++) out.push(Math.round(inv(lerp(e(lo), e(hi), i / count)) / hz));
  for (let i = 1; i <= count; i++) if (out[i] <= out[i - 1]) out[i] = out[i - 1] + 1;
  return out;
}

/** exp(E1(v)/2) for the log-spectral-amplitude gain, tabulated */
const E1T = (() => {
  const e1 = (x) => {
    if (x < 1) { let s = -0.5772156649 - Math.log(x), t = 1; for (let k = 1; k < 30; k++) { t *= -x / k; s -= t / k; } return s; }
    let f = 0; for (let k = 40; k > 0; k--) f = k / (1 + k / (x + f)); return Math.exp(-x) / (x + f);
  };
  const t = new Float32Array(601);
  for (let i = 0; i <= 600; i++) t[i] = Math.exp(0.5 * e1(Math.pow(10, i / 100 - 4)));
  return t;
})();
export function expE1half(v) {
  if (v < 1e-4) v = 1e-4; if (v >= 99) return 1;
  const p = (Math.log10(v) + 4) * 100, i = p | 0; return E1T[i] + (E1T[i + 1] - E1T[i]) * (p - i);
}
