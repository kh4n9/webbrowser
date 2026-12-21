// Đóng gói máy chủ FileBox + giao diện web thành 1 tệp .exe độc lập (không cần cài Node.js)
// Cách dùng: node scripts/build-sea.mjs  (cần Node.js >= 24.3 có lệnh --build-sea)
// Kết quả: desktop/src-tauri/binaries/filebox-server.exe (được nhúng làm tài nguyên của app desktop)
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'desktop', 'src-tauri', 'binaries');
const OUT_FILE = path.join(OUT_DIR, process.platform === 'win32' ? 'filebox-server.exe' : 'filebox-server');
const CONFIG_FILE = path.join(OUT_DIR, 'sea-config.json');

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 24 || (major === 24 && minor < 3)) {
  console.error(`Cần Node.js >= 24.3 để dùng --build-sea (hiện tại: ${process.versions.node}).`);
  process.exit(1);
}

fs.mkdirSync(OUT_DIR, { recursive: true });
if (fs.existsSync(OUT_FILE)) fs.rmSync(OUT_FILE, { force: true });

const config = {
  main: path.join(ROOT, 'server.js'),
  output: OUT_FILE,
  disableExperimentalSEAWarning: true,
  assets: {
    'index.html': path.join(ROOT, 'public', 'index.html'),
    'style.css': path.join(ROOT, 'public', 'style.css'),
    'app.js': path.join(ROOT, 'public', 'app.js'),
  },
};
fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));

const res = spawnSync(process.execPath, [`--build-sea=${CONFIG_FILE}`], { stdio: 'inherit' });
fs.rmSync(CONFIG_FILE, { force: true });
if (res.status !== 0 || !fs.existsSync(OUT_FILE)) {
  console.error('Đóng gói máy chủ thất bại.');
  process.exit(res.status || 1);
}
// Trên Linux/macOS cần quyền thực thi để app desktop chạy được máy chủ đi kèm
if (process.platform !== 'win32') fs.chmodSync(OUT_FILE, 0o755);
const sizeMb = (fs.statSync(OUT_FILE).size / 1024 / 1024).toFixed(1);
console.log(`Đã tạo ${path.relative(ROOT, OUT_FILE)} (${sizeMb} MB)`);
