// Look-ahead true-peak limiter. Peaks between samples are measured by 4x oversampling.
import { slide, smooth } from './dsp.js';
const STEP = 48; // 1 ms
const TAPS = 16;
const FIR = [1, 2, 3].map((p) => { const h = new Float32Array(TAPS); let s = 0; for (let i = 0; i < TAPS; i++) { const d = i - TAPS / 2 + 1 - p / 4, w = 0.5 + 0.5 * Math.cos((Math.PI * d) / (TAPS / 2 + 0.5)); h[i] = (Math.sin(Math.PI * d) / (Math.PI * d)) * w; s += h[i]; } return h.map((v) => v / s); });

export function truePeak(x, a, b, gate = 0) {
  let m = 0;
  for (let i = a; i < b; i++) {
    const v = Math.abs(x[i]); if (v > m) m = v;
    if (v < gate) continue;
    const o = i - TAPS / 2 + 1; if (o < 0 || o + TAPS > x.length) continue;
    for (const h of FIR) { let s = 0; for (let k = 0; k < TAPS; k++) s += x[o + k] * h[k]; s = s < 0 ? -s : s; if (s > m) m = s; }
  }
  return m;
}

export function limit(x, ceil) {
  once(x, ceil); once(x, ceil * 1.01); // the second pass catches what the first one's own gain changes added
  return x;
}

function once(x, ceil) {
  const N = Math.ceil(x.length / STEP), g = new Float32Array(N).fill(1); let any = false;
  for (let b = 0; b < N; b++) { const p = truePeak(x, b * STEP, Math.min(x.length, (b + 1) * STEP), ceil * 0.55); if (p > ceil) { g[b] = ceil / p; any = true; } }
  if (!any) return x;
  let r = slide(g, 2, 2, -1);
  for (let b = 1; b < N; b++) r[b] = Math.min(r[b], r[b - 1] + 0.08); // ~120 ms release
  r = smooth(r, 2);
  for (let b = 0; b < N; b++) { const p = r[b], q = r[Math.min(N - 1, b + 1)]; for (let i = 0, o = b * STEP; i < STEP && o < x.length; i++, o++) x[o] *= p + ((q - p) * i) / STEP; }
  return x;
}
