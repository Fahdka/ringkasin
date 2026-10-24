// Generates the PWA icons (monochrome "R" monogram) as plain PNG files, with no dependencies
// besides node:zlib. Usage: node scripts/gen-icons.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const outDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const SUPERSAMPLE = 3;
const BACKGROUND = 0x18;
const FOREGROUND = 0xfa;

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = (crcTable[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function encodePng(size, rgb) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // color type: RGB
  const stride = size * 3 + 1;
  const raw = Buffer.alloc(stride * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * stride] = 0; // filter: none
    rgb.copy(raw, y * stride + 1, y * size * 3, (y + 1) * size * 3);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function distanceToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** Point test for the letter R in unit coordinates (stroke thickness 0.10). */
function insideR(x, y) {
  const stem = x >= 0.3 && x <= 0.4 && y >= 0.22 && y <= 0.78;
  const topBar = x >= 0.3 && x <= 0.6 && y >= 0.22 && y <= 0.32;
  const midBar = x >= 0.3 && x <= 0.6 && y >= 0.42 && y <= 0.52;
  const radius = Math.hypot(x - 0.6, y - 0.37);
  const bowl = x >= 0.6 && radius <= 0.15 && radius >= 0.05;
  const leg = distanceToSegment(x, y, 0.52, 0.5, 0.7, 0.78) <= 0.05;
  return stem || topBar || midBar || bowl || leg;
}

function render(size, scale) {
  const rgb = Buffer.alloc(size * size * 3);
  const samples = SUPERSAMPLE * SUPERSAMPLE;
  for (let py = 0; py < size; py += 1) {
    for (let px = 0; px < size; px += 1) {
      let hits = 0;
      for (let sy = 0; sy < SUPERSAMPLE; sy += 1) {
        for (let sx = 0; sx < SUPERSAMPLE; sx += 1) {
          const x = (px + (sx + 0.5) / SUPERSAMPLE) / size;
          const y = (py + (sy + 0.5) / SUPERSAMPLE) / size;
          // Re-center the glyph (its bounding box spans x 0.30-0.72) and apply scale.
          const u = (x - 0.5) / scale + 0.51;
          const v = (y - 0.5) / scale + 0.5;
          if (insideR(u, v)) hits += 1;
        }
      }
      const value = Math.round(BACKGROUND + ((FOREGROUND - BACKGROUND) * hits) / samples);
      const offset = (py * size + px) * 3;
      rgb[offset] = value;
      rgb[offset + 1] = value;
      rgb[offset + 2] = value;
    }
  }
  return rgb;
}

const targets = [
  { file: 'icon-192.png', size: 192, scale: 1.25 },
  { file: 'icon-512.png', size: 512, scale: 1.25 },
  // Maskable: glyph kept inside the central 80% safe zone.
  { file: 'icon-maskable-512.png', size: 512, scale: 1 },
];

mkdirSync(outDir, { recursive: true });
for (const { file, size, scale } of targets) {
  const png = encodePng(size, render(size, scale));
  writeFileSync(join(outDir, file), png);
  console.log(`${file}: ${size}x${size}, ${png.length} bytes`);
}

