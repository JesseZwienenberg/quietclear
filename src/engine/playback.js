// Prepares matching stretches of the original and the cleaned version for the player.
// Both always share one clock: the same time-stretch positions are used for both, so
// switching between them never jumps.
import { SR, HOP, BLOCK, XF } from '../core/const.js';
import { readFile } from './store.js';

const W = 1920, H = 960, SEEK = 480; // time-stretch: 40 ms windows, 10 ms search

export class Player {
  constructor(src, dir) { this.src = src; this.dir = dir; this.memo = new Map(); }

  async block(i, name) { // cleaned block as int16, with its half-second overlap
    const k = name; let b = this.memo.get(k);
    if (!b) { b = new Int16Array(await readFile(this.dir, name)); if (this.memo.size > 3) this.memo.delete(this.memo.keys().next().value); this.memo.set(k, b); }
    return b;
  }

  /** cleaned samples [from, from+n); null when a needed block is not finished */
  async clean(from, n, names) { return readClean((i, nm) => this.block(i, nm), from, n, names); }

  /**
   * pos: source sample to start from; len: source samples wanted; speed: 0.5..2
   * names: block index -> file name of the finished block
   * gains: [[sample, dB], ...] loudness match for the original
   */
  async run({ pos, len, speed, names, gains, preview }) {
    const n = Math.min(len, this.src.samples - pos); if (n <= 0) return { end: true };
    const extra = speed === 1 ? 0 : W + SEEK + 8;
    let a = await this.src.read(pos, n + extra), b = null;
    if (preview && pos >= preview.from && pos < preview.from + preview.data.length) {
      b = new Float32Array(n + extra); const o = pos - preview.from; b.set(preview.data.subarray(o, o + b.length));
    } else b = await this.clean(pos, n + extra, names);
    // loudness-matched original, softly limited so a boosted bang cannot hurt
    const m = new Float32Array(a.length);
    for (let i = 0; i < a.length; i += HOP) { const g0 = gainAt(gains, pos + i), g1 = gainAt(gains, pos + i + HOP); for (let j = i; j < Math.min(a.length, i + HOP); j++) { const v = a[j] * (g0 + ((g1 - g0) * (j - i)) / HOP); m[j] = v > 0.5 ? 0.5 + 0.3 * Math.tanh((v - 0.5) / 0.3) : v < -0.5 ? -0.5 + 0.3 * Math.tanh((v + 0.5) / 0.3) : v; } }
    let out = { before: a, matched: m, after: b };
    if (speed !== 1) out = stretch(out, n, speed);
    else for (const k of Object.keys(out)) if (out[k]) out[k] = out[k].slice(0, n);
    return { ...out, pos, next: pos + n, frames: speed === 1 ? n : Math.max(1, Math.floor(n / speed / H)) * H };
  }
}

export async function readClean(get, from, n, names) {
  const out = new Float32Array(n), size = BLOCK * HOP; let i = Math.max(0, Math.floor(from / size));
  for (; i * size < from + n; i++) {
    if (!(i in names)) return null; // past the last block names[] simply ends
    if (names[i] === undefined) return null;
    const b = await get(i, names[i]); if (!b) return null;
    const s = i * size, a0 = Math.max(from, s), a1 = Math.min(from + n, s + size);
    for (let p = a0; p < a1; p++) out[p - from] = (b[p - s] || 0) / 32767;
    if (i > 0 && a0 < s + XF) { // fade from the overlap of the block before
      const q = names[i - 1] !== undefined ? await get(i - 1, names[i - 1]) : null;
      if (q) for (let p = a0; p < Math.min(a1, s + XF); p++) { const u = (p - s) / XF, v = (q[size + p - s] ?? 0) / 32767; out[p - from] = v + (out[p - from] - v) * u; }
    }
  }
  return out;
}

function gainAt(g, s) {
  if (!g || !g.length) return 1;
  let db; if (s <= g[0][0]) db = g[0][1]; else if (s >= g[g.length - 1][0]) db = g[g.length - 1][1];
  else { let i = 1; while (g[i][0] < s) i++; const [x0, y0] = g[i - 1], [x1, y1] = g[i]; db = y0 + ((y1 - y0) * (s - x0)) / (x1 - x0); }
  return Math.pow(10, db / 20);
}

/** WSOLA: speed changes without changing pitch */
function stretch(x, n, speed) {
  const lead = x.after || x.matched, M = Math.max(1, Math.floor(n / speed / H)), keys = Object.keys(x).filter((k) => x[k]), out = {}, len = M * H;
  for (const k of ['before', 'matched', 'after']) out[k] = x[k] ? new Float32Array(len + W) : null;
  const win = Float32Array.from({ length: W }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / W));
  let prev = 0;
  for (let f = 0; f <= M; f++) {
    const ideal = Math.round(f * H * speed); let best = f ? Math.min(ideal, lead.length - W) : 0;
    if (f && ideal + W + SEEK < lead.length) {
      const ref = prev + H; let top = -Infinity;
      for (let d = -SEEK; d <= SEEK; d += 4) { const s = ideal + d; if (s < 0) continue; let c = 0, e = 1e-9; for (let i = 0; i < W; i += 6) { c += lead[ref + i] * lead[s + i]; e += lead[s + i] ** 2; } c /= Math.sqrt(e); if (c > top) { top = c; best = s; } }
    }
    if (best < 0) break;
    for (const k of keys) for (let i = 0; i < W; i++) out[k][f * H + i] += (x[k][best + i] || 0) * (f === 0 && i < H ? 1 : win[i]);
    prev = best;
  }
  // 5 ms fade in, and 5 ms of overlap at the end that the next piece fades over
  for (const k of keys) { const y = out[k].slice(0, len + 240); for (let i = 0; i < 240; i++) { y[i] *= i / 240; y[len + i] = lead.length ? (x[k][Math.min(x[k].length - 1, prev + W - H + i)] || 0) * (1 - i / 240) : 0; } out[k] = y; }
  return out;
}
