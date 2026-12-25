// Drives the built app at phone size. Test audio: python tests/quality/generate.py test-data clip
import { test as base, expect, chromium, webkit } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const URL_ = process.env.APP_URL || 'http://localhost:4173/', CLIP = (x) => path.resolve(process.env.CLIP_DIR || 'test-data/clip', `clip.${x}`);
const probe = (f) => +execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).toString();

const test = base.extend({
  // a persistent profile: private windows have no file storage for the app to work in
  page: async ({}, use, info) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qc-')), kind = info.project.name === 'webkit' ? webkit : chromium;
    const ctx = await kind.launchPersistentContext(dir, { viewport: { width: 360, height: 740 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, acceptDownloads: true, executablePath: (info.project.name === 'chromium' && process.env.CHROMIUM) || undefined });
    const page = ctx.pages()[0] || (await ctx.newPage()), sent = [], errors = [];
    ctx.on('request', (r) => sent.push({ url: r.url(), method: r.method(), body: !!r.postData() })); page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    page.sent = sent; page.errors = errors; await page.goto(URL_); await use(page);
    const own = new URL(URL_).origin; // nothing leaves the device: only GETs for the app's own files
    expect(sent.filter((r) => !/^(blob|data):/.test(r.url) && (new URL(r.url).origin !== own || r.method !== 'GET' || r.body))).toEqual([]);
    expect(errors).toEqual([]); await ctx.close(); fs.rmSync(dir, { recursive: true, force: true });
  },
});
const pick = async (page, f, button = '#choose') => { const [c] = await Promise.all([page.waitForEvent('filechooser'), page.click(button)]); await c.setFiles(f); };
const stage = (page) => page.evaluate(() => window.quietclear.job.stage);
const until = async (page, s, ms = 20 * 60e3) => { await expect.poll(() => stage(page), { timeout: ms, intervals: [500] }).toMatch(new RegExp(`${s}|error`)); expect(await stage(page), await page.textContent('#fault-text')).toBe(s); };
const save = async (page) => { await page.evaluate(() => { navigator.canShare = undefined; }); const [d] = await Promise.all([page.waitForEvent('download'), page.click('#save')]); const f = path.join(os.tmpdir(), d.suggestedFilename()); await d.saveAs(f); return { f, name: d.suggestedFilename() }; };

for (const x of ['m4a', 'mp3']) test(`${x}: pick, wait, save, nothing touched`, async ({ page }) => {
  await pick(page, CLIP(x)); const t = Date.now(); await until(page, 'done'); const { f, name } = await save(page);
  expect(name).toMatch(/^clip - clean\.(m4a|mp3)$/); expect(Math.abs(probe(f) - probe(CLIP(x)))).toBeLessThan(0.05);
  const i = await page.evaluate(() => ({ native: quietclear.job.info.native, w: quietclear.job.ws.length })); console.log(`  ${x} -> ${name.split('.').pop()}, native decoder ${i.native}, ${i.w} workers, ${((Date.now() - t) / 1000 / probe(CLIP(x))).toFixed(2)}x real time`);
  if (process.env.KEEP) fs.copyFileSync(f, `${process.env.KEEP}/${test.info().project.name}-${x}.${name.split('.').pop()}`);
});

test('decodes with the WebAssembly fallback', async ({ page }) => {
  for (const x of ['m4a', 'mp3']) {
    await page.goto(URL_ + '?wasmdecode'); await pick(page, CLIP(x), '#trial'); await until(page, 'done');
    expect(await page.evaluate(() => quietclear.job.info.native)).toBe(false);
    const r = await page.evaluate(async () => { const c = await quietclear.job.chunk(48000 * 12, 48000, 1); return Math.hypot(...c.before.slice(0, 5000)); }); expect(r).toBeGreaterThan(0.001); await page.click('#new');
  }
});

test('carries on after the page is closed halfway', async ({ page }) => {
  await pick(page, CLIP('m4a')); await expect.poll(() => page.evaluate(() => quietclear.job.have?.filter(Boolean).length || 0), { timeout: 10 * 60e3 }).toBeGreaterThan(0);
  const names = await page.evaluate(() => quietclear.job.have.filter(Boolean)); await page.reload();
  await expect.poll(() => page.evaluate(() => quietclear.job.stage)).toMatch(/work|done|look|export/); await expect.poll(() => page.evaluate(() => quietclear.job.have?.filter(Boolean).length || 0)).toBeGreaterThan(0);
  const again = []; page.on('console', (m) => again.push(m.text())); await until(page, 'done');
  expect(await page.evaluate(() => quietclear.job.have)).toEqual(expect.arrayContaining(names)); await save(page);
});

test('one-minute trial, listening, switching, settings, correcting a part', async ({ page }) => {
  await pick(page, CLIP('m4a'), '#trial'); await until(page, 'done'); await expect(page.locator('#save')).toHaveText('Clean the whole recording');
  expect(await page.evaluate(() => { const [a, b] = quietclear.job.range(); return (b - a) / 48000; })).toBeCloseTo(60, 0);
  await page.click('#pp'); await expect.poll(() => page.evaluate(() => quietclear.ear.now() - quietclear.job.range()[0])).toBeGreaterThan(48000);
  const p0 = await page.evaluate(() => quietclear.ear.now()); await page.click('.ab span:text("Original")'); const p1 = await page.evaluate(() => quietclear.ear.now()); expect(p1 - p0).toBeGreaterThanOrEqual(0); expect(p1 - p0).toBeLessThan(48000 * 2);
  await page.waitForTimeout(100); expect(await page.evaluate(() => [quietclear.ear.bus.matched.gain.value, quietclear.ear.bus.after.gain.value])).toEqual([1, 0]);
  await page.click('#speed'); await page.waitForTimeout(900); expect(await page.evaluate(() => quietclear.ear.playing)).toBe(true); await page.click('#talk'); await page.click('#skip');
  await page.click('#noise span:text("Strong")'); const t = Date.now(); await expect(page.locator('#pv-text')).toContainText('Preview from', { timeout: 60e3 }); console.log(`  preview after ${((Date.now() - t) / 1000).toFixed(1)} s`);
  await page.click('#pv-use'); await until(page, 'done'); await page.click('#pp');
  const before = await page.evaluate(() => [...quietclear.job.have]); const box = await page.locator('#tl').boundingBox(); await page.touchscreen.tap(box.x + 150, box.y + 60); await page.click('#pp');
  const other = await page.evaluate(() => [2, 1, 0].find((v) => v !== +document.querySelector('[name=type]:checked').value)); await page.locator(`#type label:has(input[value="${other}"]) span`).click(); await until(page, 'done');
  const after = await page.evaluate(() => [...quietclear.job.have]); expect(after).not.toEqual(before);
  await page.click('#save'); await until(page, 'done'); await expect(page.locator('#save')).toHaveText('Save clean recording'); await page.click('#silence span:text("Shorten")'); await page.waitForTimeout(300); await until(page, 'done'); const { f } = await save(page); expect(probe(f)).toBeLessThan(probe(CLIP('m4a')) - 2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
});

test('works in airplane mode after the first load', async ({ page }) => {
  test.skip(test.info().project.name === 'webkit' && !process.env.APP_URL?.startsWith('https') && process.platform !== 'darwin');
  await expect(page.locator('#offline')).toHaveText('Ready to use without internet.', { timeout: 120e3 }); await page.context().setOffline(true); await page.reload();
  await expect(page.locator('#choose')).toBeVisible(); await pick(page, CLIP('mp3'), '#trial'); await until(page, 'done'); await page.context().setOffline(false);
});

test('says what is wrong with a file it cannot read', async ({ page }) => {
  const f = path.join(os.tmpdir(), 'notes.mp3'); fs.writeFileSync(f, 'this is not sound '.repeat(400)); await pick(page, f); await expect(page.locator('#fault-title')).toHaveText('This file could not be read as a recording');
});
