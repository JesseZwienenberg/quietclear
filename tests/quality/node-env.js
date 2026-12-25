// Runs the very same processing code as the app, in Node, for measurements.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { analyzeBlock } from '../../src/core/analysis.js';
import { BLOCK, PRE, POST, HOP } from '../../src/core/const.js';
const ortn = createRequire(import.meta.url)('onnxruntime-node');
export const ort = ortn;
const M = new URL('../../public/models/', import.meta.url).pathname;
export const session = (f) => ortn.InferenceSession.create(f.startsWith('/') ? f : M + f, { intraOpNumThreads: 1, interOpNumThreads: 1 });
export function readWav(p) { // mono float32 files written by generate.py
  const b = fs.readFileSync(p); let o = 12;
  while (b.toString('latin1', o, o + 4) !== 'data') o += 8 + b.readUInt32LE(o + 4);
  const n = b.readUInt32LE(o + 4) / 4; return new Float32Array(b.buffer.slice(b.byteOffset + o + 8, b.byteOffset + o + 8 + n * 4));
}
export function writeWav(p, x, sr = 48000) {
  const h = Buffer.alloc(44); h.write('RIFF', 0); h.writeUInt32LE(36 + x.length * 4, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(3, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(sr, 24); h.writeUInt32LE(sr * 4, 28); h.writeUInt16LE(4, 32); h.writeUInt16LE(32, 34); h.write('data', 36); h.writeUInt32LE(x.length * 4, 40);
  fs.writeFileSync(p, Buffer.concat([h, Buffer.from(x.buffer, x.byteOffset, x.byteLength)]));
}
export const slicer = (x) => (s, n) => { const y = new Float32Array(n), a = Math.max(0, s), b = Math.min(x.length, s + n); if (b > a) y.set(x.subarray(a, b), a - s); return y; };
let vad;
export async function analyzeAll(x, hum) {
  vad ||= await session('silero-vad-seq.onnx');
  const read = slicer(x), F = Math.ceil(x.length / HOP), A = { tiles: [] }, parts = [];
  for (let f = 0; f < F; f += BLOCK) { const core = Math.min(BLOCK, F - f); parts.push(await analyzeBlock({ ort, vad, hum }, read((f - PRE) * HOP, (PRE + core + POST) * HOP), PRE, core, f)); }
  for (const k of ['pk', 'pr', 'pd', 'act', 'lvl', 'nlv']) { A[k] = new Float32Array(F); let o = 0; for (const p of parts) { A[k].set(p[k], o); o += p[k].length; } }
  for (const p of parts) A.tiles.push(...p.tiles);
  return A;
}
