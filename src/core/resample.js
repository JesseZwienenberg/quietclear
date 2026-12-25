// Stateless rational resampler. Output sample n is the band-limited value of the
// input at absolute time n / srOut, so any chunk of a file can be produced on its
// own and matches its neighbours exactly.

const tables = new Map();
const gcd = (a, b) => (b ? gcd(b, a % b) : a);

function table(srIn, srOut) {
  const key = `${srIn}:${srOut}`;
  let t = tables.get(key);
  if (t) return t;
  const g = gcd(srIn, srOut), L = srOut / g, M = srIn / g;
  const cut = Math.min(1, srOut / srIn) * 0.955;
  const half = Math.ceil(24 / Math.min(1, srOut / srIn));
  const taps = 2 * half, h = new Float32Array(L * taps), beta = 9;
  const i0 = (x) => { let s = 1, v = 1; for (let k = 1; k < 40; k++) { v *= (x / (2 * k)) ** 2; s += v; } return s; };
  const b0 = i0(beta);
  for (let p = 0; p < L; p++) {
    let sum = 0;
    for (let i = 0; i < taps; i++) {
      const d = i - half + 1 - p / L, a = Math.PI * d * cut, r = d / half;
      const v = Math.abs(r) >= 1 ? 0 : (d === 0 ? cut : (Math.sin(a) / a) * cut) * (i0(beta * Math.sqrt(1 - r * r)) / b0);
      h[p * taps + i] = v; sum += v;
    }
    for (let i = 0; i < taps; i++) h[p * taps + i] /= sum;
  }
  t = { L, M, half, taps, h };
  tables.set(key, t);
  return t;
}

/** Input samples needed on each side */
export const margin = (srIn, srOut) => (srIn === srOut ? 0 : table(srIn, srOut).half + 1);

/** x[0] is absolute input sample x0; returns output samples [out0, out0+n) */
export function resample(x, x0, srIn, srOut, out0, n) {
  const y = new Float32Array(n);
  if (srIn === srOut) {
    const a = Math.max(0, out0 - x0), b = Math.min(x.length, out0 - x0 + n);
    if (b > a) y.set(x.subarray(a, b), a - (out0 - x0));
    return y;
  }
  const { L, M, half, taps, h } = table(srIn, srOut), len = x.length;
  for (let i = 0; i < n; i++) {
    const num = (out0 + i) * M, base = Math.floor(num / L), p = num - base * L;
    let j = base - half + 1 - x0, o = p * taps, s = 0;
    if (j >= 0 && j + taps <= len) for (let k = 0; k < taps; k++) s += x[j + k] * h[o + k];
    else for (let k = 0; k < taps; k++) { const q = j + k; if (q >= 0 && q < len) s += x[q] * h[o + k]; }
    y[i] = s;
  }
  return y;
}
