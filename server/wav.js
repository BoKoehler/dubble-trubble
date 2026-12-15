// Small helpers for the 16-bit mono WAV files the game records.

/** 16-bit mono PCM samples of a WAV (what the game records), or null. */
export function readPcm16(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 44) return null;
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return null;
  let off = 12;
  let rate = 0;
  let ok = false;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === 'fmt ') {
      ok = buf.readUInt16LE(off + 8) === 1 && buf.readUInt16LE(off + 10) === 1 && buf.readUInt16LE(off + 22) === 16;
      rate = buf.readUInt32LE(off + 12);
    } else if (id === 'data' && ok && rate >= 8000 && rate <= 96000) {
      const n = Math.floor(Math.min(size, buf.length - off - 8) / 2);
      const data = new Int16Array(n);
      for (let i = 0; i < n; i++) data[i] = buf.readInt16LE(off + 8 + i * 2);
      return { rate, data };
    }
    off += 8 + size + (size % 2);
  }
  return null;
}

export function wavBuffer(rate, data) {
  const b = Buffer.alloc(44 + data.length * 2);
  b.write('RIFF', 0, 'ascii');
  b.writeUInt32LE(36 + data.length * 2, 4);
  b.write('WAVE', 8, 'ascii');
  b.write('fmt ', 12, 'ascii');
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36, 'ascii');
  b.writeUInt32LE(data.length * 2, 40);
  for (let i = 0; i < data.length; i++) b.writeInt16LE(data[i], 44 + i * 2);
  return b;
}

/** Paste `piece` into `base` at sample `at`, blending 20 ms at both edges. Same length as base. */
export function splicePcm(base, piece, at, rate) {
  const out = Int16Array.from(base);
  const L = Math.min(Math.round(rate * 0.02), piece.length >> 1);
  for (let i = 0; i < piece.length; i++) {
    const pos = at + i;
    if (pos < 0 || pos >= out.length) continue;
    let w = 1;
    if (i < L) w = i / L;
    else if (i >= piece.length - L) w = (piece.length - 1 - i) / L;
    out[pos] = Math.round(out[pos] * (1 - w) + piece[i] * w);
  }
  return out;
}
