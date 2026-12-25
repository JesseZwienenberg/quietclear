// Speech / sound detection against ground truth: node tests/quality/detect.js test-data scene...
import fs from 'node:fs';
import { readWav, analyzeAll } from './node-env.js';
import { decide, RULES } from '../../src/core/decide.js';
const [dir, ...names] = process.argv.slice(2);
const npy = (p) => { const b = fs.readFileSync(p), h = b.readUInt16LE(8); return new Float64Array(b.buffer.slice(b.byteOffset + 10 + h)); };
if (names.length) {
  const tot = { on: 0, hit: 0, talk: 0, bad: 0 };
  for (const nm of names) {
    const x = readWav(`${dir}/${nm}/mix.wav`), T = JSON.parse(fs.readFileSync(`${dir}/${nm}/truth.json`)), env = npy(`${dir}/${nm}/speech_env.npy`);
    const t0 = performance.now(), A = await analyzeAll(x, nm.startsWith('hum') ? [50, 100, 150, 200, 250, 300, 350, 450, 550, 650].map((f) => f * 1.0006) : []), ms = performance.now() - t0;
    fs.writeFileSync(`${dir}/${nm}/analysis.json`, JSON.stringify({ pr: [...A.pr], pd: [...A.pd], act: [...A.act] }));
    const segs = decide(A), c = new Uint8Array(A.pr.length); for (const s of segs) c.fill(s.type, s.a, s.b);
    const by = {}; let on = 0, hit = 0, talk = 0, bad = 0; const near = new Uint8Array(c.length), miss = [];
    for (const e of T.events) {
      const a = Math.round(e.start * 100), b = Math.round(e.end * 100);
      if (e.type === 'speech') {
        let m = 0; for (let i = a; i < b; i++) m = Math.max(m, env[i]); let q = 0, h = 0;
        for (let i = a; i < b; i++) if (env[i] > m * 0.0316) { q++; if (c[i] === 2) h++; }
        near.fill(1, Math.max(0, a - 60), b + 60); const k = `snr${e.snr}`; (by[k] ||= [0, 0])[0] += q; by[k][1] += h; on += q; hit += h; if (h / q < 0.98) miss.push(`${e.start.toFixed(0)}s@${e.snr}dB:${(h / q * 100).toFixed(0)}%`);
      }
    }
    for (let i = 0; i < c.length; i++) if (c[i] === 2) { talk++; if (!near[i]) bad++; }
    let so = [0, 0]; for (const e of T.events) if (e.type === 'sound' || e.type === 'bang') { so[1]++; let h = 0, a = Math.round(e.start * 100), b = Math.round(e.end * 100); for (let i = a; i < b; i++) h += c[i] > 0; if (h / (b - a) > 0.9) so[0]++; }
    tot.on += on; tot.hit += hit; tot.talk += talk; tot.bad += bad;
    let sil = 0; for (const v of c) sil += v === 0;
    console.log(nm.padEnd(14), `recall ${(hit / on * 100).toFixed(1)}%  precision ${((1 - bad / talk) * 100).toFixed(1)}%  sounds kept ${so[0]}/${so[1]}  silence ${(sil / c.length * 100).toFixed(0)}%  noise tiles ${A.tiles.filter((t) => t.n > 50).length}/${A.tiles.length}  ${(ms / A.pr.length / 10).toFixed(3)}xRT`, Object.entries(by).map(([k, v]) => `${k}:${(v[1] / v[0] * 100).toFixed(1)}`).join(' '), miss.join(' '));
  }
  console.log(`TOTAL recall ${(tot.hit / tot.on * 100).toFixed(2)}%  precision ${((1 - tot.bad / tot.talk) * 100).toFixed(2)}%`);
}
