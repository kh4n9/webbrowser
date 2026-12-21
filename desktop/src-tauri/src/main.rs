// FileBox desktop — vỏ ứng dụng Rust/Tauri cho máy chủ FileBox
//  • Chạy máy chủ FileBox đi kèm (filebox-server.exe) và hiển thị giao diện web trong cửa sổ ứng dụng
//  • Đóng cửa sổ → thu xuống khay hệ thống; máy chủ vẫn chạy ngầm để các máy khác truy cập qua LAN / Tailscale
//  • Chọn "Thoát hẳn" trong menu khay hệ thống → dừng máy chủ và thoát ứng dụng
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::{Deserialize, Serialize};
use std::fs;
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent};

const SERVER_BIN: &str = if cfg!(windows) { "filebox-server.exe" } else { "filebox-server" };
const APP_TITLE: &str = "FileBox — Quản lý tệp";

static QUITTING: AtomicBool = AtomicBool::new(false);
static STATE: Mutex<Option<AppState>> = Mutex::new(None);

struct AppState {
    child: Option<Child>,
    port: u16,
    token: String,
    browser_url: String,
    config_dir: PathBuf,
}

#[derive(Serialize, Deserialize, Clone)]
struct Config {
    port: u16,
    root: String,
    password: String,
}

enum ServerLaunch {
    Exe(PathBuf),
    NodeJs(PathBuf),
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

fn random_hex(bytes: usize) -> String {
    let mut seed = random_seed();
    let mut s = String::with_capacity(bytes * 2);
    for _ in 0..bytes {
        let v = (xorshift64(&mut seed) & 0xFF) as u8;
        s.push_str(&format!("{:02x}", v));
    }
    s
}

// Đọc (hoặc tạo mới) tệp cấu hình trong thư mục cấu hình của ứng dụng
fn load_config(app: &AppHandle) -> (Config, PathBuf) {
    let dir = app
        .path()
        .app_config_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("filebox"));
    let _ = fs::create_dir_all(&dir);
    let path = dir.join("config.json");
    let mut cfg: Config = fs::read_to_string(&path)
        .ok()
        .and_then(|s| serde_json::from_str::<Config>(&s).ok())
        .unwrap_or_else(|| Config {
            port: 8080,
            root: home_dir(),
            password: String::new(),
        });
    if cfg.port < 1024 {
        cfg.port = 8080;
    }
    if cfg.root.trim().is_empty() || !Path::new(&cfg.root).is_dir() {
        cfg.root = home_dir();
    }
    if cfg.password.trim().is_empty() {
        const ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
        cfg.password = random_string(10, ALPHABET);
    }
    if let Ok(json) = serde_json::to_string_pretty(&cfg) {
        let _ = fs::write(&path, json);
    }
    (cfg, path)
}

// Tìm máy chủ FileBox: ưu tiên bản đóng gói đi kèm, nếu không có thì dùng node + server.js (chế độ phát triển)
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

// Linux/macOS: bảo đảm máy chủ đi kèm có quyền thực thi (phòng khi bộ cài giải nén mất quyền +x)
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

// ---------------------------------------------------------------------------
// Máy chủ FileBox (tiến trình con)
// ---------------------------------------------------------------------------
fn start_server(app: &AppHandle) -> Result<(), String> {
    let (cfg, _cfg_path) = load_config(app);
    let config_dir = app
        .path()
        .app_config_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("filebox"));
    let launch = find_server(app).ok_or_else(|| {
        "Không tìm thấy máy chủ FileBox đi kèm (filebox-server.exe).".to_string()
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
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW: không hiện cửa sổ console đen
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Không chạy được máy chủ FileBox: {e}"))?;

    // Chờ máy chủ mở cổng
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let mut ready = false;
    for _ in 0..100 {
        if TcpStream::connect_timeout(&addr, Duration::from_millis(150)).is_ok() {
            ready = true;
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    if !ready {
        let _ = child.kill();
        let _ = child.wait();
        return Err(format!("Máy chủ FileBox không mở được cổng {port}."));
    }

    if let Ok(mut g) = STATE.lock() {
        *g = Some(AppState {
            child: Some(child),
            port,
            token,
            browser_url: format!("http://localhost:{port}"),
            config_dir,
        });
    }
    Ok(())
}

fn stop_server() {
    if let Ok(mut g) = STATE.lock() {
        if let Some(st) = g.as_mut() {
            if let Some(mut ch) = st.child.take() {
                let _ = ch.kill();
                let _ = ch.wait();
            }
        }
    }
}

fn quit_app(app: &AppHandle) {
    QUITTING.store(true, Ordering::SeqCst);
    stop_server();
    app.exit(0);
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
// Cửa sổ chính + khay hệ thống
// ---------------------------------------------------------------------------
fn show_main(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
}

fn create_error_window(app: &AppHandle) {
    let res = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
        .title("FileBox — Lỗi khởi động")
        .inner_size(720.0, 520.0)
        .resizable(false)
        .center()
        .build();
    if let Err(e) = res {
        eprintln!("FileBox: không tạo được cửa sổ lỗi: {e}");
    }
}

fn create_main_window(app: &AppHandle, initial_url: Option<&str>) {
    if app.get_webview_window("main").is_some() {
        show_main(app);
        return;
    }
    let Some(u) = initial_url else {
        create_error_window(app);
        return;
    };
    let Ok(parsed) = u.parse() else {
        create_error_window(app);
        return;
    };
    let res = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(parsed))
        .title(APP_TITLE)
        .inner_size(1320.0, 860.0)
        .min_inner_size(760.0, 560.0)
        .center()
        .build();
    if let Err(e) = res {
        eprintln!("FileBox: không tạo được cửa sổ chính: {e}");
        create_error_window(app);
    }
}

fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let open_item = MenuItemBuilder::with_id("open", "Mở FileBox").build(app)?;
    let browser_item = MenuItemBuilder::with_id("browser", "Mở trong trình duyệt").build(app)?;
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
        .tooltip("FileBox — đang chạy ngầm (nhấp để mở)")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show_main(app),
            "browser" => {
                let url = STATE
                    .lock()
                    .ok()
                    .and_then(|g| g.as_ref().map(|s| s.browser_url.clone()))
                    .unwrap_or_default();
                if !url.is_empty() {
                    open_external(&url);
                }
            }
            "config" => {
                let dir = STATE
                    .lock()
                    .ok()
                    .and_then(|g| g.as_ref().map(|s| s.config_dir.clone()));
                if let Some(d) = dir {
                    open_external(&d.to_string_lossy());
                }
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

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            let handle = app.handle().clone();
            let started = start_server(&handle);
            setup_tray(&handle)?;
            match started {
                Ok(()) => {
                    let url = STATE
                        .lock()
                        .ok()
                        .and_then(|g| {
                            g.as_ref().map(|s| {
                                format!("http://127.0.0.1:{}/?app_token={}", s.port, s.token)
                            })
                        })
                        .unwrap_or_default();
                    create_main_window(&handle, Some(url.as_str()));
                }
                Err(e) => {
                    eprintln!("FileBox: {e}");
                    let cfg_dir = handle
                        .path()
                        .app_config_dir()
                        .unwrap_or_else(|_| std::env::temp_dir().join("filebox"));
                    let _ = fs::create_dir_all(&cfg_dir);
                    let _ = fs::write(cfg_dir.join("last-error.txt"), &e);
                    if let Ok(mut g) = STATE.lock() {
                        *g = Some(AppState {
                            child: None,
                            port: 0,
                            token: String::new(),
                            browser_url: String::new(),
                            config_dir: cfg_dir,
                        });
                    }
                    create_error_window(&handle);
                }
            }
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
        .build(tauri::generate_context!())
        .expect("không khởi tạo được ứng dụng FileBox")
        .run(|_app_handle, event| {
            if let RunEvent::Exit = event {
                stop_server();
            }
        });
}
