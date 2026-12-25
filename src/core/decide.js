// Turns the per-frame measurements into Talking / Sounds / Silence segments.
import { T_SIL, T_SND, T_TALK } from './const.js';
import { smooth } from './dsp.js';

export const RULES = {
  hi: 0.42, lo: 0.18,        // speech probability: start / keep
  padA: 35, padB: 45,        // frames of padding before / after talking
  gapTalk: 70, minTalk: 12,
  actHi: 1.1, actLo: 0.45, sPadA: 12, sPadB: 35, gapSnd: 45, minSnd: 4,
};

function hyst(x, hi, lo) { // keep everything above lo that touches a value above hi
  const n = x.length, on = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (x[i] >= hi && !on[i]) {
    let a = i, b = i; while (a > 0 && x[a - 1] >= lo) a--; while (b + 1 < n && x[b + 1] >= lo) b++;
    on.fill(1, a, b + 1); i = b;
  }
  return on;
}
function runs(on) { const r = []; for (let i = 0; i < on.length; i++) if (on[i]) { let j = i; while (j < on.length && on[j]) j++; r.push([i, j]); i = j; } return r; }
function join(r, gap, min, a, b, n) {
  const out = [];
  for (const [s, e] of r) { const l = out[out.length - 1]; if (l && s - l[1] <= gap) l[1] = e; else out.push([s, e]); }
  return out.filter(([s, e]) => e - s >= min).map(([s, e]) => [Math.max(0, s - a), Math.min(n, e + b)]);
}

export function decide(f, R = RULES) {
  const n = f.pr.length, p = new Float32Array(n);
  for (let i = 0; i < n; i++) p[i] = Math.max(f.pr[i], f.pd[i]);
  const talk = join(runs(hyst(p, R.hi, R.lo)), R.gapTalk, R.minTalk, R.padA, R.padB, n);
  const act = smooth(f.act, 1), snd = join(runs(hyst(act, R.actHi, R.actLo)), R.gapSnd, R.minSnd, R.sPadA, R.sPadB, n);
  const c = new Uint8Array(n);
  for (const [a, b] of snd) c.fill(T_SND, a, b);
  for (const [a, b] of talk) c.fill(T_TALK, a, b);
  // slivers between two talking parts belong to them
  let segs = toSegs(c);
  for (let i = 1; i + 1 < segs.length; i++) if (segs[i].type !== T_TALK && segs[i].b - segs[i].a < 40 && segs[i - 1].type === T_TALK && segs[i + 1].type === T_TALK) c.fill(T_TALK, segs[i].a, segs[i].b);
  segs = toSegs(c);
  for (const s of segs) if (s.type !== T_SIL && s.b - s.a < 25 && s.type === T_SND) c.fill(T_SIL, s.a, s.b);
  return toSegs(c);
}

export function toSegs(c) {
  const out = []; for (let i = 0; i < c.length;) { let j = i; while (j < c.length && c[j] === c[i]) j++; out.push({ a: i, b: j, type: c[i] }); i = j; } return out;
}
