# Lock In | Photo Booth

A commercial-grade photo booth that runs entirely in the browser. It brings the pacing of a Korean 4-cut kiosk to any webcam: guided framing, a timed six-shot session, and a printable strip in two looks, the signature **Classic** frames or a warm silver-gelatin **Vintage** grade. Every shot also records a short clip, so each guest gets a **moving strip** too, delivered to their phone through a QR code.

**Live:** https://seanyooo.github.io/photosynthesisbooth/

![JavaScript](https://img.shields.io/badge/JavaScript-vanilla-F7DF1E?logo=javascript&logoColor=black)
![HTML5](https://img.shields.io/badge/HTML5-Canvas-E34F26?logo=html5&logoColor=white)
![CSS3](https://img.shields.io/badge/CSS3-no%20framework-1572B6?logo=css3&logoColor=white)
![MediaRecorder](https://img.shields.io/badge/MediaRecorder-%2B%20captureStream-005c30)
![Web Audio](https://img.shields.io/badge/Web%20Audio-synthesized-005c30)
![Cloudinary](https://img.shields.io/badge/Cloudinary-video%20hosting-3448C5?logo=cloudinary&logoColor=white)
![GitHub Pages](https://img.shields.io/badge/GitHub%20Pages-static-222222?logo=github&logoColor=white)

<!-- DEMO GIF: add docs/demo.gif, then replace this comment with:
![Booth demo](docs/demo.gif) -->

<!-- STRIP PREVIEW: add docs/strips.png (Classic + Vintage side by side), then replace this comment with:
![Classic and Vintage strips](docs/strips.png) -->

> Zero build step, zero framework, zero app server. One `index.html`, one `style.css`, one `app.js`.

---

## Highlights

### Studio-grade capture choreography
- **Camera stage:** the live mirrored preview opens behind a shutter-curtain reveal on the first real frame, so the camera never flashes black. A **crop guide** marks exactly the region that lands in a strip slot.
- **Shot rhythm:** each shot runs *Get ready* (1.5 s), a countdown ring, then the shutter, a white flash and a **0.8 s freeze-frame** review. Six shot pips track progress, and the guest keeps their best 4.
- **Synthesized sound:** countdown ticks (higher pitch for the last 3 s) and a two-blade mechanical shutter are generated live with the **Web Audio API**. There are no audio files, and a mute toggle is remembered per device.
- **Quick controls:** a 3 s / 5 s / 10 s countdown toggle.

### Two looks: Classic and Vintage
- **Classic:** 30 custom-illustrated frames. Each frame is a base layer under the photos and an optional overlay drawn over them (for example, comic *POW!* art that breaks the photo edge).
- **Vintage:** a procedurally drawn matte-black strip with a **warm silver-gelatin grade**. It has ivory highlights, champagne midtones, lifted espresso blacks, a punchy contrast curve, direct-flash vignetting, highlight bloom and film grain that moves in the video.
  - The guest's caption prints on an editorial **Bodoni Moda** center banner, and `<3` becomes a red vector heart.
  - The grade uses only canvas blend modes, so it renders identically in Safari. It's fast enough to grade every frame of the video export.
  - The live viewfinder uses a CSS approximation **numerically fitted** to the export curve, so what guests see matches what they download.

### Moving strips and cross-device QR replay
- Each shot records the **4 seconds before the shutter** alongside the still photo.
- The 4 chosen clips are composited in real time into the selected frame and exported as video.
- The still strip appears **instantly**, while the moving strip renders and uploads alongside it.
- The QR code carries a **short link** (`?r=<id>`, about 70 characters instead of about 170), which makes a sparse code that phones scan immediately. On the phone, the guest gets the native share sheet (**Save Video** to Photos on iOS), or a real file download where sharing isn't available.

---

## Architecture

```mermaid
flowchart LR
    A[getUserMedia<br/>1080p stream] --> B[Live stage<br/>crop guide · grade preview]
    B -->|shutter| C[Still<br/>ImageCapture / canvas]
    B -->|last 4 s| D[Clip<br/>MediaRecorder]
    C --> E[Pick 4]
    D --> E
    E --> F{Style}
    F -->|Classic| G[Frame picker<br/>WebP thumbs]
    F -->|Vintage| H[Procedural frame<br/>+ gradeVintage]
    G --> I[Canvas compositor<br/>1600×4800]
    H --> I
    I --> J[PNG strip<br/>toBlob download]
    I --> K[Real-time video render<br/>captureStream + MediaRecorder]
    K --> L[Cloudinary<br/>unsigned upload]
    L --> M[QR ?r=id]
    M --> N[Phone replay page<br/>share sheet / download]
```

| Stage | How it works |
|---|---|
| **Capture** | `getUserMedia` (ideal 1920×1080). Stills use `ImageCapture.takePhoto()` with a canvas fallback. Clips use a `MediaRecorder` scheduled to start 4 s before the shutter. Recorded chunks are never trimmed, because trimming drops the container header. |
| **Compositing** | One shared geometry source (`getSlotRects`) feeds the still export, the frame previews and the video renderer. Layer order is always **base → photos → overlay**. |
| **Frame loading** | The frame grid loads about 1.4 MB of 400×1200 WebP thumbnails. A full 1600×4800 PNG loads only for the frame the guest picks, and only the last two decoded full-size frames are kept in memory. |
| **Video export** | Clip playback runs on a master clock. Persistent per-slot canvases are drawn on every animation frame, captured with `canvas.captureStream()` and recorded to MP4 (H.264) or WebM, whichever the browser supports. |
| **Persistence** | There is no app server. The finished video goes to Cloudinary through an **unsigned upload preset**, with a 60 s timeout, one automatic retry and a manual *Retry upload* button. Delivery URLs are rebuilt from the Cloudinary `public_id`. |
| **Sessions** | *New session* resets in place with the camera kept warm. A session token cancels any in-flight render or upload, and every object URL, recorder and canvas is released. |

---

## Built with agentic workflows

Lock In was designed by a person and engineered with an AI pair. The product vision, brand identity and frame art are human-made. Implementation and iteration ran through **agentic workflows in Claude Code**, with the human keeping every architectural and product decision.

- **Audit before editing.** Every iteration started with a full read of the codebase and a written plan. Real bugs surfaced this way, for example clips corrupted by chunk trimming, a SAVE VIDEO button wired to an undefined variable, and replay renders cut short by counting animation frames.
- **Human in the loop.** Product questions went back to the owner as explicit choices rather than assumptions: a 6-shot burst keeping 4, the default countdown, in-place session resets, whether Vintage skips the frame picker.
- **Specialized design skills.** The `/impeccable` design skill drove UI and UX refinement inside the existing visual identity, covering hierarchy, motion, focus states, contrast and edge states, without replacing the brand.
- **Verified, not assumed.** Changes were checked by driving the real app in headless Chrome with a fake camera: back-to-back sessions, clip durations, a stable panel height, QR payload length, failed-upload recovery and a mid-render reset. The Vintage live preview was **fitted numerically** to the export grade on a grey ramp rather than tuned by eye.

---

## Getting started

### Run locally
It's a static site, so there's nothing to install or build. Serve the folder:

```bash
git clone https://github.com/SeanYooo/photosynthesisbooth.git
cd photosynthesisbooth
python3 -m http.server 8000   # or: npx serve .
```

Open http://localhost:8000. Camera access needs `localhost` or HTTPS; opening `index.html` from disk (`file://`) won't work.

The only check is a syntax check: `node --check app.js`.

### Configuration
There are no environment variables. Cloudinary settings are read from `window` globals in an optional, gitignored `config.js`, and `app.js` falls back to built-in defaults when it's missing:

```js
// config.js
window.CLOUDINARY_CLOUD_NAME = 'your-cloud-name';
window.CLOUDINARY_UPLOAD_PRESET = 'your-unsigned-preset';
```

To use your own Cloudinary account, create an **unsigned** upload preset that accepts video. The QR code always points to the deployed site (`PUBLIC_BOOTH_URL` in `app.js`), because a phone can't reach `localhost`. If you fork the project, update that constant.

### Deploy
Deploying is a push to `main`: the site is served by **GitHub Pages** from the repository root. Bump the `?v=` query on `style.css` and `app.js` in `index.html` when you ship changes, so browsers don't serve cached copies.

### Adding a Classic frame
Add `{ name: "Your Frame" }` to `FRAMES` in `app.js`. The filename slug is derived automatically, so `Your Frame` becomes `your-frame`. Then add:
- `frames/your-frame-base.png` (1600×4800, required)
- `frames/your-frame-overlay.png` (optional)
- matching 400×1200 previews in `frames/thumbs/`

---

## Project structure

```
index.html          screens (home, stage, selection, frames, result, phone replay)
style.css           brand styles, stage overlays, Vintage live preview, responsive layouts
app.js              capture, compositing, Vintage grade, video export, upload, QR, sessions
config.js           optional, gitignored Cloudinary settings
assets/             logo, background pattern, fonts/ (self-hosted Bodoni Moda)
frames/             30 frames: <slug>-base.png, optional <slug>-overlay.png
frames/thumbs/      400×1200 WebP previews used by the frame picker
```

## License

MIT.
