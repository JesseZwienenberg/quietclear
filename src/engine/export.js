// Encodes the finished blocks into one .m4a (native AAC encoder) or .mp3 (LAME in WebAssembly).
import { Output, BufferTarget, Mp4OutputFormat, Mp3OutputFormat, StreamTarget, AudioSampleSource, AudioSample, canEncodeAudio } from 'mediabunny';
import { registerMp3Encoder } from '@mediabunny/mp3-encoder';
import { SR, HOP, BLOCK } from '../core/const.js';
import { readClean } from './playback.js';
import { readFile } from './store.js';
import { openSource } from './source.js';
import { truePeak } from '../core/limiter.js';

let lame = false;
export async function pickFormat(bitrate) {
  if (await canEncodeAudio('aac', { numberOfChannels: 1, sampleRate: SR, bitrate }).catch(() => false)) return 'm4a';
  if (!lame) { if (!(await canEncodeAudio('mp3', { numberOfChannels: 1, sampleRate: SR, bitrate }).catch(() => false))) registerMp3Encoder(); lame = true; }
  return 'mp3';
}

/** Encoders can push peaks up a little. Decode the loudest places of the finished file and measure. */
async function overshoot(dir, out, spots, base) {
  const f = await openSource(await (await dir.getFileHandle(out)).getFile(), base); let m = 0;
  try { for (const [, t] of spots.sort((a, b) => b[0] - a[0]).slice(0, 40)) { const x = await f.read(t, 2 * SR); m = Math.max(m, truePeak(x, 0, x.length, 0.5)); } } finally { f.close(); }
  return 20 * Math.log10(m + 1e-9) + 1.05; // dB above -1.05 dBTP
}

/** Encoders start a little late, each by its own amount. Send a burst of noise through and see. */
async function lateness(fmt, rate, base) {
  try {
    const n = SR * 1.5, x = new Float32Array(n); let q = 1; for (let i = 14400; i < 33600; i++) { q = (q * 16807) % 2147483647; x[i] = (x[i - 1] || 0) * 0.8 + (q / 2147483647 - 0.5) * 0.2; }
    const t = new BufferTarget(), o = new Output({ format: fmt === 'm4a' ? new Mp4OutputFormat({ fastStart: false }) : new Mp3OutputFormat(), target: t }), s = new AudioSampleSource({ codec: fmt === 'm4a' ? 'aac' : 'mp3', bitrate: rate });
    o.addAudioTrack(s); await o.start(); const smp = new AudioSample({ data: x, format: 'f32', numberOfChannels: 1, sampleRate: SR, timestamp: 0 }); await s.add(smp); smp.close(); await o.finalize();
    const f = await openSource(new Blob([t.buffer]), base), y = await f.read(0, n); f.close(); let best = 0, top = 0;
    for (let d = -3000; d <= 6000; d++) { let c = 0; for (let i = 16000; i < 24000; i += 2) c += x[i] * y[i + d]; if (c > top) { top = c; best = d; } }
    return best;
  } catch { return 0; }
}

export async function exportFile(a, post) {
  let down = 0; const rate = Math.max(128000, Math.min(192000, Math.round((a.job.bitrate || 128000) / 16000) * 16000)), fmt = await pickFormat(rate), late = await lateness(fmt, rate, a.base);
  for (let k = 0; ; k++) {
    const spots = [], r = await encode({ ...a, rate, fmt, late, gain: Math.pow(10, -down / 20), spots }, (p) => post({ done: p * 0.96 }));
    const over = await overshoot(a.dir, a.out, spots, a.base).catch(() => 0); if (over <= 0 || k > 2) return { ...r, down }; down += over + 0.15;
  }
}

/** cuts: [[from, to], ...] sample ranges to keep (shortened silence) or null for everything */
async function encode({ dir, job, names, cuts, out, gain, spots, rate, fmt, late }, post) {
  const h = await dir.getFileHandle(out, { create: true }), a = await h.createSyncAccessHandle();
  const memo = new Map(), get = async (i, nm) => { let b = memo.get(nm); if (!b) { b = new Int16Array(await readFile(dir, nm)); if (memo.size > 2) memo.delete(memo.keys().next().value); memo.set(nm, b); } return b; };
  let done = false;
  try {
    a.truncate(0);
    const sink = new WritableStream({ write(c) { const n = a.write(c.data, { at: c.position }); if (n !== c.data.byteLength) throw new DOMException('Storage is full', 'QuotaExceededError'); } });
    const o = new Output({ format: fmt === 'm4a' ? new Mp4OutputFormat({ fastStart: false }) : new Mp3OutputFormat(), target: new StreamTarget(sink, { chunked: true, chunkSize: 1 << 20 }) });
    const s = new AudioSampleSource({ codec: fmt === 'm4a' ? 'aac' : 'mp3', bitrate: rate });
    o.addAudioTrack(s); await o.start();
    const keep = (cuts || [[0, job.samples]]).map((r) => [...r]); keep[0][0] = Math.min(keep[0][1] - HOP, keep[0][0] + Math.max(0, late)); const total = keep.reduce((n, [p, q]) => n + q - p, 0), FADE = 960; let t = 0, tail = null;
    for (const [p, q] of keep) for (let x = p; x < q; x += 2 * SR) {
      const last = x + 2 * SR >= q, n = Math.min(2 * SR, q - x), more = last && q < job.samples ? FADE : 0;
      const y = await readClean(get, x, n + more, names); if (!y) throw new Error('NOT_FINISHED');
      if (x === p && tail) for (let i = 0; i < Math.min(FADE, n); i++) y[i] = tail[i] + (y[i] - tail[i]) * (i / FADE);
      if (last) tail = more ? y.slice(n) : null;
      let m = 0; for (let i = 0; i < n; i++) { const v = Math.abs((y[i] *= gain)); if (v > m) m = v; } if (m > 0.5) spots.push([m, t]);
      const smp = new AudioSample({ data: y.subarray(0, n), format: 'f32', numberOfChannels: 1, sampleRate: SR, timestamp: t / SR });
      await s.add(smp); smp.close(); t += n; post(t / total);
    }
    await o.finalize(); a.flush(); done = true;
  } finally { a.close(); if (!done) await dir.removeEntry(out).catch(() => {}); }
  return { fmt, file: out, type: fmt === 'm4a' ? 'audio/mp4' : 'audio/mpeg' };
}
