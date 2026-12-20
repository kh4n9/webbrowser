#!/usr/bin/env node
'use strict';

/*
 * FileBox — Web file manager không phụ thuộc thư viện ngoài.
 * Chạy: node server.js [--port 8080] [--root <thu-muc>] [--pass <mat-khau>] [--host 0.0.0.0] [--no-auth]
 */

const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const zlib = require('zlib');
const { Transform } = require('stream');
const { pipeline } = require('stream/promises');
const { spawnSync } = require('child_process');

const VERSION = '1.1.0';
const PUBLIC_DIR = path.join(__dirname, 'public');

// Bản đóng gói thành tệp .exe độc lập (Node SEA): giao diện web được nhúng sẵn trong tệp thực thi.
let SEA = null;
try {
  const sea = require('node:sea');
  if (sea && typeof sea.isSea === 'function' && sea.isSea()) SEA = sea;
} catch { /* không phải bản SEA — đọc giao diện từ thư mục public/ */ }

// Ứng dụng desktop (Rust/Tauri) truyền token riêng qua biến môi trường để cửa sổ ứng dụng
// tự đăng nhập mà không cần người dùng gõ mật khẩu. Máy khác trong LAN/Tailscale vẫn phải đăng nhập.
const APP_TOKEN = String(process.env.FM_APP_TOKEN || '');

// ---------------------------------------------------------------------------
// Tham số dòng lệnh
// ---------------------------------------------------------------------------
function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i];
    if (!raw.startsWith('--')) continue;
    let key = raw.slice(2);
    let val = true;
    const eq = key.indexOf('=');
    if (eq >= 0) {
      val = key.slice(eq + 1);
      key = key.slice(0, eq);
    } else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) {
      val = argv[++i];
    }
    out[key] = val;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));

if (args.help || args.h) {
  console.log(`
FileBox ${VERSION} — Web file manager

Cách dùng: node server.js [tùy chọn]

  --port <cổng>     Cổng lắng nghe (mặc định 8080, hoặc biến môi trường PORT)
  --host <địa-chỉ>  Địa chỉ lắng nghe (mặc định 0.0.0.0 — mọi giao diện mạng)
  --root <thư-mục>  Thư mục gốc được phép quản lý (mặc định: thư mục người dùng)
  --pass <mật-khẩu> Mật khẩu đăng nhập (hoặc biến môi trường FM_PASSWORD)
  --no-drives       (Windows) Không cho xem các ổ đĩa khác ngoài --root
  --no-auth         Tắt xác thực (chỉ dùng trong mạng thật sự tin cậy)
  --help            Hiển thị trợ giúp này

Trên Windows, mặc định FileBox cho phép duyệt tất cả ổ đĩa (C:, D:, E:…)
bên cạnh thư mục gốc. Dùng --no-drives nếu chỉ muốn giới hạn trong --root.
`);
  process.exit(0);
}

const PORT = Number(args.port || process.env.PORT || 8080);
const HOST = String(args.host || process.env.FM_HOST || '0.0.0.0');
const ROOT = path.resolve(String(args.root || process.env.FM_ROOT || os.homedir()));
if (!fs.existsSync(ROOT) || !fs.statSync(ROOT).isDirectory()) {
  console.error(`Lỗi: thư mục gốc không tồn tại hoặc không phải thư mục: ${ROOT}`);
  process.exit(1);
}
const realRoot = fs.realpathSync.native(ROOT);

// Cho phép duyệt các ổ đĩa khác trên Windows (mặc định bật; tắt bằng --no-drives)
const DRIVES_ENABLED = process.platform === 'win32' && !(args['no-drives'] === true || args['no-drives'] === 'true');

const AUTH_DISABLED = args['no-auth'] === true || args['no-auth'] === 'true' || args.auth === 'none';
let PASSWORD = String(args.pass || process.env.FM_PASSWORD || '');
let passwordGenerated = false;
if (!AUTH_DISABLED && !PASSWORD) {
  PASSWORD = crypto.randomBytes(6).toString('base64url');
  passwordGenerated = true;
}

// ---------------------------------------------------------------------------
// Tiện ích
// ---------------------------------------------------------------------------
function httpErr(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function mapFsError(e) {
  if (e && e.status) return e;
  switch (e && e.code) {
    case 'ENOENT': return httpErr(404, 'Không tìm thấy tệp hoặc thư mục');
    case 'EEXIST': return httpErr(409, 'Đã tồn tại mục cùng tên');
    case 'EACCES':
    case 'EPERM': return httpErr(403, 'Không có quyền truy cập');
    case 'ENOTEMPTY': return httpErr(409, 'Thư mục không trống');
    case 'EBUSY': return httpErr(423, 'Tệp đang được sử dụng bởi chương trình khác');
    case 'ENOSPC': return httpErr(507, 'Hết dung lượng lưu trữ');
    case 'EISDIR': return httpErr(400, 'Đây là thư mục');
    case 'ENOTDIR': return httpErr(400, 'Không phải thư mục');
    case 'EINVAL':
    case 'ENAMETOOLONG': return httpErr(400, 'Tên hoặc đường dẫn không hợp lệ');
    case 'EROFS': return httpErr(403, 'Ổ đĩa chỉ đọc');
    case 'EMFILE': return httpErr(503, 'Máy chủ đang quá tải, thử lại sau');
  }
  return e;
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    req.on('data', (c) => {
      if (done) return;
      size += c.length;
      if (size > limit) {
        done = true;
        reject(httpErr(413, 'Dữ liệu quá lớn'));
        req.resume();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => { if (!done) { done = true; resolve(Buffer.concat(chunks)); } });
    req.on('error', (e) => { if (!done) { done = true; reject(e); } });
  });
}

async function readJson(req, limit = 1024 * 1024) {
  const buf = await readBody(req, limit);
  if (!buf.length) return {};
  try {
    const o = JSON.parse(buf.toString('utf8'));
    return o && typeof o === 'object' ? o : {};
  } catch {
    throw httpErr(400, 'JSON không hợp lệ');
  }
}

// ---------------------------------------------------------------------------
// Đường dẫn ảo (luôn dùng '/' và luôn tương đối so với ROOT)
// ---------------------------------------------------------------------------
function isInside(root, abs) {
  const rel = path.relative(root, abs);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function normVpath(vp) {
  vp = String(vp == null ? '/' : vp).replace(/\\/g, '/');
  return '/' + vp.split('/').filter((p) => p && p !== '.').join('/');
}

function joinVpath(base, name) {
  const b = normVpath(base);
  return (b === '/' ? '' : b) + '/' + name;
}

// Đường dẫn ảo của ổ đĩa trên Windows: /@drive/C: , /@drive/D:/Users/...
// /@drives là trang tổng hợp liệt kê mọi ổ đĩa (thư mục ảo, không có trên đĩa).
const DRIVES_HOME = '/@drives';
const DRIVE_RE = /^\/@drive\/([A-Za-z]):(?:\/(.*))?$/;

function parseDriveVpath(vp) {
  const m = DRIVE_RE.exec(normVpath(vp));
  if (!m) return null;
  return { letter: m[1].toUpperCase(), rest: m[2] || '' };
}

function isDriveRootVpath(vp) {
  const d = parseDriveVpath(vp);
  return !!d && d.rest === '';
}

function listDrives() {
  const out = [];
  if (process.platform !== 'win32' || !DRIVES_ENABLED) return out;
  for (let c = 67; c <= 90; c++) { // C: .. Z:
    const letter = String.fromCharCode(c);
    const root = letter + ':\\';
    try {
      if (fs.statSync(root).isDirectory()) out.push({ letter, name: letter + ':', root, vpath: '/@drive/' + letter + ':' });
    } catch { /* ổ không tồn tại hoặc chưa sẵn sàng */ }
  }
  return out;
}

// Xác định "vùng" chứa đường dẫn ảo: thư mục gốc (home) hoặc một ổ đĩa
function mountOf(vp) {
  const d = parseDriveVpath(vp);
  if (d) {
    const baseAbs = d.letter + ':\\';
    let baseReal = baseAbs;
    try { baseReal = fs.realpathSync.native(baseAbs); } catch { /* giữ nguyên */ }
    return { baseAbs, baseReal, isDrive: true, letter: d.letter };
  }
  return { baseAbs: ROOT, baseReal: realRoot, isDrive: false, letter: null };
}

function realToVpath(real, mount) {
  if (mount && mount.isDrive) {
    const rel = path.relative(mount.baseReal, real);
    return '/@drive/' + mount.letter + ':' + (rel ? '/' + rel.split(path.sep).join('/') : '');
  }
  const rel = path.relative(realRoot, real);
  return '/' + rel.split(path.sep).join('/');
}

function parentVpath(vp) {
  const n = normVpath(vp);
  if (n === DRIVES_HOME) return '/';
  if (isDriveRootVpath(n)) return DRIVES_HOME;
  const i = n.lastIndexOf('/');
  return i <= 0 ? '/' : n.slice(0, i);
}

function baseNameVpath(vp) {
  const n = normVpath(vp);
  return n.slice(n.lastIndexOf('/') + 1);
}

function vpathToAbs(vp) {
  if (typeof vp !== 'string') throw httpErr(400, 'Đường dẫn không hợp lệ');
  if (vp.includes('\0')) throw httpErr(400, 'Đường dẫn không hợp lệ');
  vp = vp.replace(/\\/g, '/');

  // ---- Ổ đĩa Windows: /@drive/<K>:/... ----
  const dm = DRIVE_RE.exec(normVpath(vp));
  if (dm) {
    if (!DRIVES_ENABLED) throw httpErr(403, 'Truy cập ổ đĩa khác đang bị tắt');
    const letter = dm[1].toUpperCase();
    const baseAbs = letter + ':\\';
    let okDrive = false;
    try { okDrive = fs.statSync(baseAbs).isDirectory(); } catch { /* không có */ }
    if (!okDrive) throw httpErr(404, `Không tìm thấy ổ đĩa ${letter}:`);
    const parts = (dm[2] || '').split('/').filter((p) => p && p !== '.');
    if (parts.some((p) => p === '..')) throw httpErr(400, 'Đường dẫn không hợp lệ');
    for (const p of parts) {
      if (/[<>:"|?*\x00-\x1f]/.test(p)) throw httpErr(400, 'Đường dẫn chứa ký tự không hợp lệ');
    }
    const abs = path.join(baseAbs, ...parts);
    if (!isInside(baseAbs, abs)) throw httpErr(403, 'Truy cập bị từ chối');
    return abs;
  }

  // ---- Thư mục gốc (home) ----
  const parts = vp.split('/').filter((p) => p && p !== '.');
  if (parts.some((p) => p === '..')) throw httpErr(400, 'Đường dẫn không hợp lệ');
  if (process.platform === 'win32') {
    for (const p of parts) {
      if (/[<>:"|?*\x00-\x1f]/.test(p)) throw httpErr(400, 'Đường dẫn chứa ký tự không hợp lệ');
    }
  }
  const abs = path.join(ROOT, ...parts);
  if (!isInside(ROOT, abs)) throw httpErr(403, 'Truy cập bị từ chối');
  return abs;
}

async function resolveExisting(vp) {
  const abs = vpathToAbs(vp);
  const mount = mountOf(vp);
  let lst;
  try {
    lst = await fsp.lstat(abs);
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') throw httpErr(404, 'Không tìm thấy tệp hoặc thư mục');
    throw e;
  }
  let real;
  try {
    real = await fsp.realpath(abs);
  } catch (e) {
    if (lst.isSymbolicLink()) throw httpErr(400, 'Liên kết không hợp lệ (đích không tồn tại)');
    throw e;
  }
  if (!isInside(mount.baseReal, real)) throw httpErr(403, 'Truy cập bị từ chối (liên kết trỏ ra ngoài phạm vi cho phép)');
  let st;
  try { st = await fsp.stat(real); } catch { st = lst; }
  return { abs, real, lstat: lst, stat: st, vpath: normVpath(vp), baseReal: mount.baseReal, mount };
}

function validateName(name) {
  if (typeof name !== 'string') throw httpErr(400, 'Tên không hợp lệ');
  name = name.trim();
  if (!name || name === '.' || name === '..') throw httpErr(400, 'Tên không được để trống');
  if (/[\/\\\0]/.test(name)) throw httpErr(400, 'Tên không được chứa ký tự / hoặc \\');
  if (process.platform === 'win32') {
    if (/[<>:"|?*\x00-\x1f]/.test(name)) throw httpErr(400, 'Tên chứa ký tự không hợp lệ (< > : " | ? *)');
    if (/[. ]$/.test(name)) throw httpErr(400, 'Tên không được kết thúc bằng dấu chấm hoặc khoảng trắng');
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(name)) throw httpErr(400, 'Tên này được hệ thống bảo lưu');
  }
  if (Buffer.byteLength(name, 'utf8') > 255) throw httpErr(400, 'Tên quá dài (tối đa 255 byte)');
  return name;
}

function samePath(a, b) {
  const ra = path.resolve(a);
  const rb = path.resolve(b);
  return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
}

function asciiFallback(name) {
  return String(name).replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
}

function contentDisposition(type, name) {
  return `${type}; filename="${asciiFallback(name)}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

// ---------------------------------------------------------------------------
// Xác thực
// ---------------------------------------------------------------------------
const SESSION_COOKIE = 'fm_session';
const SESSION_TTL = 7 * 24 * 3600 * 1000;
const sessions = new Map(); // token -> { exp }
const loginAttempts = new Map(); // ip -> { count, until }
let lastPrune = Date.now();

function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function getSession(req) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (!token) return null;
  const s = sessions.get(token);
  if (!s) return null;
  if (s.exp < Date.now()) {
    sessions.delete(token);
    return null;
  }
  s.exp = Date.now() + SESSION_TTL;
  return token;
}

function isAuthed(req) {
  if (AUTH_DISABLED) return true;
  return !!getSession(req);
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function checkCsrf(req) {
  if (req.headers['x-fm'] !== '1') throw httpErr(403, 'Yêu cầu không hợp lệ (thiếu header X-FM)');
  const origin = req.headers.origin;
  if (origin) {
    let host = null;
    try { host = new URL(origin).host; } catch { /* ignore */ }
    if (!host || host !== req.headers.host) throw httpErr(403, 'Nguồn yêu cầu không hợp lệ');
  }
}

function sessionCookie(token, maxAgeSec) {
  return `${SESSION_COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSec}`;
}

// Tạo phiên đăng nhập mới và gắn cookie vào phản hồi
function issueSession(res, now) {
  now = now || Date.now();
  const token = crypto.randomBytes(32).toString('hex');
  sessions.set(token, { exp: now + SESSION_TTL });
  if (now - lastPrune > 3600 * 1000) {
    lastPrune = now;
    for (const [t, s] of sessions) if (s.exp < now) sessions.delete(t);
  }
  res.setHeader('Set-Cookie', sessionCookie(token, Math.floor(SESSION_TTL / 1000)));
}

async function handleLogin(req, res) {
  checkCsrf(req);
  if (AUTH_DISABLED) return sendJson(res, 200, { ok: true, authDisabled: true });
  const ip = req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (entry && entry.until > now) {
    throw httpErr(429, `Đăng nhập sai quá nhiều lần. Vui lòng thử lại sau ${Math.ceil((entry.until - now) / 1000)} giây`);
  }
  const body = await readJson(req, 64 * 1024);
  const pw = typeof body.password === 'string' ? body.password : '';
  if (!pw || !safeEqual(pw, PASSWORD)) {
    const cur = entry && entry.until <= now ? { count: 0, until: 0 } : (entry || { count: 0, until: 0 });
    cur.count += 1;
    if (cur.count >= 5) {
      cur.count = 0;
      cur.until = now + 60 * 1000;
    }
    loginAttempts.set(ip, cur);
    throw httpErr(401, 'Mật khẩu không đúng');
  }
  loginAttempts.delete(ip);
  issueSession(res, now);
  sendJson(res, 200, { ok: true });
}

function handleLogout(req, res) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (token) sessions.delete(token);
  res.setHeader('Set-Cookie', sessionCookie('', 0));
  sendJson(res, 200, { ok: true });
}

// ---------------------------------------------------------------------------
// MIME
// ---------------------------------------------------------------------------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.log': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8', '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp',
  '.bmp': 'image/bmp', '.ico': 'image/x-icon', '.avif': 'image/avif',
  '.pdf': 'application/pdf',
  '.mp4': 'video/mp4', '.m4v': 'video/x-m4v', '.webm': 'video/webm', '.ogv': 'video/ogg', '.mov': 'video/quicktime', '.mkv': 'video/x-matroska',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.flac': 'audio/flac', '.opus': 'audio/opus',
  '.zip': 'application/zip', '.gz': 'application/gzip', '.tar': 'application/x-tar', '.7z': 'application/x-7z-compressed', '.rar': 'application/vnd.rar',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.wasm': 'application/wasm',
};

const ACTIVE_EXTS = new Set(['.html', '.htm', '.xhtml', '.xht', '.xml', '.xsl', '.xslt']);

// ---------------------------------------------------------------------------
// API: liệt kê, thông tin, tìm kiếm, dung lượng
// ---------------------------------------------------------------------------
// Các tệp/thư mục hệ thống của Windows: ẩn mặc định cho gọn (hiện khi bật "Hiện tệp ẩn")
// (so sánh không phân biệt hoa thường — Windows không phân biệt hoa thường ở tên tệp)
const WINDOWS_HIDDEN_NAMES = new Set([
  '$recycle.bin', 'system volume information', 'config.msi', '$sysreset',
  'pagefile.sys', 'hiberfil.sys', 'swapfile.sys', 'dumpstack.log', 'dumpstack.log.tmp',
]);
function isWindowsHiddenName(name) {
  return process.platform === 'win32' && WINDOWS_HIDDEN_NAMES.has(name.toLowerCase());
}

async function handleDrivesListing(res) {
  const entries = [];
  for (const d of listDrives()) {
    let total = 0, free = 0, mtime = Date.now();
    try {
      const st = await fsp.stat(d.root);
      mtime = st.mtimeMs;
      const sf = await fsp.statfs(d.root);
      total = Number(sf.blocks) * Number(sf.bsize);
      free = Number(sf.bavail) * Number(sf.bsize);
    } catch { /* ổ chưa sẵn sàng (VD: ổ đĩa quang để trống) */ }
    entries.push({
      name: d.name, path: d.vpath, dir: true, size: 0, mtime,
      symlink: false, outside: false, hidden: false, drive: true, total, free,
    });
  }
  sendJson(res, 200, { path: DRIVES_HOME, parent: '/', entries, virtual: true });
}

async function handleList(url, res) {
  const vp = normVpath(url.searchParams.get('path') || '/');
  if (vp === DRIVES_HOME) return handleDrivesListing(res);
  const { real, stat, vpath, baseReal } = await resolveExisting(vp);
  if (!stat.isDirectory()) throw httpErr(400, 'Đường dẫn không phải thư mục');

  const entries = [];
  let dirents;
  try {
    dirents = await fsp.readdir(real, { withFileTypes: true });
  } catch (e) {
    throw mapFsError(e);
  }
  for (const d of dirents) {
    const full = path.join(real, d.name);
    let s;
    try { s = await fsp.stat(full); } catch { continue; }
    let symlink = d.isSymbolicLink();
    let outside = false;
    if (symlink) {
      try {
        const target = await fsp.realpath(full);
        if (!isInside(baseReal, target)) outside = true;
      } catch { outside = true; }
    }
    entries.push({
      name: d.name,
      path: joinVpath(vpath, d.name),
      dir: s.isDirectory(),
      size: s.isDirectory() ? 0 : s.size,
      mtime: s.mtimeMs,
      symlink,
      outside,
      hidden: d.name.startsWith('.') || isWindowsHiddenName(d.name),
    });
  }
  sendJson(res, 200, { path: vpath, parent: vpath === '/' ? null : parentVpath(vpath), entries });
}

async function handleStat(url, res) {
  const vp = normVpath(url.searchParams.get('path') || '/');
  if (vp === DRIVES_HOME) {
    return sendJson(res, 200, {
      name: 'Máy tính', path: DRIVES_HOME, dir: true, file: false, symlink: false, target: null,
      targetOutside: false, size: 0, mtime: Date.now(), ctime: 0, mode: '', readOnly: true, platform: process.platform,
    });
  }
  const r = await resolveExisting(vp);
  let target = null;
  let targetOutside = false;
  if (r.lstat.isSymbolicLink()) {
    try {
      const t = await fsp.realpath(r.abs);
      targetOutside = !isInside(r.baseReal, t);
      target = targetOutside ? t : realToVpath(t, r.mount);
    } catch { target = null; }
  }
  const st = r.stat;
  sendJson(res, 200, {
    name: r.vpath === '/' ? (path.basename(ROOT) || ROOT) : (isDriveRootVpath(r.vpath) ? 'Ổ đĩa ' + baseNameVpath(r.vpath) : baseNameVpath(r.vpath)),
    path: r.vpath,
    dir: st.isDirectory(),
    file: st.isFile(),
    symlink: r.lstat.isSymbolicLink(),
    target,
    targetOutside,
    size: st.size,
    mtime: st.mtimeMs,
    ctime: st.birthtimeMs || st.ctimeMs,
    mode: (st.mode & 0o7777).toString(8).padStart(4, '0'),
    readOnly: false,
    platform: process.platform,
  });
}

async function handlePlaces(req, res) {
  const candidates = [
    ['Máy chủ', '/'],
    ['Màn hình nền', '/Desktop'],
    ['Tài liệu', '/Documents'],
    ['Tải xuống', '/Downloads'],
    ['Hình ảnh', '/Pictures'],
    ['Âm nhạc', '/Music'],
    ['Video', '/Videos'],
  ];
  const places = [];
  for (const [label, vp] of candidates) {
    if (vp === '/') { places.push({ label, path: '/' }); continue; }
    try {
      const abs = path.join(ROOT, vp.slice(1));
      const st = await fsp.stat(abs);
      if (!st.isDirectory()) continue;
      const rp = await fsp.realpath(abs);
      if (isInside(realRoot, rp)) places.push({ label, path: vp });
    } catch { /* bỏ qua */ }
  }
  const drives = listDrives().map((d) => ({ name: d.name, label: 'Ổ đĩa ' + d.name, path: d.vpath }));
  sendJson(res, 200, {
    places,
    drives,
    drivesEnabled: DRIVES_ENABLED,
    drivesHome: DRIVES_HOME,
    rootName: path.basename(ROOT) || ROOT,
    rootPath: '/',
    platform: process.platform,
    version: VERSION,
  });
}

async function handleStorage(url, res) {
  let target = realRoot;
  try {
    const vp = normVpath(url.searchParams.get('path') || '/');
    const { real } = await resolveExisting(vp);
    target = real;
  } catch { /* dùng gốc */ }
  try {
    const s = await fsp.statfs(target);
    const total = Number(s.blocks) * Number(s.bsize);
    const free = Number(s.bavail) * Number(s.bsize);
    sendJson(res, 200, { total, free, used: Math.max(0, total - free), root: ROOT });
  } catch {
    sendJson(res, 200, { total: 0, free: 0, used: 0, root: ROOT });
  }
}

async function handleSearch(url, res) {
  const baseVp = normVpath(url.searchParams.get('path') || '/');
  const q = String(url.searchParams.get('q') || '').trim().toLowerCase();
  if (!q) return sendJson(res, 200, { query: '', base: baseVp, results: [], truncated: false });
  const { real: base, baseReal } = await resolveExisting(baseVp);
  const results = [];
  const LIMIT = 300;
  const SKIP = new Set(['node_modules', '.git', '$RECYCLE.BIN', 'System Volume Information']);
  const deadline = Date.now() + 8000;
  let truncated = false;
  let visited = 0;

  async function walk(dirAbs, dirVp, depth) {
    if (results.length >= LIMIT || Date.now() > deadline || depth > 14) { truncated = true; return; }
    let list;
    try { list = await fsp.readdir(dirAbs, { withFileTypes: true }); } catch { return; }
    for (const d of list) {
      if (results.length >= LIMIT || Date.now() > deadline) { truncated = true; return; }
      if (++visited > 60000) { truncated = true; return; }
      const vp = joinVpath(dirVp, d.name);
      if (d.name.toLowerCase().includes(q)) {
        let s;
        try { s = await fsp.stat(path.join(dirAbs, d.name)); } catch { continue; }
        results.push({
          name: d.name, path: vp, parent: dirVp, dir: s.isDirectory(),
          size: s.isDirectory() ? 0 : s.size, mtime: s.mtimeMs,
        });
      }
      if (d.isDirectory() && !d.isSymbolicLink() && !SKIP.has(d.name) && !d.name.startsWith('.')) {
        const sub = path.join(dirAbs, d.name);
        try {
          const rp = await fsp.realpath(sub);
          if (isInside(baseReal, rp)) await walk(rp, vp, depth + 1);
        } catch { /* bỏ qua */ }
      }
    }
  }
  await walk(base, baseVp, 0);
  sendJson(res, 200, { query: q, base: baseVp, results, truncated });
}

// ---------------------------------------------------------------------------
// API: đọc tệp (raw / download / text)
// ---------------------------------------------------------------------------
async function serveFile(req, res, r, { download }) {
  const st = r.stat;
  if (st.isDirectory()) throw httpErr(400, 'Không thể tải xuống thư mục');
  const name = baseNameVpath(r.vpath);
  const ext = path.extname(name).toLowerCase();
  let type = MIME[ext] || 'application/octet-stream';
  const etag = `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
  const headers = {
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, no-cache',
    'ETag': etag,
    'Last-Modified': st.mtime.toUTCString(),
  };
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, headers);
    return res.end();
  }
  if (download) {
    type = MIME[ext] && (ext === '.zip' || ext === '.pdf' || ext === '.png' || ext === '.jpg' || ext === '.jpeg' || ext === '.gif' || ext === '.webp' || ext === '.mp4' || ext === '.mp3' || ext === '.txt' || ext === '.csv') ? type : 'application/octet-stream';
    // Với download, luôn dùng application/octet-stream để trình duyệt tải về thay vì mở
    type = 'application/octet-stream';
    headers['Content-Disposition'] = contentDisposition('attachment', name);
  } else {
    if (ACTIVE_EXTS.has(ext)) type = 'text/plain; charset=utf-8';
    if (ext === '.svg') {
      headers['Content-Security-Policy'] = "default-src 'none'; style-src 'unsafe-inline'";
    }
    headers['Content-Disposition'] = contentDisposition('inline', name);
  }
  headers['Content-Type'] = type;

  const range = req.headers.range;
  if (range && st.size > 0) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (m && (m[1] !== '' || m[2] !== '')) {
      let start, end;
      if (m[1] === '') {
        const suffix = parseInt(m[2], 10);
        start = Math.max(0, st.size - suffix);
        end = st.size - 1;
      } else {
        start = parseInt(m[1], 10);
        end = m[2] !== '' ? Math.min(parseInt(m[2], 10), st.size - 1) : st.size - 1;
      }
      if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= st.size) {
        res.writeHead(416, { 'Content-Range': `bytes */${st.size}` });
        return res.end();
      }
      headers['Content-Range'] = `bytes ${start}-${end}/${st.size}`;
      headers['Content-Length'] = end - start + 1;
      res.writeHead(206, headers);
      if (req.method === 'HEAD') return res.end();
      try {
        await pipeline(fs.createReadStream(r.real, { start, end }), res);
      } catch { /* client hủy */ }
      return;
    }
  }
  headers['Content-Length'] = st.size;
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  try {
    await pipeline(fs.createReadStream(r.real), res);
  } catch { /* client hủy */ }
}

async function handleText(url, res) {
  const vp = normVpath(url.searchParams.get('path') || '/');
  const r = await resolveExisting(vp);
  if (!r.stat.isFile()) throw httpErr(400, 'Không phải tệp');
  const MAX = 1024 * 1024;
  const size = r.stat.size;
  const len = Math.min(size, MAX);
  const fh = await fsp.open(r.real, 'r');
  let buf;
  try {
    buf = Buffer.alloc(len);
    if (len > 0) await fh.read(buf, 0, len, 0);
  } finally {
    await fh.close();
  }
  // Phát hiện tệp nhị phân (có byte NUL trong 8KB đầu)
  const probe = buf.subarray(0, Math.min(buf.length, 8192));
  if (probe.includes(0)) {
    return sendJson(res, 200, { binary: true, size, truncated: false });
  }
  let text, encoding = 'utf-8';
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    encoding = 'latin1';
    text = buf.toString('latin1');
  }
  sendJson(res, 200, { binary: false, text, encoding, size, truncated: size > len });
}

// ---------------------------------------------------------------------------
// API: tải lên
// ---------------------------------------------------------------------------
async function handleUpload(req, res, url) {
  const dirVp = normVpath(url.searchParams.get('dir') || '/');
  const name = validateName(url.searchParams.get('name'));
  const overwrite = url.searchParams.get('overwrite') === '1';
  const dir = await resolveExisting(dirVp);
  if (!dir.stat.isDirectory()) throw httpErr(400, 'Thư mục đích không hợp lệ');
  const dst = path.join(dir.real, name);
  if (!isInside(dir.baseReal, dst)) throw httpErr(403, 'Truy cập bị từ chối');

  let exists = false;
  try { await fsp.lstat(dst); exists = true; } catch { /* chưa tồn tại */ }
  if (exists && !overwrite) {
    req.resume();
    throw httpErr(409, `Tệp "${name}" đã tồn tại`);
  }
  if (exists) {
    const est = await fsp.lstat(dst);
    if (est.isDirectory()) { req.resume(); throw httpErr(409, 'Đã tồn tại thư mục cùng tên'); }
  }

  const tmp = path.join(dir.real, `.fm-upload-${crypto.randomBytes(6).toString('hex')}.part`);
  const out = fs.createWriteStream(tmp, { flags: 'wx' });
  let bytes = 0;
  req.on('data', (c) => { bytes += c.length; });
  try {
    await pipeline(req, out);
  } catch (e) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw httpErr(400, 'Tải lên bị gián đoạn');
  }
  try {
    await fsp.rename(tmp, dst);
  } catch (e) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw e;
  }
  sendJson(res, 200, { ok: true, path: joinVpath(dirVp, name), name, size: bytes });
}

// ---------------------------------------------------------------------------
// API: thao tác thư mục / tệp
// ---------------------------------------------------------------------------
async function handleMkdir(req, res) {
  const body = await readJson(req);
  const name = validateName(body.name);
  const dirVp = normVpath(body.dir || '/');
  const dir = await resolveExisting(dirVp);
  if (!dir.stat.isDirectory()) throw httpErr(400, 'Thư mục đích không hợp lệ');
  const dst = path.join(dir.real, name);
  if (!isInside(dir.baseReal, dst)) throw httpErr(403, 'Truy cập bị từ chối');
  try {
    await fsp.mkdir(dst);
  } catch (e) {
    if (e.code === 'EEXIST') throw httpErr(409, `"${name}" đã tồn tại`);
    throw e;
  }
  sendJson(res, 200, { ok: true, path: joinVpath(dirVp, name) });
}

async function handleNewFile(req, res) {
  const body = await readJson(req);
  const name = validateName(body.name);
  const dirVp = normVpath(body.dir || '/');
  const dir = await resolveExisting(dirVp);
  if (!dir.stat.isDirectory()) throw httpErr(400, 'Thư mục đích không hợp lệ');
  const dst = path.join(dir.real, name);
  if (!isInside(dir.baseReal, dst)) throw httpErr(403, 'Truy cập bị từ chối');
  try {
    await fsp.writeFile(dst, '', { flag: 'wx' });
  } catch (e) {
    if (e.code === 'EEXIST') throw httpErr(409, `"${name}" đã tồn tại`);
    throw e;
  }
  sendJson(res, 200, { ok: true, path: joinVpath(dirVp, name) });
}

async function handleRename(req, res) {
  const body = await readJson(req);
  const vp = normVpath(body.path || '');
  if (vp === '/' || vp === DRIVES_HOME) throw httpErr(400, 'Không thể đổi tên thư mục gốc');
  if (isDriveRootVpath(vp)) throw httpErr(400, 'Không thể đổi tên ổ đĩa');
  const newName = validateName(body.name);
  const src = await resolveExisting(vp);
  const parentDir = path.dirname(src.abs);
  // Đảm bảo thư mục cha thật sự nằm trong cùng phạm vi (thư mục gốc hoặc ổ đĩa chứa nó)
  const parentReal = await fsp.realpath(parentDir);
  if (!isInside(src.baseReal, parentReal)) throw httpErr(403, 'Truy cập bị từ chối');
  const dst = path.join(parentReal, newName);
  if (!isInside(src.baseReal, dst)) throw httpErr(403, 'Truy cập bị từ chối');
  const oldName = path.basename(src.abs);
  if (oldName === newName) return sendJson(res, 200, { ok: true, path: vp });
  if (!samePath(src.abs, dst)) {
    let exists = false;
    try { await fsp.lstat(dst); exists = true; } catch { /* ok */ }
    if (exists) throw httpErr(409, `"${newName}" đã tồn tại trong thư mục này`);
  }
  try {
    await fsp.rename(src.abs, dst);
  } catch (e) {
    if (e.code === 'EEXIST' || e.code === 'EPERM') throw httpErr(409, `"${newName}" đã tồn tại trong thư mục này`);
    throw e;
  }
  sendJson(res, 200, { ok: true, path: joinVpath(parentVpath(vp), newName) });
}

async function removeLinkOrFile(abs, lst) {
  if (lst.isSymbolicLink() || !lst.isDirectory()) {
    try {
      await fsp.unlink(abs);
    } catch (e) {
      if (e.code === 'EPERM' || e.code === 'EISDIR') await fsp.rmdir(abs);
      else throw e;
    }
  } else {
    await fsp.rm(abs, { recursive: true });
  }
}

// ---------------------------------------------------------------------------
// API: Thùng rác (xóa tạm, khôi phục được) + xóa vĩnh viễn
// Mỗi vùng (thư mục gốc home hoặc từng ổ đĩa) có thùng rác riêng: <gốc vùng>/.filebox-trash/<lô>/
// ---------------------------------------------------------------------------
const TRASH_NAME = '.filebox-trash';
const BATCH_ID_RE = /^[a-z0-9-]{1,40}$/;

function hideWindowsPath(p) {
  if (process.platform !== 'win32') return;
  try { spawnSync('attrib', ['+h', p], { stdio: 'ignore', windowsHide: true, timeout: 3000 }); } catch { /* bỏ qua */ }
}

function mountsForTrash() {
  const out = [{ key: 'home', label: 'Máy chủ', baseReal: realRoot, isDrive: false }];
  if (DRIVES_ENABLED) {
    for (const d of listDrives()) {
      let baseReal = d.root;
      try { baseReal = fs.realpathSync.native(d.root); } catch { /* giữ nguyên */ }
      out.push({ key: d.letter, label: 'Ổ đĩa ' + d.name, baseReal, isDrive: true });
    }
  }
  return out;
}

function trashMountByKey(key) {
  if (key === 'home') return { key: 'home', label: 'Máy chủ', baseReal: realRoot, isDrive: false };
  if (!DRIVES_ENABLED || !/^[A-Z]$/.test(key)) return null;
  const root = key + ':\\';
  try {
    if (!fs.statSync(root).isDirectory()) return null;
    return { key, label: 'Ổ đĩa ' + key + ':', baseReal: fs.realpathSync.native(root), isDrive: true };
  } catch { return null; }
}

async function ensureTrashRoot(baseReal) {
  const trashDir = path.join(baseReal, TRASH_NAME);
  let exists = false;
  try {
    const st = await fsp.lstat(trashDir);
    if (!st.isDirectory()) throw httpErr(500, 'Có tệp trùng tên với thư mục thùng rác');
    exists = true;
  } catch (e) {
    if (e.status) throw e;
  }
  if (!exists) {
    try {
      await fsp.mkdir(trashDir);
    } catch (e) {
      if (e.code !== 'EEXIST') {
        throw httpErr(403, 'Không thể tạo thùng rác tại ' + baseReal + ' (thiếu quyền ghi). Hãy chọn “Xóa vĩnh viễn”.');
      }
    }
    hideWindowsPath(trashDir);
  }
  const rp = await fsp.realpath(trashDir);
  if (!isInside(baseReal, rp)) throw httpErr(403, 'Truy cập bị từ chối');
  return rp;
}

function parseTrashId(id) {
  if (typeof id !== 'string') return null;
  const a = id.indexOf('|');
  if (a < 0) return null;
  const b = id.indexOf('|', a + 1);
  if (b < 0) return null;
  const mountKey = id.slice(0, a);
  const batchId = id.slice(a + 1, b);
  const trashedName = id.slice(b + 1);
  if (!/^(home|[A-Z])$/.test(mountKey) || !BATCH_ID_RE.test(batchId)) return null;
  if (!trashedName || trashedName === '.' || trashedName === '..' || /[\/\\\0]/.test(trashedName)) return null;
  return { mountKey, batchId, trashedName };
}

async function loadTrashMeta(mount, batchId) {
  if (!BATCH_ID_RE.test(batchId)) return null;
  const bdir = path.join(mount.baseReal, TRASH_NAME, batchId);
  try {
    const meta = JSON.parse(await fsp.readFile(path.join(bdir, 'meta.json'), 'utf8'));
    if (!meta || !Array.isArray(meta.items)) return null;
    return { bdir, meta };
  } catch { return null; }
}

async function saveTrashMeta(bdir, meta) {
  if (!meta.items || !meta.items.length) {
    await fsp.rm(bdir, { recursive: true, force: true }).catch(() => {});
    return;
  }
  await fsp.writeFile(path.join(bdir, 'meta.json'), JSON.stringify(meta)).catch(() => {});
}

async function moveWithExdevFallback(src, dst) {
  try {
    await fsp.rename(src, dst);
  } catch (e) {
    if (e.code === 'EXDEV') {
      await fsp.cp(src, dst, { recursive: true, force: true, preserveTimestamps: true, verbatimSymlinks: true });
      await fsp.rm(src, { recursive: true, force: true });
    } else {
      throw e;
    }
  }
}

async function handleDelete(req, res) {
  const body = await readJson(req);
  const paths = Array.isArray(body.paths) ? body.paths : [];
  const permanent = body.permanent === true;
  if (!paths.length) throw httpErr(400, 'Chưa chọn mục nào');
  const results = [];
  const batches = new Map(); // key -> { mount, batchId, dir, items }
  const now = Date.now();
  for (const raw of paths) {
    const vp = normVpath(raw);
    try {
      if (vp === '/' || vp === DRIVES_HOME) throw httpErr(400, 'Không thể xóa thư mục gốc');
      const abs = vpathToAbs(vp);
      const mount = mountOf(vp);
      const firstSeg = path.relative(mount.baseAbs, abs).split(path.sep)[0];
      if (firstSeg.toLowerCase() === TRASH_NAME) {
        throw httpErr(400, 'Không thể xóa trực tiếp Thùng rác — hãy dùng chức năng “Dọn sạch thùng rác”');
      }
      const lst = await fsp.lstat(abs);
      let srcAbs = abs;
      let wasDir = false;
      if (!lst.isSymbolicLink()) {
        const r = await resolveExisting(vp);
        if (samePath(r.real, r.baseReal)) throw httpErr(400, 'Không thể xóa thư mục gốc hoặc ổ đĩa');
        srcAbs = r.real;
        wasDir = r.stat.isDirectory();
      }
      if (permanent) {
        if (lst.isSymbolicLink()) await removeLinkOrFile(abs, lst);
        else await fsp.rm(srcAbs, { recursive: true });
        results.push({ path: vp, ok: true, permanent: true });
        continue;
      }
      // Chuyển vào thùng rác của vùng chứa mục này (home hoặc ổ đĩa)
      const key = mount.isDrive ? mount.letter : 'home';
      let batch = batches.get(key);
      if (!batch) {
        const trashRoot = await ensureTrashRoot(mount.baseReal);
        const batchId = now.toString(36) + '-' + crypto.randomBytes(3).toString('hex');
        const dir = path.join(trashRoot, batchId);
        await fsp.mkdir(path.join(dir, 'items'), { recursive: true });
        batch = { key, mount, batchId, dir, items: [] };
        batches.set(key, batch);
      }
      const name = baseNameVpath(vp);
      let trashedName = name;
      let n = 1;
      while (batch.items.some((it) => it.trashedName === trashedName)) { trashedName = n + '_' + name; n++; }
      const dst = path.join(batch.dir, 'items', trashedName);
      try {
        await fsp.rename(srcAbs, dst);
      } catch (e) {
        if (e.code === 'EXDEV') {
          await moveWithExdevFallback(srcAbs, dst);
        } else if ((e.code === 'EPERM' || e.code === 'EACCES' || e.code === 'EBUSY') && !wasDir) {
          // Tệp vừa được ghi xong có thể bị giữ trong giây lát — thử lại một lần
          await new Promise((r) => setTimeout(r, 150));
          await fsp.rename(srcAbs, dst);
        } else {
          throw e;
        }
      }
      batch.items.push({ id: batch.batchId + '/' + trashedName, trashedName, name, originalPath: vp, wasDir });
      results.push({ path: vp, ok: true, trashId: key + '|' + batch.batchId + '|' + trashedName });
    } catch (e) {
      const m = mapFsError(e);
      results.push({ path: vp, ok: false, error: m.message });
    }
  }
  // Ghi lại thông tin từng lô vào meta.json
  for (const batch of batches.values()) {
    if (!batch.items.length) { await fsp.rm(batch.dir, { recursive: true, force: true }).catch(() => {}); continue; }
    const meta = {
      id: batch.batchId, createdAt: now, mount: batch.key,
      mountLabel: batch.mount.isDrive ? 'Ổ đĩa ' + batch.key + ':' : 'Máy chủ',
      items: batch.items,
    };
    try { await fsp.writeFile(path.join(batch.dir, 'meta.json'), JSON.stringify(meta)); }
    catch (e) { console.error('[trash] không ghi được meta:', e.message); }
  }
  const failed = results.filter((x) => !x.ok);
  sendJson(res, failed.length && failed.length === results.length ? 400 : 200, {
    ok: failed.length === 0, results, error: failed.length ? failed[0].error : undefined,
  });
}

async function handleTrashList(req, res) {
  const items = [];
  for (const m of mountsForTrash()) {
    const trashDir = path.join(m.baseReal, TRASH_NAME);
    let dirents;
    try { dirents = await fsp.readdir(trashDir, { withFileTypes: true }); } catch { continue; }
    for (const d of dirents) {
      if (!d.isDirectory() || !BATCH_ID_RE.test(d.name)) continue;
      const loaded = await loadTrashMeta(m, d.name);
      if (!loaded) continue;
      for (const it of loaded.meta.items) {
        if (!it || typeof it.trashedName !== 'string' || it.trashedName === '.' || it.trashedName === '..' || /[\/\\\0]/.test(it.trashedName)) continue;
        const abs = path.join(loaded.bdir, 'items', it.trashedName);
        let st;
        try { st = await fsp.lstat(abs); } catch { continue; }
        let isDir = !!it.wasDir;
        let size = 0;
        if (!st.isSymbolicLink()) {
          try { const s = await fsp.stat(abs); isDir = s.isDirectory(); size = s.isDirectory() ? 0 : s.size; } catch { /* bỏ qua */ }
        }
        items.push({
          id: m.key + '|' + d.name + '|' + it.trashedName,
          name: it.name || it.trashedName,
          originalPath: it.originalPath || '/',
          dir: isDir,
          size,
          deletedAt: loaded.meta.createdAt || 0,
          mount: m.key,
          mountLabel: m.label,
        });
      }
    }
  }
  items.sort((a, b) => (b.deletedAt - a.deletedAt) || a.name.localeCompare(b.name, 'vi'));
  sendJson(res, 200, { items, total: items.length });
}

async function handleRestore(req, res) {
  const body = await readJson(req);
  const ids = Array.isArray(body.ids) ? body.ids : [];
  const overwrite = body.overwrite === true;
  if (!ids.length) throw httpErr(400, 'Chưa chọn mục nào');
  const results = [];
  for (const id of ids) {
    try {
      const p = parseTrashId(id);
      if (!p) throw httpErr(400, 'Mã mục trong thùng rác không hợp lệ');
      const mount = trashMountByKey(p.mountKey);
      if (!mount) throw httpErr(404, 'Không tìm thấy ổ đĩa của mục này');
      const loaded = await loadTrashMeta(mount, p.batchId);
      if (!loaded) throw httpErr(404, 'Không tìm thấy mục trong thùng rác');
      const { bdir, meta } = loaded;
      const idx = meta.items.findIndex((x) => x.trashedName === p.trashedName);
      if (idx < 0) throw httpErr(404, 'Không tìm thấy mục trong thùng rác (có thể đã được khôi phục trước đó)');
      const item = meta.items[idx];
      const src = path.join(bdir, 'items', p.trashedName);
      try { await fsp.lstat(src); } catch { throw httpErr(404, 'Tệp trong thùng rác không còn tồn tại'); }
      const orig = normVpath(item.originalPath || '');
      if (orig === '/' || orig === DRIVES_HOME || isDriveRootVpath(orig)) throw httpErr(400, 'Vị trí ban đầu không hợp lệ');
      const origMount = mountOf(orig);
      const origMountKey = origMount.isDrive ? origMount.letter : 'home';
      if (origMountKey !== p.mountKey) throw httpErr(400, 'Mục này chỉ khôi phục được về đúng ổ đĩa / thư mục ban đầu');
      // Tạo lại thư mục cha nếu nó đã bị xóa
      const parentAbs = vpathToAbs(parentVpath(orig));
      try { await fsp.mkdir(parentAbs, { recursive: true }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
      const parentReal = await fsp.realpath(parentAbs);
      if (!isInside(mount.baseReal, parentReal)) throw httpErr(403, 'Truy cập bị từ chối');
      const dstName = baseNameVpath(orig);
      const dst = path.join(parentReal, dstName);
      let exists = false;
      try { await fsp.lstat(dst); exists = true; } catch { /* chưa có */ }
      if (exists && !overwrite) throw httpErr(409, `"${dstName}" đã tồn tại ở vị trí cũ. Hãy xóa hoặc đổi tên mục đó trước khi khôi phục.`);
      if (exists) { const dl = await fsp.lstat(dst); await removeLinkOrFile(dst, dl); }
      await moveWithExdevFallback(src, dst);
      meta.items.splice(idx, 1);
      await saveTrashMeta(bdir, meta);
      results.push({ id, ok: true, path: orig, name: dstName });
    } catch (e) {
      const m = mapFsError(e);
      results.push({ id, ok: false, error: m.message, conflict: m.status === 409 });
    }
  }
  const failed = results.filter((x) => !x.ok);
  const allConflict = failed.length > 0 && failed.every((f) => f.conflict);
  sendJson(res, failed.length && failed.length === results.length ? (allConflict ? 409 : 400) : 200, {
    ok: failed.length === 0, results, error: failed.length ? failed[0].error : undefined,
    conflicts: failed.filter((f) => f.conflict).map((f) => f.id),
  });
}

async function handleTrashEmpty(req, res) {
  const body = await readJson(req);
  const ids = Array.isArray(body.ids) ? body.ids : null;
  let removed = 0;
  const errors = [];
  if (ids && ids.length) {
    for (const id of ids) {
      try {
        const p = parseTrashId(id);
        if (!p) throw httpErr(400, 'Mã mục trong thùng rác không hợp lệ');
        const mount = trashMountByKey(p.mountKey);
        if (!mount) throw httpErr(404, 'Không tìm thấy ổ đĩa của mục này');
        const loaded = await loadTrashMeta(mount, p.batchId);
        if (!loaded) throw httpErr(404, 'Không tìm thấy mục trong thùng rác');
        const { bdir, meta } = loaded;
        const idx = meta.items.findIndex((x) => x.trashedName === p.trashedName);
        if (idx < 0) throw httpErr(404, 'Không tìm thấy mục trong thùng rác');
        const src = path.join(bdir, 'items', p.trashedName);
        try { const lst = await fsp.lstat(src); await removeLinkOrFile(src, lst); } catch (e) { if (e.code !== 'ENOENT') throw e; }
        meta.items.splice(idx, 1);
        await saveTrashMeta(bdir, meta);
        removed++;
      } catch (e) {
        errors.push({ id, error: mapFsError(e).message });
      }
    }
  } else {
    for (const m of mountsForTrash()) {
      const trashDir = path.join(m.baseReal, TRASH_NAME);
      let dirents;
      try { dirents = await fsp.readdir(trashDir, { withFileTypes: true }); } catch { continue; }
      for (const d of dirents) {
        const bdir = path.join(trashDir, d.name);
        try {
          if (d.isDirectory()) {
            const loaded = await loadTrashMeta(m, d.name);
            if (loaded) removed += loaded.meta.items.length;
          }
          await fsp.rm(bdir, { recursive: true, force: true });
        } catch (e) {
          errors.push({ path: d.name, error: mapFsError(e).message });
        }
      }
    }
  }
  sendJson(res, 200, { ok: errors.length === 0, removed, errors, error: errors.length ? errors[0].error : undefined });
}

// ---------------------------------------------------------------------------
// API: sửa nội dung tệp văn bản
// ---------------------------------------------------------------------------
async function handleWrite(req, res) {
  const body = await readJson(req, 16 * 1024 * 1024);
  const vp = normVpath(body.path || '');
  if (typeof body.content !== 'string') throw httpErr(400, 'Nội dung không hợp lệ');
  const r = await resolveExisting(vp);
  if (!r.stat.isFile()) throw httpErr(400, 'Chỉ sửa được tệp');
  const buf = Buffer.from(body.content, 'utf8');
  const MAX = 2 * 1024 * 1024;
  if (buf.length > MAX) throw httpErr(413, 'Tệp quá lớn để sửa trực tiếp (tối đa 2 MB)');
  if (body.expectedMtime != null && Math.abs(r.stat.mtimeMs - Number(body.expectedMtime)) > 2) {
    throw httpErr(409, 'Tệp đã bị thay đổi bởi chương trình khác kể từ lúc mở');
  }
  await fsp.writeFile(r.real, buf);
  const st = await fsp.stat(r.real);
  sendJson(res, 200, { ok: true, path: r.vpath, size: st.size, mtime: st.mtimeMs });
}

async function transferItems(body, mode) {
  const paths = Array.isArray(body.paths) ? body.paths : [];
  const overwrite = body.overwrite === true;
  if (!paths.length) throw httpErr(400, 'Chưa chọn mục nào');
  const destVp = normVpath(body.dest || '/');
  const dest = await resolveExisting(destVp);
  if (!dest.stat.isDirectory()) throw httpErr(400, 'Đích đến không phải thư mục');

  const results = [];
  for (const raw of paths) {
    const vp = normVpath(raw);
    try {
      if (vp === '/' || vp === DRIVES_HOME) throw httpErr(400, 'Không thể di chuyển/sao chép thư mục gốc');
      const src = await resolveExisting(vp);
      if (samePath(src.real, src.baseReal)) throw httpErr(400, 'Không thể di chuyển/sao chép thư mục gốc hoặc ổ đĩa');
      const name = baseNameVpath(vp);
      const dst = path.join(dest.real, name);
      if (!isInside(dest.baseReal, dst)) throw httpErr(403, 'Truy cập bị từ chối');
      if (samePath(src.abs, dst)) throw httpErr(409, `"${name}" đã ở trong thư mục đích`);

      const srcIsDir = src.stat.isDirectory();
      if (srcIsDir) {
        // Không cho chép/di chuyển thư mục vào chính nó hoặc thư mục con của nó
        if (samePath(dest.real, src.real) || isInside(src.real, dest.real)) {
          throw httpErr(400, `Không thể ${mode === 'move' ? 'di chuyển' : 'sao chép'} thư mục vào bên trong chính nó`);
        }
      }
      let exists = false;
      try { await fsp.lstat(dst); exists = true; } catch { /* ok */ }
      if (exists && !overwrite) {
        throw httpErr(409, `"${name}" đã tồn tại trong thư mục đích`);
      }
      if (exists) {
        // Tránh trường hợp đích là thư mục cha của nguồn (đã chặn ở trên), giờ xóa đích cũ
        const dl = await fsp.lstat(dst);
        await removeLinkOrFile(dst, dl);
      }
      if (mode === 'move') {
        try {
          await fsp.rename(src.abs, dst);
        } catch (e) {
          if (e.code === 'EXDEV') {
            await fsp.cp(src.real, dst, { recursive: true, force: true, preserveTimestamps: true });
            await fsp.rm(src.abs, { recursive: true, force: true });
          } else {
            throw e;
          }
        }
      } else {
        await fsp.cp(src.abs, dst, { recursive: true, force: true, errorOnExist: false, preserveTimestamps: true, verbatimSymlinks: true });
      }
      results.push({ path: vp, ok: true, newPath: joinVpath(destVp, name) });
    } catch (e) {
      const m = mapFsError(e);
      const conflict = m.status === 409 && /tồn tại/.test(m.message) && !/đã ở trong/.test(m.message);
      results.push({ path: vp, ok: false, error: m.message, conflict });
    }
  }
  const failed = results.filter((x) => !x.ok);
  const allConflict = failed.length > 0 && failed.every((f) => f.conflict);
  return {
    status: failed.length && failed.length === results.length ? (allConflict ? 409 : 400) : 200,
    body: {
      ok: failed.length === 0,
      results,
      error: failed.length ? failed[0].error : undefined,
      conflicts: failed.filter((f) => f.conflict).map((f) => f.path),
    },
  };
}

async function handleTransfer(req, res, mode) {
  const body = await readJson(req);
  const out = await transferItems(body, mode);
  sendJson(res, out.status, out.body);
}

// ---------------------------------------------------------------------------
// API: nén ZIP (streaming, không cần thư viện)
// ---------------------------------------------------------------------------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf, prev = 0) {
  let c = (prev ^ 0xFFFFFFFF) >>> 0;
  for (let i = 0; i < buf.length; i++) c = (CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8)) >>> 0;
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function dosDateTime(d) {
  let y = d.getFullYear();
  if (y < 1980) y = 1980;
  const date = ((y - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  return { date, time };
}

class ZipWriter {
  constructor(res) {
    this.res = res;
    this.offset = 0;
    this.entries = [];
    this.dead = false;
    this._onClose = () => { this.dead = true; };
    res.on('close', this._onClose);
  }

  async write(buf) {
    if (this.dead || this.res.destroyed) throw new Error('CLIENT_ABORTED');
    if (!this.res.write(buf)) {
      await new Promise((resolve, reject) => {
        const onDrain = () => { cleanup(); resolve(); };
        const onClose = () => { cleanup(); reject(new Error('CLIENT_ABORTED')); };
        const cleanup = () => { this.res.off('drain', onDrain); this.res.off('close', onClose); };
        this.res.once('drain', onDrain);
        this.res.once('close', onClose);
      });
    }
    this.offset += buf.length;
  }

  async addDirEntry(name) {
    if (!name.endsWith('/')) name += '/';
    const nm = Buffer.from(name, 'utf8');
    const { time, date } = dosDateTime(new Date());
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(20, 4);
    h.writeUInt16LE(0x0800, 6); // UTF-8
    h.writeUInt16LE(0, 8); // store
    h.writeUInt16LE(time, 10);
    h.writeUInt16LE(date, 12);
    h.writeUInt32LE(0, 14);
    h.writeUInt32LE(0, 18);
    h.writeUInt32LE(0, 22);
    h.writeUInt16LE(nm.length, 26);
    h.writeUInt16LE(0, 28);
    this.entries.push({
      name: nm, flags: 0x0800, method: 0, crc: 0, csize: 0, usize: 0, time, date,
      offset: this.offset, ext: ((0o040755 << 16) | 0x10) >>> 0, isDir: true,
    });
    await this.write(Buffer.concat([h, nm]));
  }

  async addFile(absPath, name, st) {
    const nm = Buffer.from(name, 'utf8');
    const { time, date } = dosDateTime(st.mtime || new Date());
    const method = 8; // deflate
    const flags = 0x0808; // data descriptor + UTF-8
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0);
    h.writeUInt16LE(20, 4);
    h.writeUInt16LE(flags, 6);
    h.writeUInt16LE(method, 8);
    h.writeUInt16LE(time, 10);
    h.writeUInt16LE(date, 12);
    h.writeUInt32LE(0, 14);
    h.writeUInt32LE(0, 18);
    h.writeUInt32LE(0, 22);
    h.writeUInt16LE(nm.length, 26);
    h.writeUInt16LE(0, 28);
    const offset = this.offset;
    await this.write(Buffer.concat([h, nm]));

    const src = fs.createReadStream(absPath);
    const def = zlib.createDeflateRaw({ level: 6 });
    let crc = 0;
    let usize = 0;
    let csize = 0;
    src.on('data', (chunk) => {
      crc = crc32(chunk, crc);
      usize += chunk.length;
    });
    src.on('error', (e) => def.destroy(e));
    src.pipe(def);
    try {
      for await (const chunk of def) {
        csize += chunk.length;
        await this.write(chunk);
      }
    } catch (e) {
      src.destroy();
      def.destroy();
      throw e;
    }
    const d = Buffer.alloc(16);
    d.writeUInt32LE(0x08074b50, 0);
    d.writeUInt32LE(crc >>> 0, 4);
    d.writeUInt32LE(csize >>> 0, 8);
    d.writeUInt32LE(usize >>> 0, 12);
    await this.write(d);
    this.entries.push({
      name: nm, flags, method, crc: crc >>> 0, csize, usize, time, date,
      offset, ext: (0o100644 << 16) >>> 0, isDir: false,
    });
  }

  async finish() {
    const cdStart = this.offset;
    const chunks = [];
    for (const e of this.entries) {
      const h = Buffer.alloc(46);
      h.writeUInt32LE(0x02014b50, 0);
      h.writeUInt16LE(0x031e, 4); // made by: Unix, v3
      h.writeUInt16LE(20, 6);
      h.writeUInt16LE(e.flags, 8);
      h.writeUInt16LE(e.method, 10);
      h.writeUInt16LE(e.time, 12);
      h.writeUInt16LE(e.date, 14);
      h.writeUInt32LE(e.crc >>> 0, 16);
      h.writeUInt32LE(e.csize >>> 0, 20);
      h.writeUInt32LE(e.usize >>> 0, 24);
      h.writeUInt16LE(e.name.length, 28);
      h.writeUInt16LE(0, 30);
      h.writeUInt16LE(0, 32);
      h.writeUInt16LE(0, 34);
      h.writeUInt16LE(0, 36);
      h.writeUInt32LE(e.ext >>> 0, 38);
      h.writeUInt32LE(e.offset >>> 0, 42);
      chunks.push(h, e.name);
    }
    const cdSize = chunks.reduce((a, b) => a + b.length, 0);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(0, 4);
    end.writeUInt16LE(0, 6);
    end.writeUInt16LE(this.entries.length, 8);
    end.writeUInt16LE(this.entries.length, 10);
    end.writeUInt32LE(cdSize >>> 0, 12);
    end.writeUInt32LE(cdStart >>> 0, 16);
    end.writeUInt16LE(0, 20);
    await this.write(Buffer.concat([...chunks, end]));
    this.res.off('close', this._onClose);
    await new Promise((resolve) => this.res.end(resolve));
  }
}

async function addZipDir(zip, dirAbs, prefix, depth, baseReal) {
  if (depth > 40) return;
  await zip.addDirEntry(prefix);
  let list;
  try { list = await fsp.readdir(dirAbs, { withFileTypes: true }); } catch { return; }
  list.sort((a, b) => (a.isDirectory() === b.isDirectory() ? a.name.localeCompare(b.name) : (a.isDirectory() ? -1 : 1)));
  for (const d of list) {
    const p = path.join(dirAbs, d.name);
    if (d.isSymbolicLink()) {
      let rp;
      try { rp = await fsp.realpath(p); } catch { continue; }
      if (!isInside(baseReal, rp)) continue;
      let s;
      try { s = await fsp.stat(rp); } catch { continue; }
      if (s.isDirectory()) await addZipDir(zip, rp, prefix + d.name + '/', depth + 1, baseReal);
      else if (s.isFile()) await zip.addFile(rp, prefix + d.name, s);
    } else if (d.isDirectory()) {
      await addZipDir(zip, p, prefix + d.name + '/', depth + 1, baseReal);
    } else if (d.isFile()) {
      let s;
      try { s = await fsp.stat(p); } catch { continue; }
      await zip.addFile(p, prefix + d.name, s);
    }
  }
}

async function handleZip(req, res, url) {
  const rawPaths = url.searchParams.getAll('path');
  if (!rawPaths.length) throw httpErr(400, 'Chưa chọn tệp để nén');
  const items = [];
  for (const rp of rawPaths) {
    const vp = normVpath(rp);
    if (vp === DRIVES_HOME) throw httpErr(400, 'Không thể nén trang tổng hợp ổ đĩa');
    items.push(await resolveExisting(vp));
  }
  if (items.length > 5000) throw httpErr(400, 'Quá nhiều mục');

  let zipName;
  if (items.length === 1) zipName = isDriveRootVpath(items[0].vpath) ? 'o-dia-' + baseNameVpath(items[0].vpath).replace(':', '') : (baseNameVpath(items[0].vpath) || 'archive');
  else zipName = 'archive-' + new Date().toISOString().slice(0, 10);
  zipName = zipName.replace(/[\\/:*?"<>|]/g, '_') + '.zip';

  res.writeHead(200, {
    'Content-Type': 'application/zip',
    'Content-Disposition': contentDisposition('attachment', zipName),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });

  const zip = new ZipWriter(res);
  try {
    for (const it of items) {
      const base = baseNameVpath(it.vpath);
      if (it.lstat.isSymbolicLink()) {
        let s;
        try { s = await fsp.stat(it.real); } catch { continue; }
        if (s.isDirectory()) await addZipDir(zip, it.real, base + '/', 0, it.baseReal);
        else if (s.isFile()) await zip.addFile(it.real, base, s);
      } else if (it.stat.isDirectory()) {
        await addZipDir(zip, it.real, base + '/', 0, it.baseReal);
      } else if (it.stat.isFile()) {
        await zip.addFile(it.real, base, it.stat);
      }
    }
    await zip.finish();
  } catch (e) {
    if (e.message === 'CLIENT_ABORTED' || res.destroyed) {
      return;
    }
    console.error('[zip]', e);
    try { res.destroy(); } catch { /* ignore */ }
  }
}

// ---------------------------------------------------------------------------
// API: giải nén ZIP (đọc trực tiếp định dạng ZIP, không cần thư viện ngoài)
// ---------------------------------------------------------------------------
async function handleUnzip(req, res) {
  const body = await readJson(req);
  const zipVp = normVpath(body.path || '');
  const destVp = normVpath(body.dest || '/');
  const overwrite = body.overwrite === true;
  const zip = await resolveExisting(zipVp);
  if (!zip.stat.isFile()) throw httpErr(400, 'Không phải tệp ZIP');
  const dest = await resolveExisting(destVp);
  if (!dest.stat.isDirectory()) throw httpErr(400, 'Thư mục giải nén không hợp lệ');
  const destReal = dest.real;
  const zipSize = zip.stat.size;

  // 1) Đọc mục lục (central directory) ở cuối tệp
  const entries = [];
  const fh = await fsp.open(zip.real, 'r');
  try {
    if (zipSize < 22) throw httpErr(400, 'Tệp không phải ZIP hợp lệ (quá nhỏ)');
    const tailLen = Math.min(zipSize, 65557);
    const tail = Buffer.alloc(tailLen);
    await fh.read(tail, 0, tailLen, zipSize - tailLen);
    let eocd = -1;
    for (let i = tailLen - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50 && i + 22 + tail.readUInt16LE(i + 20) === tailLen) { eocd = i; break; }
    }
    if (eocd < 0) throw httpErr(400, 'Tệp không phải ZIP hợp lệ (không tìm thấy mục lục ở cuối tệp)');
    const diskNo = tail.readUInt16LE(eocd + 4);
    const cdDisk = tail.readUInt16LE(eocd + 6);
    const entriesDisk = tail.readUInt16LE(eocd + 8);
    const entriesTotal = tail.readUInt16LE(eocd + 10);
    const cdSize = tail.readUInt32LE(eocd + 12);
    const cdOffset = tail.readUInt32LE(eocd + 16);
    if (diskNo !== 0 || cdDisk !== 0 || entriesDisk !== entriesTotal) throw httpErr(400, 'ZIP nhiều phần (multi-volume) chưa được hỗ trợ');
    if (entriesTotal === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) throw httpErr(400, 'Tệp ZIP quá lớn (định dạng ZIP64) chưa được hỗ trợ');
    if (entriesTotal > 20000) throw httpErr(400, 'Tệp ZIP có quá nhiều mục (tối đa 20.000)');
    if (cdOffset + cdSize > zipSize) throw httpErr(400, 'Tệp ZIP bị hỏng (mục lục vượt quá kích thước tệp)');
    const cd = Buffer.alloc(cdSize);
    await fh.read(cd, 0, cdSize, cdOffset);
    let pos = 0;
    for (let n = 0; n < entriesTotal; n++) {
      if (pos + 46 > cdSize || cd.readUInt32LE(pos) !== 0x02014b50) throw httpErr(400, 'Tệp ZIP bị hỏng (mục lục không hợp lệ)');
      const flags = cd.readUInt16LE(pos + 8);
      const method = cd.readUInt16LE(pos + 10);
      const crc = cd.readUInt32LE(pos + 16);
      const csize = cd.readUInt32LE(pos + 20);
      const usize = cd.readUInt32LE(pos + 24);
      const nameLen = cd.readUInt16LE(pos + 28);
      const extraLen = cd.readUInt16LE(pos + 30);
      const commentLen = cd.readUInt16LE(pos + 32);
      const extAttr = cd.readUInt32LE(pos + 38);
      const localOffset = cd.readUInt32LE(pos + 42);
      if (pos + 46 + nameLen > cdSize) throw httpErr(400, 'Tệp ZIP bị hỏng (tên mục vượt quá mục lục)');
      const rawName = cd.subarray(pos + 46, pos + 46 + nameLen);
      pos += 46 + nameLen + extraLen + commentLen;
      let name;
      try { name = new TextDecoder('utf-8', { fatal: true }).decode(rawName); } catch { name = rawName.toString('latin1'); }
      name = name.replace(/\\/g, '/');
      const isDir = name.endsWith('/') || ((extAttr & 0x10) !== 0 && usize === 0);
      const segs = name.split('/').filter((s) => s && s !== '.');
      let reason = null;
      if (flags & 0x0001) reason = 'Tệp được bảo vệ bằng mật khẩu';
      else if (flags & 0x0040) reason = 'Mục bị mã hóa';
      else if (!segs.length) reason = 'Tên mục rỗng';
      else if (name.startsWith('/') || /^[A-Za-z]:/.test(name) || name.split('/').includes('..')) reason = 'Đường dẫn không an toàn (zip-slip)';
      else if (process.platform === 'win32' && segs.some((s) => /[<>:"|?*\x00-\x1f]/.test(s) || /[. ]$/.test(s))) reason = 'Tên chứa ký tự không hợp lệ trên Windows';
      else if (!isDir && method !== 0 && method !== 8) reason = 'Kiểu nén không hỗ trợ (method ' + method + ')';
      else if (csize === 0xffffffff || usize === 0xffffffff || localOffset === 0xffffffff) reason = 'Mục ZIP64 chưa hỗ trợ';
      entries.push({ name, segs, isDir, method, crc, csize, usize, localOffset, reason });
    }
  } finally {
    await fh.close();
  }

  // 2) Kiểm tra an toàn, tổng dung lượng và xung đột trước khi ghi bất cứ thứ gì
  const MAX_TOTAL = 8 * 1024 * 1024 * 1024;
  let total = 0;
  const planned = [];
  const skipped = [];
  for (const e of entries) {
    if (e.reason) { skipped.push({ name: e.name || '(không tên)', reason: e.reason }); continue; }
    total += e.isDir ? 0 : e.usize;
    if (total > MAX_TOTAL) throw httpErr(400, 'Dung lượng sau khi giải nén vượt quá 8 GB');
    const dst = path.join(destReal, ...e.segs);
    if (!isInside(destReal, dst)) { skipped.push({ name: e.name, reason: 'Đường dẫn không an toàn' }); continue; }
    e.dst = dst;
    planned.push(e);
  }
  if (!planned.length && !skipped.length) throw httpErr(400, 'Tệp ZIP rỗng');
  if (!overwrite) {
    const conflicts = [];
    for (const e of planned) {
      if (e.isDir) continue;
      try { const st = await fsp.lstat(e.dst); if (!st.isDirectory()) conflicts.push(e.name); } catch { /* chưa có */ }
    }
    if (conflicts.length) {
      return sendJson(res, 409, {
        error: 'Có ' + conflicts.length + ' tệp đã tồn tại trong thư mục đích',
        conflicts: conflicts.slice(0, 50), conflictCount: conflicts.length,
      });
    }
  }

  // 3) Giải nén lần lượt từng mục (stream + kiểm tra CRC)
  const fh2 = await fsp.open(zip.real, 'r');
  let extracted = 0, dirs = 0;
  const errors = [];
  try {
    for (const e of planned) {
      try {
        if (e.isDir) { await fsp.mkdir(e.dst, { recursive: true }); dirs++; continue; }
        await fsp.mkdir(path.dirname(e.dst), { recursive: true });
        if (e.csize === 0) {
          await fsp.writeFile(e.dst, Buffer.alloc(0));
          extracted++;
          continue;
        }
        const lh = Buffer.alloc(30);
        await fh2.read(lh, 0, 30, e.localOffset);
        if (lh.readUInt32LE(0) !== 0x04034b50) throw new Error('header cục bộ không hợp lệ');
        const dataStart = e.localOffset + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28);
        if (dataStart + e.csize > zipSize) throw new Error('dữ liệu vượt quá kích thước tệp ZIP');
        let crc = 0, outBytes = 0;
        const meter = new Transform({
          transform(chunk, enc, cb) {
            crc = crc32(chunk, crc);
            outBytes += chunk.length;
            if (outBytes > e.usize) { cb(new Error('dữ liệu giải nén vượt quá khai báo (tệp ZIP lỗi)')); return; }
            cb(null, chunk);
          },
        });
        const streams = [fs.createReadStream(zip.real, { start: dataStart, end: dataStart + e.csize - 1 })];
        if (e.method === 8) streams.push(zlib.createInflateRaw());
        streams.push(meter, fs.createWriteStream(e.dst));
        try {
          await pipeline(...streams);
        } catch (err) {
          await fsp.rm(e.dst, { force: true }).catch(() => {});
          throw err;
        }
        if ((crc >>> 0) !== (e.crc >>> 0) || outBytes !== e.usize) {
          await fsp.rm(e.dst, { force: true }).catch(() => {});
          throw new Error('sai CRC hoặc kích thước — tệp ZIP bị hỏng');
        }
        extracted++;
      } catch (err) {
        errors.push({ name: e.name, error: err.message || String(err) });
      }
    }
  } finally {
    await fh2.close();
  }
  sendJson(res, 200, {
    ok: errors.length === 0, dest: destVp, extracted, dirs, skipped, errors,
    error: errors.length ? errors[0].error : undefined,
  });
}

// ---------------------------------------------------------------------------
// Tệp tĩnh
// ---------------------------------------------------------------------------
const STATIC_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

async function serveStatic(req, res, pathname) {
  if (pathname === '/' || pathname === '') pathname = '/index.html';
  if (pathname.includes('\0')) throw httpErr(400, 'Đường dẫn không hợp lệ');
  const rel = pathname.replace(/^\/+/, '');
  // Bản .exe độc lập (SEA): lấy giao diện từ tài nguyên nhúng trong tệp thực thi
  if (SEA) {
    const type = STATIC_TYPES[path.extname(rel).toLowerCase()];
    if (!type) throw httpErr(404, 'Không tìm thấy');
    let buf;
    try {
      buf = Buffer.from(SEA.getRawAsset(rel));
    } catch {
      throw httpErr(404, 'Không tìm thấy');
    }
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': buf.length,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    res.end(req.method === 'HEAD' ? undefined : buf);
    return;
  }
  const abs = path.resolve(PUBLIC_DIR, rel);
  if (!isInside(PUBLIC_DIR, abs)) throw httpErr(403, 'Truy cập bị từ chối');
  const ext = path.extname(abs).toLowerCase();
  const type = STATIC_TYPES[ext];
  if (!type) throw httpErr(404, 'Không tìm thấy');
  let st;
  try { st = await fsp.stat(abs); } catch { throw httpErr(404, 'Không tìm thấy'); }
  if (!st.isFile()) throw httpErr(404, 'Không tìm thấy');
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': st.size,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  });
  if (req.method === 'HEAD') return res.end();
  try { await pipeline(fs.createReadStream(abs), res); } catch { /* client hủy */ }
}

// ---------------------------------------------------------------------------
// Bộ định tuyến API
// ---------------------------------------------------------------------------
async function handleApi(req, res, url, pathname) {
  const method = req.method;

  if (pathname === '/api/login' && method === 'POST') return handleLogin(req, res);
  if (pathname === '/api/logout' && method === 'POST') return handleLogout(req, res);
  if (pathname === '/api/me' && method === 'GET') {
    return sendJson(res, 200, { authed: isAuthed(req), authDisabled: AUTH_DISABLED, version: VERSION });
  }

  if (!isAuthed(req)) throw httpErr(401, 'Chưa đăng nhập hoặc phiên đã hết hạn');
  if (method !== 'GET' && method !== 'HEAD') checkCsrf(req);

  switch (pathname) {
    case '/api/places':
      if (method !== 'GET') break;
      return handlePlaces(req, res);
    case '/api/storage':
      if (method !== 'GET') break;
      return handleStorage(url, res);
    case '/api/list':
      if (method !== 'GET') break;
      return handleList(url, res);
    case '/api/stat':
      if (method !== 'GET') break;
      return handleStat(url, res);
    case '/api/search':
      if (method !== 'GET') break;
      return handleSearch(url, res);
    case '/api/text':
      if (method !== 'GET') break;
      return handleText(url, res);
    case '/api/raw':
    case '/api/download': {
      if (method !== 'GET' && method !== 'HEAD') break;
      const vp = normVpath(url.searchParams.get('path') || '/');
      const r = await resolveExisting(vp);
      return serveFile(req, res, r, { download: pathname === '/api/download' });
    }
    case '/api/zip':
      if (method !== 'GET') break;
      return handleZip(req, res, url);
    case '/api/upload':
      if (method !== 'POST') break;
      return handleUpload(req, res, url);
    case '/api/mkdir':
      if (method !== 'POST') break;
      return handleMkdir(req, res);
    case '/api/newfile':
      if (method !== 'POST') break;
      return handleNewFile(req, res);
    case '/api/rename':
      if (method !== 'POST') break;
      return handleRename(req, res);
    case '/api/delete':
      if (method !== 'POST') break;
      return handleDelete(req, res);
    case '/api/trash':
      if (method !== 'GET') break;
      return handleTrashList(req, res);
    case '/api/restore':
      if (method !== 'POST') break;
      return handleRestore(req, res);
    case '/api/trash/empty':
      if (method !== 'POST') break;
      return handleTrashEmpty(req, res);
    case '/api/write':
      if (method !== 'POST') break;
      return handleWrite(req, res);
    case '/api/unzip':
      if (method !== 'POST') break;
      return handleUnzip(req, res);
    case '/api/move':
      if (method !== 'POST') break;
      return handleTransfer(req, res, 'move');
    case '/api/copy':
      if (method !== 'POST') break;
      return handleTransfer(req, res, 'copy');
  }
  throw httpErr(404, 'Không tìm thấy API');
}

// ---------------------------------------------------------------------------
// Máy chủ HTTP
// ---------------------------------------------------------------------------
const server = http.createServer({ maxHeaderSize: 128 * 1024 }, async (req, res) => {
  try {
    let url;
    try {
      url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
    } catch {
      throw httpErr(400, 'URL không hợp lệ');
    }
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      throw httpErr(400, 'URL không hợp lệ');
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Ứng dụng desktop mở cửa sổ với ?app_token=<token nội bộ> → tự tạo phiên rồi chuyển về trang chính
    if (APP_TOKEN && pathname === '/' && (req.method === 'GET' || req.method === 'HEAD')) {
      const supplied = url.searchParams.get('app_token') || '';
      if (supplied && safeEqual(supplied, APP_TOKEN)) {
        issueSession(res);
        res.writeHead(302, { Location: '/', 'Cache-Control': 'no-store' });
        return res.end();
      }
    }
    if (pathname.startsWith('/api/')) {
      await handleApi(req, res, url, pathname);
    } else {
      if (req.method !== 'GET' && req.method !== 'HEAD') throw httpErr(405, 'Phương thức không được hỗ trợ');
      await serveStatic(req, res, pathname);
    }
  } catch (err) {
    const e = mapFsError(err);
    if (res.headersSent) {
      try { res.end(); } catch { /* ignore */ }
      return;
    }
    if (e.status && e.status < 500) {
      return sendJson(res, e.status, { error: e.message });
    }
    console.error('[Lỗi]', req.method, req.url, err);
    sendJson(res, 500, { error: 'Lỗi máy chủ: ' + (err && err.message ? err.message : 'không xác định') });
  }
});

server.requestTimeout = 0; // cho phép tải tệp lớn qua mạng chậm
server.headersTimeout = 60 * 1000;
server.keepAliveTimeout = 65 * 1000;
server.on('clientError', (err, socket) => {
  try { socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'); } catch { /* ignore */ }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\nLỗi: cổng ${PORT} đã được sử dụng. Hãy chọn cổng khác, ví dụ: node server.js --port ${PORT + 1}\n`);
  } else if (err.code === 'EACCES') {
    console.error(`\nLỗi: không có quyền mở cổng ${PORT}. Hãy thử cổng lớn hơn 1024.\n`);
  } else {
    console.error('\nLỗi máy chủ:', err.message, '\n');
  }
  process.exit(1);
});

// ---------------------------------------------------------------------------
// Khởi động
// ---------------------------------------------------------------------------
function collectAddresses() {
  const out = [];
  const ifs = os.networkInterfaces();
  for (const [name, addrs] of Object.entries(ifs)) {
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      const ip = a.address;
      if (ip.startsWith('169.254.')) continue;
      const p = ip.split('.').map(Number);
      const tailscale = p[0] === 100 && p[1] >= 64 && p[1] <= 127;
      out.push({ name, ip, tailscale });
    }
  }
  out.sort((a, b) => Number(b.tailscale) - Number(a.tailscale));
  return out;
}

server.listen(PORT, HOST, () => {
  const line = '─'.repeat(62);
  console.log('\n' + line);
  console.log(`  📁  FileBox v${VERSION} — Web File Manager`);
  console.log(line);
  console.log(`  Thư mục gốc : ${ROOT}`);
  if (process.platform === 'win32') {
    if (DRIVES_ENABLED) {
      const letters = listDrives().map((d) => d.name).join(' ');
      console.log(`  Ổ đĩa       : ${letters || '(không có)'}  — duyệt được trong mục “Máy tính” (tắt bằng --no-drives)`);
    } else {
      console.log('  Ổ đĩa       : chỉ thư mục gốc (đã tắt bằng --no-drives)');
    }
  }
  if (AUTH_DISABLED) {
    console.log('  Đăng nhập   : ⚠  ĐÃ TẮT (--no-auth) — bất kỳ ai truy cập được đều xem/sửa được tệp!');
  } else if (passwordGenerated) {
    console.log(`  Mật khẩu    : ${PASSWORD}   (tự động tạo — có thể đặt lại bằng --pass)`);
  } else {
    console.log('  Mật khẩu    : (đã đặt qua tham số / biến môi trường FM_PASSWORD)');
  }
  console.log('\n  Truy cập tại:');
  console.log(`    • Máy này       : http://localhost:${PORT}`);
  if (HOST === '0.0.0.0' || HOST === '::') {
    for (const a of collectAddresses()) {
      const tag = a.tailscale ? 'Tailscale' : 'Mạng LAN ';
      const note = a.tailscale ? '  ← qua Tailscale' : '';
      console.log(`    • ${tag}     : http://${a.ip}:${PORT}   (${a.name})${note}`);
    }
    const addrs = collectAddresses();
    if (!addrs.some((a) => a.tailscale)) {
      console.log('    • Tailscale     : chưa phát hiện IP 100.x (cài Tailscale và bật ở cả 2 máy để dùng)');
    }
  } else {
    console.log(`    • Lắng nghe tại : http://${HOST}:${PORT}`);
  }
  if (process.platform === 'win32' && (HOST === '0.0.0.0' || HOST === '::')) {
    console.log('\n  Nếu máy khác trong LAN không vào được, mở firewall (PowerShell quyền Admin):');
    console.log(`    netsh advfirewall firewall add rule name="FileBox ${PORT}" dir=in action=allow protocol=TCP localport=${PORT}`);
  }
  console.log('\n  Nhấn Ctrl+C để dừng máy chủ.');
  console.log(line + '\n');
});

function shutdown() {
  console.log('\nĐang dừng máy chủ...');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
