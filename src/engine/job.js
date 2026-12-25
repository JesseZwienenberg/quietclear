// Runs one recording from pick to finished file. Lives on the main thread, does no
// sound processing itself: it hands blocks to the workers, remembers what is finished,
// and works out what still has to be done, also after the page was closed.
import { SR, HOP, FPS, BLOCK, PRE, POST, XF, T_SIL, T_TALK } from '../core/const.js';
import { decide, toSegs } from '../core/decide.js';
import { DEFAULTS } from '../core/render.js';
import { jobsDir, jobDir, isComplete, readFile, list, remove } from './store.js';

const VERSION = 1, SAVE = 'quietclear.job', NEAR = 4;
export const saved = () => { try { return JSON.parse(localStorage.getItem(SAVE)); } catch { return null; } };
const params = new URLSearchParams(typeof location === 'undefined' ? '' : location.search);

class Remote {
  constructor(base) {
    this.w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }); this.n = 0; this.wait = new Map(); this.busy = 0;
    this.w.onmessage = ({ data: d }) => { const p = this.wait.get(d.id); if (!p) return; if (d.progress !== undefined) return p.on?.(d.progress); this.wait.delete(d.id); this.busy--; d.err ? p.no(Object.assign(new Error(d.err.message), d.err)) : p.ok(d.ok); };
    this.w.onerror = (e) => { for (const p of this.wait.values()) p.no(new Error(e.message || 'WORKER_CRASHED')); this.wait.clear(); this.busy = 0; };
    this.call('init', { base });
  }
  call(op, args, on, transfer = []) { this.busy++; return new Promise((ok, no) => { const id = ++this.n; this.wait.set(id, { ok, no, on }); this.w.postMessage({ id, op, args }, transfer); }); }
  end() { this.w.terminate(); }
}

export class Job extends EventTarget {
  constructor(base) {
    super(); this.base = base;
    const c = navigator.hardwareConcurrency || 4, phone = matchMedia('(pointer: coarse)').matches;
    this.width = +params.get('workers') || (phone ? (c >= 6 ? 3 : 2) : Math.min(4, Math.max(1, c - 1)));
    this.stage = 'idle'; this.full = this.width;
    const note = () => this.id && this.token && this.save(); document.addEventListener('visibilitychange', note); addEventListener('pagehide', () => { this.gone = true; if (this.id && this.token) this.save(); });
  }
  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
  save() {
    const m = { v: VERSION, id: this.id, name: this.name, info: this.info, set: this.set, edits: this.edits, trial: this.trial, stage: this.stage, result: this.result, at: Date.now(), cut: this.cut, times: this.times, away: !!this.gone || document.visibilityState === 'hidden', slim: this.slim };
    try { localStorage.setItem(SAVE, JSON.stringify(m)); } catch { /* private mode: no resume, everything else works */ }
  }

  static async sweep(keep) { // leftovers of earlier recordings
    try { const d = await jobsDir(); for (const k of await list(d)) if (k !== keep) await remove(d, k); } catch { /* nothing there */ }
  }

  async start(file, trial) {
    this.reset(); this.slim = 0; this.width = this.full; this.id = 'j' + Date.now().toString(36); this.name = file.name.replace(/\.[^.]+$/, ''); this.set = { ...DEFAULTS, ...pref() }; this.edits = []; this.trial = trial ? {} : null; this.cut = false;
    try { await navigator.storage.getDirectory(); } catch { throw new Error('NO_STORAGE'); }
    await Job.sweep(null);
    // rough need: a copy of the file, the finished sound at 48 kHz/16 bit, the encoded result
    const guess = (file.size * 8) / 96000, need = file.size * 2 + guess * SR * 2 * (trial ? 0.05 : 1.05), est = await navigator.storage.estimate?.().catch(() => null);
    if (est?.quota && est.quota - est.usage < need) throw Object.assign(new Error('NO_SPACE'), { need, free: est.quota - est.usage });
    navigator.storage.persist?.().catch(() => {});
    this.go('copy'); this.spawn(1);
    await this.ws[0].call('copyIn', { id: this.id, file }, (p) => this.emit('tick', { copy: p.done }));
    await this.open(null);
    this.run();
  }

  async resume(m) {
    this.reset(); Object.assign(this, { id: m.id, name: m.name, set: m.set, edits: m.edits, trial: m.trial, cut: m.cut, times: m.times || this.times });
    // the page vanished while in front: most likely short of memory, so do less at once
    this.slim = (m.slim || 0) + (m.stage === 'work' && m.away === false ? 1 : 0); this.width = Math.max(1, this.full - this.slim);
    this.dir = await jobDir(this.id);
    if (!(await list(this.dir)).includes('source') || !m.info) throw new Error('GONE');
    this.go('look'); this.spawn(1); await this.open(m.info);
    const files = new Set(await list(this.dir));
    for (let i = 0; i < this.n; i++) if (files.has(`an_${i}`) && (await isComplete(this.dir, `an_${i}`))) this.put(i, await this.ws[0].call('loadAnalysis', { i }));
    for (const f of files) { const k = /^o_(\d+)_/.exec(f); if (k && (await isComplete(this.dir, f))) { const st = new Float32Array(await readFile(this.dir, f, (Math.min(BLOCK, this.info.frames - k[1] * BLOCK) * HOP + XF) * 2)); if (!this.have[+k[1]] || f === this.want(+k[1])) { this.have[+k[1]] = f; this.stat[+k[1]] = st; } } }
    if (m.result && files.has(m.result.file)) this.result = m.result;
    this.emit('map'); this.run();
  }

  reset() {
    this.close(); this.token = {}; this.an = []; this.have = []; this.stat = []; this.busyA = new Set(); this.busyR = new Set(); this.memo = new Map(); this.result = null; this.info = null; this.times = { a: 0, an: 0, r: 0, rn: 0 };
    this.error = null; this.tries = 0; this.focus = 0; this.preview = null;
  }
  close() { this.ws?.forEach((w) => w.end()); this.ws = []; this.player?.end(); this.player = null; this.token = null; }
  spawn(n) { while (this.ws.length < n) this.ws.push(new Remote(this.base)); }
  go(stage) { this.stage = stage; this.save(); this.emit('stage', stage); }

  async open(info) {
    this.dir = await jobDir(this.id); this.go('look');
    const force = params.has('wasmdecode');
    this.info = await this.ws[0].call('open', { id: this.id, info, forceWasm: force }); this.n = Math.ceil(this.info.frames / BLOCK);
    this.width = Math.min(this.width, Math.max(1, this.n)); this.spawn(this.width);
    this.player = new Remote(this.base);
    await Promise.all([...this.ws.slice(1), this.player].map((w) => w.call('open', { id: this.id, info: this.info, forceWasm: force })));
    this.pk = new Float32Array(this.info.frames); this.save(); this.emit('open');
  }

  // --- what is where ---
  core(i) { return Math.min(BLOCK, this.info.frames - i * BLOCK); }
  put(i, a) { this.an[i] = a; this.pk.set(a.pk, i * BLOCK); for (let k = i - 2; k <= i + 2; k++) this.memo.delete(k); }

  /** types for one block; depends only on the analysis nearby, never on the order of work */
  cls(i) {
    if (i < 0 || i >= this.n || !this.an[i]) return null;
    let c = this.memo.get(i); if (c) return c;
    const a = Math.max(0, i - 2), b = Math.min(this.n, i + 3), len = Math.min(this.info.frames, b * BLOCK) - a * BLOCK, f = {};
    for (const k of ['pr', 'pd', 'act']) { f[k] = new Float32Array(len); for (let j = a; j < b; j++) if (this.an[j]) f[k].set(this.an[j][k], (j - a) * BLOCK); }
    const w = new Uint8Array(len); for (const s of decide(f)) w.fill(s.type, s.a, s.b);
    c = w.slice((i - a) * BLOCK, (i - a) * BLOCK + this.core(i));
    for (const e of this.edits) { const p = e.a - i * BLOCK, q = e.b - i * BLOCK; if (q > 0 && p < c.length) c.fill(e.type, Math.max(0, p), Math.min(c.length, q)); }
    this.memo.set(i, c); return c;
  }
  span(from, n) { // types and speech probability for [from, from+n)
    const c = new Uint8Array(n), p = new Float32Array(n);
    for (let i = Math.floor(from / BLOCK); i * BLOCK < from + n; i++) { const k = this.cls(i); if (!k) continue; const o = i * BLOCK - from, A = this.an[i]; for (let t = Math.max(0, -o); t < k.length && o + t < n; t++) { c[o + t] = k[t]; p[o + t] = Math.max(A.pr[t], A.pd[t]); } }
    return { cls: c, prob: p };
  }
  segments() {
    if (!this.info) return []; const c = new Uint8Array(this.info.frames).fill(255);
    for (let i = 0; i < this.n; i++) { const k = this.cls(i); if (k) c.set(k, i * BLOCK); }
    return toSegs(c).filter((s) => s.type !== 255);
  }

  want(i, set = this.set) {
    if (!this.cls(i)) return null; const { cls } = this.span(i * BLOCK - PRE, PRE + this.core(i) + POST); let h = 2166136261;
    for (const v of cls) h = Math.imul(h ^ v, 16777619);
    return `o_${i}_${set.noise}${set.talk}${set.sounds}${this.trial ? 'T' : ''}v${VERSION}_${(h >>> 0).toString(36)}`;
  }
  names() { const r = {}; for (let i = 0; i < this.n; i++) r[i] = this.have[i]; return r; }
  ready(i) { for (let k = Math.max(0, i - NEAR); k <= Math.min(this.n - 1, i + NEAR); k++) if (!this.an[k] && !(this.trial && !this.trialAll.has(k))) return false; return true; }
  blocks() { return this.trial ? this.trial.blocks || [] : Array.from({ length: this.n }, (_, i) => i); }
  talkShare(i) { const c = this.cls(i); if (!c) return this.meanTalk ?? 0.6; let s = 0; for (const v of c) s += v === T_TALK; return s / c.length; }

  // --- the work loop ---
  run() {
    const tok = this.token; if (!tok) return;
    if (this.trial && !this.trial.blocks) { if (this.stage !== 'find') { this.go('find'); this.findMinute().catch((e) => this.fail(e)); } return; }
    this.trialAll = new Set(this.trial ? this.blocks().flatMap((i) => [i - 1, i, i + 1]).filter((i) => i >= 0 && i < this.n) : []);
    if (this.stage !== 'work' && this.left().total > 0) this.go('work');
    for (const w of this.ws) if (!w.busy) this.next(w, tok);
    if (this.stage === 'work' || this.stage === 'look') { const l = this.left(); if (!l.total && !this.busyA.size && !this.busyR.size) this.finish(); }
    this.report();
  }
  left() {
    const A = [], R = [], need = this.trial ? [...this.trialAll] : this.blocks();
    for (const i of need) if (!this.an[i]) A.push(i);
    for (const i of this.blocks()) if (!this.an[i] || this.have[i] !== this.want(i)) R.push(i);
    return { A, R, total: A.length + R.length };
  }
  next(w, tok) {
    const { A, R } = this.left(), at = this.focus, near = (x, y) => (x < at) - (y < at) || x - y;
    const r = R.filter((i) => !this.busyR.has(i) && this.ready(i)).sort(near)[0];
    if (r !== undefined) return this.do(w, tok, this.busyR, r, async () => {
      const name = this.want(r), t = performance.now(), sh = this.talkShare(r);
      const { stat } = await w.call('render', this.renderArgs(r * BLOCK, this.core(r), this.set, name));
      if (tok !== this.token) return;
      const old = this.have[r]; this.have[r] = name; this.stat[r] = stat; if (old && old !== name) remove(this.dir, old);
      const c = (0.35 + sh) * (this.core(r) / BLOCK); this.times.r += performance.now() - t; this.times.rn += c; this.emit('block', r);
    });
    const a = A.filter((i) => !this.busyA.has(i))[0];
    if (a !== undefined) return this.do(w, tok, this.busyA, a, async () => { const t = performance.now(), x = await w.call('analyze', { i: a }); if (tok !== this.token) return; this.put(a, x); this.times.a += performance.now() - t; this.times.an += this.core(a) / BLOCK; this.emit('map'); });
  }
  async do(w, tok, set, i, fn) {
    set.add(i);
    try { await fn(); this.tries = 0; } catch (e) { if (tok === this.token) { if (++this.tries > 2) { set.delete(i); return this.fail(e); } console.warn('retrying block', i, e); } }
    set.delete(i); if (tok === this.token) this.run();
  }
  renderArgs(first, core, set, name) {
    const b = Math.floor(first / BLOCK), has = (k) => !!this.an[k]; let a = Math.max(0, b - NEAR), z = Math.min(this.n, b + NEAR + 1);
    if (this.trial) { while (!has(a)) a++; while (!has(z - 1)) z--; for (let k = b; k >= a; k--) if (!has(k)) { a = k + 1; break; } for (let k = b; k < z; k++) if (!has(k)) { z = k; break; } }
    return { first, core, set: { noise: set.noise, talk: set.talk, sounds: set.sounds }, name, tileFrom: a, tileTo: z, ...this.span(first - PRE, PRE + core + POST) };
  }
  report() {
    if (!this.info || !this.token) return; const { A, R } = this.left(), T = this.times, all = this.blocks().length;
    const ca = T.an ? T.a / T.an : 0, cr = T.rn ? T.r / T.rn : ca * 2.6;
    let s = 0, n = 0; for (let i = 0; i < this.n; i++) if (this.cls(i)) { s += this.talkShare(i); n++; } this.meanTalk = n > 3 ? s / n : 0.6;
    const work = (i) => (0.35 + this.talkShare(i)) * cr, rest = A.length * ca + R.reduce((q, i) => q + work(i), 0), done = (this.trial ? this.trialAll.size : all) * ca + all * (0.35 + this.meanTalk) * cr - rest;
    this.emit('tick', { share: rest + done > 0 ? Math.max(0, Math.min(1, done / (rest + done))) : 0, seconds: T.an > 0 && ca ? rest / 1000 / this.ws.length : null, listen: this.have.filter(Boolean).length });
  }

  async finish() {
    if (this.result && this.result.cut === this.cut) return this.go('done'); // reopened after everything was finished
    const x = (this.xid = (this.xid || 0) + 1); this.go('export');
    try { await this.exportNow(x); } catch (e) { return x === this.xid ? this.fail(e) : undefined; }
    if (x === this.xid && this.token) this.go('done');
  }
  cuts() { // shortened silence: long quiet stretches keep one second
    if (!this.cut) return null; const keep = []; let p = this.trial ? this.range()[0] : 0; const end = this.trial ? this.range()[1] : this.info.samples;
    for (const s of this.segments()) if (s.type === T_SIL && s.b - s.a > 150) { const a = (s.a + 60) * HOP, b = (s.b - 40) * HOP; if (a <= p || b >= end) continue; keep.push([p, a]); p = b; }
    keep.push([p, end]); return keep;
  }
  /** sample range covered: everything, or the trial minute */
  range() { if (!this.trial?.blocks) return [0, this.info?.samples || 0]; const b = this.trial.blocks; return [b[0] * BLOCK * HOP, Math.min(this.info.samples, (b[b.length - 1] + 1) * BLOCK * HOP)]; }
  async exportNow(x) {
    if (this.trial) { this.result = null; return; }
    const out = `r_${Date.now().toString(36)}`, old = this.result, tok = this.token; this.result = null;
    const r = await this.ws[0].call('export', { names: this.names(), cuts: this.cuts(), out }, (p) => this.emit('tick', { export: p.done }));
    if (tok !== this.token || x !== this.xid) return void remove(this.dir, out); if (old) remove(this.dir, old.file); this.result = { ...r, cut: this.cut }; this.save();
  }
  async file() { // the finished recording as a File ready to share
    const f = await (await this.dir.getFileHandle(this.result.file)).getFile(); return new File([f], `${this.name} - clean.${this.result.fmt}`, { type: this.result.type });
  }
  fail(e) { if (!this.token) return; this.error = e; console.error(e); this.token = null; this.ws.forEach((w) => w.end()); this.ws = []; this.stage = 'error'; this.emit('stage', 'error'); }

  // --- things the person can change ---
  async apply(set) { Object.assign(this.set, set); keepPref(this.set); this.preview = null; this.redo(); }
  async setCut(v) { this.cut = v; this.save(); if (!this.trial && (this.stage === 'done' || this.stage === 'export')) this.redo(); }
  retype(seg, type) { this.edits.push({ a: seg.a, b: seg.b, type }); this.memo.clear(); this.preview = null; this.emit('map'); this.redo(); }
  redo() { this.xid = (this.xid || 0) + 1; if (this.result) { remove(this.dir, this.result.file); this.result = null; } this.go('work'); this.run(); }
  async wholeFile() { this.trial = null; this.trialAll = new Set(); this.redo(); }

  /** quick version of the ~12 s around the playhead with other settings */
  async makePreview(sample, set) {
    const at = Math.floor(sample / HOP), R = this.range(), core = Math.min(1200, this.info.frames), first = Math.max(Math.floor(R[0] / HOP), Math.min(at - 100, Math.floor(R[1] / HOP) - core)), b = Math.floor(first / BLOCK);
    if (!this.an[b] || !this.an[Math.min(this.n - 1, Math.floor((first + core) / BLOCK))]) throw new Error('NOT_YET');
    const id = (this.pid = (this.pid || 0) + 1), { y } = await this.player.call('render', this.renderArgs(Math.max(0, first), core, { ...this.set, ...set }, null));
    if (id !== this.pid) return null; return (this.preview = { from: Math.max(0, first) * HOP, data: y.subarray(0, core * HOP), set });
  }

  /** loudness match for the original: [[sample, dB]] */
  gains() {
    const g = []; for (let i = 0; i < this.n; i++) { const s = this.stat[i]; if (s && s[2] > 50 && s[0] > 0 && this.have[i]) g.push([(i + 0.5) * BLOCK * HOP, Math.max(-20, Math.min(50, 10 * Math.log10(s[1] / s[0])))]); }
    return g;
  }
  chunk(pos, len, speed) {
    const p = this.preview, use = p && pos >= p.from && pos < p.from + p.data.length;
    let n = len; if (use) n = Math.min(n, p.from + p.data.length - pos); else if (p && pos < p.from) n = Math.min(n, p.from - pos);
    return this.player.call('play', { pos, len: Math.max(480, n), speed, names: this.names(), gains: this.gains(), preview: use ? { from: p.from, data: p.data } : null });
  }

  /** looks around the file for a minute with a useful amount of talking */
  async findMinute() {
    const tok = this.token, want = Math.min(this.n, 14), order = [], seen = new Set();
    for (let k = 0; k < want; k++) { const i = Math.min(this.n - 1, Math.floor(((((k * 0.618) % 1) * 0.86 + 0.07)) * this.n)); if (!seen.has(i)) { seen.add(i); order.push(i); } }
    let best = -1, top = -1; const score = (i) => { const t = this.talkShare(i); return t <= 0 ? 0 : t < 0.85 ? t : 0.85 - (t - 0.85) * 0.3; };
    let k = 0; const work = async (w) => { while (k < order.length && top < 0.62) { const i = order[k++]; if (!this.an[i]) this.put(i, await w.call('analyze', { i })); if (tok !== this.token) return; const s = score(i); if (s > top) { top = s; best = i; } this.emit('tick', { find: k / order.length }); this.emit('map'); } };
    await Promise.all(this.ws.map(work)); if (tok !== this.token) return;
    const b = Math.max(0, Math.min(best, this.n - 2)); this.trial.blocks = this.n < 2 ? [0] : [b, b + 1]; this.focus = b; this.run();
  }
}

const PREF = 'quietclear.set';
function pref() { try { return JSON.parse(localStorage.getItem(PREF)) || {}; } catch { return {}; } }
function keepPref(s) { try { localStorage.setItem(PREF, JSON.stringify({ noise: s.noise, talk: s.talk, sounds: s.sounds })); } catch { /* fine */ } }
export const seconds = (samples) => samples / SR;
export { FPS };
