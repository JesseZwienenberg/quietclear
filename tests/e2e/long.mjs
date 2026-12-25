// Two-hour endurance run with memory tracking and a hard stop halfway.
// node tests/e2e/long.mjs FILE  (serves dist itself; CHROMIUM=path optional)
import { chromium } from '@playwright/test';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const file = path.resolve(process.argv[2]), port = 4199, dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-long-')), url = `http://localhost:${port}/`;
const srv = spawn('npx', ['vite', 'preview', '--port', String(port), '--strictPort'], { detached: true, stdio: 'ignore' }); await new Promise((r) => setTimeout(r, 2500));
const dur = (f) => +execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).toString();
const mem = () => { let m = 0; for (const p of fs.readdirSync('/proc')) if (/^\d+$/.test(p)) try { const c = fs.readFileSync(`/proc/${p}/cmdline`, 'latin1'); if (c.includes('--type=renderer') && c.includes(dir)) m += +/^Pss:\s+(\d+)/m.exec(fs.readFileSync(`/proc/${p}/smaps_rollup`, 'latin1'))[1]; } catch { /* gone */ } return m / 1024; };
const open = async () => { const c = await chromium.launchPersistentContext(dir, { viewport: { width: 360, height: 740 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, acceptDownloads: true, executablePath: process.env.CHROMIUM || undefined }); const p = c.pages()[0]; p.on('pageerror', (e) => console.log('PAGE ERROR', e.message)); p.on('console', (m) => /error|warn/.test(m.type()) && console.log('console', m.text().slice(0, 300))); await p.goto(url); return [c, p]; };
const t0 = Date.now(), T = () => ((Date.now() - t0) / 60e3).toFixed(1); let peak = 0;
const watch = async (p, stop) => { let n = 0; for (;;) { const s = await p.evaluate(() => ({ stage: quietclear.job.stage, have: quietclear.job.have?.filter(Boolean).length || 0, an: quietclear.job.an?.filter(Boolean).length || 0, n: quietclear.job.n, text: document.querySelector('#status').textContent, heap: performance.memory?.usedJSHeapSize / 1e6 })); const m = mem(); peak = Math.max(peak, m); if (n++ % 12 === 0) console.log(`${T()} min  ${s.stage}  looked ${s.an}/${s.n}  cleaned ${s.have}/${s.n}  tab memory ${m.toFixed(0)} MB  | ${s.text}`); if (stop(s)) return s; await new Promise((r) => setTimeout(r, 5000)); } };
let [c, p] = await open(); const [ch] = await Promise.all([p.waitForEvent('filechooser'), p.click('#choose')]); await ch.setFiles(file);
let s = await watch(p, (s) => s.have >= s.n / 2 || s.stage === 'error'); console.log(`-- closing the browser at ${T()} min with ${s.have} of ${s.n} blocks cleaned`); await c.close(); await new Promise((r) => setTimeout(r, 2000));
[c, p] = await open(); await p.waitForFunction(() => ['work', 'error'].includes(quietclear.job.stage), null, { timeout: 120e3 }); const back = await p.evaluate(() => quietclear.job.have.filter(Boolean).length); console.log(`-- opened again: ${back} blocks still there`); if (back < s.have - 1) throw new Error('lost work');
s = await watch(p, (s) => s.stage === 'done' || s.stage === 'error'); if (s.stage !== 'done') throw new Error('failed');
await p.evaluate(() => { navigator.canShare = undefined; }); const [d] = await Promise.all([p.waitForEvent('download'), p.click('#save')]); const out = path.join(os.tmpdir(), 'long-out' + path.extname(d.suggestedFilename())); await d.saveAs(out);
console.log(`RESULT ${T()} min for ${(dur(file) / 3600).toFixed(2)} h, peak tab memory ${peak.toFixed(0)} MB, length difference ${((dur(out) - dur(file)) * 1000).toFixed(1)} ms, saved as ${d.suggestedFilename()}`);
await p.click('#new'); await p.waitForTimeout(3000); console.log('left in storage after closing:', await p.evaluate(async () => { const r = []; for await (const k of (await (await navigator.storage.getDirectory()).getDirectoryHandle('jobs')).keys()) r.push(k); return r; }));
await c.close(); fs.rmSync(dir, { recursive: true, force: true }); process.kill(-srv.pid);
