import base64
import io
import json
import os
import re
import sys
import threading
from urllib.parse import parse_qs, urlparse

import requests
from PIL import Image
from PyQt5.QtCore import QObject, QUrl, pyqtSignal, pyqtSlot, Qt
from PyQt5.QtGui import QIcon
from PyQt5.QtWebChannel import QWebChannel
from PyQt5.QtWebEngineWidgets import QWebEngineView
from PyQt5.QtWidgets import QApplication, QFileDialog, QMainWindow

APP_TITLE = "YouTube Thumbnail Grabber"

# Preferred order: highest quality first. We verify the image is real (not the
# tiny placeholder YouTube returns for missing thumbnails).
THUMBNAIL_CANDIDATES = [
    ("maxresdefault", "jpg"),
    ("sddefault", "jpg"),
    ("hqdefault", "jpg"),
    ("mqdefault", "jpg"),
    ("default", "jpg"),
]


def extract_video_id(url: str):
    """Extract a YouTube video ID from common URL formats."""
    if not url:
        return None
    url = url.strip()

    # Raw ID (11 chars)
    if re.fullmatch(r"[A-Za-z0-9_-]{11}", url):
        return url

    try:
        parsed = urlparse(url)
    except Exception:
        return None

    host = (parsed.hostname or "").lower()
    path = parsed.path or ""

    # youtu.be/<id>
    if host in {"youtu.be", "www.youtu.be"}:
        vid = path.lstrip("/").split("/")[0]
        return vid if re.fullmatch(r"[A-Za-z0-9_-]{11}", vid or "") else None

    # youtube.com / m.youtube.com / music.youtube.com / www.youtube.com
    youtube_hosts = {
        "youtube.com",
        "www.youtube.com",
        "m.youtube.com",
        "music.youtube.com",
        "youtube-nocookie.com",
        "www.youtube-nocookie.com",
    }
    if host in youtube_hosts:
        # /watch?v=<id>
        if path == "/watch":
            vid = parse_qs(parsed.query).get("v", [None])[0]
            return vid if re.fullmatch(r"[A-Za-z0-9_-]{11}", vid or "") else None

        # /shorts/<id>, /embed/<id>, /v/<id>, /live/<id>
        m = re.match(r"^/(shorts|embed|v|live)/([A-Za-z0-9_-]{11})", path)
        if m:
            return m.group(2)

        # /watch/<id> (rare)
        m = re.match(r"^/watch/([A-Za-z0-9_-]{11})", path)
        if m:
            return m.group(1)

    return None


def fetch_best_thumbnail(video_id: str, timeout: int = 15) -> dict:
    """Download the highest-quality available thumbnail. Returns bytes + meta."""
    session = requests.Session()
    session.headers.update(
        {
            "User-Agent": (
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                "AppleWebKit/537.36 (KHTML, like Gecko) "
                "Chrome/124.0 Safari/537.36"
            )
        }
    )

    last_error = None
    for name, ext in THUMBNAIL_CANDIDATES:
        url = f"https://img.youtube.com/vi/{video_id}/{name}.{ext}"
        try:
            resp = session.get(url, timeout=timeout)
        except Exception as e:
            last_error = str(e)
            continue

        if resp.status_code != 200:
            last_error = f"HTTP {resp.status_code} for {name}"
            continue

        content = resp.content
        if not content:
            last_error = f"Empty response for {name}"
            continue

        # YouTube sometimes returns a small gray placeholder for missing maxres.
        # Detect it by checking actual image dimensions.
        try:
            img = Image.open(io.BytesIO(content))
            width, height = img.size
        except Exception:
            # If we can't parse it, skip.
            last_error = f"Unrecognized image for {name}"
            continue

        # The placeholder is typically 120x90. Accept anything meaningfully larger.
        if width <= 120 and height <= 90:
            last_error = f"Placeholder image for {name}"
            continue

        mime = "image/jpeg" if ext.lower() in {"jpg", "jpeg"} else f"image/{ext.lower()}"
        return {
            "ok": True,
            "video_id": video_id,
            "quality": name,
            "width": width,
            "height": height,
            "mime": mime,
            "ext": ext,
            "bytes": content,
            "source_url": url,
            "size_bytes": len(content),
        }

    return {"ok": False, "error": last_error or "No thumbnail found for this video."}


CONVERT_FORMATS = {"PNG": "png", "JPEG": "jpg", "GIF": "gif"}


def _flatten_on_white(img):
    """Return an RGB copy of img, compositing any transparency onto white."""
    if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
        rgba = img.convert("RGBA")
        background = Image.new("RGB", rgba.size, (255, 255, 255))
        background.paste(rgba, mask=rgba.split()[3])
        return background
    return img.convert("RGB")


def convert_image_bytes(data: bytes, out_format: str) -> dict:
    """Convert image bytes to PNG/JPEG/GIF.

    Same-format requests return the original bytes untouched (so an animated
    GIF keeps its animation). Other formats convert the first frame.
    PNG output is pixel-lossless; JPEG output is lossy by nature (quality 95).
    """
    out_format = (out_format or "PNG").upper()
    if out_format == "JPG":
        out_format = "JPEG"
    if out_format not in CONVERT_FORMATS:
        raise ValueError("Unsupported output format. Choose PNG, JPG, or GIF.")

    with Image.open(io.BytesIO(data)) as img:
        src_format = (img.format or "").upper()
        width, height = img.size
        if src_format == out_format:
            return {"bytes": data, "width": width, "height": height, "format": out_format}

        # First frame only when the target format differs.
        try:
            img.seek(0)
        except EOFError:
            pass

        if out_format == "PNG":
            if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
                converted = img.convert("RGBA")
            elif img.mode in ("RGB", "L"):
                converted = img.copy()
            elif img.mode == "P":
                converted = img.convert("RGBA")
            elif img.mode == "CMYK":
                converted = img.convert("RGB")
            else:
                converted = img.convert("RGBA")
        elif out_format == "JPEG":
            converted = img.copy() if img.mode == "L" else _flatten_on_white(img)
        else:  # GIF
            converted = _flatten_on_white(img).convert("P", palette=Image.ADAPTIVE)

        out = io.BytesIO()
        if out_format == "JPEG":
            converted.save(out, format="JPEG", quality=95)
        else:
            converted.save(out, format=out_format)

    return {"bytes": out.getvalue(), "width": width, "height": height, "format": out_format}



def _preview_data_url(img, max_size=320) -> str:
    """Small JPEG preview for the converter (preview only; saved PNG is full res)."""
    preview = img.convert("RGB")
    preview.thumbnail((max_size, max_size))
    buf = io.BytesIO()
    preview.save(buf, format="JPEG", quality=85)
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/jpeg;base64,{b64}"


class Backend(QObject):
    """Bridge exposed to the HTML/JS frontend via QWebChannel."""

    thumbnailReady = pyqtSignal(str)  # JSON payload
    saveFinished = pyqtSignal(str)  # JSON payload

    def __init__(self, parent=None):
        super().__init__(parent)
        self._lock = threading.Lock()
        self._current = None  # holds latest fetched thumbnail dict (with bytes)

    @pyqtSlot(str)
    def fetchThumbnail(self, url: str):
        """Fetch thumbnail in a background thread and emit result."""
        thread = threading.Thread(target=self._fetch_worker, args=(url,), daemon=True)
        thread.start()

    def _fetch_worker(self, url: str):
        video_id = extract_video_id(url or "")
        if not video_id:
            self.thumbnailReady.emit(
                json.dumps(
                    {
                        "ok": False,
                        "error": "Could not find a valid YouTube video ID in that URL.",
                    }
                )
            )
            return

        result = fetch_best_thumbnail(video_id)

        if not result.get("ok"):
            self.thumbnailReady.emit(json.dumps(result))
            return

        # Cache the raw bytes for saving (no recompression).
        with self._lock:
            self._current = {
                "bytes": result["bytes"],
                "ext": result["ext"],
                "video_id": result["video_id"],
                "quality": result["quality"],
            }

        b64 = base64.b64encode(result["bytes"]).decode("ascii")
        data_url = f"data:{result['mime']};base64,{b64}"

        payload = {
            "ok": True,
            "video_id": result["video_id"],
            "quality": result["quality"],
            "width": result["width"],
            "height": result["height"],
            "mime": result["mime"],
            "ext": result["ext"],
            "source_url": result["source_url"],
            "size_bytes": result["size_bytes"],
            "data_url": data_url,
        }
        self.thumbnailReady.emit(json.dumps(payload))

    @pyqtSlot(str)
    def saveThumbnail(self, out_format: str):
        """Save the fetched thumbnail in the chosen format (JPG/PNG/GIF).

        JPG keeps the original bytes untouched (no recompression); PNG/GIF
        are converted from the downloaded image at full resolution.
        """
        with self._lock:
            current = dict(self._current) if self._current else None

        if not current:
            self.saveFinished.emit(
                json.dumps({"ok": False, "error": "No thumbnail loaded yet."})
            )
            return

        out_format = (out_format or "JPG").upper()
        if out_format == "JPG":
            out_format = "JPEG"
        if out_format not in CONVERT_FORMATS:
            out_format = "JPEG"
        ext = CONVERT_FORMATS[out_format]

        default_name = f"{current['video_id']}_{current['quality']}.{ext}"
        downloads = os.path.join(os.path.expanduser("~"), "Downloads")
        start_dir = downloads if os.path.isdir(downloads) else os.path.expanduser("~")
        start_path = os.path.join(start_dir, default_name)

        filters = {
            "PNG": "PNG Image (*.png)",
            "JPEG": "JPEG Image (*.jpg *.jpeg)",
            "GIF": "GIF Image (*.gif)",
        }

        # QFileDialog must run on the GUI thread; this slot is invoked from JS
        # on the Qt thread via the web channel, so it's safe to call directly.
        path, _ = QFileDialog.getSaveFileName(
            None,
            f"Save thumbnail as {ext.upper()}",
            start_path,
            filters[out_format] + ";;All Files (*.*)",
        )

        if not path:
            self.saveFinished.emit(json.dumps({"ok": False, "cancelled": True}))
            return

        try:
            result = convert_image_bytes(current["bytes"], out_format)
            with open(path, "wb") as f:
                f.write(result["bytes"])
        except Exception as e:
            self.saveFinished.emit(json.dumps({"ok": False, "error": str(e)}))
            return

        self.saveFinished.emit(
            json.dumps(
                {
                    "ok": True,
                    "path": path,
                    "format": "JPG" if out_format == "JPEG" else out_format,
                    "size_bytes": len(result["bytes"]),
                }
            )
        )


class MainWindow(QMainWindow):
    def __init__(self):
        super().__init__()
        self.setWindowTitle(APP_TITLE)
        self.resize(928, 592)
        self.setMinimumSize(784, 544)

        self.view = QWebEngineView(self)
        self.setCentralWidget(self.view)

        self.channel = QWebChannel(self.view.page())
        self.backend = Backend(self)
        self.channel.registerObject("backend", self.backend)
        self.view.page().setWebChannel(self.channel)

        # Works both when run with Python and when frozen by PyInstaller
        # (bundled files live under sys._MEIPASS in the packaged app).
        base_dir = getattr(sys, "_MEIPASS", os.path.dirname(os.path.abspath(__file__)))
        html_path = os.path.join(base_dir, "web", "index.html")
        self.view.load(QUrl.fromLocalFile(html_path))


def main():
    # High-DPI support
    os.environ.setdefault("QT_AUTO_SCREEN_SCALE_FACTOR", "1")
    QApplication.setAttribute(Qt.AA_EnableHighDpiScaling, True)
    QApplication.setAttribute(Qt.AA_UseHighDpiPixmaps, True)

    app = QApplication(sys.argv)
    app.setApplicationName(APP_TITLE)

    window = MainWindow()
    window.show()

    sys.exit(app.exec_())


if __name__ == "__main__":
    main()
