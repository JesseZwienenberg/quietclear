import { defineConfig } from 'vite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const here = import.meta.dirname, ort = path.join(here, 'node_modules/onnxruntime-web/dist');

/** hosts the ONNX runtime with the app and writes the offline worker with the exact file list */
function hosting() {
  const need = ['ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm'];
  return {
    name: 'hosting',
    buildStart() { fs.mkdirSync(path.join(here, 'public/ort'), { recursive: true }); for (const f of need) fs.copyFileSync(path.join(ort, f), path.join(here, 'public/ort', f)); },
    closeBundle() {
      const out = path.join(here, 'dist'), files = [];
      const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name !== 'sw.js' && !e.name.endsWith('.map')) files.push(path.relative(out, p).split(path.sep).join('/')); } };
      walk(out); files.sort();
      const h = crypto.createHash('sha256'); for (const f of files) h.update(f).update(fs.readFileSync(path.join(out, f)));
      const list = ['./', ...files.filter((f) => f !== 'index.html')];
      fs.writeFileSync(path.join(out, 'sw.js'), fs.readFileSync(path.join(here, 'src/sw.js'), 'utf8').replace('__VERSION__', h.digest('hex').slice(0, 12)).replace('__FILES__', JSON.stringify(list)));
    },
  };
}

export default defineConfig({
  base: './',
  resolve: { alias: { 'onnxruntime-web/wasm': path.join(ort, 'ort.wasm.min.mjs') } },
  worker: { format: 'es' },
  build: { target: 'es2022', assetsInlineLimit: 0, chunkSizeWarningLimit: 2000 },
  plugins: [hosting()],
});
