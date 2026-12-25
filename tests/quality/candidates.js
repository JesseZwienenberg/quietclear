// Runs every speech event through the candidate enhancers; score.py turns the WAVs into numbers.
import fs from 'node:fs';
import { ort, session, readWav, writeWav, slicer, analyzeAll } from './node-env.js';
import { noiseModel, longSpec, longInverse } from '../../src/core/analysis.js';
import { spectralGain, applyGain } from '../../src/core/spectral.js';
import { prefilter } from '../../src/core/dsp.js';
import { enhance, shortSpec, shortInverse } from '../../src/core/enhance.js';
import { dfn3 } from './dfn3.js';
const [dir, extModels, ...names] = process.argv.slice(2);
const dp = await session('dpdfnet2-48k-block.onnx'), D = {}; for (const k of ['enc', 'erb_dec', 'df_dec']) D[k] = await session(`${extModels}/dfn3/tmp/export/${k}.onnx`);
const HUM = [50, 100, 150, 200, 250, 300, 350, 450, 550, 650].map((f) => f * 1.0006), HOP = 480, C = 300;
for (const nm of names) {
  const x = readWav(`${dir}/${nm}/mix.wav`), T = JSON.parse(fs.readFileSync(`${dir}/${nm}/truth.json`)), read = slicer(x), hum = nm.startsWith('hum') ? HUM : [];
  const A = await analyzeAll(x, hum), N = noiseModel(A.tiles), ms = {}; const out = {};
  for (const [i, e] of T.events.entries()) if (e.type === 'speech') {
    const f0 = Math.floor(e.start * 100), f1 = Math.ceil(e.end * 100), F = f1 - f0 + 2 * C, y = prefilter(read((f0 - C) * HOP, F * HOP), hum);
    const put = (k, s, scale = 1) => { const o = (out[k] ||= new Float32Array(x.length)); const p = s.subarray(C * HOP, (C + f1 - f0) * HOP); for (let j = 0; j < p.length && f0 * HOP + j < o.length; j++) o[f0 * HOP + j] = p[j] * scale; };
    const time = async (k, f) => { const t = performance.now(), r = await f(); ms[k] = (ms[k] || 0) + performance.now() - t; return r; };
    put('noisy', y);
    const g = 0.05 / Math.sqrt(y.reduce((a, v) => a + v * v, 0) / y.length), z = y.map((v) => v * g), S = shortSpec(z, F);
    const mixb = (E, a) => { const r = { ...E, re: E.re.slice(), im: E.im.slice() }; for (let q = 0; q < r.re.length; q++) { r.re[q] = (1 - a) * r.re[q] + a * S.re[q]; r.im[q] = (1 - a) * r.im[q] + a * S.im[q]; } return r; };
    const L = longSpec(y, F), den = await time('spectral', () => longInverse(applyGain(L, spectralGain(L, (t) => N(f0 - C + t), { floorDb: -20 })), y.length)); put('spectral', den);
    const Ed = await time('dpdf2', () => enhance(ort, dp, S)); put('dpdf2', shortInverse(Ed, y.length), 1 / g);
    put('dpdf2_lim12', shortInverse(mixb(Ed, 0.25), y.length), 1 / g); put('dpdf2_lim20', shortInverse(mixb(Ed, 0.1), y.length), 1 / g);
    const L2 = longSpec(y, F), lite = longInverse(applyGain(L2, spectralGain(L2, (t) => N(f0 - C + t), { floorDb: -8 })), y.length).map((v) => v * g), Sl = shortSpec(lite, F);
    put('pre8+dpdf2', shortInverse(await enhance(ort, dp, Sl), y.length), 1 / g);
    const E3 = await time('dfn3', () => dfn3(ort, D, S)); put('dfn3', shortInverse(E3, y.length), 1 / g);
    put('pre8+dfn3', shortInverse(await dfn3(ort, D, Sl), y.length), 1 / g);
    const avg = { ...Ed, re: Ed.re.map((v, q) => (v + E3.re[q]) / 2), im: Ed.im.map((v, q) => (v + E3.im[q]) / 2) }; put('dpdf2+dfn3', shortInverse(avg, y.length), 1 / g);
    const sd = den.map((v) => v * g), Sd = shortSpec(sd, F); put('dpdf2_mixden', shortInverse({ ...Ed, re: Ed.re.map((v, q) => 0.8 * v + 0.2 * Sd.re[q]), im: Ed.im.map((v, q) => 0.8 * v + 0.2 * Sd.im[q]) }, y.length), 1 / g);
  }
  fs.mkdirSync(`${dir}/${nm}/cand`, { recursive: true }); for (const [k, v] of Object.entries(out)) writeWav(`${dir}/${nm}/cand/${k}.wav`, v);
  console.log(nm, Object.fromEntries(Object.entries(ms).map(([k, v]) => [k, Math.round(v) + 'ms'])));
}
