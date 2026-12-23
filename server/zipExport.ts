import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ALLOWED_ROOT_FILES = [
  '.env.example',
  '.gitignore',
  'bun.lock',
  'index.html',
  'metadata.json',
  'package.json',
  'server.ts',
  'tsconfig.json',
  'vite.config.ts',
];

const ALLOWED_DIRS = ['src', 'server', 'supabase'];

const BLOCKED_SEGMENTS = new Set(['node_modules', '.git', '.data', 'dist']);

function makeCrc32Table(): Uint32Array {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
}

const CRC_TABLE = makeCrc32Table();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function isSafeRelativeFile(relPath: string): boolean {
  const parts = relPath.split('/');
  if (parts.some((p) => BLOCKED_SEGMENTS.has(p))) return false;
  const base = parts[parts.length - 1];
  if (base.startsWith('.env') && base !== '.env.example') return false;
  if (base.endsWith('.zip') || base.endsWith('.pem') || base.endsWith('.key')) return false;
  return true;
}

function collectFiles(rootDir: string): Array<{ abs: string; rel: string }> {
  const files: Array<{ abs: string; rel: string }> = [];

  for (const name of ALLOWED_ROOT_FILES) {
    const abs = path.join(rootDir, name);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile() && isSafeRelativeFile(name)) {
      files.push({ abs, rel: name });
    }
  }

  const walk = (dirRel: string) => {
    const dirAbs = path.join(rootDir, dirRel);
    if (!fs.existsSync(dirAbs) || !fs.statSync(dirAbs).isDirectory()) return;
    const entries = fs.readdirSync(dirAbs, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name)
    );
    for (const entry of entries) {
      if (BLOCKED_SEGMENTS.has(entry.name)) continue;
      const rel = `${dirRel}/${entry.name}`;
      if (entry.isDirectory()) {
        walk(rel);
      } else if (entry.isFile() && isSafeRelativeFile(rel)) {
        files.push({ abs: path.join(rootDir, rel), rel });
      }
    }
  };

  for (const dir of ALLOWED_DIRS) {
    walk(dir);
  }

  return files;
}

export function buildProjectZipBuffer(rootDir = process.cwd()): {
  buffer: Buffer;
  fileCount: number;
} {
  const files = collectFiles(rootDir);
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  // Valid DOS date/time (2026-12-18 12:00:00)
  const modTime = (12 << 11) | (0 << 5) | 0;
  const modDate = ((2026 - 1980) << 9) | (12 << 5) | 18;

  for (const file of files) {
    const data = fs.readFileSync(file.abs);
    const compressed = zlib.deflateRawSync(data, { level: 6 });
    const checksum = crc32(data);
    const nameBuf = Buffer.from(`relaypulse-crm/${file.rel}`, 'utf8');

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // local file header signature
    localHeader.writeUInt16LE(20, 4); // version needed to extract
    localHeader.writeUInt16LE(0x0800, 6); // general purpose bit flag (UTF-8)
    localHeader.writeUInt16LE(8, 8); // compression method (deflate)
    localHeader.writeUInt16LE(modTime, 10);
    localHeader.writeUInt16LE(modDate, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(data.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra field length

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // central dir signature
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed to extract
    centralHeader.writeUInt16LE(0x0800, 8); // flags (UTF-8)
    centralHeader.writeUInt16LE(8, 10); // method (deflate)
    centralHeader.writeUInt16LE(modTime, 12);
    centralHeader.writeUInt16LE(modDate, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(data.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra field length
    centralHeader.writeUInt16LE(0, 32); // file comment length
    centralHeader.writeUInt16LE(0, 34); // disk number start
    centralHeader.writeUInt16LE(0, 36); // internal file attrs
    centralHeader.writeUInt32LE(0, 38); // external file attrs
    centralHeader.writeUInt32LE(offset, 42); // relative offset of local header

    centralParts.push(centralHeader, nameBuf);

    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralSize = centralParts.reduce((sum, b) => sum + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // end of central dir signature
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return {
    buffer: Buffer.concat([...localParts, ...centralParts, eocd]),
    fileCount: files.length,
  };
}
