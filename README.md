# PHOTOSYNTHESIS

A photo booth that runs in the browser. It takes six shots, you pick four, choose a frame, and get a strip ready to print. Each shot also records a short clip, so guests can open a moving version of their strip on their phone through a QR code.

**[Try it live](https://seanyooo.github.io/photosynthesisbooth/)** (needs a camera)

![Capture screen showing the live preview, crop guide and countdown](docs/capture.jpg)

| Choosing a frame | Classic and Vintage strips |
|---|---|
| ![Frame picker previewing the guest's photos in each frame](docs/frames.jpg) | <img src="docs/strips.jpg" alt="A Classic strip beside a Vintage strip" width="360"> |

*These screenshots use an illustrated test feed in place of a real camera.*

## Background

PHOTOSYNTHESIS was made by LOCK IN, my senior high school group, for our entrepreneurship class. We sold each strip as a soft copy and a print on photo paper, then brought the project to P-VALUE Club before we graduated. In December 2026, the club's next batch of members added a frame of their own and used it to run a photo booth at the school's Caravan.

## Features

- **Guided capture:** crop guide, 3, 5 or 10 second countdown, shutter sound and a freeze-frame after each shot
- **Classic strips:** 30 frames, previewed with the guest's own photos
- **Vintage strips:** warm black-and-white look, film grain and an optional printed caption
- **Moving strips:** the four chosen clips play inside the frame, with an optional QR code for saving the video to a phone
- **Print-size export:** 1600×4800 PNG

## How it works

Plain HTML, CSS and JavaScript, with no framework and no build step.

```mermaid
flowchart LR
    A[Camera] --> B[Six photos + clips]
    B --> C[Pick four]
    C --> D[Choose frame or Vintage]
    D --> E[Canvas compositor]
    E --> F[PNG strip]
    E --> G[Video strip]
    G --> H[Cloudinary]
    H --> I[QR code]
```

| Part | Implementation |
|---|---|
| Capture | `getUserMedia` for the camera, `ImageCapture` for stills with a canvas fallback, `MediaRecorder` for clips |
| Strip layout | Canvas layers drawn in a fixed order: frame base, photos, frame overlay |
| Frame loading | The picker loads small WebP previews. The full-size PNG loads only for the chosen frame |
| Vintage look | Canvas blend modes, applied to the photo strip and to each frame of the video |
| Video | Clips are drawn onto a canvas and recorded with `captureStream()` |
| Sound | Countdown ticks and shutter are generated with the Web Audio API |

## Privacy

Photos and videos stay in the browser unless the guest taps **Get QR code**. That uploads their moving strip to Cloudinary so the QR code can open it, and anyone with the link can watch it. The booth says this next to the button. Guests can still save their strip and video on the booth's device without uploading anything.

## Run it locally

```bash
git clone --depth 1 https://github.com/SeanYooo/photosynthesisbooth.git
cd photosynthesisbooth
python3 -m http.server 8000
```

Open http://localhost:8000. The camera needs `localhost` or HTTPS, so opening `index.html` directly won't work.

## Use it for your own event

1. **Set up your own video storage.** Create a Cloudinary account with an unsigned upload preset that accepts video, then add a `config.js` file. Without it, your guests' videos go to this project's account.

   ```js
   window.CLOUDINARY_CLOUD_NAME = 'your-cloud-name';
   window.CLOUDINARY_UPLOAD_PRESET = 'your-unsigned-preset';
   ```

   `config.js` is gitignored. If you host the booth from a fork, change the two defaults in `app.js` instead.

2. **Point the QR code to your site.** Change `PUBLIC_BOOTH_URL` in `app.js`.

3. **Add a frame.** Add `{ name: "Your Frame" }` to `FRAMES` in `app.js`, then add these files:
   - `frames/your-frame-base.png` (1600×4800)
   - `frames/your-frame-overlay.png` (optional, drawn over the photos). If there isn't one, use `{ name: "Your Frame", overlay: false }`
   - `frames/thumbs/your-frame.webp` and `your-frame-overlay.webp` (400×1200 previews)

## Credits

- **Made by:** LOCK IN
- **Code:** [SeanYooo](https://github.com/SeanYooo), with Claude Code used for later features, including moving strips, QR replay and Vintage mode
- **Frame designs:** a LOCK IN groupmate
- **Caravan 2026 booth:** P-VALUE Club

## License

The code is under the [MIT License](LICENSE). The frame artwork and logo are not included. Some frames reference existing albums and artists, and those names and artwork belong to their owners.
