# RapidDL trên Render — Nguyên nhân không get được link & hướng dẫn xử lý

> File này viết cho cả người và AI đọc. Mục tiêu: hiểu đúng nguyên nhân, không
> sửa nhầm, không làm mất các fix đã có, và biết cách kiểm chứng từng bước.
>
> Cập nhật lần cuối: 2026-12-26 13:08 (UTC+7)

## 1. Bối cảnh và thông tin môi trường

- Repo GitHub: `https://github.com/jackerlidzs/rapidl` (branch `main`)
- App trên Render: `https://rapiddl.onrender.com/`
- Thư mục làm việc trên máy dev: `C:\Users\jacke\rapidl` (Windows)
- Ứng dụng: Node.js 22 (Express + better-sqlite3 + winston)
- Script `server.js`
- `render.yaml` hiện tại:
  - `buildCommand: "npm ci && node scripts/setup-curl-impersonate.js"`
  - `startCommand: npm start`
  - `healthCheckPath: /health`
  - Disk bền vững: `rapiddl-data`, mount `/var/data`, 20 GB
  - Region: `singapore`, plan `starter`
  - `NODE_VERSION=22`, `NODE_ENV=production`
  - `DOWNLOAD_DIR=/var/data/downloads`
  - `LOG_DIR=/var/data/logs`
  - `DB_PATH=/var/data/rapiddl.db`

### Các commit quan trọng

| Commit | Nội dung |
|--------|----------|
| `c08865f` | Trạng thái cũ: repo chứa binary `curl-impersonate` v0.6.x (curl 8.1.1) và nhiều script wrapper |
| `c2bcc1e` | Fix đầu tiên: thêm `src/shared/curlBinary.js`, `scripts/setup-curl-impersonate.js`, bỏ binary cũ, sửa nhận diện Cloudflare |
| `dffff3a` | Fix build crash: `curlBinary.js` không còn import winston logger (nguyên nhân `mkdir /var/data/logs` ENOENT) |
| `ae828cd` | Fix Cloudflare trên render: fallback downloader host `mblservices.org` ↔ `dl.mobilism.org`, log chi tiết Cloudflare |
| HEAD hiện tại | `ae828cd`, đã push lên `origin/main` |

## 2. Tóm tắt nhanh nguyên nhân (TL;DR)

Trên Render có **3 lỗi gốc liên tiếp**, mỗi lỗi che lỗi tiếp theo:

1. **Binary `curl-impersonate` không tương thích / không portable**
   - Code cũ mặc định `curl-impersonate.exe` (chỉ Windows) và binary bundled
     `bin/curl-impersonate-chrome` là v0.6.x (curl 8.1.1), **không hỗ trợ**
     `--impersonate chrome145`, lại có quyền `0644` nên Linux không thực thi được.
   - Hậu quả: mọi request Mobilism thất bại, người dùng thấy
     `Mobilism auth failed or no download link found (tried all passwords)`.
2. **Build crash khi tải binary**
   - Script `scripts/setup-curl-impersonate.js` chạy lúc build (postinstall) và
     import `src/shared/curlBinary.js`.
   - `curlBinary.js` lại import `src/utils/logger.js`; winston tạo file transport
     và gọi `mkdir('/var/data/logs')` ngay khi module được load.
   - Ổ đĩa `/var/data` chỉ được gắn khi **runtime** trên Render, không có lúc
     **build** → `Error: ENOENT: no such file or directory, mkdir '/var/data/logs'`.
3. **Cloudflare challenge theo IP của Render trên `dl.mobilism.org`**
   - Sau khi build thành công, binary là `curl 8.23.0-IMPERSONATE` (Linux,
     bundled) và chạy tốt.
   - `mblservices.org` truy cập bình thường từ IP Render, nhưng
     `dl.mobilism.org` trả về trang Cloudflare challenge (~6.6 KB) cho IP của
     Render.
   - App báo: `✕ Mobilism request was blocked by Cloudflare
     (curl-impersonate missing/incompatible or server IP blocked)...` — đây là
     **chặn thật**, không phải báo nhầm.
   - Cùng một downloader app được phục vụ trên cả `mblservices.org` và
     `dl.mobilism.org`, nên code giờ thử `mblservices.org` trước và fallback
     sang `dl.mobilism.org`.

Ngoài ra có một lỗi logic **báo nhầm Cloudflare** cần ghi nhớ:

4. **False positive khi nhận diện Cloudflare**
   - Trang Mobilism bình thường (không bị chặn) vẫn chứa
     `window.__CF$cv$params` và
     `/cdn-cgi/challenge-platform/scripts/jsd/main.js`.
   - Code cũ coi chuỗi `cloudflare` hoặc `challenge-platform` là bị chặn →
     báo nhầm `Cloudflare blocked`.
   - Hiện chỉ các marker thật của challenge page mới bị coi là chặn (danh sách ở
     mục 4).

## 3. Chi tiết từng lỗi và cách đã sửa

### 3.1. Lỗi 1 — Binary `curl-impersonate` không portable

**Triệu chứng**
- Get link trên Render: `✕ Mobilism auth failed or no download link found (tried all passwords)`
- Admin → Health Check All: `✕ Cloudflare blocked` (nguyên nhân gốc là binary)
- Local máy Windows chạy được vì có binary trong `C:\Users\jacke\.cuimp\binaries\bin\curl-impersonate.exe`
  (curl 8.15.0-IMPERSONATE) và `.env` trỏ `CURLIMPERSONATE_PATH` tới đó.

**Nguyên nhân**
- `src/shared/helpers.js` cũ: `CURL_PATH = process.env.CURLIMPERSONATE_PATH || 'curl-impersonate.exe'`
  → trên Linux không có file `.exe`.
- `src/provider/http/curlClient.js` cũ:
  `const bin = process.env.CURLIMPERSONATE_PATH || 'curl-impersonate-chrome'`
  → dùng binary v0.6.x trong `bin/`, không có `--impersonate chrome145`.
- File `bin/*` trong Git có mode `100644` → không có quyền thực thi trên Linux.
- Nhiều nơi hardcode `'chrome145'`.

**Đã sửa (commit `c2bcc1e`)**
- Thêm `src/shared/curlBinary.js` — resolver thống nhất, thứ tự ưu tiên:
  1. `CURLIMPERSONATE_PATH` (đường dẫn tuyệt đối, tương đối, hoặc tên lệnh trên PATH)
  2. `bin/<platform>-<arch>/curl-impersonate(.exe)`
     (ví dụ `bin/linux-x64/curl-impersonate`)
  3. `bin/curl-impersonate(.exe)`
  4. `~/.cuimp/binaries/bin/curl-impersonate.exe` (chỉ Windows, tiện dev)
  5. `curl-impersonate(.exe)` trên `PATH`
- `ensureExecutable()` tự `chmod 0755` binary bundled trên POSIX nếu thiếu quyền.
- Export: `CURL_PATH`, `CURL_SOURCE`, `IMPERSONATE_TARGET` (env
  `CURL_IMPERSONATE_TARGET`, mặc định `chrome145`), `getProxyArgs()`,
  `validateCurlBinary()`, `describeCurlError()`, `getCurlBinaryInfo()`.
- `getProxyArgs()` chỉ đọc `CURL_PROXY` (không dùng `HTTP(S)_PROXY` do platform
  tự inject), trả `['--proxy', proxy]` nếu có.
- `describeCurlError()` không bao giờ in command line curl (vì có thể chứa
  credential); chỉ nêu binary, source và cách sửa.
- Thêm `scripts/setup-curl-impersonate.js`:
  - Pin release `lexiforest/curl-impersonate` `v2.5.0`
    (đổi được bằng `CURL_IMPERSONATE_VERSION`).
  - Asset mapping:
    - `linux-x64` → `x86_64-linux-gnu`
    - `linux-arm64` → `aarch64-linux-gnu`
    - `darwin-x64` → `x86_64-macos`
    - `darwin-arm64` → `arm64-macos`
    - `win32-x64` → `x86_64-win32`
    - `win32-arm64` → `arm64-win32`
  - Tải bằng `https`, giải nén bằng `tar -xzf`, copy binary vào
    `bin/<platform>-<arch>/`, chmod `0755` trên POSIX.
  - Validate bằng `--impersonate chrome145 --version`; nếu lỗi thì xóa binary và
    exit 1.
  - Idempotent: nếu binary hiện tại đã validate OK thì bỏ qua, không tải lại.
  - Env điều khiển: `CURL_SETUP_SKIP=1`, `CURL_SETUP_OPTIONAL=1`,
    `CURL_SETUP_FORCE=1`.
- `package.json`: thêm `setup:curl` và `postinstall` chạy script trên.
- `render.yaml`: build command chạy `npm ci && node scripts/setup-curl-impersonate.js`;
  thêm env `CURL_PROXY` (`sync: false`) và `CURL_IMPERSONATE_TARGET=chrome145`.
- Xóa 21 file `bin/*` cũ khỏi Git, thêm `bin/` vào `.gitignore`.
- `server.js`: khi khởi động chạy `validateCurlBinary()` và log version + path +
  source, không abort startup nếu lỗi.
- `curlClient.js`, `downloads.js`, `helpers.js`: dùng chung `IMPERSONATE_TARGET`,
  `getProxyArgs()`, `describeCurlError()`, thêm `windowsHide: true`.
- Thêm test: `tests/test-curl-binary.js`.

**Log khởi động đúng trên Render (đã xác nhận)**
```
STARTUP    Checking curl-impersonate...
STARTUP    ✓ curl-impersonate: curl 8.23.0-IMPERSONATE (Linux) libcurl/8.23.0-IMPERSONATE BoringSSL zlib/1.4 brotli/1.2.1 zstd/1.6.0 c-ares/1.34.9 libidn2/2.3.7 nghttp2/1.63.0 ngtcp2/1.20.0 nghttp3/1.15.0 curl-impersonate/local
STARTUP      binary: /opt/render/project/src/bin/linux-x64/curl-impersonate (bundled)
```

### 3.2. Lỗi 2 — Build crash `mkdir '/var/data/logs' ENOENT`

**Log lỗi trên Render**
```
> rapiddl@2.0.0 postinstall
> node scripts/setup-curl-impersonate.js

node:fs:1370
  const result = binding.mkdir(
                         ^

Error: ENOENT: no such file or directory, mkdir '/var/data/logs'
    at Object.mkdirSync (node:fs:1370:26)
    at File._createLogDirIfNotExist (/opt/render/project/src/node_modules/winston/lib/winston/transports/file.js:791:10)
    ...
    at Object.<anonymous> (/opt/render/project/src/src/utils/logger.js:24:5)
```

**Nguyên nhân**
- Chuỗi import lúc build:
  `scripts/setup-curl-impersonate.js` → `src/shared/curlBinary.js` →
  `src/utils/logger.js`.
- `src/utils/logger.js` tạo `winston.transports.File` ngay khi load với
  `LOG_DIR = process.env.LOG_DIR || './logs'`.
- Trên Render, `LOG_DIR=/var/data/logs`; thư mục cha `/var/data` là Render Disk
  chỉ được mount khi service chạy, không tồn tại trong bước build.
- Vì vậy `npm ci` (postinstall) hoặc build command crash trước khi kịp tải
  binary.

**Đã sửa (commit `dffff3a`)**
- `src/shared/curlBinary.js` **không còn import** `src/utils/logger.js`.
- Dùng `console.warn` / `console.log` với prefix `[curlBinary]` trong module này.
- Các file runtime (`server.js`, routes, poolMonitor, ...) vẫn dùng winston bình
  thường.
- **Quy tắc cho AI/dev**: bất kỳ module nào được import bởi script build-time
  (ví dụ `scripts/setup-curl-impersonate.js`) **không được** import
  `src/utils/logger.js` hoặc module nào tạo file/đọc/ghi `/var/data` ngay lúc
  load.

### 3.3. Lỗi 3 — Cloudflare challenge trên `dl.mobilism.org` từ IP Render

**Triệu chứng**
- Get link: `✕ Mobilism request was blocked by Cloudflare (curl-impersonate missing/incompatible or server IP blocked). Check the curl-impersonate binary at startup.`
- Admin → Health Check All:
  - `mblservices.org: ✓ Premium (...)`
  - `dl.mobilism.org: ✕ Cloudflare blocked`

**Bằng chứng từ log Render (lúc deploy `dffff3a`)**
```
HEALTH     curl-impersonate: ✓ curl 8.23.0-IMPERSONATE (Linux) ... (/opt/render/project/src/bin/linux-x64/curl-impersonate)
HEALTH     ━━━ Deep Health Check: 1 account(s) ━━━
HEALTH     Checking tlj8j9jyeci4 (ID: 2)...
HEALTH       mblservices.org: ✓ Premium (Premium Account 10 Day Trial, expires 2026-12-27, 1d left)
HEALTH       dl.mobilism.org: ✕ Cloudflare blocked
```

```
LINKS      Processing: https://rapidgator.net/file/3ab4053fb302c89756749253d5903e65#
LINKS      Trying provider: tlj8j9jyeci4 (1/1)
LINKS      ✕ Cloudflare challenge from Mobilism (tlj8j9jyeci4, pw: mobilism0000, 6626 bytes)
LINKS      Provider tlj8j9jyeci4 failed: Mobilism request was blocked by Cloudflare ...
```

**Kết luận chẩn đoán**
- Binary curl đúng phiên bản, đúng kiến trúc, chạy được.
- `mblservices.org` không bị challenge từ IP Render.
- `dl.mobilism.org` trả trang challenge Cloudflare (~6.6 KB) cho IP Render.
  Đây là chặn theo IP/hostname của Cloudflare, không phải lỗi code curl.
- Phía người dùng, gửi POST trực tiếp bằng curl-impersonate tới
  `dl.mobilism.org` và `mblservices.org` đều trả cùng một app downloader.
  App downloader dùng chung code amember; link tải còn được sinh ra dưới
  `https://mblservices.org/amember/downloader/downloader/app/files/...`.

**Đã sửa (commit `ae828cd`)**
- `src/routes/links.js`:
  - `MOBILISM_DL_BASES` gồm:
    1. `process.env.MOBILISM_DL_BASE` (nếu có)
    2. `https://mblservices.org/amember/downloader/downloader/app/bindex3.php`
    3. `https://dl.mobilism.org/amember/downloader/downloader/app/bindex3.php`
  - `generateLinkViaMobilism()` thử `mblservices.org` trước. Nếu host đó trả
    Cloudflare challenge thật, log marker/title và chuyển sang host kế tiếp.
  - `Origin` và `Referer` được tạo động theo host đang gọi.
  - Nếu một host đã trả lời bình thường (dù auth lỗi hay không có link), không
    thử lặp lại cùng credential trên host khác.
  - Chỉ trả lỗi Cloudflare khi **tất cả** host đều bị challenge và không host nào
    tới được Mobilism.
  - Nếu tất cả host đều bị chặn: thông báo yêu cầu đặt `CURL_PROXY` hoặc đổi
    host/region.
  - `/api/links/inspect` cũng thử lần lượt các host, trả thêm trường
    `cloudflare` (marker/title) trong JSON.
- `src/provider/pool/poolMonitor.js`:
  - `checkDlMobilism()` thử lần lượt `DL_MOBILISM_URLS` (cùng danh sách host),
    kiểm tra Cloudflare trước khi parse lỗi auth, trả thêm `host` đã dùng.
  - `deepHealthCheck()` log host dùng và marker nếu bị challenge; kết quả từng
    account có `results[].dl_mobilism.host`.
- `src/shared/helpers.js`:
  - Thêm `getCloudflareChallengeInfo(html)` trả `{ marker, title }` hoặc `null`.
  - `isCloudflareChallenge(html)` dùng hàm trên.

**Log mô phỏng fallback đã test cục bộ**
```
LINKS      ✕ Cloudflare challenge from Mobilism (9ioffz73c5bt, pw: mobilism0000, 188 bytes, host: http://127.0.0.1:3996, marker: just a moment, title: "Just a moment...")
LINKS      Mobilism account 9ioffz73c5bt expired on https://mblservices.org
```
(tức host đầu bị challenge → tự động fallback sang `mblservices.org` → tới được
Mobilism).

### 3.4. Lỗi 4 — Báo nhầm Cloudflare (false positive)

**Nguyên nhân**
- Trang Mobilism bình thường có:
  - `window.__CF$cv$params={...}`
  - `/cdn-cgi/challenge-platform/scripts/jsd/main.js`
  - `static.cloudflareinsights.com/beacon.min.js`
- Code cũ kiểm tra chuỗi `cloudflare` / `challenge-platform` → coi là bị chặn.

**Marker thật đang dùng (`src/shared/helpers.js`)**
- `just a moment`
- `_cf_chl_opt`
- `cf-browser-verification`
- `attention required! | cloudflare`
- `enable javascript and cookies to continue`
- `checking if the site connection is secure`
- `error 1020`
- `<title>access denied` kết hợp `cloudflare`

**Không được** thêm `cloudflare`, `challenge-platform`, `__CF$cv$params`,
`jsd/main.js` vào danh sách marker vì chúng có trên trang bình thường.

## 4. Luồng xử lý get link hiện tại

Endpoint chính: `POST /api/links/generate`
Payload đúng: `{ "urls": ["https://rapidgator.net/file/..."] }` (mảng `urls`,
tối đa 10 URL).

Luồng gọi Mobilism trong `generateLinkViaMobilism()`:

1. Chuẩn hóa URL: bỏ phần sau `#`; tạo biến thể `rapidgator.net` ↔ `rg.to`.
2. Password thử lần lượt: `mobilism0000` (password của downloader) rồi
   `account.password` (password forum — thường chỉ fail).
3. Với từng host trong `MOBILISM_DL_BASES`:
   - POST tới `.../bindex3.php?dl=<url>` với form
     `username=...&password=...`
   - Header: `Content-Type: application/x-www-form-urlencoded`,
     `Origin: <origin của host>`, `Referer: <url đầy đủ>`
   - Gọi `curlImpersonate(args)`: binary `CURL_PATH` +
     `--impersonate $CURL_IMPERSONATE_TARGET --compressed` +
     `...getProxyArgs()` + args.
4. Nếu response < 100 bytes → log short response, thử password/host tiếp.
5. Nếu `isCloudflareChallenge(stdout)` → log host/marker/title, thử host kế
   tiếp (không thử thêm password trên host đó vì chắc chắn chưa tới Mobilism).
6. Kiểm tra các lỗi Mobilism: auth, premium, expired, upstream RG.
7. Tìm link tải bằng `extractDownloadLink(stdout)`; lọc link forum/help.
8. Thành công trả `{ directUrl, filename, fileSize, allLinks }`.
9. Nếu mọi host đều challenge → trả lỗi Cloudflare.
10. Nếu không có link → trả
    `Mobilism auth failed or no download link found (tried all passwords)`
    kèm chi tiết `lastError` / `lastShortResponse`.

Health check (`Admin → Health Check All` → `POST /api/provider/accounts/health-check`)
gọi `deepHealthCheck()`:
1. `validateCurlBinary()` → `summary.curl = { ok, path, source, version, target, error }`.
2. Với từng provider account:
   - `checkMblServices()`: login + GET member trên `mblservices.org`.
   - `checkDlMobilism()`: POST downloader, thử lần lượt `DL_MOBILISM_URLS`,
     trả `detail` + `host`.
3. Cập nhật DB `premium`, `expires_at`, `last_check`.

## 5. Cấu hình Render đúng

### 5.1. `render.yaml` (đang dùng)

```yaml
services:
  - type: web
    name: rapiddl
    runtime: node
    plan: starter
    region: singapore
    buildCommand: "npm ci && node scripts/setup-curl-impersonate.js"
    startCommand: npm start
    healthCheckPath: /health
    disk:
      name: rapiddl-data
      mountPath: /var/data
      sizeGB: 20
    envVars:
      - key: NODE_VERSION
        value: "22"
      - key: NODE_ENV
        value: production
      - key: DOWNLOAD_DIR
        value: /var/data/downloads
      - key: LOG_DIR
        value: /var/data/logs
      - key: DB_PATH
        value: /var/data/rapiddl.db
      - key: TURNSTILE_SITE_KEY
        sync: false
      - key: TURNSTILE_SECRET_KEY
        sync: false
      - key: CURL_PROXY
        sync: false
      - key: CURL_IMPERSONATE_TARGET
        value: chrome145
```

Các biến khác cần nhập trên Render Dashboard (không lưu trong Git):
`JWT_SECRET`, `ADMIN_USERNAME`, `ADMIN_PASSWORD`, `ADMIN_EMAIL`,
`PROVIDER_USERNAME`, `PROVIDER_PASSWORD`, SMTP, PayOS,
`FIRECRAWL_API_KEY`, `RAPIDAPI_KEY`, v.v. (theo `.env` ở máy dev).

### 5.2. Biến môi trường liên quan curl-impersonate

| Biến | Mặc định | Ý nghĩa |
|------|-----------|---------|
| `CURLIMPERSONATE_PATH` | *(tự tìm trong `bin/`)* | Ép dùng binary cụ thể. **Trên Render phải là đường dẫn Linux hợp lệ hoặc để trống.** Không dùng đường dẫn Windows kiểu `C:\Users\...\curl-impersonate.exe`. |
| `CURL_IMPERSONATE_TARGET` | `chrome145` | Giá trị truyền cho `--impersonate` |
| `CURL_PROXY` | *(không)* | Proxy cho curl, ví dụ `http://user:pass@host:port` hoặc `socks5h://user:pass@host:port`. Dùng khi IP Render bị Cloudflare chặn trên mọi host. |
| `MOBILISM_DL_BASE` | *(tự động)* | Ghi đè host downloader thử đầu tiên. Mặc định: `mblservices.org` trước, `dl.mobilism.org` sau. |
| `CURL_IMPERSONATE_VERSION` | `v2.5.0` | Release tag của lexiforest/curl-impersonate khi tải binary |
| `CURL_SETUP_FORCE` | `0` | `1` = tải lại binary kể cả khi binary hiện tại đã chạy được |
| `CURL_SETUP_SKIP` | `0` | `1` = bỏ qua hoàn toàn bước tải binary |
| `CURL_SETUP_OPTIONAL` | `0` | `1` = tải lỗi cũng exit 0 |

### 5.3. Điều cần kiểm tra trên Render Dashboard trước khi redeploy

- **Xóa** `CURLIMPERSONATE_PATH` nếu nó đang trỏ tới đường dẫn Windows
  (`C:\...`).
- `CURL_IMPERSONATE_TARGET` = `chrome145` (hoặc để mặc định).
- `CURL_PROXY` chỉ đặt khi cần.
- Không cần commit `bin/` lên Git; binary được tải trong build vào
  `/opt/render/project/src/bin/linux-x64/curl-impersonate`.
- Disk phải mount tại `/var/data` để runtime ghi DB/log/download.

## 6. Cách kiểm tra sau khi deploy

### 6.1. Kiểm tra build
Build log phải có:
```
[setup-curl] Downloading curl-impersonate-v2.5.0.x86_64-linux-gnu.tar.gz …
[setup-curl] ...
[setup-curl] ✓ curl 8.23.0-IMPERSONATE ...
[setup-curl] ✓ supports --impersonate chrome145
[setup-curl] Done.
```
Lần build sau (nếu binary còn): `✓ supports --impersonate chrome145 — nothing to download`.

**Không được** có `mkdir '/var/data/logs'` trong build log.

### 6.2. Kiểm tra khởi động
Render Logs phải có:
```
STARTUP    Checking curl-impersonate...
STARTUP    ✓ curl-impersonate: curl 8.23.0-IMPERSONATE (Linux) ...
STARTUP      binary: /opt/render/project/src/bin/linux-x64/curl-impersonate (bundled)
```
Nếu thấy `✕ curl-impersonate is NOT usable` hoặc `spawn ... ENOENT` →
binary chưa có/không chạy được, kiểm tra build command và `CURLIMPERSONATE_PATH`.

### 6.3. Kiểm tra Health Check All
Vào Admin → Health Check All (hoặc
`POST /api/provider/accounts/health-check` với token admin):
- `mblservices.org` phải ✓ Premium nếu account còn hạn.
- `dl.mobilism.org` phải ✓ Auth OK (host thường là `https://mblservices.org`).
- Nếu ✕ `Cloudflare blocked (... marker ...)` ở cả hai host → IP Render bị chặn
  thật → đặt `CURL_PROXY` hoặc đổi region/host.
- Banner đỏ nếu `summary.curl.ok === false` → binary lỗi, không phải Cloudflare.

### 6.4. Kiểm tra get link
- Gọi `POST /api/links/generate` với body:
  `{ "urls": ["https://rapidgator.net/file/<id>"] }`
- Log cần thấy:
  - `LINKS      Processing: ...`
  - `LINKS      Trying provider: <username> (1/N)`
  - `LINKS      ✓ Download link found via <username> (pw: mobilism0000)`
- Nếu host đầu bị challenge:
  `✕ Cloudflare challenge from Mobilism (..., host: https://dl.mobilism.org, marker: ..., title: "...")`
  rồi phải tự thử host còn lại.
- Nếu tất cả host bị chặn:
  `Mobilism request was blocked by Cloudflare on all downloader hosts (server IP blocked). Set CURL_PROXY or try another host/region.`

### 6.5. Lệnh kiểm tra trên máy dev / Render shell
```bash
npm run setup:curl                # tải/kiểm tra binary
node tests/test-curl-binary.js    # in path, source, target, proxy, version
node --check src/shared/curlBinary.js
node --check src/shared/helpers.js
node --check src/routes/links.js
node --check src/provider/pool/poolMonitor.js
```

`tests/test-curl-binary.js` khi OK:
```
Resolved binary: C:\Users\jacke\rapidl\bin\win32-x64\curl-impersonate.exe
Source:          bundled
Impersonate:   --impersonate chrome145
Proxy args:    (none)
OK:              true
Version:         curl 8.23.0-IMPERSONATE ...
```

### 6.6. Xem log admin qua API (nếu cần)
- `POST https://rapiddl.onrender.com/api/auth/login` với JSON
  `{ "username": "<ADMIN_USERNAME>", "password": "<ADMIN_PASSWORD>" }`
- `GET https://rapiddl.onrender.com/api/admin/logs?lines=300` với header
  `Authorization: Bearer <accessToken>`
- Log trả trong JSON `{ lines: [...], total, showing }`.

## 7. Bảng chẩn đoán từ triệu chứng đến hành động

| Triệu chứng | Nguyên nhân có khả năng | Hành động |
|--------------|---------------------------|------------|
| Build fail `ENOENT: no such file or directory, mkdir '/var/data/logs'` | Module build-time import `src/utils/logger.js` hoặc ghi vào `/var/data` | Bỏ import logger khỏi module build-time; dùng `console.*`; xem lại chuỗi require từ `scripts/setup-curl-impersonate.js` |
| Build fail ở `npm ci` / `setup-curl` khác | `CURLIMPERSONATE_PATH` trỏ đường dẫn Windows trên Render; asset không tải được | Xóa/đổi `CURLIMPERSONATE_PATH`; xem `CURL_IMPERSONATE_VERSION`; chạy `CURL_SETUP_OPTIONAL=1` để debug |
| Startup `✕ curl-impersonate is NOT usable` / `spawn ... ENOENT` | Binary chưa được tải hoặc không có quyền exec | Kiểm tra build log; chạy `npm run setup:curl`; xóa `CURLIMPERSONATE_PATH` sai |
| `Mobilism auth failed or no download link found (tried all passwords)` | Binary cũ không hỗ trợ `chrome145`, hoặc credential/account hết hạn, hoặc link RG lỗi upstream | Xem startup log xác nhận binary 8.23.0+; xem Health Check; xem log chi tiết `last error` (admin) |
| `Mobilism request was blocked by Cloudflare (...)` | IP render bị Cloudflare challenge trên cả `mblservices.org` và `dl.mobilism.org` | Xác nhận marker/title trong log là trang challenge thật; đặt `CURL_PROXY` (proxy dân dụng/ISP) trên Render Dashboard; hoặc đổi host/region |
| Health check: `mblservices.org ✓` nhưng `dl.mobilism.org ✕ Cloudflare blocked` | Challenge chỉ áp cho `dl.mobilism.org` | Code `ae828cd` đã thử `mblservices.org` trước; nếu vẫn fail, kiểm tra deploy đúng commit `ae828cd` và log marker |
| Báo Cloudflare dù trang bình thường | False positive từ chuỗi `cloudflare`/`challenge-platform` | Chỉ dùng marker thật trong `CLOUDFLARE_CHALLENGE_MARKERS`; không thêm marker rộng |
| `curl-impersonate could not be started: ...` | Không spawn được binary (sai path/quyền) | Xem `describeCurlError` trong log; kiểm tra `CURL_PATH`, `CURL_SOURCE` |

## 8. Quy tắc bắt buộc khi sửa code (dành cho AI/dev)

1. **Luôn giữ `--impersonate chrome145`** thông qua `IMPERSONATE_TARGET` trong
   `src/shared/curlBinary.js`; không hardcode lại ở file khác.
2. **Không import `src/utils/logger.js`** trong `src/shared/curlBinary.js` hoặc
   bất kỳ module nào chạy ở build-time. `/var/data` không tồn tại khi build.
3. **Không commit binary** vào `bin/`; thư mục `bin/` đã nằm trong `.gitignore`
   và được tải lúc build bởi `scripts/setup-curl-impersonate.js`.
4. **Không bỏ `CURL_PROXY`** trong `getProxyArgs()` hoặc các lời gọi
   `curlImpersonate` / `curlClient` / `downloads`.
5. **Không nới danh sách marker Cloudflare** bằng các chuỗi xuất hiện trên trang
   bình thường (`cloudflare`, `challenge-platform`, `__CF$cv$params`,
   `jsd/main.js`).
6. **Không in command line curl hoặc credential** trong log/error message.
7. **Giữ hai hostname downloader** trong `MOBILISM_DL_BASES` / `DL_MOBILISM_URLS`
   và cơ chế thử lần lượt khi gặp challenge; `Origin`/`Referer` phải khớp host
   đang gọi.
8. Khi sửa xong phải chạy tối thiểu:
   ```bash
   node --check src/shared/curlBinary.js
   node --check src/shared/helpers.js
   node --check src/routes/links.js
   node --check src/provider/pool/poolMonitor.js
   node scripts/setup-curl-impersonate.js
   node tests/test-curl-binary.js
   ```
9. Nếu test server/get link cục bộ: dùng DB tạm (`DB_PATH` trong thư mục tạm),
   không ghi vào DB thật; tắt bắt đổi mật khẩu (`force_pw_change = 0`) trên DB
   tạm; dọn các file `.tmp-*` sau khi test.
10. Sau khi sửa code trên máy dev, phải `git add`, `git commit`, `git push`
    lên `origin main` thì Render mới có commit mới để redeploy.

## 9. Việc đã kiểm chứng và việc còn lại

**Đã kiểm chứng:**
- `node --check` các file sửa: OK.
- `node scripts/setup-curl-impersonate.js`: tải/giải nén/validate OK; các asset
  Linux `curl-impersonate-v2.5.0.x86_64-linux-gnu.tar.gz` và Windows
  `curl-impersonate-v2.5.0.x86_64-win32.tar.gz` đã được kiểm tra.
- Chạy với `LOG_DIR` không tồn tại: setup script vẫn chạy, không load logger.
- `node tests/test-curl-binary.js`: OK, version 8.23.0.
- Server khởi động với DB tạm: `/health` trả `{"status":"ok",...}`.
- E2E get link với account thử nghiệm (hết hạn): request đi qua
  `mblservices.org`, tới được Mobilism, trả đúng lỗi `Account ... expired on
  Mobilism downloader` (không bị Cloudflare).
- Mô phỏng host đầu trả trang challenge: code log đúng marker/title và fallback
  sang `mblservices.org` thành công.
- Log Render thật trước khi sửa host: binary Linux OK, `mblservices.org` OK,
  `dl.mobilism.org` Cloudflare challenge.

**Còn lại:**
- Commit `ae828cd` đã push lên GitHub nhưng cần **Redeploy** trên Render.
- Sau khi redeploy: kiểm tra lại startup log, Health Check All, get link thật.
- Nếu `mblservices.org` cũng bị Cloudflare challenge từ IP Render: đặt
  `CURL_PROXY` trên Render Dashboard rồi redeploy lại.
