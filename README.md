# YouTube Thumbnail Grabber (Desktop)

A small Windows desktop app that extracts the **highest-quality available YouTube thumbnail** from a video URL and lets you save the **original image file** (no re-encoding, no compression).

## Features
- Paste a YouTube link (supports `youtube.com/watch`, `youtu.be`, Shorts, embed, and raw video IDs)
- Automatically picks the best available quality (`maxresdefault` → `sddefault` → `hqdefault` → ...)
- In-app preview before downloading
- Saves the original thumbnail bytes to disk (lossless / no compression)
- Shows video ID, resolution, format, and file size
- **Download in any format**: after fetching a thumbnail from a YouTube link, choose **JPG / PNG / GIF** and download it directly in that format. JPG keeps the original bytes (no recompression); PNG conversion is pixel-lossless; GIF uses an adaptive palette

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
└─ web/
   ├─ index.html      # UI layout
   ├─ style.css       # Styling
   └─ app.js          # UI logic / bridge to Python
```
