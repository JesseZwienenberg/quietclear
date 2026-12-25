// Second pass: turn a stretch of the recording into finished sound.
// Pure function of (samples with context, analysis, settings), so blocks can be made
// in any order, in parallel, again after a correction, or as a quick preview.
import { SR, HOP, BINS, EBANDS, XF, T_SIL, T_SND, T_TALK } from './const.js';
import { prefilter, runBiquad, biquad, framePeaks, kWeight, winEnergy, db, amp, clamp, lerp, smooth, slide } from './dsp.js';
import { longSpec, longInverse, psdLevel, EE } from './analysis.js';
import { spectralGain, applyGain } from './spectral.js';
import { enhance, shortSpec, shortInverse, WS } from './enhance.js';
import { limit } from './limiter.js';

export const DEFAULTS = { noise: 1, talk: 1, sounds: 0, silence: 0 };
const NOISE = [ // Gentle, Balanced, Strong
  { floor: -13, sil: -58, mix: 0.16, raw: 0.14 },
  { floor: -22, sil: -68, mix: 0.12, raw: 0.06 }, // raw: a trace of the untouched voice; fewer words lost (README)
  { floor: -32, sil: -78, mix: 0.06, raw: 0 },
];
const TALK = [-20, -16, -13]; // LUFS: Normal, Loud, Extra loud
const CAL = 3; // frame-gated level reads this much higher than gated programme loudness
const SOUNDS = [{ target: -28, max: 20, mix: 1 }, { target: -40, max: 8, mix: 0.35, cut: -10 }, { off: true, mix: 0 }];
const CEIL = -2.6; // dBTP before encoding; encoders add up to about a decibel
const UK = winEnergy(WS) * 480;

/** average speech spectrum around a moment -> gentle correction curve in dB per band */
const LTASS = [[80, -9], [125, -2], [250, 0], [500, 1], [1000, -7], [2000, -12], [3150, -14], [4000, -15], [6300, -17], [8000, -18], [16000, -26]]; // 1/3-octave speech levels
const hzOf = (k) => (k * SR) / 2 / (BINS - 1);
export function clarityCurve(tiles, noise, frame) {
  const s = new Float64Array(EBANDS); let W = 0;
  for (const t of tiles) if (t.sn > 40) { const w = t.sn * Math.exp(-Math.abs(t.t + 500 - frame) / 2500); W += w; for (let b = 0; b < EBANDS; b++) s[b] += w * t.sp[b]; }
  const g = new Float32Array(EBANDS); if (W < 1) return g;
  const lv = new Float32Array(EBANDS), ok = new Float32Array(EBANDS); let m = 0, c = 0;
  for (let b = 0; b < EBANDS; b++) {
    const f = hzOf((EE[b] + EE[b + 1]) / 2), wd = EE[b + 1] - EE[b]; let n = 0; for (let k = EE[b]; k < EE[b + 1]; k++) n += noise[k];
    let r = LTASS[0][1]; for (let i = 1; i < LTASS.length; i++) if (f >= LTASS[i - 1][0]) r = lerp(LTASS[i - 1][1], LTASS[i][1], Math.log(f / LTASS[i - 1][0]) / Math.log(LTASS[i][0] / LTASS[i - 1][0]));
    // density in dB re. the reference density (1/3 octave is 0.232 f wide)
    lv[b] = db(s[b] / W / wd) - (r - 10 * Math.log10(0.232 * f)); ok[b] = clamp((db(s[b] / W) - db(n) + 6) / 8, 0, 1);
    if (f > 300 && f < 3500) { m += lv[b] * (ok[b] + 0.05); c += ok[b] + 0.05; }
  }
  m /= c;
  for (let b = 0; b < EBANDS; b++) {
    const f = hzOf((EE[b] + EE[b + 1]) / 2);
    let v = clamp(-0.5 * (lv[b] - m), -4, 4);
    v += f > 180 && f < 480 ? -1.5 : f > 1800 && f < 5500 ? 2 : 0;
    g[b] = v > 0 ? v * ok[b] : v; // never lift what is mostly noise
  }
  return smooth(smooth(g, 2), 1);
}

/** rounds off the short spikes in a voice; measured to cost less clarity than limiting them */
const soft = (x) => (x > 0.5 ? 0.5 + 0.5 * Math.tanh(2 * x - 1) : x < -0.5 ? -0.5 + 0.5 * Math.tanh(2 * x + 1) : x);

const spans = (on, gap, warm, tail, T) => { // merged [from, a, b, to]
  const r = []; for (let i = 0; i < T; i++) if (on[i]) { let j = i; while (j < T && on[j]) j++; const l = r[r.length - 1]; if (l && i - l[1] < gap) l[1] = j; else r.push([i, j]); i = j; }
  return r.map(([a, b]) => [Math.max(0, a - warm), a, b, Math.min(T, b + tail)]);
};

/** loudness of a stretch, quiet frames left out */
function gated(P, a, b, act) {
  let m = 0; for (let t = a; t < b; t++) if (act[t]) m = Math.max(m, P[t]);
  let s = 0, n = 0; for (let t = a; t < b; t++) if (act[t] && P[t] > m * 0.04) { s += P[t]; n++; }
  return n ? db(s / n) - 0.691 : -120;
}

export async function renderBlock({ ort, enhancer, hum, noise, tiles }, x, cls, prob, { first, pre, core }, set = DEFAULTS, info) {
  const T = Math.floor(x.length / HOP), n = x.length, NS = NOISE[set.noise], SO = SOUNDS[set.sounds];
  const pk0 = framePeaks(x, T), y = prefilter(x, hum);
  const kind = SO.off ? cls.map((c) => (c === T_SND ? T_SIL : c)) : cls;

  // treatment weights with soft edges
  const one = (k) => smooth(smooth(Float32Array.from(kind, (c) => +(c === k)), 7), 7);
  const wT = one(T_TALK), wD = one(T_SND), nk = new Float32Array(T);
  for (let t = 0; t < T; t += 50) nk.fill(psdLevel(noise(first - pre + t)), t, Math.min(T, t + 50));
  const nkS = smooth(nk, 50);

  // --- spectral cleaner (sounds, and a little of it under talking) ---
  const d = new Float32Array(n), e = new Float32Array(n), anyT = wT.map((v) => +(v > 0)), any = wT.map((v, t) => +(v + wD[t] > 0));
  const add = (dst, s, from, to) => { for (let i = 0, o = from * HOP; i < s.length && o + i < to * HOP; i++) dst[o + i] = s[i]; };
  for (const [f, a, b, g] of spans(any, 60, 40, 20, T)) {
    const S = longSpec(y.subarray(f * HOP, g * HOP), g - f);
    const G = spectralGain(S, (t) => noise(first - pre + f + t), { floorDb: NS.floor });
    add(d, longInverse(applyGain(S, G), (g - f) * HOP), f, g);
  }

  // --- speech enhancer, only where someone talks ---
  const PE = new Float32Array(T), K = kWeight(481);
  for (const [f, a, b, g] of spans(anyT, 250, 220, 20, T)) {
    const z = y.slice(f * HOP, g * HOP); let p = 0; for (const v of z) p += v * v;
    const pre_ = 0.05 / Math.sqrt(p / z.length + 1e-14); for (let i = 0; i < z.length; i++) z[i] *= pre_;
    const S = shortSpec(z, g - f), E = await enhance(ort, enhancer, S);
    let curve = null; const cb = new Float32Array(481);
    const de = new Float32Array(E.frames);
    for (let t = 0; t < E.frames; t++) {
      if (t % 200 === 0) {
        curve = clarityCurve(tiles, noise(first - pre + f + t), first - pre + f + t);
        for (let k = 0; k < 481; k++) { const q = k * 2; let i = 0; while (i < EBANDS - 1 && EE[i + 1] <= q) i++; const c0 = (EE[i] + EE[i + 1]) / 2, j = q < c0 ? Math.max(0, i - 1) : Math.min(EBANDS - 1, i + 1), c1 = (EE[j] + EE[j + 1]) / 2; cb[k] = Math.pow(10, lerp(curve[i], curve[j], c1 === c0 ? 0 : (q - c0) / (c1 - c0)) / 20); }
      }
      const o = t * 481; let lo = 0, hi = 0;
      for (let k = 0; k < 481; k++) { const r = E.re[o + k] * cb[k], i = E.im[o + k] * cb[k]; E.re[o + k] = r; E.im[o + k] = i; const w = r * r + i * i; if (k > 5 && k < 80) lo += w; else if (k >= 100 && k < 220) hi += w; }
      de[t] = clamp((db(hi) - db(lo) + 1) * 0.7, 0, 7); // sharp "s" sounds
    }
    const ds = smooth(de, 1);
    for (let t = 0; t < E.frames; t++) {
      const o = t * 481, q = amp(-ds[t]); let s = 0;
      if (ds[t] > 0.1) for (let k = 80; k < 481; k++) { const w = k < 100 ? lerp(1, q, (k - 80) / 20) : q; E.re[o + k] *= w; E.im[o + k] *= w; }
      for (let k = 1; k < 481; k++) s += (E.re[o + k] ** 2 + E.im[o + k] ** 2) * K[k];
      if (f + t < T) PE[f + t] = s / UK / (pre_ * pre_);
    }
    const w = shortInverse(E, z.length), q = 1 / pre_; for (let i = 0; i < w.length; i++) w[i] *= q;
    add(e, w, f, g);
  }

  // --- how loud is each phrase, and what gain does it need ---
  const LE = Float32Array.from(PE, (p) => db(p) - 0.691), PD = new Float32Array(T);
  for (let t = 0; t < T; t++) { let s = 0; for (let i = t * HOP - 240, j = 0; j < 480; j++, i++) if (i >= 0 && i < n) s += d[i] * d[i]; PD[t] = s / 480; }
  const LD = Float32Array.from(smooth(PD, 1), (p) => db(p) - 0.691);
  const loc = slide(LE, 150, 150, 1), act = new Uint8Array(T);
  for (let t = 0; t < T; t++) act[t] = +(wT[t] > 0.5 && LE[t] > loc[t] - 24 && LE[t] > nkS[t] - 22);
  const pe = framePeaks(e, T), ph = []; for (let i = 0; i < T; i++) if (act[i]) { let j = i; while (j < T && act[j]) j++; const l = ph[ph.length - 1]; if (l && i - l.b < 25) l.b = j; else ph.push({ a: i, b: j }); i = j; }
  const target = TALK[set.talk] + CAL, far = new Float32Array(T), gT = new Float32Array(T).fill(NaN), lvl = new Float32Array(T).fill(-120), low = slide(smooth(LE, 5), 300, 300, -1);
  for (const p of ph) {
    p.n = 0; p.p = 0; for (let t = p.a; t < p.b; t++) if (act[t]) { p.n++; p.p += prob[t]; } p.p /= p.n || 1;
    p.L = gated(PE, p.a, p.b, act);
    let m = 0; for (let t = p.a; t < p.b; t++) if (pe[t] > m) m = pe[t]; p.crest = 20 * Math.log10(m + 1e-9) - p.L; p.top = 20 * Math.log10(m + 1e-9);
  }
  const strong = ph.filter((p) => p.n >= 50 && p.p > 0.35);
  for (const p of ph) {
    let near = null; for (const q of strong) if (q !== p && Math.min(Math.abs(q.a - p.b), Math.abs(p.a - q.b)) < 300 && (!near || q.L > near.L)) near = q;
    // a breath or click next to speech must not be lifted to speech level
    const weak = !(p.n >= 50 && p.p > 0.35);
    for (let t = p.a; t < p.b; t++) {
      const L = p.b - p.a < 240 || (t - p.a) % 10 ? (p.b - p.a < 240 ? p.L : lvl[t - 1]) : gated(PE, Math.max(p.a, t - 120), Math.min(p.b, t + 120), act);
      lvl[t] = L; let g = target - L - clamp(target + p.crest - 5, 0, 3.5); // very spiky voices would hit the limiter hard
      g = Math.min(g, 5 + Math.max(0, -1.6 * (p.top + 3)));                 // already near full scale: only a little, and the guard below holds its peaks
      g = Math.min(g, target - (nkS[t] - 16), 55);                // hardly anything there: do not pump it up
      if (low[t] < L - 16) g = Math.min(g, Math.max(0, -46 - low[t])); // keep left-over hiss down
      if (weak && near) g = Math.min(g, target - near.L + 6 * clamp(p.p, 0, 1));
      if (weak) g = Math.min(g, target - Math.max(L, nkS[t] - (near ? 7 : 4)));
      gT[t] = g;
    }
  }
  { let l = -1; for (let t = 0; t < T; t++) if (!Number.isNaN(gT[t])) { for (let i = l + 1; i < t; i++) { gT[i] = l < 0 ? gT[t] : lerp(gT[l], gT[t], (i - l) / (t - l)); lvl[i] = l < 0 ? lvl[t] : lerp(lvl[l], lvl[t], (i - l) / (t - l)); } l = t; }
    for (let i = l + 1; i < T; i++) { gT[i] = l < 0 ? 0 : gT[l]; lvl[i] = l < 0 ? -30 : lvl[l]; } }
  // long pauses inside talking: ease off, so nothing left over is held at speech gain
  for (let t = 0, l = -1e9; t < T; t++) { if (act[t]) l = t; far[t] = t - l; }
  for (let t = T - 1, l = 1e9; t >= 0; t--) { if (act[t]) l = t; far[t] = Math.min(far[t], l - t); }
  for (let t = 0; t < T; t++) if (gT[t] > 0) gT[t] -= Math.min(gT[t], 14 * clamp((far[t] - 35) / 60, 0, 1));
  const gTs = smooth(smooth(gT, 6), 6);
  // the plain version under the talking also carries bumps and rustles: those never get the full voice gain
  const LDs = slide(smooth(LD, 2), 12, 12, 1), gU = smooth(smooth(gTs.map((g, t) => Math.min(g, Math.max(-20 - LDs[t], Math.min(g, 0)))), 6), 6);

  // sounds: lifted a little when faint, never turned up when already clear
  const gD = new Float32Array(T), aD = kind.map((c) => +(c === T_SND));
  if (!SO.off) for (let i = 0; i < T; i++) if (aD[i]) {
    let j = i; while (j < T && aD[j]) j++;
    for (let t = i; t < j; t++) {
      if ((t - i) % 10) { gD[t] = gD[t - 1]; continue; }
      const L = gated(PD, Math.max(i, t - 150), Math.min(j, t + 150), aD);
      gD[t] = Math.min(clamp(SO.target - L, 0, SO.max), Math.max(0, -58 - (nkS[t] + NS.floor)), Math.max(0, 2 * (L - nkS[t] + 12))) + (SO.cut || 0);
    }
    i = j;
  }
  for (let t = 1; t < T; t++) if (!aD[t] && aD[t - 1]) for (let i = t; i < T && !aD[i] && i < t + 60; i++) gD[i] = gD[t - 1];
  for (let t = T - 2; t >= 0; t--) if (!aD[t] && aD[t + 1]) for (let i = t; i >= 0 && !aD[i] && i > t - 60; i--) gD[i] = gD[t + 1];
  const gDs = smooth(smooth(gD, 10), 10);

  // how much of the plain cleaned version sits under the talking
  const mix = new Float32Array(T);
  for (let t = 0; t < T; t++) {
    const isSound = clamp((LD[t] - LE[t] - 5) / 8, 0, 1) * clamp((LD[t] - nkS[t] - NS.floor - 8) / 6, 0, 1) * clamp(1.15 - prob[t] * 1.5, 0, 1);
    const hiss = nkS[t] + NS.floor + gTs[t]; // what the noise left in that version would come out at
    mix[t] = SO.mix * lerp(NS.mix * amp(clamp(-46 - hiss, -20, 0)), 0.75, isSound);
  }
  const mx = smooth(mix, 3);
  // the trace of the untouched recording stays 22 dB under the voice, and quiet in absolute terms
  const yl = runBiquad(y.slice(), biquad('lp', 4000, 0.7)); // only where voices are, so no hiss comes back
  const rw = smooth(Float32Array.from({ length: T }, (_, t) => Math.min(NS.raw, amp(lvl[t] - 22 - nkS[t]), amp(-43 - nkS[t] - gTs[t]))), 10);

  // --- put it together ---
  const out = new Float32Array(n), dry = new Float32Array(n), f = new Float32Array(9), h = new Float32Array(9);
  const row = (t, r) => { t = clamp(t, 0, T - 1); r[0] = wT[t] * (1 - mx[t] - rw[t]); r[8] = wT[t] * rw[t]; r[1] = wT[t] * mx[t]; r[2] = wD[t]; r[3] = Math.max(0, 1 - wT[t] - wD[t]); r[4] = amp(gTs[t]); r[5] = amp(gDs[t]); r[6] = amp(clamp(NS.sil - nkS[t], -60, 0)); r[7] = amp(gU[t]); };
  row(0, f);
  for (let t = 0; t < T; t++) {
    row(t + 1, h);
    for (let i = 0, o = t * HOP; i < HOP; i++, o++) {
      const u = i / HOP, v = 1 - u, E = e[o], D = d[o];
      const te = (f[0] * v + h[0] * u) * E + (f[8] * v + h[8] * u) * yl[o], td = (f[1] * v + h[1] * u) * D, sn = (f[2] * v + h[2] * u) * D, sl = (f[3] * v + h[3] * u) * y[o] * (f[6] * v + h[6] * u);
      dry[o] = te + td + sn + sl; out[o] = soft(te * (f[4] * v + h[4] * u)) + td * (f[7] * v + h[7] * u) + sn * (f[5] * v + h[5] * u) + sl;
    }
    f.set(h);
  }

  // loud moments: anything that sticks out above the voice keeps at most its own loudness
  const pd = framePeaks(dry, T), po = framePeaks(out, T), red = new Float32Array(T), A = (p) => 20 * Math.log10(p + 1e-9);
  const near3 = (v, t) => Math.max(v[t], v[Math.max(0, t - 1)], v[Math.min(T - 1, t + 1)]);
  const bang = new Float32Array(T), wide = slide(pk0, 5, 5, 1), eD = new Float32Array(T); for (let t = 0; t < T; t++) { let q = 0; for (let i = Math.max(0, t * HOP - 240), z = Math.min(n, t * HOP + 240); i < z; i++) q += dry[i] * dry[i]; eD[t] = db(q / HOP); }
  for (let t = 0; t < T; t++) {
    const p0 = A(near3(pk0, t)), over = Math.min(0, p0 - A(po[t]));
    // a bang: far above the voice in peak or in energy, or loud while nobody speaks
    bang[t] = Math.max(clamp((A(near3(pd, t)) - lvl[t] - 21) / 5, 0, 1), clamp((near3(eD, t) - lvl[t] - 9.5) / 3, 0, 1), clamp((p0 + 26) / 6, 0, 1) * clamp(1.3 - 2 * near3(prob, t), 0, 1)); const sticks = Math.max(bang[t], clamp((p0 + 9) / 3, 0, 1));
    const talk = sticks * over, snd = Math.min(0, Math.max(A(pk0[t]), -18) - A(po[t]));
    if (wT[t] + wD[t] > 0.01) red[t] = (wT[t] * talk + wD[t] * snd) / (wT[t] + wD[t]);
  }
  const r1 = slide(red, 2, 2, -1), r2 = r1.slice();
  for (let t = 1; t < T; t++) r2[t] = Math.min(r1[t], r2[t - 1] + 0.6);   // let go slowly
  for (let t = T - 2; t >= 0; t--) r2[t] = Math.min(r2[t], r2[t + 1] + 6); // duck just before
  const r3 = Float32Array.from(smooth(r2, 1), amp);
  for (let t = 0; t < T; t++) { const a = r3[t], b = r3[Math.min(T - 1, t + 1)]; if (a < 0.9999 || b < 0.9999) for (let i = 0, o = t * HOP; i < HOP; i++, o++) out[o] *= a + ((b - a) * i) / HOP; }

  limit(out, amp(CEIL));
  { // last word on loud moments: near full scale in the recording means no louder in the result
    const q = framePeaks(out, T), v = new Float32Array(T);
    for (let t = 0; t < T; t++) { const near = A(near3(pk0, t)), hit = bang[t] > 0.2 && (wT[t] > 0.5 || near > -20), p0 = near > -6.5 || hit ? near : A(wide[t]); if (p0 > -6.5 || hit) v[t] = Math.min(0, p0 - A(near3(q, t)) - 0.1); }
    const w = Float32Array.from(smooth(slide(v, 2, 2, -1), 1), amp);
    for (let t = 0; t < T; t++) { const a = w[t], b = w[Math.min(T - 1, t + 1)]; if (a < 0.9999 || b < 0.9999) for (let i = 0, o = t * HOP; i < HOP; i++, o++) out[o] *= a + ((b - a) * i) / HOP; }
  }
  if (info) Object.assign(info, { e, d, dry, ph, prob, nkS, act, gT: gTs, gD: gDs, LE, LD, lvl, mx, wT, wD, red: r2 });
  return out.slice(pre * HOP, (pre + core) * HOP + XF);
}
