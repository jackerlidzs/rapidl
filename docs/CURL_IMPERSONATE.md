# curl-impersonate — Local & Render deployment

RapidDL gọi Mobilism/Rapidgator bằng `curl-impersonate` với cờ
`--impersonate chrome145` (cần curl-impersonate v1.x/v2.x, curl **8.12+**).

## Nguyên nhân lỗi trên Render

Bản cũ trong repo (`bin/curl-impersonate-chrome`, curl 8.1.1 / v0.6.x) **không
hỗ trợ** `--impersonate chrome145`, và file trong Git có quyền `0644` (không
thực thi được trên Linux). Ngoài ra code cũ mặc định tìm
`curl-impersonate.exe` (chỉ có trên Windows) nên trên Render mọi request
Mobilism đều thất bại, dẫn tới:

- Get link: `Mobilism auth failed or no download link found (tried all passwords)`
- Admin → Health Check All: `✕ Cloudflare blocked`

## Cách hoạt động bây giờ

1. `src/shared/curlBinary.js` tự tìm binary theo thứ tự:
   1. `CURLIMPERSONATE_PATH` (đặt trong `.env` hoặc Render Dashboard)
   2. `bin/<platform>-<arch>/curl-impersonate(.exe)`
   3. `bin/curl-impersonate(.exe)`
   4. `~/.cuimp/binaries/bin/curl-impersonate.exe` (chỉ Windows, tiện dev)
   5. `curl-impersonate(.exe)` trên `PATH`

2. `scripts/setup-curl-impersonate.js` tự tải binary của
   [lexiforest/curl-impersonate](https://github.com/lexiforest/curl-impersonate)
   (`v2.5.0`) tương ứng với hệ điều hành vào `bin/<platform>-<arch>/`, chmod
   `755`, và kiểm tra `--impersonate chrome145 --version`.
   Script tự chạy qua `postinstall` khi `npm install` / `npm ci`, và được gọi
   tường minh trong `render.yaml` (`buildCommand`).
   - Idempotent: nếu binary hiện tại đã chạy được thì bỏ qua, không tải lại.
   - `bin/` đã được thêm vào `.gitignore` (không commit binary vào Git).
   - `CURL_SETUP_FORCE=1` để tải lại; `CURL_SETUP_SKIP=1` để bỏ qua.

3. `server.js` kiểm tra binary lúc khởi động và ghi log rõ ràng:
   ```
   STARTUP  Checking curl-impersonate...
   STARTUP  ✓ curl-impersonate: curl 8.23.0-IMPERSONATE ...
   STARTUP    binary: /opt/render/project/src/bin/linux-x64/curl-impersonate (bundled)
   ```
   Hoặc nếu lỗi:
   ```
   ERROR ✕ curl-impersonate is NOT usable: ...
   ERROR   Fix: run "npm run setup:curl" or set CURLIMPERSONATE_PATH ...
   ```

4. Admin → Health Check All hiển thị banner lỗi curl nếu binary không dùng được,
   thay vì báo nhầm "Cloudflare blocked".
   Việc nhận diện Cloudflare cũng đã chính xác hơn: script JSD bình thường của
   Cloudflare (`/cdn-cgi/challenge-platform/scripts/jsd/main.js`) không còn bị
   coi là challenge. Khi phát hiện challenge thật, log ghi rõ marker và
   `<title>` của trang, ví dụ:
   ```
   ✕ Cloudflare challenge from Mobilism (user, pw: mobilism0000, 6626 bytes, host: https://dl.mobilism.org, marker: just a moment, title: "Just a moment...")
   ```

5. Mobilism downloader chạy trên 2 hostname phục vụ cùng một app:
   `mblservices.org` và `dl.mobilism.org`. Code thử `mblservices.org` trước, nếu
   gặp Cloudflare challenge thì tự động fallback sang `dl.mobilism.org` (hoặc
   ngược lại nếu đặt `MOBILISM_DL_BASE`). Lý do: IP datacenter của Render có thể
   bị Cloudflare challenge riêng trên `dl.mobilism.org` trong khi
   `mblservices.org` vẫn truy cập được.

## Biến môi trường

| Biến | Mặc định | Ý nghĩa |
|------|-----------|----------|
| `CURLIMPERSONATE_PATH` | *(tự tìm trong `bin/`)* | Ép dùng binary cụ thể (phải hỗ trợ `--impersonate chrome145`) |
| `CURL_IMPERSONATE_TARGET` | `chrome145` | Target của `--impersonate` |
| `CURL_PROXY` | *(không)* | Proxy cho curl-impersonate, ví dụ `http://user:pass@host:port` hoặc `socks5h://user:pass@host:port`. Dùng khi IP của Render bị Cloudflare chặn. |
| `MOBILISM_DL_BASE` | *(tự động)* | URL downloader của Mobilism. Mặc định thử `https://mblservices.org/amember/downloader/downloader/app/bindex3.php` trước, fallback `https://dl.mobilism.org/...`. |
| `CURL_IMPERSONATE_VERSION` | `v2.5.0` | Phiên bản release dùng khi tải binary |
| `CURL_SETUP_FORCE` | `0` | `1` = tải lại binary kể cả khi binary hiện tại chạy được |
| `CURL_SETUP_SKIP` | `0` | `1` = bỏ qua bước tải binary |

## Lệnh kiểm tra nhanh

```bash
npm run setup:curl                 # tải/kiểm tra binary
node tests/test-curl-binary.js     # in đường dẫn, version, kết quả validate
```

Nếu cả hai hostname đều bị Cloudflare chặn từ IP của Render, hãy đặt
`CURL_PROXY` (proxy dân dụng/ISP không bị Cloudflare chặn) trên Render
Dashboard rồi deploy lại.
