/* FileBox — logic giao diện (vanilla JS, không phụ thuộc thư viện) */
(function () {
  'use strict';

  // =========================================================================
  // Tiện ích chung
  // =========================================================================
  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.prototype.slice.call((root || document).querySelectorAll(sel));
  const enc = encodeURIComponent;

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, String(v)); } catch { /* bỏ qua */ } },
  };

  function normalizeVp(p) {
    return '/' + String(p == null ? '' : p).split('/').filter((s) => s && s !== '.').join('/');
  }
  // ---- Ổ đĩa Windows: đường dẫn ảo /@drives (trang tổng hợp) và /@drive/C:/... ----
  const DRIVES_HOME = '/@drives';
  const DRIVE_VP_RE = /^\/@drive\/([A-Za-z]):(?:\/(.*))?$/;
  function isDriveRootPath(vp) {
    const m = DRIVE_VP_RE.exec(normalizeVp(vp));
    return !!m && !m[2];
  }
  function isTopRoot(vp) {
    return vp === '/' || vp === DRIVES_HOME || isDriveRootPath(vp);
  }
  function isDriveListPath(vp) {
    return vp === DRIVES_HOME;
  }
  // ---- Thùng rác: trang ảo /@trash ----
  const TRASH_HOME = '/@trash';
  function isTrashView() {
    return !state.search && state.path === TRASH_HOME;
  }
  // Chế độ chỉ đọc (không tạo/tải lên/kéo thả): tìm kiếm, trang ổ đĩa, thùng rác
  function isReadOnlyView() {
    return !!state.search || isDriveListPath(state.path) || isTrashView();
  }
  // Có chọn dòng được không (bình thường và trong thùng rác)
  function canSelectHere() {
    return !state.search && !isDriveListPath(state.path);
  }
  // Hash URL dễ đọc: giữ nguyên '@' và ':' (VD: #/@drive/D:/Users)
  function pathToHash(p) {
    return '#' + p.split('/').map((s) => enc(s).replace(/%40/g, '@').replace(/%3A/g, ':')).join('/');
  }
  function parentOf(p) {
    const n = normalizeVp(p);
    if (n === DRIVES_HOME || n === TRASH_HOME) return '/';
    if (isDriveRootPath(n)) return DRIVES_HOME;
    const i = n.lastIndexOf('/');
    return i <= 0 ? '/' : n.slice(0, i);
  }
  function joinVp(base, name) {
    const b = normalizeVp(base);
    return (b === '/' ? '' : b) + '/' + name;
  }
  function baseName(p) {
    const n = normalizeVp(p);
    return n.slice(n.lastIndexOf('/') + 1);
  }

  function fmtSize(n) {
    if (n == null || isNaN(n)) return '';
    if (n < 1024) return n + ' B';
    const units = ['KB', 'MB', 'GB', 'TB'];
    let v = n / 1024, i = 0;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
    const s = v >= 100 ? String(Math.round(v)) : v >= 10 ? v.toFixed(1) : v.toFixed(2);
    return s.replace(/\.0+$/, '') + ' ' + units[i];
  }

  function fmtDate(ms) {
    const d = new Date(ms), now = new Date();
    const pad = (x) => String(x).padStart(2, '0');
    const time = pad(d.getHours()) + ':' + pad(d.getMinutes());
    const day = (x) => x.getFullYear() + '-' + x.getMonth() + '-' + x.getDate();
    if (day(d) === day(now)) return 'Hôm nay ' + time;
    const y = new Date(now); y.setDate(now.getDate() - 1);
    if (day(d) === day(y)) return 'Hôm qua ' + time;
    if (d.getFullYear() === now.getFullYear()) return pad(d.getDate()) + '/' + pad(d.getMonth() + 1) + ' ' + time;
    return pad(d.getDate()) + '/' + pad(d.getMonth() + 1) + '/' + d.getFullYear();
  }

  function fmtFullDate(ms) {
    try { return new Date(ms).toLocaleString('vi-VN', { dateStyle: 'medium', timeStyle: 'medium' }); } catch { return new Date(ms).toLocaleString(); }
  }

  async function api(url, opts) {
    opts = opts || {};
    const init = { method: opts.method || 'GET', headers: { 'X-FM': '1' }, credentials: 'same-origin' };
    if (opts.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }
    let res;
    try {
      res = await fetch(url, init);
    } catch {
      throw new Error('Không kết nối được tới máy chủ');
    }
    let data = null;
    try { data = await res.json(); } catch { /* không phải JSON */ }
    if (res.status === 401) {
      showLogin();
      const e = new Error((data && data.error) || 'Phiên đăng nhập đã hết hạn');
      e.status = 401;
      throw e;
    }
    if (!res.ok) {
      const e = new Error((data && data.error) || ('Lỗi ' + res.status));
      e.status = res.status;
      e.data = data;
      throw e;
    }
    return data;
  }

  // =========================================================================
  // Biểu tượng (SVG nội tuyến)
  // =========================================================================
  const ICONS = {
    menu: '<line x1="4" y1="7" x2="20" y2="7"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="17" x2="20" y2="17"/>',
    search: '<circle cx="11" cy="11" r="7"/><line x1="20" y1="20" x2="16.5" y2="16.5"/>',
    x: '<line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    moon: '<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>',
    logout: '<path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3"/><path d="M10 17l-5-5 5-5"/><line x1="5" y1="12" x2="15" y2="12"/>',
    eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>',
    'eye-off': '<path d="M3 3l18 18"/><path d="M10.6 5.2A10.6 10.6 0 0 1 12 5c6.4 0 10 7 10 7a17.6 17.6 0 0 1-3.4 4.3"/><path d="M6.5 6.8C3.9 8.5 2 12 2 12s3.6 7 10 7c1.7 0 3.3-.5 4.6-1.2"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
    'folder-solid': '<path fill="currentColor" stroke="none" d="M3 6.5A2.5 2.5 0 0 1 5.5 4h3.7c.66 0 1.3.26 1.77.73L12.3 6h6.2A2.5 2.5 0 0 1 21 8.5v9A2.5 2.5 0 0 1 18.5 20h-13A2.5 2.5 0 0 1 3 17.5z"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2.2 2.2H19a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    'folder-plus': '<path d="M3 7a2 2 0 0 1 2-2h4l2.2 2.2H19a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><line x1="12" y1="11" x2="12" y2="16"/><line x1="9.5" y1="13.5" x2="14.5" y2="13.5"/>',
    'folder-up': '<path d="M3 7a2 2 0 0 1 2-2h4l2.2 2.2H19a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 16v-5"/><path d="M9.5 13.5L12 11l2.5 2.5"/>',
    'file-plus': '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/><line x1="12" y1="11" x2="12" y2="17"/><line x1="9" y1="14" x2="15" y2="14"/>',
    upload: '<path d="M12 16V4"/><path d="M7 9l5-5 5 5"/><path d="M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/>',
    download: '<path d="M12 4v12"/><path d="M7 11l5 5 5-5"/><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>',
    'arrow-left': '<path d="M19 12H5"/><path d="M11 6l-6 6 6 6"/>',
    'arrow-right': '<path d="M5 12h14"/><path d="M13 6l6 6-6 6"/>',
    'arrow-up': '<path d="M12 19V5"/><path d="M6 11l6-6 6 6"/>',
    refresh: '<path d="M20 11a8 8 0 0 0-14.9-3.5"/><path d="M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14.9 3.5"/><path d="M20 20v-4h-4"/>',
    grid: '<rect x="4" y="4" width="7" height="7" rx="1"/><rect x="13" y="4" width="7" height="7" rx="1"/><rect x="4" y="13" width="7" height="7" rx="1"/><rect x="13" y="13" width="7" height="7" rx="1"/>',
    list: '<line x1="9" y1="6" x2="20" y2="6"/><line x1="9" y1="12" x2="20" y2="12"/><line x1="9" y1="18" x2="20" y2="18"/><circle cx="5" cy="6" r="1.2" fill="currentColor" stroke="none"/><circle cx="5" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="5" cy="18" r="1.2" fill="currentColor" stroke="none"/>',
    'chevron-right': '<path d="M9 5l7 7-7 7"/>',
    'chevron-left': '<path d="M15 5l-7 7 7 7"/>',
    'chevron-up': '<path d="M5 15l7-7 7 7"/>',
    'chevron-down': '<path d="M5 9l7 7 7-7"/>',
    dots: '<circle cx="12" cy="5" r="1.7" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.7" fill="currentColor" stroke="none"/><circle cx="12" cy="19" r="1.7" fill="currentColor" stroke="none"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    alert: '<path d="M12 3l9.5 17h-19z"/><line x1="12" y1="10" x2="12" y2="14"/><circle cx="12" cy="17" r=".9" fill="currentColor" stroke="none"/>',
    info: '<circle cx="12" cy="12" r="9"/><line x1="12" y1="11" x2="12" y2="16"/><circle cx="12" cy="8" r=".9" fill="currentColor" stroke="none"/>',
    trash: '<path d="M4 7h16"/><path d="M9 7V4h6v3"/><path d="M6 7l1 13h10l1-13"/><line x1="10" y1="11" x2="10" y2="16"/><line x1="14" y1="11" x2="14" y2="16"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>',
    copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
    cut: '<circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8 16l10-12"/><path d="M16 16L6 4"/>',
    paste: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V3h6v1"/><path d="M9 11h6M9 15h4"/>',
    zip: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M10.5 3v2h3V3M10.5 7h3M10.5 10h3"/><rect x="10" y="13.5" width="4" height="4.5" rx=".8"/>',
    external: '<path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M18 14v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4"/>',
    link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3A4 4 0 0 0 13 5.3l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3A4 4 0 0 0 11 18.7l1-1"/>',
    open: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1"/><path d="M3 10h18l-2 9H5z"/>',
    image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.6"/><path d="M21 15l-5-5L6 20"/>',
    video: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M10 9.2v5.6l4.6-2.8z" fill="currentColor" stroke="none"/>',
    audio: '<path d="M9 18V6l11-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/>',
    archive: '<path d="M4 8h16v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/><path d="M3 4h18v4H3z"/><line x1="10" y1="12" x2="14" y2="12"/>',
    code: '<path d="M8 8l-4 4 4 4"/><path d="M16 8l4 4-4 4"/><path d="M13.5 5l-3 14"/>',
    text: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/><line x1="9" y1="12" x2="15" y2="12"/><line x1="9" y1="15.5" x2="15" y2="15.5"/>',
    pdf: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/><path d="M9 17v-4h1.4a1.3 1.3 0 0 1 0 2.6H9M13 17v-4h1a1.6 1.6 0 0 1 0 4z" stroke-width="1.3"/>',
    doc: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/><line x1="9" y1="12" x2="15" y2="12"/><line x1="9" y1="15.5" x2="15" y2="15.5"/><line x1="9" y1="19" x2="12.5" y2="19"/>',
    sheet: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/><rect x="9" y="12" width="6.5" height="6" rx=".5" stroke-width="1.3"/><path d="M9 15h6.5M12.2 12v6" stroke-width="1.3"/>',
    ppt: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/><line x1="10" y1="18" x2="10" y2="14.5"/><line x1="12.5" y1="18" x2="12.5" y2="12"/><line x1="15" y1="18" x2="15" y2="15.5"/>',
    exe: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M8 9l3 3-3 3"/><line x1="12.5" y1="15.5" x2="16" y2="15.5"/>',
    file: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/>',
    pc: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
    restore: '<path d="M3 12a9 9 0 1 0 2.8-6.4"/><path d="M3 4v5h5"/>',
    extract: '<rect x="5" y="3" width="14" height="8" rx="2"/><path d="M10.5 3v2h3V3M10.5 6.5h3"/><path d="M12 11v8"/><path d="M8.5 15.5L12 19l3.5-3.5"/>',
    drive: '<rect x="3" y="13" width="18" height="7" rx="2"/><path d="M5.5 13L8 5.5h8L18.5 13"/><circle cx="17" cy="16.5" r="1" fill="currentColor" stroke="none"/><circle cx="7" cy="16.5" r=".7" fill="currentColor" stroke="none"/>',
  };

  function svgIcon(name) {
    const p = ICONS[name] || ICONS.file;
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + p + '</svg>';
  }
  function iconSpan(name, cls) {
    return '<span class="ico ' + (cls || '') + '">' + svgIcon(name) + '</span>';
  }

  // =========================================================================
  // Phân loại tệp
  // =========================================================================
  const EXT_KIND = {};
  const addKind = (kind, list) => list.split(' ').forEach((e) => { EXT_KIND[e] = kind; });
  addKind('image', 'jpg jpeg png gif webp bmp ico svg avif heic heif tif tiff psd');
  addKind('video', 'mp4 webm mkv mov avi m4v ogv flv wmv mpg mpeg 3gp ts');
  addKind('audio', 'mp3 wav ogg oga m4a flac aac opus wma mid midi');
  addKind('archive', 'zip rar 7z tar gz bz2 xz tgz iso cab zst lz4');
  addKind('code', 'js mjs cjs ts tsx jsx json html htm css scss sass less py java c cpp cc h hpp cs go rs rb php swift kt kts sql sh bash zsh bat cmd ps1 yml yaml xml toml vue svelte lua dart r pl');
  addKind('text', 'txt md markdown log csv tsv ini cfg conf env gitignore editorconfig rst tex');
  addKind('pdf', 'pdf');
  addKind('doc', 'doc docx odt rtf pages');
  addKind('sheet', 'xls xlsx ods numbers');
  addKind('ppt', 'ppt pptx odp key');
  addKind('exe', 'exe msi dll apk deb rpm appimage dmg bin jar');

  const KIND_ICON = {
    folder: 'folder-solid', image: 'image', video: 'video', audio: 'audio', archive: 'archive', code: 'code',
    text: 'text', pdf: 'pdf', doc: 'doc', sheet: 'sheet', ppt: 'ppt', exe: 'exe', file: 'file',
  };

  function extOf(name) {
    const i = name.lastIndexOf('.');
    return i > 0 ? name.slice(i + 1).toLowerCase() : '';
  }
  function kindOf(name) { return EXT_KIND[extOf(name)] || 'file'; }
  // Loại tệp có thể mở trình sửa văn bản (việc kiểm tra nhị phân/UTF-8 diễn ra khi tải nội dung)
  function isTextEditableName(name) {
    const k = kindOf(name);
    return k === 'code' || k === 'text' || k === 'file';
  }

  const PV_IMG = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'ico', 'svg', 'avif']);
  const PV_VIDEO = new Set(['mp4', 'webm', 'ogv', 'mov', 'm4v', 'mkv']);
  const PV_AUDIO = new Set(['mp3', 'wav', 'ogg', 'oga', 'm4a', 'aac', 'flac', 'opus']);

  const PLACE_META = {
    '/': { icon: 'pc', cls: 'p-home' },
    '/Desktop': { icon: 'pc', cls: 'p-desktop' },
    '/Documents': { icon: 'doc', cls: 'p-docs' },
    '/Downloads': { icon: 'download', cls: 'p-down' },
    '/Pictures': { icon: 'image', cls: 'p-pics' },
    '/Music': { icon: 'audio', cls: 'p-music' },
    '/Videos': { icon: 'video', cls: 'p-video' },
  };

  // =========================================================================
  // Trạng thái
  // =========================================================================
  const state = {
    path: '/',
    entries: [],
    loading: false,
    error: null,
    view: store.get('fm_view', 'list') === 'grid' ? 'grid' : 'list',
    sortKey: store.get('fm_sort', 'name'),
    sortDir: Number(store.get('fm_sortdir', '1')) || 1,
    showHidden: store.get('fm_hidden', '0') === '1',
    selected: new Set(),
    clipboard: null,
    hist: ['/'],
    hi: 0,
    search: null,
    preview: null,
    places: [{ label: 'Máy chủ', path: '/' }],
    drives: [],
    rootName: 'Máy chủ',
    platform: 'win32',
    authDisabled: false,
    lastClickIdx: -1,
    started: false,
    loadSeq: 0,
    pendingPath: null,
  };
  let previewToken = 0;
  let ctxItems = [];

  function saveState() {
    store.set('fm_view', state.view);
    store.set('fm_sort', state.sortKey);
    store.set('fm_sortdir', state.sortDir);
    store.set('fm_hidden', state.showHidden ? '1' : '0');
  }

  // =========================================================================
  // Thông báo & hộp thoại
  // =========================================================================
  // action (tùy chọn): { label: 'Hoàn tác', onClick: fn } → thông báo có nút bấm kèm theo
  function toast(msg, type, ms, action) {
    const el = document.createElement('div');
    el.className = 'toast ' + (type || 'info') + (action ? ' has-action' : '');
    const ic = type === 'ok' ? 'check' : (type === 'error' || type === 'warn') ? 'alert' : 'info';
    el.innerHTML = iconSpan(ic) + '<div class="t-msg">' + esc(msg) + '</div>' + (action ? '<button type="button" class="t-btn"></button>' : '');
    const box = $('#toasts');
    box.appendChild(el);
    // Giữ tối đa 4 thông báo, cái cũ nhất tự biến mất
    const old = $$('.toast', box);
    while (old.length > 4) old.shift().remove();
    const t = setTimeout(() => {
      el.classList.add('leaving');
      setTimeout(() => el.remove(), 200);
    }, ms || (type === 'error' ? 5200 : 3600));
    const dismiss = () => { clearTimeout(t); el.remove(); };
    el.addEventListener('click', dismiss);
    if (action) {
      const btn = $('.t-btn', el);
      btn.textContent = action.label;
      btn.addEventListener('click', (ev) => { ev.stopPropagation(); dismiss(); action.onClick(); });
    }
  }

  function dialog(opts) {
    return new Promise((resolve) => {
      const overlay = document.createElement('div');
      overlay.className = 'dialog-overlay';
      const btns = opts.buttons || [];
      overlay.innerHTML =
        '<div class="dialog" role="dialog" aria-modal="true">' +
          '<div class="dialog-head ' + (opts.danger ? 'danger' : '') + '">' + iconSpan(opts.icon || 'info') + '<span>' + esc(opts.title || '') + '</span></div>' +
          '<div class="dialog-body">' + (opts.bodyHtml || '') + '</div>' +
          '<div class="dialog-actions">' + btns.map((b, i) => '<button type="button" class="btn ' + (b.cls || '') + '" data-val="' + i + '">' + esc(b.label) + '</button>').join('') + '</div>' +
        '</div>';
      $('#dialog-root').appendChild(overlay);
      const finish = (v) => {
        overlay.remove();
        document.removeEventListener('keydown', onKey, true);
        resolve(v);
      };
      const onKey = (e) => {
        if (e.key === 'Escape') {
          // Chặn hẳn sự kiện để phím tắt toàn cục không xử lý nhầm sau khi hộp thoại đóng
          e.preventDefault(); e.stopImmediatePropagation(); e.stopPropagation();
          finish(null);
        } else if (e.key === 'Enter') {
          const p = overlay.querySelector('.btn-primary, .btn-danger');
          if (p) { e.preventDefault(); e.stopImmediatePropagation(); e.stopPropagation(); p.click(); }
        }
      };
      document.addEventListener('keydown', onKey, true);
      overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) finish(overlay.dataset.closing || null); });
      $$('[data-val]', overlay).forEach((btn) => btn.addEventListener('click', () => {
        const b = btns[Number(btn.dataset.val)];
        finish(b.value !== undefined ? b.value : b.label);
      }));
      const primary = overlay.querySelector('.btn-primary, .btn-danger') || overlay.querySelector('.btn');
      if (primary) primary.focus();
    });
  }

  function confirmDialog(opts) {
    const list = opts.items && opts.items.length
      ? '<ul class="dialog-list">' + opts.items.map((i) => '<li>' + esc(i) + '</li>').join('') + '</ul>'
      : '';
    return dialog({
      title: opts.title,
      icon: opts.icon || (opts.danger ? 'alert' : 'info'),
      danger: opts.danger,
      bodyHtml: (opts.messageHtml || '') + list,
      buttons: [
        { label: opts.cancelLabel || 'Hủy', value: false },
        { label: opts.okLabel || 'Đồng ý', value: true, cls: opts.danger ? 'btn-danger' : 'btn-primary' },
      ],
    }).then((v) => v === true);
  }

  function promptDialog(opts) {
    return new Promise((resolve) => {
      const overlay = document.createElement('div');
      overlay.className = 'dialog-overlay';
      const value = opts.value || '';
      overlay.innerHTML =
        '<div class="dialog" role="dialog" aria-modal="true">' +
          '<div class="dialog-head">' + iconSpan(opts.icon || 'edit') + '<span>' + esc(opts.title || '') + '</span></div>' +
          '<div class="dialog-body">' +
            (opts.label ? '<p>' + esc(opts.label) + '</p>' : '') +
            '<input type="text" id="dlg-input" value="' + esc(value) + '" placeholder="' + esc(opts.placeholder || '') + '" autocomplete="off" spellcheck="false">' +
            '<div class="dialog-error"></div>' +
          '</div>' +
          '<div class="dialog-actions">' +
            '<button type="button" class="btn" data-act="cancel">' + esc(opts.cancelLabel || 'Hủy') + '</button>' +
            '<button type="button" class="btn btn-primary" data-act="ok">' + esc(opts.okLabel || 'Xác nhận') + '</button>' +
          '</div>' +
        '</div>';
      $('#dialog-root').appendChild(overlay);
      const input = $('#dlg-input', overlay);
      const errEl = $('.dialog-error', overlay);
      const finish = (v) => {
        overlay.remove();
        document.removeEventListener('keydown', onKey, true);
        resolve(v);
      };
      const submit = () => {
        const v = input.value.trim();
        let err = null;
        if (!v) err = 'Tên không được để trống';
        else if (opts.validate) err = opts.validate(v);
        if (err) { errEl.textContent = err; input.focus(); return; }
        finish(v);
      };
      const onKey = (e) => {
        if (e.key === 'Escape') {
          // Chặn hẳn sự kiện để phím tắt toàn cục không xử lý nhầm sau khi hộp thoại đóng
          e.preventDefault(); e.stopImmediatePropagation(); e.stopPropagation();
          finish(null);
        } else if (e.key === 'Enter') {
          e.preventDefault(); e.stopImmediatePropagation(); e.stopPropagation();
          submit();
        }
      };
      document.addEventListener('keydown', onKey, true);
      overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) finish(null); });
      $('[data-act="cancel"]', overlay).addEventListener('click', () => finish(null));
      $('[data-act="ok"]', overlay).addEventListener('click', submit);
      input.focus();
      if (opts.selectBase) {
        const dot = value.lastIndexOf('.');
        input.setSelectionRange(0, dot > 0 ? dot : value.length);
      } else {
        input.select();
      }
    });
  }

  function askOverwrite(names, opts) {
    opts = opts || {};
    const shown = names.slice(0, 8);
    const more = names.length > shown.length ? '<li>… và ' + (names.length - shown.length) + ' mục khác</li>' : '';
    return dialog({
      title: opts.title || 'Đã tồn tại mục cùng tên',
      icon: 'alert',
      bodyHtml: '<p>' + (opts.lead || 'Các mục sau đã tồn tại trong thư mục đích:') + '</p>' +
        '<ul class="dialog-list">' + shown.map((n) => '<li>' + esc(n) + '</li>').join('') + more + '</ul>' +
        '<p>' + (opts.note || 'Ghi đè sẽ thay thế hoàn toàn nội dung cũ. Bạn muốn tiếp tục?') + '</p>',
      buttons: [
        { label: 'Hủy', value: null },
        { label: 'Bỏ qua', value: 'skip' },
        { label: opts.okLabel || 'Ghi đè', value: 'overwrite', cls: 'btn-primary' },
      ],
    });
  }

  // =========================================================================
  // Đăng nhập / đăng xuất
  // =========================================================================
  function showLoginError(msg) {
    const el = $('#login-error');
    el.textContent = msg;
    el.classList.remove('hidden');
  }
  function hideLoginError() { $('#login-error').classList.add('hidden'); }

  function showLogin() {
    $('#app').classList.add('hidden');
    $('#login-screen').classList.remove('hidden');
    if (state.preview) closePreview();
    hideCtxMenu();
    setTimeout(() => { const p = $('#login-pass'); if (p) p.focus(); }, 30);
  }

  function setLoginBusy(busy) {
    const btn = $('#login-btn');
    btn.disabled = busy;
    btn.textContent = busy ? 'Đang kiểm tra…' : 'Đăng nhập';
  }

  async function onLoginSubmit(e) {
    e.preventDefault();
    const pw = $('#login-pass').value;
    if (!pw) return;
    hideLoginError();
    setLoginBusy(true);
    try {
      await api('/api/login', { method: 'POST', body: { password: pw } });
      $('#login-pass').value = '';
      $('#login-screen').classList.add('hidden');
      await startApp();
    } catch (err) {
      showLoginError(err.status === 401 ? 'Mật khẩu không đúng. Vui lòng thử lại.' : err.message);
    } finally {
      setLoginBusy(false);
    }
  }

  function toggleLoginPassword() {
    const inp = $('#login-pass');
    const show = inp.type === 'password';
    inp.type = show ? 'text' : 'password';
    const ic = $('#login-toggle .ico');
    if (ic) ic.innerHTML = svgIcon(show ? 'eye-off' : 'eye');
    inp.focus();
  }

  async function logout() {
    try { await api('/api/logout', { method: 'POST', body: {} }); } catch { /* bỏ qua */ }
    location.hash = '';
    location.reload();
  }

  // =========================================================================
  // Khởi động ứng dụng
  // =========================================================================
  async function startApp() {
    $('#login-screen').classList.add('hidden');
    $('#app').classList.remove('hidden');
    if (!state.started) {
      state.started = true;
      await loadPlaces();
      refreshTrashBadge();
      const initial = parseHash() || '/';
      // Chuẩn hóa URL ban đầu để mọi mục trong lịch sử trình duyệt đều có hash đầy đủ
      try { history.replaceState(null, '', pathToHash(initial)); } catch { /* bỏ qua */ }
      state.hist = [initial];
      state.hi = 0;
      updateNavButtons();
      await loadDir(initial);
    }
  }

  function parseHash() {
    try {
      const h = location.hash.replace(/^#/, '');
      if (!h) return null;
      return normalizeVp(decodeURIComponent(h));
    } catch { return null; }
  }

  // ---- Thùng rác: tiện ích dữ liệu ----
  function trashItemToEntry(it) {
    return {
      name: it.name, path: 'trash:' + it.id, dir: !!it.dir, size: it.size || 0, mtime: it.deletedAt || 0,
      hidden: false, outside: false, symlink: false,
      trashId: it.id, originalPath: it.originalPath, mountLabel: it.mountLabel,
    };
  }
  function updateTrashBadge(n) {
    const b = $('#trash-badge');
    if (!b) return;
    b.textContent = n > 99 ? '99+' : String(n);
    b.classList.toggle('hidden', !(n > 0));
  }
  async function refreshTrashBadge() {
    try {
      const t = await api('/api/trash');
      updateTrashBadge((t.items || []).length);
    } catch { /* bỏ qua */ }
  }

  async function loadPlaces() {
    try {
      const data = await api('/api/places');
      state.places = data.places || state.places;
      state.drives = data.drives || [];
      state.rootName = data.rootName || 'Máy chủ';
      state.platform = data.platform || 'win32';
    } catch { /* dùng mặc định */ }
    renderPlaces();
  }

  function renderPlaces() {
    const el = $('#places');
    el.innerHTML = state.places.map((p) => {
      const m = PLACE_META[p.path] || { icon: 'folder', cls: '' };
      const active = !state.search && state.path === p.path;
      return '<button class="place ' + m.cls + (active ? ' active' : '') + '" data-nav="' + esc(p.path) + '">' + iconSpan(m.icon) + '<span>' + esc(p.label) + '</span></button>';
    }).join('');
    // Mục "Ổ đĩa" (chỉ có trên Windows khi không bật --no-drives)
    const section = $('#drive-section');
    const drivesEl = $('#drives');
    if (!section || !drivesEl) return;
    if (state.drives && state.drives.length) {
      section.classList.remove('hidden');
      let html = '<button class="place p-pc" data-nav="' + DRIVES_HOME + '">' + iconSpan('pc') + '<span>Máy tính</span></button>';
      html += state.drives.map((d) =>
        '<button class="place p-drive" data-nav="' + esc(d.path) + '" data-drive-root="1" title="' + esc(d.label || d.name) + '">' + iconSpan('drive') + '<span>' + esc(d.label || ('Ổ đĩa ' + d.name)) + '</span></button>'
      ).join('');
      drivesEl.innerHTML = html;
    } else {
      section.classList.add('hidden');
      drivesEl.innerHTML = '';
    }
    renderPlacesActive();
  }

  function renderPlacesActive() {
    $$('#sidebar .place').forEach((b) => {
      const nav = b.dataset.nav || '';
      let active;
      if (state.search) active = false;
      else if (b.dataset.driveRoot) active = state.path === nav || state.path.startsWith(nav + '/');
      else active = state.path === nav;
      b.classList.toggle('active', active);
    });
  }

  // =========================================================================
  // Điều hướng
  // =========================================================================
  function navigate(path, replace) {
    path = normalizeVp(path);
    hideCtxMenu();
    // Đang tải đúng thư mục này rồi (VD: nhấp đúp vào ổ đĩa ở trang Máy tính) -> bỏ qua lần lặp
    if (state.pendingPath === path && !replace) return;
    if (state.path === path && !state.search && !replace) { loadDir(path, { keepSelection: false }); return; }
    const hash = pathToHash(path);
    if (replace) {
      history.replaceState(null, '', hash);
      state.hist[state.hi] = path;
    } else {
      history.pushState(null, '', hash);
      state.hist = state.hist.slice(0, state.hi + 1);
      state.hist.push(path);
      state.hi = state.hist.length - 1;
    }
    updateNavButtons();
    loadDir(path, { keepSelection: false });
  }

  // Cập nhật vị trí trong lịch sử khi trình duyệt điều hướng back/forward
  function syncHistoryOnPop(path) {
    if (state.hi > 0 && state.hist[state.hi - 1] === path) { state.hi--; return; }
    if (state.hi < state.hist.length - 1 && state.hist[state.hi + 1] === path) { state.hi++; return; }
    state.hist = state.hist.slice(0, state.hi + 1);
    state.hist.push(path);
    state.hi = state.hist.length - 1;
  }

  function updateNavButtons() {
    $('#btn-back').disabled = state.hi <= 0;
    $('#btn-fwd').disabled = state.hi >= state.hist.length - 1;
    $('#btn-up').disabled = parentOf(state.path) === state.path && !state.search;
  }

  function showLoadingBar(on) {
    let bar = $('#loading-bar');
    if (on) {
      if (!bar) {
        bar = document.createElement('div');
        bar.id = 'loading-bar';
        bar.className = 'loading-bar';
        $('#file-area').appendChild(bar);
      }
    } else if (bar) {
      bar.remove();
    }
  }

  async function loadDir(path, opts) {
    opts = opts || {};
    path = normalizeVp(path);
    // Mỗi lần tải có số thứ tự riêng: phản hồi của yêu cầu cũ (về muộn) sẽ bị bỏ qua
    const seq = ++state.loadSeq;
    state.pendingPath = path;
    state.loading = true;
    state.error = null;
    if (state.search) endSearchUI();
    showLoadingBar(true);
    try {
      let data;
      if (path === TRASH_HOME) {
        // Trang Thùng rác: lấy danh sách mục đã xóa từ mọi vùng (home + các ổ đĩa)
        const t = await api('/api/trash');
        if (seq !== state.loadSeq) return;
        const items = t.items || [];
        updateTrashBadge(items.length);
        data = { path: TRASH_HOME, entries: items.map(trashItemToEntry) };
      } else {
        data = await api('/api/list?path=' + enc(path));
      }
      if (seq !== state.loadSeq) return;
      state.path = data.path;
      state.entries = data.entries || [];
      state.error = null;
      if (opts.selectPath) {
        state.selected = new Set([opts.selectPath]);
      } else if (opts.keepSelection) {
        const exists = new Set(state.entries.map((e) => e.path));
        state.selected = new Set([...state.selected].filter((p) => exists.has(p)));
      } else {
        state.selected.clear();
      }
      state.lastClickIdx = -1;
    } catch (e) {
      if (seq !== state.loadSeq) return;
      if (e.status === 401) return;
      state.path = path;
      state.entries = [];
      state.selected.clear();
      state.error = e.message;
    } finally {
      if (seq === state.loadSeq) {
        state.loading = false;
        state.pendingPath = null;
        showLoadingBar(false);
      }
    }
    closeSidebar();
    render();
    updateStorage();
    const fa = $('#file-area');
    if (fa) fa.scrollTop = 0;
  }

  async function refreshCurrent() {
    if (state.search) return doSearch(state.search.q, true);
    return loadDir(state.path, { keepSelection: true });
  }

  function goUp() {
    if (state.search) { clearSearch(); return; }
    const up = parentOf(state.path);
    if (up === state.path) return;
    navigate(up);
  }

  // =========================================================================
  // Hiển thị
  // =========================================================================
  function currentItems() {
    if (state.search) {
      // Kết quả tìm kiếm: sắp xếp thư mục trước, rồi theo tên
      return state.search.sorted || (state.search.sorted = sortEntries(state.search.results));
    }
    return sortEntries(state.entries.filter((e) => state.showHidden || !e.hidden));
  }

  function sortEntries(list) {
    const key = state.sortKey;
    const dir = state.sortDir;
    const collator = new Intl.Collator('vi', { numeric: true, sensitivity: 'base' });
    return list.slice().sort((a, b) => {
      if (a.dir !== b.dir) return a.dir ? -1 : 1;
      let r = 0;
      if (key === 'size') r = a.size - b.size;
      else if (key === 'mtime') r = a.mtime - b.mtime;
      if (r === 0) r = collator.compare(a.name, b.name);
      return r * dir;
    });
  }

  function render() {
    renderBreadcrumbs();
    renderSearchBanner();
    renderSelectionBar();
    renderFileList();
    renderStatus();
    updateNavButtons();
    renderPlacesActive();
    updateViewButton();
    const searching = !!state.search;
    const ro = isReadOnlyView();
    ['#btn-new-folder', '#btn-new-file', '#btn-upload', '#btn-upload-folder'].forEach((s) => { $(s).disabled = ro; });
    $('#btn-search-clear').classList.toggle('hidden', !searching);
  }

  function renderBreadcrumbs() {
    const el = $('#breadcrumbs');
    if (state.search) {
      el.innerHTML = '<span class="crumb last">' + svgIcon('search') + '<span>Kết quả tìm kiếm</span></span>';
      return;
    }
    if (isTrashView()) {
      el.innerHTML = '<span class="crumb last"><span class="ico ico-trash">' + svgIcon('trash') + '</span><span>Thùng rác</span></span>';
      return;
    }
    // Bên trong ổ đĩa: Máy tính › ổ đĩa › thư mục › ...
    const dm = DRIVE_VP_RE.exec(state.path);
    if (state.path === DRIVES_HOME || dm) {
      let html = '<button class="crumb' + (state.path === DRIVES_HOME ? ' last' : '') + '" data-nav="' + DRIVES_HOME + '" title="Tất cả ổ đĩa"><span class="ico">' + svgIcon('pc') + '</span><span>Máy tính</span></button>';
      if (dm) {
        const letter = dm[1].toUpperCase();
        const rest = dm[2] ? dm[2].split('/').filter(Boolean) : [];
        let acc = '/@drive/' + letter + ':';
        const driveLast = rest.length === 0;
        html += '<span class="crumb-sep">' + svgIcon('chevron-right') + '</span>';
        html += '<button class="crumb' + (driveLast ? ' last' : '') + '" data-nav="' + esc(acc) + '" title="' + esc('Ổ đĩa ' + letter + ':') + '"><span class="ico ico-drive">' + svgIcon('drive') + '</span><span>' + esc(letter + ':') + '</span></button>';
        rest.forEach((p, i) => {
          acc += '/' + p;
          const last = i === rest.length - 1;
          html += '<span class="crumb-sep">' + svgIcon('chevron-right') + '</span>';
          html += '<button class="crumb' + (last ? ' last' : '') + '" data-nav="' + esc(acc) + '" title="' + esc(acc) + '">' + esc(p) + '</button>';
        });
      }
      el.innerHTML = html;
      el.scrollLeft = el.scrollWidth;
      return;
    }
    const parts = state.path.split('/').filter(Boolean);
    let html = '<button class="crumb' + (parts.length === 0 ? ' last' : '') + '" data-nav="/" title="' + esc(state.rootName) + '">' + svgIcon('pc') + '<span>' + esc(state.rootName) + '</span></button>';
    let acc = '';
    parts.forEach((p, i) => {
      acc += '/' + p;
      const last = i === parts.length - 1;
      html += '<span class="crumb-sep">' + svgIcon('chevron-right') + '</span>';
      html += '<button class="crumb' + (last ? ' last' : '') + '" data-nav="' + esc(acc) + '" title="/' + esc(parts.slice(0, i + 1).join('/')) + '">' + esc(p) + '</button>';
    });
    el.innerHTML = html;
    el.scrollLeft = el.scrollWidth;
  }

  function renderSearchBanner() {
    const el = $('#search-banner');
    if (isTrashView()) {
      // Dải thông tin Thùng rác (dùng chung vùng với dải tìm kiếm)
      const n = state.entries.length;
      el.classList.remove('hidden');
      el.innerHTML =
        '<span>' + iconSpan('trash') + ' <strong>Thùng rác</strong> — ' + (n ? n + ' mục đã xóa được giữ lại ở đây. Nhấp đúp để khôi phục.' : 'trống. Các mục bạn xóa sẽ được giữ lại ở đây.') + '</span>' +
        '<span class="spacer"></span>' +
        (n ? '<button class="btn btn-sm btn-ghost danger" data-act="empty-trash">' + iconSpan('trash') + 'Dọn sạch thùng rác</button>' : '');
      return;
    }
    const s = state.search;
    if (!s) { el.classList.add('hidden'); el.innerHTML = ''; return; }
    el.classList.remove('hidden');
    let countHtml;
    if (s.loading) countHtml = 'đang tìm…';
    else countHtml = s.results.length + (s.truncated ? '+' : '') + ' mục';
    el.innerHTML =
      '<span>' + iconSpan('search') + ' Kết quả cho “<strong>' + esc(s.q) + '</strong>” trong <strong>' + esc(s.base) + '</strong>: ' + countHtml + (s.truncated && !s.loading ? ' (đã đạt giới hạn, hãy tìm trong thư mục con để chính xác hơn)' : '') + '</span>' +
      '<span class="spacer"></span>' +
      '<button class="btn btn-sm" data-act="exit-search">' + iconSpan('x') + 'Thoát tìm kiếm</button>';
  }

  function renderSelectionBar() {
    const bar = $('#selection-bar');
    const n = state.selected.size;
    if (!n || !canSelectHere()) { bar.classList.add('hidden'); bar.innerHTML = ''; return; }
    bar.classList.remove('hidden');
    if (isTrashView()) {
      bar.innerHTML =
        '<span class="selection-count">Đã chọn ' + n + ' mục</span>' +
        '<div class="sel-actions">' +
          '<button class="btn btn-primary" data-act="restore">' + iconSpan('restore') + 'Khôi phục</button>' +
          '<button class="btn btn-ghost danger" data-act="purge">' + iconSpan('trash') + 'Xóa vĩnh viễn</button>' +
          '<button class="btn btn-ghost" data-act="clear">Bỏ chọn</button>' +
        '</div><span class="spacer"></span>';
      return;
    }
    const entries = selectedEntries();
    const allFiles = entries.every((e) => !e.dir);
    const cb = state.clipboard;
    bar.innerHTML =
      '<span class="selection-count">Đã chọn ' + n + ' mục</span>' +
      '<div class="sel-actions">' +
        (allFiles ? '<button class="btn" data-act="download">' + iconSpan('download') + 'Tải xuống</button>' : '') +
        '<button class="btn" data-act="zip">' + iconSpan('zip') + 'Tải ZIP</button>' +
        '<button class="btn" data-act="copy">' + iconSpan('copy') + 'Sao chép</button>' +
        '<button class="btn" data-act="cut">' + iconSpan('cut') + 'Di chuyển</button>' +
        (n === 1 ? '<button class="btn" data-act="rename">' + iconSpan('edit') + 'Đổi tên</button>' : '') +
        '<button class="btn btn-ghost danger" data-act="delete">' + iconSpan('trash') + 'Xóa</button>' +
        '<button class="btn btn-ghost" data-act="clear">Bỏ chọn</button>' +
      '</div>' +
      '<span class="spacer"></span>' +
      (cb ? '<button class="btn btn-primary" data-act="paste">' + iconSpan('paste') + 'Dán ' + cb.paths.length + ' mục vào đây</button>' : '');
  }

  function selectedEntries() {
    return state.entries.filter((e) => state.selected.has(e.path));
  }

  function renderListHeader() {
    const items = currentItems();
    const allSel = items.length > 0 && items.every((e) => state.selected.has(e.path));
    const someSel = items.some((e) => state.selected.has(e.path));
    const arrow = (k) => state.sortKey === k ? '<span class="sort-ind">' + svgIcon(state.sortDir > 0 ? 'chevron-up' : 'chevron-down') + '</span>' : '';
    const checkAll = !canSelectHere()
      ? '<span class="check"></span>'
      : '<label class="check" data-check-all><input type="checkbox" tabindex="-1" aria-label="Chọn tất cả"' + (allSel ? ' checked' : '') + ' data-indeterminate="' + (someSel && !allSel ? '1' : '0') + '"></label>';
    return checkAll +
      '<div class="lh" data-sort="name">Tên ' + arrow('name') + '</div>' +
      '<div class="lh" data-sort="size">Kích thước ' + arrow('size') + '</div>' +
      '<div class="lh c-date" data-sort="mtime">Sửa đổi ' + arrow('mtime') + '</div>' +
      '<div></div>';
  }

  function highlightName(name, q) {
    if (!q) return esc(name);
    const idx = name.toLowerCase().indexOf(q.toLowerCase());
    if (idx < 0) return esc(name);
    return esc(name.slice(0, idx)) + '<mark>' + esc(name.slice(idx, idx + q.length)) + '</mark>' + esc(name.slice(idx + q.length));
  }

  function nameHtml(entry) {
    let h = highlightName(entry.name, state.search ? state.search.q : '');
    if (entry.symlink) {
      h += '<svg class="r-link" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICONS.link + '</svg>';
    }
    return h;
  }

  function rowIcon(entry, isGrid) {
    if (entry.drive) return '<span class="r-icon ft-drive">' + svgIcon('drive') + '</span>';
    if (entry.dir) return '<span class="r-icon ft-folder">' + svgIcon('folder-solid') + '</span>';
    const kind = kindOf(entry.name);
    if (kind === 'image' && isGrid && !entry.outside && entry.size < 30 * 1024 * 1024) {
      return '<span class="r-icon ft-image" data-thumb="1"><img loading="lazy" alt="" src="/api/raw?path=' + enc(entry.path) + '"></span>';
    }
    return '<span class="r-icon ft-' + kind + '">' + svgIcon(KIND_ICON[kind] || 'file') + '</span>';
  }

  function rowHtml(entry, idx, isGrid) {
    const selected = state.selected.has(entry.path);
    const cut = state.clipboard && state.clipboard.op === 'cut' && state.clipboard.paths.indexOf(entry.path) >= 0;
    const ro = isReadOnlyView();
    const checkable = canSelectHere();
    const cls = ['row', selected ? 'selected' : '', cut ? 'cut' : '', (entry.hidden && !state.search) ? 'dim' : '', entry.drive ? 'is-drive' : '', entry.trashId ? 'is-trashed' : ''].filter(Boolean).join(' ');
    let check = '<span class="check"></span>';
    if (checkable) {
      check = '<label class="check" data-check><input type="checkbox" tabindex="-1" aria-label="Chọn ' + esc(entry.name) + '"' + (selected ? ' checked' : '') + '></label>';
    }
    let sub = '';
    let sizeText;
    if (state.search) {
      sub = '<span class="r-sub">' + esc(entry.parent || '/') + '</span>';
    } else if (entry.drive) {
      sub = entry.total ? '<span class="r-sub">Còn trống ' + fmtSize(entry.free) + ' / ' + fmtSize(entry.total) + '</span>' : '<span class="r-sub">Ổ đĩa</span>';
    } else if (entry.trashId) {
      sub = '<span class="r-sub">Vị trí cũ: ' + esc(entry.originalPath || '/') + '</span>';
    }
    if (entry.drive) sizeText = entry.total ? fmtSize(entry.free) : '—';
    else sizeText = entry.dir ? '—' : fmtSize(entry.size);
    const title = entry.drive ? ('Ổ đĩa ' + entry.name) : entry.trashId ? (entry.name + ' — xóa từ ' + (entry.originalPath || '/')) : (entry.path + (entry.symlink ? ' (liên kết)' : ''));
    return '<div class="' + cls + '" data-path="' + esc(entry.path) + '" data-index="' + idx + '" data-dir="' + (entry.dir ? '1' : '0') + '" draggable="' + (ro ? 'false' : 'true') + '" title="' + esc(title) + '">' +
      check +
      '<div class="r-main">' + rowIcon(entry, isGrid) +
        '<span class="r-text"><span class="r-name">' + (entry.drive ? '<span class="drive-letter">' + esc(entry.name) + '</span>' : nameHtml(entry)) + '</span>' + sub + '</span>' +
      '</div>' +
      '<span class="r-size">' + sizeText + '</span>' +
      '<span class="r-date" title="' + esc(fmtFullDate(entry.mtime)) + '">' + fmtDate(entry.mtime) + '</span>' +
      (ro ? '<span></span>' : '<button class="icon-btn r-more" data-more title="Tùy chọn" tabindex="-1">' + svgIcon('dots') + '</button>') +
    '</div>';
  }

  function renderFileList() {
    const listEl = $('#file-list');
    const headerEl = $('#list-header');
    const emptyEl = $('#empty-state');
    const isGrid = state.view === 'grid' && !state.search;

    if (isGrid) {
      headerEl.classList.add('hidden');
      headerEl.innerHTML = '';
    } else {
      headerEl.classList.remove('hidden');
      headerEl.innerHTML = renderListHeader();
      const cb = $('[data-check-all] input', headerEl);
      if (cb) cb.indeterminate = cb.dataset.indeterminate === '1';
    }
    // (ô chọn tất cả bị ẩn khi đang tìm kiếm — xem renderListHeader)
    listEl.className = 'file-list' + (isGrid ? ' grid' : '');

    const items = currentItems();
    if (!items.length) {
      listEl.innerHTML = '';
      if (state.loading) { emptyEl.classList.add('hidden'); return; }
      emptyEl.classList.remove('hidden');
      if (state.error) {
        emptyEl.innerHTML = iconSpan('alert') + '<div class="es-title">Không thể mở thư mục</div><div class="es-sub">' + esc(state.error) + '</div>';
      } else if (state.search) {
        emptyEl.innerHTML = iconSpan('search') + '<div class="es-title">Không tìm thấy kết quả</div><div class="es-sub">Không có tệp nào khớp với “' + esc(state.search.q) + '”.</div>';
      } else if (isTrashView()) {
        emptyEl.innerHTML = iconSpan('trash') + '<div class="es-title">Thùng rác trống</div><div class="es-sub">Các mục bạn xóa sẽ được giữ lại ở đây để có thể khôi phục.</div>';
      } else {
        emptyEl.innerHTML = iconSpan('folder') + '<div class="es-title">Thư mục trống</div><div class="es-sub">Kéo thả tệp vào đây để tải lên, hoặc nhấn nút “Tải lên”.</div>';
      }
      return;
    }
    emptyEl.classList.add('hidden');
    listEl.innerHTML = items.map((e, i) => rowHtml(e, i, isGrid)).join('');
  }

  function renderStatus() {
    const items = currentItems();
    let left;
    if (state.loading) left = 'Đang tải…';
    else if (state.search) left = items.length + (state.search.truncated ? '+' : '') + ' kết quả';
    else if (isDriveListPath(state.path)) left = items.length + ' ổ đĩa';
    else if (isTrashView()) left = items.length + ' mục trong Thùng rác' + (state.selected.size ? ' · ' + state.selected.size + ' đã chọn' : '');
    else left = items.length + ' mục' + (state.selected.size ? ' · ' + state.selected.size + ' đã chọn' : '');
    $('#status-left').textContent = left;
    let right;
    if (state.clipboard) {
      right = (state.clipboard.op === 'cut' ? 'Đang di chuyển ' : 'Đã sao chép ') + state.clipboard.paths.length + ' mục — nhấn Ctrl+V để dán';
    } else {
      right = '';
    }
    $('#status-right').textContent = right;
  }

  function updateViewButton() {
    const b = $('#btn-view');
    b.innerHTML = iconSpan(state.view === 'grid' ? 'list' : 'grid');
    b.title = state.view === 'grid' ? 'Chuyển sang dạng danh sách' : 'Chuyển sang dạng lưới';
  }

  function updateSelectionUI() {
    const items = currentItems();
    $$('#file-list .row').forEach((row) => {
      const it = items[Number(row.dataset.index)];
      if (!it) return;
      const sel = state.selected.has(it.path);
      row.classList.toggle('selected', sel);
      const cb = $('[data-check] input', row);
      if (cb) cb.checked = sel;
    });
    const headerEl = $('#list-header');
    if (!headerEl.classList.contains('hidden') && state.selected.size >= 0) {
      headerEl.innerHTML = renderListHeader();
      const cb = $('[data-check-all] input', headerEl);
      if (cb) cb.indeterminate = cb.dataset.indeterminate === '1';
    }
    renderSelectionBar();
    renderStatus();
  }

  let storageTimer = null;
  function updateStorage() {
    clearTimeout(storageTimer);
    storageTimer = setTimeout(async () => {
      try {
        const sp = state.search ? state.search.base : ((isDriveListPath(state.path) || isTrashView()) ? '/' : state.path);
        const s = await api('/api/storage?path=' + enc(sp));
        const total = s.total || 0;
        const fill = $('#storage-fill');
        if (!total) {
          $('#storage-text').textContent = '—';
          $('#storage-sub').textContent = 'Không lấy được thông tin dung lượng';
          fill.style.width = '0%';
          return;
        }
        const pct = Math.min(100, Math.round((s.used / total) * 100));
        $('#storage-text').textContent = pct + '% đã dùng';
        fill.style.width = Math.max(pct, 1) + '%';
        fill.className = 'storage-fill' + (pct >= 95 ? ' full' : pct >= 80 ? ' warn' : '');
        $('#storage-sub').textContent = 'Còn trống ' + fmtSize(s.free) + ' / ' + fmtSize(total);
      } catch { /* bỏ qua */ }
    }, 60);
  }

  function closeSidebar() {
    $('#sidebar').classList.remove('open');
    $('#sidebar-backdrop').classList.remove('show');
  }
  function toggleSidebar() {
    const open = !$('#sidebar').classList.contains('open');
    $('#sidebar').classList.toggle('open', open);
    $('#sidebar-backdrop').classList.toggle('show', open);
  }

  // =========================================================================
  // Thao tác tệp
  // =========================================================================
  function triggerDownload(url) {
    const a = document.createElement('a');
    a.href = url;
    a.download = '';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => a.remove(), 100);
  }

  function downloadZip(paths) {
    if (!paths.length) return;
    const qs = paths.map((p) => 'path=' + enc(p)).join('&');
    if (qs.length > 60000) { toast('Bạn chọn quá nhiều mục để nén cùng lúc. Hãy chọn ít hơn.', 'warn'); return; }
    toast(paths.length === 1 ? 'Đang tạo tệp ZIP…' : 'Đang tạo tệp ZIP cho ' + paths.length + ' mục…', 'info');
    triggerDownload('/api/zip?' + qs);
  }

  function activateEntry(entry) {
    if (entry.trashId) { restoreTrash([entry.trashId]); return; } // trong Thùng rác: mở = khôi phục
    if (entry.outside) { toast('Liên kết này trỏ ra ngoài thư mục gốc nên không thể mở', 'warn'); return; }
    if (entry.dir) {
      hideCtxMenu();
      if (state.search) endSearchUI();
      navigate(entry.path);
    } else {
      openPreview(entry);
    }
  }

  async function newFolder() {
    const name = await promptDialog({
      title: 'Thư mục mới',
      icon: 'folder-plus',
      label: 'Tạo thư mục trong “' + state.path + '”',
      placeholder: 'Tên thư mục',
      okLabel: 'Tạo',
    });
    if (name == null) return;
    try {
      const r = await api('/api/mkdir', { method: 'POST', body: { dir: state.path, name } });
      toast('Đã tạo thư mục “' + name + '”', 'ok');
      await loadDir(state.path, { selectPath: r.path });
    } catch (e) { toast(e.message, 'error'); }
  }

  async function newFile() {
    const name = await promptDialog({
      title: 'Tệp mới',
      icon: 'file-plus',
      label: 'Tạo tệp trống trong “' + state.path + '”',
      placeholder: 'VD: ghi-chu.txt',
      okLabel: 'Tạo',
    });
    if (name == null) return;
    try {
      const r = await api('/api/newfile', { method: 'POST', body: { dir: state.path, name } });
      toast('Đã tạo tệp “' + name + '” — đang mở để nhập nội dung', 'ok');
      await loadDir(state.path, { selectPath: r.path });
      // Mở luôn trình sửa để gõ nội dung cho tệp vừa tạo
      const entry = state.entries.find((e) => e.path === r.path);
      if (entry) openPreview(entry, { edit: true });
    } catch (e) { toast(e.message, 'error'); }
  }

  async function renameEntry(entry) {
    if (!entry) return;
    if (isTrashView()) return;
    if (isTopRoot(entry.path)) { toast('Không thể đổi tên thư mục gốc hoặc ổ đĩa', 'warn'); return; }
    const name = await promptDialog({
      title: 'Đổi tên',
      icon: 'edit',
      label: 'Đổi tên “' + entry.name + '” thành:',
      value: entry.name,
      selectBase: !entry.dir,
      okLabel: 'Lưu',
    });
    if (name == null || name === entry.name) return;
    try {
      const r = await api('/api/rename', { method: 'POST', body: { path: entry.path, name } });
      toast('Đã đổi tên thành “' + name + '”', 'ok', 7000, {
        label: 'Hoàn tác',
        onClick: async () => {
          try {
            const back = await api('/api/rename', { method: 'POST', body: { path: r.path, name: entry.name } });
            toast('Đã hoàn tác — trả lại tên “' + entry.name + '”', 'ok');
            if (state.clipboard) {
              state.clipboard.paths = state.clipboard.paths.map((p) => p === r.path ? back.path : (p.startsWith(r.path + '/') ? back.path + p.slice(r.path.length) : p));
            }
            await loadDir(state.path, { selectPath: back.path });
          } catch (e) { toast(e.message, 'error'); }
        },
      });
      if (state.clipboard) {
        state.clipboard.paths = state.clipboard.paths.map((p) => p === entry.path ? r.path : (p.startsWith(entry.path + '/') ? r.path + p.slice(entry.path.length) : p));
      }
      await loadDir(state.path, { selectPath: r.path });
    } catch (e) { toast(e.message, 'error'); }
  }

  // Hộp thoại xóa: chuyển vào Thùng rác (mặc định) hoặc xóa vĩnh viễn
  function deleteDialog(entries) {
    const names = entries.map((e) => e.name);
    const hasDir = entries.some((e) => e.dir);
    const list = names.length > 1
      ? '<ul class="dialog-list">' + names.slice(0, 12).map((n) => '<li>' + esc(n) + '</li>').join('') + (names.length > 12 ? '<li>… và ' + (names.length - 12) + ' mục khác</li>' : '') + '</ul>'
      : '';
    return dialog({
      title: entries.length === 1 ? 'Xóa “' + names[0] + '”?' : 'Xóa ' + entries.length + ' mục đã chọn?',
      icon: 'trash',
      danger: true,
      bodyHtml: '<p>' + (hasDir ? 'Thư mục (cùng toàn bộ nội dung bên trong)' : 'Mục') + ' sẽ được chuyển vào <strong>Thùng rác</strong> và có thể khôi phục lại sau.</p>' +
        '<p class="dialog-note">Nếu chọn “Xóa vĩnh viễn”, dữ liệu sẽ bị xóa ngay và <strong>không thể khôi phục</strong>.</p>' + list,
      buttons: [
        { label: 'Hủy', value: null },
        { label: 'Xóa vĩnh viễn', value: 'permanent', cls: 'btn-ghost danger' },
        { label: 'Chuyển vào Thùng rác', value: 'trash', cls: 'btn-primary' },
      ],
    });
  }

  async function deleteEntries(entries) {
    if (isTrashView()) { purgeTrash(entries.map((e) => e.trashId).filter(Boolean)); return; }
    entries = entries.filter((e) => e && !isTopRoot(e.path));
    if (!entries.length) return;
    const mode = await deleteDialog(entries);
    if (!mode) return;
    try {
      const r = await api('/api/delete', { method: 'POST', body: { paths: entries.map((e) => e.path), permanent: mode === 'permanent' } });
      const results = r.results || [];
      const failed = results.filter((x) => !x.ok);
      const okResults = results.filter((x) => x.ok);
      if (failed.length) {
        toast('Đã xử lý ' + okResults.length + '/' + entries.length + ' mục. ' + (failed[0].error || ''), 'warn', 6500);
      } else if (mode === 'permanent') {
        toast('Đã xóa vĩnh viễn ' + okResults.length + ' mục', 'ok');
      }
      if (mode === 'trash' && okResults.length) {
        const trashIds = okResults.map((x) => x.trashId).filter(Boolean);
        toast(okResults.length === 1 ? 'Đã chuyển “' + entries.find((e) => e.path === okResults[0].path).name + '” vào Thùng rác' : 'Đã chuyển ' + okResults.length + ' mục vào Thùng rác', 'ok', 9000,
          trashIds.length ? { label: 'Hoàn tác', onClick: () => undoDelete(trashIds) } : null);
      }
      entries.forEach((e) => state.selected.delete(e.path));
      const gone = new Set(okResults.map((x) => x.path));
      if (state.clipboard && gone.size) {
        state.clipboard.paths = state.clipboard.paths.filter((p) => !gone.has(p) && ![...gone].some((g) => p.startsWith(g + '/')));
        if (!state.clipboard.paths.length) state.clipboard = null;
      }
    } catch (e) { toast(e.message, 'error'); }
    await refreshCurrent();
    refreshTrashBadge();
  }

  // ---- Thao tác với Thùng rác ----
  async function undoDelete(trashIds) {
    try {
      const r = await api('/api/restore', { method: 'POST', body: { ids: trashIds } });
      const results = r.results || [];
      const okc = results.filter((x) => x.ok).length;
      const failed = results.filter((x) => !x.ok);
      if (okc) toast('Đã hoàn tác — khôi phục ' + okc + ' mục về vị trí cũ', 'ok');
      if (failed.length) toast(failed[0].error || 'Không hoàn tác được một số mục', 'warn');
    } catch (e) {
      const results = (e.data && e.data.results) || [];
      const okc = results.filter((x) => x.ok).length;
      if (okc) toast('Đã hoàn tác — khôi phục ' + okc + ' mục', 'ok');
      toast((e.data && e.data.results) ? (e.message || 'Không hoàn tác được') : e.message, 'error');
    }
    await refreshCurrent();
    refreshTrashBadge();
  }

  async function restoreTrash(ids, overwrite) {
    ids = (ids || []).filter(Boolean);
    if (!ids.length) return;
    let r = null;
    try {
      r = await api('/api/restore', { method: 'POST', body: { ids, overwrite: !!overwrite } });
    } catch (e) {
      if (e.data && Array.isArray(e.data.results)) r = e.data;
      else { toast(e.message, 'error'); return; }
    }
    const results = r.results || [];
    const okResults = results.filter((x) => x.ok);
    const conflicts = results.filter((x) => !x.ok && x.conflict);
    const otherFailed = results.filter((x) => !x.ok && !x.conflict);
    if (conflicts.length && !overwrite) {
      const cItems = currentItems();
      const names = conflicts.map((c) => { const it = cItems.find((x) => x.trashId === c.id); return it ? it.name : 'mục đã chọn'; });
      const choice = await askOverwrite(names, {
        title: 'Không thể khôi phục — trùng tên',
        lead: 'Ở vị trí cũ đã có mục cùng tên:',
        note: 'Chọn “Ghi đè” để thay thế mục hiện có bằng bản trong Thùng rác, hoặc “Bỏ qua” để giữ nguyên mục hiện có.',
        okLabel: 'Ghi đè',
      });
      if (choice === 'overwrite') await restoreTrash(conflicts.map((c) => c.id), true);
      else if (choice === 'skip') toast('Đã bỏ qua ' + conflicts.length + ' mục trùng tên', 'info');
    }
    if (okResults.length) {
      if (okResults.length === 1 && okResults[0].name) toast('Đã khôi phục “' + okResults[0].name + '” về “' + (parentOf(okResults[0].path) || '/') + '”', 'ok');
      else toast('Đã khôi phục ' + okResults.length + ' mục về vị trí cũ', 'ok');
    }
    if (otherFailed.length) toast(otherFailed[0].error || 'Không khôi phục được một số mục', 'error');
    if (isTrashView()) await loadDir(TRASH_HOME, { keepSelection: true });
    else await refreshCurrent();
    refreshTrashBadge();
  }

  async function purgeTrash(ids) {
    ids = (ids || []).filter(Boolean);
    if (!ids.length) return;
    const all = currentItems();
    const items = all.filter((x) => x.trashId && ids.indexOf(x.trashId) >= 0);
    const ok = await confirmDialog({
      title: ids.length === 1 ? 'Xóa vĩnh viễn “' + (items[0] ? items[0].name : 'mục này') + '”?' : 'Xóa vĩnh viễn ' + ids.length + ' mục?',
      icon: 'trash',
      danger: true,
      messageHtml: '<p>Các mục sẽ bị xóa <strong>vĩnh viễn</strong> khỏi Thùng rác và <strong>không thể khôi phục</strong>.</p>',
      items: items.length > 1 ? items.slice(0, 12).map((x) => x.name).concat(items.length > 12 ? ['… và ' + (items.length - 12) + ' mục khác'] : []) : null,
      okLabel: 'Xóa vĩnh viễn',
    });
    if (!ok) return;
    try {
      const r = await api('/api/trash/empty', { method: 'POST', body: { ids } });
      if (r.removed) toast('Đã xóa vĩnh viễn ' + r.removed + ' mục', 'ok');
      if (r.errors && r.errors.length) toast(r.errors[0].error || 'Một số mục không xóa được', 'warn');
    } catch (e) { toast(e.message, 'error'); }
    if (isTrashView()) await loadDir(TRASH_HOME, { keepSelection: true });
    refreshTrashBadge();
  }

  async function emptyTrash() {
    const count = state.entries.length;
    if (!count) return;
    const ok = await confirmDialog({
      title: 'Dọn sạch Thùng rác?',
      icon: 'trash',
      danger: true,
      messageHtml: '<p>Toàn bộ <strong>' + count + '</strong> mục trong Thùng rác sẽ bị xóa <strong>vĩnh viễn</strong> và không thể khôi phục.</p>',
      okLabel: 'Dọn sạch',
    });
    if (!ok) return;
    try {
      const r = await api('/api/trash/empty', { method: 'POST', body: {} });
      toast('Đã dọn sạch Thùng rác (' + (r.removed || 0) + ' mục)', 'ok');
      if (r.errors && r.errors.length) toast(r.errors[0].error || 'Một số mục không xóa được', 'warn');
    } catch (e) { toast(e.message, 'error'); }
    if (isTrashView()) await loadDir(TRASH_HOME, { keepSelection: true });
    refreshTrashBadge();
  }

  // ---- Giải nén ZIP ----
  function zipBaseName(name) {
    return String(name).replace(/\.zip$/i, '').trim() || 'giai-nen';
  }

  function reportExtract(r, destDir) {
    const parts = [];
    if (r.extracted) parts.push(r.extracted + ' tệp');
    if (r.dirs) parts.push(r.dirs + ' thư mục');
    let msg = 'Đã giải nén ' + (parts.join(', ') || '0 tệp') + ' vào “' + destDir + '”';
    if (r.skipped && r.skipped.length) msg += ' · bỏ qua ' + r.skipped.length + ' mục không an toàn / không hỗ trợ';
    if (r.errors && r.errors.length) toast(msg + ' · ' + r.errors.length + ' lỗi: ' + (r.errors[0].error || ''), 'warn', 7000);
    else toast(msg, 'ok');
  }

  async function extractZip(zipPath, destDir, overwrite) {
    try {
      const r = await api('/api/unzip', { method: 'POST', body: { path: zipPath, dest: destDir, overwrite: !!overwrite } });
      reportExtract(r, destDir);
      await refreshCurrent();
      return true;
    } catch (e) {
      if (e.status === 409 && e.data && e.data.conflicts) {
        const choice = await askOverwrite(e.data.conflicts, {
          title: 'Tệp đã tồn tại',
          lead: 'Có ' + (e.data.conflictCount || e.data.conflicts.length) + ' tệp trong ZIP đã tồn tại trong thư mục đích:',
          okLabel: 'Ghi đè',
        });
        if (choice === 'overwrite') return extractZip(zipPath, destDir, true);
        return false;
      }
      toast(e.message, 'error');
      return false;
    }
  }

  async function extractToNewFolder(zipPath, parentDir, base) {
    base = base || 'giai-nen';
    let existing;
    try { existing = new Set((await api('/api/list?path=' + enc(parentDir))).entries.map((e) => e.name.toLowerCase())); }
    catch (e) { toast(e.message, 'error'); return false; }
    let name = base;
    let i = 2;
    while (existing.has(name.toLowerCase())) { name = base + ' (' + i + ')'; i++; }
    try {
      await api('/api/mkdir', { method: 'POST', body: { dir: parentDir, name } });
    } catch (e) { if (e.status !== 409) { toast(e.message, 'error'); return false; } }
    const dest = joinVp(parentDir, name);
    try {
      const r = await api('/api/unzip', { method: 'POST', body: { path: zipPath, dest, overwrite: false } });
      reportExtract(r, dest);
    } catch (e) { toast(e.message, 'error'); return false; }
    if (state.preview) closePreview();
    if (state.path === parentDir) await loadDir(parentDir, { selectPath: dest });
    else { await refreshCurrent(); await loadDir(dest, { keepSelection: false }); }
    return true;
  }

  function extractZipToFolder(entry) {
    return extractToNewFolder(entry.path, parentOf(entry.path), zipBaseName(entry.name));
  }

  function setClipboard(op, paths) {
    if (!paths.length) return;
    state.clipboard = { op, paths: paths.slice() };
    toast(op === 'copy'
      ? 'Đã sao chép ' + paths.length + ' mục. Mở thư mục đích rồi nhấn Dán (Ctrl+V).'
      : 'Đã chọn ' + paths.length + ' mục để di chuyển. Mở thư mục đích rồi nhấn Dán (Ctrl+V).', 'info');
    render();
  }

  async function runTransfer(mode, paths, dest, overwrite) {
    paths = paths.filter((p) => p && p !== dest && !dest.startsWith(p + '/'));
    if (!paths.length) return;
    let r;
    try {
      r = await api('/api/' + mode, { method: 'POST', body: { paths, dest, overwrite: !!overwrite } });
    } catch (e) {
      if (e.status === 409 && e.data && e.data.results) r = e.data;
      else { toast(e.message, 'error'); return; }
    }
    const results = r.results || [];
    const conflicts = results.filter((x) => !x.ok && x.conflict);
    const failed = results.filter((x) => !x.ok && !x.conflict);
    const okResults = results.filter((x) => x.ok);

    if (okResults.length && mode === 'move' && state.clipboard && state.clipboard.op === 'cut') {
      const moved = new Set(okResults.map((x) => x.path));
      state.clipboard.paths = state.clipboard.paths.filter((p) => !moved.has(p));
      if (!state.clipboard.paths.length) state.clipboard = null;
    }

    if (conflicts.length && !overwrite) {
      const choice = await askOverwrite(conflicts.map((c) => baseName(c.path)));
      if (choice === 'overwrite') {
        await runTransfer(mode, conflicts.map((c) => c.path), dest, true);
      } else if (choice === 'skip') {
        toast('Đã bỏ qua ' + conflicts.length + ' mục trùng tên', 'info');
      }
    }
    if (okResults.length) toast((mode === 'move' ? 'Đã di chuyển ' : 'Đã sao chép ') + okResults.length + ' mục', 'ok');
    if (failed.length) toast(failed[0].error || 'Một số mục không thể xử lý', 'error');
    await refreshCurrent();
  }

  async function pasteInto(dest, op, paths) {
    const cb = state.clipboard;
    const mode = (op || (cb && cb.op) || 'copy') === 'cut' ? 'move' : 'copy';
    const list = paths || (cb ? cb.paths : null);
    if (!list || !list.length) return;
    await runTransfer(mode, list, dest);
    render();
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; }
    } catch { /* thử cách cũ */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch { return false; }
  }

  async function copyPath(entry) {
    const ok = await copyText(entry.path);
    if (ok) toast('Đã sao chép đường dẫn: ' + entry.path, 'ok');
    else {
      await dialog({ title: 'Đường dẫn', icon: 'link', bodyHtml: '<p>Sao chép đường dẫn dưới đây:</p><ul class="dialog-list"><li>' + esc(entry.path) + '</li></ul>', buttons: [{ label: 'Đóng', value: true, cls: 'btn-primary' }] });
    }
  }

  async function showInfo(entry) {
    let info;
    try { info = await api('/api/stat?path=' + enc(entry.path)); } catch (e) { toast(e.message, 'error'); return; }
    const rows = [
      ['Tên', info.name],
      ['Đường dẫn', info.path],
      ['Loại', info.symlink ? 'Liên kết' + (info.dir ? ' tới thư mục' : ' tới tệp') : (info.dir ? 'Thư mục' : 'Tệp')],
    ];
    if (info.symlink) rows.push(['Trỏ tới', info.targetOutside ? (info.target || 'không xác định') + ' (ngoài thư mục gốc)' : (info.target || 'không xác định')]);
    if (!info.dir) rows.push(['Kích thước', fmtSize(info.size) + ' (' + Number(info.size).toLocaleString('vi-VN') + ' byte)']);
    rows.push(['Sửa đổi', fmtFullDate(info.mtime)]);
    if (info.ctime) rows.push(['Tạo lúc', fmtFullDate(info.ctime)]);
    if (state.platform !== 'win32') rows.push(['Quyền', info.mode]);
    await dialog({
      title: 'Thuộc tính',
      icon: 'info',
      bodyHtml: '<dl class="info-grid">' + rows.map((r) => '<dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd>').join('') + '</dl>',
      buttons: [{ label: 'Đóng', value: true, cls: 'btn-primary' }],
    });
  }

  // =========================================================================
  // Menu ngữ cảnh
  // =========================================================================
  function hideCtxMenu() {
    const m = $('#ctx-menu');
    if (m) m.classList.add('hidden');
    ctxItems = [];
  }

  function openContextMenu(x, y, entry) {
    const menu = $('#ctx-menu');
    const items = [];
    const cb = state.clipboard;
    const sel = selectedEntries();
    const multi = entry && state.selected.size > 1 && state.selected.has(entry.path);
    const add = (o) => items.push(o);

    if (entry && entry.trashId) {
      // Mục trong Thùng rác
      const multiTrash = state.selected.size > 1 && state.selected.has(entry.path);
      const targets = multiTrash ? selectedEntries() : [entry];
      const ids = targets.map((t) => t.trashId);
      add({ title: multiTrash ? targets.length + ' mục đã chọn' : entry.name });
      add({ label: multiTrash ? 'Khôi phục ' + targets.length + ' mục' : 'Khôi phục', icon: 'restore', act: () => restoreTrash(ids) });
      add({ label: multiTrash ? 'Xóa vĩnh viễn ' + targets.length + ' mục' : 'Xóa vĩnh viễn', icon: 'trash', danger: true, act: () => purgeTrash(ids) });
      if (!multiTrash) {
        add({ sep: true });
        add({ title: 'Vị trí cũ: ' + (entry.originalPath || '/') + (entry.mountLabel ? ' · ' + entry.mountLabel : '') });
      }
    } else if (entry && entry.drive) {
      // Trang "Máy tính": chỉ mở ổ đĩa hoặc xem thuộc tính
      add({ title: 'Ổ đĩa ' + entry.name + (entry.total ? ' · còn trống ' + fmtSize(entry.free) + ' / ' + fmtSize(entry.total) : '') });
      add({ label: 'Mở ổ đĩa', icon: 'open', act: () => activateEntry(entry) });
      add({ sep: true });
      add({ label: 'Thuộc tính', icon: 'info', act: () => showInfo(entry) });
    } else if (entry && multi) {
      add({ title: sel.length + ' mục đã chọn' });
      add({ label: 'Tải ZIP', icon: 'zip', act: () => downloadZip(sel.map((e) => e.path)) });
      add({ label: 'Sao chép', icon: 'copy', kbd: 'Ctrl+C', act: () => setClipboard('copy', sel.map((e) => e.path)) });
      add({ label: 'Di chuyển', icon: 'cut', kbd: 'Ctrl+X', act: () => setClipboard('cut', sel.map((e) => e.path)) });
      add({ sep: true });
      add({ label: 'Xóa ' + sel.length + ' mục', icon: 'trash', kbd: 'Del', danger: true, act: () => deleteEntries(sel) });
    } else if (entry) {
      add({ title: entry.name });
      add({ label: entry.dir ? 'Mở thư mục' : 'Xem trước', icon: entry.dir ? 'open' : 'eye', act: () => activateEntry(entry) });
      if (!entry.dir && isTextEditableName(entry.name)) add({ label: 'Sửa tệp', icon: 'edit', act: () => openPreview(entry, { edit: true }) });
      if (!entry.dir && extOf(entry.name) === 'zip') {
        add({ label: 'Giải nén tại đây', icon: 'extract', act: () => extractZip(entry.path, state.path) });
        add({ label: 'Giải nén vào thư mục “' + zipBaseName(entry.name) + '”', icon: 'folder-plus', act: () => extractZipToFolder(entry) });
      }
      if (!entry.dir) add({ label: 'Tải xuống', icon: 'download', act: () => triggerDownload('/api/download?path=' + enc(entry.path)) });
      if (!isDriveRootPath(entry.path)) add({ label: 'Tải xuống dạng ZIP', icon: 'zip', act: () => downloadZip([entry.path]) });
      add({ sep: true });
      if (!isTopRoot(entry.path)) {
        add({ label: 'Đổi tên', icon: 'edit', kbd: 'F2', act: () => renameEntry(entry) });
        add({ label: 'Sao chép', icon: 'copy', kbd: 'Ctrl+C', act: () => setClipboard('copy', [entry.path]) });
        add({ label: 'Di chuyển', icon: 'cut', kbd: 'Ctrl+X', act: () => setClipboard('cut', [entry.path]) });
      }
      if (entry.dir && cb) add({ label: 'Dán ' + cb.paths.length + ' mục vào thư mục này', icon: 'paste', act: () => pasteInto(entry.path) });
      add({ sep: true });
      add({ label: 'Sao chép đường dẫn', icon: 'link', act: () => copyPath(entry) });
      add({ label: 'Thuộc tính', icon: 'info', act: () => showInfo(entry) });
      if (!isTopRoot(entry.path)) {
        add({ sep: true });
        add({ label: 'Xóa', icon: 'trash', kbd: 'Del', danger: true, act: () => deleteEntries([entry]) });
      }
    } else if (isTrashView()) {
      if (state.entries.length) add({ label: 'Dọn sạch thùng rác', icon: 'trash', danger: true, act: emptyTrash });
      add({ label: 'Làm mới', icon: 'refresh', act: refreshCurrent });
      add({ label: 'Về thư mục máy chủ', icon: 'folder', act: () => navigate('/') });
    } else if (isDriveListPath(state.path) && !state.search) {
      add({ label: 'Làm mới', icon: 'refresh', act: refreshCurrent });
      add({ label: 'Về thư mục máy chủ', icon: 'folder', act: () => navigate('/') });
    } else {
      if (cb) {
        add({ label: 'Dán ' + cb.paths.length + ' mục vào đây', icon: 'paste', kbd: 'Ctrl+V', act: () => pasteInto(state.path) });
        add({ sep: true });
      }
      add({ label: 'Tải tệp lên', icon: 'upload', act: () => $('#file-input').click() });
      add({ label: 'Tải thư mục lên', icon: 'folder-up', act: () => $('#folder-input').click() });
      add({ sep: true });
      add({ label: 'Thư mục mới', icon: 'folder-plus', act: newFolder });
      add({ label: 'Tệp mới', icon: 'file-plus', act: newFile });
      add({ sep: true });
      if (!state.search) add({ label: 'Chọn tất cả', icon: 'check', kbd: 'Ctrl+A', act: selectAll });
      add({ label: 'Làm mới', icon: 'refresh', act: refreshCurrent });
      add({ label: state.showHidden ? 'Ẩn tệp ẩn' : 'Hiện tệp ẩn', icon: state.showHidden ? 'eye-off' : 'eye', act: () => { state.showHidden = !state.showHidden; $('#chk-hidden').checked = state.showHidden; saveState(); render(); } });
    }

    ctxItems = items;
    menu.innerHTML = items.map((it, i) => {
      if (it.sep) return '<div class="ctx-sep"></div>';
      if (it.title) return '<div class="ctx-title">' + esc(it.title) + '</div>';
      return '<button type="button" class="ctx-item' + (it.danger ? ' danger' : '') + '" data-i="' + i + '">' + iconSpan(it.icon || 'file') +
        '<span>' + esc(it.label) + '</span>' + (it.kbd ? '<span class="kbd">' + esc(it.kbd) + '</span>' : '') + '</button>';
    }).join('');
    menu.classList.remove('hidden');
    menu.style.left = '0px';
    menu.style.top = '0px';
    const rect = menu.getBoundingClientRect();
    const px = Math.max(8, Math.min(x, window.innerWidth - rect.width - 8));
    const py = Math.max(8, Math.min(y, window.innerHeight - rect.height - 8));
    menu.style.left = px + 'px';
    menu.style.top = py + 'px';
  }

  function openMenuForRow(entry, anchor) {
    const r = anchor.getBoundingClientRect();
    openContextMenu(r.left, r.bottom + 4, entry);
  }

  // =========================================================================
  // Lựa chọn
  // =========================================================================
  function selectAll() {
    if (!canSelectHere()) return;
    const items = currentItems();
    state.selected = new Set(items.map((e) => e.path));
    updateSelectionUI();
  }

  function toggleSelectAll() {
    if (!canSelectHere()) return;
    const items = currentItems();
    const all = items.length > 0 && items.every((e) => state.selected.has(e.path));
    state.selected = all ? new Set() : new Set(items.map((e) => e.path));
    updateSelectionUI();
  }

  function onRowClick(e) {
    hideCtxMenu();
    const row = e.target.closest('.row');
    if (!row) return;
    const idx = Number(row.dataset.index);
    const items = currentItems();
    const entry = items[idx];
    if (!entry) return;
    if (e.target.closest('[data-more]')) {
      e.stopPropagation();
      state.selected = new Set([entry.path]);
      updateSelectionUI();
      openMenuForRow(entry, e.target.closest('[data-more]'));
      return;
    }
    if (state.search || isDriveListPath(state.path)) {
      // Tìm kiếm / trang tổng hợp ổ đĩa: nhấp một lần là mở
      activateEntry(entry);
      return;
    }
    if (e.target.closest('[data-check]')) {
      // Bấm vào phần label (không phải ô checkbox): chặn hành vi mặc định để không bị đảo trạng thái 2 lần
      if (e.target.tagName !== 'INPUT') e.preventDefault();
      if (state.selected.has(entry.path)) state.selected.delete(entry.path);
      else state.selected.add(entry.path);
      state.lastClickIdx = idx;
      updateSelectionUI();
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      if (state.selected.has(entry.path)) state.selected.delete(entry.path);
      else state.selected.add(entry.path);
      state.lastClickIdx = idx;
    } else if (e.shiftKey && state.lastClickIdx >= 0) {
      const a = Math.min(state.lastClickIdx, idx), b = Math.max(state.lastClickIdx, idx);
      for (let i = a; i <= b; i++) state.selected.add(items[i].path);
    } else {
      state.selected = new Set([entry.path]);
      state.lastClickIdx = idx;
    }
    updateSelectionUI();
  }

  function onRowDblClick(e) {
    if (e.target.closest('[data-check]') || e.target.closest('[data-more]')) return;
    const row = e.target.closest('.row');
    if (!row) return;
    const entry = currentItems()[Number(row.dataset.index)];
    if (!entry) return;
    if (state.search || isDriveListPath(state.path)) return; // tìm kiếm / ổ đĩa đã mở bằng 1 cú nhấp
    activateEntry(entry);
  }

  function onRowContextMenu(e) {
    const row = e.target.closest('.row');
    if (!row) return;
    e.preventDefault();
    const entry = currentItems()[Number(row.dataset.index)];
    if (!entry) return;
    if (canSelectHere() && !state.selected.has(entry.path)) {
      state.selected = new Set([entry.path]);
      state.lastClickIdx = Number(row.dataset.index);
      updateSelectionUI();
    }
    openContextMenu(e.clientX, e.clientY, entry);
  }

  // =========================================================================
  // Xem trước tệp
  // =========================================================================
  function previewList() {
    return currentItems().filter((e) => !e.dir && !e.outside);
  }

  function openPreview(entry, opts) {
    opts = opts || {};
    const list = previewList();
    let idx = list.findIndex((e) => e.path === entry.path);
    if (idx < 0) { list.unshift(entry); idx = 0; }
    else list[idx] = Object.assign({}, list[idx]);
    state.preview = {
      list, idx, editing: false, saving: false, dirty: false, canEdit: false, autoEdit: !!opts.edit,
      editText: '', originalText: '', encoding: 'utf-8', textData: null, loadedMtime: entry.mtime || 0,
    };
    $('#preview').classList.remove('hidden');
    document.body.style.overflow = 'hidden';
    document.body.classList.add('preview-open');
    renderPreview();
  }

  function closePreview() {
    state.preview = null;
    previewToken++;
    document.body.classList.remove('preview-open');
    const modal = $('#preview');
    if (modal) {
      modal.classList.add('hidden');
      const body = $('#preview-body');
      body.innerHTML = '';
      $$('video, audio, iframe', body).forEach((el) => { try { el.pause(); el.src = ''; } catch { /* ignore */ } });
    }
    document.body.style.overflow = '';
  }

  // Đóng bằng nút X / Esc / bấm ra nền: nếu đang sửa mà có thay đổi chưa lưu thì hỏi lại
  async function requestClosePreview() {
    const pv = state.preview;
    if (pv && pv.editing) { await cancelEditor(); return; }
    closePreview();
  }

  function stepPreview(delta) {
    const pv = state.preview;
    if (!pv || pv.editing || pv.list.length < 2) return;
    pv.idx = (pv.idx + delta + pv.list.length) % pv.list.length;
    pv.editing = false; pv.dirty = false; pv.canEdit = false; pv.textData = null; pv.autoEdit = false;
    renderPreview();
  }

  // ---- Trình sửa văn bản (mở ngay trong cửa sổ xem trước) ----
  function updateEditButton() {
    const pv = state.preview;
    const btn = $('#preview-edit');
    if (!btn) return;
    btn.classList.toggle('hidden', !(pv && pv.canEdit && !pv.editing));
  }

  function updateEditorStatus() {
    const pv = state.preview;
    const s = $('#editor-status');
    if (!pv || !s) return;
    s.textContent = pv.dirty ? '● Có thay đổi chưa lưu' : 'Đã lưu';
    s.classList.toggle('dirty', !!pv.dirty);
  }

  function enterEditMode() {
    const pv = state.preview;
    if (!pv || !pv.canEdit || pv.editing) return;
    pv.editing = true;
    pv.originalText = pv.textData ? pv.textData.text : '';
    pv.editText = pv.originalText;
    pv.dirty = false;
    pv.encoding = pv.textData ? (pv.textData.encoding || 'utf-8') : 'utf-8';
    pv.loadedMtime = pv.list[pv.idx].mtime;
    renderPreview();
  }

  async function cancelEditor() {
    const pv = state.preview;
    if (!pv || !pv.editing) return;
    if (pv.dirty) {
      const ok = await confirmDialog({
        title: 'Bỏ thay đổi chưa lưu?',
        icon: 'alert',
        messageHtml: '<p>Nội dung bạn sửa trong “' + esc(pv.list[pv.idx].name) + '” chưa được lưu. Nếu thoát bây giờ, các thay đổi sẽ mất.</p>',
        okLabel: 'Bỏ thay đổi', cancelLabel: 'Tiếp tục sửa',
      });
      if (!ok) return;
    }
    pv.editing = false; pv.dirty = false; pv.autoEdit = false;
    renderPreview();
  }

  async function saveEditor() {
    const pv = state.preview;
    if (!pv || !pv.editing || pv.saving) return;
    const entry = pv.list[pv.idx];
    pv.saving = true;
    const btn = $('#editor-save');
    if (btn) btn.disabled = true;
    try {
      let res;
      try {
        res = await api('/api/write', { method: 'POST', body: { path: entry.path, content: pv.editText, expectedMtime: pv.loadedMtime } });
      } catch (e) {
        if (e.status === 409 && /thay đổi/.test(e.message || '')) {
          const ok = await confirmDialog({
            title: 'Tệp đã bị thay đổi',
            icon: 'alert', danger: true,
            messageHtml: '<p>Tệp “' + esc(entry.name) + '” đã bị chương trình khác sửa kể từ lúc bạn mở.</p><p>Bạn có muốn <strong>ghi đè</strong> bằng nội dung đang sửa không?</p>',
            okLabel: 'Ghi đè', cancelLabel: 'Không lưu',
          });
          if (!ok) return;
          res = await api('/api/write', { method: 'POST', body: { path: entry.path, content: pv.editText } });
        } else { throw e; }
      }
      pv.originalText = pv.editText;
      pv.dirty = false;
      pv.loadedMtime = res.mtime;
      pv.textData = { binary: false, text: pv.editText, encoding: 'utf-8', size: res.size, truncated: false };
      pv.encoding = 'utf-8';
      entry.size = res.size;
      entry.mtime = res.mtime;
      $('#preview-meta').textContent = fmtSize(res.size) + ' · ' + fmtFullDate(res.mtime) + ' · ' + (pv.idx + 1) + '/' + pv.list.length;
      updateEditorStatus();
      toast('Đã lưu “' + entry.name + '”', 'ok');
      refreshCurrent(); // cập nhật kích thước / thời gian sửa trong danh sách phía sau
    } catch (e) {
      if (e.status !== 401) toast(e.message || 'Không lưu được tệp', 'error');
    } finally {
      pv.saving = false;
      const b2 = $('#editor-save');
      if (b2) b2.disabled = false;
    }
  }

  function renderEditor(pv, entry) {
    const body = $('#preview-body');
    body.innerHTML =
      '<div class="editor-wrap">' +
        '<div class="editor-bar">' +
          '<span class="editor-status" id="editor-status"></span>' +
          (pv.encoding === 'latin1' ? '<span class="editor-note">mã hóa latin1 — khi lưu sẽ thành UTF-8</span>' : '') +
          '<span class="spacer"></span>' +
          '<button type="button" class="btn btn-primary btn-sm" id="editor-save">' + iconSpan('check') + 'Lưu <span class="kbd">Ctrl+S</span></button>' +
          '<button type="button" class="btn btn-sm" id="editor-cancel">Hủy</button>' +
        '</div>' +
        '<textarea id="editor-text" class="editor-text" spellcheck="false" wrap="off" autocomplete="off" autocapitalize="off" aria-label="Nội dung tệp"></textarea>' +
      '</div>';
    const ta = $('#editor-text', body);
    ta.value = pv.editText;
    updateEditorStatus();
    const sync = () => { pv.editText = ta.value; pv.dirty = pv.editText !== pv.originalText; updateEditorStatus(); };
    ta.addEventListener('input', sync);
    ta.addEventListener('keydown', (e) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); e.stopPropagation(); saveEditor(); return; }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancelEditor(); return; }
      if (e.key === 'Tab' && !e.shiftKey && !mod && !e.altKey) {
        e.preventDefault();
        const s = ta.selectionStart, en = ta.selectionEnd;
        ta.setRangeText('\t', s, en, 'end');
        sync();
        return;
      }
      e.stopPropagation();
    });
    $('#editor-save', body).addEventListener('click', saveEditor);
    $('#editor-cancel', body).addEventListener('click', () => cancelEditor());
    ta.focus();
    try { ta.setSelectionRange(0, 0); ta.scrollTop = 0; } catch { /* bỏ qua */ }
  }

  function pvNote(icon, cls, title, text, extraHtml) {
    return '<div class="pv-note"><span class="ico ' + (cls || '') + '">' + svgIcon(icon) + '</span>' +
      (title ? '<h3>' + esc(title) + '</h3>' : '') +
      (text ? '<p>' + text + '</p>' : '') +
      (extraHtml ? '<div class="pv-actions">' + extraHtml + '</div>' : '') + '</div>';
  }

  function renderPreview() {
    const pv = state.preview;
    if (!pv) return;
    const entry = pv.list[pv.idx];
    const body = $('#preview-body');
    const token = ++previewToken;
    const kind = kindOf(entry.name);
    const ext = extOf(entry.name);
    const raw = '/api/raw?path=' + enc(entry.path);

    const pi = $('#preview-icon');
    pi.className = 'ico ft-' + kind;
    pi.innerHTML = svgIcon(KIND_ICON[kind] || 'file');
    $('#preview-name').textContent = entry.name;
    $('#preview-name').title = entry.path;
    const dl = $('#preview-download');
    dl.href = '/api/download?path=' + enc(entry.path);
    dl.setAttribute('download', entry.name);
    const open = $('#preview-open');
    open.href = raw;
    open.classList.toggle('hidden', pv.editing || !(PV_IMG.has(ext) || PV_AUDIO.has(ext) || PV_VIDEO.has(ext) || ext === 'pdf'));
    $('#preview-meta').textContent = fmtSize(entry.size) + ' · ' + fmtFullDate(entry.mtime) + ' · ' + (pv.idx + 1) + '/' + pv.list.length;
    $('#preview-prev').disabled = pv.list.length < 2 || pv.editing;
    $('#preview-next').disabled = pv.list.length < 2 || pv.editing;
    updateEditButton();

    // dừng media cũ
    $$('video, audio', body).forEach((el) => { try { el.pause(); } catch { /* ignore */ } });
    if (pv.editing) { renderEditor(pv, entry); return; }

    const dlBtn = '<a class="btn btn-primary" href="' + dl.href + '" download="' + esc(entry.name) + '">' + iconSpan('download') + 'Tải xuống</a>';
    const failNote = (msg) => pvNote('alert', 'ft-file', 'Không thể xem trước', esc(msg), dlBtn);

    if (PV_IMG.has(ext)) {
      body.innerHTML = '<img class="pv-img' + (['png', 'gif', 'webp'].includes(ext) ? ' checker' : '') + '" alt="' + esc(entry.name) + '">';
      const img = $('img', body);
      img.addEventListener('error', () => { if (previewToken === token) body.innerHTML = failNote('Trình duyệt không hiển thị được ảnh này.'); });
      img.src = raw;
      return;
    }
    if (PV_VIDEO.has(ext)) {
      body.innerHTML = '<video controls autoplay playsinline preload="metadata"></video>';
      const v = $('video', body);
      v.addEventListener('error', () => {
        if (previewToken !== token) return;
        body.innerHTML = pvNote('video', 'ft-video', 'Không phát được video', 'Định dạng này có thể không được trình duyệt hỗ trợ (ví dụ codec trong .mkv/.avi). Hãy tải xuống để mở bằng ứng dụng khác.', dlBtn);
      });
      v.src = raw;
      return;
    }
    if (PV_AUDIO.has(ext)) {
      body.innerHTML = '<div class="pv-note"><span class="ico ft-audio" style="width:64px;height:64px">' + svgIcon('audio') + '</span><h3>' + esc(entry.name) + '</h3><audio controls autoplay preload="metadata"></audio></div>';
      const a = $('audio', body);
      a.addEventListener('error', () => { if (previewToken === token) body.innerHTML = pvNote('audio', 'ft-audio', 'Không phát được âm thanh', 'Định dạng này có thể không được trình duyệt hỗ trợ. Hãy tải xuống để mở bằng ứng dụng khác.', dlBtn); });
      a.src = raw;
      return;
    }
    if (ext === 'pdf') {
      body.innerHTML = '<iframe class="pv-pdf" title="' + esc(entry.name) + '"></iframe>';
      $('iframe', body).src = raw;
      return;
    }
    if (kind === 'code' || kind === 'text' || (kind === 'file' && entry.size <= 512 * 1024)) {
      body.innerHTML = '<div class="pv-spinner"></div>';
      pv.canEdit = false;
      updateEditButton();
      api('/api/text?path=' + enc(entry.path)).then((data) => {
        if (previewToken !== token || state.preview !== pv) return;
        if (data.binary) {
          body.innerHTML = pvNote('file', 'ft-file', 'Tệp nhị phân', 'Tệp này không phải văn bản nên không xem trước được. Dung lượng: ' + fmtSize(data.size) + '.', dlBtn);
          return;
        }
        pv.textData = data;
        pv.loadedMtime = entry.mtime;
        pv.canEdit = !data.truncated && data.size <= 2 * 1024 * 1024;
        updateEditButton();
        if (pv.autoEdit) {
          pv.autoEdit = false;
          if (pv.canEdit) { enterEditMode(); return; }
        }
        body.innerHTML = '<pre class="pv-text">' + esc(data.text) + '</pre>' +
          (data.truncated ? '<div class="pv-trunc">Tệp quá lớn — chỉ hiển thị 1 MB đầu tiên. ' + dlBtn + '</div>' : '');
      }).catch((e) => {
        if (previewToken !== token) return;
        body.innerHTML = failNote(e.message || 'Không đọc được tệp.');
      });
      return;
    }
    let msg = 'Định dạng tệp này chưa hỗ trợ xem trước.';
    if (kind === 'archive') msg = ext === 'zip' ? 'Tệp ZIP không xem trước trực tiếp được. Bạn có thể giải nén ngay trên máy chủ hoặc tải xuống.' : 'Tệp nén không xem trước được. Hãy tải xuống và giải nén.';
    else if (kind === 'doc' || kind === 'sheet' || kind === 'ppt') msg = 'Tệp văn phòng không xem trước trực tiếp được. Hãy tải xuống để mở bằng ứng dụng phù hợp.';
    else if (kind === 'exe') msg = 'Tệp thực thi / thư viện — hãy tải xuống nếu bạn tin tưởng nguồn gốc.';
    let extra = dlBtn;
    if (ext === 'zip') {
      extra = '<button type="button" class="btn btn-primary" data-pv="unzip-here">' + iconSpan('extract') + 'Giải nén tại đây</button>' +
        '<button type="button" class="btn" data-pv="unzip-folder">' + iconSpan('folder-plus') + 'Giải nén vào thư mục riêng</button>' + dlBtn;
    }
    body.innerHTML = pvNote(KIND_ICON[kind] || 'file', 'ft-' + kind, 'Không có bản xem trước', msg, extra);
  }

  // =========================================================================
  // Tìm kiếm
  // =========================================================================
  function endSearchUI() {
    state.search = null;
    state.selected.clear();
    const si = $('#search-input');
    if (si) si.value = '';
  }

  function clearSearch() {
    if (!state.search) return;
    endSearchUI();
    render();
  }

  async function doSearch(q, silent) {
    q = String(q || '').trim();
    if (!q) { clearSearch(); return; }
    const base = state.path;
    state.search = { q, base, results: [], truncated: false, loading: true, sorted: null };
    state.selected.clear();
    hideCtxMenu();
    render();
    try {
      const data = await api('/api/search?path=' + enc(base) + '&q=' + enc(q));
      if (!state.search || state.search.q !== q || state.search.base !== base) return;
      state.search = { q, base: data.base, results: data.results || [], truncated: !!data.truncated, loading: false, sorted: null };
      if (!silent && !state.search.results.length) toast('Không tìm thấy tệp nào khớp với “' + q + '”', 'info');
    } catch (e) {
      if (!state.search || state.search.q !== q) return;
      state.search = null;
      toast(e.message, 'error');
    }
    render();
  }

  // =========================================================================
  // Tải lên
  // =========================================================================
  const uploadState = { overwriteAll: false, skipAll: false, hideTimer: null };

  function showUploadPanel() {
    clearTimeout(uploadState.hideTimer);
    $('#upload-panel').classList.remove('hidden');
  }
  function scheduleHideUploadPanel(delay) {
    clearTimeout(uploadState.hideTimer);
    uploadState.hideTimer = setTimeout(() => { $('#upload-panel').classList.add('hidden'); }, delay);
  }

  function addUploadItem(name) {
    const el = document.createElement('div');
    el.className = 'up-item';
    el.innerHTML = '<div class="up-row"><span class="up-name"></span><span class="up-status">0%</span></div><div class="up-bar"><div class="up-fill"></div></div>';
    $('.up-name', el).textContent = name;
    $('.up-name', el).title = name;
    const list = $('#upload-list');
    list.appendChild(el);
    list.scrollTop = list.scrollHeight;
    return { el, fill: $('.up-fill', el), status: $('.up-status', el) };
  }

  function markUpload(ui, type, text) {
    ui.el.classList.remove('done', 'error');
    if (type === 'done') { ui.el.classList.add('done'); ui.fill.style.width = '100%'; }
    else if (type === 'error') { ui.el.classList.add('error'); }
    else if (type === 'pending') { ui.el.classList.remove('done', 'error'); }
    ui.status.textContent = text;
    ui.status.title = text;
  }

  function doUpload(file, dir, name, ui, overwrite) {
    return new Promise((resolve, reject) => {
      ui.el.classList.remove('done', 'error');
      ui.fill.style.width = '0%';
      ui.status.textContent = '0%';
      const url = '/api/upload?dir=' + enc(dir) + '&name=' + enc(name) + (overwrite ? '&overwrite=1' : '');
      const xhr = new XMLHttpRequest();
      xhr.open('POST', url);
      xhr.setRequestHeader('X-FM', '1');
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && e.total > 0) {
          const pct = Math.floor((e.loaded / e.total) * 100);
          ui.fill.style.width = pct + '%';
          ui.status.textContent = pct + '%';
        }
      };
      xhr.onload = () => {
        let data = null;
        try { data = JSON.parse(xhr.responseText); } catch { /* ignore */ }
        if (xhr.status >= 200 && xhr.status < 300) {
          markUpload(ui, 'done', 'Xong');
          resolve(data || {});
        } else {
          const err = new Error((data && data.error) || ('Lỗi ' + xhr.status));
          err.status = xhr.status;
          reject(err);
        }
      };
      xhr.onerror = () => reject(new Error('Lỗi kết nối'));
      xhr.onabort = () => reject(new Error('Đã hủy'));
      xhr.send(file);
    });
  }

  // items: mảng File, hoặc mảng { file, rel } (rel = đường dẫn tương đối khi kéo thả / chọn cả thư mục)
  async function uploadFiles(fileList, dir, opts) {
    opts = opts || {};
    let items = [];
    if (Array.isArray(fileList) && fileList.length && fileList[0] && fileList[0].file) {
      items = fileList.filter((it) => it.file && it.file.name);
    } else {
      items = Array.prototype.slice.call(fileList || [])
        .filter((f) => f && f.name)
        .map((f) => ({ file: f, rel: (opts.relative && f.webkitRelativePath) ? f.webkitRelativePath : '' }));
    }
    if (!items.length) return;
    dir = normalizeVp(dir);
    uploadState.overwriteAll = false;
    uploadState.skipAll = false;
    showUploadPanel();
    $('#upload-list').innerHTML = '';
    const total = items.length;
    let ok = 0, skip = 0, fail = 0, done = 0;
    const setTitle = () => {
      $('#upload-title').textContent = done < total ? 'Đang tải lên ' + Math.min(done + 1, total) + '/' + total + '…' : 'Tải lên hoàn tất (' + ok + '/' + total + ')';
    };
    setTitle();

    for (let itemIdx = 0; itemIdx < items.length; itemIdx++) {
      const file = items[itemIdx].file;
      let targetDir = dir;
      let name = file.name;
      const rel = items[itemIdx].rel || '';
      if (rel) {
        const parts = rel.split('/').filter(Boolean);
        name = parts.pop() || file.name;
        let cur = dir;
        let dirOk = true;
        for (const part of parts) {
          try { await api('/api/mkdir', { method: 'POST', body: { dir: cur, name: part } }); }
          catch (e) { if (e.status !== 409) { dirOk = false; break; } }
          cur = joinVp(cur, part);
        }
        if (!dirOk) {
          const ui = addUploadItem(rel || name);
          markUpload(ui, 'error', 'Không tạo được thư mục');
          fail++; done++; setTitle();
          continue;
        }
        targetDir = cur;
      }
      const ui = addUploadItem(name);
      try {
        if (uploadState.skipAll) { markUpload(ui, 'done', 'Bỏ qua'); skip++; }
        else {
          await doUpload(file, targetDir, name, ui, uploadState.overwriteAll);
          ok++;
        }
      } catch (e) {
        if (e.status === 409) {
          if (uploadState.overwriteAll) {
            try { await doUpload(file, targetDir, name, ui, true); ok++; }
            catch (e2) { markUpload(ui, 'error', e2.message); fail++; }
          } else if (uploadState.skipAll) {
            markUpload(ui, 'done', 'Bỏ qua'); skip++;
          } else {
            ui.el.classList.remove('done', 'error');
            ui.fill.style.width = '100%';
            ui.status.textContent = 'Đã tồn tại';
            const choice = await askOverwrite([name]);
            if (choice === 'overwrite') {
              try { await doUpload(file, targetDir, name, ui, true); ok++; }
              catch (e2) { markUpload(ui, 'error', e2.message); fail++; }
            } else if (choice === 'skip') {
              markUpload(ui, 'done', 'Bỏ qua'); skip++;
            } else {
              // Hủy phần còn lại
              markUpload(ui, 'error', 'Đã hủy');
              fail++;
              done++;
              for (const rest of items.slice(itemIdx + 1)) {
                const rui = addUploadItem(rest.rel || rest.file.name);
                markUpload(rui, 'error', 'Đã hủy');
              }
              break;
            }
          }
        } else {
          markUpload(ui, 'error', e.message || 'Lỗi');
          fail++;
        }
      }
      done++;
      setTitle();
    }

    $('#upload-title').textContent = fail > 0 && done < total
      ? 'Tải lên đã dừng (' + ok + '/' + total + ' thành công)'
      : 'Tải lên hoàn tất (' + ok + '/' + total + ')';
    if (ok > 0) refreshCurrent();
    if (ok > 0) toast('Đã tải lên ' + ok + ' tệp' + (skip ? ', bỏ qua ' + skip : ''), 'ok');
    if (fail > 0) toast(fail + ' tệp chưa được tải lên', 'error');
    scheduleHideUploadPanel(fail ? 9000 : 3500);
  }

  // =========================================================================
  // Kéo thả
  // =========================================================================
  let dragDepth = 0;
  let dropRowEl = null;

  function dtTypes(e) {
    const dt = e.dataTransfer;
    if (!dt || !dt.types) return [];
    return Array.prototype.slice.call(dt.types);
  }
  function isFileDrag(e) { return dtTypes(e).indexOf('Files') >= 0; }
  function isInternalDrag(e) { return dtTypes(e).indexOf('application/x-fm') >= 0; }

  function setDropRow(el) {
    if (dropRowEl === el) return;
    if (dropRowEl) dropRowEl.classList.remove('drop-target');
    dropRowEl = el;
    if (dropRowEl) dropRowEl.classList.add('drop-target');
  }

  function rowUnder(e) {
    const el = document.elementFromPoint(e.clientX, e.clientY);
    if (!el || !el.closest) return null;
    const row = el.closest('.row[data-dir="1"]');
    if (!row || isReadOnlyView() || row.classList.contains('dragging')) return null;
    return row;
  }

  function showDropOverlay(dir) {
    $('#drop-text').textContent = 'Thả tệp hoặc thư mục vào đây để tải lên “' + (dir === '/' ? state.rootName : baseName(dir)) + '”';
    $('#drop-overlay').classList.remove('hidden');
  }
  function hideDropOverlay() {
    dragDepth = 0;
    $('#drop-overlay').classList.add('hidden');
  }

  // Duyệt đệ quy các mục được kéo thả từ hệ điều hành (tệp + cả thư mục), giữ nguyên cấu trúc
  function readAllDirEntries(reader) {
    return new Promise((resolve, reject) => {
      const out = [];
      const next = () => reader.readEntries((batch) => {
        if (!batch || !batch.length) { resolve(out); return; }
        for (const b of batch) out.push(b);
        next();
      }, reject);
      next();
    });
  }

  async function collectDroppedEntries(entries) {
    const result = [];
    async function walk(entry, prefix) {
      if (entry.isFile) {
        const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
        result.push({ file, rel: prefix + entry.name });
      } else if (entry.isDirectory) {
        const children = await readAllDirEntries(entry.createReader());
        for (const ch of children) await walk(ch, prefix + entry.name + '/');
      }
    }
    for (const en of entries) await walk(en, '');
    return result;
  }

  // =========================================================================
  // Gắn sự kiện
  // =========================================================================
  function bindEvents() {
    // ---- Đăng nhập ----
    $('#login-form').addEventListener('submit', onLoginSubmit);
    $('#login-toggle').addEventListener('click', toggleLoginPassword);
    $('#login-pass').addEventListener('input', hideLoginError);

    // ---- Thanh trên ----
    $('#btn-logout').addEventListener('click', logout);
    $('#btn-theme').addEventListener('click', () => {
      const cur = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      applyTheme(cur);
      store.set('fm_theme', cur);
    });
    $('#btn-menu').addEventListener('click', toggleSidebar);
    $('#sidebar-backdrop').addEventListener('click', closeSidebar);

    const si = $('#search-input');
    si.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); doSearch(si.value); si.blur(); }
      else if (e.key === 'Escape') { e.preventDefault(); if (state.search) clearSearch(); si.blur(); }
    });
    si.addEventListener('input', () => { if (!si.value.trim() && state.search) clearSearch(); });
    $('#btn-search-clear').addEventListener('click', () => { clearSearch(); });
    $('#search-banner').addEventListener('click', (e) => {
      if (e.target.closest('[data-act="exit-search"]')) { clearSearch(); return; }
      if (e.target.closest('[data-act="empty-trash"]')) emptyTrash();
    });

    // ---- Sidebar (vị trí nhanh + ổ đĩa) ----
    $('#sidebar').addEventListener('click', (e) => {
      const b = e.target.closest('[data-nav]');
      if (!b) return;
      hideCtxMenu();
      if (state.search) endSearchUI();
      navigate(b.dataset.nav);
    });
    $('#chk-hidden').checked = state.showHidden;
    $('#chk-hidden').addEventListener('change', (e) => {
      state.showHidden = e.target.checked;
      saveState();
      render();
    });
    $('#btn-upload-folder').addEventListener('click', () => {
      if (isReadOnlyView()) { toast('Hãy mở một thư mục (thoát tìm kiếm / trang Máy tính) trước khi tải lên', 'warn'); return; }
      $('#folder-input').click();
    });

    // ---- Toolbar ----
    $('#btn-back').addEventListener('click', () => history.back());
    $('#btn-fwd').addEventListener('click', () => history.forward());
    $('#btn-up').addEventListener('click', goUp);
    $('#btn-refresh').addEventListener('click', refreshCurrent);
    $('#btn-view').addEventListener('click', () => {
      state.view = state.view === 'grid' ? 'list' : 'grid';
      saveState();
      render();
    });
    $('#btn-upload').addEventListener('click', () => {
      if (isReadOnlyView()) return;
      $('#file-input').click();
    });
    $('#btn-new-folder').addEventListener('click', newFolder);
    $('#btn-new-file').addEventListener('click', newFile);
    $('#breadcrumbs').addEventListener('click', (e) => {
      const b = e.target.closest('[data-nav]');
      if (b) navigate(b.dataset.nav);
    });

    // ---- Chọn tệp để tải lên ----
    $('#file-input').addEventListener('change', (e) => {
      const files = Array.prototype.slice.call(e.target.files || []);
      e.target.value = '';
      if (files.length) uploadFiles(files, state.path);
    });
    $('#folder-input').addEventListener('change', (e) => {
      const files = Array.prototype.slice.call(e.target.files || []);
      e.target.value = '';
      if (files.length) uploadFiles(files, state.path, { relative: true });
    });

    // ---- Danh sách tệp ----
    const listEl = $('#file-list');
    listEl.addEventListener('click', onRowClick);
    listEl.addEventListener('dblclick', onRowDblClick);
    listEl.addEventListener('contextmenu', onRowContextMenu);
    // ảnh thumbnail lỗi -> thay bằng biểu tượng
    listEl.addEventListener('error', (e) => {
      const t = e.target;
      if (t && t.tagName === 'IMG' && t.parentElement && t.parentElement.dataset.thumb) {
        t.parentElement.innerHTML = svgIcon('image');
      }
    }, true);
    listEl.addEventListener('dragstart', (e) => {
      const row = e.target.closest ? e.target.closest('.row') : null;
      if (!row || isReadOnlyView()) { e.preventDefault(); return; }
      const entry = currentItems()[Number(row.dataset.index)];
      if (!entry) { e.preventDefault(); return; }
      hideCtxMenu();
      if (!state.selected.has(entry.path)) {
        state.selected = new Set([entry.path]);
        state.lastClickIdx = Number(row.dataset.index);
        updateSelectionUI();
      }
      try {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('application/x-fm', JSON.stringify(Array.from(state.selected)));
        e.dataTransfer.setData('text/plain', entry.name);
      } catch { /* ignore */ }
      row.classList.add('dragging');
    });
    listEl.addEventListener('dragend', () => {
      $$('.row.dragging').forEach((r) => r.classList.remove('dragging'));
      setDropRow(null);
    });

    $('#list-header').addEventListener('click', (e) => {
      // Không để click ở thanh tiêu đề nổi lên #file-area (sẽ bị hiểu là click vùng trống -> bỏ chọn)
      e.stopPropagation();
      if (e.target.closest('[data-check-all]')) {
        if (e.target.tagName !== 'INPUT') e.preventDefault();
        toggleSelectAll();
        return;
      }
      const lh = e.target.closest('[data-sort]');
      if (!lh) return;
      const k = lh.dataset.sort;
      if (state.sortKey === k) state.sortDir *= -1;
      else { state.sortKey = k; state.sortDir = k === 'mtime' ? -1 : 1; }
      saveState();
      renderFileList();
    });

    // ---- Thanh lựa chọn ----
    $('#selection-bar').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      const act = btn.dataset.act;
      const sel = selectedEntries();
      const paths = sel.map((x) => x.path);
      const ids = sel.map((x) => x.trashId).filter(Boolean);
      if (act === 'clear') { state.selected.clear(); updateSelectionUI(); }
      else if (act === 'download') { if (paths.length === 1) triggerDownload('/api/download?path=' + enc(paths[0])); else downloadZip(paths); }
      else if (act === 'zip') downloadZip(paths);
      else if (act === 'copy') setClipboard('copy', paths);
      else if (act === 'cut') setClipboard('cut', paths);
      else if (act === 'rename') { if (sel.length === 1) renameEntry(sel[0]); }
      else if (act === 'delete') deleteEntries(sel);
      else if (act === 'paste') pasteInto(state.path);
      else if (act === 'restore') restoreTrash(ids);
      else if (act === 'purge') purgeTrash(ids);
      else if (act === 'empty-trash') emptyTrash();
    });

    // ---- Menu ngữ cảnh ----
    const menu = $('#ctx-menu');
    menu.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-i]');
      if (!btn) return;
      const it = ctxItems[Number(btn.dataset.i)];
      hideCtxMenu();
      if (it && it.act) it.act();
    });
    menu.addEventListener('contextmenu', (e) => e.preventDefault());

    // ---- Vùng nền (click phải vào chỗ trống) ----
    $('#file-area').addEventListener('contextmenu', (e) => {
      if (e.target.closest('.row')) return;
      e.preventDefault();
      if (state.search) { hideCtxMenu(); return; }
      openContextMenu(e.clientX, e.clientY, null);
    });
    $('#file-area').addEventListener('click', (e) => {
      if (e.target.closest('.row')) return;
      // Bỏ chọn khi bấm vào vùng trống (trừ khi click xuất phát từ thanh tiêu đề)
      const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
      if (path.some((el) => el && el.id === 'list-header')) return;
      if (state.selected.size) { state.selected.clear(); updateSelectionUI(); }
    });

    // ---- Đóng menu / sidebar khi bấm ra ngoài ----
    document.addEventListener('mousedown', (e) => {
      if (!e.target.closest('#ctx-menu')) hideCtxMenu();
      if ($('#sidebar').classList.contains('open') && !e.target.closest('#sidebar') && !e.target.closest('#btn-menu')) closeSidebar();
    }, true);
    window.addEventListener('resize', hideCtxMenu);
    window.addEventListener('blur', () => { setDropRow(null); });
    $('#file-area').addEventListener('scroll', () => { if (!$('#ctx-menu').classList.contains('hidden')) hideCtxMenu(); }, { passive: true });
    document.addEventListener('scroll', (e) => {
      if (e.target && e.target.id === 'file-area') hideCtxMenu();
    }, true);

    // ---- Lịch sử trình duyệt ----
    window.addEventListener('popstate', () => {
      const p = parseHash() || '/';
      const current = state.pendingPath || state.path;
      if (p === current && !state.search) return;
      syncHistoryOnPop(p);
      updateNavButtons();
      loadDir(p, { keepSelection: false });
    });

    // ---- Xem trước / trình sửa ----
    $('#preview-close').addEventListener('click', requestClosePreview);
    $('#preview-prev').addEventListener('click', () => stepPreview(-1));
    $('#preview-next').addEventListener('click', () => stepPreview(1));
    $('#preview').addEventListener('mousedown', (e) => { if (e.target === e.currentTarget) requestClosePreview(); });
    $('#preview-edit').addEventListener('click', enterEditMode);
    $('#preview-body').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-pv]');
      if (!btn || !state.preview) return;
      const entry = state.preview.list[state.preview.idx];
      const act = btn.dataset.pv;
      if (act === 'unzip-here') extractZip(entry.path, parentOf(entry.path));
      else if (act === 'unzip-folder') extractZipToFolder(entry);
    });

    // ---- Bảng tải lên ----
    $('#upload-close').addEventListener('click', () => $('#upload-panel').classList.add('hidden'));

    // ---- Kéo thả ----
    document.addEventListener('dragenter', (e) => {
      if (!isFileDrag(e)) return;
      dragDepth++;
      if (isReadOnlyView()) return;
      const row = rowUnder(e);
      showDropOverlay(row ? row.dataset.path : state.path);
    });
    document.addEventListener('dragleave', (e) => {
      if (!isFileDrag(e)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) { $('#drop-overlay').classList.add('hidden'); setDropRow(null); }
    });
    document.addEventListener('dragover', (e) => {
      if (isFileDrag(e)) {
        if (isReadOnlyView()) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        const row = rowUnder(e);
        setDropRow(row);
        showDropOverlay(row ? row.dataset.path : state.path);
      } else if (isInternalDrag(e)) {
        const row = rowUnder(e);
        if (row) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          setDropRow(row);
        } else {
          setDropRow(null);
        }
      }
    });
    document.addEventListener('drop', (e) => {
      const dt = e.dataTransfer;
      if (!dt) return;
      const internal = isInternalDrag(e);
      // Thu thập thông tin kéo thả NGAY (DataTransfer sẽ bị xóa sau khi handler kết thúc)
      const rawItems = dt.items ? Array.prototype.slice.call(dt.items) : [];
      const entries = [];
      let hasDir = false;
      if (!internal && rawItems.length) {
        for (const it of rawItems) {
          if (it.kind !== 'file' || typeof it.webkitGetAsEntry !== 'function') continue;
          let en = null;
          try { en = it.webkitGetAsEntry(); } catch { en = null; }
          if (!en) continue;
          if (en.isDirectory) hasDir = true;
          entries.push(en);
        }
      }
      const files = dt.files ? Array.prototype.slice.call(dt.files) : [];
      if (!internal && !files.length && !entries.length) return;
      if (isReadOnlyView()) { hideDropOverlay(); return; }
      e.preventDefault();
      const row = rowUnder(e);
      const destDir = row ? row.dataset.path : state.path;
      hideDropOverlay();
      setDropRow(null);
      $$('.row.dragging').forEach((r) => r.classList.remove('dragging'));
      if (internal) {
        if (!row) return;
        let paths = [];
        try { paths = JSON.parse(dt.getData('application/x-fm') || '[]'); } catch { /* ignore */ }
        const dest = row.dataset.path;
        paths = paths.filter((p) => p && dest !== p && !dest.startsWith(p + '/'));
        if (paths.length) {
          state.selected.clear();
          updateSelectionUI();
          runTransfer('move', paths, dest);
        }
      } else if (hasDir && entries.length) {
        // Kéo thả cả thư mục (và/hoặc nhiều tệp lẫn thư mục): duyệt đệ quy, giữ nguyên cấu trúc
        collectDroppedEntries(entries).then((list) => {
          if (list.length) uploadFiles(list, destDir);
          else toast('Không tìm thấy tệp nào để tải lên', 'warn');
        }).catch(() => toast('Không đọc được nội dung kéo thả', 'error'));
      } else if (files.length) {
        uploadFiles(files, destDir);
      } else if (entries.length) {
        Promise.all(entries.map((en) => new Promise((resolve, reject) => en.file(resolve, reject))))
          .then((fs2) => { if (fs2.length) uploadFiles(fs2, destDir); })
          .catch(() => toast('Không đọc được tệp kéo thả', 'error'));
      }
    });

    // ---- Phím tắt ----
    document.addEventListener('keydown', onGlobalKey);
  }

  function onGlobalKey(e) {
    if ($('.dialog-overlay')) return;
    if (state.preview) {
      if (state.preview.editing) return; // trình sửa tự xử lý phím (Ctrl+S, Esc, Tab…)
      if (e.key === 'Escape') { e.preventDefault(); requestClosePreview(); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); stepPreview(-1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); stepPreview(1); }
      return;
    }
    const t = e.target;
    const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
    if (typing) return;
    if ($('#app').classList.contains('hidden')) return;
    if ($('#login-screen').classList.contains('hidden') === false) return;

    const mod = e.ctrlKey || e.metaKey;
    if (mod) {
      const k = e.key.toLowerCase();
      if (k === 'a') { if (canSelectHere()) { e.preventDefault(); selectAll(); } }
      else if (k === 'c') { if (state.selected.size && !isTrashView()) { e.preventDefault(); setClipboard('copy', Array.from(state.selected)); } }
      else if (k === 'x') { if (state.selected.size && !isTrashView()) { e.preventDefault(); setClipboard('cut', Array.from(state.selected)); } }
      else if (k === 'v') { if (state.clipboard && !isReadOnlyView()) { e.preventDefault(); pasteInto(state.path); } }
      else if (k === 'f') { e.preventDefault(); const si = $('#search-input'); si.focus(); si.select(); }
      return;
    }
    if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); history.back(); return; }
    if (e.altKey && e.key === 'ArrowRight') { e.preventDefault(); history.forward(); return; }
    if (e.altKey) return;

    if (e.key === 'Escape') {
      if (!$('#ctx-menu').classList.contains('hidden')) { hideCtxMenu(); return; }
      if (state.search) { e.preventDefault(); clearSearch(); return; }
      if (state.selected.size) { e.preventDefault(); state.selected.clear(); updateSelectionUI(); }
      return;
    }
    if (e.key === 'Delete') {
      if (state.selected.size) {
        e.preventDefault();
        if (isTrashView()) purgeTrash(selectedEntries().map((x) => x.trashId));
        else deleteEntries(selectedEntries());
      }
      return;
    }
    if (e.key === 'F2') {
      if (isTrashView()) return;
      const sel = selectedEntries();
      if (sel.length === 1) { e.preventDefault(); renameEntry(sel[0]); }
      return;
    }
    if (e.key === 'Enter') {
      const sel = selectedEntries();
      if (sel.length === 1) { e.preventDefault(); activateEntry(sel[0]); }
      return;
    }
    if (e.key === 'Backspace') {
      if (!state.search) { e.preventDefault(); goUp(); }
      return;
    }
  }

  // =========================================================================
  // Giao diện sáng / tối + khởi động
  // =========================================================================
  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    const btn = $('#btn-theme');
    if (btn) btn.innerHTML = iconSpan(theme === 'dark' ? 'sun' : 'moon');
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#141925' : '#ffffff');
  }

  function initStaticIcons() {
    $$('[data-icon]').forEach((el) => { el.innerHTML = svgIcon(el.dataset.icon); });
  }

  async function boot() {
    initStaticIcons();
    const saved = store.get('fm_theme', null);
    const prefersLight = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches;
    applyTheme(saved || (prefersLight ? 'light' : 'dark'));
    bindEvents();
    try {
      const res = await fetch('/api/me', { headers: { 'X-FM': '1' }, credentials: 'same-origin' });
      const me = await res.json();
      state.authDisabled = !!me.authDisabled;
      if (me.authed) await startApp();
      else showLogin();
    } catch {
      showLogin();
      showLoginError('Không kết nối được tới máy chủ. Hãy kiểm tra máy chủ đã chạy chưa.');
      $('#login-btn').disabled = true;
    }
  }

  boot();
})();
