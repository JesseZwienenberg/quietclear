// WebAssembly AAC-LC / MP3 decoder (Symphonia, MPL-2.0), used only where the browser
// has no WebCodecs decoder for the file.
import { CustomAudioDecoder, AudioSample, registerDecoder } from 'mediabunny';

let mod = null, can = new Set();
export async function enableFallback(base, codec) {
  if (!mod) mod = (await WebAssembly.instantiate(await (await fetch(base + 'wasm/qc-decoder.wasm')).arrayBuffer(), {})).instance.exports;
  if (!can.size) registerDecoder(WasmDecoder);
  can.add(codec);
}

class WasmDecoder extends CustomAudioDecoder {
  static supports(codec) { return can.has(codec); }
  init() {
    const c = this.config, x = c.description ? new Uint8Array(ArrayBuffer.isView(c.description) ? c.description.buffer.slice(c.description.byteOffset, c.description.byteOffset + c.description.byteLength) : c.description) : new Uint8Array(0);
    const p = this.put(x);
    this.d = mod.dec_new(this.codec === 'aac' ? 0 : 1, c.sampleRate, c.numberOfChannels, p, x.length);
    mod.dealloc(p, x.length);
    if (!this.d) throw new Error('UNSUPPORTED_CODEC');
    this.size = this.codec === 'aac' ? 1024 : 1152;
  }
  put(b) { const p = mod.alloc(b.length); new Uint8Array(mod.memory.buffer, p, b.length).set(b); return p; }
  decode(pkt) {
    const p = this.put(pkt.data), n = mod.dec_run(this.d, p, pkt.data.length); mod.dealloc(p, pkt.data.length);
    const ch = mod.dec_channels(this.d) || 1, sr = mod.dec_rate(this.d);
    if (n > 0) this.size = n;
    // a damaged packet becomes silence of the same length, so timing never shifts
    const data = n > 0 ? new Float32Array(mod.memory.buffer, mod.dec_out(this.d), n * ch).slice() : new Float32Array(this.size * ch);
    this.onSample(new AudioSample({ data, format: 'f32', numberOfChannels: ch, sampleRate: sr, timestamp: pkt.timestamp }));
  }
  flush() {}
  close() { if (this.d) mod.dec_free(this.d); this.d = 0; }
}
