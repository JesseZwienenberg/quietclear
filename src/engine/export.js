// Encodes the finished blocks into one .m4a (native AAC encoder) or .mp3 (LAME in WebAssembly).
import { Output, Mp4OutputFormat, Mp3OutputFormat, StreamTarget, AudioSampleSource, AudioSample, canEncodeAudio } from 'mediabunny';
import { registerMp3Encoder } from '@mediabunny/mp3-encoder';
import { SR, HOP, BLOCK } from '../core/const.js';
import { readClean } from './playback.js';
import { readFile } from './store.js';

let lame = false;
export async function pickFormat(bitrate) {
  if (await canEncodeAudio('aac', { numberOfChannels: 1, sampleRate: SR, bitrate }).catch(() => false)) return 'm4a';
  if (!lame) { if (!(await canEncodeAudio('mp3', { numberOfChannels: 1, sampleRate: SR, bitrate }).catch(() => false))) registerMp3Encoder(); lame = true; }
  return 'mp3';
}

/** cuts: [[from, to], ...] sample ranges to keep (shortened silence) or null for everything */
export async function exportFile({ dir, job, names, cuts, out }, post) {
  const rate = Math.max(96000, Math.min(160000, Math.round((job.bitrate || 128000) / 16000) * 16000)), fmt = await pickFormat(rate);
  const h = await dir.getFileHandle(out, { create: true }), a = await h.createSyncAccessHandle();
  const memo = new Map(), get = async (i, nm) => { let b = memo.get(nm); if (!b) { b = new Int16Array(await readFile(dir, nm)); if (memo.size > 2) memo.delete(memo.keys().next().value); memo.set(nm, b); } return b; };
  let done = false;
  try {
    a.truncate(0);
    const sink = new WritableStream({ write(c) { const n = a.write(c.data, { at: c.position }); if (n !== c.data.byteLength) throw new DOMException('Storage is full', 'QuotaExceededError'); } });
    const o = new Output({ format: fmt === 'm4a' ? new Mp4OutputFormat({ fastStart: false }) : new Mp3OutputFormat(), target: new StreamTarget(sink, { chunked: true, chunkSize: 1 << 20 }) });
    const s = new AudioSampleSource({ codec: fmt === 'm4a' ? 'aac' : 'mp3', bitrate: rate });
    o.addAudioTrack(s); await o.start();
    const keep = cuts || [[0, job.samples]], total = keep.reduce((n, [p, q]) => n + q - p, 0), FADE = 960; let t = 0, tail = null;
    for (const [p, q] of keep) for (let x = p; x < q; x += 2 * SR) {
      const last = x + 2 * SR >= q, n = Math.min(2 * SR, q - x), more = last && q < job.samples ? FADE : 0;
      const y = await readClean(get, x, n + more, names); if (!y) throw new Error('NOT_FINISHED');
      if (x === p && tail) for (let i = 0; i < Math.min(FADE, n); i++) y[i] = tail[i] + (y[i] - tail[i]) * (i / FADE);
      if (last) tail = more ? y.slice(n) : null;
      const smp = new AudioSample({ data: y.subarray(0, n), format: 'f32', numberOfChannels: 1, sampleRate: SR, timestamp: t / SR });
      await s.add(smp); smp.close(); t += n; post({ done: t / total });
    }
    await o.finalize(); a.flush(); done = true;
  } finally { a.close(); if (!done) await dir.removeEntry(out).catch(() => {}); }
  return { fmt, file: out, type: fmt === 'm4a' ? 'audio/mp4' : 'audio/mpeg' };
}
