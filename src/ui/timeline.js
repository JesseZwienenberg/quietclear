// The recording as a picture: height = loudness, colour and texture = what it is.
import { HOP, T_SIL, T_SND, T_TALK } from '../core/const.js';
import { BLOCK } from '../core/const.js';

const COL = { [T_TALK]: '#f2b66d', [T_SND]: '#7fc4c9', [T_SIL]: '#77828e' };
export class Timeline {
  constructor(cv, on) { this.cv = cv; this.on = on; this.a = 0; this.b = 1; this.pts = new Map(); this.bind(); new ResizeObserver(() => this.size()).observe(cv); }
  set(job) { this.job = job; this.full(); this.dirty = true; }
  full() { const [a, b] = this.job?.info ? this.job.range() : [0, 1]; this.a = this.lo = a / HOP; this.b = this.hi = Math.max(a / HOP + 1, b / HOP); this.dirty = true; }
  size() { const r = this.cv.getBoundingClientRect(), d = Math.min(3, devicePixelRatio || 1); this.W = r.width; this.H = r.height; this.cv.width = Math.round(r.width * d); this.cv.height = Math.round(r.height * d); this.d = d; this.dirty = true; this.pic = null; this.draw(); }
  get zoomed() { return this.b - this.a < (this.hi - this.lo) * 0.98; }
  zoom(f, x = this.W / 2) { const at = this.a + ((this.b - this.a) * x) / this.W, w = Math.max(200, Math.min(this.hi - this.lo, (this.b - this.a) / f)); this.a = at - (w * x) / this.W; this.b = this.a + w; this.fit(); }
  pan(dx) { const s = ((this.b - this.a) * dx) / this.W; this.a -= s; this.b -= s; this.fit(); }
  fit() { const w = this.b - this.a; if (this.a < this.lo) { this.a = this.lo; this.b = this.lo + w; } if (this.b > this.hi) { this.b = this.hi; this.a = Math.max(this.lo, this.hi - w); } this.dirty = true; this.draw(); this.on.view?.(); }
  bind() {
    const c = this.cv, xy = (e) => e.clientX - c.getBoundingClientRect().left;
    c.addEventListener('pointerdown', (e) => { c.setPointerCapture(e.pointerId); this.pts.set(e.pointerId, xy(e)); this.moved = this.pts.size > 1 ? 99 : 0; });
    c.addEventListener('pointermove', (e) => {
      if (!this.pts.has(e.pointerId)) return; const x = xy(e), old = this.pts.get(e.pointerId);
      if (this.pts.size === 2) { const [p, q] = [...this.pts.values()], d0 = Math.abs(p - q); this.pts.set(e.pointerId, x); const [r, s] = [...this.pts.values()], d1 = Math.abs(r - s); if (d0 > 12 && d1 > 12) this.zoom(d1 / d0, (r + s) / 2); }
      else { this.moved += Math.abs(x - old); if (this.moved > 7) { if (this.zoomed) this.pan(x - old); this.pts.set(e.pointerId, x); } }
    });
    const up = (e) => { if (!this.pts.has(e.pointerId)) return; const x = xy(e); this.pts.delete(e.pointerId); if (e.type === 'pointerup' && this.moved <= 7 && this.job?.info) this.on.tap((this.a + ((this.b - this.a) * x) / this.W) * HOP); if (this.pts.size) this.moved = 99; };
    c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
    c.addEventListener('wheel', (e) => { e.preventDefault(); if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) this.pan(-e.deltaX); else this.zoom(Math.exp(-e.deltaY / 300), xy(e)); }, { passive: false });
  }
  follow(pos) { const p = pos / HOP; if (this.zoomed && !this.pts.size && (p > this.b - (this.b - this.a) * 0.08 || p < this.a)) { const w = this.b - this.a; this.a = p - w * 0.12; this.b = this.a + w; this.fit(); } }

  paint() { // the slow part, only when something changed
    const { W, H, d, job } = this, o = (this.pic ||= document.createElement('canvas')); if (o.width !== this.cv.width || o.height !== this.cv.height) { o.width = this.cv.width; o.height = this.cv.height; }
    const g = o.getContext('2d'); g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, W, H); if (!job?.info) return;
    const strip = 14, h = H - strip - 8, mid = h / 2, pk = job.pk, step = 3, per = (this.b - this.a) / W, segs = job.segments(); let j = 0;
    let floor = -62; if (job.quiet === undefined || job.quietN !== job.an.filter(Boolean).length) { const v = []; for (let i = 0; i < pk.length; i += Math.ceil(pk.length / 3000)) if (pk[i] > 0) v.push(20 * Math.log10(pk[i])); v.sort((x, y) => x - y); job.quiet = v.length ? v[Math.floor(v.length * 0.1)] - 6 : -62; job.quietN = job.an.filter(Boolean).length; } floor = Math.min(-20, job.quiet);
    for (let x = 0; x < W; x += step) {
      const f0 = Math.floor(this.a + x * per), f1 = Math.max(f0 + 1, Math.floor(this.a + (x + step) * per)); let m = 0; const sk = Math.max(1, (f1 - f0) >> 9);
      for (let f = f0; f < f1; f += sk) if (pk[f] > m) m = pk[f];
      while (j < segs.length && segs[j].b <= f0) j++; const w = [0, 0, 0]; for (let q = j; q < segs.length && segs[q].a < f1; q++) w[segs[q].type] += Math.min(f1, segs[q].b) - Math.max(f0, segs[q].a);
      const all = w[0] + w[1] + w[2], type = !all ? -1 : w[T_TALK] > all * 0.35 ? T_TALK : w[T_TALK] + w[T_SND] > all * 0.35 ? T_SND : T_SIL;
      const ok = job.have[Math.floor(f0 / BLOCK)]; g.globalAlpha = ok ? 1 : 0.42;
      if (type < 0) { g.fillStyle = '#3a434d'; g.fillRect(x, mid - 0.5, 2, 1); continue; }
      const v = Math.max(0.03, Math.min(1, (20 * Math.log10(m + 1e-9) - floor) / -floor)), r = Math.max(1, v * mid);
      g.fillStyle = COL[type];
      if (type === T_TALK) { g.fillRect(x, mid - r, 2, 2 * r); g.fillRect(x, H - strip, step, strip - 4); }
      else if (type === T_SND) { for (let y = 0; y < r; y += 4) { g.fillRect(x, mid - y - 2, 2, 2); g.fillRect(x, mid + y, 2, 2); } if ((x / step) % 3 !== 2) g.fillRect(x, H - strip + 3, step, strip - 10); }
      else { g.fillRect(x, mid - 0.75, step, 1.5); g.fillRect(x, H - strip / 2 - 2.5, step, 1); }
    }
    g.globalAlpha = 1; this.dirty = false;
  }
  draw(pos = this.pos || 0, sel = this.sel, pre = this.pre) {
    this.pos = pos; this.sel = sel; this.pre = pre; if (!this.W) return; if (this.dirty || !this.pic) this.paint();
    const g = this.cv.getContext('2d'), { W, H, d } = this; g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, this.cv.width, this.cv.height);
    g.setTransform(d, 0, 0, d, 0, 0); const X = (f) => ((f - this.a) / (this.b - this.a)) * W;
    if (sel) { g.fillStyle = 'rgba(233,228,218,.10)'; g.fillRect(X(sel.a), 0, Math.max(2, X(sel.b) - X(sel.a)), H); }
    if (pre) { const a = X(pre.from / HOP), b = X((pre.from + pre.data.length) / HOP); g.strokeStyle = '#e9e4da'; g.setLineDash([4, 3]); g.lineWidth = 1; g.strokeRect(a + 0.5, 0.5, Math.max(3, b - a), H - 19); g.setLineDash([]); }
    if (this.pic.width) g.drawImage(this.pic, 0, 0, W, H);
    if (this.job?.info) { const x = X(pos / HOP); if (x >= -2 && x <= W + 2) { g.fillStyle = '#e9e4da'; g.fillRect(x - 1, 0, 2, H - 14); g.beginPath(); g.arc(x, 5, 5, 0, 7); g.fill(); } }
  }
}
