"""Transcription engine for ThumbGrab.

Qt-free on purpose: this module also runs stand-alone as the isolated
transcription worker process (see transcribe_worker.py), so it must never
import PyQt. Small helpers duplicated from main.py (extract_video_id,
_picker_session) keep it self-contained.
"""
import html
import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
import xml.etree.ElementTree as ET
from urllib.parse import parse_qs, urlparse

import requests


PICKER_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"
)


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


def _picker_session():
    session = requests.Session()
    session.headers.update({"User-Agent": PICKER_UA, "Accept-Language": "en-US,en;q=0.9"})
    return session


# ---------------- Transcription (added — separate from thumbnail/picker) ----------------
# YouTube links: use the video's own caption tracks (no download, no API key).
# Files / direct media links: transcribe locally with Whisper when available
# (faster-whisper preferred, then openai-whisper, then SpeechRecognition).

TRANSCRIBE_MEDIA_EXTENSIONS = {
    ".mp4", ".mkv", ".mov", ".avi", ".webm", ".m4v",
    ".mp3", ".wav", ".m4a", ".flac", ".ogg", ".aac", ".opus", ".aiff", ".aif",
}
TRANSCRIBE_MAX_DOWNLOAD_BYTES = 1024 * 1024 * 1024  # 1 GB safety cap for direct links
_WHISPER_MODEL_CACHE = {}
_WHISPER_MODEL_LOCK = threading.Lock()
_SR_LANGUAGE_CODES = {
    "en": "en-US", "hi": "hi-IN", "es": "es-ES", "fr": "fr-FR", "de": "de-DE",
    "pt": "pt-PT", "it": "it-IT", "ja": "ja-JP", "ko": "ko-KR", "ar": "ar-SA",
    "ru": "ru-RU",
}


def _fmt_srt_ts(seconds: float) -> str:
    seconds = max(0.0, float(seconds or 0))
    ms = int(round((seconds - int(seconds)) * 1000))
    total = int(seconds)
    if ms >= 1000:
        ms -= 1000
        total += 1
    h, rem = divmod(total, 3600)
    m, s = divmod(rem, 60)
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


def _fmt_display_ts(seconds: float) -> str:
    total = max(0, int(float(seconds or 0)))
    h, rem = divmod(total, 3600)
    m, s = divmod(rem, 60)
    return f"{h:d}:{m:02d}:{s:02d}" if h else f"{m:02d}:{s:02d}"


def _clean_caption_text(text) -> str:
    text = html.unescape(str(text or "")).replace("\n", " ")
    return re.sub(r"\s+", " ", text).strip()


def _segments_to_text(segments) -> str:
    lines = []
    for seg in segments or []:
        t = _clean_caption_text(seg.get("text", ""))
        if t and (not lines or lines[-1] != t):
            lines.append(t)
    return "\n".join(lines)


def _segments_to_srt(segments) -> str:
    out = []
    idx = 1
    for seg in segments or []:
        t = _clean_caption_text(seg.get("text", ""))
        if not t:
            continue
        out.append(str(idx))
        out.append(f"{_fmt_srt_ts(seg.get('start', 0))} --> {_fmt_srt_ts(seg.get('end', 0))}")
        out.append(t)
        out.append("")
        idx += 1
    return "\n".join(out)


def _decode_json_array_at(text: str, start: int):
    """Decode the JSON array beginning at text[start] == '[' (string-aware scan)."""
    depth = 0
    in_str = False
    esc = False
    for i in range(start, len(text)):
        ch = text[i]
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
            continue
        if ch == '"':
            in_str = True
        elif ch == "[":
            depth += 1
        elif ch == "]":
            depth -= 1
            if depth == 0:
                return json.loads(text[start:i + 1])
    return None


def _extract_caption_tracks(page_html: str):
    marker = '"captionTracks":'
    pos = (page_html or "").find(marker)
    if pos < 0:
        return [], ""
    arr_start = page_html.find("[", pos)
    if arr_start < 0:
        return [], ""
    try:
        tracks = _decode_json_array_at(page_html, arr_start) or []
    except Exception:
        return [], ""
    title = ""
    vd = page_html.find('"videoDetails"')
    if vd >= 0:
        m = re.search(r'"title"\s*:\s*"((?:[^"\\]|\\.)*)"', page_html[vd:vd + 2000])
        if m:
            try:
                title = json.loads('"' + m.group(1) + '"')
            except Exception:
                title = m.group(1)
    return [t for t in tracks if isinstance(t, dict) and t.get("baseUrl")], title


def _pick_caption_track(tracks, language=None):
    lang = (language or "").strip().lower()

    def score(t):
        code = str(t.get("languageCode") or "").lower()
        s = 0
        if lang:
            if code == lang:
                s += 8
            elif code.startswith(lang):
                s += 4
        else:
            if code == "en":
                s += 8
            elif code.startswith("en"):
                s += 4
        if t.get("kind") != "asr":
            s += 1  # prefer human captions over auto-generated on ties
        return s

    return max(tracks, key=score) if tracks else None


def _parse_json3_captions(data) -> list:
    segments = []
    for ev in ((data or {}).get("events") or []):
        if not isinstance(ev, dict):
            continue
        text = "".join(
            (s.get("utf8") or "") for s in (ev.get("segs") or []) if isinstance(s, dict)
        )
        text = _clean_caption_text(text)
        if not text:
            continue
        start = (ev.get("tStartMs") or 0) / 1000.0
        dur = (ev.get("dDurationMs") or 0) / 1000.0
        segments.append({"start": start, "end": start + dur, "text": text})
    return segments


def _parse_srv3_captions(content) -> list:
    segments = []
    root = ET.fromstring(content)
    for p in root.iter("p"):
        text = _clean_caption_text("".join(p.itertext()))
        if not text:
            continue
        start = int(p.get("t") or 0) / 1000.0
        dur = int(p.get("d") or 0) / 1000.0
        segments.append({"start": start, "end": start + dur, "text": text})
    return segments


def _finalize_caption_segments(segments) -> list:
    """Fix zero durations and collapse consecutive duplicates (rolling captions)."""
    deduped = []
    for i, seg in enumerate(segments or []):
        if seg["end"] <= seg["start"]:
            nxt = segments[i + 1]["start"] if i + 1 < len(segments) else seg["start"] + 2.0
            seg = dict(seg, end=max(nxt, seg["start"] + 0.5))
        if deduped and deduped[-1]["text"] == seg["text"] and abs(deduped[-1]["start"] - seg["start"]) < 3:
            deduped[-1]["end"] = seg["end"]
            continue
        deduped.append(seg)
    return deduped


def fetch_youtube_captions(video_id: str, language=None, progress_cb=None) -> dict:
    """Fetch a YouTube video's caption track directly and return timed segments."""
    if progress_cb:
        progress_cb(10, "Looking for captions for this video…")
    session = _picker_session()
    resp = session.get(f"https://www.youtube.com/watch?v={video_id}", timeout=30)
    if resp.status_code != 200:
        raise ValueError(f"YouTube request failed (HTTP {resp.status_code}) while looking for captions.")
    tracks, title = _extract_caption_tracks(resp.text or "")
    if not tracks:
        raise ValueError("this video has no caption tracks available")
    track = _pick_caption_track(tracks, language)
    base_url = track.get("baseUrl") or ""
    lang_code = track.get("languageCode") or ""
    is_auto = track.get("kind") == "asr"
    if progress_cb:
        progress_cb(35, f"Downloading captions ({lang_code or 'unknown language'}{', auto-generated' if is_auto else ''})…")

    sep = "&" if "?" in base_url else "?"
    segments = []
    # Preferred: json3 (clean timed events). YouTube sometimes answers with an
    # empty body here, so treat empty/unparseable replies as a soft failure.
    try:
        r = session.get(base_url + sep + "fmt=json3", timeout=30)
        if r.status_code == 200 and (r.text or "").strip():
            segments = _parse_json3_captions(r.json())
    except Exception:
        segments = []
    # Fallback: srv3 XML.
    if not segments:
        try:
            r = session.get(base_url + sep + "fmt=srv3", timeout=30)
            if r.status_code == 200 and (r.content or b"").strip():
                segments = _parse_srv3_captions(r.content)
        except Exception:
            segments = []
    deduped = _finalize_caption_segments(segments)
    if not deduped:
        raise ValueError("the caption download returned no data")
    if progress_cb:
        progress_cb(85, f"Got {len(deduped)} caption segments…")
    return {
        "segments": deduped,
        "language": lang_code,
        "engine": "YouTube captions" + (" (auto-generated)" if is_auto else ""),
        "title": title or video_id,
    }


def fetch_youtube_captions_ytdlp(url: str, video_id: str, language=None, progress_cb=None) -> dict:
    """Download a YouTube caption track with yt-dlp (when installed) and parse it."""
    import glob as _glob
    import yt_dlp  # optional dependency — ImportError propagates to the caller

    if progress_cb:
        progress_cb(20, "Looking for captions for this video…")
    base_opts = {"quiet": True, "no_warnings": True, "noplaylist": True}
    with yt_dlp.YoutubeDL(dict(base_opts, skip_download=True)) as ydl:
        info = ydl.extract_info(url, download=False) or {}
    manual = info.get("subtitles") or {}
    auto = info.get("automatic_captions") or {}
    codes = {}
    for code in manual:
        codes.setdefault(code, False)
    for code in auto:
        codes.setdefault(code, True)
    if not codes:
        raise ValueError("this video has no caption tracks available")

    lang = (language or "").strip().lower()

    def score(item):
        code, is_auto_kind = item
        c = code.lower()
        s = 0
        if lang:
            if c == lang:
                s += 8
            elif c.startswith(lang):
                s += 4
        else:
            if c == "en":
                s += 8
            elif c == "en-orig":
                s += 7
            elif c.startswith("en"):
                s += 4
        if not is_auto_kind:
            s += 1
        return s

    code, is_auto_kind = max(codes.items(), key=score)
    if progress_cb:
        progress_cb(40, f"Downloading captions ({code}{', auto-generated' if is_auto_kind else ''})…")

    tmp_dir = tempfile.mkdtemp(prefix="thumbgrab-captions-")
    try:
        opts = dict(
            base_opts,
            skip_download=True,
            writesubtitles=not is_auto_kind,
            writeautomaticsub=is_auto_kind,
            subtitleslangs=[code],
            subtitlesformat="json3/srv3/best",
            outtmpl=os.path.join(tmp_dir, "vid.%(ext)s"),
        )
        with yt_dlp.YoutubeDL(opts) as ydl:
            ydl.extract_info(url, download=True)
        files = sorted(_glob.glob(os.path.join(tmp_dir, "vid.*")))
        segments = []
        for fpath in files:
            try:
                if fpath.lower().endswith(".json3"):
                    with open(fpath, encoding="utf-8") as fh:
                        segments = _finalize_caption_segments(_parse_json3_captions(json.load(fh)))
                elif fpath.lower().endswith(".srv3"):
                    with open(fpath, "rb") as fh:
                        segments = _finalize_caption_segments(_parse_srv3_captions(fh.read()))
            except Exception:
                continue
            if segments:
                break
        if not segments:
            raise ValueError("the caption download returned no data")
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)
    if progress_cb:
        progress_cb(85, f"Got {len(segments)} caption segments…")
    return {
        "segments": segments,
        "language": code,
        "engine": "YouTube captions" + (" (auto-generated)" if is_auto_kind else ""),
        "title": info.get("title") or video_id,
    }


def _get_faster_whisper_model(model_name):
    with _WHISPER_MODEL_LOCK:
        model = _WHISPER_MODEL_CACHE.get(model_name)
        if model is None:
            print("PROGRESS\t16\tImporting the Whisper engine…", flush=True)
            from faster_whisper import WhisperModel
            print(f"PROGRESS\t17\tConstructing Whisper model {model_name}…", flush=True)
            model = WhisperModel(model_name, device="cpu", compute_type="int8")
            print("PROGRESS\t18\tWhisper model ready.", flush=True)
            _WHISPER_MODEL_CACHE[model_name] = model
        return model


def _decode_media_to_audio(path, progress_cb=None):
    """Decode any media file to mono 16 kHz float32 samples with PyAV (faster-whisper's decoder).

    Decoding here — instead of letting faster-whisper decode a file path itself —
    avoids a native crash seen on Windows when its decoder runs on a worker
    thread alongside the loaded Qt libraries.
    """
    import av
    import numpy as np

    if progress_cb:
        progress_cb(12, "Extracting the audio…")
    container = av.open(path)
    try:
        if not container.streams.audio:
            raise ValueError("no audio stream was found in that file")
        stream = container.streams.audio[0]
        resampler = av.AudioResampler(format="fltp", layout="mono", rate=16000)
        chunks = []
        for frame in container.decode(stream):
            for converted in resampler.resample(frame):
                chunks.append(np.asarray(converted.to_ndarray(), dtype=np.float32).reshape(-1))
        for converted in resampler.resample(None):
            chunks.append(np.asarray(converted.to_ndarray(), dtype=np.float32).reshape(-1))
    finally:
        container.close()
    if not chunks:
        raise ValueError("no audio could be decoded from that file")
    return np.concatenate(chunks)


def _transcribe_faster_whisper(path, model_name, language, progress_cb):
    if progress_cb:
        progress_cb(15, "Loading the Whisper model (first run downloads it, then it's instant)…")
    model = _get_faster_whisper_model(model_name or "small")
    lang = (language or "").strip().lower() or None
    try:
        audio = _decode_media_to_audio(path, progress_cb)
    except ImportError:
        audio = path  # PyAV missing (ships with faster-whisper) — let it decode itself
    seg_iter, info = model.transcribe(audio, beam_size=5, vad_filter=True, language=lang)
    duration = float(getattr(info, "duration", 0) or 0)
    segments = []
    for seg in seg_iter:
        text = _clean_caption_text(getattr(seg, "text", ""))
        if not text:
            continue
        segments.append({"start": float(seg.start), "end": float(seg.end), "text": text})
        if progress_cb and duration > 0:
            pct = 15 + int(75 * min(1.0, float(seg.end) / duration))
            progress_cb(pct, f"Transcribing… {_fmt_display_ts(seg.end)} of {_fmt_display_ts(duration)}")
    return segments, (getattr(info, "language", None) or lang or ""), duration


def _transcribe_openai_whisper(path, model_name, language, progress_cb):
    import whisper  # openai-whisper (optional dependency)
    if progress_cb:
        progress_cb(15, "Loading the Whisper model (first run downloads it, then it's instant)…")
    model = whisper.load_model(model_name or "small")
    lang = (language or "").strip().lower() or None
    result = model.transcribe(path, language=lang, verbose=False)
    duration = 0.0
    segments = []
    for seg in result.get("segments") or []:
        text = _clean_caption_text(seg.get("text", ""))
        if not text:
            continue
        segments.append({
            "start": float(seg.get("start", 0)),
            "end": float(seg.get("end", 0)),
            "text": text,
        })
        duration = max(duration, float(seg.get("end", 0)))
        if progress_cb:
            progress_cb(50, f"Transcribing… {_fmt_display_ts(seg.get('end', 0))}")
    return segments, (result.get("language") or lang or ""), duration


def _transcribe_speech_recognition(path, language, progress_cb):
    """Fallback engine: slice audio into chunks and use the free Google Web Speech API."""
    import speech_recognition as sr  # optional dependency
    import wave as wav_mod

    work_wav = path
    tmp_dir = None
    if os.path.splitext(path)[1].lower() != ".wav":
        ffmpeg = shutil.which("ffmpeg")
        if not ffmpeg:
            raise RuntimeError(
                "ffmpeg is needed for the SpeechRecognition fallback — "
                "install faster-whisper instead (pip install faster-whisper)"
            )
        tmp_dir = tempfile.mkdtemp(prefix="thumbgrab-transcribe-")
        work_wav = os.path.join(tmp_dir, "audio.wav")
        if progress_cb:
            progress_cb(12, "Extracting audio…")
        proc = subprocess.run(
            [ffmpeg, "-y", "-v", "error", "-i", path, "-vn", "-ac", "1", "-ar", "16000", work_wav],
            capture_output=True, text=True, timeout=1800,
        )
        if proc.returncode != 0:
            raise RuntimeError("ffmpeg could not extract audio from that file")

    recognizer = sr.Recognizer()
    lang_code = (language or "en").strip().lower()
    sr_lang = _SR_LANGUAGE_CODES.get(lang_code, lang_code)
    segments = []
    try:
        with wav_mod.open(work_wav, "rb") as wf:
            params = wf.getparams()
            total_frames = wf.getnframes()
            rate = params.framerate or 16000
            chunk_seconds = 50
            frames_per_chunk = rate * chunk_seconds
            offset = 0
            idx = 0
            while offset < total_frames:
                wf.setpos(offset)
                frames = wf.readframes(min(frames_per_chunk, total_frames - offset))
                chunk_path = work_wav + f".part{idx}.wav"
                with wav_mod.open(chunk_path, "wb") as out:
                    out.setparams(params)
                    out.writeframes(frames)
                start_sec = offset / float(rate)
                end_sec = (offset + len(frames) // max(1, params.nchannels * params.sampwidth)) / float(rate)
                if progress_cb and total_frames:
                    progress_cb(15 + int(75 * offset / total_frames), f"Transcribing… {_fmt_display_ts(start_sec)}")
                text = ""
                for _attempt in range(2):
                    try:
                        with sr.AudioFile(chunk_path) as source:
                            audio = recognizer.record(source)
                        text = recognizer.recognize_google(audio, language=sr_lang)
                        break
                    except sr.UnknownValueError:
                        break
                    except Exception:
                        continue
                text = _clean_caption_text(text)
                if text:
                    segments.append({"start": start_sec, "end": end_sec, "text": text})
                try:
                    os.remove(chunk_path)
                except OSError:
                    pass
                offset += frames_per_chunk
                idx += 1
    finally:
        if tmp_dir:
            shutil.rmtree(tmp_dir, ignore_errors=True)
    return segments, sr_lang, (segments[-1]["end"] if segments else 0.0)


def transcribe_media_path(path, language=None, model_name="small", progress_cb=None) -> dict:
    """Transcribe a local audio/video file with the best available engine."""
    if not path or not os.path.isfile(path):
        raise ValueError("That file could not be found. Choose the file again.")
    if os.path.getsize(path) <= 0:
        raise ValueError("That file is empty.")
    ext = os.path.splitext(path)[1].lower()
    if ext not in TRANSCRIBE_MEDIA_EXTENSIONS:
        raise ValueError(
            "Unsupported file type. Choose a video/audio file such as MP4, MKV, MOV, WebM, MP3 or WAV."
        )

    engines = [
        ("Whisper (faster-whisper)", lambda: _transcribe_faster_whisper(path, model_name, language, progress_cb)),
        ("Whisper (openai-whisper)", lambda: _transcribe_openai_whisper(path, model_name, language, progress_cb)),
        ("SpeechRecognition (Google Web Speech)", lambda: _transcribe_speech_recognition(path, language, progress_cb)),
    ]
    errors = []
    for label, run in engines:
        try:
            segments, detected, duration = run()
        except ImportError:
            continue  # engine not installed — try the next one
        except Exception as e:
            errors.append(f"{label}: {e}")
            continue
        if not segments:
            errors.append(f"{label}: no speech could be recognised in that file")
            continue
        return {
            "segments": segments,
            "language": detected or (language or ""),
            "engine": label,
            "duration": duration or (segments[-1]["end"] if segments else 0),
            "title": os.path.basename(path),
        }
    detail = " ".join(errors)
    raise ValueError(
        "Could not transcribe that file. Install the local Whisper engine with "
        f"`pip install faster-whisper` and try again. {detail}".strip()
    )


def download_media_url(url: str, progress_cb=None) -> str:
    """Stream a direct media link to a temp file and return its path."""
    parsed = urlparse(url or "")
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise ValueError("Paste a valid link starting with http:// or https://.")
    tmp_dir = tempfile.mkdtemp(prefix="thumbgrab-transcribe-")
    name = os.path.basename(parsed.path or "") or "media.mp4"
    name = re.sub(r"[^A-Za-z0-9._-]", "_", name)
    if os.path.splitext(name)[1].lower() not in TRANSCRIBE_MEDIA_EXTENSIONS:
        name += ".mp4"
    dest = os.path.join(tmp_dir, name)
    session = _picker_session()
    if progress_cb:
        progress_cb(8, "Downloading media from the link…")
    with session.get(url, stream=True, timeout=60) as resp:
        resp.raise_for_status()
        total = int(resp.headers.get("Content-Length") or 0)
        written = 0
        with open(dest, "wb") as f:
            for chunk in resp.iter_content(chunk_size=256 * 1024):
                if not chunk:
                    continue
                written += len(chunk)
                if written > TRANSCRIBE_MAX_DOWNLOAD_BYTES:
                    raise ValueError("That link's file is over 1 GB — download it and choose the file instead.")
                f.write(chunk)
                if progress_cb:
                    if total:
                        progress_cb(8 + int(32 * written / total), f"Downloading… {written // (1024 * 1024)} MB")
                    else:
                        progress_cb(15, f"Downloading… {written // (1024 * 1024)} MB")
    return dest


def _transcribe_youtube_audio(url, video_id, language, model_name, progress_cb):
    """Last resort for YouTube links: download the audio with yt-dlp, then Whisper it."""
    import yt_dlp  # optional dependency — ImportError propagates to the caller

    if progress_cb:
        progress_cb(20, "No captions — downloading the video's audio…")
    tmp_dir = tempfile.mkdtemp(prefix="thumbgrab-transcribe-")
    try:
        out_tpl = os.path.join(tmp_dir, "audio.%(ext)s")
        with yt_dlp.YoutubeDL({
            "format": "bestaudio/best",
            "outtmpl": out_tpl,
            "quiet": True,
            "no_warnings": True,
            "noplaylist": True,
        }) as ydl:
            info = ydl.extract_info(url, download=True)
            media = ydl.prepare_filename(info)
        result = transcribe_media_path(media, language, model_name, progress_cb)
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)
    result["source_label"] = f"YouTube link (audio) · {video_id}"
    return result


def transcribe_url(url: str, language=None, model_name="small", progress_cb=None) -> dict:
    """Transcribe from a link: YouTube captions → yt-dlp captions → yt-dlp audio+Whisper, or direct media."""
    url = (url or "").strip()
    video_id = extract_video_id(url)
    if video_id:
        errors = []
        try:
            result = fetch_youtube_captions(video_id, language, progress_cb)
            result["source_label"] = f"YouTube link · {video_id}"
            result["duration"] = result["segments"][-1]["end"] if result["segments"] else 0
            return result
        except Exception as e:
            errors.append(f"Direct captions: {e}")
        try:
            result = fetch_youtube_captions_ytdlp(url, video_id, language, progress_cb)
            result["source_label"] = f"YouTube link · {video_id}"
            result["duration"] = result["segments"][-1]["end"] if result["segments"] else 0
            return result
        except ImportError:
            pass  # yt-dlp not installed — audio fallback below needs it too
        except Exception as e:
            errors.append(f"Downloaded captions: {e}")
        try:
            return _transcribe_youtube_audio(url, video_id, language, model_name, progress_cb)
        except ImportError:
            pass
        except Exception as e:
            errors.append(f"Audio transcription: {e}")
        detail = " ".join(errors)
        raise ValueError(
            f"Could not transcribe that YouTube video. {detail} "
            "If this video has no captions, download the video file and use the "
            "File option instead."
        )
    if url.lower().startswith(("http://", "https://")):
        downloaded = download_media_url(url, progress_cb)
        try:
            result = transcribe_media_path(downloaded, language, model_name, progress_cb)
        finally:
            shutil.rmtree(os.path.dirname(downloaded), ignore_errors=True)
        result["source_label"] = "Direct media link"
        return result
    raise ValueError("Paste a YouTube link or a direct audio/video link.")


class _WorkerUnavailable(Exception):
    """The isolated transcription worker could not be started (caller may retry in-process)."""


TRANSCRIBE_WORKER_FLAG = "--thumbgrab-transcribe-worker"


def _transcribe_worker_cli(config_path: str) -> int:
    """Run one transcription job in this short-lived subprocess and write the result as JSON.

    Transcription runs in a dedicated child process (transcribe_worker.py in
    development, ThumbGrabTranscribeWorker.exe in the frozen build) because
    loading Whisper/ctranslate2 inside the Qt process can crash natively on
    Windows. Progress is reported as `PROGRESS<TAB>pct<TAB>text` lines on
    stdout; the final result lands in the JSON file named in the config.
    """
    try:
        with open(config_path, encoding="utf-8") as f:
            cfg = json.load(f)
    except Exception:
        return 2
    result_path = cfg.get("result_path") or ""

    def progress(pct, text):
        print(f"PROGRESS\t{int(pct)}\t{text}", flush=True)

    progress(1, "Worker starting…")
    try:
        if cfg.get("kind") == "file":
            result = transcribe_media_path(
                cfg.get("value") or "", cfg.get("language") or "", cfg.get("model") or "small", progress
            )
            result.setdefault("source_label", f"File · {os.path.basename(cfg.get('value') or '')}")
        else:
            result = transcribe_url(
                cfg.get("value") or "", cfg.get("language") or "", cfg.get("model") or "small", progress
            )
        payload = dict(result)
        payload["ok"] = True
    except Exception as e:
        payload = {"ok": False, "error": str(e)}
    try:
        with open(result_path, "w", encoding="utf-8") as f:
            json.dump(payload, f, ensure_ascii=False)
    except Exception:
        return 3
    return 0 if payload.get("ok") else 4
