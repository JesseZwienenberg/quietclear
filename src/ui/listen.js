// Player: original and cleaned version run in lockstep, a switch only moves the faders.
import { SR, T_SIL, T_TALK, HOP } from '../core/const.js';

const AHEAD = 2.5;
export class Listen extends EventTarget {
  constructor() { super(); this.pos = 0; this.speed = 1; this.mode = 'after'; this.match = true; this.skip = false; this.playing = false; this.map = []; this.pending = false; }
  attach(job) { this.stop(); this.job = job; this.pos = job ? job.range()[0] : 0; this.emit(); }
  emit() { this.dispatchEvent(new Event('change')); }

  graph() {
    if (this.ctx) return;
    if (navigator.audioSession) navigator.audioSession.type = 'playback'; // sound also with the ring switch on silent
    this.ctx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: SR, latencyHint: 'playback' });
    this.master = this.ctx.createGain(); this.master.connect(this.ctx.destination); this.bus = {};
    for (const k of ['before', 'matched', 'after']) { const g = this.ctx.createGain(); g.connect(this.master); this.bus[k] = g; }
    this.faders(0);
    this.ctx.onstatechange = () => { if (this.playing && this.map.length && this.ctx.state !== 'running') this.pause(); }; // a phone call, or another app took over
  }
  faders(t = 0.012) { // equal clock on both sides: this is all a switch does
    if (!this.ctx) return; const on = this.mode === 'after' ? 'after' : this.match ? 'matched' : 'before', now = this.ctx.currentTime;
    for (const [k, g] of Object.entries(this.bus)) { g.gain.cancelScheduledValues(now); if (t) { g.gain.setValueAtTime(g.gain.value, now); g.gain.linearRampToValueAtTime(+(k === on), now + t); } else g.gain.value = +(k === on); }
  }
  setMode(m) { this.mode = m; this.faders(); this.emit(); }
  setMatch(v) { this.match = v; this.faders(); this.emit(); }
  setSpeed(v) { this.speed = v; if (this.playing) this.seek(this.now()); this.emit(); }
  setSkip(v) { this.skip = v; if (this.playing) this.seek(this.now()); this.emit(); }

  now() {
    if (!this.playing || !this.map.length) return this.pos; const t = this.ctx.currentTime - (this.ctx.outputLatency || 0);
    while (this.map.length > 1 && this.map[1].t <= t) this.map.shift();
    const m = this.map[0]; return Math.min(m.src1, m.src0 + Math.max(0, t - m.t) * SR * this.speed);
  }
  async play(at) {
    this.graph(); if (at !== undefined) this.pos = at; const [a, b] = this.job.range(); if (this.pos >= b - HOP || this.pos < a) this.pos = a;
    const resume = this.ctx.resume(); this.halt(); this.playing = true; this.emit(); await resume; this.pump();
  }
  pause() { this.pos = this.now(); this.halt(); this.playing = false; this.emit(); }
  stop() { if (this.playing) this.pause(); }
  seek(s) { const [a, b] = this.job.range(); this.pos = Math.max(a, Math.min(b - HOP, s)); if (this.playing) this.play(); else this.emit(); }
  halt() { this.run = (this.run || 0) + 1; for (const s of this.live || []) { try { s.stop(); } catch { /* not started */ } } this.live = []; this.map = []; }

  hop(p) { // where to continue when quiet parts are skipped, and how far this piece may run
    let lim = this.job.range()[1]; if (!this.skip) return [p, lim, false];
    for (const s of this.job.segments()) { const a = s.a * HOP, b = s.b * HOP; if (s.type !== T_SIL || b <= p || s.b - s.a < 80) continue; if (a + 12000 <= p) { if (b - 9600 > p) return [...this.hop(b - 9600).slice(0, 2), true]; continue; } lim = Math.min(lim, a + 12000); break; }
    return [p, lim, false];
  }
  async pump() {
    const run = this.run; let next = this.pos, t = 0, first = true, was = null;
    while (run === this.run) {
      if (t && t - this.ctx.currentTime > AHEAD) { await new Promise((r) => setTimeout(r, 150)); continue; }
      const [p, lim, jumped] = this.hop(next), end = this.job.range()[1];
      if (p >= end) { const left = t - this.ctx.currentTime; if (left > 0) await new Promise((r) => setTimeout(r, left * 1000)); if (run === this.run) { this.pos = this.job.range()[0]; this.halt(); this.playing = false; this.emit(); } return; }
      let c; try { c = await this.job.chunk(Math.round(p), Math.min(lim - p, first ? SR * 0.5 : SR * 2), this.speed); } catch (e) { console.warn(e); if (run === this.run) this.pause(); return; }
      if (run !== this.run || c.end) return;
      const edge = first || jumped; if (!t || t < this.ctx.currentTime + 0.02) t = this.ctx.currentTime + 0.06;
      for (const k of ['before', 'matched', 'after']) {
        const d = c[k] || c.matched, b = this.ctx.createBuffer(1, d.length, SR); if (edge && this.speed === 1) for (let i = 0; i < 240; i++) d[i] *= i / 240;
        if (this.speed === 1 && c.next >= lim) for (let i = 0; i < 240; i++) d[d.length - 1 - i] *= i / 240;
        b.copyToChannel(d, 0); const s = this.ctx.createBufferSource(); s.buffer = b; s.connect(this.bus[k]); s.start(t); this.live.push(s); s.onended = () => { this.live = this.live.filter((x) => x !== s); };
      }
      this.map.push({ t, src0: c.pos, src1: c.next }); t += c.frames / SR; next = c.next; first = false;
      if (was !== !c.after) { was = this.pending = !c.after; this.emit(); }
    }
  }
  /** start of the next stretch of talking */
  nextTalk() { const p = this.now() / HOP, s = this.job.segments().find((s) => s.type === T_TALK && s.a > p + 5); return s ? s.a * HOP : null; }
}
