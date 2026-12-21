# ThumbGrab — YouTube Thumbnail Downloader + Comment Picker

ThumbGrab downloads **high-quality YouTube thumbnails** (JPG / PNG / GIF) from a video link, and picks random giveaway winners from **video and community-post comments** — on Windows and Android, with **no API key** required.

- **Windows:** download the ready-to-run app from the [v2.0.0 release](https://github.com/xflyerssr01-byte/thumbgrab/releases/tag/v2.0.0) (`ThumbGrab-v2.0.0-windows.zip` — unzip and run `ThumbGrab.exe`, no Python needed), or run from source with `python main.py`.
- **Android:** install `ThumbGrab-v2.0.0-android.apk` from the same release (Capacitor app; source in `mobile/`).
- Earlier builds remain available in the [v1.0.0 release](https://github.com/xflyerssr01-byte/thumbgrab/releases/tag/v1.0.0).

## Features
- Paste a YouTube link (supports `youtube.com/watch`, `youtu.be`, Shorts, embed, and raw video IDs)
- Automatically picks the best available quality (`maxresdefault` → `sddefault` → `hqdefault` → ...)
- In-app preview before downloading
- Saves the original thumbnail bytes to disk (lossless / no compression)
- Shows video ID, resolution, format, and file size
- **Download in any format**: after fetching a thumbnail from a YouTube link, choose **JPG / PNG / GIF** and download it directly in that format. JPG keeps the original bytes (no recompression); PNG conversion is pixel-lossless; GIF uses an adaptive palette
- **Comment Picker**: paste a video or community-post link to fetch its comments (unique-users and include-replies options, live progress), then randomly pick a giveaway winner with an animated draw. On Android this uses a native WebView harvester (adapted from the CommunityPicker app’s `extractor.js`); on Windows the Python backend fetches via Innertube — no API key needed on either platform

## Tech
- **Backend:** Python (thumbnail fetch + URL parsing + original-bytes save)
- **Frontend:** HTML/CSS/JS (loaded inside a PyQt5 WebEngine window)
- **Desktop shell:** PyQt5 + QtWebEngine

## Setup
1. Install Python 3.10+ (3.12 recommended).
2. Install dependencies:

   ```bash
   pip install -r requirements.txt
   ```

## Run
```bash
python main.py
```

## Notes
- The app downloads the image directly from YouTube's thumbnail CDN (`img.youtube.com`) and saves the exact bytes it receives.
- If a video does not have a `maxresdefault` thumbnail, the app automatically falls back to the next best available size.
- Some videos may only provide lower-resolution thumbnails (this depends on what YouTube has published for that video).

## Project structure
```text
E:\Prodigi
├─ main.py            # Python backend + desktop window
├─ requirements.txt
├─ README.md
├─ web/
│  ├─ index.html      # Desktop UI layout (thumbnail + comment picker tabs)
│  ├─ style.css       # Styling
│  └─ app.js          # UI logic / bridge to Python
└─ mobile/             # Android (Capacitor) app
   ├─ www/             # Standalone web UI (fetch/convert in-browser)
   └─ android/         # Native project incl. CommentHarvesterPlugin + extractor.js
```
