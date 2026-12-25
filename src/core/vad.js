import { resample } from './resample.js';
import { SR } from './const.js';

/** Silero VAD (sequence model). Returns speech probability per 10 ms frame of x (48 kHz). */
export async function speechProb(ort, session, x, frames) {
  const n = Math.floor(x.length / 3), y = resample(x, 0, SR, 16000, 0, n);
  const F = Math.ceil(n / 512), inp = new Float32Array(F * 576);
  for (let f = 0; f < F; f++) {
    const a = f * 512 - 64;
    if (a >= 0) inp.set(y.subarray(a, Math.min(n, a + 576)), f * 576);
    else inp.set(y.subarray(0, Math.min(n, 512)), f * 576 + 64);
  }
  const z = () => new ort.Tensor('float32', new Float32Array(128), [1, 1, 128]);
  const r = await session.run({ input: new ort.Tensor('float32', inp, [F, 576]), h: z(), c: z() });
  const p = r.speech_probs.data, out = new Float32Array(frames);
  for (let t = 0; t < frames; t++) out[t] = p[Math.min(F - 1, Math.floor((t * 160) / 512))];
  return out;
}
