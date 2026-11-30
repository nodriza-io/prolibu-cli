// Reads a zip from its central directory (stored or deflated entries) and writes it to a
// folder. Unsafe paths and ZIP64 archives are refused.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const JUNK = new Set(['.DS_Store', 'Thumbs.db']);
const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

function readZipEntries(buf) {
  let at = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i -= 1) {
    if (buf.readUInt32LE(i) === EOCD) {
      at = i;
      break;
    }
  }
  if (at < 0) throw new Error('The package is not a zip.');
  const count = buf.readUInt16LE(at + 10);
  const cdSize = buf.readUInt32LE(at + 12);
  const cdOffset = buf.readUInt32LE(at + 16);
  if (count === 0xffff || cdOffset === 0xffffffff) throw new Error('ZIP64 packages are not supported.');
  if (cdOffset + cdSize > buf.length) throw new Error('The zip is damaged.');
  const entries = [];
  let p = cdOffset;
  for (let n = 0; n < count; n += 1) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== CENTRAL) throw new Error('The zip is damaged.');
    const method = buf.readUInt16LE(p + 10);
    const packed = buf.readUInt32LE(p + 20);
    const nameLength = buf.readUInt16LE(p + 28);
    const extra = buf.readUInt16LE(p + 30);
    const comment = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const rel = buf.toString('utf8', p + 46, p + 46 + nameLength);
    p += 46 + nameLength + extra + comment;
    if (rel.endsWith('/') || rel.startsWith('__MACOSX/') || JUNK.has(path.posix.basename(rel))) continue;
    if (rel.startsWith('/') || rel.split('/').includes('..') || rel.includes('\\')) throw new Error(`The zip has an unsafe path: ${rel}`);
    if (local + 30 > buf.length || buf.readUInt32LE(local) !== LOCAL) throw new Error('The zip is damaged.');
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + packed);
    let data;
    if (method === 0) data = raw;
    else if (method === 8) data = zlib.inflateRawSync(raw);
    else throw new Error(`The zip uses an unsupported compression for ${rel}.`);
    entries.push({ rel, data });
  }
  return entries.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
}

// Writes every entry under destDir. Returns the number of files written.
function extractZip(buf, destDir) {
  const entries = readZipEntries(buf);
  const root = path.resolve(destDir);
  fs.mkdirSync(root, { recursive: true });
  for (const entry of entries) {
    const full = path.resolve(root, ...entry.rel.split('/'));
    if (full !== root && !full.startsWith(root + path.sep)) throw new Error(`The zip has an unsafe path: ${entry.rel}`);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, entry.data);
  }
  return entries.length;
}

module.exports = { readZipEntries, extractZip };
