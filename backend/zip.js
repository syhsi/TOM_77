// Small ZIP reader (no external packages needed)
const fs = require('fs');
const zlib = require('zlib');
const MAX_ENTRY = 100 * 1024 * 1024;

function read(fd, pos, len) {
  const b = Buffer.alloc(len);
  fs.readSync(fd, b, 0, len, pos);
  return b;
}

function list(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const tail = read(fd, Math.max(0, size - 65557), Math.min(size, 65557));
    const end = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
    if (end < 0) return [];
    const count = tail.readUInt16LE(end + 10);
    const cdSize = tail.readUInt32LE(end + 12);
    const cdPos = tail.readUInt32LE(end + 16);
    if (cdPos + cdSize > size) return [];
    const cd = read(fd, cdPos, cdSize);
    const out = [];
    for (let i = 0, p = 0; i < count && p + 46 <= cd.length; i++) {
      const n = cd.readUInt16LE(p + 28);
      out.push({
        name: cd.toString('utf8', p + 46, p + 46 + n),
        method: cd.readUInt16LE(p + 10),
        csize: cd.readUInt32LE(p + 20),
        size: cd.readUInt32LE(p + 24),
        offset: cd.readUInt32LE(p + 42)
      });
      p += 46 + n + cd.readUInt16LE(p + 30) + cd.readUInt16LE(p + 32);
    }
    return out;
  } finally { fs.closeSync(fd); }
}

function extract(file, e) {
  if (e.size > MAX_ENTRY || e.csize > MAX_ENTRY) throw new Error('too big');
  const fd = fs.openSync(file, 'r');
  try {
    const h = read(fd, e.offset, 30);
    const data = read(fd, e.offset + 30 + h.readUInt16LE(26) + h.readUInt16LE(28), e.csize);
    if (e.method === 0) return data;
    if (e.method === 8) return zlib.inflateRawSync(data, { maxOutputLength: MAX_ENTRY });
    throw new Error('unsupported');
  } finally { fs.closeSync(fd); }
}

module.exports = { list, extract };
