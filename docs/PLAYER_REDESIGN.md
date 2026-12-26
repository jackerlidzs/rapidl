# Nghiên cứu & thiết kế lại Video Player (RapidDL)

> File này ghi lại: các repo GitHub nhiều star đã nghiên cứu, những gì học được từ mỗi repo,
> và kiến trúc của player đã được thiết kế lại trong dự án.
>
> Mã nguồn liên quan:
> - `public/index.html` (dòng 473–615): markup `#videoModal`
> - `public/style.css` (từ dòng 467): CSS block `VIDEO PLAYER (redesign v3)`
> - `public/app.js` (từ dòng 1038): toàn bộ logic player (`vp*`)
> - `src/routes/downloads.js` (dòng 220): `GET /dl/stream/:filename`
> - `src/shared/mediaStream.js`: helper cho HTTP Range / MIME whitelist
> - `tests/test-video-stream.js`: test backend stream

---

## 1. Các repo GitHub nhiều star đã nghiên cứu

Số star được lấy trực tiếp từ GitHub API (`https://api.github.com/repos/<owner>/<repo>`) ngày 26/12/2026.

| Repo | ⭐ Stars | Ngôn ngữ | License | Ghi chú |
|---|---:|---|---|---|
| [videojs/video.js](https://github.com/videojs/video.js) | 40,353 | TypeScript | NOASSERTION | Video.js v10 — media player framework cho HTML & React |
| [sampotts/plyr](https://github.com/sampotts/plyr) | 29,956 | JavaScript | MIT | Plyr — đã deprecated để nhường vị trí cho Video.js 10, chỉ còn security updates |
| [bilibili/flv.js](https://github.com/bilibili/flv.js) | 23,165 | JavaScript | Apache-2.0 | HTML5 FLV player |
| [video-dev/hls.js](https://github.com/video-dev/hls.js) | 17,108 | TypeScript | NOASSERTION | HLS cho trình duyệt qua MSE |
| [DIYgod/DPlayer](https://github.com/DIYgod/DPlayer) | 16,580 | JavaScript | MIT | DPlayer — player HTML5 + danmaku |
| [bytedance/xgplayer](https://github.com/bytedance/xgplayer) | 9,325 | JavaScript | MIT | xgplayer — player HTML5 của ByteDance |
| [shaka-project/shaka-player](https://github.com/shaka-project/shaka-player) | 8,308 | JavaScript | Apache-2.0 | Shaka Player — DASH & HLS client (MSE/EME) |
| [mediaelement/mediaelement](https://github.com/mediaelement/mediaelement) | 8,298 | JavaScript | MIT | MediaElement.js — UI thống nhất cho `<audio>`/`<video>` |
| [clappr/clappr](https://github.com/clappr/clappr) | 7,571 | JavaScript | BSD-3-Clause | Clappr — player extensible, plugin-oriented |
| [zhw2590582/ArtPlayer](https://github.com/zhw2590582/ArtPlayer) | 4,221 | JavaScript | MIT | ArtPlayer.js — player HTML5 hiện đại, nhiều tính năng |
| [muxinc/media-chrome](https://github.com/muxinc/media-chrome) | 2,776 | TypeScript | MIT | Media Chrome — web components cho control của audio/video player |
| [vidstack/vidstack](https://github.com/vidstack/vidstack) | ~3,700 | TypeScript | MIT | Vidstack — UI components & hooks cho media player (cũng đang deprecated sang Video.js 10) |

### 1.1. Pattern học được từ từng repo và cách áp dụng vào RapidDL

| Pattern | Repo tham khảo | Triển khai trong RapidDL |
|---|---|---|
| Control bar nằm **overlay** trên video, có gradient scrim trên (title) và dưới (controls), tự ẩn khi đang phát | Video.js 10, DPlayer, ArtPlayer, media-chrome | `.vp-topbar`, `.vp-controls` đặt `position:absolute` trong `.vp-stage`; auto-hide sau 3s (`VP_AUTO_HIDE_MS`), reset timer khi di chuột / bấm phím |
| **Seek bar** có buffer ranges, thumb, hover tooltip, kéo (scrub), ARIA slider | Plyr, Video.js, media-chrome | `#vpSeek` với `#vpBuffer` (nhiều đoạn buffered), `#vpPlayed`, `#vpThumb`, `#vpSeekTip`; `pointerdown/move/up` + `setPointerCapture`; `role="slider"`, `aria-valuenow`, `aria-valuetext`; clamp tooltip theo pixel để không tràn mép |
| **Settings popover**: tốc độ phát, loop, bảng phím tắt | YouTube/Plyr/Video.js | `#vpMenu` (7 mức tốc độ 0.5×–2×, Loop toggle, "Keyboard shortcuts ?"); speed grid hỗ trợ arrow-key navigation theo WAI-ARIA radio group; `#vpSpeedChip` chỉ hiện khi tốc độ ≠ 1× |
| **Center state machine**: loading spinner / nút play lớn khi pause / replay khi ended / error overlay | Plyr, ArtPlayer | `setVpOverlay('loading' | 'paused' | 'ended' | 'error' | 'playing')`; `overlayModeForVideo()` suy ra trạng thái từ `video` |
| **Bàn phím** theo chuẩn người dùng quen thuộc (YouTube/Plyr/Video.js) + toast phản hồi | Plyr, Video.js | `Space`/`K` play-pause, `←/→` ±5s, `J/L` ±10s, `↑/↓` volume ±5%, `M` mute, `F` fullscreen, `I` PiP, `<`/`>` speed, `0–9` nhảy %, `Home/End`, `?` bảng phím tắt, `Esc` đóng menu → thoát fullscreen → đóng player |
| **Touch**: 1 tap ẩn/hiện controls, double-tap nửa trái/phải để tua ±10s | Video.js 10, YouTube mobile | `handleStageTap()` phân biệt vùng `<40%` / `>60%`, debounce double-tap 320ms, ripple feedback `#vpRippleLeft/#vpRippleRight` |
| **Lưu preferences** (volume, speed, loop) vào localStorage | Plyr (`storage` option) | `VP_PREFS_KEY = 'rdl_video_prefs'`; `vpLoadPrefs()` / `vpSavePrefs()` |
| **Media Session API** (metadata, play/pause/seek từ OS, tai nghe, lock screen) | Video.js, DPlayer | `updateMediaSession()` / `clearMediaSession()` — gán title là tên file, xử lý play/pause/seekbackward/seekforward/seekto |
| **Picture-in-Picture** + fullscreen API | Video.js, Plyr | `toggleVideoPip()`, `toggleVideoFullscreen()` (fallback `webkitEnterFullscreen` cho iOS); ẩn nút PiP nếu trình duyệt không hỗ trợ |
| **Accessibility**: dialog `role="dialog" aria-modal`, focus trap, `aria-*` cho mọi control | media-chrome, Video.js | `#vpModal` có `tabindex="-1"`, focus được trả lại phần tử trước đó khi đóng (`vpReturnFocus`); `Esc` đóng menu trước rồi mới đóng player; kbd button không bị chặn Space/Enter |
| **Error overlay có hướng xử lý**: thông báo theo `MediaError.code`, nút "Try again" + "Download instead" | Plyr, User-friendly error state | `handleVideoError()` map code 1–4 → thông điệp; `retryVideo()`; link tải file gốc luôn có sẵn |

### 1.2. Nhận xét từ nghiên cứu

- Các player "nặng" (Video.js 10, Shaka, hls.js, flv.js) mạnh về **adaptive streaming / DRM / plugin**,
  nhưng RapidDL chỉ phát file `.mp4`/`.webm`... qua HTTP Range nên không cần kéo cả framework vào.
- Phần người dùng cảm nhận được (thứ tự nút, phím tắt, auto-hide, tooltip seek, settings popover,
  double-tap seek trên mobile) lại gần như giống nhau ở Plyr / ArtPlayer / DPlayer / Video.js 10.
  → Thiết kế lại theo đúng các pattern đó, bằng vanilla JS (không thêm dependency).
- Plyr và Vidstack đều đã được đánh dấu deprecated để gộp vào Video.js 10; media-chrome là
  hướng web-component nhẹ. RapidDL giữ code tự viết, không phụ thuộc repo nào.

---

## 2. Kiến trúc đã triển khai

### 2.1. Markup (`public/index.html`, `#videoModal`)

```
#videoModal.modal-bg.video-modal-bg
└─ #vpModal.video-modal          (role=dialog, aria-modal, tabindex=-1)
   └─ #vpStage.vp-stage
      ├─ <video id="vpVideo" playsinline preload="metadata">
      ├─ #vpTopbar.vp-topbar       — tên file (#vpTitle) + nút đóng (#vpCloseBtn)
      ├─ #vpRippleLeft / #vpRippleRight  — feedback double-tap -10s/+10s
      ├─ #vpOverlay.vp-overlay    — spinner / big play (#vpBigPlay) / replay (#vpReplay) / error (#vpError)
      └─ #vpControls.vp-controls
         └─ #vpDock.vp-dock
            ├─ #vpSeek.vp-seek     (role=slider) → #vpSeekTip, #vpSeekTrack (#vpBuffer, #vpPlayed), #vpThumb
            ├─ #vpBar.vp-bar       — play, -10s, +10s, volume, time, speed chip, download, settings, PiP, fullscreen
            └─ #vpMenu.vp-menu     — 7 mức tốc độ, Loop, Keyboard shortcuts
      ├─ #vpShortcuts.vp-shortcuts — bảng phím tắt (mở bằng "?")
      └─ #vpToast.vp-toast         — phản hồi hành động (aria-live=polite)
```

### 2.2. CSS (`public/style.css`, từ dòng 467)

- Overlay controls tuyệt đối trên video: `.vp-controls` (`position:absolute; left/right/bottom:0`),
  gradient scrim `rgba(0,0,0,0) → .68 → .9`.
- Trạng thái ẩn: `.video-modal.controls-hidden .vp-controls { opacity:0; transform:translateY(12px); pointer-events:none }`,
  tương tự cho `.vp-topbar`; con trỏ chuột ẩn (`cursor:none`) khi controls đã ẩn.
- Fullscreen: `.video-modal:fullscreen` chiếm toàn màn hình, bỏ border-radius/max-width, video `max-height:none`.
- Seek bar: track 4px, phóng lên 6px khi hover/drag; buffer trắng mờ 40%, played gradient xanh `#2563eb → #60a5fa`, thumb 12px.
- Responsive breakpoints trong block player: `@media(max-width:640px)` và `@media(max-width:380px)`
  (ẩn volume slider trên mobile, giữ control bar trong 1 hàng, đảm bảo không tràn viewport 390px).

### 2.3. JavaScript (`public/app.js`, từ dòng 1038)

State cấp module:
`vpBound`, `vpHideTimer`, `vpToastTimer`, `vpDragging`, `vpDragPct`, `vpCurrentUrl`,
`vpCurrentFilename`, `vpShowRemaining`, `vpLastVolume`, `vpReturnFocus`, `vpTapTimer`,
`vpLastTouchTap`, `vpPointerType`, `vpUserHidden`.

Hàm chính:

| Nhóm | Hàm |
|---|---|
| Vòng đời | `openVideoModal(url, filename, downloadUrl)`, `closeVideoModal()`, `initVideoPlayer()` (bind 1 lần) |
| Hiển thị | `setVpOverlay()`, `overlayModeForVideo()`, `updateProgressUI()`, `updateBufferedUI()`, `syncPlayButton()`, `syncVolumeUI()`, `syncSpeedUI()`, `syncLoopUI()`, `syncFullscreenUI()` |
| Phát | `togglePlay()`, `replayVideo()`, `retryVideo()`, `handleVideoError()` |
| Tua / âm lượng | `seekBy()`, `seekToPct()`, `changeVolume()`, `toggleMute()`, `updateSeekTip()` |
| Cài đặt | `openVpMenu()`, `closeVpMenu()`, `toggleVpMenu()`, `toggleVpShortcuts()`, `setPlaybackRate()`, `stepPlaybackRate()`, `setLoop()` |
| Controls | `showControls()`, `hideControlsNow()`, `handleStageTap()`, `flashVpRipple()` |
| Tích hợp | `updateMediaSession()`, `clearMediaSession()`, `vpLoadPrefs()`, `vpSavePrefs()`, `showVpToast()`, `formatMediaTime()` |
| Fullscreen/PiP | `getFullscreenElement()`, `toggleVideoFullscreen()`, `toggleVideoPip()` |

Điểm vào (entry points):
- Nút **Watch Video** trên card kết quả link (`getWatchButtonHtml()` → `data-action="play"` →
  `buildStreamUrl(r)` → `openVideoModal(streamUrl, filename, downloadUrl)`).
- Nút **Watch Video** trên card cloud download hoàn tất (chỉ với file video:
  `/api/cloud/:id/file?token=...&inline=1`).

### 2.4. Backend stream

- `GET/HEAD /dl/stream/:filename` (`src/routes/downloads.js`, dòng 220):
  - Chỉ cho phép đuôi media trong whitelist (`MEDIA_MIME_TYPES` trong `src/shared/mediaStream.js`);
    các loại khác trả `415` (chống XSS: không bao giờ trả `text/html`).
  - Hỗ trợ HTTP `Range` (parse bằng `parseRangeHeader()`), trả `206 Partial Content`
    + `Accept-Ranges: bytes` + `Content-Range`; range không hợp lệ → `416`.
  - Nếu upstream bỏ qua Range, server tự cắt đúng số byte (`206`) để player vẫn seek được.
  - `Content-Disposition: inline` qua `buildInlineDisposition()`.
  - Giới hạn tối đa 4 stream đồng thời / user (`STREAM_CONCURRENCY_LIMIT`), cleanup trong `state.activeStreams`.
  - Yêu cầu token hợp lệ (401 khi thiếu/sai), áp dụng wait-time token (403 `wait_remaining`).

---

## 3. Bugs đã tìm thấy và sửa trong quá trình nghiên cứu

1. **Controls bị "bật lại" ngay sau khi tap để ẩn (mobile/hybrid)**
   - `modal.addEventListener('mousemove', showControls)` bị trình duyệt kích hoạt bởi
     *synthetic mousemove* ngay sau một touch tap → controls hiện lại ngay sau khi vừa ẩn.
   - `controls.addEventListener('mouseleave', ...)` gọi `showControls()` khi việc ẩn controls
     làm con trỏ chuột "rời khỏi" phần tử điều khiển → cũng bật lại controls.
   - **Sửa** (`public/app.js`, trong `initVideoPlayer()`):
     - Bỏ listener `mousemove`; chỉ dùng `pointermove` (đã có `onPointerMove` lọc `pointerType === 'touch'`).
     - `mouseenter`/`mouseleave` bỏ qua khi `vpPointerType === 'touch'`.
     - `mouseleave` không gọi `showControls()` khi modal đang ở trạng thái `controls-hidden`.

---

## 4. Kiểm thử

### 4.1. Backend stream — `tests/test-video-stream.js`

```
node tests/test-video-stream.js
```

Kết quả: **16/16 checks passed** (HEAD metadata, GET đầy đủ, Range `bytes=0-99`,
`bytes=1000-`, suffix `bytes=-200`, Safari `bytes=0-1`, `416`, fallback khi upstream bỏ qua Range,
`415` cho non-media, `401` token sai, `403` wait-time, `404` file lạ, cleanup `activeStreams`).

### 4.2. UI player trong Chrome headless — `.tmp-player-research/browser-test.js`

```
node .tmp-player-research/browser-test.js
```

Kết quả: **70/70 checks passed**, không có exception / `console.error`.
Các nhóm test: mở modal & metadata, seek bar hover tooltip & click seek, bàn phím (Space, ←/→,
J/L, ↑/↓, M, </>, 0–9, Home, ?, Esc), settings popover (7 mức speed, loop, Esc), toggle thời gian
elapsed/remaining, volume slider, nút ±10s, fullscreen (API stub), persistence qua localStorage,
error overlay + retry/download, touch gesture (single tap ẩn/hiện, double-tap ±10s),
mobile layout 390×844, console errors.

Screenshots: `.tmp-player-research/shots/` (`01-playing-desktop.png`,
`02-shortcuts-desktop.png`, `03-settings-desktop.png`, `04-fullscreen-desktop.png`,
`05-error-desktop.png`, `06-playing-mobile.png`).

> Lưu ý: test UI dùng server tĩnh `.tmp-player-research/serve.js` (phục vụ `public/` +
> `sample.mp4`), nên nó kiểm tra đúng code cuối cùng đang có trong `public/`.
> `sample.mp4` là video test pattern 12s.

---

## 5. Hạn chế hiện tại & hướng mở rộng

- Chưa có preview thumbnail khi hover seek bar (các player lớn dùng sprite hoặc video preview) —
  cần server trích frame, ngoài phạm vi yêu cầu.
- Chưa hỗ trợ phụ đề (WebVTT) / chapters / HLS-DASH; file `.mp4`/`.webm` phát trực tiếp là chính.
  Khi cần HLS/DASH có thể tham khảo hls.js (17k★) / Shaka Player (8.3k★) đã khảo sát ở trên.
- `public/app.js` hiện gom player trong cùng file (~1.400 dòng cho player); có thể tách thành
  `public/player.js` nếu muốn giảm bundle.
- Bảng phím tắt hiện là tiếng Anh, đồng bộ với ngôn ngữ của toàn bộ UI hiện tại.
