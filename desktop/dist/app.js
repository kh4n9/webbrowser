/* FileBox — Bảng điều khiển máy chủ (giao diện app desktop Rust/Tauri) */
(function () {
  'use strict';

  const { invoke } = window.__TAURI__.core;
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const ICON_COPY = '<svg viewBox="0 0 24 24" class="ico" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>';
  const ICON_PLAY = '<path d="M8 5.2v13.6L19 12z" fill="currentColor" stroke="none"/>';
  const ICON_PAUSE = '<rect x="6" y="5" width="4" height="14" rx="1" fill="currentColor" stroke="none"/><rect x="14" y="5" width="4" height="14" rx="1" fill="currentColor" stroke="none"/>';
  const ICON_EYE = '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>';
  const ICON_EYE_OFF = '<path d="M3 3l18 18"/><path d="M10.6 5.2A10.6 10.6 0 0 1 12 5c6.4 0 10 7 10 7a17.6 17.6 0 0 1-3.4 4.3"/><path d="M6.5 6.8C3.9 8.5 2 12 2 12s3.6 7 10 7c1.7 0 3.3-.5 4.6-1.2"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>';

  let status = null;
  let baseline = null; // giá trị form lúc tải từ cấu hình
  let busy = false;
  let selectedAddr = null; // url đang chọn để hiện QR
  let lastLogsKey = '';
  let firstLogsRender = true;
  let toastTimer = null;
  let msgTimer = null;

  // ---------- Thông báo nhỏ ----------
  function toast(msg, isError) {
    const el = $('#toast');
    el.textContent = msg;
    el.className = 'toast' + (isError ? ' error' : '');
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), isError ? 4200 : 2600);
  }

  function formMsg(text, kind) {
    const el = $('#form-msg');
    el.textContent = text || '';
    el.className = 'form-msg' + (kind ? ' ' + kind : '');
    clearTimeout(msgTimer);
    if (text && kind === 'ok') msgTimer = setTimeout(() => { if (el.textContent === text) { el.textContent = ''; el.className = 'form-msg'; } }, 4000);
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (e) { /* thử cách dự phòng */ }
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
    } catch (e) {
      return false;
    }
  }

  // ---------- Form cấu hình ----------
  function captureForm() {
    return {
      port: Number($('#port').value),
      root: $('#root').value.trim(),
      password: $('#password').value,
      allowDrives: $('#allowDrives').checked,
    };
  }

  function sameSettings(a, b) {
    return !!a && !!b && a.port === b.port && a.root === b.root && a.password === b.password && a.allowDrives === b.allowDrives;
  }

  function fillForm(s) {
    $('#root').value = s.root || '';
    $('#port').value = s.port || 8080;
    $('#password').value = s.password || '';
    $('#allowDrives').checked = !!s.allowDrives;
    baseline = captureForm();
    updateDirty();
  }

  function updateDirty() {
    const dirty = !sameSettings(captureForm(), baseline);
    $('#btn-save').disabled = !dirty || busy;
    $('#btn-reset').disabled = !dirty || busy;
    $('#btn-save').textContent = busy ? 'Đang lưu…' : 'Lưu và áp dụng';
  }

  // ---------- Hiển thị trạng thái ----------
  function render(s) {
    status = s;

    // Thanh trên
    $('#version').textContent = 'v' + (s.version || '');
    const pill = $('#pill');
    pill.className = 'pill ' + (s.running ? 'pill-running' : 'pill-stopped');
    $('#pill-text').textContent = s.running ? 'Đang chạy' : 'Đã dừng';

    // Thẻ trạng thái
    const heroDot = $('#hero-dot');
    heroDot.className = 'hero-dot ' + (s.running ? 'on' : 'off');
    $('#hero-title').textContent = s.running ? 'Máy chủ đang chạy' : 'Máy chủ đã dừng';
    const sub = $('#hero-sub');
    if (s.running) {
      sub.innerHTML = 'Đang phục vụ tại <b>' + esc(s.localUrl) + '</b> — truy cập từ điện thoại / máy khác bằng địa chỉ bên dưới và mật khẩu trong mục Cấu hình.';
    } else {
      sub.textContent = 'Máy chủ chưa chạy. Nhấn “Khởi động máy chủ” để bắt đầu phục vụ trong LAN / Tailscale.';
    }
    const portNote = $('#port-note');
    if (s.running && s.requestedPort && s.port !== s.requestedPort) {
      portNote.textContent = 'Cổng ' + s.requestedPort + ' đang được chương trình khác sử dụng — máy chủ đang chạy ở cổng ' + s.port + '.';
      portNote.classList.remove('hidden');
    } else {
      portNote.classList.add('hidden');
    }
    const errBox = $('#error-box');
    if (s.lastError) {
      errBox.textContent = s.lastError;
      errBox.classList.remove('hidden');
    } else {
      errBox.classList.add('hidden');
    }

    // Nút hành động
    const btnOpen = $('#btn-open');
    btnOpen.disabled = !s.running;
    const btnToggle = $('#btn-toggle');
    btnToggle.className = 'btn btn-lg' + (s.running ? '' : ' btn-primary');
    btnToggle.innerHTML = '<svg viewBox="0 0 24 24" class="ico" aria-hidden="true">' + (s.running ? ICON_PAUSE : ICON_PLAY) + '</svg><span>' + (s.running ? 'Dừng máy chủ' : 'Khởi động máy chủ') + '</span>';

    renderAccess(s);
    renderLogs(s.logs || []);
    $('#config-path').textContent = s.configPath || '';
    $('#drives-row').classList.toggle('hidden', !s.drivesSupported);

    // Đồng bộ form khi người dùng chưa sửa gì (lần đầu, hoặc cấu hình đổi từ bên ngoài)
    const fromStatus = { port: s.requestedPort || s.port || 8080, root: s.root || '', password: s.password || '', allowDrives: !!s.allowDrives };
    const formClean = baseline ? sameSettings(captureForm(), baseline) : true;
    if (!busy && (!baseline || (formClean && !sameSettings(baseline, fromStatus)))) {
      fillForm(fromStatus);
    }
  }

  function renderAccess(s) {
    const empty = $('#access-empty');
    const body = $('#access-body');
    if (!s.running) {
      body.classList.add('hidden');
      empty.classList.remove('hidden');
      empty.textContent = 'Máy chủ đang dừng. Khởi động máy chủ để xem địa chỉ truy cập và mã QR.';
      return;
    }
    const list = s.addresses || [];
    if (!list.length) {
      body.classList.add('hidden');
      empty.classList.remove('hidden');
      empty.textContent = 'Chưa tìm thấy địa chỉ LAN / Tailscale. Kiểm tra máy đã kết nối Wi-Fi/LAN hoặc đã cài và bật Tailscale, sau đó nhấn “Dừng máy chủ” rồi “Khởi động máy chủ” lại.';
      return;
    }
    empty.classList.add('hidden');
    body.classList.remove('hidden');

    if (!selectedAddr || !list.some((a) => a.url === selectedAddr)) {
      const lan = list.find((a) => a.kind === 'lan');
      selectedAddr = (lan || list[0]).url;
    }

    const listEl = $('#address-list');
    listEl.innerHTML = list.map((a) => {
      const active = a.url === selectedAddr;
      return '<div class="addr' + (active ? ' active' : '') + '" data-url="' + esc(a.url) + '" role="button" tabindex="0" title="Chọn địa chỉ này để tạo mã QR">' +
        '<span class="addr-radio"></span>' +
        '<span class="addr-text"><span class="addr-label">' + esc(a.label) + '</span><span class="addr-url">' + esc(a.url) + '</span></span>' +
        '<button type="button" class="icon-btn addr-copy" data-copy="' + esc(a.url) + '" title="Sao chép địa chỉ">' + ICON_COPY + '</button>' +
      '</div>';
    }).join('');

    renderQr(selectedAddr);
  }

  function renderQr(url) {
    const box = $('#qr');
    box.innerHTML = '';
    if (!url) return;
    try {
      const qr = qrcode(0, 'M');
      qr.addData(url);
      qr.make();
      box.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
    } catch (e) {
      box.innerHTML = '';
    }
  }

  function renderLogs(logs) {
    const pre = $('#logs');
    const text = logs.length ? logs.join('\n') : '(chưa có nhật ký)';
    const key = logs.length + '|' + (logs[logs.length - 1] || '');
    if (key === lastLogsKey && !firstLogsRender) return;
    lastLogsKey = key;
    const atBottom = firstLogsRender || (pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 30);
    pre.textContent = text;
    if (atBottom) pre.scrollTop = pre.scrollHeight;
    firstLogsRender = false;
  }

  // ---------- Hành động ----------
  async function refresh() {
    try {
      const s = await invoke('get_status');
      render(s);
    } catch (e) {
      // bỏ qua lỗi tạm thời khi đang khởi động
    }
  }

  async function onToggleServer() {
    if (!status) return;
    const btn = $('#btn-toggle');
    btn.disabled = true;
    try {
      const s = status.running ? await invoke('stop_server') : await invoke('start_server');
      render(s);
      if (s.lastError) toast(s.lastError, true);
    } catch (e) {
      toast(String(e), true);
    } finally {
      btn.disabled = false;
      await refresh();
    }
  }

  async function onOpenUi() {
    try {
      await invoke('open_file_manager');
    } catch (e) {
      toast(String(e), true);
    }
  }

  async function onPickFolder() {
    try {
      const picked = await invoke('pick_folder', { current: $('#root').value });
      if (picked) {
        $('#root').value = picked;
        updateDirty();
      }
    } catch (e) {
      toast('Không mở được hộp thoại chọn thư mục: ' + String(e), true);
    }
  }

  function randomPassword(len) {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
    const arr = new Uint32Array(len);
    crypto.getRandomValues(arr);
    let out = '';
    for (let i = 0; i < len; i++) out += chars[arr[i] % chars.length];
    return out;
  }

  function onGenPassword() {
    const inp = $('#password');
    inp.value = randomPassword(10);
    inp.type = 'text';
    $('#btn-eye').innerHTML = ICON_EYE_OFF;
    updateDirty();
  }

  function toggleEye() {
    const inp = $('#password');
    const show = inp.type === 'password';
    inp.type = show ? 'text' : 'password';
    $('#btn-eye').innerHTML = show ? ICON_EYE_OFF : ICON_EYE;
  }

  async function onSave(e) {
    if (e) e.preventDefault();
    const f = captureForm();
    if (!f.root) { formMsg('Chưa chọn thư mục gốc.', 'error'); return; }
    if (!Number.isInteger(f.port) || f.port < 1024 || f.port > 65535) { formMsg('Cổng phải nằm trong khoảng 1024 – 65535.', 'error'); return; }
    if (f.password.trim().length < 4) { formMsg('Mật khẩu cần ít nhất 4 ký tự.', 'error'); return; }
    if (busy) return;
    busy = true;
    formMsg('Đang lưu…', '');
    updateDirty();
    try {
      const s = await invoke('save_settings', { settings: f });
      const wasRunning = !!(status && status.running);
      fillForm({ port: s.requestedPort || s.port || 8080, root: s.root, password: s.password, allowDrives: !!s.allowDrives });
      busy = false;
      render(s);
      if (s.lastError) formMsg(s.lastError, 'error');
      else formMsg('Đã lưu cấu hình' + (wasRunning ? ' và khởi động lại máy chủ.' : '.'), 'ok');
    } catch (err) {
      busy = false;
      formMsg(typeof err === 'string' ? err : (err && err.message) || String(err), 'error');
    }
    updateDirty();
  }

  function onResetForm() {
    if (status) {
      fillForm({ port: status.requestedPort || status.port || 8080, root: status.root || '', password: status.password || '', allowDrives: !!status.allowDrives });
      formMsg('', '');
    }
  }

  // ---------- Gắn sự kiện ----------
  function bind() {
    $('#btn-open').addEventListener('click', onOpenUi);
    $('#btn-toggle').addEventListener('click', onToggleServer);
    $('#btn-pick').addEventListener('click', onPickFolder);
    $('#btn-gen').addEventListener('click', onGenPassword);
    $('#btn-eye').addEventListener('click', toggleEye);
    $('#btn-reset').addEventListener('click', onResetForm);
    $('#settings-form').addEventListener('submit', onSave);
    $('#btn-open-config').addEventListener('click', () => invoke('open_config_dir').catch((e) => toast(String(e), true)));

    // Theo dõi thay đổi form
    ['#root', '#port', '#password', '#allowDrives'].forEach((sel) => {
      $(sel).addEventListener('input', updateDirty);
      $(sel).addEventListener('change', updateDirty);
    });
    // Enter trong ô nhập (trừ nút) → lưu; phím tắt trong form
    $('#settings-form').addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onResetForm();
      }
    });

    // Danh sách địa chỉ: chọn để hiện QR / sao chép
    const listEl = $('#address-list');
    listEl.addEventListener('click', async (e) => {
      const copyBtn = e.target.closest('[data-copy]');
      if (copyBtn) {
        e.stopPropagation();
        const ok = await copyText(copyBtn.dataset.copy);
        toast(ok ? 'Đã sao chép địa chỉ: ' + copyBtn.dataset.copy : 'Không sao chép được — hãy bôi đen và sao chép thủ công.', !ok);
        return;
      }
      const row = e.target.closest('.addr');
      if (!row) return;
      selectedAddr = row.dataset.url;
      if (status) renderAccess(status);
    });
    listEl.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const row = e.target.closest('.addr');
      if (!row) return;
      e.preventDefault();
      selectedAddr = row.dataset.url;
      if (status) renderAccess(status);
    });
  }

  async function init() {
    $('#btn-eye').innerHTML = ICON_EYE;
    bind();
    await refresh();
    setInterval(refresh, 1500);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
