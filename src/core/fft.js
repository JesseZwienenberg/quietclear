// Real FFT for any size whose half factors into 2, 3, 4 and 5 (960 and 1920 here).
// Stockham autosort, precomputed twiddles, double precision inside.

const cache = new Map();

export function rfft(n) {
  let f = cache.get(n);
  if (!f) cache.set(n, (f = new RealFFT(n)));
  return f;
}

class RealFFT {
  constructor(n) {
    this.n = n;
    const h = (this.h = n / 2);
    this.factors = [];
    let r = h;
    for (const p of [4, 2, 3, 5]) while (r % p === 0) { this.factors.push(p); r /= p; }
    if (r !== 1) throw new Error(`FFT size ${n} not supported`);
    this.ar = new Float64Array(h); this.ai = new Float64Array(h);
    this.br = new Float64Array(h); this.bi = new Float64Array(h);
    this.cos = new Float64Array(h); this.sin = new Float64Array(h);
    for (let i = 0; i < h; i++) { this.cos[i] = Math.cos((2 * Math.PI * i) / h); this.sin[i] = -Math.sin((2 * Math.PI * i) / h); }
    this.pc = new Float64Array(h + 1); this.ps = new Float64Array(h + 1);
    for (let i = 0; i <= h; i++) { this.pc[i] = Math.cos((2 * Math.PI * i) / n); this.ps[i] = -Math.sin((2 * Math.PI * i) / n); }
  }

  // complex FFT of (ar, ai); the result is left in (ar, ai)
  _cfft() {
    const h = this.h, C = this.cos, S = this.sin;
    let xr = this.ar, xi = this.ai, yr = this.br, yi = this.bi;
    let l = h, m = 1; // l: remaining length, m: stride
    for (const p of this.factors) {
      l /= p;
      const step = h / (l * p); // twiddle step for w_{l*p}
      for (let j = 0; j < l; j++) {
        const w1 = j * step;
        const c1 = C[w1], s1 = S[w1];
        if (p === 4) {
          const c2 = C[2 * w1], s2 = S[2 * w1], c3 = C[3 * w1], s3 = S[3 * w1];
          for (let k = 0; k < m; k++) {
            const a = k + m * j, b = a + m * l, c = b + m * l, d = c + m * l;
            const t0r = xr[a] + xr[c], t0i = xi[a] + xi[c], t1r = xr[a] - xr[c], t1i = xi[a] - xi[c];
            const t2r = xr[b] + xr[d], t2i = xi[b] + xi[d], t3r = xi[b] - xi[d], t3i = xr[d] - xr[b];
            const o = k + m * 4 * j;
            yr[o] = t0r + t2r; yi[o] = t0i + t2i;
            let r = t1r + t3r, i = t1i + t3i;
            yr[o + m] = r * c1 - i * s1; yi[o + m] = r * s1 + i * c1;
            r = t0r - t2r; i = t0i - t2i;
            yr[o + 2 * m] = r * c2 - i * s2; yi[o + 2 * m] = r * s2 + i * c2;
            r = t1r - t3r; i = t1i - t3i;
            yr[o + 3 * m] = r * c3 - i * s3; yi[o + 3 * m] = r * s3 + i * c3;
          }
        } else if (p === 2) {
          for (let k = 0; k < m; k++) {
            const a = k + m * j, b = a + m * l, o = k + m * 2 * j;
            yr[o] = xr[a] + xr[b]; yi[o] = xi[a] + xi[b];
            const r = xr[a] - xr[b], i = xi[a] - xi[b];
            yr[o + m] = r * c1 - i * s1; yi[o + m] = r * s1 + i * c1;
          }
        } else {
          // generic small radix (3, 5)
          for (let k = 0; k < m; k++) {
            for (let q = 0; q < p; q++) {
              let r = 0, i = 0;
              for (let u = 0; u < p; u++) {
                const ix = k + m * (j + l * u);
                const t = ((u * q) % p) * (h / p);
                r += xr[ix] * C[t] - xi[ix] * S[t];
                i += xr[ix] * S[t] + xi[ix] * C[t];
              }
              const w = (w1 * q) % h, o = k + m * (p * j + q);
              yr[o] = r * C[w] - i * S[w]; yi[o] = r * S[w] + i * C[w];
            }
          }
        }
      }
      m *= p;
      let t = xr; xr = yr; yr = t; t = xi; xi = yi; yi = t;
    }
    this.ar = xr; this.ai = xi; this.br = yr; this.bi = yi;
  }

  /** x[xo..xo+n) * win -> re/im written at offset o (n/2+1 values) */
  forward(x, xo, win, re, im, o) {
    const h = this.h;
    { const a = this.ar, b = this.ai;
      for (let i = 0; i < h; i++) { a[i] = x[xo + 2 * i] * win[2 * i]; b[i] = x[xo + 2 * i + 1] * win[2 * i + 1]; } }
    this._cfft();
    const a = this.ar, b = this.ai;
    re[o] = a[0] + b[0]; im[o] = 0; re[o + h] = a[0] - b[0]; im[o + h] = 0;
    for (let k = 1; k < h; k++) {
      const er = 0.5 * (a[k] + a[h - k]), ei = 0.5 * (b[k] - b[h - k]);
      const or = 0.5 * (b[k] + b[h - k]), oi = 0.5 * (a[h - k] - a[k]);
      const c = this.pc[k], s = this.ps[k];
      re[o + k] = er + or * c - oi * s; im[o + k] = ei + or * s + oi * c;
    }
  }

  /** inverse; adds win * result into y[yo..] */
  inverseAdd(re, im, o, win, y, yo) {
    const h = this.h, a = this.ar, b = this.ai;
    for (let k = 0; k < h; k++) {
      const j = h - k;
      const er = re[o + k] + re[o + j], ei = im[o + k] - im[o + j];
      const dr = re[o + k] - re[o + j], di = im[o + k] + im[o + j];
      const c = this.pc[k], s = -this.ps[k];
      const or = dr * c - di * s, oi = dr * s + di * c;
      // conj trick: run a forward FFT on the conjugate
      a[k] = er - oi; b[k] = -(ei + or);
    }
    this._cfft();
    const g = 0.5 / h, p = this.ar, q = this.ai;
    for (let i = 0; i < h; i++) {
      y[yo + 2 * i] += p[i] * g * win[2 * i];
      y[yo + 2 * i + 1] -= q[i] * g * win[2 * i + 1];
    }
  }
}

export function vorbisWindow(n) {
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) { const s = Math.sin((0.5 * Math.PI * (i + 0.5)) / (n / 2)); w[i] = Math.sin(0.5 * Math.PI * s * s); }
  return w;
}

/** sqrt-Hann scaled so that analysis*synthesis overlap-adds to one at the given hop */
export function sqrtHann(n, hop) {
  const w = new Float64Array(n), g = Math.sqrt((2 * hop) / n);
  for (let i = 0; i < n; i++) w[i] = Math.sin((Math.PI * (i + 0.5)) / n) * g;
  return w;
}

/** Centred STFT: frame t is centred on sample t*hop. Outside the buffer counts as zero. */
export function stft(x, n, hop, win, frames) {
  const f = rfft(n), B = n / 2 + 1, re = new Float32Array(frames * B), im = new Float32Array(frames * B), tmp = new Float32Array(n);
  for (let t = 0; t < frames; t++) {
    const s = t * hop - n / 2;
    if (s >= 0 && s + n <= x.length) f.forward(x, s, win, re, im, t * B);
    else {
      tmp.fill(0);
      const a = Math.max(0, s), b = Math.min(x.length, s + n);
      if (b > a) tmp.set(x.subarray(a, b), a - s);
      f.forward(tmp, 0, win, re, im, t * B);
    }
  }
  return { re, im, frames, bins: B, n, hop };
}

export function istft(S, win, length) {
  const { re, im, frames, bins, n, hop } = S, f = rfft(n);
  const y = new Float32Array(length + 2 * n);
  for (let t = 0; t < frames; t++) {
    const o = t * hop + n / 2;
    if (o + n <= y.length) f.inverseAdd(re, im, t * bins, win, y, o);
  }
  return y.subarray(n, n + length);
}
