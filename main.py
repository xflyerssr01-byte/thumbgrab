import base64
import html
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import xml.etree.ElementTree as ET
from urllib.parse import parse_qs, urlparse

import requests
from PIL import Image

# Preload faster-whisper's native runtime (ctranslate2) BEFORE importing
# QtWebEngine: creating a Whisper model after QtWebEngine has loaded crashes
# the process on Windows (native access violation). Optional dependency:
# when it is missing, transcription falls back to other engines.
_FW_PRELOAD_ERROR = ""
try:
    import faster_whisper  # noqa: F401
except Exception as _fw_err:  # noqa: F841
    _FW_PRELOAD_ERROR = repr(_fw_err)

# Transcription engine lives in transcriber.py (Qt-free) so it can also run
# stand-alone as the isolated worker process (transcribe_worker.py).
from transcriber import (  # noqa: E402
    _WorkerUnavailable,
    TRANSCRIBE_WORKER_FLAG,
    _clean_caption_text,
    _segments_to_srt,
    _segments_to_text,
    transcribe_media_path,
    transcribe_url,
)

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


# ---------------- Comment Picker (no API key, via Innertube) ----------------

PICKER_FALLBACK_KEY = "AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8"
PICKER_FALLBACK_VERSION = "2.20261217.11.00"
PICKER_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"
)


def extract_post_id(url: str):
    if not url:
        return None
    m = re.search(r"/post/([A-Za-z0-9_-]+)", url)
    return m.group(1) if m else None


def _picker_session():
    session = requests.Session()
    session.headers.update({"User-Agent": PICKER_UA, "Accept-Language": "en-US,en;q=0.9"})
    return session


def _innertube_config(session, seed_url=None, html=None):
    key, version, visitor = "", "", ""
    if html is None and seed_url:
        try:
            resp = session.get(seed_url, timeout=20)
            html = resp.text if resp.status_code == 200 else ""
        except Exception:
            html = ""
    if html:
        m = re.search(r'"INNERTUBE_API_KEY"\s*:\s*"([^"]+)"', html)
        if m:
            key = m.group(1)
        m = re.search(r'"INNERTUBE_CLIENT_VERSION"\s*:\s*"([^"]+)"', html)
        if m:
            version = m.group(1)
        m = re.search(r'"visitorData"\s*:\s*"([^"]+)"', html)
        if m:
            visitor = m.group(1)
    return {
        "key": key or PICKER_FALLBACK_KEY,
        "version": version or PICKER_FALLBACK_VERSION,
        "visitorData": visitor or "",
    }


def _innertube_context(cfg):
    client = {
        "clientName": "WEB",
        "clientVersion": cfg["version"],
        "platform": "DESKTOP",
        "hl": "en",
        "gl": "US",
    }
    if cfg.get("visitorData"):
        client["visitorData"] = cfg["visitorData"]
    return {"client": client}


def _innertube_post(session, cfg, endpoint, body):
    url = f"https://www.youtube.com/youtubei/v1/{endpoint}?key={cfg['key']}&prettyPrint=false"
    payload = {"context": _innertube_context(cfg)}
    payload.update(body)
    resp = session.post(url, json=payload, timeout=30)
    if resp.status_code != 200:
        raise ValueError(f"YouTube request failed (HTTP {resp.status_code}).")
    return resp.json()


def _text_value(v) -> str:
    if not isinstance(v, dict):
        return ""
    if isinstance(v.get("simpleText"), str):
        return v["simpleText"]
    if isinstance(v.get("content"), str):
        return v["content"]
    runs = v.get("runs")
    if isinstance(runs, list):
        return "".join(r.get("text", "") if isinstance(r, dict) else "" for r in runs)
    return ""


def _collect_classic_comments(data, include_replies):
    out = []
    seen = set()

    def walk(node, in_replies):
        if isinstance(node, dict):
            cr = node.get("commentRenderer")
            if isinstance(cr, dict) and isinstance(cr.get("authorText"), dict) and id(cr) not in seen:
                seen.add(id(cr))
                name = _text_value(cr.get("authorText"))
                ep = (cr.get("authorEndpoint") or {}).get("browseEndpoint") or {}
                if name and (not in_replies or include_replies):
                    out.append({
                        "author": name,
                        "channel": ep.get("browseId", "") or "",
                        "text": _text_value(cr.get("contentText")).strip(),
                        "time": _text_value(cr.get("publishedTimeText")),
                    })
            for k, v in node.items():
                walk(v, in_replies or k == "replies")
        elif isinstance(node, list):
            for x in node:
                walk(x, in_replies)

    walk(data, False)
    return out


def _collect_entity_comments(data, include_replies):
    out = []

    def walk(node):
        if isinstance(node, dict):
            p = node.get("commentEntityPayload")
            if isinstance(p, dict) and isinstance(p.get("properties"), dict):
                props = p["properties"]
                author = p.get("author") or props.get("author") or {}
                if not isinstance(author, dict):
                    author = {}
                name = author.get("displayName") or props.get("authorButtonA11y") or ""
                level = props.get("replyLevel") if isinstance(props.get("replyLevel"), int) else 0
                content = props.get("content") if isinstance(props.get("content"), dict) else {}
                if name and (level == 0 or include_replies):
                    out.append({
                        "author": name,
                        "channel": author.get("channelId", "") or "",
                        "text": (content.get("content") or "").strip(),
                        "time": props.get("publishedTime") or "",
                    })
            for v in node.values():
                walk(v)
        elif isinstance(node, list):
            for x in node:
                walk(x)

    walk(data)
    return out


def _parse_comments_response(data, include_replies):
    merged = _collect_classic_comments(data, include_replies) + _collect_entity_comments(data, include_replies)
    seen = set()
    out = []
    for c in merged:
        k = (c["channel"] or c["author"]) + "|" + c["text"] + "|" + c["time"]
        if k in seen:
            continue
        seen.add(k)
        out.append(c)
    return out


def _find_token_in(node) -> str:
    if isinstance(node, dict):
        cc = node.get("continuationCommand")
        if isinstance(cc, dict) and isinstance(cc.get("token"), str):
            return cc["token"]
        ncd = node.get("nextContinuationData")
        if isinstance(ncd, dict) and isinstance(ncd.get("continuation"), str):
            return ncd["continuation"]
        for v in node.values():
            t = _find_token_in(v)
            if t:
                return t
    elif isinstance(node, list):
        for x in node:
            t = _find_token_in(x)
            if t:
                return t
    return ""


def _continuation_item_tokens(node) -> list:
    toks = []

    def walk(n):
        if isinstance(n, dict):
            for k, v in n.items():
                if k == "continuationItemRenderer":
                    t = _find_token_in(v)
                    if t:
                        toks.append(t)
                walk(v)
        elif isinstance(n, list):
            for x in n:
                walk(x)

    walk(node)
    return toks


def _last_continuation_token(data) -> str:
    toks = _continuation_item_tokens(data)
    return toks[-1] if toks else ""


def _comments_panel_token(data) -> str:
    panels = data.get("engagementPanels") if isinstance(data, dict) else None
    if not isinstance(panels, list):
        return ""
    for wanted in ("comment", "sortFilterSubMenuRenderer"):
        for panel in panels:
            if not isinstance(panel, dict):
                continue
            renderer = panel.get("engagementPanelSectionListRenderer")
            if not isinstance(renderer, dict):
                continue
            if wanted == "comment":
                if "comment" not in str(renderer.get("targetId") or "").lower():
                    continue
            elif "sortFilterSubMenuRenderer" not in json.dumps(renderer):
                continue
            toks = _continuation_item_tokens(renderer.get("content") or renderer)
            if toks:
                return toks[0]
    return ""


def _generate_comment_continuation(vid: str) -> str:
    idb = vid.encode()
    n = len(idb)
    inner = bytes([0x22, n]) + idb + bytes([0x30, 0x00, 0x78, 0x02])
    field4 = bytes([0x22, len(inner)]) + inner
    field6 = field4 + bytes([0x30, 0x00])
    raw = (
        bytes([0x12, 2 + n, 0x12, n]) + idb
        + bytes([0x18, 0x06])
        + bytes([0x32, len(field6)]) + field6
        + bytes([0x42, 0x10]) + b"comments-section"
    )
    return base64.b64encode(raw).decode()


def _build_post_detail_params(channel_id: str, post_id: str) -> str:
    def field(tag, data: bytes) -> bytes:
        return bytes([tag, len(data)]) + data

    inner = field(0x12, channel_id.encode()) + field(0x1A, post_id.encode()) + field(0x5A, channel_id.encode())
    outer = bytes([0xC2, 0x03, len(inner)]) + inner
    return base64.b64encode(outer).decode()


def build_participants(comments, unique_only):
    order = []
    by_key = {}
    for idx, c in enumerate(comments):
        base = c.get("channel") or c.get("author") or f"user{idx}"
        key = base if unique_only else f"{base}::{idx}"
        entry = by_key.get(key)
        if entry is None:
            entry = {
                "name": c.get("author") or "Unknown",
                "count": 0,
                "sampleText": c.get("text") or "",
            }
            by_key[key] = entry
            order.append(entry)
        entry["count"] += 1
        if not entry["sampleText"] and c.get("text"):
            entry["sampleText"] = c["text"]
    return order


def fetch_comments_innertube(mode, pid, include_replies, progress_cb=None, max_pages=25):
    """Fetch comments without any API key (video: /next, post: /browse)."""
    session = _picker_session()
    is_post = mode == "community"
    seed_url = f"https://www.youtube.com/post/{pid}" if is_post else f"https://www.youtube.com/watch?v={pid}"

    channel_id = ""
    cfg = None
    if is_post:
        try:
            page_resp = session.get(seed_url, timeout=30)
            page_html = page_resp.text if page_resp.status_code == 200 else ""
        except Exception:
            page_html = ""
        if not page_html:
            raise ValueError("Could not load the community post page. Check the link and your connection, then try again.")
        m = re.search(r'"browseId"\s*:\s*"(UC[0-9A-Za-z_-]{22})"', page_html)
        if not m:
            raise ValueError("Could not identify the post author channel from that link.")
        channel_id = m.group(1)
        cfg = _innertube_config(session, html=page_html)
    else:
        cfg = _innertube_config(session, seed_url=seed_url)

    seen = set()
    all_comments = []

    def push_all(batch):
        added = 0
        for c in batch:
            k = (c["channel"] or c["author"]) + "|" + c["text"] + "|" + c["time"]
            if k in seen:
                continue
            seen.add(k)
            all_comments.append(c)
            added += 1
        return added

    def run_loop(start_token, preferred):
        token = start_token
        pages = 0
        while token and pages < max_pages:
            response = None
            batch = []
            endpoints = ["browse", "next"] if preferred == "browse" else ["next", "browse"]
            for ep in endpoints:
                try:
                    r = _innertube_post(session, cfg, ep, {"continuation": token})
                    parsed = _parse_comments_response(r, include_replies)
                    if parsed:
                        response = r
                        batch = parsed
                        break
                    if response is None:
                        response = r
                except Exception:
                    continue
            if response is None:
                break
            added = push_all(batch)
            pages += 1
            if progress_cb:
                progress_cb(min(92, 8 + pages * 9), f"Fetched {len(all_comments)} comments so far…")
            next_tok = _last_continuation_token(response)
            if not next_tok or next_tok == token:
                break
            token = next_tok
            if added == 0 and pages > 1:
                break

    if is_post:
        params = _build_post_detail_params(channel_id, pid)
        detail = _innertube_post(session, cfg, "browse", {"browseId": "FEpost_detail", "params": params})
        push_all(_parse_comments_response(detail, include_replies))
        start_token = _last_continuation_token(detail)
        if start_token:
            run_loop(start_token, "browse")
    else:
        run_loop(_generate_comment_continuation(pid), "next")
        if not all_comments:
            try:
                watch = _innertube_post(session, cfg, "next", {"videoId": pid})
                panel_token = _comments_panel_token(watch)
                if panel_token:
                    run_loop(panel_token, "next")
            except Exception:
                pass

    if not all_comments:
        if is_post:
            raise ValueError(
                "No comments could be fetched from that post (it may have comments turned off, "
                "or YouTube blocked the request). Try another post link."
            )
        raise ValueError(
            "No comments could be fetched from that video (comments may be turned off, "
            "or YouTube blocked the request). Try another video link."
        )
    return all_comments


class Backend(QObject):
    """Bridge exposed to the HTML/JS frontend via QWebChannel."""

    thumbnailReady = pyqtSignal(str)  # JSON payload
    saveFinished = pyqtSignal(str)  # JSON payload
    pickerProgress = pyqtSignal(str)  # JSON payload {pct, text}
    pickerReady = pyqtSignal(str)  # JSON payload
    transcribeProgress = pyqtSignal(str)  # JSON payload {pct, text}
    transcribeReady = pyqtSignal(str)  # JSON payload
    transcribeFileChosen = pyqtSignal(str)  # JSON payload {ok, cancelled, path, name, size_bytes}
    transcriptSaveFinished = pyqtSignal(str)  # JSON payload

    def __init__(self, parent=None):
        super().__init__(parent)
        self._lock = threading.Lock()
        self._current = None  # holds latest fetched thumbnail dict (with bytes)
        self._transcript = None  # holds latest transcript dict (text/srt/title)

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


    # ---------- Comment Picker ----------

    @pyqtSlot(str, bool, bool)
    def fetchPickerComments(self, url: str, include_replies: bool, unique_only: bool):
        """Fetch video/post comments in a background thread (no API key)."""
        thread = threading.Thread(
            target=self._picker_worker,
            args=(url or "", bool(include_replies), bool(unique_only)),
            daemon=True,
        )
        thread.start()

    def _picker_worker(self, url: str, include_replies: bool, unique_only: bool):
        post_id = extract_post_id(url)
        video_id = extract_video_id(url)
        if post_id:
            mode, pid = "community", post_id
        elif video_id:
            mode, pid = "video", video_id
        else:
            self.pickerReady.emit(
                json.dumps({
                    "ok": False,
                    "error": "Paste a YouTube video link (watch/shorts) or a community post link (contains /post/…).",
                })
            )
            return

        def progress(pct, text):
            self.pickerProgress.emit(json.dumps({"pct": int(pct), "text": text}))

        try:
            comments = fetch_comments_innertube(mode, pid, include_replies, progress)
        except Exception as e:
            self.pickerReady.emit(json.dumps({"ok": False, "error": str(e)}))
            return

        participants = build_participants(comments, unique_only)
        self.pickerReady.emit(
            json.dumps({
                "ok": True,
                "total": len(comments),
                "unique": bool(unique_only),
                "participants": participants,
            })
        )

    # ---------- Transcription (added) ----------

    @pyqtSlot()
    def pickTranscribeFile(self):
        """Open the native file picker (runs on the GUI thread via the web channel)."""
        videos = os.path.join(os.path.expanduser("~"), "Videos")
        downloads = os.path.join(os.path.expanduser("~"), "Downloads")
        start_dir = videos if os.path.isdir(videos) else (downloads if os.path.isdir(downloads) else os.path.expanduser("~"))
        path, _ = QFileDialog.getOpenFileName(
            None,
            "Choose a video or audio file to transcribe",
            start_dir,
            "Media files (*.mp4 *.mkv *.mov *.avi *.webm *.m4v *.mp3 *.wav *.m4a *.flac *.ogg *.aac *.opus *.aiff);;All Files (*)",
        )
        if not path:
            self.transcribeFileChosen.emit(json.dumps({"ok": False, "cancelled": True}))
            return
        try:
            size_bytes = os.path.getsize(path)
        except OSError:
            size_bytes = 0
        self.transcribeFileChosen.emit(
            json.dumps({
                "ok": True,
                "path": path,
                "name": os.path.basename(path),
                "size_bytes": size_bytes,
            })
        )

    @pyqtSlot(str, str, str)
    def transcribeFile(self, path: str, language: str, model: str):
        """Transcribe a chosen local file in a background thread."""
        thread = threading.Thread(
            target=self._transcribe_worker,
            args=("file", path or "", language or "", model or "small"),
            daemon=True,
        )
        thread.start()

    @pyqtSlot(str, str, str)
    def transcribeUrl(self, url: str, language: str, model: str):
        """Transcribe from a link (YouTube captions or direct media) in a background thread."""
        thread = threading.Thread(
            target=self._transcribe_worker,
            args=("url", url or "", language or "", model or "small"),
            daemon=True,
        )
        thread.start()

    def _run_transcription_subprocess(self, kind, value, language, model, progress):
        """Run the transcription in an isolated child process; return its result dict.

        Raises _WorkerUnavailable when the child cannot be started/run (the
        caller then retries in-process) and ValueError with the worker's own
        error message when the job itself failed.
        """
        tmp_dir = tempfile.mkdtemp(prefix="thumbgrab-transcribe-job-")
        try:
            cfg_path = os.path.join(tmp_dir, "job.json")
            result_path = os.path.join(tmp_dir, "result.json")
            with open(cfg_path, "w", encoding="utf-8") as f:
                json.dump(
                    {
                        "kind": kind,
                        "value": value,
                        "language": language or "",
                        "model": model or "small",
                        "result_path": result_path,
                    },
                    f,
                )
            if getattr(sys, "frozen", False):
                worker_exe = os.path.join(
                    os.path.dirname(sys.executable), "ThumbGrabTranscribeWorker.exe"
                )
                cmd = [worker_exe, TRANSCRIBE_WORKER_FLAG, cfg_path]
            else:
                script = os.path.join(os.path.dirname(os.path.abspath(__file__)), "transcribe_worker.py")
                cmd = [sys.executable, script, TRANSCRIBE_WORKER_FLAG, cfg_path]
            try:
                proc = subprocess.Popen(
                    cmd,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.STDOUT,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                )
            except Exception as e:
                raise _WorkerUnavailable(str(e))
            tail = []
            try:
                for line in proc.stdout:
                    line = (line or "").rstrip("\r\n")
                    if line.startswith("PROGRESS\t"):
                        parts = line.split("\t", 2)
                        if len(parts) == 3:
                            try:
                                progress(int(parts[1]), parts[2])
                            except Exception:
                                pass
                    elif line.strip():
                        tail.append(line)
                        del tail[:-5]
                proc.wait()
            except Exception as e:
                try:
                    proc.kill()
                except Exception:
                    pass
                raise _WorkerUnavailable(str(e))
            if proc.stdout:
                proc.stdout.close()
            if not os.path.isfile(result_path):
                raise _WorkerUnavailable(
                    f"transcription worker exited ({proc.returncode}) without a result"
                    + (f": {' '.join(tail)}" if tail else "")
                )
            with open(result_path, encoding="utf-8") as f:
                payload = json.load(f)
            if not payload.get("ok"):
                raise ValueError(payload.get("error") or "Transcription failed.")
            payload.pop("ok", None)
            return payload
        finally:
            shutil.rmtree(tmp_dir, ignore_errors=True)

    def _transcribe_worker(self, kind, value, language, model):
        def progress(pct, text):
            self.transcribeProgress.emit(json.dumps({"pct": int(pct), "text": text}))

        try:
            try:
                progress(5, "Preparing your file…" if kind == "file" else "Preparing your link…")
                result = self._run_transcription_subprocess(kind, value, language, model, progress)
            except _WorkerUnavailable:
                # Child process unavailable — fall back to running it here.
                if kind == "file":
                    result = transcribe_media_path(value, language, model, progress)
                    result.setdefault("source_label", f"File · {os.path.basename(value)}")
                else:
                    result = transcribe_url(value, language, model, progress)
        except Exception as e:
            with self._lock:
                self._transcript = None
            self.transcribeReady.emit(json.dumps({"ok": False, "error": str(e)}))
            return

        segments = result.get("segments") or []
        clean_segments = [
            {
                "start": float(s.get("start", 0)),
                "end": float(s.get("end", 0)),
                "text": _clean_caption_text(s.get("text", "")),
            }
            for s in segments
            if _clean_caption_text(s.get("text", ""))
        ]
        text = _segments_to_text(clean_segments)
        srt = _segments_to_srt(clean_segments)
        if not text:
            with self._lock:
                self._transcript = None
            self.transcribeReady.emit(
                json.dumps({"ok": False, "error": "No speech could be recognised in that media."})
            )
            return

        title = result.get("title") or "transcript"
        source_label = result.get("source_label") or ""
        with self._lock:
            self._transcript = {"text": text, "srt": srt, "title": title, "source_label": source_label}

        progress(100, "Done.")
        self.transcribeReady.emit(
            json.dumps({
                "ok": True,
                "text": text,
                "srt": srt,
                "segments": clean_segments,
                "language": result.get("language") or (language or ""),
                "engine": result.get("engine") or "",
                "duration": result.get("duration") or (clean_segments[-1]["end"] if clean_segments else 0),
                "title": title,
                "source_label": source_label,
            })
        )

    @pyqtSlot(str)
    def saveTranscript(self, kind: str):
        """Save the latest transcript as .txt or .srt (GUI-thread slot)."""
        kind = (kind or "txt").lower()
        if kind not in ("txt", "srt"):
            kind = "txt"
        with self._lock:
            transcript = dict(self._transcript) if self._transcript else None
        if not transcript:
            self.transcriptSaveFinished.emit(json.dumps({"ok": False, "error": "No transcript to save yet."}))
            return

        stem = re.sub(r"[^A-Za-z0-9._-]+", "-", os.path.splitext(os.path.basename(transcript.get("title") or "transcript"))[0]).strip("-")
        default_name = f"{stem or 'transcript'}.{'txt' if kind == 'txt' else 'srt'}"
        downloads = os.path.join(os.path.expanduser("~"), "Downloads")
        start_dir = downloads if os.path.isdir(downloads) else os.path.expanduser("~")
        start_path = os.path.join(start_dir, default_name)
        flt = "Text file (*.txt)" if kind == "txt" else "Subtitles (*.srt)"
        path, _ = QFileDialog.getSaveFileName(None, f"Save transcript as {kind.upper()}", start_path, flt + ";;All Files (*.*)")
        if not path:
            self.transcriptSaveFinished.emit(json.dumps({"ok": False, "cancelled": True}))
            return
        content = transcript["text"] if kind == "txt" else transcript["srt"]
        try:
            with open(path, "w", encoding="utf-8") as f:
                f.write(content)
        except Exception as e:
            self.transcriptSaveFinished.emit(json.dumps({"ok": False, "error": str(e)}))
            return
        self.transcriptSaveFinished.emit(
            json.dumps({
                "ok": True,
                "path": path,
                "format": kind.upper(),
                "size_bytes": len(content.encode("utf-8")),
            })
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
