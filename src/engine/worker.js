// One processing worker. Several of these run side by side on different blocks.
import * as ort from 'onnxruntime-web/wasm';
import { SR, HOP, BINS, EBANDS, BLOCK, PRE, POST, TILE, XF, T_SIL } from '../core/const.js';
import { analyzeBlock, noiseModel } from '../core/analysis.js';
import { renderBlock } from '../core/render.js';
import { findHumAsync } from '../core/probe.js';
import { kFilter } from '../core/dsp.js';
import { openSource } from './source.js';
import { jobDir, writeFile, readFile } from './store.js';
import { Player } from './playback.js';
import { exportFile } from './export.js';

let base, dir, src, job, ses = {}, player = null;
const model = (f) => (ses[f] ||= (async () => {
  const b = await (await fetch(base + 'models/' + f)).arrayBuffer();
  return ort.InferenceSession.create(new Uint8Array(b), { executionProviders: ['wasm'], graphOptimizationLevel: 'all', enableCpuMemArena: false });
})());

const ops = {
  init(a) {
    base = a.base; ort.env.wasm.numThreads = 1; ort.env.logLevel = 'error';
    ort.env.wasm.wasmPaths = { mjs: base + 'ort/ort-wasm-simd-threaded.mjs', wasm: base + 'ort/ort-wasm-simd-threaded.wasm' };
  },
  async copyIn({ id, file }, post) {
    const d = await jobDir(id), h = await d.getFileHandle('source', { create: true }), a = await h.createSyncAccessHandle();
    try { a.truncate(0); let o = 0; const step = 4 << 20; for (; o < file.size; o += step) { const b = new Uint8Array(await file.slice(o, o + step).arrayBuffer()); if (a.write(b, { at: o }) !== b.length) throw new DOMException('Storage is full', 'QuotaExceededError'); post({ done: Math.min(1, (o + step) / file.size) }); } a.flush(); } finally { a.close(); }
  },
  async open({ id, info, forceWasm }) {
    src?.close(); player = null; dir = await jobDir(id);
    src = await openSource(await (await dir.getFileHandle('source')).getFile(), base, forceWasm);
    if (!info) { src.mix = await src.chooseMix(); info = { mix: src.mix, hum: await findHumAsync(src.read, src.samples), samples: src.samples, frames: Math.ceil(src.samples / HOP), codec: src.codec, sr: src.sr, ch: src.ch, native: src.native, bitrate: src.bitrate, duration: src.duration }; }
    src.mix = info.mix; job = info; return info;
  },
  async analyze({ i }) {
    const vad = await model('silero-vad-seq.onnx'), f = i * BLOCK, core = Math.min(BLOCK, job.frames - f);
    const A = await analyzeBlock({ ort, vad, hum: job.hum }, await src.read((f - PRE) * HOP, (PRE + core + POST) * HOP), PRE, core, f);
    const parts = [A.pk, A.pr, A.pd, A.act, A.lvl, A.nlv];
    for (const t of A.tiles) parts.push(new Float32Array([t.t, t.n, t.sn]), t.psd, t.min, t.sp);
    await writeFile(dir, `an_${i}`, parts);
    return { pk: A.pk, pr: A.pr, pd: A.pd, act: A.act };
  },
  async loadAnalysis({ i }) {
    const core = Math.min(BLOCK, job.frames - i * BLOCK), b = new Float32Array(await readFile(dir, `an_${i}`, 0, core * 16));
    return { pk: b.slice(0, core), pr: b.slice(core, 2 * core), pd: b.slice(2 * core, 3 * core), act: b.slice(3 * core) };
  },
  /** cls/prob cover [first-PRE, first+core+POST) */
  async render({ first, core, cls, prob, set, name, tileFrom, tileTo }) {
    const T = await loadTiles(tileFrom, tileTo), len = PRE + core + POST, info = {};
    const x = await src.read((first - PRE) * HOP, len * HOP), enhancer = cls.some((c) => c === 2) ? await model('dpdfnet2-48k-block.onnx') : null;
    const raw = x.slice(PRE * HOP, (PRE + core) * HOP);
    const y = await renderBlock({ ort, enhancer, hum: job.hum, noise: noiseModel(T), tiles: T }, x, cls, prob, { first, pre: PRE, core }, set, info);
    // loudness of the busy parts, before and after, for a fair comparison
    const wet = kFilter(y.slice(0, core * HOP)); kFilter(raw); let a = 0, b = 0, n = 0;
    for (let t = 0; t < core; t++) if (cls[PRE + t] !== T_SIL) { n++; for (let i = t * HOP; i < (t + 1) * HOP; i++) { a += raw[i] * raw[i]; b += wet[i] * wet[i]; } }
    const stat = new Float32Array([n ? a / n / HOP : 0, n ? b / n / HOP : 0, n]);
    if (!name) return { y, stat };
    const q = new Int16Array(y.length); for (let i = 0; i < q.length; i++) q[i] = Math.max(-32767, Math.min(32767, Math.round(y[i] * 32767)));
    await writeFile(dir, name, [q, stat]);
    return { stat };
  },
  async play(a) { player ||= new Player(src, dir); return player.run(a); },
  async export(a, post) { return exportFile({ dir, job, base, ...a }, post); },
};

const cache = new Map();
async function loadTiles(a, b) {
  const out = [], per = BINS * 2 + EBANDS + 3;
  for (let i = a; i < b; i++) {
    let T = cache.get(i);
    if (!T) {
      const core = Math.min(BLOCK, job.frames - i * BLOCK), n = Math.ceil(core / TILE), f = new Float32Array(await readFile(dir, `an_${i}`, core * 24)); T = [];
      for (let k = 0; k < n; k++) { const o = k * per; T.push({ t: f[o], n: f[o + 1], sn: f[o + 2], psd: f.slice(o + 3, o + 3 + BINS), min: f.slice(o + 3 + BINS, o + 3 + 2 * BINS), sp: f.slice(o + 3 + 2 * BINS, o + per) }); }
      if (cache.size > 40) cache.delete(cache.keys().next().value);
      cache.set(i, T);
    }
    out.push(...T);
  }
  return out;
}

onmessage = async ({ data: { id, op, args } }) => {
  try {
    if (op === 'open') cache.clear();
    const r = await ops[op](args || {}, (p) => postMessage({ id, progress: p })), tr = new Set();
    const walk = (v) => { if (ArrayBuffer.isView(v)) tr.add(v.buffer); else if (v && typeof v === 'object' && !(v instanceof Blob)) Object.values(v).forEach(walk); };
    walk(r); postMessage({ id, ok: r }, [...tr]);
  } catch (e) { postMessage({ id, err: { name: e?.name || 'Error', message: String(e?.message || e), stack: String(e?.stack || '').slice(0, 600) } }); }
};
