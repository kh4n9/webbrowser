# FileBox — Web File Manager

Trình quản lý tệp chạy trên máy chủ, mở bằng trình duyệt từ **mạng LAN** hoặc qua **Tailscale** (từ xa).
Máy chủ viết bằng Node.js thuần, **không cần cài thêm thư viện nào** (`npm install` là không cần thiết).
Kèm theo **ứng dụng desktop viết bằng Rust (Tauri)** cho **Windows, Linux và macOS**: đóng cửa sổ sẽ **thu xuống khay hệ thống và chạy ngầm**, máy chủ vẫn phục vụ LAN / Tailscale; bản cài đặt và bản portable cho cả ba hệ điều hành được build tự động bằng **GitHub Actions**.

## Ứng dụng desktop (Rust / Tauri) — Bảng điều khiển máy chủ

Ứng dụng desktop là **bảng điều khiển (manager)** để quản lý máy chủ FileBox — không phải giao diện duyệt tệp. Giao diện duyệt tệp (client web) vẫn mở bằng **trình duyệt** (trên chính máy này hoặc từ điện thoại / máy khác qua LAN, Tailscale).

Cửa sổ **Bảng điều khiển** gồm:

- **Trạng thái máy chủ**: đang chạy / đã dừng, địa chỉ đang phục vụ, cảnh báo nếu cổng cấu hình bị chiếm (tự dùng cổng trống kế tiếp) và lỗi (nếu có).
- **Nút “Mở giao diện quản lý tệp”**: mở giao diện duyệt tệp trong trình duyệt mặc định của máy này và **tự đăng nhập** (nhờ token nội bộ). Nút **Dừng máy chủ / Khởi động máy chủ** để bật/tắt máy chủ bất cứ lúc nào.
- **Truy cập từ thiết bị khác**: danh sách địa chỉ **Mạng LAN** và **Tailscale** (tự lấy từ thông tin máy chủ), nút sao chép địa chỉ và **mã QR** để quét bằng điện thoại — chọn địa chỉ nào thì QR đổi theo địa chỉ đó.
- **Cấu hình máy chủ** (lưu vào `config.json`, áp dụng ngay — máy chủ tự khởi động lại nếu đang chạy):
  - **Thư mục gốc** được quản lý (có nút **Chọn thư mục…** mở hộp thoại chọn thư mục của hệ điều hành)
  - **Cổng** máy chủ (1024–65535)
  - **Mật khẩu đăng nhập** (hiện/ẩn, nút **Tạo mới** sinh mật khẩu ngẫu nhiên; tối thiểu 4 ký tự)
  - **Cho phép quản lý tất cả ổ đĩa (C:, D:, …)** (chỉ trên Windows; tắt = chỉ quản lý trong thư mục gốc)
  - **Lưu và áp dụng** / **Hoàn tác**, kèm đường dẫn tệp cấu hình và nút **Mở thư mục cấu hình**
- **Nhật ký máy chủ**: thông tin khởi động, địa chỉ truy cập, thông báo lỗi…

Hành vi chạy nền:

- Nhấn **X** (đóng cửa sổ): ứng dụng **không thoát** mà thu xuống **khay hệ thống (system tray)** và tiếp tục chạy ngầm — máy chủ vẫn phục vụ LAN / Tailscale bình thường.
- Nhấp biểu tượng FileBox ở khay để mở lại bảng điều khiển. Chuột phải biểu tượng có menu:
  - **Mở bảng điều khiển** — hiện lại cửa sổ quản lý
  - **Mở giao diện quản lý tệp (trình duyệt)** — mở giao diện duyệt tệp (tự đăng nhập trên máy này)
  - **Mở thư mục cấu hình** — mở thư mục chứa `config.json`
  - **Thoát hẳn (dừng máy chủ)** — dừng máy chủ và thoát hẳn ứng dụng
- Máy chủ được đóng gói kèm (Node SEA: `filebox-server.exe` trên Windows, `filebox-server` trên Linux/macOS) nên **máy người dùng không cần cài Node.js**.
- Tệp cấu hình `config.json` (thường chỉnh ngay trong bảng điều khiển):
  - Windows: `%APPDATA%\com.khanghoang.filebox\config.json`
  - Linux: `~/.config/com.khanghoang.filebox/config.json`
  - macOS: `~/Library/Application Support/com.khanghoang.filebox/config.json`

```json
{
  "port": 8080,
  "root": "C:\\Users\\hoang",
  "password": "mat-khau-tu-dong-tao",
  "allowDrives": true
}
```

### Các bản cài đặt / portable (GitHub Release)

| Hệ điều hành | Tệp tải về | Ghi chú |
|---|---|---|
| **Windows x64** | `FileBox_<phiên-bản>_x64-setup.exe` (bộ cài NSIS) hoặc `FileBox-portable-windows-x64.zip` | Bản portable: giải nén, chạy `FileBox.exe`, không cần cài đặt |
| **Linux x64** | `FileBox_<phiên-bản>_amd64.deb`, `FileBox_<phiên-bản>_amd64.AppImage` hoặc `FileBox-portable-linux-x64.tar.gz` | Cần WebKitGTK 4.1 (Ubuntu 22.04+ đã có sẵn gói phụ thuộc trong `.deb`); bản portable: giải nén, chạy `FileBox/FileBox` |
| **macOS (Universal: Intel + Apple Silicon)** | `FileBox_<phiên-bản>_universal.dmg` hoặc `FileBox-macos-universal.zip` | Ứng dụng chưa ký số — lần đầu mở: chuột phải → *Open* (hoặc `xattr -dr com.apple.quarantine /Applications/FileBox.app`) |

### Build bằng GitHub Actions

Mỗi lần push lên nhánh `main` (hoặc bấm **Run workflow** trong tab *Actions*), workflow `.github/workflows/build.yml` sẽ:

1. Chạy bộ kiểm thử API (`node test/e2e.mjs`) trên Windows.
2. Build song song trên 3 hệ điều hành (`windows-latest`, `ubuntu-22.04`, `macos-latest`):
   - Đóng gói máy chủ + giao diện web bằng `node scripts/build-sea.mjs` (Node SEA).
   - Build ứng dụng Rust/Tauri (`npx tauri build`; macOS build universal `--target universal-apple-darwin`).
   - Tạo bộ cài + bản portable cho từng hệ điều hành.
3. Tải lên mục **Artifacts** của lần chạy: `FileBox-windows-x64`, `FileBox-linux-x64`, `FileBox-macos-universal`.
4. Nếu push tag dạng `v*` (ví dụ `git tag v1.2.0 && git push origin v1.2.0`), workflow tự tạo **GitHub Release** kèm **toàn bộ** tệp cài đặt/portable của cả 3 hệ điều hành.

### Build thủ công trên máy (tuỳ chọn)

Cần Node.js ≥ 24.3, Rust (MSVC toolchain) và WebView2 (có sẵn trên Windows 10/11):

```bat
node scripts\build-sea.mjs
cd desktop
npm install
npx tauri build
```

Kết quả nằm trong `desktop\src-tauri\target\release\bundle\nsis\`. Khi phát triển giao diện có thể chạy `cargo run` trong `desktop\src-tauri` (sẽ dùng `node ..\..\server.js` thay cho bản đóng gói).

## Tính năng

- Duyệt thư mục dạng danh sách / lưới (có ảnh thu nhỏ), sắp xếp, hiện/ẩn tệp ẩn
- **Trên Windows: duyệt được mọi ổ đĩa (C:, D:, E:…)**, không chỉ ổ C — vào mục **Máy tính** / **Ổ đĩa C:**, **Ổ đĩa D:**… ở thanh bên; trang Máy tính hiển thị dung lượng còn trống của từng ổ. Sao chép / di chuyển tệp qua lại giữa các ổ đĩa đều được
- Tìm kiếm tệp trong thư mục hiện tại và các thư mục con
- Tải lên nhiều tệp, **tải cả thư mục** (giữ nguyên cấu trúc), **kéo thả cả tệp lẫn thư mục** từ Windows vào cửa sổ (thả vào một dòng thư mục để tải vào thẳng thư mục đó), có thanh tiến trình và hỏi ghi đè khi trùng tên
- Tải xuống từng tệp hoặc **nén ZIP nhiều mục / cả thư mục ngay lúc tải** (không cần file tạm)
- **Giải nén ZIP ngay trên máy chủ** (kể cả ZIP có thư mục lồng nhau, tên tiếng Việt; tự chặn đường dẫn nguy hiểm kiểu zip-slip): chuột phải tệp `.zip` → *Giải nén tại đây* / *Giải nén vào thư mục riêng*, hoặc bấm đúp để xem rồi chọn nút giải nén
- **Thùng rác & Hoàn tác**: xóa mặc định chuyển vào Thùng rác (có mục *Thùng rác* ở thanh bên kèm số lượng), khôi phục từng mục hoặc cả lô, nút **Hoàn tác** ngay trên thông báo sau khi xóa / đổi tên; vẫn có lựa chọn *Xóa vĩnh viễn* khi cần
- **Trình sửa tệp văn bản** ngay trong cửa sổ xem trước: bấm **Sửa** (hoặc chuột phải → *Sửa tệp*), gõ nội dung, lưu bằng `Ctrl+S`, cảnh báo khi có thay đổi chưa lưu hoặc khi tệp bị chương trình khác sửa; tạo tệp mới sẽ tự mở trình sửa
- Xem trước ngay trên trình duyệt: ảnh (PNG, JPG, GIF, WebP, SVG…), video, âm thanh, PDF, tệp văn bản / mã nguồn / JSON / log… (tới 1 MB)
- Tạo thư mục, tạo tệp trống, đổi tên, sao chép, di chuyển (kéo thả vào thư mục hoặc Ctrl+C / Ctrl+X / Ctrl+V), xóa, xem thuộc tính
- Chọn nhiều mục (Ctrl, Shift, Ctrl+A), menu chuột phải, phím tắt
- Giao diện tối / sáng, dùng tốt trên điện thoại
- Đăng nhập bằng mật khẩu, cookie `HttpOnly` + `SameSite=Strict`, chống CSRF, chống thoát khỏi thư mục gốc (kể cả qua symlink)
- Hiển thị dung lượng ổ đĩa còn trống

## Chạy nhanh (Windows)

Nhấp đúp `start.bat`, hoặc mở terminal tại thư mục này:

```bat
node server.js
```

Khi khởi động, máy chủ in ra màn hình:

- Thư mục gốc đang được quản lý (mặc định là thư mục người dùng, ví dụ `C:\Users\hoang`)
- **Mật khẩu tự động tạo** (nếu bạn không đặt `--pass`) — dùng mật khẩu này để đăng nhập
- Các địa chỉ truy cập: `localhost`, từng địa chỉ **mạng LAN**, và địa chỉ **Tailscale** (nếu có)

```bash
node server.js --root "D:\DuLieu" --pass "mat-khau-cua-ban" --port 8080
```

## Tùy chọn dòng lệnh

| Tùy chọn | Ý nghĩa |
|---|---|
| `--port <cổng>` | Cổng lắng nghe (mặc định `8080`, hoặc biến môi trường `PORT`) |
| `--host <địa-chỉ>` | Địa chỉ lắng nghe (mặc định `0.0.0.0` — nhận kết nối từ LAN/Tailscale) |
| `--root <thư-mục>` | Thư mục gốc được phép quản lý (mặc định: thư mục người dùng; hoặc `FM_ROOT`) |
| `--pass <mật-khẩu>` | Mật khẩu đăng nhập (hoặc `FM_PASSWORD`). Không đặt thì tự tạo và in ra màn hình |
| `--no-drives` | (Windows) Không cho xem các ổ đĩa khác ngoài `--root` — mặc định các ổ đĩa được phép duyệt |
| `--no-auth` | Tắt đăng nhập (chỉ dùng trong mạng thật sự tin cậy) |
| `--help` | Xem trợ giúp |

Ví dụ chỉ cho quản lý một thư mục chia sẻ:

```bash
node server.js --root "D:\Share" --pass "abc12345"
```

## Truy cập trong mạng LAN

1. Chạy máy chủ trên máy tính để bàn (máy A). Màn hình sẽ in ra dòng kiểu:
   `Mạng LAN : http://192.168.1.25:8080 (Wi-Fi)`
2. Trên điện thoại / máy tính khác **cùng mạng Wi-Fi / LAN**, mở trình duyệt và vào địa chỉ đó.
3. Nếu không vào được, nhiều khả năng **Windows Firewall** đang chặn. Mở PowerShell với quyền Administrator và chạy (đổi số cổng nếu bạn dùng cổng khác):

```powershell
netsh advfirewall firewall add rule name="FileBox 8080" dir=in action=allow protocol=TCP localport=8080
```

## Truy cập từ xa qua Tailscale

Tính năng Tailscale có sẵn, không cần cấu hình gì thêm — chỉ cần cả hai máy cùng trong mạng Tailscale của bạn.

1. Cài **Tailscale** trên máy chủ (máy A) và trên thiết bị bạn muốn dùng để truy cập (điện thoại, laptop…): <https://tailscale.com/download>
2. Đăng nhập cùng một tài khoản Tailscale trên cả hai máy (ví dụ bằng Google/Microsoft/GitHub).
3. Trên máy chủ, xem địa chỉ Tailscale (dạng `100.x.y.z`):

```bash
tailscale ip -4
```

   Địa chỉ này cũng được FileBox tự in ra khi khởi động (dòng `Tailscale : http://100.x.y.z:8080`).
4. Trên thiết bị kia (dù đang dùng 4G/5G hay Wi-Fi khác), mở trình duyệt và vào `http://100.x.y.z:8080` rồi đăng nhập.

Ghi chú:

- Lưu lượng qua Tailscale đã được mã hóa đầu-cuối (WireGuard), nên dùng HTTP là đủ an toàn. Mật khẩu đăng nhập vẫn nên đặt bằng `--pass` (đừng dùng mật khẩu tự tạo nếu muốn giữ cố định giữa các lần chạy).
- Trên máy chủ Windows, nếu bật "Unattended mode" trong Tailscale thì máy vẫn truy cập được qua Tailscale kể cả khi chưa đăng nhập Windows.
- Muốn dùng tên miền + HTTPS của Tailscale (không cần mở cổng): `tailscale serve --bg http://127.0.0.1:8080` rồi mở `https://<tên-máy>.<tailnet>.ts.net`.
- Điện thoại có thể thêm trang vào màn hình chính (Add to Home Screen) để dùng như một ứng dụng.

## Bảo mật

- Trên Windows, mặc định FileBox cho phép duyệt **tất cả ổ đĩa** bằng quyền của tài khoản đang chạy máy chủ (tệp hệ thống vẫn được Windows bảo vệ theo quyền tài khoản đó). Vì vậy hãy luôn đặt mật khẩu đủ mạnh. Nếu chỉ muốn quản lý một thư mục, chạy kèm `--no-drives` (khi đó mọi thao tác bị giới hạn trong `--root`).
- Mọi thao tác đọc/ghi đều bị giới hạn trong phạm vi cho phép (thư mục gốc và/hoặc ổ đĩa chứa nó); các đường dẫn kiểu `..` hoặc symlink trỏ ra ngoài phạm vi đều bị chặn. Không thể đổi tên, di chuyển hay xóa thư mục gốc / gốc ổ đĩa.
- Trên ổ đĩa Windows, các thư mục/tệp hệ thống (`$Recycle.Bin`, `System Volume Information`, `pagefile.sys`…) được ẩn mặc định — bật “Hiện tệp ẩn” để thấy.
- Mật khẩu sai 5 lần liên tiếp từ cùng một địa chỉ sẽ bị tạm khóa 60 giây.
- Phiên đăng nhập lưu trong bộ nhớ máy chủ (khởi động lại máy chủ thì cần đăng nhập lại), hết hạn sau 7 ngày không dùng.
- Không nên mở cổng này trực tiếp ra Internet (port forwarding) — hãy dùng LAN hoặc Tailscale.
- Xóa mặc định là **chuyển vào Thùng rác** — mỗi vùng (thư mục máy chủ và từng ổ đĩa) có thư mục ẩn `.filebox-trash` riêng, dùng được cả khi xóa tệp trên ổ đĩa khác. Vẫn có tùy chọn **Xóa vĩnh viễn** trong hộp thoại xóa; *Dọn sạch thùng rác* sẽ xóa hẳn mọi thứ trong Thùng rác.
- Tệp ZIP được giải nén an toàn: mục có đường dẫn kiểu `../` hoặc đường dẫn tuyệt đối bị bỏ qua, tổng dung lượng giải nén giới hạn 8 GB, có kiểm tra CRC.
- Tệp HTML/XML khi xem trực tiếp được trả về dạng văn bản thuần để tránh chạy mã độc trên trình duyệt.

## Mẹo sử dụng

| Thao tác | Cách làm |
|---|---|
| Mở thư mục / xem trước tệp | Nháy đúp, hoặc chọn rồi nhấn `Enter` |
| Chọn nhiều mục | Giữ `Ctrl` khi nhấp, `Shift` để chọn dải, hoặc tick ô vuông / `Ctrl+A` |
| Đổi tên | `F2` hoặc menu chuột phải (có nút Hoàn tác sau khi đổi) |
| Xóa | `Delete` hoặc menu chuột phải → chọn *Chuyển vào Thùng rác* (mặc định, `Enter`) hoặc *Xóa vĩnh viễn*. Trong Thùng rác: nhấp đúp để khôi phục, `Delete` để xóa vĩnh viễn |
| Sửa tệp văn bản | Mở tệp → nút **Sửa** (hoặc chuột phải → *Sửa tệp*); lưu `Ctrl+S`, hủy `Esc`, `Tab` chèn tab |
| Giải nén ZIP | Chuột phải tệp `.zip` → *Giải nén tại đây* / *Giải nén vào thư mục “tên”*, hoặc bấm đúp rồi chọn nút trong cửa sổ xem trước |
| Kéo thả thư mục | Kéo cả thư mục từ Windows vào cửa sổ — cấu trúc thư mục con được giữ nguyên |
| Sao chép / Di chuyển / Dán | `Ctrl+C` / `Ctrl+X` / `Ctrl+V` (hoặc kéo dòng thả vào thư mục) |
| Lên thư mục cha | `Backspace`, nút ↑, hoặc nhấp vào thanh đường dẫn |
| Quay lại / tiến tới | `Alt+←` / `Alt+→` hoặc nút trên thanh công cụ |
| Tìm kiếm | Gõ từ khóa vào ô tìm kiếm rồi nhấn `Enter` (tìm cả trong thư mục con) |
| Tải lên | Nút **Tải lên**, hoặc kéo thả tệp từ máy tính vào cửa sổ (thả vào một dòng thư mục để tải vào thẳng thư mục đó) |
| Tải cả thư mục lên | Mục **Tải cả thư mục lên** ở thanh bên |
| Nén ZIP để tải về | Chọn mục → **Tải ZIP** (hoặc chuột phải → Tải xuống dạng ZIP) |
| Trong cửa sổ xem trước | `←` / `→` chuyển tệp trước/sau, `Esc` đóng |
| Chuyển sang ổ đĩa khác (Windows) | Thanh bên → mục **Ổ đĩa** → chọn `Ổ đĩa D:`… hoặc **Máy tính** để xem tất cả ổ. Nút ↑ từ gốc ổ sẽ về trang Máy tính, ↑ lần nữa về thư mục máy chủ |

## Cấu trúc dự án

```
server.js                    Máy chủ HTTP + API + xác thực + ZIP + giải nén + Thùng rác (không phụ thuộc thư viện)
public/
  index.html                 Khung giao diện
  style.css                  Giao diện tối/sáng, đáp ứng di động
  app.js                     Logic phía trình duyệt
test/e2e.mjs                 Bộ kiểm thử tự động cho API (151 bài)
start.bat                    Chạy máy chủ bằng Node trên Windows
desktop/                     Ứng dụng desktop Rust / Tauri v2 — BẢNG ĐIỀU KHIỂN máy chủ
  package.json               Cấu hình Tauri CLI
  dist/                      Giao diện bảng điều khiển (HTML/CSS/JS tĩnh, gọi lệnh Rust qua IPC)
    index.html, style.css, app.js
    vendor/qrcode.js         Thư viện tạo mã QR (qrcode-generator, giấy phép MIT)
  src-tauri/
    Cargo.toml               Ứng dụng Rust (cửa sổ quản lý + khay hệ thống + chạy/dừng máy chủ đi kèm)
    tauri.conf.json          Cấu hình đóng gói (NSIS, tài nguyên, biểu tượng)
    tauri.linux.conf.json    Cấu hình riêng cho Linux (deb + AppImage)
    tauri.macos.conf.json    Cấu hình riêng cho macOS (dmg + app, universal)
    capabilities/default.json
    icons/                   Biểu tượng ứng dụng (PNG + ICO + ICNS)
    src/main.rs              Mã nguồn Rust: lệnh IPC (get_status, start/stop, save_settings, pick_folder…), tray, quản lý tiến trình máy chủ
scripts/
  build-sea.mjs              Đóng gói máy chủ + giao diện web thành filebox-server(.exe) (Node SEA)
  gen-icons.mjs              Sinh bộ biểu tượng ứng dụng
.github/workflows/build.yml  CI: kiểm thử → build Rust/Tauri cho Windows, Linux, macOS → artifact + Release
```

## Kiểm thử

```bash
npm test
```

Bộ test tự tạo dữ liệu tạm, khởi động máy chủ ở cổng 18089, kiểm tra đăng nhập/CSRF, chặn truy cập ngoài thư mục gốc, tải lên/tải xuống, Range request, nén ZIP (giải nén lại bằng công cụ hệ thống để đối chiếu), giải nén ZIP (kể cả ZIP độc hại kiểu zip-slip), Thùng rác & khôi phục, sửa tệp văn bản, sao chép/di chuyển/xóa, tìm kiếm… và (trên Windows) duyệt ổ đĩa qua `/@drives`, `/@drive/C:` cùng tùy chọn `--no-drives`.

## Giới hạn đã biết

- Nén ZIP dùng định dạng ZIP cổ điển: mỗi tệp tối đa 4 GB, tổng cộng dưới 65.535 mục.
- Xem trước văn bản hiển thị tối đa 1 MB đầu tiên.
- Video định dạng/codec trình duyệt không hỗ trợ (một số `.mkv`, `.avi`) sẽ báo không phát được — hãy tải xuống để mở bằng ứng dụng khác.
- Phiên đăng nhập và giới hạn đăng nhập sai lưu trong bộ nhớ (mất khi khởi động lại máy chủ).
- Ứng dụng desktop có bản cho **Windows x64, Linux x64 và macOS Universal (Intel + Apple Silicon)**. Khi đóng cửa sổ, ứng dụng nằm ở khay hệ thống (Windows 11 có thể gom biểu tượng mới vào mục mũi tên `^` cạnh đồng hồ — nhấp vào đó để thấy FileBox; trên Linux cần hỗ trợ khay AppIndicator, ví dụ extension *AppIndicator and KStatusNotifierItem Support* cho GNOME).
- Bản macOS/Linux chưa được ký số: macOS lần đầu mở cần chuột phải → *Open*; Linux `.deb`/`.AppImage` dùng bình thường.
- Trong ứng dụng desktop, mật khẩu/cổng/thư mục gốc chỉnh trong `config.json` (mở nhanh từ menu khay hệ thống → *Mở thư mục cấu hình*); sau khi sửa cần chọn *Thoát hẳn* rồi mở lại ứng dụng.
