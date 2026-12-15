# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

**PHOTOSYNTHESIS photo booth**: zero-backend, client-side webcam photo booth. Capture a 6-shot burst, pick 4, choose a frame, download a printable strip. Pure static site — `index.html` + `style.css` + `app.js`, no framework, no build step, no `package.json`. Live at `https://seanyooo.github.io/photosynthesisbooth/`.

## Run / verify

```bash
# run locally (camera needs localhost or HTTPS; never file://)
npx serve .                # or python3 -m http.server 8000
# then open http://localhost:8000/ (or :3000)

node --check app.js        # syntax check — the only "test" there is
```

No lint, no test suite, no CI. To confirm an app.js change in the real app: serve locally and walk the flow (Initiate → camera → burst → select → frame → download); camera cannot be verified headlessly.

## Architecture — the parts that span files

Flow: `beginSetup()` (camera; opens the live `booth` stage behind a shutter curtain — there is no separate ready screen) → burst in `startBtn.onclick` → `setupSelection()` (pick 4) → `confirmPhotosBtn.onclick` (frame grid) → `generateFinal()` (export). Screens in `index.html` are `.screen` divs toggled by `showScreen()` in `app.js:99`.

**Frame naming is the key invariant.** `FRAMES` in `app.js:40` is the single source of truth. A frame's files are derived by `slugify()` (lowercase, non-alphanumeric runs → single hyphen) from its `name`, or from an explicit `slug` field: `frames/<slug>-base.png` (required) + `frames/<slug>-overlay.png` (optional). 30 frames / 54 full PNGs on disk. To add a frame: add an entry to `FRAMES`, drop the 1600×4800 PNGs, and regenerate its `frames/thumbs/` previews.

**`SLOT` (`app.js:22`)** pins export geometry: `canvasWidth 1600 × canvasHeight 4800`, `photoWidth 1350 × photoHeight 1007`, `startY 510`, `gap 35`. The 54 full PNGs are now exactly 1600×4800 to match — the exporter never uses more than this. `drawToCanvas()` stretches whatever image it gets to the target canvas size, so templates must be measured against `SLOT`; differently-sized templates need `SLOT` re-measured.

**Layer order everywhere is: base → photos → overlay.** The overlay sits *on top of* the photo slots (e.g. Kapow's POW!/ZAP art). `generateFinal()` renders at full 1600×4800; `drawToCanvas()` is shared by the final export. This order once got inverted in the preview — don't reintroduce that.

**Thumbnails carry the loading performance.** `frames/thumbs/<slug>.webp` (400×1200 base) and `<slug>-overlay.webp` (24 of 30) exist so the frame grid preview downloads ~1.3 MB instead of the full 75 MB of PNGs. `getFrameThumb()` (`app.js:225`) loads them as a `{base, overlay}` pair; the grid draws base → user's 4 photos → overlay thumb. The full-size `getFrameAssets()` loads a frame's PNGs **only when the user picks it** (finalize). Dead code: `preloadAllFrames()` is no longer called — don't re-add eager preloading.

**Capture.** `getUserMedia({width:1920,height:1080})` → `video.videoWidth × video.videoHeight` (16:9 in practice; 640×480 fallback). At the shutter, `showFreezeFrame()` paints the mirrored camera frame into `#freezeFrame` and `capturePhotoSource()` saves that same canvas as the still (JPEG), so the photo, the freeze-frame and the replay clip are all mirrored like the preview. `ImageCapture.takePhoto()` is deliberately not used: it returns an un-mirrored image (Chrome strips came out flipped vs. the replay), can lag the shutter, and may not match the preview's aspect. Export uses `toBlob()` → `URL.createObjectURL` for the download link. `startNewSession()` revokes those object URLs and reloads.

**Capture rhythm.** Per shot: `GET_READY_MS` cue → `runCountdown()` (rAF ring + ticks, `countdownSeconds` from the 3/5/10 toggle, default 5, saved in localStorage) → freeze-frame + flash + synthesised shutter (`boothAudio`, mute toggle) → `FREEZE_FRAME_MS`. The crop guide (`updateCropGuide()`) marks the region center-cropped into a `SLOT` photo slot.

**Replay (moving strip) + QR.** The recorder is scheduled to start `VIDEO_BUFFER_SECONDS` before the shutter (during the get-ready pause for short countdowns) — never trim recorded chunks (dropping chunk 0 loses the container header and corrupts the clip). `generateFinal()` shows the still on `resultScreen` immediately, then `processReplayStrip()` (not awaited) composites the clips in real time (`generateReplayStrip`, wall-clock loop) while SAVE VIDEO shows "PREPARING VIDEO". **Nothing uploads without consent:** the result screen's share panel asks first (`setUploadConsent()`); `maybeStartUpload()` waits for a yes + the replay settling (`replayRenderSettled`) + the JPEG copy of the strip (`stripPhotoSettled`). `uploadShares()` then uploads the photo (`image/upload`) and video (`video/upload`) to Cloudinary (unsigned preset, `config.js` / fallbacks in `app.js`) in parallel, 60s timeout + one auto-retry; whichever succeeded is kept in `uploaded`, RETRY UPLOAD sends only the rest. The QR (`showShareQR()`) encodes the short production URL `?r=<video public_id>&p=<photo public_id>` (either may be absent; error correction M); `?replay=<full url>` is still accepted. On a phone, `initMobileReplayOnLoad()` → `setupMobileReplayView(videoUrl, photoUrl)` shows both side by side with SAVE PHOTO / SAVE VIDEO (`setupSaveButton()`: Web Share on touch devices, else Cloudinary `fl_attachment`). Only files in this booth's own Cloudinary account are shown (`trustedMediaUrl()`). `replay.html` just forwards old QR links to `index.html`.

**Result screen (event behaviour).** `resultIdle` resets the session after `RESULT_IDLE_SECONDS` with no pointer/key input (the last `RESULT_RESET_WARNING_SECONDS` show a banner with STAY; the clock holds while `uploading`). PRINT STRIP (`printStrip()`) fills `#printSheet` with two copies of the strip; the `@media print` rules in `style.css` lay them out 2-up on a 4×6in page. Picks on the selection screen are numbered in tap order (= strip order, `data-order`). The frame picker preselects `DEFAULT_FRAME` (`default: true` in `FRAMES`, else the first), names it in a warning for the last `FRAME_TIMER_WARNING_SECONDS`, and a tap tops the timer up to `FRAME_TAP_MIN_SECONDS`. On the live stage, `SHUTTER_KEYS` (Space, Enter, clicker PageUp/PageDown/arrows) press START unless focus is in a text field, a segmented control, or a button (for Space/Enter).

**Booth styles (Classic / Vintage).** `boothTheme` toggles `body.theme-vintage`; every NEW SESSION resets to Classic and clears the caption. Classic = the PNG frames, unchanged. Vintage = `VINTAGE_FRAME` (`vintage: true`, not in `FRAMES`): `getFrameAssets()` returns a procedurally drawn matte-black base (`getVintageAssets()`: Bodoni Moda caption banner between shots 2–3, vector red heart for ♥/<3, date stamp; font self-hosted in `assets/fonts/`). Slot rects for both styles come from `getSlotRects(frame)` — use it, don't recompute from `SLOT`. `gradeVintage(canvas, seed)` is the warm silver-gelatin grade (blend modes only, no `ctx.filter`, so Safari matches); it's applied per slot in `drawToCanvas()` and per frame in `generateReplayStrip()`. The live viewfinder approximates it with `--vintage-grade` (fitted to `gradeVintage` on a grey ramp) + the `.vintage-fx` blend layers — retune both together. Vintage skips the frame picker (photo pick → result).

**Sessions.** NEW SESSION calls `resetSession()` (no reload): bumps `sessionToken` so in-flight burst/render/upload bail out, aborts the upload, stops recorders, revokes object URLs, frees canvases, resets every screen; the camera stream stays warm and `openStage()` returns to the live stage. Full-size frame PNGs are cached LRU (`FULL_FRAME_CACHE_LIMIT` = 2) because each decodes to ~30 MB.
