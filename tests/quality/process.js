// Whole scenes through the finished pipeline: process.js DATA OUTNAME scene... [--set noise=1,talk=1]
import fs from 'node:fs';
import v8 from 'node:v8';
import { ort, session, readWav, writeWav, slicer, analyzeAll } from './node-env.js';
import { decide } from '../../src/core/decide.js';
import { noiseModel } from '../../src/core/analysis.js';
import { renderBlock, DEFAULTS } from '../../src/core/render.js';
import { findHum } from '../../src/core/probe.js';
import { BLOCK, PRE, POST, HOP, XF } from '../../src/core/const.js';
const av = process.argv.slice(2), si = av.indexOf('--set'), set = { ...DEFAULTS };
if (si >= 0) { for (const kv of av[si + 1].split(',')) { const [k, v] = kv.split('='); set[k] = +v; } av.splice(si, 2); }
const [dir, outName, ...names] = av, enhancer = await session('dpdfnet2-48k-block.onnx');
for (const nm of names) {
  const x = readWav(`${dir}/${nm}/mix.wav`), F = Math.ceil(x.length / HOP), read = slicer(x);
  const hum = findHum((s, n) => read(s, n), x.length), t0 = performance.now();
  const cf = `${dir}/${nm}/analysis.cache`, A = process.env.CACHE && fs.existsSync(cf) ? v8.deserialize(fs.readFileSync(cf)) : await analyzeAll(x, hum); fs.writeFileSync(cf, v8.serialize(A)); const t1 = performance.now(), segs = decide(A), cls = new Uint8Array(F), prob = new Float32Array(F), noise = noiseModel(A.tiles);
  for (const s of segs) cls.fill(s.type, s.a, s.b); for (let i = 0; i < F; i++) prob[i] = Math.max(A.pr[i], A.pd[i]);
  const out = new Float32Array(x.length + XF), at = (a, f, n) => { const y = new a.constructor(n), p = Math.max(0, f), q = Math.min(a.length, f + n); if (q > p) y.set(a.subarray(p, q), p - f); return y; }; let seam = 0; const seams = [];
  const dbg = [];
  for (let f = 0; f < F; f += BLOCK) {
    const core = Math.min(BLOCK, F - f), len = PRE + core + POST, info = {};
    const y = await renderBlock({ ort, enhancer, hum, noise, tiles: A.tiles }, read((f - PRE) * HOP, len * HOP), at(cls, f - PRE, len), at(prob, f - PRE, len), { first: f, pre: PRE, core }, set, info);
    dbg.push([...info.gT.slice(PRE, PRE + core)].map((v) => +v.toFixed(1)));
    const o = f * HOP; if (f) { let p = 1e-9, q = 1e-9; for (let i = 0; i < 960; i++) { p += out[o + i] ** 2; q += y[i] ** 2; } seams.push(`${(10 * Math.log10(p / 960)).toFixed(0)}:${(10 * Math.log10(q / p)).toFixed(1)}`); } for (let i = 0; i < XF && f; i++) { seam = Math.max(seam, Math.abs(out[o + i] - y[i])); out[o + i] += (y[i] - out[o + i]) * (i / XF); }
    for (let i = f ? XF : 0; i < y.length && o + i < out.length; i++) out[o + i] = y[i];
  }
  fs.mkdirSync(`${dir}/${nm}/${outName}`, { recursive: true });
  writeWav(`${dir}/${nm}/${outName}/result.wav`, out.slice(0, x.length));
  fs.writeFileSync(`${dir}/${nm}/${outName}/segs.json`, JSON.stringify({ segs, hum, gT: dbg.flat() }));
  console.log(nm, 'hum', hum.map((h) => h.toFixed(1)).join(' ') || 'none', `analyse ${((t1 - t0) / F / 10).toFixed(3)}xRT render ${((performance.now() - t1) / F / 10).toFixed(3)}xRT seams level:step dB ${seams.join(' ')}`);
}
