// Sinh bộ biểu tượng ứng dụng (PNG + ICO) cho app desktop — không cần thư viện ngoài.
// Cách dùng: node scripts/gen-icons.mjs
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'desktop', 'src-tauri', 'icons');
fs.mkdirSync(OUT, { recursive: true });

const crcTable = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const c = Buffer.alloc(4); c.writeUInt32BE(crc32(td), 0);
  return Buffer.concat([len, td, c]);
}
function encodePng(rgba, w, h) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---- Hình học (toạ độ chuẩn hoá 0..1) ----
function inRoundRect(x, y, x0, y0, x1, y1, r) {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = Math.max(x0 + r, Math.min(x, x1 - r));
  const cy = Math.max(y0 + r, Math.min(y, y1 - r));
  const dx = x - cx, dy = y - cy;
  return dx * dx + dy * dy <= r * r + 1e-9;
}
const lerp = (a, b, t) => a + (b - a) * t;
const mix = (c1, c2, t) => [lerp(c1[0], c2[0], t), lerp(c1[1], c2[1], t), lerp(c1[2], c2[2], t)];

function sampleColor(x, y) {
  // Nền: hình vuông bo góc, chuyển sắc xanh dương → tím
  const bg = inRoundRect(x, y, 0.035, 0.035, 0.965, 0.965, 0.215);
  // Thư mục: tab phía sau + thân trước
  const tab = inRoundRect(x, y, 0.175, 0.285, 0.47, 0.47, 0.05);
  const body = inRoundRect(x, y, 0.15, 0.39, 0.85, 0.765, 0.065);
  const front = inRoundRect(x, y, 0.15, 0.455, 0.85, 0.765, 0.065);
  if (front) {
    const g = Math.min(1, Math.max(0, (y - 0.455) / 0.31));
    let c = mix([253, 224, 71], [245, 158, 11], g);
    // dải sáng nhẹ ở mép trên
    if (Math.abs(y - 0.455) < 0.012 && x > 0.17 && x < 0.83) c = mix(c, [255, 247, 200], 0.55);
    return [...c, 1];
  }
  if (tab) {
    const g = Math.min(1, Math.max(0, (y - 0.285) / 0.185));
    return [...mix([251, 191, 36], [217, 140, 10], g), 1];
  }
  if (body) return [234, 160, 20, 1];
  if (bg) {
    const t = Math.min(1, Math.max(0, (x * 0.55 + y * 0.45 - 0.035) / 0.93));
    const c = mix([59, 130, 246], [79, 70, 229], t);
    // vệt sáng chéo nhẹ ở góc trên-trái
    const hl = Math.max(0, 1 - Math.hypot(x - 0.12, y - 0.08) / 0.75) * 0.16;
    return [...mix(c, [255, 255, 255], hl), 1];
  }
  return [0, 0, 0, 0];
}

function drawIcon(size) {
  const ss = 4; // 4x4 mẫu con mỗi pixel để khử răng cưa
  const buf = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const x = (px + (sx + 0.5) / ss) / size;
          const y = (py + (sy + 0.5) / ss) / size;
          const c = sampleColor(x, y);
          r += c[0] * c[3]; g += c[1] * c[3]; b += c[2] * c[3]; a += c[3];
        }
      }
      const n = ss * ss;
      const o = (py * size + px) * 4;
      if (a > 0) {
        buf[o] = Math.round(r / a); buf[o + 1] = Math.round(g / a); buf[o + 2] = Math.round(b / a);
      }
      buf[o + 3] = Math.round((a / n) * 255);
    }
  }
  return buf;
}

function makeIco(pngBySize) {
  const sizes = Object.keys(pngBySize).map(Number).sort((a, b) => a - b);
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(sizes.length, 4);
  const entries = [];
  let offset = 6 + 16 * sizes.length;
  for (const s of sizes) {
    const data = pngBySize[s];
    const e = Buffer.alloc(16);
    e[0] = s >= 256 ? 0 : s; e[1] = s >= 256 ? 0 : s; e[2] = 0; e[3] = 0;
    e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6);
    e.writeUInt32LE(data.length, 8); e.writeUInt32LE(offset, 12);
    entries.push(e);
    offset += data.length;
  }
  return Buffer.concat([header, ...entries, ...sizes.map((s) => pngBySize[s])]);
}

// ICNS (macOS): các khối ảnh PNG theo chuẩn Apple — đủ cho Retina và mọi kích thước phổ biến
function makeIcns(pngBySize) {
  const map = [
    ['icp4', 16], ['icp5', 32], ['icp6', 64], ['ic07', 128], ['ic08', 256], ['ic09', 512],
    ['ic11', 32], ['ic12', 64], ['ic13', 256], ['ic14', 512],
  ];
  const chunks = [];
  for (const [type, size] of map) {
    const data = pngBySize[size];
    if (!data) continue;
    const head = Buffer.alloc(8);
    head.write(type, 0, 4, 'ascii');
    head.writeUInt32BE(8 + data.length, 4);
    chunks.push(head, data);
  }
  const body = Buffer.concat(chunks);
  const header = Buffer.alloc(8);
  header.write('icns', 0, 4, 'ascii');
  header.writeUInt32BE(8 + body.length, 4);
  return Buffer.concat([header, body]);
}

const png = {};
for (const s of [16, 24, 32, 48, 64, 128, 256, 512]) png[s] = encodePng(drawIcon(s), s, s);

fs.writeFileSync(path.join(OUT, '32x32.png'), png[32]);
fs.writeFileSync(path.join(OUT, '128x128.png'), png[128]);
fs.writeFileSync(path.join(OUT, '128x128@2x.png'), png[256]);
fs.writeFileSync(path.join(OUT, 'icon.png'), png[512]);
fs.writeFileSync(path.join(OUT, 'icon.ico'), makeIco({ 16: png[16], 24: png[24], 32: png[32], 48: png[48], 64: png[64], 128: png[128], 256: png[256] }));
fs.writeFileSync(path.join(OUT, 'icon.icns'), makeIcns(png));
console.log('Đã tạo biểu tượng trong', path.relative(ROOT, OUT));
