// Random access to the recording as 48 kHz mono, decoding only the stretch that is asked for.
import { Input, BlobSource, ALL_FORMATS, AudioSampleSink } from 'mediabunny';
import { enableFallback } from './decoder.js';
import { resample, margin } from '../core/resample.js';
import { SR } from '../core/const.js';

export async function openSource(blob, base, forceWasm) {
  const input = new Input({ source: new BlobSource(blob, { maxCacheSize: 4 << 20 }), formats: ALL_FORMATS });
  let track;
  try { track = await input.getPrimaryAudioTrack(); } catch { throw new Error('NOT_AUDIO'); }
  if (!track) throw new Error('NOT_AUDIO');
  const codec = await track.getCodec(), sr = await track.getSampleRate(), ch = await track.getNumberOfChannels();
  let native = !forceWasm && typeof AudioDecoder !== 'undefined';
  if (native) try { native = (await AudioDecoder.isConfigSupported(await track.getDecoderConfig())).supported; } catch { native = false; }
  if (!native && (codec === 'aac' || codec === 'mp3')) await enableFallback(base, codec);
  if (!(await track.canDecode())) throw new Error('UNSUPPORTED_CODEC');
  const duration = await track.computeDuration();
  if (!(duration > 0.5)) throw new Error('TOO_SHORT');
  const sink = new AudioSampleSink(track), src = { codec, sr, ch, native, duration, samples: Math.round(duration * SR), bitrate: (blob.size * 8) / duration, mix: null };

  async function raw(from, n) { // [from, from+n) input samples, per channel
    const out = Array.from({ length: ch }, () => new Float32Array(n));
    const t0 = Math.max(0, from / sr - 0.3), t1 = (from + n) / sr;
    if (t1 <= 0 || t0 >= duration) return out;
    for await (const s of sink.samples(t0, t1)) {
      const at = Math.round(s.timestamp * sr) - from, len = s.numberOfFrames, a = Math.max(0, -at), b = Math.min(len, n - at);
      if (b > a && at + len > 0) for (let c = 0; c < Math.min(ch, s.numberOfChannels); c++) {
        const tmp = new Float32Array(len); s.copyTo(tmp, { planeIndex: c, format: 'f32-planar' });
        out[c].set(tmp.subarray(a, b), at + a);
      }
      s.close();
    }
    return out;
  }
  /** 48 kHz mono samples [from, from+n); outside the recording is silence */
  src.read = async (from, n) => {
    const m = margin(sr, SR), a = Math.floor((from * sr) / SR) - m, k = Math.ceil((n * sr) / SR) + 2 * m + 2;
    const c = await raw(a, k); let x = c[0];
    if (ch > 1) { const w = src.mix || Array(ch).fill(1 / ch); x = new Float32Array(k); for (let q = 0; q < ch; q++) if (w[q]) for (let i = 0; i < k; i++) x[i] += c[q][i] * w[q]; }
    return resample(x, a, sr, SR, from, n);
  };
  /** Stereo files become mono. If the channels cancel out or one is dead, use the better one alone. */
  src.chooseMix = async () => {
    if (ch < 2) return null;
    const e = new Float64Array(ch); let mono = 0;
    for (const f of [0.15, 0.4, 0.65, 0.9]) {
      const c = await raw(Math.floor(duration * f * sr), Math.min(sr * 3, Math.floor(duration * sr * 0.1) + 1));
      for (let i = 0; i < c[0].length; i++) { let s = 0; for (let q = 0; q < ch; q++) { e[q] += c[q][i] ** 2; s += c[q][i]; } mono += (s / ch) ** 2; }
    }
    let b = 0; for (let q = 1; q < ch; q++) if (e[q] > e[b]) b = q;
    let live = 0; for (const v of e) live += v > e[b] * 0.02;
    if (live < 2 || mono < e[b] * 0.3) return Array.from({ length: ch }, (_, q) => +(q === b));
    return Array.from({ length: ch }, (_, q) => (e[q] > e[b] * 0.02 ? 1 / live : 0));
  };
  src.close = () => input.dispose?.();
  return src;
}
