// Quick look at a handful of places: mains hum and usable bandwidth.
import { SR } from './const.js';
import { resample } from './resample.js';
import { stft } from './fft.js';

const N = 7680, R = 4000; // 1.92 s windows at 4 kHz: 0.52 Hz per bin
/** read(startSample, count) -> Float32Array at 48 kHz (sync or async handled by findHumAsync) */
export function findHum(read, total) { return humFrom(places(total).map((s) => read(s, 4 * SR))); }
export async function findHumAsync(read, total) { const w = []; for (const s of places(total)) w.push(await read(s, 4 * SR)); return humFrom(w); }
function places(total) { const n = Math.min(24, Math.max(1, Math.floor(total / (6 * SR)))); return Array.from({ length: n }, (_, i) => Math.floor(((i + 0.5) / n) * Math.max(0, total - 4 * SR))); }

export function humFrom(wins) {
  const B = N / 2 + 1, win = Float64Array.from({ length: N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N)), specs = [];
  for (const w of wins) { const y = resample(w, 0, SR, R, 0, Math.floor(w.length / 12)); const S = stft(y, N, N / 2, win, 4); const p = new Float32Array(B); for (const t of [1, 2, 3]) for (let k = 0; k < B; k++) p[k] += S.re[t * B + k] ** 2 + S.im[t * B + k] ** 2; specs.push(p); }
  // steady tones survive a low quantile over time; voices and events do not
  const P = new Float32Array(B), tmp = new Float32Array(specs.length);
  for (let k = 0; k < B; k++) { specs.forEach((s, i) => (tmp[i] = s[k])); P[k] = tmp.sort()[Math.floor(specs.length * 0.3)]; }
  const hz = R / N, near = new Float32Array(60);
  const prom = (f) => { // peak within +-0.8 Hz against its surroundings
    const c = Math.round(f / hz); let m = 0, at = c; for (let k = c - 2; k <= c + 2; k++) if (P[k] > m) { m = P[k]; at = k; }
    let n = 0; for (let k = c - 28; k <= c + 28; k++) if (k > 0 && k < B && Math.abs(k - at) > 5) near[n++] = P[k];
    const med = near.subarray(0, n).sort()[n >> 1] + 1e-20, a = Math.log(P[at - 1] + 1e-20), b = Math.log(m + 1e-20), d = Math.log(P[at + 1] + 1e-20);
    return { db: 10 * Math.log10(m / med), f: (at + clampq((0.5 * (a - d)) / (a - 2 * b + d))) * hz };
  };
  let best = [];
  for (const f0 of [50, 60]) { const r = []; for (let h = 1; h * f0 < 1500; h++) { const q = prom(h * f0); if (q.db > 9 && Math.abs(q.f - h * f0) < 0.35 + 0.02 * h * 1) r.push(q.f); } if (r.length > best.length) best = r; }
  return best.length >= 2 ? best.slice(0, 14) : [];
}
const clampq = (v) => (Number.isFinite(v) ? Math.max(-0.5, Math.min(0.5, v)) : 0);
