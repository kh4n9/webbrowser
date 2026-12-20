// Kiểm thử tự động API của FileBox: node test/e2e.mjs
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const PROJECT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = path.join(os.tmpdir(), 'filebox-e2e');
const ROOT = path.join(TMP, 'root');
const OUTSIDE = path.join(TMP, 'outside');
const PORT = 18089;
const BASE = `http://127.0.0.1:${PORT}`;
const PASS = 'secret-123';

let pass = 0, fail = 0;
function ok(cond, name, extra) {
  if (cond) { pass++; console.log('  PASS', name); }
  else { fail++; console.log('  FAIL', name, extra !== undefined ? JSON.stringify(extra).slice(0, 400) : ''); }
}

// --- chuẩn bị dữ liệu ---
await fsp.rm(TMP, { recursive: true, force: true });
await fsp.mkdir(path.join(ROOT, 'docs', 'nested'), { recursive: true });
await fsp.mkdir(OUTSIDE, { recursive: true });
await fsp.writeFile(path.join(ROOT, 'hello.txt'), 'Xin chào thế giới!\nDòng 2 tiếng Việt có dấu.\n');
await fsp.writeFile(path.join(ROOT, 'docs', 'a.txt'), 'AAA'.repeat(1000));
await fsp.writeFile(path.join(ROOT, 'docs', 'nested', 'b.txt'), 'BBB content');
await fsp.writeFile(path.join(ROOT, 'docs', 'empty.bin'), Buffer.alloc(0));
await fsp.writeFile(path.join(ROOT, 'docs', 'binary.dat'), Buffer.from([0, 1, 2, 3, 0, 255, 10, 13]));
await fsp.writeFile(path.join(ROOT, 'data.json'), JSON.stringify({ hello: 'world', arr: [1, 2, 3] }));
await fsp.writeFile(path.join(OUTSIDE, 'secret.txt'), 'TOP SECRET');
const big = crypto.randomBytes(3 * 1024 * 1024 + 123);
await fsp.writeFile(path.join(ROOT, 'big.bin'), big);
const bigHash = crypto.createHash('sha256').update(big).digest('hex');
let symlinkOk = true;
try { await fsp.symlink(OUTSIDE, path.join(ROOT, 'escape-link'), 'junction'); } catch { try { await fsp.symlink(OUTSIDE, path.join(ROOT, 'escape-link'), 'dir'); } catch { symlinkOk = false; } }

// --- chạy server ---
const srv = spawn(process.execPath, ['server.js', '--port', String(PORT), '--root', ROOT, '--pass', PASS, '--host', '127.0.0.1'], { cwd: PROJECT, stdio: ['ignore', 'pipe', 'pipe'] });
let srvLog = '';
srv.stdout.on('data', (d) => { srvLog += d; });
srv.stderr.on('data', (d) => { srvLog += d; });

async function waitUp() {
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(BASE + '/api/me'); if (r.ok) return true; } catch { /* chờ */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  return false;
}
if (!(await waitUp())) { console.error('Server không khởi động được:\n', srvLog); process.exit(1); }

let cookie = '';
async function req(method, url, { body, headers = {}, raw, auth = true, xfm = true } = {}) {
  const h = { ...headers };
  if (auth && cookie) h['Cookie'] = cookie;
  if (xfm && method !== 'GET' && method !== 'HEAD') h['X-FM'] = '1';
  let payload;
  if (raw !== undefined) { payload = raw; h['Content-Type'] = 'application/octet-stream'; }
  else if (body !== undefined) { payload = JSON.stringify(body); h['Content-Type'] = 'application/json'; }
  const res = await fetch(BASE + url, { method, headers: h, body: payload, redirect: 'manual' });
  const ct = res.headers.get('content-type') || '';
  let data = null;
  if (ct.includes('application/json')) data = await res.json().catch(() => null);
  else data = Buffer.from(await res.arrayBuffer());
  return { status: res.status, headers: res.headers, data };
}

try {
  console.log('== Xác thực & CSRF ==');
  let r = await req('GET', '/api/me');
  ok(r.status === 200 && r.data.authed === false, '/api/me chưa đăng nhập -> authed=false', r.data);
  r = await req('GET', '/api/list?path=/');
  ok(r.status === 401, 'list khi chưa đăng nhập -> 401', r.status);
  r = await req('POST', '/api/login', { body: { password: PASS }, xfm: false });
  ok(r.status === 403, 'login thiếu header X-FM -> 403', r.status);
  r = await req('POST', '/api/login', { body: { password: 'wrong' }, xfm: true, headers: { Origin: 'http://evil.example' } });
  ok(r.status === 403, 'login với Origin lạ -> 403', r.status);
  r = await req('POST', '/api/login', { body: { password: 'wrong' } });
  ok(r.status === 401, 'login sai mật khẩu -> 401', r.status);
  r = await req('POST', '/api/login', { body: { password: PASS } });
  ok(r.status === 200 && r.data.ok === true, 'login đúng mật khẩu -> 200', r.data);
  const sc = r.headers.get('set-cookie') || '';
  ok(/fm_session=[0-9a-f]{64}/.test(sc) && /HttpOnly/i.test(sc) && /SameSite=Strict/i.test(sc), 'cookie HttpOnly + SameSite=Strict', sc.replace(/=[0-9a-f]{64}/, '=<token>'));
  cookie = sc.split(';')[0];
  r = await req('GET', '/api/me');
  ok(r.data.authed === true, '/api/me sau đăng nhập -> authed=true');
  r = await req('POST', '/api/mkdir', { body: { dir: '/', name: 'nope' }, xfm: false });
  ok(r.status === 403, 'POST thiếu X-FM -> 403');
  r = await req('POST', '/api/mkdir', { body: { dir: '/', name: 'nope' }, headers: { Origin: 'http://evil.example' } });
  ok(r.status === 403, 'POST Origin lạ -> 403');

  console.log('== Liệt kê & bảo mật đường dẫn ==');
  r = await req('GET', '/api/list?path=/');
  ok(r.status === 200 && r.data.entries.some((e) => e.name === 'docs' && e.dir) && r.data.entries.some((e) => e.name === 'hello.txt' && e.size > 0), 'list thư mục gốc', r.data);
  r = await req('GET', '/api/list?path=/docs');
  ok(r.status === 200 && r.data.entries.some((e) => e.name === 'a.txt'), 'list /docs');
  for (const bad of ['/../outside', '/..', '/docs/../../outside', '/%2e%2e/outside', '/docs/..\\..\\outside', '/C:/Windows', '/docs/a.txt/../../..']) {
    r = await req('GET', '/api/list?path=' + encodeURIComponent(bad));
    ok(r.status === 400 || r.status === 403 || r.status === 404, 'chặn traversal: ' + bad + ' -> ' + r.status, r.status);
  }
  r = await req('GET', '/api/raw?path=' + encodeURIComponent('/..\\outside\\secret.txt'));
  ok(r.status === 400 || r.status === 403 || r.status === 404, 'raw traversal bị chặn', r.status);
  r = await req('GET', '/api/raw?path=' + encodeURIComponent('/escape-link/secret.txt'));
  ok(symlinkOk ? (r.status === 403 || r.status === 404 || r.status === 400) : true, 'symlink trỏ ra ngoài bị chặn (' + r.status + ')');
  r = await req('GET', '/api/list?path=' + encodeURIComponent('/escape-link'));
  ok(symlinkOk ? r.status === 403 : true, 'list qua symlink ra ngoài bị chặn', r.status);
  r = await req('GET', '/api/list?path=' + encodeURIComponent('/docs/a.txt'));
  ok(r.status === 400, 'list trên tệp -> 400', r.status);

  console.log('== Thao tác thư mục / tệp ==');
  r = await req('POST', '/api/mkdir', { body: { dir: '/', name: 'Thư mục mới' } });
  ok(r.status === 200 && r.data.path === '/Thư mục mới', 'mkdir có dấu', r.data);
  r = await req('POST', '/api/mkdir', { body: { dir: '/', name: 'Thư mục mới' } });
  ok(r.status === 409, 'mkdir trùng -> 409', r.status);
  r = await req('POST', '/api/mkdir', { body: { dir: '/', name: '../x' } });
  ok(r.status === 400, 'mkdir tên có ../ -> 400', r.status);
  r = await req('POST', '/api/mkdir', { body: { dir: '/', name: 'a/b' } });
  ok(r.status === 400, 'mkdir tên chứa / -> 400', r.status);
  r = await req('POST', '/api/newfile', { body: { dir: '/Thư mục mới', name: 'ghi chú.txt' } });
  ok(r.status === 200, 'newfile tên có khoảng trắng', r.data);
  r = await req('POST', '/api/rename', { body: { path: '/Thư mục mới/ghi chú.txt', name: 'đổi-tên.txt' } });
  ok(r.status === 200 && r.data.path === '/Thư mục mới/đổi-tên.txt', 'rename', r.data);
  r = await req('POST', '/api/newfile', { body: { dir: '/Thư mục mới', name: 'other.txt' } });
  ok(r.status === 200, 'newfile other.txt', r.data);
  r = await req('POST', '/api/rename', { body: { path: '/Thư mục mới/đổi-tên.txt', name: 'other.txt' } });
  ok(r.status === 409, 'rename trùng tên trong cùng thư mục -> 409', r.status);
  r = await req('POST', '/api/delete', { body: { paths: ['/Thư mục mới/other.txt'] } });
  ok(r.status === 200 && r.data.ok, 'dọn other.txt', r.data);
  r = await req('POST', '/api/rename', { body: { path: '/', name: 'x' } });
  ok(r.status === 400, 'rename thư mục gốc -> 400', r.status);
  r = await req('GET', '/api/stat?path=' + encodeURIComponent('/Thư mục mới/đổi-tên.txt'));
  ok(r.status === 200 && r.data.file && r.data.size === 0 && r.data.name === 'đổi-tên.txt', 'stat tệp mới', r.data);

  console.log('== Tải lên ==');
  const upContent = Buffer.from('nội dung tệp tải lên\n'.repeat(2000), 'utf8');
  r = await req('POST', '/api/upload?dir=' + encodeURIComponent('/Thư mục mới') + '&name=' + encodeURIComponent('upload-1.txt'), { raw: upContent });
  ok(r.status === 200 && r.data.size === upContent.length, 'upload tệp mới', r.data);
  r = await req('POST', '/api/upload?dir=' + encodeURIComponent('/Thư mục mới') + '&name=' + encodeURIComponent('upload-1.txt'), { raw: upContent });
  ok(r.status === 409, 'upload trùng tên không overwrite -> 409', r.status);
  r = await req('POST', '/api/upload?dir=' + encodeURIComponent('/Thư mục mới') + '&name=' + encodeURIComponent('upload-1.txt') + '&overwrite=1', { raw: Buffer.from('new') });
  ok(r.status === 200 && r.data.size === 3, 'upload overwrite=1', r.data);
  const onDisk = await fsp.readFile(path.join(ROOT, 'Thư mục mới', 'upload-1.txt'), 'utf8');
  ok(onDisk === 'new', 'nội dung ghi đè đúng trên đĩa');
  r = await req('POST', '/api/upload?dir=' + encodeURIComponent('/') + '&name=' + encodeURIComponent('../thoat.txt'), { raw: Buffer.from('x') });
  ok(r.status === 400, 'upload tên ../ -> 400', r.status);
  ok(!fs.existsSync(path.join(TMP, 'thoat.txt')), 'không tạo được tệp ngoài root');
  r = await req('POST', '/api/upload?dir=' + encodeURIComponent('/') + '&name=' + encodeURIComponent('big-up.bin'), { raw: big });
  ok(r.status === 200 && r.data.size === big.length, 'upload tệp 3MB', r.data);
  const upHash = crypto.createHash('sha256').update(await fsp.readFile(path.join(ROOT, 'big-up.bin'))).digest('hex');
  ok(upHash === bigHash, 'tệp 3MB tải lên toàn vẹn (sha256)');
  const leftovers = (await fsp.readdir(ROOT)).filter((n) => n.endsWith('.part'));
  ok(leftovers.length === 0, 'không còn tệp .part tạm', leftovers);

  console.log('== Đọc / tải xuống / Range / text ==');
  r = await req('GET', '/api/download?path=' + encodeURIComponent('/hello.txt'));
  ok(r.status === 200 && /attachment/.test(r.headers.get('content-disposition')) && r.data.toString('utf8').startsWith('Xin chào'), 'download đúng nội dung + attachment', r.headers.get('content-disposition'));
  r = await req('GET', '/api/raw?path=' + encodeURIComponent('/hello.txt'));
  ok(r.status === 200 && /text\/plain/.test(r.headers.get('content-type')) && /inline/.test(r.headers.get('content-disposition')), 'raw text inline', r.headers.get('content-type'));
  r = await req('GET', '/api/raw?path=' + encodeURIComponent('/big.bin'), { headers: { Range: 'bytes=0-99' } });
  ok(r.status === 206 && r.data.length === 100 && r.headers.get('content-range') === `bytes 0-99/${big.length}` && r.data.equals(big.subarray(0, 100)), 'Range bytes=0-99 -> 206', r.status);
  r = await req('GET', '/api/raw?path=' + encodeURIComponent('/big.bin'), { headers: { Range: 'bytes=-50' } });
  ok(r.status === 206 && r.data.equals(big.subarray(big.length - 50)), 'Range suffix -50');
  r = await req('GET', '/api/raw?path=' + encodeURIComponent('/big.bin'), { headers: { Range: 'bytes=999999999-' } });
  ok(r.status === 416, 'Range ngoài kích thước -> 416', r.status);
  r = await req('GET', '/api/raw?path=' + encodeURIComponent('/hello.txt'));
  const etag = r.headers.get('etag');
  r = await req('GET', '/api/raw?path=' + encodeURIComponent('/hello.txt'), { headers: { 'If-None-Match': etag } });
  ok(r.status === 304, 'ETag -> 304', r.status);
  r = await req('GET', '/api/text?path=' + encodeURIComponent('/hello.txt'));
  ok(r.status === 200 && r.data.binary === false && r.data.text.includes('Xin chào') && r.data.truncated === false, 'text preview utf8', r.data);
  r = await req('GET', '/api/text?path=' + encodeURIComponent('/docs/binary.dat'));
  ok(r.status === 200 && r.data.binary === true, 'text phát hiện nhị phân', r.data);
  r = await req('GET', '/api/raw?path=' + encodeURIComponent('/docs'));
  ok(r.status === 400, 'raw trên thư mục -> 400', r.status);

  console.log('== ZIP ==');
  r = await req('GET', '/api/zip?path=' + encodeURIComponent('/docs') + '&path=' + encodeURIComponent('/hello.txt') + '&path=' + encodeURIComponent('/big.bin') + '&path=' + encodeURIComponent('/Thư mục mới'));
  ok(r.status === 200 && /application\/zip/.test(r.headers.get('content-type')) && r.data[0] === 0x50 && r.data[1] === 0x4b, 'zip stream trả về', r.status);
  const zipPath = path.join(TMP, 'out.zip');
  await fsp.writeFile(zipPath, r.data);
  const unzipDir = path.join(TMP, 'unzipped');
  // Giải nén bằng PowerShell (Windows) hoặc unzip (Linux/macOS) để kiểm chứng độc lập
  let unzipOk = false;
  let psDiag = '';
  if (process.platform === 'win32') {
    // Giải nén bằng công cụ hệ thống độc lập (không dùng code của FileBox):
    // ưu tiên tar.exe (bsdtar/libarchive có sẵn trên Windows 10/11 và runner), dự phòng bằng .NET ZipFile.ExtractToDirectory
    await fsp.mkdir(unzipDir, { recursive: true });
    // Gọi đúng tar.exe của Windows (bsdtar hỗ trợ zip); tránh GNU tar trong PATH của Git Bash
    const sysTar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    const tar = spawnSync(sysTar, ['-xf', zipPath, '-C', unzipDir], { encoding: 'utf8' });
    if (tar.status === 0 && fs.existsSync(path.join(unzipDir, 'hello.txt'))) {
      unzipOk = true;
      psDiag = 'tar.exe ok';
    } else {
      await fsp.rm(unzipDir, { recursive: true, force: true });
      const ps = `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::ExtractToDirectory('${zipPath}', '${unzipDir}')`;
      const psr = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8' });
      unzipOk = psr.status === 0 && fs.existsSync(path.join(unzipDir, 'hello.txt'));
      psDiag = 'tar status=' + tar.status + ' err=' + String(tar.stderr || '').slice(0, 200) + ' | ps status=' + psr.status + ' err=' + String(psr.stderr || '').slice(0, 300);
    }
  } else {
    await fsp.mkdir(unzipDir, { recursive: true });
    const ur = spawnSync('unzip', ['-q', '-o', zipPath, '-d', unzipDir], { encoding: 'utf8' });
    unzipOk = ur.status === 0;
    psDiag = 'unzip status=' + ur.status + ' err=' + String(ur.stderr || '').slice(0, 200);
  }
  const dirDiag = () => {
    let listing;
    try { listing = JSON.stringify(fs.readdirSync(unzipDir)); } catch (e) { listing = 'readdir error: ' + e.message; }
    return { psDiag, listing, tmp: TMP };
  };
  ok(unzipOk, 'giải nén được tệp ZIP bằng công cụ hệ thống', dirDiag());
  const check = async (rel, expected) => {
    try { const b = await fsp.readFile(path.join(unzipDir, rel)); return expected ? b.equals(expected) : true; } catch { return false; }
  };
  ok(await check('hello.txt', Buffer.from(await fsp.readFile(path.join(ROOT, 'hello.txt')))), 'zip: hello.txt khớp', dirDiag());
  ok(await check('docs/a.txt', Buffer.from(await fsp.readFile(path.join(ROOT, 'docs', 'a.txt')))), 'zip: docs/a.txt khớp');
  ok(await check('docs/nested/b.txt', Buffer.from('BBB content')), 'zip: docs/nested/b.txt khớp');
  ok(await check('docs/empty.bin', Buffer.alloc(0)), 'zip: docs/empty.bin (rỗng) khớp');
  ok(await check('docs/binary.dat', Buffer.from([0, 1, 2, 3, 0, 255, 10, 13])), 'zip: docs/binary.dat nhị phân khớp');
  const zb = await fsp.readFile(path.join(unzipDir, 'big.bin')).catch(() => null);
  ok(zb && crypto.createHash('sha256').update(zb).digest('hex') === bigHash, 'zip: big.bin 3MB khớp sha256');
  ok(await check('Thư mục mới/upload-1.txt', Buffer.from('new')), 'zip: thư mục có dấu tiếng Việt + tệp con khớp');
  ok(!fs.existsSync(path.join(unzipDir, 'escape-link')), 'zip: bỏ qua symlink trỏ ra ngoài');
  r = await req('GET', '/api/zip');
  ok(r.status === 400, 'zip không có path -> 400', r.status);

  console.log('== Sao chép / Di chuyển / Xóa ==');
  r = await req('POST', '/api/copy', { body: { paths: ['/hello.txt', '/docs'], dest: '/Thư mục mới' } });
  ok(r.status === 200 && r.data.ok === true, 'copy tệp + thư mục', r.data);
  ok(fs.existsSync(path.join(ROOT, 'Thư mục mới', 'hello.txt')) && fs.existsSync(path.join(ROOT, 'Thư mục mới', 'docs', 'nested', 'b.txt')) && fs.existsSync(path.join(ROOT, 'hello.txt')), 'copy tạo bản sao, giữ nguyên gốc');
  r = await req('POST', '/api/copy', { body: { paths: ['/hello.txt'], dest: '/Thư mục mới' } });
  ok(r.status === 409 && r.data.conflicts && r.data.conflicts[0] === '/hello.txt', 'copy trùng -> 409 + conflicts', r.data);
  r = await req('POST', '/api/copy', { body: { paths: ['/docs'], dest: '/docs/nested' } });
  ok(r.status === 400, 'copy thư mục vào chính nó -> 400', r.data);
  r = await req('POST', '/api/move', { body: { paths: ['/Thư mục mới/hello.txt'], dest: '/docs' } });
  ok(r.status === 200 && r.data.ok, 'move tệp', r.data);
  ok(!fs.existsSync(path.join(ROOT, 'Thư mục mới', 'hello.txt')) && fs.existsSync(path.join(ROOT, 'docs', 'hello.txt')), 'move: nguồn mất, đích có');
  r = await req('POST', '/api/move', { body: { paths: ['/docs'], dest: '/docs/nested' } });
  ok(r.status === 400, 'move thư mục vào chính nó -> 400', r.data);
  r = await req('POST', '/api/copy', { body: { paths: ['/hello.txt'], dest: '/docs', overwrite: true } });
  ok(r.status === 200 && r.data.ok, 'copy overwrite=true ghi đè', r.data);
  r = await req('POST', '/api/delete', { body: { paths: ['/Thư mục mới', '/docs/hello.txt'] } });
  ok(r.status === 200 && r.data.ok, 'delete thư mục + tệp', r.data);
  ok(!fs.existsSync(path.join(ROOT, 'Thư mục mới')) && !fs.existsSync(path.join(ROOT, 'docs', 'hello.txt')), 'delete đã xóa thật');
  r = await req('POST', '/api/delete', { body: { paths: ['/'] } });
  ok(r.status === 400 && fs.existsSync(ROOT), 'không thể xóa thư mục gốc', r.data);
  if (symlinkOk) {
    r = await req('POST', '/api/delete', { body: { paths: ['/escape-link'] } });
    ok(r.status === 200 && r.data.ok && !fs.existsSync(path.join(ROOT, 'escape-link')) && fs.existsSync(path.join(OUTSIDE, 'secret.txt')), 'xóa symlink chỉ xóa liên kết, không xóa đích', r.data);
  }

  console.log('== Tìm kiếm / dung lượng / places ==');
  r = await req('GET', '/api/search?path=/&q=' + encodeURIComponent('KHÔNG-CÓ-GÌ'));
  ok(r.status === 200 && r.data.results.length === 0, 'search không khớp -> rỗng', r.data);
  r = await req('GET', '/api/search?path=/&q=hello');
  ok(r.status === 200 && r.data.results.some((x) => x.path === '/hello.txt'), 'search tìm thấy hello.txt', r.data);
  r = await req('GET', '/api/search?path=/&q=' + encodeURIComponent('B.TXT'));
  ok(r.status === 200 && r.data.results.some((x) => x.path === '/docs/nested/b.txt'), 'search không phân biệt hoa thường', r.data);
  r = await req('GET', '/api/storage?path=/');
  ok(r.status === 200 && r.data.total > 0 && r.data.free >= 0, 'storage', r.data && { total: r.data.total, free: r.data.free });
  r = await req('GET', '/api/places');
  ok(r.status === 200 && Array.isArray(r.data.places) && r.data.places[0].path === '/', 'places', r.data);

  console.log('== Ổ đĩa Windows ==');
  r = await req('GET', '/api/places');
  if (process.platform === 'win32') {
    ok(r.data.drivesEnabled === true && Array.isArray(r.data.drives) && r.data.drives.some((d) => d.name === 'C:' && d.path === '/@drive/C:'), 'places trả về danh sách ổ đĩa', r.data.drives);
    r = await req('GET', '/api/list?path=' + encodeURIComponent('/@drives'));
    ok(r.status === 200 && r.data.entries.some((e) => e.name === 'C:' && e.drive === true && e.total > 0 && e.path === '/@drive/C:'), 'trang Máy tính liệt kê ổ đĩa + dung lượng', r.data && r.data.entries && r.data.entries.map((e) => e.name + ':' + e.total));
    r = await req('GET', '/api/list?path=' + encodeURIComponent('/@drive/C:'));
    ok(r.status === 200 && r.data.entries.length > 0 && r.data.parent === '/@drives' && r.data.entries.every((e) => e.path.startsWith('/@drive/C:/')), 'liệt kê gốc ổ C:', r.status);
    ok(r.data.entries.some((e) => ['windows', 'users', 'program files'].includes(e.name.toLowerCase())), 'gốc ổ C: có thư mục hệ thống quen thuộc');
    r = await req('GET', '/api/list?path=' + encodeURIComponent('/@drive/C:/../..'));
    ok(r.status === 400, 'chặn .. trong đường dẫn ổ đĩa', r.status);
    r = await req('GET', '/api/list?path=' + encodeURIComponent('/@drive/Q:/'));
    ok(r.status === 404 || r.status === 403 || r.status === 400, 'ổ đĩa không tồn tại -> lỗi', r.status);
    r = await req('GET', '/api/storage?path=' + encodeURIComponent('/@drive/C:'));
    ok(r.status === 200 && r.data.total > 0, 'dung lượng ổ C:', r.data && r.data.total);
    r = await req('GET', '/api/stat?path=' + encodeURIComponent('/@drive/C:'));
    ok(r.status === 200 && r.data.dir === true && /Ổ đĩa C:/.test(r.data.name), 'stat gốc ổ đĩa', r.data);
    // thao tác ghi trong thư mục tạm thông qua đường dẫn ổ đĩa
    const driveHome = '/@drive/' + TMP[0].toUpperCase() + ':' + TMP.slice(2).replace(/\\/g, '/');
    r = await req('POST', '/api/mkdir', { body: { dir: driveHome + '/root', name: 'thu-muc-tren-o' } });
    ok(r.status === 200 && r.data.path === driveHome + '/root/thu-muc-tren-o', 'mkdir qua đường dẫn ổ đĩa', r.data);
    ok(fs.existsSync(path.join(ROOT, 'thu-muc-tren-o')), 'thư mục được tạo trên đĩa');
    r = await req('POST', '/api/upload?dir=' + encodeURIComponent(driveHome + '/root/thu-muc-tren-o') + '&name=' + encodeURIComponent('o.txt'), { raw: Buffer.from('qua o dia') });
    ok(r.status === 200, 'upload qua đường dẫn ổ đĩa', r.data);
    r = await req('GET', '/api/text?path=' + encodeURIComponent(driveHome + '/root/thu-muc-tren-o/o.txt'));
    ok(r.status === 200 && r.data.text === 'qua o dia', 'đọc tệp qua đường dẫn ổ đĩa', r.data);
    r = await req('POST', '/api/rename', { body: { path: driveHome + '/root/thu-muc-tren-o/o.txt', name: 'o-doi-ten.txt' } });
    ok(r.status === 200 && r.data.path === driveHome + '/root/thu-muc-tren-o/o-doi-ten.txt', 'rename qua đường dẫn ổ đĩa', r.data);
    r = await req('GET', '/api/zip?path=' + encodeURIComponent(driveHome + '/root/thu-muc-tren-o'));
    ok(r.status === 200 && r.data[0] === 0x50 && r.data[1] === 0x4b, 'zip thư mục trên ổ đĩa', r.status);
    r = await req('POST', '/api/mkdir', { body: { dir: driveHome, name: 'other' } });
    ok(r.status === 200 && r.data.path === driveHome + '/other', 'mkdir other qua đường dẫn ổ đĩa', r.data);
    r = await req('POST', '/api/copy', { body: { paths: [driveHome + '/root/thu-muc-tren-o'], dest: driveHome + '/other' } });
    ok(r.status === 200 && r.data.ok && fs.existsSync(path.join(TMP, 'other', 'thu-muc-tren-o', 'o-doi-ten.txt')) && fs.existsSync(path.join(ROOT, 'thu-muc-tren-o')), 'copy thư mục giữa 2 nơi qua đường dẫn ổ đĩa', r.data);
    r = await req('POST', '/api/move', { body: { paths: [driveHome + '/other/thu-muc-tren-o'], dest: driveHome + '/root' } });
    ok(r.status === 409 && r.data.conflicts && r.data.conflicts[0] === driveHome + '/other/thu-muc-tren-o', 'move trùng tên sang chỗ khác trên ổ đĩa -> conflicts', r.data);
    r = await req('POST', '/api/move', { body: { paths: [driveHome + '/other/thu-muc-tren-o'], dest: driveHome + '/root', overwrite: true } });
    ok(r.status === 200 && r.data.ok && !fs.existsSync(path.join(TMP, 'other', 'thu-muc-tren-o')) && fs.existsSync(path.join(ROOT, 'thu-muc-tren-o', 'o-doi-ten.txt')), 'move ghi đè qua đường dẫn ổ đĩa', r.data);
    r = await req('POST', '/api/delete', { body: { paths: [driveHome + '/root/thu-muc-tren-o', driveHome + '/other'] } });
    ok(r.status === 200 && r.data.ok && !fs.existsSync(path.join(ROOT, 'thu-muc-tren-o')) && !fs.existsSync(path.join(TMP, 'other')), 'delete qua đường dẫn ổ đĩa', r.data);
    // bảo vệ gốc ổ đĩa
    r = await req('POST', '/api/delete', { body: { paths: ['/@drive/C:'] } });
    ok(r.status === 400 && r.data.ok === false && fs.existsSync('C:\\'), 'không thể xóa gốc ổ đĩa', r.data);
    r = await req('POST', '/api/rename', { body: { path: '/@drive/C:', name: 'xyz' } });
    ok(r.status === 400, 'không thể đổi tên gốc ổ đĩa', r.status);
    r = await req('POST', '/api/move', { body: { paths: ['/@drive/C:'], dest: '/' } });
    ok(r.status === 400, 'không thể di chuyển gốc ổ đĩa', r.status);
    r = await req('GET', '/api/search?path=' + encodeURIComponent(driveHome + '/root/docs') + '&q=b.txt');
    ok(r.status === 200 && r.data.results.some((x) => x.path === driveHome + '/root/docs/nested/b.txt'), 'search trong ổ đĩa trả đường dẫn ảo đúng', r.data);
  } else {
    ok(r.data.drivesEnabled === false && r.data.drives.length === 0, 'không phải Windows: không có danh sách ổ đĩa', r.data);
    r = await req('GET', '/api/list?path=' + encodeURIComponent('/@drive/C:'));
    ok(r.status === 403 || r.status === 404 || r.status === 400, 'không phải Windows: chặn đường dẫn ổ đĩa', r.status);
  }

  console.log('== Thùng rác & khôi phục ==');
  r = await req('GET', '/api/trash');
  const trash0 = (r.data && r.data.items) || [];
  ok(r.status === 200 && trash0.some((x) => x.name === 'Thư mục mới' && x.originalPath === '/Thư mục mới' && x.dir === true), 'thùng rác có thư mục đã xóa', trash0.map((x) => x.name));
  const tHello = trash0.find((x) => x.originalPath === '/docs/hello.txt');
  ok(!!tHello && tHello.dir === false && tHello.size > 0, 'thùng rác có tệp đã xóa kèm dung lượng', tHello);
  r = await req('GET', '/api/list?path=/');
  const trashEntry = r.data.entries.find((e) => e.name === '.filebox-trash');
  ok(!!trashEntry && trashEntry.hidden === true && trashEntry.dir === true, 'thư mục thùng rác bị ẩn khỏi danh sách', trashEntry);
  // khôi phục tệp
  r = await req('POST', '/api/restore', { body: { ids: [tHello.id] } });
  ok(r.status === 200 && r.data.ok && r.data.results[0].path === '/docs/hello.txt', 'khôi phục tệp về vị trí cũ', r.data);
  ok(fs.existsSync(path.join(ROOT, 'docs', 'hello.txt')) && (await fsp.readFile(path.join(ROOT, 'docs', 'hello.txt'), 'utf8')).startsWith('Xin chào'), 'tệp khôi phục có nội dung đúng');
  ok((await req('GET', '/api/trash')).data.items.every((x) => x.id !== tHello.id), 'mục đã khôi phục không còn trong thùng rác');
  // khôi phục khi trùng tên -> 409, rồi ghi đè
  const tFolder = trash0.find((x) => x.originalPath === '/Thư mục mới');
  await fsp.mkdir(path.join(ROOT, 'Thư mục mới'));
  await fsp.writeFile(path.join(ROOT, 'Thư mục mới', 'moi.txt'), 'moi');
  r = await req('POST', '/api/restore', { body: { ids: [tFolder.id] } });
  ok(r.status === 409 && r.data.conflicts && r.data.conflicts[0] === tFolder.id, 'khôi phục trùng tên -> 409 + conflicts', r.data);
  r = await req('POST', '/api/restore', { body: { ids: [tFolder.id], overwrite: true } });
  ok(r.status === 200 && r.data.ok && fs.existsSync(path.join(ROOT, 'Thư mục mới', 'docs', 'nested', 'b.txt')) && !fs.existsSync(path.join(ROOT, 'Thư mục mới', 'moi.txt')), 'khôi phục ghi đè thay thế mục hiện có', r.data);
  // khôi phục tự tạo lại thư mục cha đã mất
  await req('POST', '/api/mkdir', { body: { dir: '/', name: 'rtmp' } });
  await req('POST', '/api/upload?dir=' + encodeURIComponent('/rtmp') + '&name=deep.txt', { raw: Buffer.from('deep') });
  r = await req('POST', '/api/delete', { body: { paths: ['/rtmp/deep.txt'] } });
  const deepTrashId = r.data.results[0].trashId;
  ok(r.status === 200 && r.data.ok && typeof deepTrashId === 'string' && !fs.existsSync(path.join(ROOT, 'rtmp', 'deep.txt')), 'xóa tệp chuyển vào thùng rác (trả về trashId)', r.data);
  r = await req('POST', '/api/delete', { body: { paths: ['/rtmp'], permanent: true } });
  ok(r.status === 200 && r.data.ok && r.data.results[0].permanent === true && !fs.existsSync(path.join(ROOT, 'rtmp')), 'xóa vĩnh viễn (permanent) không qua thùng rác');
  r = await req('POST', '/api/restore', { body: { ids: [deepTrashId] } });
  ok(r.status === 200 && r.data.ok && fs.existsSync(path.join(ROOT, 'rtmp', 'deep.txt')), 'khôi phục tự tạo lại thư mục cha đã bị xóa', r.data);
  // xóa nhiều mục cùng lúc -> hoàn tác cả lô
  await fsp.writeFile(path.join(ROOT, 'rtmp', 'f1.txt'), '1');
  await fsp.writeFile(path.join(ROOT, 'rtmp', 'f2.txt'), '2');
  r = await req('POST', '/api/delete', { body: { paths: ['/rtmp/f1.txt', '/rtmp/f2.txt'] } });
  const ids2 = r.data.results.map((x) => x.trashId);
  ok(r.status === 200 && ids2.length === 2 && ids2.every(Boolean), 'xóa nhiều tệp trả về trashId cho từng mục', r.data);
  r = await req('POST', '/api/restore', { body: { ids: ids2 } });
  ok(r.status === 200 && r.data.ok && fs.existsSync(path.join(ROOT, 'rtmp', 'f1.txt')) && fs.existsSync(path.join(ROOT, 'rtmp', 'f2.txt')), 'hoàn tác cả lô nhiều tệp', r.data);
  // xóa vĩnh viễn 1 mục trong thùng rác
  r = await req('POST', '/api/delete', { body: { paths: ['/rtmp/f1.txt'] } });
  const idDel = r.data.results[0].trashId;
  r = await req('POST', '/api/trash/empty', { body: { ids: [idDel] } });
  ok(r.status === 200 && r.data.ok && r.data.removed === 1 && (await req('GET', '/api/trash')).data.items.every((x) => x.id !== idDel), 'xóa vĩnh viễn một mục trong thùng rác', r.data);
  ok(!fs.existsSync(path.join(ROOT, 'rtmp', 'f1.txt')), 'mục bị xóa vĩnh viễn không quay lại được');
  // không cho xóa trực tiếp thư mục thùng rác
  r = await req('POST', '/api/delete', { body: { paths: ['/.filebox-trash'] } });
  ok(r.status === 400 && r.data.ok === false && fs.existsSync(path.join(ROOT, '.filebox-trash')), 'chặn xóa trực tiếp thư mục thùng rác', r.data);
  // dọn sạch thùng rác
  const beforeEmpty = (await req('GET', '/api/trash')).data.items.length;
  r = await req('POST', '/api/trash/empty', { body: {} });
  ok(r.status === 200 && r.data.ok && r.data.removed === beforeEmpty && beforeEmpty > 0, 'dọn sạch thùng rác', r.data);
  const afterEmpty = (await req('GET', '/api/trash')).data.items;
  ok(afterEmpty.length === 0, 'thùng rác trống sau khi dọn', afterEmpty);
  ok(!fs.existsSync(path.join(ROOT, '.filebox-trash', trash0[0].id.split('|')[1])), 'thư mục lô trong thùng rác đã bị xóa khỏi đĩa');
  await req('POST', '/api/delete', { body: { paths: ['/rtmp'], permanent: true } });

  console.log('== Sửa tệp văn bản ==');
  const helloBefore = (await req('GET', '/api/stat?path=/hello.txt')).data;
  r = await req('POST', '/api/write', { body: { path: '/hello.txt', content: 'abc', expectedMtime: helloBefore.mtime - 100000 } });
  ok(r.status === 409, 'ghi khi tệp đã bị sửa từ nơi khác (sai expectedMtime) -> 409', r.status);
  r = await req('POST', '/api/write', { body: { path: '/hello.txt', content: 'Nội dung đã sửa\nDòng 2\n', expectedMtime: helloBefore.mtime } });
  ok(r.status === 200 && r.data.ok && r.data.size === Buffer.byteLength('Nội dung đã sửa\nDòng 2\n'), 'ghi nội dung mới vào tệp', r.data);
  r = await req('GET', '/api/text?path=/hello.txt');
  ok(r.data.text === 'Nội dung đã sửa\nDòng 2\n', 'nội dung sau khi sửa đọc lại đúng');
  r = await req('POST', '/api/write', { body: { path: '/docs', content: 'x' } });
  ok(r.status === 400, 'không sửa được thư mục', r.status);
  r = await req('POST', '/api/write', { body: { path: '/khong-co.txt', content: 'x' } });
  ok(r.status === 404, 'sửa tệp không tồn tại -> 404', r.status);
  r = await req('POST', '/api/write', { body: { path: '/hello.txt', content: 'x'.repeat(2 * 1024 * 1024 + 10) } });
  ok(r.status === 413, 'nội dung quá 2MB -> 413', r.status);
  r = await req('POST', '/api/write', { body: { path: '../thoat.txt', content: 'x' } });
  ok(r.status === 400, 'ghi ra ngoài thư mục gốc bị chặn', r.status);
  r = await req('POST', '/api/write', { body: { path: '/hello.txt', content: 'Xin chào thế giới!\nDòng 2 tiếng Việt có dấu.\n' } });
  ok(r.status === 200, 'khôi phục nội dung hello.txt');

  console.log('== Giải nén ZIP ==');
  {
    function crc32buf(buf) {
      const t = new Uint32Array(256);
      for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
      let c = 0xFFFFFFFF;
      for (const b of buf) c = t[(c ^ b) & 255] ^ (c >>> 8);
      return (c ^ 0xFFFFFFFF) >>> 0;
    }
    function makeStoreZip(entries) {
      const locals = [], centrals = [];
      let offset = 0;
      for (const e of entries) {
        const name = Buffer.from(e.name, 'utf8');
        const data = e.data || Buffer.alloc(0);
        const c = crc32buf(data);
        const lh = Buffer.alloc(30);
        lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x0800, 6); lh.writeUInt16LE(0, 8);
        lh.writeUInt16LE(0, 10); lh.writeUInt16LE(0x21, 12); lh.writeUInt32LE(c, 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(data.length, 22);
        lh.writeUInt16LE(name.length, 26); lh.writeUInt16LE(0, 28);
        locals.push(lh, name, data);
        const ch = Buffer.alloc(46);
        ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x0800, 8); ch.writeUInt16LE(0, 10);
        ch.writeUInt16LE(0, 12); ch.writeUInt16LE(0x21, 14); ch.writeUInt32LE(c, 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(data.length, 24);
        ch.writeUInt16LE(name.length, 28); ch.writeUInt32LE(offset, 42);
        centrals.push(ch, name);
        offset += 30 + name.length + data.length;
      }
      const cd = Buffer.concat(centrals);
      const end = Buffer.alloc(22);
      end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
      end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
      return Buffer.concat([...locals, cd, end]);
    }
    const srcDir = path.join(TMP, 'zip-src');
    await fsp.mkdir(path.join(srcDir, 'sub', 'sâu'), { recursive: true });
    await fsp.writeFile(path.join(srcDir, 'một.txt'), 'Một hai ba');
    await fsp.writeFile(path.join(srcDir, 'sub', 'hai.txt'), 'nội dung hai '.repeat(500));
    await fsp.writeFile(path.join(srcDir, 'sub', 'sâu', 'ba.txt'), 'ba');
    await fsp.writeFile(path.join(srcDir, 'rỗng.txt'), Buffer.alloc(0));
    const zipFile = path.join(TMP, 'goi.zip');
    if (process.platform === 'win32') {
      const psr = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Compress-Archive -Path '${srcDir}\\*' -DestinationPath '${zipFile}' -Force`], { encoding: 'utf8' });
      ok(psr.status === 0 && fs.existsSync(zipFile), 'tạo tệp ZIP thử bằng Compress-Archive', psr.stderr);
    } else {
      spawnSync('zip', ['-qr', zipFile, '.'], { cwd: srcDir });
    }
    r = await req('POST', '/api/upload?dir=' + encodeURIComponent('/') + '&name=goi.zip', { raw: await fsp.readFile(zipFile) });
    ok(r.status === 200, 'tải goi.zip lên', r.data);
    r = await req('POST', '/api/unzip', { body: { path: '/goi.zip', dest: '/docs' } });
    ok(r.status === 200 && r.data.ok && r.data.extracted === 4, 'giải nén ZIP (thư mục lồng nhau, tên tiếng Việt, tệp rỗng)', r.data);
    ok(fs.readFileSync(path.join(ROOT, 'docs', 'một.txt'), 'utf8') === 'Một hai ba' && fs.readFileSync(path.join(ROOT, 'docs', 'sub', 'sâu', 'ba.txt'), 'utf8') === 'ba' && fs.statSync(path.join(ROOT, 'docs', 'rỗng.txt')).size === 0, 'các tệp giải nén có nội dung đúng');
    ok(fs.readFileSync(path.join(ROOT, 'docs', 'sub', 'hai.txt'), 'utf8') === 'nội dung hai '.repeat(500), 'tệp nén deflate giải nén đúng toàn bộ');
    r = await req('POST', '/api/unzip', { body: { path: '/goi.zip', dest: '/docs' } });
    ok(r.status === 409 && r.data.conflicts && r.data.conflicts.length >= 4, 'giải nén trùng tệp -> 409 + conflicts', r.data);
    r = await req('POST', '/api/unzip', { body: { path: '/goi.zip', dest: '/docs', overwrite: true } });
    ok(r.status === 200 && r.data.ok && r.data.extracted === 4, 'giải nén ghi đè overwrite=true', r.data);
    r = await req('POST', '/api/unzip', { body: { path: '/hello.txt', dest: '/' } });
    ok(r.status === 400, 'giải nén tệp không phải ZIP -> 400', r.status);
    r = await req('POST', '/api/unzip', { body: { path: '/goi.zip', dest: '/docs/một.txt' } });
    ok(r.status === 400, 'đích giải nén không phải thư mục -> 400', r.status);
    // ZIP độc hại: entry ../ và đường dẫn tuyệt đối
    const evilZip = makeStoreZip([
      { name: '../evil.txt', data: Buffer.from('evil') },
      { name: 'sub/../../evil2.txt', data: Buffer.from('evil2') },
      { name: '/abs.txt', data: Buffer.from('abs') },
      { name: 'an-toàn.txt', data: Buffer.from('ok') },
    ]);
    await req('POST', '/api/upload?dir=' + encodeURIComponent('/') + '&name=evil.zip', { raw: evilZip });
    r = await req('POST', '/api/unzip', { body: { path: '/evil.zip', dest: '/docs' } });
    ok(r.status === 200 && r.data.ok && r.data.extracted === 1 && r.data.skipped.length === 3, 'ZIP chứa đường dẫn nguy hiểm: bỏ qua entry xấu, vẫn giải nén entry an toàn', r.data);
    ok(!fs.existsSync(path.join(TMP, 'evil.txt')) && !fs.existsSync(path.join(ROOT, 'evil.txt')) && !fs.existsSync(path.join(ROOT, 'evil2.txt')) && !fs.existsSync('C:\\abs.txt'), 'không có tệp nào bị ghi ra ngoài thư mục đích (chặn zip-slip)');
    ok(fs.existsSync(path.join(ROOT, 'docs', 'an-toàn.txt')), 'entry an toàn trong ZIP độc hại vẫn được giải nén');
  }

  console.log('== Tệp tĩnh ==');
  r = await req('GET', '/', { auth: false });
  ok(r.status === 200 && r.data.toString().includes('FileBox'), 'GET / trả index.html');
  r = await req('GET', '/app.js', { auth: false });
  ok(r.status === 200, 'GET /app.js');
  r = await req('GET', '/style.css', { auth: false });
  ok(r.status === 200, 'GET /style.css');
  r = await req('GET', '/..%2fserver.js', { auth: false });
  ok(r.status === 403 || r.status === 404, 'chặn đọc server.js qua static', r.status);

  console.log('== Đăng xuất ==');
  r = await req('POST', '/api/logout', { body: {} });
  ok(r.status === 200, 'logout');
  r = await req('GET', '/api/list?path=/');
  ok(r.status === 401, 'sau logout cookie cũ không dùng được', r.status);

  console.log('== Tùy chọn --no-drives ==');
  {
    const PORT2 = 18092, BASE2 = `http://127.0.0.1:${PORT2}`;
    const srv2 = spawn(process.execPath, ['server.js', '--port', String(PORT2), '--root', ROOT, '--pass', PASS, '--host', '127.0.0.1', '--no-drives'], { cwd: PROJECT, stdio: 'ignore' });
    try {
      let up = false;
      for (let i = 0; i < 50; i++) { try { const x = await fetch(BASE2 + '/api/me'); if (x.ok) { up = true; break; } } catch { /* chờ */ } await new Promise((r) => setTimeout(r, 150)); }
      ok(up, 'khởi động server --no-drives');
      const lr = await fetch(BASE2 + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-FM': '1' }, body: JSON.stringify({ password: PASS }) });
      const ck = (lr.headers.get('set-cookie') || '').split(';')[0];
      const p2 = await (await fetch(BASE2 + '/api/places', { headers: { Cookie: ck } })).json();
      ok(p2.drivesEnabled === false && p2.drives.length === 0, '--no-drives: không trả danh sách ổ đĩa', p2.drives);
      if (process.platform === 'win32') {
        const d2 = await fetch(BASE2 + '/api/list?path=' + encodeURIComponent('/@drive/C:'), { headers: { Cookie: ck } });
        ok(d2.status === 403, '--no-drives: chặn /@drive/C: -> 403', d2.status);
      }
    } finally { srv2.kill(); }
  }
} catch (e) {
  fail++;
  console.error('LỖI TEST:', e);
} finally {
  srv.kill();
  await new Promise((r) => setTimeout(r, 300));
  if (/\[Lỗi\]/.test(srvLog)) console.log('--- server log ---\n' + srvLog.slice(0, 2000));
  console.log(`\nKẾT QUẢ: ${pass} pass, ${fail} fail`);
  process.exit(fail ? 1 : 0);
}
