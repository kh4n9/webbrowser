// FileBox desktop — ứng dụng Rust/Tauri đóng vai trò BẢNG ĐIỀU KHIỂN (quản lý) máy chủ FileBox.
//  • Cửa sổ ứng dụng là giao diện quản lý: trạng thái máy chủ, bật/tắt, cấu hình (cổng, thư mục gốc,
//    mật khẩu, quyền xem ổ đĩa), địa chỉ truy cập LAN/Tailscale kèm mã QR, nhật ký máy chủ.
//  • Giao diện quản lý tệp (client web) vẫn mở bằng trình duyệt — nút "Mở giao diện quản lý tệp" hoặc
//    từ điện thoại/máy khác qua LAN / Tailscale.
//  • Đóng cửa sổ (X) → thu xuống khay hệ thống, máy chủ vẫn chạy ngầm. "Thoát hẳn" trong menu khay → dừng máy chủ.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::fs;
use std::io::{BufRead, BufReader, Read};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::DialogExt;

const SERVER_BIN: &str = if cfg!(windows) { "filebox-server.exe" } else { "filebox-server" };
const APP_TITLE: &str = "FileBox — Bảng điều khiển";
const MAX_LOG_LINES: usize = 400;

static QUITTING: AtomicBool = AtomicBool::new(false);
static STATE: Mutex<Option<AppState>> = Mutex::new(None);
static LOGS: Mutex<VecDeque<String>> = Mutex::new(VecDeque::new());

struct AppState {
    child: Option<Child>,
    /// Cổng thực tế máy chủ đang lắng nghe
    port: u16,
    /// Cổng người dùng cấu hình (có thể bị chiếm nên máy chủ tự chọn cổng khác)
    requested_port: u16,
    /// Token nội bộ để cửa sổ trình duyệt trên chính máy này tự đăng nhập
    token: String,
    last_error: Option<String>,
}

#[derive(Serialize, Deserialize, Clone)]
struct Config {
    #[serde(default = "default_port")]
    port: u16,
    #[serde(default)]
    root: String,
    #[serde(default)]
    password: String,
    #[serde(default = "default_true", rename = "allowDrives")]
    allow_drives: bool,
}

fn default_port() -> u16 {
    8080
}
fn default_true() -> bool {
    true
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct AddressInfo {
    label: String,
    url: String,
    kind: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Status {
    running: bool,
    port: u16,
    requested_port: u16,
    root: String,
    password: String,
    allow_drives: bool,
    drives_supported: bool,
    platform: String,
    version: String,
    config_path: String,
    config_dir: String,
    local_url: String,
    auto_url: String,
    addresses: Vec<AddressInfo>,
    logs: Vec<String>,
    last_error: Option<String>,
}

enum ServerLaunch {
    Exe(PathBuf),
    NodeJs(PathBuf),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SettingsInput {
    port: u16,
    root: String,
    password: String,
    allow_drives: bool,
}

// ---------------------------------------------------------------------------
// Tiện ích
// ---------------------------------------------------------------------------
fn home_dir() -> String {
    std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .unwrap_or_else(|_| ".".to_string())
}

fn random_seed() -> u64 {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    let pid = std::process::id() as u64;
    let stack_addr = &nanos as *const u64 as u64;
    nanos ^ (pid << 32) ^ stack_addr.rotate_left(17) ^ 0x9E37_79B9_7F4A_7C15
}

fn xorshift64(state: &mut u64) -> u64 {
    let mut x = *state;
    if x == 0 {
        x = 0x9E37_79B9_7F4A_7C15;
    }
    x ^= x << 13;
    x ^= x >> 7;
    x ^= x << 17;
    *state = x;
    x
}

fn random_string(len: usize, alphabet: &[u8]) -> String {
    let mut seed = random_seed();
    let mut out = String::with_capacity(len);
    for _ in 0..len {
        let v = (xorshift64(&mut seed) % alphabet.len() as u64) as usize;
        out.push(alphabet[v] as char);
    }
    out
}

fn generate_password() -> String {
    const ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
    random_string(10, ALPHABET)
}

fn random_hex(bytes: usize) -> String {
    let mut seed = random_seed() ^ 0xA5A5_5A5A_1234_5678;
    let mut s = String::with_capacity(bytes * 2);
    for _ in 0..bytes {
        let v = (xorshift64(&mut seed) & 0xFF) as u8;
        s.push_str(&format!("{:02x}", v));
    }
    s
}

// Bỏ tiền tố \\?\ (do canonicalize trên Windows sinh ra)
fn strip_verbatim(p: &str) -> String {
    if let Some(rest) = p.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{}", rest);
    }
    if let Some(rest) = p.strip_prefix(r"\\?\") {
        return rest.to_string();
    }
    p.to_string()
}

fn push_log(line: String) {
    if let Ok(mut g) = LOGS.lock() {
        while g.len() >= MAX_LOG_LINES {
            g.pop_front();
        }
        g.push_back(line);
    }
}

// ---------------------------------------------------------------------------
// Cấu hình (config.json trong thư mục cấu hình của ứng dụng)
// ---------------------------------------------------------------------------
fn config_dir_of(app: &AppHandle) -> PathBuf {
    app.path()
        .app_config_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("filebox"))
}

fn write_config(path: &Path, cfg: &Config) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Không tạo được thư mục cấu hình: {e}"))?;
    }
    let json = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    fs::write(path, json).map_err(|e| format!("Không ghi được config.json: {e}"))
}

fn load_config(app: &AppHandle) -> (Config, PathBuf) {
    let dir = config_dir_of(app);
    let _ = fs::create_dir_all(&dir);
    let path = dir.join("config.json");
    let existing = fs::read_to_string(&path).ok();
    let mut changed = existing.is_none();
    let mut cfg = existing
        .as_deref()
        .and_then(|s| serde_json::from_str::<Config>(s).ok())
        .unwrap_or_else(|| Config {
            port: default_port(),
            root: home_dir(),
            password: String::new(),
            allow_drives: true,
        });
    if cfg.port < 1024 {
        cfg.port = default_port();
        changed = true;
    }
    if cfg.root.trim().is_empty() || !Path::new(&cfg.root).is_dir() {
        cfg.root = home_dir();
        changed = true;
    }
    if cfg.password.trim().is_empty() {
        cfg.password = generate_password();
        changed = true;
    }
    if changed {
        let _ = write_config(&path, &cfg);
    }
    (cfg, path)
}

// ---------------------------------------------------------------------------
// Tìm & chạy máy chủ FileBox (tiến trình con)
// ---------------------------------------------------------------------------
fn find_server(app: &AppHandle) -> Option<ServerLaunch> {
    if let Ok(p) = std::env::var("FILEBOX_SERVER_EXE") {
        let pb = PathBuf::from(p);
        if pb.is_file() {
            return Some(ServerLaunch::Exe(pb));
        }
    }
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(rd) = app.path().resource_dir() {
        candidates.push(rd.join("binaries").join(SERVER_BIN));
        candidates.push(rd.join(SERVER_BIN));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.push(dir.join("binaries").join(SERVER_BIN));
            candidates.push(dir.join(SERVER_BIN));
        }
    }
    for c in candidates {
        if c.is_file() {
            return Some(ServerLaunch::Exe(c));
        }
    }
    // Chưa đóng gói (cargo run / tauri dev): repo/server.js + Node.js cài trên máy
    let dev_server = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("server.js");
    if dev_server.is_file() {
        return Some(ServerLaunch::NodeJs(dev_server));
    }
    None
}

// Linux/macOS: bảo đảm máy chủ đi kèm có quyền thực thi
#[cfg(unix)]
fn ensure_executable(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    if let Ok(md) = fs::metadata(path) {
        let mode = md.permissions().mode();
        if mode & 0o111 == 0 {
            let _ = fs::set_permissions(path, fs::Permissions::from_mode(mode | 0o755));
        }
    }
}

fn pick_port(start: u16) -> u16 {
    let mut p = start.max(1024);
    for _ in 0..80 {
        if TcpListener::bind(("127.0.0.1", p)).is_ok() {
            return p;
        }
        p = if p >= 65000 { 8080 } else { p + 1 };
    }
    p
}

fn spawn_log_reader<R: Read + Send + 'static>(reader: R) {
    thread::spawn(move || {
        let br = BufReader::new(reader);
        for line in br.lines() {
            match line {
                Ok(l) => push_log(l),
                Err(_) => break,
            }
        }
    });
}

fn child_alive(st: &mut AppState) -> bool {
    if let Some(ch) = st.child.as_mut() {
        match ch.try_wait() {
            Ok(None) => true,
            Ok(Some(status)) => {
                st.child = None;
                st.last_error = Some(format!(
                    "Máy chủ đã dừng bất ngờ (mã thoát {}).",
                    status.code().unwrap_or(-1)
                ));
                push_log(format!(
                    "[FileBox] Máy chủ đã dừng bất ngờ (mã thoát {}).",
                    status.code().unwrap_or(-1)
                ));
                false
            }
            Err(_) => true,
        }
    } else {
        false
    }
}

fn is_running() -> bool {
    if let Ok(mut g) = STATE.lock() {
        if let Some(st) = g.as_mut() {
            return child_alive(st);
        }
    }
    false
}

fn do_start(app: &AppHandle) -> Result<(), String> {
    if is_running() {
        return Ok(());
    }
    let (cfg, _cfg_path) = load_config(app);
    let launch = find_server(app).ok_or_else(|| {
        "Không tìm thấy máy chủ FileBox đi kèm (filebox-server.exe / filebox-server).".to_string()
    })?;
    let token = random_hex(24);
    let port = pick_port(cfg.port);

    let mut cmd = match &launch {
        ServerLaunch::Exe(p) => {
            #[cfg(unix)]
            ensure_executable(p);
            Command::new(p)
        }
        ServerLaunch::NodeJs(js) => {
            let mut c = Command::new("node");
            c.arg(js);
            c
        }
    };
    cmd.arg("--port")
        .arg(port.to_string())
        .arg("--host")
        .arg("0.0.0.0")
        .arg("--root")
        .arg(&cfg.root)
        .arg("--pass")
        .arg(&cfg.password)
        .env("FM_APP_TOKEN", &token)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if !cfg.allow_drives {
        cmd.arg("--no-drives");
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW: không hiện cửa sổ console đen
    }
    push_log(format!(
        "[Bảng điều khiển] Đang khởi động máy chủ (cổng {port}, thư mục gốc: {})…",
        cfg.root
    ));
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Không chạy được máy chủ FileBox: {e}"))?;
    if let Some(out) = child.stdout.take() {
        spawn_log_reader(out);
    }
    if let Some(err) = child.stderr.take() {
        spawn_log_reader(err);
    }

    // Chờ máy chủ mở cổng (tối đa ~12 giây)
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let mut ready = false;
    for _ in 0..120 {
        if TcpStream::connect_timeout(&addr, Duration::from_millis(150)).is_ok() {
            ready = true;
            break;
        }
        if let Ok(Some(_)) = child.try_wait() {
            break; // tiến trình đã thoát sớm
        }
        thread::sleep(Duration::from_millis(100));
    }
    if !ready {
        let _ = child.kill();
        let _ = child.wait();
        let msg = format!("Máy chủ FileBox không mở được cổng {port}.");
        push_log(format!("[Lỗi] {msg}"));
        if let Ok(mut g) = STATE.lock() {
            let entry = g.get_or_insert(AppState {
                child: None,
                port: 0,
                requested_port: cfg.port,
                token: String::new(),
                last_error: None,
            });
            entry.requested_port = cfg.port;
            entry.last_error = Some(msg.clone());
        }
        return Err(msg);
    }

    if let Ok(mut g) = STATE.lock() {
        *g = Some(AppState {
            child: Some(child),
            port,
            requested_port: cfg.port,
            token,
            last_error: None,
        });
    }
    Ok(())
}

fn do_stop() -> bool {
    let mut stopped = false;
    if let Ok(mut g) = STATE.lock() {
        if let Some(st) = g.as_mut() {
            if let Some(mut ch) = st.child.take() {
                let _ = ch.kill();
                let _ = ch.wait();
                stopped = true;
            }
            st.last_error = None;
        }
    }
    if stopped {
        push_log("[Bảng điều khiển] Đã dừng máy chủ.".to_string());
    }
    stopped
}

fn build_status(app: &AppHandle) -> Status {
    let (cfg, cfg_path) = load_config(app);
    let cfg_dir = config_dir_of(app);
    let mut running = false;
    let mut port = cfg.port;
    let mut requested_port = cfg.port;
    let mut token = String::new();
    let mut last_error: Option<String> = None;
    if let Ok(mut g) = STATE.lock() {
        if let Some(st) = g.as_mut() {
            running = child_alive(st);
            requested_port = st.requested_port;
            token = st.token.clone();
            last_error = st.last_error.clone();
            if running {
                port = st.port;
            }
        }
    }
    let local_url = format!("http://localhost:{port}");
    let auto_url = if running && !token.is_empty() {
        format!("http://localhost:{}/?app_token={}", port, token)
    } else {
        String::new()
    };
    let logs_vec: Vec<String> = LOGS
        .lock()
        .map(|g| g.iter().cloned().collect())
        .unwrap_or_default();
    // Địa chỉ LAN / Tailscale được máy chủ in ra trong phần khởi động (nhật ký) — đọc lại từ đó
    let addresses = if running {
        parse_addresses(&logs_vec, port)
    } else {
        Vec::new()
    };
    Status {
        running,
        port,
        requested_port,
        root: cfg.root,
        password: cfg.password,
        allow_drives: cfg.allow_drives,
        drives_supported: cfg!(windows),
        platform: std::env::consts::OS.to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
        config_path: cfg_path.to_string_lossy().to_string(),
        config_dir: cfg_dir.to_string_lossy().to_string(),
        local_url,
        auto_url,
        addresses,
        logs: logs_vec,
        last_error,
    }
}

// Phân tích nhật ký khởi động của máy chủ để lấy các địa chỉ truy cập LAN / Tailscale
// (dòng dạng: "• Mạng LAN      : http://192.168.1.9:8080   (WiFi)" hoặc "• Tailscale     : http://100.x.y.z:8080 ...")
fn parse_addresses(logs: &[String], port: u16) -> Vec<AddressInfo> {
    let mut out: Vec<AddressInfo> = Vec::new();
    let suffix = format!(":{port}");
    for line in logs.iter().rev() {
        let t = line.trim();
        let (label_prefix, kind) = if t.starts_with('•') && t.contains("Mạng LAN") {
            ("Mạng LAN", "lan")
        } else if t.starts_with('•') && t.contains("Tailscale") {
            ("Tailscale", "tailscale")
        } else {
            continue;
        };
        let Some(pos) = t.find("http://") else { continue };
        let rest = &t[pos..];
        let url: String = rest.chars().take_while(|c| !c.is_whitespace()).collect();
        if !url.ends_with(&suffix) {
            continue;
        }
        if out.iter().any(|a| a.url == url) {
            continue;
        }
        let label = if kind == "lan" {
            // Lấy tên card mạng trong ngoặc đơn ở cuối dòng, ví dụ (WiFi), (Ethernet)
            match (rest.rfind('('), rest.rfind(')')) {
                (Some(a), Some(b)) if b > a && b > rest.len() - 4 => {
                    format!("{label_prefix} ({})", &rest[a + 1..b])
                }
                _ => label_prefix.to_string(),
            }
        } else {
            "Tailscale".to_string()
        };
        out.push(AddressInfo {
            label,
            url,
            kind: kind.to_string(),
        });
        if out.len() >= 12 {
            break;
        }
    }
    out.reverse();
    out.sort_by_key(|a| if a.kind == "tailscale" { 0 } else { 1 });
    out
}

fn open_external(target: &str) {
    let _ = if cfg!(target_os = "windows") {
        Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", target])
            .spawn()
    } else if cfg!(target_os = "macos") {
        Command::new("open").arg(target).spawn()
    } else {
        Command::new("xdg-open").arg(target).spawn()
    };
}

// ---------------------------------------------------------------------------
// Lệnh cho giao diện bảng điều khiển (IPC)
// ---------------------------------------------------------------------------
#[tauri::command]
fn get_status(app: AppHandle) -> Status {
    build_status(&app)
}

#[tauri::command]
fn start_server(app: AppHandle) -> Status {
    if let Err(e) = do_start(&app) {
        if let Ok(mut g) = STATE.lock() {
            if let Some(st) = g.as_mut() {
                st.last_error = Some(e);
            }
        }
    }
    build_status(&app)
}

#[tauri::command]
fn stop_server(app: AppHandle) -> Status {
    do_stop();
    build_status(&app)
}

#[tauri::command]
fn save_settings(app: AppHandle, settings: SettingsInput) -> Result<Status, String> {
    if settings.port < 1024 {
        return Err("Cổng phải nằm trong khoảng 1024 – 65535.".to_string());
    }
    let root_in = settings.root.trim().to_string();
    if root_in.is_empty() {
        return Err("Chưa chọn thư mục gốc.".to_string());
    }
    let root_path = PathBuf::from(&root_in);
    if !root_path.is_dir() {
        return Err(format!("Thư mục gốc không tồn tại hoặc không phải thư mục: {root_in}"));
    }
    let root_clean = fs::canonicalize(&root_path)
        .map(|p| strip_verbatim(&p.to_string_lossy()))
        .unwrap_or(root_in);
    let password = settings.password.trim().to_string();
    if password.len() < 4 {
        return Err("Mật khẩu cần ít nhất 4 ký tự.".to_string());
    }
    if password.chars().count() > 128 {
        return Err("Mật khẩu quá dài (tối đa 128 ký tự).".to_string());
    }
    let cfg = Config {
        port: settings.port,
        root: root_clean,
        password,
        allow_drives: settings.allow_drives,
    };
    let dir = config_dir_of(&app);
    let _ = fs::create_dir_all(&dir);
    write_config(&dir.join("config.json"), &cfg)?;
    push_log("[Bảng điều khiển] Đã lưu cấu hình.".to_string());
    if is_running() {
        do_stop();
        push_log("[Bảng điều khiển] Đang khởi động lại máy chủ với cấu hình mới…".to_string());
        if let Err(e) = do_start(&app) {
            if let Ok(mut g) = STATE.lock() {
                let entry = g.get_or_insert(AppState {
                    child: None,
                    port: 0,
                    requested_port: cfg.port,
                    token: String::new(),
                    last_error: None,
                });
                entry.requested_port = cfg.port;
                entry.last_error = Some(e);
            }
        }
    }
    Ok(build_status(&app))
}

#[tauri::command]
fn pick_folder(app: AppHandle, current: Option<String>) -> Option<String> {
    let mut builder = app.dialog().file().set_title("Chọn thư mục gốc để quản lý");
    if let Some(cur) = current {
        if Path::new(&cur).is_dir() {
            builder = builder.set_directory(cur);
        }
    }
    builder
        .blocking_pick_folder()
        .map(|fp| strip_verbatim(&fp.to_string()))
}

#[tauri::command]
fn open_file_manager(app: AppHandle) -> Result<(), String> {
    let st = build_status(&app);
    if !st.running {
        return Err("Máy chủ đang dừng. Hãy khởi động máy chủ trước.".to_string());
    }
    let url = if st.auto_url.is_empty() { st.local_url } else { st.auto_url };
    open_external(&url);
    Ok(())
}

#[tauri::command]
fn open_config_dir(app: AppHandle) -> Result<(), String> {
    let dir = config_dir_of(&app);
    let _ = fs::create_dir_all(&dir);
    open_external(&dir.to_string_lossy());
    Ok(())
}

// ---------------------------------------------------------------------------
// Cửa sổ chính + khay hệ thống
// ---------------------------------------------------------------------------
fn show_main(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
}

fn create_main_window(app: &AppHandle) {
    if app.get_webview_window("main").is_some() {
        show_main(app);
        return;
    }
    let res = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title(APP_TITLE)
        .inner_size(1060.0, 820.0)
        .min_inner_size(780.0, 600.0)
        .center()
        .build();
    if let Err(e) = res {
        eprintln!("FileBox: không tạo được cửa sổ chính: {e}");
    }
}

fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let open_item = MenuItemBuilder::with_id("open", "Mở bảng điều khiển").build(app)?;
    let browser_item = MenuItemBuilder::with_id("browser", "Mở giao diện quản lý tệp (trình duyệt)").build(app)?;
    let config_item = MenuItemBuilder::with_id("config", "Mở thư mục cấu hình").build(app)?;
    let quit_item = MenuItemBuilder::with_id("quit", "Thoát hẳn (dừng máy chủ)").build(app)?;
    let menu = MenuBuilder::new(app)
        .item(&open_item)
        .item(&browser_item)
        .item(&config_item)
        .separator()
        .item(&quit_item)
        .build()?;

    let mut builder = TrayIconBuilder::with_id("filebox-tray")
        .tooltip("FileBox — máy chủ đang chạy ngầm (nhấp để mở bảng điều khiển)")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show_main(app),
            "browser" => {
                let st = build_status(app);
                if st.running {
                    let url = if st.auto_url.is_empty() { st.local_url } else { st.auto_url };
                    open_external(&url);
                } else {
                    show_main(app);
                }
            }
            "config" => {
                let dir = config_dir_of(app);
                let _ = fs::create_dir_all(&dir);
                open_external(&dir.to_string_lossy());
            }
            "quit" => quit_app(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| match event {
            TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } => show_main(tray.app_handle()),
            TrayIconEvent::DoubleClick {
                button: MouseButton::Left,
                ..
            } => show_main(tray.app_handle()),
            _ => {}
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

fn quit_app(app: &AppHandle) {
    QUITTING.store(true, Ordering::SeqCst);
    do_stop();
    app.exit(0);
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let handle = app.handle().clone();
            setup_tray(&handle)?;
            // Khởi động máy chủ theo cấu hình hiện có (nếu lỗi sẽ hiển thị trên bảng điều khiển)
            if let Err(e) = do_start(&handle) {
                push_log(format!("[Lỗi] {e}"));
                if let Ok(mut g) = STATE.lock() {
                    let entry = g.get_or_insert(AppState {
                        child: None,
                        port: 0,
                        requested_port: 0,
                        token: String::new(),
                        last_error: None,
                    });
                    let cport = load_config(&handle).0.port;
                    entry.requested_port = cport;
                    entry.last_error = Some(e);
                }
            }
            create_main_window(&handle);
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if !QUITTING.load(Ordering::SeqCst) {
                    // Đóng cửa sổ = thu xuống khay hệ thống; máy chủ vẫn chạy ngầm
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_status,
            start_server,
            stop_server,
            save_settings,
            pick_folder,
            open_file_manager,
            open_config_dir
        ])
        .build(tauri::generate_context!())
        .expect("không khởi tạo được ứng dụng FileBox")
        .run(|_app_handle, event| {
            if let RunEvent::Exit = event {
                do_stop();
            }
        });
}
