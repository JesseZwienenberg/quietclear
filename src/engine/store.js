// Files in the origin private file system: jobs/<id>/...
// Workers write with synchronous handles; a trailing magic number marks a file as complete,
// so a file cut off by a closed tab is never mistaken for a finished one.
const MAGIC = 0x51436c72;

export async function jobsDir() {
  const r = await navigator.storage.getDirectory();
  return r.getDirectoryHandle('jobs', { create: true });
}
export async function jobDir(id) { return (await jobsDir()).getDirectoryHandle(id, { create: true }); }

/** worker only. parts: array of typed arrays */
export async function writeFile(dir, name, parts) {
  const h = await dir.getFileHandle(name, { create: true }), a = await h.createSyncAccessHandle();
  try {
    a.truncate(0); let o = 0;
    for (const p of [...parts, new Uint32Array([MAGIC])]) {
      const b = new Uint8Array(p.buffer, p.byteOffset, p.byteLength), n = a.write(b, { at: o });
      if (n !== b.byteLength) throw new DOMException('Storage is full', 'QuotaExceededError');
      o += n;
    }
    a.flush();
  } finally { a.close(); }
}

export async function isComplete(dir, name) {
  try {
    const f = await (await dir.getFileHandle(name)).getFile(); if (f.size < 4) return false;
    return new DataView(await f.slice(f.size - 4).arrayBuffer()).getUint32(0, true) === MAGIC;
  } catch { return false; }
}

export async function readFile(dir, name, from = 0, to) { // byte range, without the marker
  const f = await (await dir.getFileHandle(name)).getFile();
  return f.slice(from, Math.min(to ?? f.size - 4, f.size - 4)).arrayBuffer();
}
export async function list(dir) { const r = []; for await (const k of dir.keys()) r.push(k); return r; }
export async function remove(dir, name) { try { await dir.removeEntry(name, { recursive: true }); } catch { /* already gone */ } }
