// DeepFilterNet3 (Rikorose, MIT/Apache-2.0) with its official ONNX export, as a comparison candidate.
const erbW = (() => { // libDF erb_fb(48000, 960, 32, 2)
  const f2e = (f) => 9.265 * Math.log1p(f / (24.7 * 9.265)), e2f = (e) => 24.7 * 9.265 * Math.expm1(e / 9.265);
  const lo = 0, hi = f2e(24000), step = (hi - lo) / 32, w = []; let prev = 0, over = 0;
  for (let i = 1; i <= 32; i++) { const fb = Math.round(e2f(lo + i * step) / 50); let n = fb - prev - over; if (n < 2) { over = 2 - n; n = 2; } else over = 0; w.push(n); prev = fb; }
  w[31]++; const s = w.reduce((a, b) => a + b, 0) - 481; if (s > 0) w[31] -= s; return w;
})();
export async function dfn3(ort, ses, S) {
  const T = S.frames, a = 0.99, mu = Float32Array.from({ length: 32 }, (_, i) => -60 - (30 * i) / 31), s = Float32Array.from({ length: 96 }, (_, i) => 0.001 - (0.0009 * i) / 95);
  const E = new Float32Array((T + 2) * 32), C = new Float32Array(2 * (T + 2) * 96), W = 1 / 960;
  for (let t = 0; t < T; t++) {
    const o = t * 481; let k = 0;
    for (let b = 0; b < 32; b++) { let p = 0; for (let i = 0; i < erbW[b]; i++, k++) p += (S.re[o + k] ** 2 + S.im[o + k] ** 2) * W * W; const d = 10 * Math.log10(p / erbW[b] + 1e-10); if (!t) mu[b] = d; mu[b] = a * mu[b] + (1 - a) * d; E[t * 32 + b] = (d - mu[b]) / 40; }
    for (let i = 0; i < 96; i++) { const r = S.re[o + i] * W, q = S.im[o + i] * W, m = Math.hypot(r, q); if (!t) s[i] = m; s[i] = a * s[i] + (1 - a) * m; const g = 1 / Math.sqrt(s[i]); C[t * 96 + i] = r * g; C[(T + 2 + t) * 96 + i] = q * g; }
  }
  // two frames of look-ahead
  const e2 = E.slice(64), c2 = new Float32Array(2 * T * 96); c2.set(C.subarray(192, (T + 2) * 96)); c2.set(C.subarray((T + 4) * 96), T * 96);
  const t = (d, s) => new ort.Tensor('float32', d, s);
  const e = await ses.enc.run({ feat_erb: t(e2, [1, 1, T, 32]), feat_spec: t(c2, [1, 2, T, 96]) });
  const m = (await ses.erb_dec.run({ emb: e.emb, e3: e.e3, e2: e.e2, e1: e.e1, e0: e.e0 })).m.data;
  const c = (await ses.df_dec.run({ emb: e.emb, c0: e.c0 })).coefs.data;
  const re = new Float32Array(T * 481), im = new Float32Array(T * 481);
  for (let j = 0; j < T; j++) {
    const o = j * 481; let k = 0; for (let b = 0; b < 32; b++) for (let i = 0; i < erbW[b]; i++, k++) { re[o + k] = S.re[o + k] * m[j * 32 + b]; im[o + k] = S.im[o + k] * m[j * 32 + b]; }
    for (let i = 0; i < 96; i++) { let x = 0, y = 0; for (let u = 0; u < 5; u++) { const f = j + u - 2; if (f < 0 || f >= T) continue; const q = f * 481 + i, z = (j * 96 + i) * 10 + u * 2; x += S.re[q] * c[z] - S.im[q] * c[z + 1]; y += S.re[q] * c[z + 1] + S.im[q] * c[z]; } re[o + i] = x; im[o + i] = y; }
  }
  return { ...S, re, im };
}
