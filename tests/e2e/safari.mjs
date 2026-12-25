// The real Safari: on macOS, and Mobile Safari in the iPhone simulator, through safaridriver.
// node tests/e2e/safari.mjs mac|ios   (needs a build in dist and a clip in test-data/clip)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
const kind = process.argv[2], TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.woff2': 'font/woff2' }, seen = [];
http.createServer((q, r) => { // plain static files; also notes every request, to prove nothing is sent
  const u = new URL(q.url, 'http://x').pathname; seen.push(`${q.method} ${u}`); const f = u.startsWith('/__clip.') ? `test-data/clip/clip${path.extname(u)}` : path.join('dist', u === '/' ? 'index.html' : u);
  if (!fs.existsSync(f)) return r.writeHead(404).end(); r.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r);
}).listen(4300);
const drv = spawn('safaridriver', ['-p', '4445'], { stdio: 'inherit' }); await new Promise((r) => setTimeout(r, 3000));
const wd = async (m, p, b) => { const r = await fetch('http://localhost:4445' + p, { method: m, body: b ? JSON.stringify(b) : undefined, headers: { 'content-type': 'application/json' } }), j = await r.json(); if (j.value?.error) throw new Error(`${j.value.error}: ${j.value.message}`); return j.value; };
const caps = kind === 'ios' ? { browserName: 'Safari', platformName: 'iOS', 'safari:useSimulator': true, 'safari:deviceType': 'iPhone' } : { browserName: 'Safari' };
let s; for (let i = 0; ; i++) try { s = await wd('POST', '/session', { capabilities: { alwaysMatch: caps } }); break; } catch (e) { console.log('session:', e.message); if (i > 4) throw e; await new Promise((r) => setTimeout(r, 15000)); }
console.log(JSON.stringify({ browser: s.capabilities.browserVersion, platform: s.capabilities.platformName, device: s.capabilities['safari:deviceName'], os: s.capabilities['safari:platformVersion'] }));
const S = `/session/${s.sessionId}`, js = (code, ...args) => wd('POST', `${S}/execute/sync`, { script: code, args }), shot = async (n) => { fs.mkdirSync('test-results', { recursive: true }); fs.writeFileSync(`test-results/safari-${kind}-${n}.png`, Buffer.from(await wd('GET', `${S}/screenshot`), 'base64')); };
let bad = null;
try {
  await wd('POST', `${S}/timeouts`, { script: 60000 });
  for (const x of ['m4a', 'mp3']) {
    await wd('POST', `${S}/url`, { url: 'http://localhost:4300/' }); await new Promise((r) => setTimeout(r, 2500)); if (x === 'm4a') await shot('1-home');
    console.log('has', JSON.stringify(await js('return { decoder: typeof AudioDecoder, encoder: typeof AudioEncoder, opfs: !!navigator.storage?.getDirectory, wake: !!navigator.wakeLock, share: !!navigator.canShare, session: !!navigator.audioSession, cores: navigator.hardwareConcurrency, width: innerWidth }')));
    // the file picker is a system sheet no driver can press, so the same input element is filled by script
    await js(`(async () => { const b = await (await fetch('/__clip.${x}')).blob(), d = new DataTransfer(); d.items.add(new File([b], 'clip.${x}')); const f = document.querySelector('#file'); f.files = d.files; f.dispatchEvent(new Event('change')); })().catch((e) => { window.bad = String(e); });`);
    const t = Date.now(); let st, n = 0; for (;;) { await new Promise((r) => setTimeout(r, 3000)); st = await js("return [quietclear.job.stage, document.querySelector('#status').textContent, document.querySelector('#fault-text').textContent, window.bad || '', quietclear.job.info ? quietclear.job.info.native : null, String(quietclear.job.error || '')]"); if (n++ === 6 && x === 'm4a') await shot('2-working'); if (/done|error/.test(st[0]) || st[3] || Date.now() - t > 15 * 60e3) break; }
    console.log(x, ((Date.now() - t) / 1000).toFixed(0) + ' s', JSON.stringify(st)); if (st[0] !== 'done') { bad = st; break; }
    if (x === 'm4a') { await shot('3-done'); await js('document.querySelector("#set").scrollIntoView()'); await shot('4-settings'); }
    await js("quietclear.job.file().then((f) => f.arrayBuffer().then((b) => { window.out = [f.name, f.type, f.size]; const c = new Uint8Array(b); let s = ''; for (let i = 0; i < c.length; i += 32768) s += String.fromCharCode(...c.subarray(i, i + 32768)); window.b64 = btoa(s); }));"); await new Promise((r) => setTimeout(r, 4000));
    if (kind === 'ios' && x === 'm4a') for (const n of ['1-home', '2-working', '3-done']) try { execFileSync('sips', ['-Z', '900', '-s', 'format', 'jpeg', '-s', 'formatOptions', '55', `test-results/safari-ios-${n}.png`, '--out', `/tmp/${n}.jpg`]); console.log(`IMG ${n} ${fs.readFileSync(`/tmp/${n}.jpg`).toString('base64')}`); } catch (e) { console.log(e.message); }
    const [name, type] = await js('return window.out'), size = await js('return window.b64.length'); let b = ''; for (let o = 0; o < size; o += 500000) b += await js(`return window.b64.slice(${o}, ${o + 500000})`); fs.writeFileSync('/tmp/' + name, Buffer.from(b, 'base64'));
    const dur = (f) => +execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).toString(), diff = dur('/tmp/' + name) - dur(`test-data/clip/clip.${x}`); console.log(`saved ${name} (${type}), length difference ${(diff * 1000).toFixed(1)} ms`); if (Math.abs(diff) > 0.05) bad = 'length';
  }
} catch (e) { bad = e; }
const odd = seen.filter((l) => !l.startsWith('GET')); console.log(`requests: ${seen.length}, other than GET: ${odd.length}`); await wd('DELETE', S).catch(() => {}); drv.kill(); if (bad || odd.length) { console.error('FAILED', bad); process.exit(1); } process.exit(0);
