# ThumbGrab — YouTube Thumbnail Downloader + Comment Picker + Transcriber

ThumbGrab downloads **high-quality YouTube thumbnails** (JPG / PNG / GIF) from a video link, picks random giveaway winners from **video and community-post comments**, and **transcribes videos** from a file upload or a link — on Windows and Android, with **no API key** required.

- **Windows:** download the ready-to-run app from the [v3.0.0 release](https://github.com/xflyerssr01-byte/thumbgrab/releases/tag/v3.0.0) (`ThumbGrab-v3.0.0-windows.zip` — unzip and run `ThumbGrab.exe`, no Python needed; transcription runs via the bundled `ThumbGrabTranscribeWorker.exe`, keep the two together), or run from source with `python main.py`.
- **Android:** install [`ThumbGrab-v3.3.6-android.apk`](https://github.com/xflyerssr01-byte/thumbgrab/releases/download/v3.3.6/ThumbGrab-v3.3.6-android.apk) (Capacitor app; source in `mobile/`). v3.3.6 transcribes natively on-device with [whisper.cpp](https://github.com/ggml-org/whisper.cpp) (C++, via JNI; sources in the `mobile/android/thirdparty/whisper.cpp` submodule): the **Whisper base q8_0 model (~82 MB) and Silero VAD are built into the APK**, so transcription works offline immediately after install with no model download; audio is extracted with Android's MediaExtractor/MediaCodec (WAV files use a direct reader), silence is skipped with the built-in Silero VAD, and the audio is transcribed offline in streaming chunks with timestamps, live progress, and a **live in-app transcript preview** that grows as each chunk finishes - for uploaded files (handles MKV/MP4/WebM/MP3/…) and for YouTube links with **or without** captions (captions first, else the audio track is downloaded and transcribed). v3.3.6 also includes the v3.3.5 fixes: GGML model magic validation (`lmgg` little-endian) and a MediaCodec buffer-offset bug. A refresh button (top-right) reloads the app back to its default screen.
- Earlier builds remain available in the [v3.0.0](https://github.com/xflyerssr01-byte/thumbgrab/releases/tag/v3.0.0), [v2.0.0](https://github.com/xflyerssr01-byte/thumbgrab/releases/tag/v2.0.0) and [v1.0.0](https://github.com/xflyerssr01-byte/thumbgrab/releases/tag/v1.0.0) releases.

## Features
- Paste a YouTube link (supports `youtube.com/watch`, `youtu.be`, Shorts, embed, and raw video IDs)
- Automatically picks the best available quality (`maxresdefault` → `sddefault` → `hqdefault` → ...)
- In-app preview before downloading
- Saves the original thumbnail bytes to disk (lossless / no compression)
- Shows video ID, resolution, format, and file size
- **Download in any format**: after fetching a thumbnail from a YouTube link, choose **JPG / PNG / GIF** and download it directly in that format. JPG keeps the original bytes (no recompression); PNG conversion is pixel-lossless; GIF uses an adaptive palette
- **Comment Picker**: paste a video or community-post link to fetch its comments (unique-users and include-replies options, live progress), then randomly pick a giveaway winner with an animated draw. On Android this uses a native WebView harvester (adapted from the CommunityPicker app’s `extractor.js`); on Windows the Python backend fetches via Innertube — no API key needed on either platform
- **Transcribe my video** (Windows + Android): a button below the Comment Picker (or the **Transcribe** tab) opens the transcriber, which immediately asks you to choose a video/audio file — or switch to **Link** and paste a URL. YouTube links (watch / Shorts / `youtu.be`) are transcribed from the video's caption tracks when available (on Windows: direct timedtext, then yt-dlp captions, then yt-dlp audio + Whisper; on Android: captions via the ANDROID_VR player client). Direct media links (Windows) and uploaded files are transcribed locally with Whisper — on Windows the audio is extracted with ffmpeg (or PyAV when ffmpeg is absent) into 10-minute 16 kHz mono chunks and transcribed with faster-whisper (greedy decoding, VAD on; if you set the `GROQ_API_KEY` environment variable, Groq's whisper-large-v3-turbo is used for the chunks instead — no key is required); on Android a native plugin (`AudioTranscribePlugin`) extracts audio via MediaExtractor/MediaCodec, skips silence with Silero VAD, and transcribes it offline in streaming chunks with whisper.cpp (C++/JNI, multilingual base model ~82 MB downloads once on first use, with a live in-app transcript preview; the JS transformers.js Whisper remains as a browser-preview fallback). Results show timed segments plus the full transcript, with **Copy** and **Download .txt / .srt** (saved to Documents on Android). The thumbnail downloader and comment picker code are unchanged on both platforms

## Tech
- **Backend:** Python (thumbnail fetch + URL parsing + original-bytes save + transcription via YouTube caption tracks / local faster-whisper)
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

## Build the packaged apps

**Windows exe** (bundles the UI plus `transcribe_worker.py` as a second exe):
```bash
pip install pyinstaller
pyinstaller ThumbGrab.spec   # outputs dist\ThumbGrab\ (ThumbGrab.exe + ThumbGrabTranscribeWorker.exe)
```

**Android APK** (needs JDK 21 — Gradle toolchains require exactly 21; Android Studio's bundled JBR also works if it is 21.x — plus NDK 26.3 + CMake 3.22.1 from the SDK manager for the whisper.cpp C++ build):
```bash
git submodule update --init   # whisper.cpp sources (mobile/android/thirdparty/whisper.cpp)
cd mobile
npm install
npx cap sync android
# Windows (PowerShell):  $env:JAVA_HOME = "<path-to-jdk-21>"
cd android
gradlew.bat assembleRelease   # unsigned APK in app\build\outputs\apk\release\
# sign it (debug key shown; use your own release keystore for store builds):
%LOCALAPPDATA%\Android\Sdk\build-tools\<ver>\apksigner.bat sign --ks %USERPROFILE%\.android\debug.keystore --ks-pass pass:android --key-pass pass:android --out ..\ThumbGrab-v3.0.0-android.apk app\build\outputs\apk\release\app-release-unsigned.apk
```

## Notes
- The app downloads the image directly from YouTube's thumbnail CDN (`img.youtube.com`) and saves the exact bytes it receives.
- If a video does not have a `maxresdefault` thumbnail, the app automatically falls back to the next best available size.
- Some videos may only provide lower-resolution thumbnails (this depends on what YouTube has published for that video).

## Project structure
```text
E:\Prodigi
├─ main.py            # Python backend + desktop window
├─ transcriber.py     # Qt-free transcription engine (YouTube captions / Whisper)
├─ transcribe_worker.py # isolated worker entry point (dev: python transcribe_worker.py; frozen: ThumbGrabTranscribeWorker.exe)
├─ requirements.txt
├─ README.md
├─ web/
│  ├─ index.html      # Desktop UI layout (thumbnail + comment picker + transcribe tabs)
│  ├─ style.css       # Styling
│  └─ app.js          # UI logic / bridge to Python
└─ mobile/             # Android (Capacitor) app
   ├─ www/             # Standalone web UI (fetch/convert in-browser)
   └─ android/         # Native project incl. CommentHarvesterPlugin + extractor.js
```
