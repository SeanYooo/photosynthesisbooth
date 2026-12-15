/**
 * PHOTOSYNTHESIS Photo Booth
 *
 * Frame assets are loaded automatically from /frames/ on startup — no
 * manual upload step. Each frame in FRAMES needs a "base" PNG (drawn under
 * the photos) and optionally an "overlay" PNG (drawn on top).
 *
 * Filenames are derived from the frame's `name` (or an explicit `slug`,
 * see getFrameSlug below):
 *   frames/<slug>-base.png
 *   frames/<slug>-overlay.png   (optional — silently skipped if missing)
 *
 * "assets/booth-logo.png" and "assets/bg-pattern.png" are referenced
 * directly in index.html / style.css and don't go through this pipeline.
 *
 * Photo slot geometry (SLOT) is expressed relative to a 1600x4800 canvas,
 * i.e. a 4-photo strip printed at 1600px wide. It was measured against the
 * frame template PNGs, so if you swap in differently-sized templates you'll
 * need to re-measure these numbers.
 */

const SLOT = {
    canvasWidth: 1600,
    canvasHeight: 4800,
    photoWidth: 1350,
    photoHeight: 1007,
    startY: 510,
    gap: 35,
};

// Live Motion Replay constants
const COUNTDOWN_OPTIONS = [3, 5, 10];
const DEFAULT_COUNTDOWN_SECONDS = 5;
const GET_READY_MS = 1500; // "Get ready · Snap N" pause before each countdown
const FREEZE_FRAME_MS = 800; // review of the shot just taken
const VIDEO_BUFFER_SECONDS = 4;
const VIDEO_FPS = 30;
const REPLAY_DURATION_SECONDS = 4;

// Video MIME type preference: MP4 (H.264) for iOS Safari, fallback to WebM.
// Guarded so browsers without MediaRecorder still get the still-photo booth.
const HAS_RECORDER = typeof MediaRecorder !== 'undefined';
const VIDEO_MIME = (() => {
    if (!HAS_RECORDER) return '';
    const candidates = ['video/mp4;codecs=avc1.42E01E', 'video/webm;codecs=vp9', 'video/webm'];
    return candidates.find((t) => MediaRecorder.isTypeSupported(t)) || '';
})();
const VIDEO_EXT = VIDEO_MIME.startsWith('video/mp4') ? 'mp4' : 'webm';
const UPLOAD_TIMEOUT_MS = 60000;
const PUBLIC_BOOTH_URL = 'https://seanyooo.github.io/photosynthesisbooth/';
const BOOTH_URL = window.location.protocol.startsWith('http')
    ? `${window.location.origin}${window.location.pathname}`
    : PUBLIC_BOOTH_URL;
// Cloudinary public IDs are what the short QR link (?r=<id>) carries
const PUBLIC_ID_PATTERN = /^[A-Za-z0-9_\-]+(\/[A-Za-z0-9_\-]+)*$/;

// Cloudinary config (fallback defaults; overridden by config.js if present)
// These are defined as constants but the actual values used at runtime come from
// window.CLOUDINARY_CLOUD_NAME / window.CLOUDINARY_UPLOAD_PRESET (set by config.js)
// with fallback to these defaults for GitHub Pages
const CLOUDINARY_CLOUD_NAME = 'bhgpuo3w';
const CLOUDINARY_UPLOAD_PRESET = 'photosynthesisbooth';

const FRAME_ASSET_DIR = "frames/";
const FRAME_THUMB_DIR = "frames/thumbs/";

// Single source of truth for frames: name. The base/overlay PNGs
// are resolved automatically from `name` (see getFrameSlug) — add a new
// frame by adding an entry here and dropping matching PNGs into /frames/,
// no other wiring required. Set an explicit `slug` only if you need the
// filename to differ from the auto-generated one (e.g. to avoid a
// collision, or to keep an existing filename when renaming a frame).
// Set `overlay: false` when a frame has no overlay PNG, so it isn't requested.
const FRAMES = [
    { name: "Lucky Green" },
    { name: "Midnight Sky", overlay: false },
    { name: "Cloud Dancer", overlay: false },
    { name: "Pacific Breeze", overlay: false },
    { name: "Kanibalismo II" },
    { name: "Eternal Sunshine" },
    { name: "Urban Steel" },
    { name: "Pastel Pony" },
    { name: "Dream Atlas" },
    { name: "Static & Stars" },
    { name: "Neon Summer", overlay: false },
    { name: "IVOS" },
    { name: "Chrome Forever" },
    { name: "Stay Grounded", overlay: false },
    { name: "Lost & Found Season" },
    { name: "Citrus Punch" },
    { name: "Midnight Sun" },
    { name: "Quick & Cute" },
    { name: "Rose Static" },
    { name: "Alaala" },
    { name: "Saan?" },
    { name: "Kapow!" },
    { name: "STEMAZING" },
    { name: "Humanista" },
    { name: "Kapitalista" },
    { name: "Snorkle" },
    { name: "Y2K Wallpaper" },
    { name: "Stars" },
    { name: "Bleed Crimson", overlay: false },
    { name: "Luxe Velvet" },
];

const PHOTOS_PER_SESSION = 6;
const PHOTOS_TO_KEEP = 4;
const FRAME_SELECTION_SECONDS = 60;

let capturedPhotos = []; // Array of { still: url, video: blob|null }
let selectedPhotoIndices = [];
let selectedFrame = null;
let cameraStream = null;
let frameSelectionInterval = null;
let createdObjectUrls = [];

// Live Motion Replay state
let mediaRecorder = null;
let videoChunks = [];
let countdownCancel = null;
let recordStartTimer = null;
let sessionRunning = false;
let finalizing = false;
// Bumped by resetSession(); long-running async work (burst, replay render,
// upload) checks it and bails out if a new session has started.
let sessionToken = 0;
let uploadController = null;

// Replay state for mobile view
let replayVideoBlob = null;
let replayCloudinaryUrl = null;

// Frame preview thumbs, keyed by thumb path -> { base, overlay } (small; kept).
const frameAssetCache = new Map();
// Full-size 1600x4800 frame PNGs decode to ~30 MB each, so only the most
// recently used frames are kept — back-to-back sessions must not accumulate them.
const fullFrameCache = new Map();
const FULL_FRAME_CACHE_LIMIT = 2;

const video = document.getElementById("video");
const canvas = document.getElementById("canvas");
const captureCanvas = document.createElement("canvas");
const captureCtx = captureCanvas.getContext("2d");

if (window.location.protocol === "file:") {
    console.warn("Opening index.html directly from disk is not supported for camera-based features.");
    document.getElementById("localFileWarning").hidden = false;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** localStorage that never throws (Safari private mode, blocked storage). */
const prefs = {
    get(key, fallback) {
        try {
            const v = localStorage.getItem(`lockin.${key}`);
            return v === null ? fallback : v;
        } catch (_) {
            return fallback;
        }
    },
    set(key, value) {
        try { localStorage.setItem(`lockin.${key}`, String(value)); } catch (_) { /* ignore */ }
    },
};

let countdownSeconds = (() => {
    const v = Number(prefs.get("countdown", DEFAULT_COUNTDOWN_SECONDS));
    return COUNTDOWN_OPTIONS.includes(v) ? v : DEFAULT_COUNTDOWN_SECONDS;
})();

/**
 * Synthesised booth sounds (no audio files): countdown ticks and a
 * two-blade mechanical shutter. Unlocked on the first user gesture.
 */
const boothAudio = (() => {
    let ctx = null;
    let noise = null;
    let muted = prefs.get("muted", "0") === "1";

    function ensure() {
        if (!ctx) {
            const AC = window.AudioContext || window.webkitAudioContext;
            if (!AC) return null;
            ctx = new AC();
            noise = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.2), ctx.sampleRate);
            const data = noise.getChannelData(0);
            for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
        }
        if (ctx.state === "suspended") ctx.resume().catch(() => {});
        return ctx;
    }

    function blip(freq, duration, level) {
        const c = ensure();
        if (!c || muted) return;
        const t = c.currentTime;
        const osc = c.createOscillator();
        const gain = c.createGain();
        osc.type = "sine";
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.exponentialRampToValueAtTime(level, t + 0.004);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);
        osc.connect(gain).connect(c.destination);
        osc.start(t);
        osc.stop(t + duration + 0.02);
    }

    function click(at, level, freq) {
        const src = ctx.createBufferSource();
        src.buffer = noise;
        const band = ctx.createBiquadFilter();
        band.type = "bandpass";
        band.frequency.value = freq;
        band.Q.value = 0.9;
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(level, at);
        gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.045);
        src.connect(band).connect(gain).connect(ctx.destination);
        src.start(at);
        src.stop(at + 0.06);
    }

    return {
        unlock: ensure,
        get muted() { return muted; },
        setMuted(value) {
            muted = value;
            prefs.set("muted", value ? "1" : "0");
        },
        tick(isFinal) {
            blip(isFinal ? 1320 : 880, isFinal ? 0.12 : 0.07, isFinal ? 0.22 : 0.12);
        },
        shutter() {
            const c = ensure();
            if (!c || muted) return;
            const t = c.currentTime + 0.005;
            click(t, 0.9, 3200); // first curtain
            click(t + 0.075, 0.6, 2200); // second curtain
            // low body thump
            const osc = c.createOscillator();
            const gain = c.createGain();
            osc.frequency.setValueAtTime(160, t);
            osc.frequency.exponentialRampToValueAtTime(60, t + 0.08);
            gain.gain.setValueAtTime(0.25, t);
            gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.09);
            osc.connect(gain).connect(c.destination);
            osc.start(t);
            osc.stop(t + 0.1);
        },
    };
})();

/**
 * Same Cloudinary video, delivered with Content-Disposition: attachment so
 * opening it downloads a real file named photosynthesis-replay.mp4. Non-Cloudinary
 * URLs are returned unchanged.
 */
function cloudinaryAttachmentUrl(url) {
    if (!/^https:\/\/res\.cloudinary\.com\/[^/]+\/video\/upload\//.test(url)) return url;
    if (url.includes('/video/upload/f_mp4,q_auto/')) {
        return url.replace('/video/upload/f_mp4,q_auto/', '/video/upload/f_mp4,q_auto,fl_attachment:photosynthesis-replay/');
    }
    return url.replace('/video/upload/', '/video/upload/fl_attachment:photosynthesis-replay/');
}

/** Cloudinary delivery URL for a public ID (MP4, auto quality). */
function replayUrlFromPublicId(publicId) {
    const cloudName = window.CLOUDINARY_CLOUD_NAME || CLOUDINARY_CLOUD_NAME;
    return `https://res.cloudinary.com/${cloudName}/video/upload/f_mp4,q_auto/${publicId}.mp4`;
}

/**
 * Returns the URL only if it is a video in this booth's own Cloudinary
 * account, otherwise null. Without this check, anyone could craft a link that
 * plays their own video on this page.
 */
function trustedReplayUrl(value) {
    const cloudName = window.CLOUDINARY_CLOUD_NAME || CLOUDINARY_CLOUD_NAME;
    try {
        const url = new URL(value); // also resolves any ../ before the check
        const isOurs = url.origin === 'https://res.cloudinary.com'
            && url.pathname.startsWith(`/${cloudName}/video/upload/`);
        return isOurs ? url.href : null;
    } catch (_) {
        return null;
    }
}

/**
 * Check for ?replay= query parameter on page load and show mobile replay view.
 * This runs before any other initialization.
 */
(function initMobileReplayOnLoad() {
    const params = new URLSearchParams(window.location.search);
    const shortId = params.get('r');
    if (shortId !== null) {
        showScreen('replayScreen');
        // Invalid IDs fall through to setupMobileReplayView's "broken link" state
        setupMobileReplayView(PUBLIC_ID_PATTERN.test(shortId) ? replayUrlFromPublicId(shortId) : '');
        return;
    }
    const replayUrl = params.get('replay');
    if (replayUrl) {
        // Show the dedicated replay screen
        showScreen('replayScreen');
        setupMobileReplayView(replayUrl); // URLSearchParams already decoded it
        return;
    }
})();

function goToBooth() {
    // Clear replay parameter and reload to start fresh booth session
    window.location.href = BOOTH_URL;
}

function setupMobileReplayView(videoUrl) {
    const replayVideo = document.getElementById('replayVideo');
    const downloadBtn = document.getElementById('downloadReplayBtn');
    const directLink = document.getElementById('replayDirectLink');
    const errorDiv = document.getElementById('replayError');
    const loadingEl = document.getElementById('replayLoading');

    const safeUrl = trustedReplayUrl(videoUrl);
    if (!safeUrl) {
        loadingEl.hidden = true;
        downloadBtn.disabled = true;
        directLink.hidden = true;
        errorDiv.textContent = 'This replay link looks broken. Ask for a new QR code at the booth.';
        errorDiv.hidden = false;
        return;
    }
    videoUrl = safeUrl;

    // Set up video
    replayVideo.src = videoUrl;

    replayVideo.onloadeddata = () => {
        loadingEl.hidden = true;
        replayVideo.play().catch(() => {
            // Autoplay may be blocked, controls are available
            console.log('Autoplay prevented, user can tap play');
        });
    };

    replayVideo.onerror = () => {
        loadingEl.hidden = true;
        errorDiv.textContent = "We couldn't load this video. The link may have expired. Try the raw video link below, or ask for a new QR code.";
        errorDiv.hidden = false;
    };

    // Download. Two mobile-safe paths, both started synchronously inside the
    // tap (mobile browsers block downloads/share sheets that start after an
    // await or that use a blob URL revoked too early):
    //  1. Phones with the Web Share API: share the prefetched file, so iOS
    //     offers "Save Video" (to Photos) and Android offers its save targets.
    //  2. Everywhere else, or if sharing isn't possible: open Cloudinary's
    //     fl_attachment URL, which the server sends as a real file download
    //     (Content-Disposition: attachment) — no blob needed.
    const attachmentUrl = cloudinaryAttachmentUrl(videoUrl);
    const isTouchDevice = window.matchMedia?.('(pointer: coarse)').matches;
    let videoFile = null;
    if (isTouchDevice && navigator.canShare) {
        // Prefetch (~1 MB) so the share sheet can open instantly on tap.
        fetchWithTimeout(videoUrl, {}, UPLOAD_TIMEOUT_MS)
            .then((r) => (r.ok ? r.blob() : null))
            .then((blob) => {
                if (!blob) return;
                const file = new File([blob], 'photosynthesis-replay.mp4', { type: 'video/mp4' });
                if (navigator.canShare({ files: [file] })) videoFile = file;
            })
            .catch(() => { /* fall back to the attachment download */ });
    }

    const resetDownloadBtn = (text, ms) => {
        downloadBtn.textContent = text;
        setTimeout(() => {
            downloadBtn.disabled = false;
            downloadBtn.textContent = 'DOWNLOAD VIDEO';
        }, ms);
    };

    downloadBtn.onclick = () => {
        downloadBtn.disabled = true;
        if (videoFile) {
            navigator.share({ files: [videoFile], title: 'PHOTOSYNTHESIS replay' })
                .then(() => resetDownloadBtn('SAVED!', 2000))
                .catch((err) => {
                    if (err?.name === 'AbortError') {
                        resetDownloadBtn('DOWNLOAD VIDEO', 0); // guest closed the sheet
                    } else {
                        console.warn('Share failed, using direct download', err);
                        triggerDownload(attachmentUrl, 'photosynthesis-replay.mp4');
                        resetDownloadBtn('DOWNLOADING...', 2500);
                    }
                });
            return;
        }
        triggerDownload(attachmentUrl, 'photosynthesis-replay.mp4');
        resetDownloadBtn('DOWNLOADING...', 2500);
    };

    // Direct link fallback
    directLink.href = videoUrl;
}

function showScreen(id) {
    document.querySelectorAll(".screen").forEach((s) => s.classList.remove("active"));
    document.getElementById(id).classList.add("active");
    window.scrollTo(0, 0);

    if (id === "frameSelection") {
        startFrameSelectionTimer();
    }
}

function stopCamera() {
    if (cameraStream) {
        cameraStream.getTracks().forEach((track) => track.stop());
        cameraStream = null;
    }
}

async function capturePhotoSource() {
    const videoTrack = cameraStream?.getVideoTracks?.()[0];

    if (typeof window.ImageCapture !== "undefined" && videoTrack) {
        try {
            const imageCapture = new ImageCapture(videoTrack);
            const blob = await imageCapture.takePhoto();
            const objectUrl = URL.createObjectURL(blob);
            createdObjectUrls.push(objectUrl);
            return objectUrl;
        } catch (err) {
            console.warn("ImageCapture failed, falling back to canvas capture", err);
        }
    }

    if (!video.videoWidth) throw new Error("Camera has no frame to capture");
    captureCanvas.width = video.videoWidth;
    captureCanvas.height = video.videoHeight;
    captureCtx.save();
    captureCtx.translate(captureCanvas.width, 0);
    captureCtx.scale(-1, 1);
    captureCtx.drawImage(video, 0, 0);
    captureCtx.restore();
    // Blob + object URL instead of a multi-MB base64 data URL string
    const blob = await new Promise((resolve) => captureCanvas.toBlob(resolve, "image/jpeg", 0.95));
    if (!blob) return captureCanvas.toDataURL("image/jpeg", 0.95);
    const objectUrl = URL.createObjectURL(blob);
    createdObjectUrls.push(objectUrl);
    return objectUrl;
}

/** Maps getUserMedia failures to a message that names the problem and the fix. */
function describeCameraError(err) {
    const name = err?.name || "";
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
        return {
            title: "Camera needs a secure page",
            body: "Open the booth over HTTPS or from localhost, then try again.",
        };
    }
    if (name === "NotAllowedError" || name === "SecurityError") {
        return {
            title: "Camera access is blocked",
            body: "Allow camera access from the icon in your browser's address bar, then tap Try Again.",
        };
    }
    if (name === "NotFoundError" || name === "OverconstrainedError") {
        return {
            title: "No camera found",
            body: "Plug in or enable a camera, then tap Try Again.",
        };
    }
    if (name === "NotReadableError" || name === "AbortError") {
        return {
            title: "Camera is busy",
            body: "Another app or tab is using the camera. Close it, then tap Try Again.",
        };
    }
    return {
        title: "Couldn't start the camera",
        body: "Check your camera connection and permissions, then tap Try Again.",
    };
}

function showCameraError({ title, body }) {
    document.getElementById("initStatus").hidden = true;
    document.getElementById("cameraErrorTitle").textContent = title;
    document.getElementById("cameraErrorBody").textContent = body;
    document.getElementById("cameraError").hidden = false;
}

function showBoothError(message) {
    const el = document.getElementById("boothError");
    el.textContent = message;
    el.hidden = !message;
}

function startFrameSelectionTimer() {
    let timeLeft = FRAME_SELECTION_SECONDS;
    const timerEl = document.getElementById("frameTimer");
    timerEl.innerText = `${timeLeft}s`;
    timerEl.classList.remove("urgent");

    if (frameSelectionInterval) clearInterval(frameSelectionInterval);
    frameSelectionInterval = setInterval(() => {
        timeLeft--;
        timerEl.innerText = `${timeLeft}s`;
        timerEl.classList.toggle("urgent", timeLeft <= 10);
        if (timeLeft <= 0) {
            clearInterval(frameSelectionInterval);
            frameSelectionInterval = null;
            if (!selectedFrame) selectedFrame = FRAMES[0];
            generateFinal();
        }
    }, 1000);
}

/**
 * Turns a frame name into a filename-safe slug:
 * "Static & Stars" -> "static-stars", "Saan?" -> "saan", "IVOS" -> "ivos".
 */
function slugify(str) {
    return str
        .toLowerCase()
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "") // strip accents
        .replace(/[^a-z0-9]+/g, "-") // non-alphanumeric runs -> single hyphen
        .replace(/^-+|-+$/g, ""); // trim leading/trailing hyphens
}

function getFrameSlug(frame) {
    return frame.slug || slugify(frame.name);
}

/**
 * Loads the base/overlay PNGs for a single frame from /frames/ and caches
 * them by slug. The overlay is optional: if "<slug>-overlay.png" doesn't
 * exist, loadImage() resolves null instead of throwing, so frames without
 * an overlay work with zero extra configuration.
 */
async function loadFrameAssets(frame) {
    const slug = getFrameSlug(frame);
    const basePath = `${FRAME_ASSET_DIR}${slug}-base.png`;
    const overlayPath = `${FRAME_ASSET_DIR}${slug}-overlay.png`;

    const [base, overlay] = await Promise.all([
        loadImage(basePath),
        frame.overlay === false ? null : loadImage(overlayPath),
    ]);

    if (!base) {
        console.warn(
            `Missing frame asset for "${frame.name}". Expected a file at ` +
                `${basePath} — check the filename matches the frame name/slug.`
        );
    }

    const assets = { base, overlay };
    fullFrameCache.set(slug, assets);
    while (fullFrameCache.size > FULL_FRAME_CACHE_LIMIT) {
        fullFrameCache.delete(fullFrameCache.keys().next().value);
    }
    return assets;
}

/** Loads every frame's assets in parallel. Call once on startup. */
function preloadAllFrames() {
    return Promise.all(FRAMES.map(loadFrameAssets));
}

/** Returns the cached { base, overlay } for a frame, loading it first if needed. */
async function getFrameAssets(frame) {
    if (frame?.vintage) return getVintageAssets();
    const slug = getFrameSlug(frame);
    const cached = fullFrameCache.get(slug);
    if (cached) {
        // refresh LRU position
        fullFrameCache.delete(slug);
        fullFrameCache.set(slug, cached);
        return cached;
    }
    return loadFrameAssets(frame);
}

/**
 * Loads the 400x1200 preview thumbnails for a frame (frames/thumbs/<slug>.webp
 * for the base, frames/thumbs/<slug>-overlay.webp for the overlay).
 * Falls back to resizing the full PNGs if the thumbs are missing.
 */
async function getFrameThumb(frame) {
    const slug = getFrameSlug(frame);
    const basePath = `${FRAME_THUMB_DIR}${slug}.webp`;
    const overlayPath = `${FRAME_THUMB_DIR}${slug}-overlay.webp`;
    if (frameAssetCache.has(basePath)) return frameAssetCache.get(basePath);
    let [base, overlay] = await Promise.all([
        loadImage(basePath),
        frame.overlay === false ? null : loadImage(overlayPath),
    ]);
    if (!base) {
        // fallback: build thumbs from the full assets
        const full = await getFrameAssets(frame);
        if (!full.base) return { base: null, overlay: null };
        const c = document.createElement("canvas");
        c.width = 400; c.height = 1200;
        const ctx = c.getContext("2d");
        ctx.fillStyle = "white"; ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(full.base, 0, 0, c.width, c.height);
        base = c;
        overlay = full.overlay ? await loadImage(overlayPath) : null;
    }
    const pair = { base, overlay };
    frameAssetCache.set(basePath, pair);
    return pair;
}

/* ===================================================================
 * Booth styles: Classic (default, PNG frames) and Vintage (procedural
 * matte-black strip + warm silver-gelatin grade). Vintage is applied the
 * same way to the still export and the moving strip, so DOWNLOAD STRIP,
 * SAVE VIDEO and the QR replay all carry the look.
 * =================================================================== */

let boothTheme = "classic";
const VINTAGE_FRAME = { name: "Vintage", slug: "vintage", vintage: true };
const VINTAGE_DEFAULT_CAPTION = "PHOTOSYNTHESIS";
const VINTAGE_CAPTION_MAX = 18;
// Geometry on the 1600x4800 canvas. Photo aspect 1400/1044 ≈ SLOT's
// 1350/1007, so the live crop guide stays accurate in both styles.
const VINTAGE_LAYOUT = { x: 100, w: 1400, h: 1044, top: 100, gap: 36, banner: 260 };
const VINTAGE_COLORS = {
    ink: "#141110",
    paper: "#efe6d4",
    red: "#b3242c",
    champagne: "#9c7a52",
    espresso: "#2b221c",
    ivory: "#f4ead6",
};

/** Photo slot rects for a frame, in pixels of a canvas `width` wide. */
function getSlotRects(frame, width = SLOT.canvasWidth) {
    const scale = width / SLOT.canvasWidth;
    const rects = [];
    if (frame?.vintage) {
        const L = VINTAGE_LAYOUT;
        let y = L.top;
        for (let i = 0; i < PHOTOS_TO_KEEP; i++) {
            rects.push({ x: L.x * scale, y: y * scale, w: L.w * scale, h: L.h * scale });
            y += L.h + (i === 1 ? L.banner : L.gap);
        }
        return rects;
    }
    const pW = SLOT.photoWidth * scale;
    const pH = SLOT.photoHeight * scale;
    for (let i = 0; i < PHOTOS_TO_KEEP; i++) {
        rects.push({
            x: (width - pW) / 2,
            y: SLOT.startY * scale + i * (pH + SLOT.gap * scale),
            w: pW,
            h: pH,
        });
    }
    return rects;
}

/** Caption as printed: trimmed, max length, "<3" -> heart, empty -> booth mark. */
function getStripCaption() {
    const raw = document.getElementById("captionInput").value || "";
    const clean = raw
        .replace(/<3/g, "♥")
        .replace(/[\u0000-\u001f\u007f]/g, "")
        .trim()
        .slice(0, VINTAGE_CAPTION_MAX);
    return clean || VINTAGE_DEFAULT_CAPTION;
}

function setBoothTheme(theme) {
    boothTheme = theme === "vintage" ? "vintage" : "classic";
    const vintage = boothTheme === "vintage";
    document.body.classList.toggle("theme-vintage", vintage);
    document.querySelectorAll(".theme-seg").forEach((b) => {
        b.setAttribute("aria-checked", String(b.dataset.theme === boothTheme));
    });
    const field = document.getElementById("captionField");
    field.inert = !vintage;
    if (vintage) ensureVintageFont();
}

document.querySelectorAll(".theme-seg").forEach((b) => {
    b.addEventListener("click", () => setBoothTheme(b.dataset.theme));
});
document.querySelector(".style-picker .segmented").addEventListener("keydown", (e) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
    e.preventDefault();
    const next = boothTheme === "classic" ? "vintage" : "classic";
    setBoothTheme(next);
    document.querySelector(`.theme-seg[data-theme="${next}"]`).focus();
});
const captionInput = document.getElementById("captionInput");
captionInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") e.currentTarget.blur();
});
// Show "<3" as the heart it will print as, keeping the caret in place
captionInput.addEventListener("input", () => {
    if (!captionInput.value.includes("<3")) return;
    const caret = captionInput.selectionStart;
    const before = captionInput.value.slice(0, caret).split("<3").length - 1;
    captionInput.value = captionInput.value.replace(/<3/g, "♥");
    const pos = Math.max(0, caret - before);
    captionInput.setSelectionRange(pos, pos);
});

let vintageFontReady = null;
function ensureVintageFont() {
    if (!vintageFontReady) {
        vintageFontReady = document.fonts
            ? Promise.race([document.fonts.load('600 120px "Bodoni Moda"'), sleep(3000)]).catch(() => {})
            : Promise.resolve();
    }
    return vintageFontReady;
}

/* ---- Film grain: a few cached noise tiles, cycled for moving grain ---- */
const grainTiles = [];
function getGrainTile(seed = 0) {
    if (!grainTiles.length) {
        for (let t = 0; t < 4; t++) {
            const c = document.createElement("canvas");
            c.width = c.height = 256;
            const g = c.getContext("2d");
            const img = g.createImageData(256, 256);
            for (let i = 0; i < img.data.length; i += 4) {
                // soft, mid-centred grain (two randoms -> gentler distribution)
                const v = 128 + (Math.random() + Math.random() - 1) * 110;
                img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
                img.data[i + 3] = 255;
            }
            g.putImageData(img, 0, 0);
            grainTiles.push(c);
        }
    }
    return grainTiles[Math.abs(seed) % grainTiles.length];
}

const gradeScratch = { full: document.createElement("canvas"), small: document.createElement("canvas") };

/**
 * Warm silver-gelatin grade, applied in place to a canvas (a single photo
 * slot). Built from 2D blend modes only — no ctx.filter — so it renders the
 * same in Safari, and fast enough to run on every frame of the replay.
 *   desaturate -> contrast S-curve -> bloom -> warm tone -> lifted espresso
 *   blacks / ivory highlights -> flash vignette -> film grain
 */
function gradeVintage(target, seed = 0) {
    const w = target.width;
    const h = target.height;
    const ctx = target.getContext("2d");
    const C = VINTAGE_COLORS;
    ctx.save();

    // 1. monochrome
    ctx.globalCompositeOperation = "saturation";
    ctx.fillStyle = "#808080";
    ctx.fillRect(0, 0, w, h);

    // 2. punchy contrast: overlay the image on itself
    const full = gradeScratch.full;
    if (full.width !== w || full.height !== h) { full.width = w; full.height = h; }
    const fctx = full.getContext("2d");
    fctx.globalCompositeOperation = "copy";
    fctx.drawImage(target, 0, 0);
    ctx.globalCompositeOperation = "overlay";
    ctx.globalAlpha = 0.6;
    ctx.drawImage(full, 0, 0);

    // 3. gentle highlight bloom: downscaled (= blurred) copy, screened
    const small = gradeScratch.small;
    const sw = Math.max(1, Math.round(w / 12));
    const sh = Math.max(1, Math.round(h / 12));
    if (small.width !== sw || small.height !== sh) { small.width = sw; small.height = sh; }
    const sctx = small.getContext("2d");
    sctx.globalCompositeOperation = "copy";
    sctx.imageSmoothingQuality = "high";
    sctx.drawImage(target, 0, 0, sw, sh);
    ctx.imageSmoothingQuality = "high";
    ctx.globalCompositeOperation = "screen";
    ctx.globalAlpha = 0.16;
    ctx.drawImage(small, 0, 0, w, h);

    // 4. warm bronze/champagne tone (keeps luminance, adds hue)
    ctx.globalCompositeOperation = "color";
    ctx.globalAlpha = 0.5;
    ctx.fillStyle = C.champagne;
    ctx.fillRect(0, 0, w, h);

    // 5. lifted espresso blacks + creamy ivory highlights
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "lighten";
    ctx.fillStyle = C.espresso;
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = "darken";
    ctx.fillStyle = C.ivory;
    ctx.fillRect(0, 0, w, h);

    // 6. direct-flash falloff
    const vignette = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.3, w / 2, h / 2, Math.hypot(w, h) * 0.55);
    vignette.addColorStop(0, "rgba(255,255,255,1)");
    vignette.addColorStop(1, "rgba(92,74,58,1)");
    ctx.globalCompositeOperation = "multiply";
    ctx.fillStyle = vignette;
    ctx.fillRect(0, 0, w, h);

    // 7. fine film grain
    const tile = getGrainTile(seed);
    const pattern = ctx.createPattern(tile, "repeat");
    ctx.globalCompositeOperation = "overlay";
    ctx.globalAlpha = 0.14;
    ctx.translate((seed * 97) % 256, (seed * 53) % 256);
    ctx.fillStyle = pattern;
    ctx.fillRect(-256, -256, w + 512, h + 512);

    ctx.restore();
}

/** Draws text with manual tracking (canvas letterSpacing isn't in Safari);
 *  "♥" is drawn as a vector heart in red. Returns nothing; centred at cx. */
function drawTrackedCaption(ctx, text, cx, cy, fontSize, tracking) {
    const heartW = fontSize * 0.78;
    const chars = [...text];
    const widths = chars.map((ch) => (ch === "♥" ? heartW : ctx.measureText(ch).width));
    const total = widths.reduce((a, b) => a + b, 0) + tracking * (chars.length - 1);
    let x = cx - total / 2;
    chars.forEach((ch, i) => {
        if (ch === "♥") {
            drawHeart(ctx, x + heartW / 2, cy - fontSize * 0.07, heartW * 0.98, VINTAGE_COLORS.red);
        } else {
            ctx.fillText(ch, x, cy);
        }
        x += widths[i] + tracking;
    });
    return total;
}

function drawHeart(ctx, cx, cy, size, color) {
    const s = size / 2;
    ctx.save();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(cx, cy + s * 0.82);
    ctx.bezierCurveTo(cx - s * 1.25, cy - s * 0.05, cx - s * 0.62, cy - s * 1.05, cx, cy - s * 0.38);
    ctx.bezierCurveTo(cx + s * 0.62, cy - s * 1.05, cx + s * 1.25, cy - s * 0.05, cx, cy + s * 0.82);
    ctx.fill();
    ctx.restore();
}

let vintageBaseCache = { caption: null, canvas: null };

/**
 * The Vintage strip under the photos: matte-black paper with fine print
 * texture, the editorial caption banner between shots 2 and 3, and a small
 * date stamp in the foot. Cached per caption.
 */
async function getVintageAssets() {
    const caption = getStripCaption();
    if (vintageBaseCache.caption === caption && vintageBaseCache.canvas) {
        return { base: vintageBaseCache.canvas, overlay: null };
    }
    await ensureVintageFont();
    const W = SLOT.canvasWidth;
    const H = SLOT.canvasHeight;
    const C = VINTAGE_COLORS;
    const L = VINTAGE_LAYOUT;
    const c = document.createElement("canvas");
    c.width = W;
    c.height = H;
    const ctx = c.getContext("2d");

    // matte black paper with a faint warm sheen and print texture
    const sheen = ctx.createLinearGradient(0, 0, W, H);
    sheen.addColorStop(0, "#1a1614");
    sheen.addColorStop(0.5, C.ink);
    sheen.addColorStop(1, "#181412");
    ctx.fillStyle = sheen;
    ctx.fillRect(0, 0, W, H);
    ctx.save();
    ctx.globalCompositeOperation = "overlay";
    ctx.globalAlpha = 0.07;
    ctx.fillStyle = ctx.createPattern(getGrainTile(1), "repeat");
    ctx.fillRect(0, 0, W, H);
    ctx.restore();

    // banner between shots 2 and 3
    const bannerTop = L.top + 2 * L.h + L.gap;
    const cy = bannerTop + L.banner / 2;
    ctx.fillStyle = C.paper;
    ctx.textBaseline = "middle";
    let fontSize = 104;
    const tracking = () => fontSize * 0.14;
    const measure = () => {
        ctx.font = `600 ${fontSize}px "Bodoni Moda", Didot, "Bodoni 72", Georgia, serif`;
        return [...caption].reduce((sum, ch) => sum + (ch === "♥" ? fontSize * 0.78 : ctx.measureText(ch).width), 0)
            + tracking() * ([...caption].length - 1);
    };
    const maxText = L.w - 260;
    while (measure() > maxText && fontSize > 48) fontSize -= 4;
    const textW = drawTrackedCaption(ctx, caption, W / 2, cy + fontSize * 0.04, fontSize, tracking());

    // hairline rules flanking the caption
    ctx.strokeStyle = "rgba(239, 230, 212, 0.55)";
    ctx.lineWidth = 3;
    const gapToText = 44;
    const left = L.x + 10;
    const right = W - L.x - 10;
    const textLeft = W / 2 - textW / 2 - gapToText;
    const textRight = W / 2 + textW / 2 + gapToText;
    if (textLeft - left > 40) {
        ctx.beginPath();
        ctx.moveTo(left, cy);
        ctx.lineTo(textLeft, cy);
        ctx.moveTo(textRight, cy);
        ctx.lineTo(right, cy);
        ctx.stroke();
    }

    // date stamp in the foot, like a booth print
    const footTop = L.top + 4 * L.h + 2 * L.gap + L.banner;
    const months = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
    const d = new Date();
    const stamp = `${String(d.getDate()).padStart(2, "0")} ${months[d.getMonth()]} ${d.getFullYear()}`;
    ctx.font = `500 46px "Bodoni Moda", Didot, Georgia, serif`;
    ctx.fillStyle = "rgba(239, 230, 212, 0.66)";
    drawTrackedCaption(ctx, stamp, W / 2, footTop + (H - footTop) / 2, 46, 12);

    vintageBaseCache = { caption, canvas: c };
    return { base: c, overlay: null };
}

/** Cover-crops a source (image/video/canvas) into a w x h canvas. */
function coverInto(ctx, src, srcW, srcH, w, h, mirror = false) {
    const slotAspect = w / h;
    let sx, sy, sw, sh;
    if (srcW / srcH > slotAspect) {
        sh = srcH; sw = sh * slotAspect; sx = (srcW - sw) / 2; sy = 0;
    } else {
        sw = srcW; sh = sw / slotAspect; sx = 0; sy = (srcH - sh) / 2;
    }
    ctx.save();
    if (mirror) {
        ctx.translate(w, 0);
        ctx.scale(-1, 1);
    }
    ctx.drawImage(src, sx, sy, sw, sh, 0, 0, w, h);
    ctx.restore();
}

/**
 * Kicks off the booth: request camera access, then open the camera stage.
 * The stage shows immediately with the shutter curtain closed; the curtain
 * parts on the first real frame, so there is no black flash or layout shift.
 * Triggered by a user gesture (getUserMedia + AudioContext both need one).
 */
async function beginSetup() {
    boothAudio.unlock();
    document.getElementById("initStatus").hidden = false;
    document.getElementById("cameraError").hidden = true;
    const curtain = document.getElementById("curtain");
    const startBtn = document.getElementById("startBtn");

    if (isCameraLive()) {
        openStage();
        return;
    }

    curtain.classList.remove("open");
    startBtn.disabled = true;
    setStageCue("");
    showScreen("booth");
    stopCamera();

    try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error("getUserMedia unavailable");
        cameraStream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: {
                width: { ideal: 1920 },
                height: { ideal: 1080 },
                aspectRatio: { ideal: 16 / 9 },
                frameRate: { ideal: 30 },
                facingMode: "user",
            },
        });
        video.srcObject = cameraStream;
        await Promise.race([
            new Promise((resolve) => {
                if (video.readyState >= 2) return resolve();
                video.addEventListener("loadeddata", resolve, { once: true });
            }),
            sleep(4000),
        ]);
        await video.play().catch(() => {});
        cameraStream.getVideoTracks()[0]?.addEventListener("ended", () => {
            if (sessionRunning) showBoothError("The camera disconnected. Reconnect it, then tap New Session.");
        });
        openStage();
    } catch (err) {
        console.error("Setup error", err);
        stopCamera();
        showCameraError(describeCameraError(err));
        showScreen("initScreen");
    }
}

function isCameraLive() {
    const track = cameraStream?.getVideoTracks?.()[0];
    return !!track && track.readyState === "live";
}

/** Shows the live stage in its idle/ready state. */
function openStage() {
    showScreen("booth");
    updateCropGuide();
    // next frame so the curtain transition runs after the screen is laid out
    requestAnimationFrame(() => document.getElementById("curtain").classList.add("open"));
    resetBoothPanel();
    document.getElementById("startBtn").disabled = false;
    setStageCue("Center yourself in the frame");
}

function resetBoothPanel() {
    const timerEl = document.getElementById("timer");
    timerEl.classList.remove("timer-success", "tick");
    timerEl.textContent = String(countdownSeconds);
    setRing(1);
    document.getElementById("label").textContent = "READY";
    renderPips(-1);
    showBoothError("");
    const startBtn = document.getElementById("startBtn");
    startBtn.textContent = "START SESSION";
    document.getElementById("stage").classList.remove("booth-running");
    setQuickControlsDisabled(false);
}

function setStageCue(text) {
    const cue = document.getElementById("stageCue");
    cue.hidden = !text;
    if (text && cue.textContent !== text) {
        cue.textContent = text;
        // restart the entrance so each new cue reads as a new beat
        cue.style.animation = "none";
        void cue.offsetWidth;
        cue.style.animation = "";
    }
}

/** Pips: index < current are done, current is active. -1 = idle. */
function renderPips(current) {
    const wrap = document.getElementById("shotPips");
    if (wrap.children.length !== PHOTOS_PER_SESSION) {
        wrap.innerHTML = "";
        for (let i = 0; i < PHOTOS_PER_SESSION; i++) wrap.appendChild(document.createElement("span"));
    }
    [...wrap.children].forEach((pip, i) => {
        pip.classList.toggle("done", i < current || (current === -2));
        pip.classList.toggle("current", i === current);
    });
}

const RING_CIRCUMFERENCE = 2 * Math.PI * 54;
/** fraction 1 = full ring, 0 = empty. */
function setRing(fraction, isFinal = false) {
    const ring = document.getElementById("ringProgress");
    ring.style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - Math.max(0, Math.min(1, fraction))));
    ring.classList.toggle("final", isFinal);
}

/**
 * Positions the crop guide over the exact region of the live preview that
 * ends up in a strip slot: the capture is center-cropped to the slot aspect
 * (SLOT.photoWidth / SLOT.photoHeight), and the preview is object-fit: cover.
 */
function updateCropGuide() {
    const stage = document.getElementById("stage");
    const guide = document.getElementById("cropGuide");
    const cw = stage.clientWidth;
    const ch = stage.clientHeight;
    if (!cw || !ch) return;
    const vw = video.videoWidth || 16;
    const vh = video.videoHeight || 9;
    const slotAspect = SLOT.photoWidth / SLOT.photoHeight;
    const scale = Math.max(cw / vw, ch / vh);
    let sw = vw, sh = vh;
    if (vw / vh > slotAspect) sw = vh * slotAspect;
    else sh = vw / slotAspect;
    const gw = Math.min(cw, sw * scale);
    const gh = Math.min(ch, sh * scale);
    Object.assign(guide.style, {
        width: `${gw}px`,
        height: `${gh}px`,
        left: `${(cw - gw) / 2}px`,
        top: `${(ch - gh) / 2}px`,
    });
    guide.classList.add("ready");
}

if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(updateCropGuide).observe(document.getElementById("stage"));
}
video.addEventListener("loadedmetadata", updateCropGuide);

/* Quick controls: countdown length + mute */
function setQuickControlsDisabled(disabled) {
    document.querySelectorAll(".quick-controls button, .theme-seg, #captionInput").forEach((b) => (b.disabled = disabled));
}

function syncQuickControls() {
    document.querySelectorAll(".seg").forEach((b) => {
        b.setAttribute("aria-checked", String(Number(b.dataset.seconds) === countdownSeconds));
    });
    const mute = document.getElementById("muteBtn");
    mute.setAttribute("aria-pressed", String(boothAudio.muted));
    const label = boothAudio.muted ? "Unmute booth sounds" : "Mute booth sounds";
    mute.setAttribute("aria-label", label);
    mute.title = label;
}

document.querySelectorAll(".seg").forEach((b) => {
    b.addEventListener("click", () => {
        countdownSeconds = Number(b.dataset.seconds);
        prefs.set("countdown", countdownSeconds);
        syncQuickControls();
        if (!sessionRunning) document.getElementById("timer").textContent = String(countdownSeconds);
    });
});
document.querySelector(".segmented").addEventListener("keydown", (e) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
    e.preventDefault();
    const idx = COUNTDOWN_OPTIONS.indexOf(countdownSeconds);
    const dir = e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 1;
    const next = COUNTDOWN_OPTIONS[(idx + dir + COUNTDOWN_OPTIONS.length) % COUNTDOWN_OPTIONS.length];
    const btn = document.querySelector(`.seg[data-seconds="${next}"]`);
    btn.click();
    btn.focus();
});
document.getElementById("muteBtn").addEventListener("click", () => {
    boothAudio.setMuted(!boothAudio.muted);
    syncQuickControls();
    if (!boothAudio.muted) boothAudio.tick(false); // audible confirmation
});
syncQuickControls();
renderPips(-1);

function triggerFlash() {
    const flash = document.getElementById("flash");
    flash.classList.remove("active");
    flash.style.opacity = "1";

    requestAnimationFrame(() => {
        requestAnimationFrame(() => {
            flash.classList.add("active");
            flash.style.opacity = "0";
        });
    });
}

/** Paints the current (mirrored) preview frame into the freeze-frame layer. */
function showFreezeFrame() {
    const freeze = document.getElementById("freezeFrame");
    if (!video.videoWidth) return;
    freeze.width = video.videoWidth;
    freeze.height = video.videoHeight;
    const ctx = freeze.getContext("2d");
    ctx.save();
    ctx.translate(freeze.width, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(video, 0, 0);
    ctx.restore();
    freeze.classList.add("show");
}

function hideFreezeFrame() {
    document.getElementById("freezeFrame").classList.remove("show");
}

document.getElementById("startBtn").onclick = async function () {
    if (sessionRunning) return;
    if (!isCameraLive()) {
        showBoothError("The camera isn't running. Tap New Session or reload to reconnect it.");
        return;
    }
    boothAudio.unlock();
    sessionRunning = true;
    const token = sessionToken;
    this.disabled = true;
    setQuickControlsDisabled(true);
    showBoothError("");
    document.getElementById("stage").classList.add("booth-running");
    const timerEl = document.getElementById("timer");
    const labelEl = document.getElementById("label");
    const seconds = countdownSeconds;

    try {
        for (let i = capturedPhotos.length; i < PHOTOS_PER_SESSION; i++) {
            if (token !== sessionToken) return;
            labelEl.textContent = `SNAP ${i + 1} / ${PHOTOS_PER_SESSION}`;
            renderPips(i);
            timerEl.classList.remove("timer-success");
            timerEl.textContent = String(seconds);
            setRing(1);

            // The replay clip must cover the VIDEO_BUFFER_SECONDS before the
            // shutter. Schedule the recorder start relative to the get-ready
            // pause + countdown, so even a 3s countdown yields a full clip
            // (recording then begins during the get-ready pause).
            const leadMs = GET_READY_MS + seconds * 1000;
            const recordAtMs = Math.max(0, leadMs - VIDEO_BUFFER_SECONDS * 1000);
            recordStartTimer = setTimeout(() => {
                recordStartTimer = null;
                startVideoRecording();
            }, recordAtMs);

            setStageCue(`Get ready · Snap ${i + 1}`);
            await sleep(GET_READY_MS);
            if (token !== sessionToken) return;
            setStageCue("");

            await runCountdown(seconds, timerEl);
            if (token !== sessionToken) return;
            if (recordStartTimer) { // safety: never skip the recorder
                clearTimeout(recordStartTimer);
                recordStartTimer = null;
                startVideoRecording();
            }

            // Shutter: freeze-frame first (exact moment), then flash + sound
            showFreezeFrame();
            triggerFlash();
            boothAudio.shutter();
            timerEl.classList.add("timer-success");
            timerEl.textContent = "LIGHT CAPTURED! ✨";
            setRing(0);

            let photoSource;
            try {
                photoSource = await capturePhotoSource();
            } catch (err) {
                // One quick retry before giving up on this shot
                console.warn("Capture failed, retrying", err);
                await sleep(150);
                photoSource = await capturePhotoSource();
            }
            const videoBlob = await stopVideoRecording();
            if (token !== sessionToken) return;

            capturedPhotos.push({ still: photoSource, video: videoBlob });
            renderPips(i + 1);

            await sleep(FREEZE_FRAME_MS);
            hideFreezeFrame();
        }
    } catch (err) {
        console.error("Burst failed", err);
        if (countdownCancel) countdownCancel();
        if (recordStartTimer) clearTimeout(recordStartTimer);
        recordStartTimer = null;
        await stopVideoRecording();
        hideFreezeFrame();
        setStageCue("");
        timerEl.classList.remove("timer-success");
        timerEl.textContent = String(seconds);
        setRing(1);
        labelEl.textContent = `PAUSED · ${capturedPhotos.length} / ${PHOTOS_PER_SESSION}`;
        showBoothError("A shot didn't capture. Check the camera, then tap Resume to continue where you left off.");
        this.textContent = "RESUME SESSION";
        this.disabled = false;
        setQuickControlsDisabled(false);
        document.getElementById("stage").classList.remove("booth-running");
        sessionRunning = false;
        return;
    }

    sessionRunning = false;
    renderPips(-2);
    // Camera stays warm (not stopped) so NEW SESSION can return straight to
    // the live stage; resetSession() / page unload release it.
    setupSelection();
};

/** Starts MediaRecorder on the camera stream for the replay clip. */
function startVideoRecording() {
    videoChunks = [];
    mediaRecorder = null;
    if (!HAS_RECORDER || !VIDEO_MIME) return;

    try {
        const stream = video.srcObject;
        if (!stream) throw new Error('No camera stream available');

        const recorder = new MediaRecorder(stream, { mimeType: VIDEO_MIME });
        recorder.ondataavailable = (event) => {
            if (event.data && event.data.size > 0) videoChunks.push(event.data);
        };
        recorder.start(250);
        mediaRecorder = recorder;
    } catch (err) {
        console.warn('MediaRecorder not available, video capture disabled:', err);
        mediaRecorder = null;
    }
}

/**
 * Studio countdown: whole-second digits with a tick each second (higher
 * pitch for the last 3), and a ring that drains smoothly via rAF. A timeout
 * backs up rAF so the shot still fires if the tab is throttled.
 */
function runCountdown(seconds, timerEl) {
    return new Promise((resolve) => {
        const total = seconds * 1000;
        const end = performance.now() + total;
        let lastWhole = null;
        let done = false;
        let raf = 0;

        timerEl.classList.remove("timer-success");

        const finish = () => {
            if (done) return;
            done = true;
            cancelAnimationFrame(raf);
            clearTimeout(fallback);
            countdownCancel = null;
            setRing(0, true);
            resolve();
        };

        const frame = (now) => {
            if (done) return;
            const remaining = Math.max(0, end - now);
            const whole = Math.ceil(remaining / 1000);
            setRing(remaining / total, whole <= 3);
            if (whole !== lastWhole && whole > 0) {
                lastWhole = whole;
                timerEl.textContent = String(whole);
                timerEl.classList.remove("tick");
                void timerEl.offsetWidth; // restart the pulse
                timerEl.classList.add("tick");
                boothAudio.tick(whole <= 3);
            }
            if (remaining <= 0) return finish();
            raf = requestAnimationFrame(frame);
        };

        const fallback = setTimeout(finish, total + 250);
        countdownCancel = () => {
            done = true;
            cancelAnimationFrame(raf);
            clearTimeout(fallback);
            countdownCancel = null;
        };
        raf = requestAnimationFrame(frame);
    });
}

/**
 * Stops video recording and returns the recorded clip as a Blob.
 * Returns null if MediaRecorder wasn't available or produced nothing.
 */
function stopVideoRecording() {
    const recorder = mediaRecorder;
    mediaRecorder = null;
    if (!recorder || recorder.state === 'inactive') return Promise.resolve(null);

    return new Promise((resolve) => {
        const done = () => {
            const chunks = videoChunks;
            videoChunks = [];
            resolve(chunks.length ? new Blob(chunks, { type: VIDEO_MIME }) : null);
        };
        recorder.onstop = done;
        recorder.onerror = done;
        try {
            recorder.stop();
        } catch (err) {
            console.warn('Recorder stop failed', err);
            done();
        }
    });
}

/** Enter/Space activates role=checkbox / role=radio cards like a button. */
function activateOnKey(e) {
    if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        e.currentTarget.click();
    }
}

function setupSelection() {
    const grid = document.getElementById("selectionGrid");
    grid.innerHTML = "";
    capturedPhotos.forEach((photoObj, idx) => {
        const div = document.createElement("div");
        div.className = "photo-choice";
        div.tabIndex = 0;
        div.setAttribute("role", "checkbox");
        div.setAttribute("aria-checked", "false");
        div.setAttribute("aria-label", `Photo ${idx + 1}`);
        const img = document.createElement("img");
        img.src = photoObj.still;
        img.alt = `Captured photo ${idx + 1}`;
        img.decoding = "async";
        div.appendChild(img);
        div.onclick = () => {
            if (selectedPhotoIndices.includes(idx)) {
                selectedPhotoIndices = selectedPhotoIndices.filter((i) => i !== idx);
            } else if (selectedPhotoIndices.length < PHOTOS_TO_KEEP) {
                selectedPhotoIndices.push(idx);
            }
            const isSelected = selectedPhotoIndices.includes(idx);
            div.classList.toggle("selected", isSelected);
            div.setAttribute("aria-checked", String(isSelected));
            const btn = document.getElementById("confirmPhotosBtn");
            btn.disabled = selectedPhotoIndices.length !== PHOTOS_TO_KEEP;
            btn.innerText = `LOCK IN PHOTOS (${selectedPhotoIndices.length}/${PHOTOS_TO_KEEP})`;
        };
        div.onkeydown = activateOnKey;
        grid.appendChild(div);
    });
    showScreen("selectionScreen");
}

document.getElementById("confirmPhotosBtn").onclick = async function () {
    if (selectedPhotoIndices.length !== PHOTOS_TO_KEEP) return;
    const token = sessionToken;
    this.disabled = true;
    showScreen("processingScreen");

    // Progress follows real work: 4 photo decodes + every frame thumbnail.
    const bar = document.getElementById("progressBar");
    const barTrack = bar.parentElement;
    const totalSteps = PHOTOS_TO_KEEP + FRAMES.length;
    let doneSteps = 0;
    const setProgress = () => {
        const pct = Math.round((doneSteps / totalSteps) * 100);
        bar.style.width = `${pct}%`;
        barTrack.setAttribute("aria-valuenow", String(pct));
    };
    const step = () => { doneSteps++; setProgress(); };
    bar.style.width = "0%";
    const shownAt = performance.now();

    const photoImgs = await Promise.all(
        selectedPhotoIndices.map((i) => loadImage(capturedPhotos[i].still).finally(step))
    );

    if (boothTheme === "vintage") {
        // Vintage has one dedicated strip: skip the frame picker and print.
        selectedFrame = VINTAGE_FRAME;
        await ensureVintageFont();
        doneSteps = totalSteps;
        setProgress();
        const minVisible = 700 - (performance.now() - shownAt);
        if (minVisible > 0) await sleep(minVisible);
        this.disabled = false;
        if (token !== sessionToken) return;
        generateFinal();
        return;
    }

    const grid = document.getElementById("frameGrid");
    grid.innerHTML = "";

    const observer = new IntersectionObserver(
        (entries) => {
            entries.forEach((entry) => {
                if (entry.isIntersecting) entry.target.classList.add("revealed");
            });
        },
        { threshold: 0.2 }
    );

    const thumbJobs = [];
    for (const frame of FRAMES) {
        const card = document.createElement("div");
        card.className = "frame-card";
        card.tabIndex = 0;
        card.setAttribute("role", "radio");
        card.setAttribute("aria-checked", "false");
        card.setAttribute("aria-label", frame.name);
        const cnv = document.createElement("canvas");
        cnv.width = 400;
        cnv.height = 1200;
        card.appendChild(cnv);

        const info = document.createElement("div");
        info.className = "frame-label-overlay";
        const nameEl = document.createElement("div");
        nameEl.className = "frame-name";
        nameEl.textContent = frame.name;
        info.appendChild(nameEl);

        card.appendChild(info);
        card.onclick = () => {
            if (finalizing) return;
            selectedFrame = frame;
            document.querySelectorAll(".frame-card").forEach((c) => {
                c.classList.remove("selected");
                c.setAttribute("aria-checked", "false");
            });
            card.classList.add("selected");
            card.setAttribute("aria-checked", "true");
            document.getElementById("finalizeBtn").disabled = false;
        };
        card.onkeydown = activateOnKey;

        grid.appendChild(card);
        observer.observe(card);

        // Preview: draw base thumb, then the user's 4 photos, then the overlay
        // thumb — the same layer order as generateFinal() so overlay art that
        // overlaps a photo slot sits on top of the photo. No full PNG needed.
        thumbJobs.push((async () => {
            const pair = await getFrameThumb(frame);
            const thumbBase = pair?.base;
            const thumbOverlay = pair?.overlay;
            if (!thumbBase) return;
            cnv.width = 400; cnv.height = 1200;
            const tCtx = cnv.getContext("2d");
            tCtx.fillStyle = "white"; tCtx.fillRect(0, 0, cnv.width, cnv.height);
            tCtx.drawImage(thumbBase, 0, 0, cnv.width, cnv.height);
            const scale = cnv.width / SLOT.canvasWidth;
            const pW = SLOT.photoWidth * scale, pH = SLOT.photoHeight * scale;
            const startY = SLOT.startY * scale, gap = SLOT.gap * scale;
            photoImgs.forEach((p, i) => {
                if (!p) return;
                const yPos = startY + i*(pH+gap), xPos = (cnv.width-pW)/2;
                const imgAspect = p.width/p.height, slotAspect = pW/pH;
                let sw, sh, sx, sy;
                if (imgAspect > slotAspect) { sh=p.height; sw=sh*slotAspect; sx=(p.width-sw)/2; sy=0; }
                else { sw=p.width; sh=sw/slotAspect; sx=0; sy=(p.height-sh)/2; }
                tCtx.drawImage(p, sx, sy, sw, sh, xPos, yPos, pW, pH);
            });
            if (thumbOverlay) tCtx.drawImage(thumbOverlay, 0, 0, cnv.width, cnv.height);
        })().catch((err) => console.warn(`Preview failed for ${frame.name}`, err)).finally(step));
    }

    // Move on when every preview is drawn (or after 8s on a slow connection —
    // late thumbs keep painting into their cards). Hold the screen at least
    // ~700ms so the transition reads as intentional rather than a flicker.
    await Promise.race([Promise.all(thumbJobs), sleep(8000)]);
    doneSteps = totalSteps;
    setProgress();
    const minVisible = 700 - (performance.now() - shownAt);
    if (minVisible > 0) await sleep(minVisible);
    await sleep(200);
    this.disabled = false;
    if (token !== sessionToken) return;
    showScreen("frameSelection");
};

async function drawToCanvas(cnv, frame, photos) {
    const tCtx = cnv.getContext("2d");
    const selectedFrame = frame || FRAMES[0];
    const { base: bImg, overlay: tImg } = await getFrameAssets(selectedFrame);

    tCtx.fillStyle = "white";
    tCtx.fillRect(0, 0, cnv.width, cnv.height);
    if (bImg) tCtx.drawImage(bImg, 0, 0, cnv.width, cnv.height);

    if (selectedFrame.vintage) {
        // Vintage: each photo is cover-cropped into its slot, graded, placed.
        getSlotRects(selectedFrame, cnv.width).forEach((r, i) => {
            const img = photos[i];
            if (!img) return;
            const slot = document.createElement("canvas");
            slot.width = Math.round(r.w);
            slot.height = Math.round(r.h);
            coverInto(slot.getContext("2d"), img, img.width, img.height, slot.width, slot.height);
            gradeVintage(slot, i + 1);
            tCtx.drawImage(slot, r.x, r.y, r.w, r.h);
            slot.width = slot.height = 0;
        });
        return;
    }

    const scale = cnv.width / SLOT.canvasWidth;
    const pW = SLOT.photoWidth * scale;
    const pH = SLOT.photoHeight * scale;
    const startY = SLOT.startY * scale;
    const gap = SLOT.gap * scale;

    const localPhotos = await Promise.all(
        photos.map(async (img) => {
            if (!img) return null;
            const tempCanvas = document.createElement("canvas");
            tempCanvas.width = img.width;
            tempCanvas.height = img.height;
            const tempCtx = tempCanvas.getContext("2d");
            tempCtx.drawImage(img, 0, 0);
            return tempCanvas;
        })
    );

    localPhotos.forEach((localImg, i) => {
        if (!localImg) return;
        const yPos = startY + i * (pH + gap);
        const xPos = (cnv.width - pW) / 2;
        const imgAspect = localImg.width / localImg.height;
        const slotAspect = pW / pH;
        let sw, sh, sx, sy;

        if (imgAspect > slotAspect) {
            sh = localImg.height;
            sw = sh * slotAspect;
            sx = (localImg.width - sw) / 2;
            sy = 0;
        } else {
            sw = localImg.width;
            sh = sw / slotAspect;
            sx = 0;
            sy = (localImg.height - sh) / 2;
        }
        tCtx.drawImage(localImg, sx, sy, sw, sh, xPos, yPos, pW, pH);
    });

    if (tImg) tCtx.drawImage(tImg, 0, 0, cnv.width, cnv.height);
}

function imageToDataUrl(img) {
    return new Promise((resolve, reject) => {
        if (!img) return resolve(null);

        const tempCanvas = document.createElement("canvas");
        tempCanvas.width = img.naturalWidth || img.width || 1;
        tempCanvas.height = img.naturalHeight || img.height || 1;
        const tempCtx = tempCanvas.getContext("2d");

        tempCtx.drawImage(img, 0, 0);
        try {
            resolve(tempCanvas.toDataURL("image/png"));
        } catch (err) {
            reject(err);
        }
    });
}

async function generateFinal() {
    // Timer expiry and a FINALIZE click can race; only the first one runs.
    if (finalizing) return;
    finalizing = true;
    const token = sessionToken;
    if (frameSelectionInterval) clearInterval(frameSelectionInterval);
    frameSelectionInterval = null;
    const btn = document.getElementById("finalizeBtn");
    btn.disabled = true;
    btn.innerText = "PROCESSING...";

    try {
        const photoImgs = await Promise.all(
            selectedPhotoIndices.map((i) => loadImage(capturedPhotos[i].still))
        );
        const selectedFrameData = selectedFrame || FRAMES[0];
        const finalCanvas = document.createElement("canvas");
        finalCanvas.width = SLOT.canvasWidth;
        finalCanvas.height = SLOT.canvasHeight;
        await drawToCanvas(finalCanvas, selectedFrameData, photoImgs);

        const blob = await new Promise((resolve, reject) => {
            finalCanvas.toBlob((result) => {
                if (result) resolve(result);
                else reject(new Error("Could not create PNG export"));
            }, "image/png");
        });
        if (token !== sessionToken) return;
        const url = URL.createObjectURL(blob);
        createdObjectUrls.push(url);

        const output = document.getElementById("finalOutput");
        output.innerHTML = "";
        const stripImg = document.createElement("img");
        stripImg.className = "final-strip";
        stripImg.alt = "Final photo strip";
        stripImg.src = url;
        output.appendChild(stripImg);
        const downloadLink = document.getElementById("downloadLink");
        downloadLink.href = url;
        downloadLink.download = "photosynthesis-strip.png";
        document.getElementById("downloadStripBtn").disabled = false;

        // Show the still immediately; the replay + QR fill in below it.
        showScreen("resultScreen");
        processReplayStrip(); // intentionally not awaited
    } catch (err) {
        console.error("Final generation failed", err);
        const output = document.getElementById("finalOutput");
        output.innerHTML = "";
        const msg = document.createElement("div");
        msg.className = "error-text";
        msg.textContent = "We couldn't generate your strip. Tap New Session to try again.";
        output.appendChild(msg);
        document.getElementById("downloadStripBtn").disabled = true;
        btn.disabled = false;
        btn.innerText = "FINALIZE & PRINT";
        finalizing = false;
        showScreen("resultScreen");
    }
}

function downloadFinalImage() {
    const downloadLink = document.getElementById("downloadLink");
    if (!downloadLink || !downloadLink.href || downloadLink.href === window.location.href) {
        return;
    }

    triggerDownload(downloadLink.href, downloadLink.download || "photosynthesis-strip.png");
    const btn = document.getElementById("downloadStripBtn");
    btn.disabled = true;
    flashButton(btn, "SAVED!", "DOWNLOAD STRIP", 1600);
}

function triggerDownload(href, filename) {
    const a = document.createElement("a");
    a.href = href;
    a.download = filename;
    a.style.display = "none";
    document.body.appendChild(a);
    a.click();
    a.remove();
}

/** fetch() that aborts after `ms` so a stalled connection can't hang the UI. */
async function fetchWithTimeout(url, options = {}, ms = UPLOAD_TIMEOUT_MS) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    const outer = options.signal;
    const onOuterAbort = () => controller.abort();
    if (outer) {
        if (outer.aborted) controller.abort();
        else outer.addEventListener('abort', onOuterAbort, { once: true });
    }
    try {
        return await fetch(url, { ...options, signal: controller.signal });
    } finally {
        clearTimeout(timer);
        outer?.removeEventListener('abort', onOuterAbort);
    }
}

/** Shows a transient label on a button, then restores it. */
function flashButton(btn, text, restore, ms = 2000) {
    if (!btn) return;
    btn.textContent = text;
    setTimeout(() => {
        btn.disabled = false;
        btn.textContent = restore;
    }, ms);
}

/** Loads an image from a URL (or data URL). Resolves null on error instead
 * of rejecting, so callers can treat "missing file" as "optional asset not
 * present" (used for optional overlays, and to keep the frame grid
 * rendering even if one frame's PNG is missing). */
function loadImage(src) {
    return new Promise((resolve) => {
        if (!src) return resolve(null);
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => resolve(null);
        img.src = src;
    });
}

/** Loads a video from a Blob and returns a ready-to-seek <video> element.
 * Resolves null (slot falls back to the still photo) if the clip can't load. */
function loadVideo(blob) {
    return new Promise((resolve) => {
        if (!blob) return resolve(null);
        const url = URL.createObjectURL(blob);
        const video = document.createElement('video');
        let settled = false;
        const finish = (result) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (!result) URL.revokeObjectURL(url);
            resolve(result);
        };
        const timer = setTimeout(() => finish(null), 5000);
        video.muted = true;
        video.playsInline = true;
        video.preload = 'auto';
        video.onloadedmetadata = () => {
            video.currentTime = 0;
            finish(video);
        };
        video.onerror = () => finish(null);
        video.src = url;
    });
}

/** Releases a <video> created by loadVideo(). */
function disposeVideo(v) {
    if (!v) return;
    const src = v.src;
    v.pause();
    v.removeAttribute('src');
    v.load();
    if (src.startsWith('blob:')) URL.revokeObjectURL(src);
}

/**
 * Generates the animated replay strip by compositing 4 video clips
 * into the selected frame at 30fps for 4 seconds (120 frames total).
 *
 * FIXES:
 * 1. No more flicker: Uses 4 persistent offscreen slot canvases.
 *    Each slot canvas is initialized ONCE with the static photo, then
 *    only updated when video has a valid frame (readyState >= 2, not seeking).
 *    This eliminates the jump-cut flash between static and video frames.
 *
 * 2. No more 1.5s freeze: Uses a single master clock (elapsed = (now - startTime) % clipDurationMs)
 *    instead of relying on video.duration (often Infinity for MediaRecorder blobs) or native
 *    video.loop (which drifts and stalls across 4 separate elements).
 *    Pre-buffers all 4 videos, calls await video.play() on each so they decode continuously,
 *    and resets all 4 to currentTime=0 together once per 4000ms cycle (NOT every frame).
 */
async function generateReplayStrip(selectedIndices, frame, token = sessionToken) {
    const canvas = document.createElement('canvas');
    canvas.width = SLOT.canvasWidth;
    canvas.height = SLOT.canvasHeight;
    const ctx = canvas.getContext('2d');

    // Capture canvas stream at 30fps
    const stream = canvas.captureStream(VIDEO_FPS);
    const recorder = new MediaRecorder(stream, { mimeType: VIDEO_MIME });
    const chunks = [];

    recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunks.push(e.data);
    };

    // Load frame assets (base + overlay)
    const frameAssets = await getFrameAssets(frame);

    // Load the 4 selected videos
    const videoBlobs = selectedIndices.map(i => capturedPhotos[i].video);
    const videos = await Promise.all(videoBlobs.map(loadVideo));

    // Slot positions (same geometry as drawToCanvas for this frame/style)
    const isVintage = !!frame?.vintage;
    const slotPositions = getSlotRects(frame, canvas.width).map((r) => ({
        x: r.x, y: r.y, w: Math.round(r.w), h: Math.round(r.h),
    }));

    // Load static photos (one-time initialization for slot canvases)
    const staticPhotos = await Promise.all(
        selectedIndices.map(async (i) => {
            const photo = capturedPhotos[i];
            if (!photo?.still) return null;
            return loadImage(photo.still);
        })
    );

    // FIX 1: Create 4 persistent offscreen slot canvases
    // Draw static photo ONCE during initialization as the initial frame
    const slotCanvases = [];
    for (let i = 0; i < 4; i++) {
        const slotCanvas = document.createElement('canvas');
        slotCanvas.width = slotPositions[i].w;
        slotCanvas.height = slotPositions[i].h;
        const slotCtx = slotCanvas.getContext('2d');
        const staticImg = staticPhotos[i];
        if (staticImg) {
            const imgAspect = staticImg.width / staticImg.height;
            const slotAspect = slotCanvas.width / slotCanvas.height;
            let sx, sy, sw, sh;
            if (imgAspect > slotAspect) {
                sh = staticImg.height;
                sw = sh * slotAspect;
                sx = (staticImg.width - sw) / 2;
                sy = 0;
            } else {
                sw = staticImg.width;
                sh = sw / slotAspect;
                sx = 0;
                sy = (staticImg.height - sh) / 2;
            }
            slotCtx.drawImage(staticImg, sx, sy, sw, sh, 0, 0, slotCanvas.width, slotCanvas.height);
            if (isVintage) gradeVintage(slotCanvas, i + 1);
        }
        slotCanvases.push(slotCanvas);
    }

    // Pre-buffer all 4 videos and wait for readyState >= 3 (HAVE_ENOUGH_DATA)
    await Promise.all(videos.map(async (video, i) => {
        if (!video) return;
        video.muted = true;
        video.playsInline = true;
        video.crossOrigin = "anonymous";
        // NO video.loop = true - we drive playback via master clock
        video.currentTime = 0;

        // Wait for video to be buffered — but never forever: MediaRecorder
        // blobs sometimes never fire canplaythrough. After 3s we go with what
        // we have; the slot keeps its still photo until frames arrive.
        if (video.readyState < 3) {
            await new Promise((resolve) => {
                const done = () => {
                    clearTimeout(t);
                    video.removeEventListener('canplaythrough', done);
                    video.removeEventListener('error', done);
                    resolve();
                };
                const t = setTimeout(done, 3000);
                video.addEventListener('canplaythrough', done);
                video.addEventListener('error', done);
            });
        }

        // Prime the decoder: play briefly, then pause at t=0
        try {
            await video.play();
            await new Promise(r => setTimeout(r, 50));
            video.pause();
            video.currentTime = 0;
        } catch (e) {
            console.warn(`Video ${i} play/pause failed:`, e);
        }
    }));

    // FIX 2: Start all 4 videos playing continuously so they decode frames in real time
    await Promise.all(videos.map(async (video) => {
        if (!video) return;
        try {
            await video.play();
        } catch (e) {
            console.warn('Video play failed:', e);
        }
    }));

    // Master clock - 4 second cycle (120 frames at 30fps)
    const CLIP_DURATION_MS = REPLAY_DURATION_SECONDS * 1000; // 4000ms
    let lastLoopBoundary = 0;
    const startTime = performance.now();

    recorder.start();

    // Render for the full clip duration by wall clock. captureStream records
    // in real time, so counting rAF ticks (60+/s on most displays) would cut
    // the replay short; this loop runs until CLIP_DURATION_MS has elapsed.
    for (let frameIdx = 0; performance.now() - startTime < CLIP_DURATION_MS && token === sessionToken; frameIdx++) {
        // Master clock: elapsed time within the 4-second cycle
        const elapsedMs = (performance.now() - startTime) % CLIP_DURATION_MS;

        // Once per cycle (~4000ms), reset all 4 videos to t=0 TOGETHER
        // This keeps them synchronized without seeking every frame
        if (elapsedMs < lastLoopBoundary) {
            // We crossed the 4-second boundary (elapsed wrapped from ~4000 -> ~0)
            videos.forEach(v => { if (v) v.currentTime = 0; });
        }
        lastLoopBoundary = elapsedMs;

        // Clear and draw white background
        ctx.fillStyle = 'white';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        // Draw frame base
        if (frameAssets.base) {
            ctx.drawImage(frameAssets.base, 0, 0, canvas.width, canvas.height);
        }

        // Draw each slot from its persistent offscreen canvas
        for (let i = 0; i < 4; i++) {
            const video = videos[i];
            const slot = slotPositions[i];
            const slotCanvas = slotCanvases[i];

            // Update slot canvas when video has a valid frame (readyState >= 2, not seeking)
            // NOTE: We do NOT check !video.paused because videos are now playing continuously
            if (video && video.readyState >= 2 && !video.seeking) {
                const slotCtx = slotCanvas.getContext('2d');
                // Draw video frame fitted to slot (cover) with mirror fix
                const vAspect = video.videoWidth / video.videoHeight;
                const slotAspect = slotCanvas.width / slotCanvas.height;
                let sx, sy, sw, sh;
                if (vAspect > slotAspect) {
                    sh = video.videoHeight;
                    sw = sh * slotAspect;
                    sx = (video.videoWidth - sw) / 2;
                    sy = 0;
                } else {
                    sw = video.videoWidth;
                    sh = sw / slotAspect;
                    sx = 0;
                    sy = (video.videoHeight - sh) / 2;
                }
                // Mirror the video horizontally (webcam is mirrored, so we un-mirror for recording)
                slotCtx.save();
                slotCtx.translate(slotCanvas.width, 0);
                slotCtx.scale(-1, 1);
                slotCtx.drawImage(video, sx, sy, sw, sh, 0, 0, slotCanvas.width, slotCanvas.height);
                slotCtx.restore();
                // Vintage: grade every frame; grain seed advances so it moves like film
                if (isVintage) gradeVintage(slotCanvas, frameIdx + i);
            }

            // Draw the slot canvas (holds either static photo or latest valid video frame)
            ctx.drawImage(slotCanvas, slot.x, slot.y, slot.w, slot.h);
        }

        // Draw frame overlay on top (at normal un-mirrored orientation)
        if (frameAssets.overlay) {
            ctx.setTransform(1, 0, 0, 1, 0, 0); // Ensure no transform leakage
            ctx.drawImage(frameAssets.overlay, 0, 0, canvas.width, canvas.height);
        }

        // Update progress (compositing = first 70% of the bar; upload = the rest)
        if (frameIdx % 6 === 0) {
            const frac = Math.min(1, (performance.now() - startTime) / CLIP_DURATION_MS);
            setReplayProgress(frac * 70, `Compositing ${Math.round(frac * 100)}%`);
        }

        // Wait for next frame (sync to 30fps via captureStream)
        await new Promise(r => requestAnimationFrame(r));
    }

    // After rendering, stop recorder (handler attached before stop() to avoid a race)
    const blob = await new Promise((resolve) => {
        recorder.onstop = () => resolve(new Blob(chunks, { type: VIDEO_MIME }));
        recorder.stop();
    });

    // Free decoders, blob URLs, slot canvases and the canvas stream
    videos.forEach(disposeVideo);
    stream.getTracks().forEach((t) => t.stop());
    slotCanvases.forEach((c) => { c.width = 0; c.height = 0; });
    canvas.width = 0;
    canvas.height = 0;
    return token === sessionToken ? blob : null; // null = session was reset mid-render
}

/**
 * Normalizes Cloudinary URL to ensure MP4 delivery with auto quality.
 */
function normalizeCloudinaryUrl(url) {
    return url
        .replace('/video/upload/', '/video/upload/f_mp4,q_auto/')
        .replace(/\.(webm|mov|avi|mkv)$/i, '.mp4');
}

/**
 * Uploads video blob to Cloudinary. Returns { url, publicId }: the normalized
 * MP4 URL, and the public ID that the short QR link (?r=<id>) carries.
 */
async function uploadToCloudinary(videoBlob, signal) {
    const cloudName = window.CLOUDINARY_CLOUD_NAME || CLOUDINARY_CLOUD_NAME;
    const uploadPreset = window.CLOUDINARY_UPLOAD_PRESET || CLOUDINARY_UPLOAD_PRESET;

    const formData = new FormData();
    formData.append('file', videoBlob);
    formData.append('upload_preset', uploadPreset);

    const response = await fetchWithTimeout(`https://api.cloudinary.com/v1_1/${cloudName}/video/upload`, {
        method: 'POST',
        body: formData,
        signal,
    }, UPLOAD_TIMEOUT_MS);

    if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(`Cloudinary upload failed: ${error.error?.message || response.statusText}`);
    }

    const data = await response.json();
    return { url: normalizeCloudinaryUrl(data.secure_url), publicId: data.public_id || null };
}

/**
 * Renders QR code to canvas using qrcodejs.
 * Note: qrcodejs replaces the canvas element, so we need to re-get it after.
 */
function renderQRCode(url) {
    const canvas = document.getElementById('qrCanvas');
    if (!canvas) return;

    // Clear canvas
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    // Use qrcodejs if available
    if (typeof QRCode !== 'undefined') {
        // qrcodejs replaces the canvas element, so create a temporary div
        const tempDiv = document.createElement('div');
        canvas.parentNode.insertBefore(tempDiv, canvas);
        canvas.style.display = 'none';

        new QRCode(tempDiv, {
            text: url,
            width: 512,
            height: 512,
            // M (15% recovery) on a short URL = far fewer modules than H on a
            // long one, so phone cameras lock on instantly. Shown on a clean
            // white panel, so H's extra redundancy isn't needed.
            correctLevel: QRCode.CorrectLevel.M,
            colorDark: '#062014',
            colorLight: '#ffffff'
        });

        // qrcodejs creates a canvas inside the div, copy it to our canvas
        setTimeout(() => {
            const qrCanvas = tempDiv.querySelector('canvas');
            if (qrCanvas) {
                // Scanners need a blank margin of about 4 modules around the code
                const margin = Math.round(canvas.width * 0.1);
                const size = canvas.width - margin * 2;
                ctx.drawImage(qrCanvas, margin, margin, size, size);
            }
            tempDiv.remove();
            canvas.style.display = 'block';
        }, 0);
    } else {
        // Fallback: draw placeholder text
        ctx.fillStyle = '#062014';
        ctx.font = '24px sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('QR Code library not loaded', canvas.width / 2, canvas.height / 2);
    }
}

function setReplayProgress(pct, text, isError = false) {
    const bar = document.getElementById('replayProgressBar');
    const statusEl = document.getElementById('replayStatus');
    if (bar && pct != null) {
        bar.style.width = `${pct}%`;
        bar.parentElement.setAttribute('aria-valuenow', String(Math.round(pct)));
    }
    if (statusEl && text != null) {
        statusEl.textContent = text;
        statusEl.classList.toggle('is-error', isError);
    }
    if (bar) bar.parentElement.hidden = isError;
}

function setSaveVideoState(state) {
    const btn = document.getElementById('downloadVideoBtn');
    btn.hidden = state === 'hidden';
    btn.disabled = state !== 'ready';
    btn.classList.toggle('is-loading', state === 'preparing');
    btn.textContent = state === 'preparing' ? 'PREPARING VIDEO' : 'SAVE VIDEO';
}

/**
 * Generates the animated strip next to the already-visible still, then
 * offers a QR code. Nothing is uploaded until the guest taps GET QR CODE. The guest can download the still the whole time;
 * SAVE VIDEO shows a preparing state until the clip exists.
 */
async function processReplayStrip() {
    const token = sessionToken;
    const section = document.getElementById('replaySection');
    const pending = document.getElementById('replayPending');
    const preview = document.getElementById('replayPreview');
    const retryBtn = document.getElementById('retryUploadBtn');

    if (!HAS_RECORDER || !VIDEO_MIME || typeof HTMLCanvasElement.prototype.captureStream !== 'function') {
        return; // Still-only booth on this browser; nothing to show.
    }

    section.hidden = false;
    pending.hidden = false;
    preview.hidden = true;
    retryBtn.hidden = true;
    setSaveVideoState('preparing');
    setReplayProgress(0, 'Preparing video...');

    let blob;
    try {
        const selectedFrameData = selectedFrame || FRAMES[0];
        blob = await generateReplayStrip(selectedPhotoIndices, selectedFrameData, token);
    } catch (err) {
        if (token !== sessionToken) return;
        console.error('Replay processing failed:', err);
        setSaveVideoState('hidden');
        setReplayProgress(null, "The moving strip couldn't be made this time. Your photo strip is ready to download.", true);
        return;
    }
    if (token !== sessionToken || !blob) return;
    replayVideoBlob = blob;

    // Local preview + save are available right away, before any upload.
    const localUrl = URL.createObjectURL(replayVideoBlob);
    createdObjectUrls.push(localUrl);
    preview.src = localUrl;
    preview.hidden = false;
    preview.play().catch(() => {});
    setSaveVideoState('ready');

    // Stop here: the video leaves the device only if the guest asks for a QR.
    pending.hidden = true;
    document.getElementById('qrConsent').hidden = false;
}

/** GET QR CODE: the guest agreed to upload, so upload and show the QR. */
function requestReplayQR() {
    document.getElementById('qrConsent').hidden = true;
    document.getElementById('replayPending').hidden = false;
    uploadReplayAndShowQR();
}

/** Uploads the replay (one automatic retry), then renders the QR. */
async function uploadReplayAndShowQR() {
    const token = sessionToken;
    const pending = document.getElementById('replayPending');
    const retryBtn = document.getElementById('retryUploadBtn');
    retryBtn.hidden = true;
    if (!replayVideoBlob) return;

    uploadController?.abort();
    uploadController = new AbortController();
    const { signal } = uploadController;

    let result = null;
    let lastErr = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
        setReplayProgress(75, attempt === 1 ? 'Uploading for your QR code...' : 'Slow connection, retrying upload...');
        try {
            result = await uploadToCloudinary(replayVideoBlob, signal);
            lastErr = null;
            break;
        } catch (err) {
            if (token !== sessionToken) return;
            console.error(`Cloudinary upload attempt ${attempt} failed:`, err);
            lastErr = err;
            if (attempt < 2) await sleep(1500);
        }
    }
    if (token !== sessionToken) return;

    if (lastErr) {
        const timedOut = lastErr.name === 'AbortError';
        setReplayProgress(
            null,
            timedOut
                ? 'Upload timed out, so no QR code yet. Save the video here, or retry.'
                : "Upload failed, so no QR code yet. Save the video here, or retry.",
            true
        );
        retryBtn.hidden = false;
        retryBtn.disabled = false;
        return;
    }

    replayCloudinaryUrl = result.url;
    setReplayProgress(100, 'Ready');
    pending.hidden = true;
    showResultWithReplay(result);
}

function retryReplayUpload() {
    document.getElementById('retryUploadBtn').disabled = true;
    uploadReplayAndShowQR();
}

/**
 * Renders the QR for the uploaded replay. Prefers the short form
 * <booth>/?r=<public_id> (~60 chars → a sparse, fast-scanning code); falls
 * back to the legacy ?replay=<full url> if Cloudinary gave no usable ID.
 */
function showResultWithReplay({ url, publicId }) {
    const replayPageUrl = publicId && PUBLIC_ID_PATTERN.test(publicId)
        ? `${PUBLIC_BOOTH_URL}?r=${publicId}`
        : `${PUBLIC_BOOTH_URL}?replay=${encodeURIComponent(url)}`;
    renderQRCode(replayPageUrl);
    document.getElementById('qrSection').hidden = false;
}

/**
 * Saves the replay video. Uses the local blob (instant, works offline);
 * falls back to fetching the Cloudinary copy.
 */
async function downloadReplayVideo() {
    const btn = document.getElementById('downloadVideoBtn');
    if (btn) btn.disabled = true;

    try {
        if (replayVideoBlob) {
            const url = URL.createObjectURL(replayVideoBlob);
            triggerDownload(url, `photosynthesis-booth-replay.${VIDEO_EXT}`);
            setTimeout(() => URL.revokeObjectURL(url), 10000);
        } else if (replayCloudinaryUrl) {
            if (btn) btn.textContent = 'DOWNLOADING...';
            const response = await fetchWithTimeout(replayCloudinaryUrl, {}, UPLOAD_TIMEOUT_MS);
            if (!response.ok) throw new Error('Failed to fetch video');
            const url = URL.createObjectURL(await response.blob());
            triggerDownload(url, 'photosynthesis-booth-replay.mp4');
            setTimeout(() => URL.revokeObjectURL(url), 10000);
        } else {
            throw new Error('No replay video available');
        }
        flashButton(btn, 'SAVED!', 'SAVE VIDEO');
    } catch (err) {
        console.error('Download failed:', err);
        flashButton(btn, 'ERROR - TRY AGAIN', 'SAVE VIDEO', 3000);
    }
}

/**
 * Tears down everything a session created, without reloading: cancels any
 * in-flight burst / replay render / upload, stops recorders, frees blob URLs,
 * video decoders and canvases, and restores every screen to its initial state.
 * The camera stream is kept warm for the next guest.
 */
function resetSession() {
    sessionToken++;

    // timers + in-flight work
    if (countdownCancel) countdownCancel();
    if (recordStartTimer) clearTimeout(recordStartTimer);
    recordStartTimer = null;
    if (frameSelectionInterval) clearInterval(frameSelectionInterval);
    frameSelectionInterval = null;
    uploadController?.abort();
    uploadController = null;
    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
        try { mediaRecorder.stop(); } catch (_) { /* ignore */ }
    }
    mediaRecorder = null;
    videoChunks = [];

    // memory: blob URLs, clips, cached decoded frames
    createdObjectUrls.forEach((url) => URL.revokeObjectURL(url));
    createdObjectUrls = [];
    capturedPhotos = [];
    selectedPhotoIndices = [];
    selectedFrame = null;
    replayVideoBlob = null;
    replayCloudinaryUrl = null;
    sessionRunning = false;
    finalizing = false;

    // result screen
    document.getElementById('finalOutput').innerHTML = '';
    const preview = document.getElementById('replayPreview');
    preview.pause();
    preview.removeAttribute('src');
    preview.load();
    preview.hidden = true;
    document.getElementById('replaySection').hidden = true;
    document.getElementById('qrConsent').hidden = true;
    document.getElementById('qrSection').hidden = true;
    const qr = document.getElementById('qrCanvas');
    qr.getContext('2d').clearRect(0, 0, qr.width, qr.height);
    document.getElementById('downloadLink').setAttribute('href', '#');
    document.getElementById('downloadStripBtn').disabled = false;
    setSaveVideoState('hidden');
    document.getElementById('retryUploadBtn').hidden = true;
    setReplayProgress(0, '');

    // selection + frame screens (dropping canvases frees their backing stores)
    document.getElementById('selectionGrid').innerHTML = '';
    const confirmBtn = document.getElementById('confirmPhotosBtn');
    confirmBtn.disabled = true;
    confirmBtn.textContent = `LOCK IN PHOTOS (0/${PHOTOS_TO_KEEP})`;
    document.querySelectorAll('#frameGrid canvas').forEach((c) => { c.width = 0; c.height = 0; });
    document.getElementById('frameGrid').innerHTML = '';
    const finalizeBtn = document.getElementById('finalizeBtn');
    finalizeBtn.disabled = true;
    finalizeBtn.textContent = 'FINALIZE & PRINT';
    document.getElementById('progressBar').style.width = '0%';

    // style: every session starts on Classic with an empty caption
    document.getElementById('captionInput').value = '';
    setBoothTheme('classic');

    // booth stage
    hideFreezeFrame();
    const freeze = document.getElementById('freezeFrame');
    freeze.width = 0;
    freeze.height = 0;
}

function startNewSession() {
    resetSession();
    if (isCameraLive()) {
        openStage();
    } else {
        // Camera was lost (unplugged, revoked): warm it up again
        beginSetup();
    }
}

// Release the camera if the page is closed or navigated away.
window.addEventListener('pagehide', stopCamera);
