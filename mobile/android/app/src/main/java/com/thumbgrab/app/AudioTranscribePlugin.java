package com.thumbgrab.app;

import android.app.Activity;
import android.content.Intent;
import android.database.Cursor;
import android.media.AudioFormat;
import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.net.Uri;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.util.Log;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;
import java.nio.charset.StandardCharsets;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * On-device transcription (added for the Transcribe tool; thumbnail/picker
 * code is untouched). Pipeline for both files and YouTube links:
 * extract audio with Android MediaExtractor/MediaCodec -> resample to
 * 16 kHz mono float -> whisper.cpp (C++, via JNI) offline transcription
 * with segment timestamps.
 * YouTube links first try caption tracks (ANDROID_VR Innertube player);
 * without usable captions the audio track is downloaded (Range requests)
 * and transcribed the same way.
 */
@CapacitorPlugin(name = "AudioTranscribe")
public class AudioTranscribePlugin extends Plugin {

    private static final String TAG = "AudioTranscribe";
    private static final String VR_UA = "com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip";
    private static final String DESKTOP_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
    private static final String FALLBACK_KEY = "AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8";
    private static final int PICK_REQUEST_CODE = 7317;

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final Map<String, File> uploadSessions = new ConcurrentHashMap<>();
    private PluginCall pendingCall;
    private volatile int lastProgressPct = 0;
    private volatile String lastProgressText = "";
    private volatile long lastProgressAt = 0;
    private volatile JSONArray lastProgressSegments = null;
    private long whisperCtx = 0;

    // ------------------------------------------------------------------ API

    @PluginMethod
    public void pickAndTranscribeFile(PluginCall call) {
        if (pendingCall != null) {
            call.reject("A transcription is already in progress");
            return;
        }
        pendingCall = call;
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.setType("*/*");
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        try {
            startActivityForResult(call, intent, "onFileChosen");
        } catch (Exception e) {
            pendingCall = null;
            call.reject("Could not open the file picker: " + e.getMessage());
        }
    }

    @ActivityCallback
    private void onFileChosen(PluginCall call, ActivityResult result) {
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null
                || result.getData().getData() == null) {
            pendingCall = null;
            JSObject out = new JSObject();
            out.put("cancelled", true);
            call.resolve(out);
            return;
        }
        Uri uri = result.getData().getData();
        String language = call.getString("language", "");
        executor.execute(() -> {
            File tmp = null;
            try {
                String name = queryDisplayName(uri);
                notifyProgress(8, "Loading audio…");
                tmp = copyUriToTemp(uri);
                JSObject res = decodeAndTranscribe(tmp, language, "File · " + name, name);
                if (pendingCall == call) pendingCall = null;
                call.resolve(res);
            } catch (Throwable e) {
                if (pendingCall == call) pendingCall = null;
                call.reject(friendlyError(e));
            } finally {
                if (tmp != null) {
                    try { tmp.delete(); } catch (Exception ignored) { }
                }
            }
        });
    }

    // Chunked file upload from the WebView file input (avoids relying on the
    // SAF activity-result callback on device): begin -> append* -> finish.
    @PluginMethod
    public void beginFile(PluginCall call) {
        String name = call.getString("name", "file");
        String safe = name.replaceAll("[^A-Za-z0-9._-]", "_");
        if (safe.isEmpty() || safe.length() > 120) safe = "file";
        String sessionId = UUID.randomUUID().toString();
        File tmp = new File(getContext().getCacheDir(), "upload_" + sessionId + "_" + safe);
        uploadSessions.put(sessionId, tmp);
        JSObject out = new JSObject();
        out.put("sessionId", sessionId);
        call.resolve(out);
    }

    @PluginMethod
    public void appendFileChunk(PluginCall call) {
        String sessionId = call.getString("sessionId", "");
        String dataB64 = call.getString("dataBase64", "");
        File tmp = uploadSessions.get(sessionId);
        if (tmp == null) {
            call.reject("Unknown upload session");
            return;
        }
        try {
            byte[] bytes = Base64.decode(dataB64, Base64.DEFAULT);
            try (OutputStream out = new BufferedOutputStream(new FileOutputStream(tmp, true))) {
                out.write(bytes);
            }
            JSObject out = new JSObject();
            out.put("received", tmp.length());
            call.resolve(out);
        } catch (Exception e) {
            call.reject("Could not store upload chunk: " + e.getMessage());
        }
    }

    @PluginMethod
    public void finishFileTranscribe(PluginCall call) {
        if (pendingCall != null) {
            call.reject("A transcription is already in progress");
            return;
        }
        String sessionId = call.getString("sessionId", "");
        String language = call.getString("language", "");
        String displayName = call.getString("name", "file");
        File tmp = uploadSessions.remove(sessionId);
        if (tmp == null || !tmp.exists()) {
            call.reject("Upload session expired — please choose the file again");
            return;
        }
        pendingCall = call;
        executor.execute(() -> {
            try {
                JSObject res = decodeAndTranscribe(tmp, language, "File · " + displayName, displayName);
                if (pendingCall == call) pendingCall = null;
                call.resolve(res);
            } catch (Throwable e) {
                if (pendingCall == call) pendingCall = null;
                call.reject(friendlyError(e));
            } finally {
                try { tmp.delete(); } catch (Exception ignored) { }
            }
        });
    }

    @PluginMethod
    public void transcribeYoutube(PluginCall call) {
        if (pendingCall != null) {
            call.reject("A transcription is already in progress");
            return;
        }
        String url = call.getString("url", "");
        String language = call.getString("language", "");
        pendingCall = call;
        executor.execute(() -> {
            try {
                JSObject res = transcribeYoutubeInternal(url, language);
                if (pendingCall == call) pendingCall = null;
                call.resolve(res);
            } catch (Throwable e) {
                if (pendingCall == call) pendingCall = null;
                call.reject(friendlyError(e));
            }
        });
    }

    // ------------------------------------------------------------ YouTube

    private JSObject transcribeYoutubeInternal(String url, String language) throws Exception {
        String videoId = extractVideoId(url);
        if (videoId == null) {
            throw new Exception("Only YouTube links work here. For other videos, download the file and use the File option.");
        }
        List<String> errors = new ArrayList<>();
        notifyProgress(12, "Looking for captions for this video…");

        String visitorData = "";
        String apiKey = FALLBACK_KEY;
        String pageHtml = "";
        String title = "";
        try {
            pageHtml = httpGetText("https://www.youtube.com/watch?v=" + videoId, DESKTOP_UA, null);
            visitorData = regexGroup(pageHtml, "\"visitorData\"\\s*:\\s*\"([^\"]+)\"");
            String k = regexGroup(pageHtml, "\"INNERTUBE_API_KEY\"\\s*:\\s*\"([^\"]+)\"");
            if (!k.isEmpty()) apiKey = k;
        } catch (Exception e) {
            errors.add("watch page: " + sha(e));
        }

        JSONArray tracks = new JSONArray();
        JSONObject playerData = null;

        String[][] attempts = {
                {"VR player", visitorData},
                {"VR player (no visitor)", ""}
        };
        for (String[] attempt : attempts) {
            try {
                JSONObject data = postVrPlayer(videoId, attempt[1], apiKey);
                if (data != null) {
                    if (title.isEmpty()) title = optString(data.optJSONObject("videoDetails"), "title");
                    JSONArray t = extractTracks(data);
                    if (t.length() > 0 && tracks.length() == 0) tracks = t;
                    if (playerData == null && data.has("streamingData")) playerData = data;
                    if (tracks.length() > 0) break;
                    errors.add(attempt[0] + ": no caption tracks in response");
                }
            } catch (Exception e) {
                errors.add(attempt[0] + ": " + sha(e));
            }
        }

        if (tracks.length() == 0 && !pageHtml.isEmpty()) {
            try {
                JSONObject ex = extractTracksFromHtml(pageHtml);
                tracks = ex.optJSONArray("tracks");
                if (tracks == null) tracks = new JSONArray();
                if (title.isEmpty()) title = ex.optString("title", "");
                if (tracks.length() == 0) errors.add("watch page: no caption tracks found");
            } catch (Exception e) {
                errors.add("watch page scrape: " + sha(e));
            }
        }

        if (tracks.length() > 0) {
            JSONObject track = pickTrack(tracks, language);
            if (track != null) {
                notifyProgress(40, "Downloading captions (" + track.optString("languageCode", "?") + ")…");
                List<Seg> segs = fetchTimedtext(track.optString("baseUrl", ""));
                if (!segs.isEmpty()) {
                    notifyProgress(85, "Got " + segs.size() + " caption segments…");
                    String langCode = track.optString("languageCode", language == null ? "" : language);
                    String engine = "YouTube captions" + ("asr".equals(track.optString("kind", "")) ? " (auto-generated)" : "");
                    return buildResult(segs, langCode, engine,
                            "YouTube link · " + videoId, title.isEmpty() ? videoId : title,
                            segs.get(segs.size() - 1).end);
                }
                errors.add("caption track returned no segments");
            }
        }

        // No usable captions: download the audio track and transcribe it.
        JSONObject audioFmt = playerData == null ? null : pickAudioFormat(playerData);
        if (audioFmt != null) {
            File tmp = null;
            try {
                notifyProgress(25, "No captions — downloading the audio track…");
                tmp = downloadAudioTrack(audioFmt);
                return decodeAndTranscribe(tmp, language,
                        "YouTube link (audio) · " + videoId, title.isEmpty() ? videoId : title);
            } catch (Exception e) {
                errors.add("audio fallback: " + sha(e));
            } finally {
                if (tmp != null) {
                    try { tmp.delete(); } catch (Exception ignored) { }
                }
            }
        } else {
            errors.add("audio fallback: no downloadable audio format in player response");
        }

        StringBuilder detail = new StringBuilder();
        for (int i = 0; i < Math.min(4, errors.size()); i++) {
            if (detail.length() > 0) detail.append(" | ");
            detail.append(errors.get(i));
        }
        throw new Exception("Could not transcribe that YouTube link. " + detail
                + " If this keeps happening, download the video file and use the File option.");
    }

    private JSONObject postVrPlayer(String videoId, String visitorData, String apiKey) throws Exception {
        JSONObject client = new JSONObject();
        client.put("clientName", "ANDROID_VR");
        client.put("clientVersion", "1.65.10");
        client.put("deviceMake", "Oculus");
        client.put("deviceModel", "Quest 3");
        client.put("androidSdkVersion", 32);
        client.put("userAgent", VR_UA);
        client.put("osName", "Android");
        client.put("osVersion", "12L");
        client.put("hl", "en");
        client.put("gl", "US");
        if (visitorData != null && !visitorData.isEmpty()) client.put("visitorData", visitorData);

        JSONObject contentPlaybackContext = new JSONObject();
        contentPlaybackContext.put("html5Preference", "HTML5_PREF_WANTS");
        JSONObject playbackContext = new JSONObject();
        playbackContext.put("contentPlaybackContext", contentPlaybackContext);

        JSONObject body = new JSONObject();
        JSONObject context = new JSONObject();
        context.put("client", client);
        body.put("context", context);
        body.put("videoId", videoId);
        body.put("playbackContext", playbackContext);
        body.put("racyCheckOk", true);
        body.put("contentCheckOk", true);

        Map<String, String> headers = new LinkedHashMap<>();
        headers.put("User-Agent", VR_UA);
        headers.put("X-YouTube-Client-Name", "28");
        headers.put("X-YouTube-Client-Version", "1.65.10");
        headers.put("Content-Type", "application/json");
        if (visitorData != null && !visitorData.isEmpty()) headers.put("X-Goog-Visitor-Id", visitorData);

        String text = httpPostText(
                "https://www.youtube.com/youtubei/v1/player?key=" + apiKey + "&prettyPrint=false",
                body.toString(), headers);
        return new JSONObject(text);
    }

    private JSONArray extractTracks(JSONObject playerData) {
        try {
            JSONObject captions = playerData.optJSONObject("captions");
            if (captions == null) return new JSONArray();
            JSONObject renderer = captions.optJSONObject("playerCaptionsTracklistRenderer");
            if (renderer == null) return new JSONArray();
            JSONArray tracks = renderer.optJSONArray("captionTracks");
            return tracks == null ? new JSONArray() : tracks;
        } catch (Exception e) {
            return new JSONArray();
        }
    }

    private JSONObject pickTrack(JSONArray tracks, String language) {
        String lang = language == null ? "" : language.trim().toLowerCase();
        JSONObject best = null;
        int bestScore = -1;
        for (int i = 0; i < tracks.length(); i++) {
            JSONObject t = tracks.optJSONObject(i);
            if (t == null || t.optString("baseUrl", "").isEmpty()) continue;
            String code = t.optString("languageCode", "").toLowerCase();
            int s = 0;
            if (!lang.isEmpty()) {
                if (code.equals(lang)) s += 8;
                else if (code.startsWith(lang)) s += 4;
            } else {
                if (code.equals("en")) s += 8;
                else if (code.startsWith("en")) s += 4;
            }
            if (!"asr".equals(t.optString("kind", ""))) s += 1;
            if (s > bestScore) { bestScore = s; best = t; }
        }
        return best;
    }

    private JSONObject pickAudioFormat(JSONObject playerData) {
        JSONObject sd = playerData.optJSONObject("streamingData");
        if (sd == null) return null;
        List<JSONObject> all = new ArrayList<>();
        collectFormats(sd.optJSONArray("adaptiveFormats"), all);
        collectFormats(sd.optJSONArray("formats"), all);
        JSONObject best = null;
        int bestRank = 999;
        for (JSONObject f : all) {
            String url = f.optString("url", "");
            if (url.isEmpty()) continue;
            String mime = f.optString("mimeType", "").toLowerCase();
            int rank;
            if (f.optInt("itag", -1) == 140 && mime.startsWith("audio/")) rank = 0;
            else if (mime.startsWith("audio/mp4")) rank = 1;
            else if (mime.startsWith("audio/")) rank = 2;
            else if (f.optInt("itag", -1) == 18) rank = 3;
            else continue;
            if (rank < bestRank) { bestRank = rank; best = f; }
        }
        return best;
    }

    private void collectFormats(JSONArray arr, List<JSONObject> out) {
        if (arr == null) return;
        for (int i = 0; i < arr.length(); i++) {
            JSONObject f = arr.optJSONObject(i);
            if (f != null) out.add(f);
        }
    }

    private File downloadAudioTrack(JSONObject fmt) throws Exception {
        String url = fmt.optString("url", "");
        long total = fmt.optLong("contentLength", 0);
        File dir = getContext().getCacheDir();
        File out = new File(dir, "yt_audio_" + System.currentTimeMillis() + ".tmp");
        try (FileOutputStream fos = new FileOutputStream(out)) {
            if (total > 0) {
                long chunk = 4L * 1024 * 1024;
                for (long start = 0; start < total; start += chunk) {
                    long end = Math.min(total - 1, start + chunk - 1);
                    byte[] part = httpGetRange(url, start, end);
                    if (part.length == 0) throw new Exception("audio download stopped unexpectedly (empty chunk)");
                    fos.write(part);
                    notifyProgress(30 + (int) (25 * (start + part.length) / (double) total),
                            "Downloading audio… " + (start + part.length) / (1024 * 1024) + " MB");
                }
            } else {
                byte[] part = httpGetRange(url, 0, -1);
                fos.write(part);
            }
        }
        return out;
    }

    private List<Seg> fetchTimedtext(String baseUrl) throws Exception {
        if (baseUrl == null || baseUrl.isEmpty()) return new ArrayList<>();
        String sep = baseUrl.contains("?") ? "&" : "?";
        try {
            String txt = httpGetText(baseUrl + sep + "fmt=json3", DESKTOP_UA, null);
            if (txt != null && txt.trim().startsWith("{")) {
                List<Seg> segs = parseJson3(new JSONObject(txt));
                if (!segs.isEmpty()) return finalizeSegments(segs);
            }
        } catch (Exception ignored) { }
        String xml = httpGetText(baseUrl + sep + "fmt=srv3", DESKTOP_UA, null);
        return finalizeSegments(parseSrv3(xml));
    }

    private List<Seg> parseJson3(JSONObject data) {
        List<Seg> out = new ArrayList<>();
        JSONArray events = data.optJSONArray("events");
        if (events == null) return out;
        for (int i = 0; i < events.length(); i++) {
            JSONObject ev = events.optJSONObject(i);
            if (ev == null) continue;
            JSONArray segs = ev.optJSONArray("segs");
            StringBuilder sb = new StringBuilder();
            if (segs != null) {
                for (int j = 0; j < segs.length(); j++) {
                    JSONObject s = segs.optJSONObject(j);
                    if (s != null) sb.append(s.optString("utf8", ""));
                }
            }
            String text = cleanCaptionText(sb.toString());
            if (text.isEmpty()) continue;
            double start = ev.optDouble("tStartMs", 0) / 1000.0;
            double dur = ev.optDouble("dDurationMs", 0) / 1000.0;
            out.add(new Seg(start, start + dur, text));
        }
        return out;
    }

    private List<Seg> parseSrv3(String xml) {
        List<Seg> out = new ArrayList<>();
        if (xml == null) return out;
        Matcher m = Pattern.compile("<p\\b([^>]*)>([\\s\\S]*?)</p>").matcher(xml);
        while (m.find()) {
            String attrs = m.group(1);
            String text = cleanCaptionText(m.group(2).replaceAll("<[^>]*>", " "));
            if (text.isEmpty()) continue;
            double start = parseLongAttr(attrs, "t") / 1000.0;
            double dur = parseLongAttr(attrs, "d") / 1000.0;
            out.add(new Seg(start, start + dur, text));
        }
        return out;
    }

    private long parseLongAttr(String attrs, String name) {
        Matcher m = Pattern.compile("\\b" + name + "=\"(\\d+)\"").matcher(attrs);
        return m.find() ? Long.parseLong(m.group(1)) : 0L;
    }

    private List<Seg> finalizeSegments(List<Seg> in) {
        List<Seg> out = new ArrayList<>();
        for (int i = 0; i < in.size(); i++) {
            Seg s = in.get(i);
            if (s.end <= s.start) {
                double nxt = (i + 1 < in.size()) ? in.get(i + 1).start : s.start + 2.0;
                s = new Seg(s.start, Math.max(nxt, s.start + 0.5), s.text);
            }
            if (!out.isEmpty()) {
                Seg prev = out.get(out.size() - 1);
                if (prev.text.equals(s.text) && Math.abs(prev.start - s.start) < 3) {
                    prev.end = s.end;
                    continue;
                }
            }
            out.add(s);
        }
        return out;
    }

    private JSONObject extractTracksFromHtml(String html) throws Exception {
        JSONObject result = new JSONObject();
        result.put("tracks", new JSONArray());
        result.put("title", "");
        int pos = html.indexOf("\"captionTracks\":");
        if (pos < 0) return result;
        int arrStart = html.indexOf('[', pos);
        if (arrStart < 0) return result;
        String arrText = decodeJsonArrayAt(html, arrStart);
        if (arrText != null) {
            JSONArray arr = new JSONArray(arrText);
            JSONArray filtered = new JSONArray();
            for (int i = 0; i < arr.length(); i++) {
                JSONObject t = arr.optJSONObject(i);
                if (t != null && !t.optString("baseUrl", "").isEmpty()) filtered.put(t);
            }
            result.put("tracks", filtered);
        }
        int vd = html.indexOf("\"videoDetails\"");
        if (vd >= 0) {
            String slice = html.substring(vd, Math.min(html.length(), vd + 2000));
            String title = regexGroup(slice, "\"title\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\"");
            if (!title.isEmpty()) {
                try { title = new JSONObject("{\"t\":\"" + title + "\"}").getString("t"); } catch (Exception ignored) { }
                result.put("title", title);
            }
        }
        return result;
    }

    private String decodeJsonArrayAt(String text, int start) {
        int depth = 0;
        boolean inStr = false;
        boolean esc = false;
        for (int i = start; i < text.length(); i++) {
            char ch = text.charAt(i);
            if (inStr) {
                if (esc) esc = false;
                else if (ch == '\\') esc = true;
                else if (ch == '"') inStr = false;
                continue;
            }
            if (ch == '"') inStr = true;
            else if (ch == '[') depth++;
            else if (ch == ']') {
                depth--;
                if (depth == 0) return text.substring(start, i + 1);
            }
        }
        return null;
    }

    // ------------------------------------------------- decode + recognize

    private JSObject decodeAndTranscribe(File media, String language, String sourceLabel, String title) throws Exception {
        String lang = language == null ? "" : language.trim().toLowerCase();
        notifyProgress(10, "Loading the speech model…");
        ensureWhisperModel();
        String vadPath = ensureVadModelPath();
        try {
            WhisperNative.clearDetectedLanguage();
        } catch (Throwable ignored) { }
        lastProgressSegments = null;
        int threads = WhisperNative.preferredThreads();
        Log.i(TAG, "decodeAndTranscribe start file=" + media.getName()
                + " bytes=" + media.length() + " lang='" + lang + "' threads=" + threads);
        ChunkTranscriber chunker = new ChunkTranscriber(threads, lang, vadPath);
        long durationUs = decodeStreaming(media, chunker);
        chunker.finish();
        Log.i(TAG, "decoded samples16k=" + chunker.totalSamples
                + " windows=" + chunker.windowCount + " segments=" + chunker.segments.size()
                + " durationUs=" + durationUs);
        if (chunker.totalSamples < 3200) {
            throw new Exception("No audio could be decoded from that media (less than 0.2s of audio).");
        }
        if (chunker.segments.isEmpty()) {
            throw new Exception("No speech could be recognised in that media.");
        }
        notifyProgress(95, "Almost done…");
        double duration = durationUs > 0 ? durationUs / 1000000.0 : chunker.totalSamples / 16000.0;
        return buildResult(chunker.segments, lang, "Whisper base (whisper.cpp)", sourceLabel, title, duration);
    }

    /**
     * Streams decoded 16 kHz mono samples into the chunk transcriber.
     * WAV files take a direct RIFF fast path (no MediaCodec quirks, and
     * MediaExtractor WAV support is missing on some API levels); everything
     * else goes through MediaExtractor/MediaCodec. Returns duration in us.
     */
    private long decodeStreaming(File media, LinearResampler.Sink sink) throws Exception {
        if (isWavFile(media)) {
            try {
                return decodeWav(media, sink);
            } catch (RuntimeException e) {
                // Whisper failure mid-stream (or a bug): never fall back and
                // re-feed the audio through the extractor path.
                throw e;
            } catch (Exception e) {
                Log.w(TAG, "WAV fast path failed, falling back to MediaExtractor", e);
                // fall through to the generic extractor path
            }
        }
        return decodeViaExtractor(media, sink);
    }

    private boolean isWavFile(File media) {
        try (RandomAccessFile raf = new RandomAccessFile(media, "r")) {
            if (raf.length() < 12) return false;
            byte[] head = new byte[12];
            raf.readFully(head);
            return head[0] == 'R' && head[1] == 'I' && head[2] == 'F' && head[3] == 'F'
                    && head[8] == 'W' && head[9] == 'A' && head[10] == 'V' && head[11] == 'E';
        } catch (Exception e) {
            return false;
        }
    }

    /** Minimal RIFF/WAVE reader: PCM16/PCM8/PCM24/PCM32/float32, any channels/rate. */
    private long decodeWav(File media, LinearResampler.Sink sink) throws Exception {
        int audioFormat = -1;
        int channels = 0;
        int sampleRate = 0;
        int bitsPerSample = 0;
        long dataBytes = -1;
        long dataOffset = -1;
        try (RandomAccessFile raf = new RandomAccessFile(media, "r")) {
            byte[] riff = new byte[12];
            raf.readFully(riff);
            while (raf.getFilePointer() < raf.length()) {
                String id = readChunkId(raf);
                long size = readU32LE(raf);
                long chunkStart = raf.getFilePointer();
                if ("fmt ".equals(id)) {
                    audioFormat = readU16LE(raf);
                    channels = readU16LE(raf);
                    sampleRate = (int) readU32LE(raf);
                    raf.skipBytes(6); // byte rate + block align
                    bitsPerSample = readU16LE(raf);
                } else if ("data".equals(id)) {
                    dataOffset = chunkStart;
                    dataBytes = size;
                    break;
                }
                long skip = size + (size % 2);
                raf.seek(chunkStart + skip);
            }
            if (dataOffset < 0 || channels <= 0 || sampleRate <= 0) {
                throw new Exception("Not a readable WAV file.");
            }
            boolean isFloat = audioFormat == 3;
            if (!isFloat && audioFormat != 1) {
                throw new Exception("Unsupported WAV format (audioFormat=" + audioFormat + ").");
            }
            int bytesPerSample = Math.max(1, bitsPerSample / 8);
            long frameBytes = (long) bytesPerSample * channels;
            if (frameBytes <= 0) {
                throw new Exception("Unsupported WAV sample format.");
            }
            long frames = dataBytes / frameBytes;
            long durationUs = sampleRate > 0 ? (frames * 1000000L) / sampleRate : 0;
            if (sink instanceof ChunkTranscriber && durationUs > 0) {
                ((ChunkTranscriber) sink).totalDurationSec = durationUs / 1000000.0;
            }
            LinearResampler resampler = new LinearResampler(sampleRate, 16000);
            raf.seek(dataOffset);
            byte[] buf = new byte[64 * 1024];
            long remaining = Math.min(dataBytes, frames * frameBytes);
            // Carry a partial frame across read boundaries so frames never split.
            byte[] pendingBytes = new byte[(int) frameBytes];
            int pending = 0;
            while (remaining > 0) {
                if (pending > 0) System.arraycopy(pendingBytes, 0, buf, 0, pending);
                int want = (int) Math.min(buf.length - pending, remaining);
                if (want <= 0) break;
                int got = raf.read(buf, pending, want);
                if (got < 0) break;
                remaining -= got;
                int total = pending + got;
                int usable = total - (total % (int) frameBytes);
                int frameCount = (int) (usable / frameBytes);
                if (frameCount > 0) {
                    float[] mono = new float[frameCount];
                    for (int i = 0; i < frameCount; i++) {
                        int base = i * (int) frameBytes;
                        float sum = 0f;
                        for (int c = 0; c < channels; c++) {
                            int o = base + c * bytesPerSample;
                            float v;
                            if (isFloat && bytesPerSample == 4) {
                                v = ByteBuffer.wrap(buf, o, 4).order(ByteOrder.LITTLE_ENDIAN).getFloat();
                            } else if (bytesPerSample == 2) {
                                v = ((buf[o] & 0xFF) | (buf[o + 1] << 8)) / 32768.0f;
                            } else if (bytesPerSample == 1) {
                                v = ((buf[o] & 0xFF) - 128) / 128.0f;
                            } else if (bytesPerSample == 3) {
                                int s = (buf[o] & 0xFF) | ((buf[o + 1] & 0xFF) << 8) | (buf[o + 2] << 16);
                                v = s / 8388608.0f;
                            } else if (bytesPerSample == 4) {
                                int s = (buf[o] & 0xFF) | ((buf[o + 1] & 0xFF) << 8)
                                        | ((buf[o + 2] & 0xFF) << 16) | (buf[o + 3] << 24);
                                v = s / 2147483648.0f;
                            } else {
                                v = 0f;
                            }
                            sum += v;
                        }
                        mono[i] = sum / channels;
                    }
                    resampler.feed(mono, sink);
                }
                pending = total - usable;
                if (pending > 0) System.arraycopy(buf, usable, pendingBytes, 0, pending);
                if (got == 0 && pending == 0) continue;
            }
            resampler.flush(sink);
            return durationUs;
        }
    }

    private String readChunkId(RandomAccessFile raf) throws Exception {
        byte[] b = new byte[4];
        raf.readFully(b);
        return new String(b, StandardCharsets.US_ASCII);
    }

    private int readU16LE(RandomAccessFile raf) throws Exception {
        int lo = raf.read();
        int hi = raf.read();
        if (lo < 0 || hi < 0) throw new Exception("truncated WAV");
        return lo | (hi << 8);
    }

    private long readU32LE(RandomAccessFile raf) throws Exception {
        long v = 0;
        for (int i = 0; i < 4; i++) {
            int b = raf.read();
            if (b < 0) throw new Exception("truncated WAV");
            v |= ((long) b) << (8 * i);
        }
        return v;
    }

    private long decodeViaExtractor(File media, LinearResampler.Sink sink) throws Exception {
        MediaExtractor extractor = new MediaExtractor();
        try {
            extractor.setDataSource(media.getAbsolutePath());
        } catch (Exception e) {
            throw new Exception("Could not open that media file: " + e.getMessage());
        }
        int trackIndex = -1;
        MediaFormat format = null;
        for (int i = 0; i < extractor.getTrackCount(); i++) {
            MediaFormat mf = extractor.getTrackFormat(i);
            String mime = mf.getString(MediaFormat.KEY_MIME);
            if (mime != null && mime.startsWith("audio/")) {
                trackIndex = i;
                format = mf;
                break;
            }
        }
        if (trackIndex < 0 || format == null) {
            extractor.release();
            throw new Exception("No audio track was found in that file.");
        }
        long durationUs = 0;
        if (format.containsKey(MediaFormat.KEY_DURATION)) {
            durationUs = format.getLong(MediaFormat.KEY_DURATION);
        }
        if (sink instanceof ChunkTranscriber && durationUs > 0) {
            ((ChunkTranscriber) sink).totalDurationSec = durationUs / 1000000.0;
        }
        extractor.selectTrack(trackIndex);

        String mime = format.getString(MediaFormat.KEY_MIME);
        MediaCodec codec;
        try {
            codec = MediaCodec.createDecoderByType(mime);
        } catch (Exception e) {
            extractor.release();
            throw new Exception("No decoder available for audio format " + mime + ": " + e.getMessage());
        }
        codec.configure(format, null, null, 0);
        codec.start();

        int inRate = format.containsKey(MediaFormat.KEY_SAMPLE_RATE)
                ? format.getInteger(MediaFormat.KEY_SAMPLE_RATE) : 0;
        int channels = format.containsKey(MediaFormat.KEY_CHANNEL_COUNT)
                ? format.getInteger(MediaFormat.KEY_CHANNEL_COUNT) : 1;
        int encoding = format.containsKey(MediaFormat.KEY_PCM_ENCODING)
                ? format.getInteger(MediaFormat.KEY_PCM_ENCODING) : MediaCodecInfoEncoding.PCM_16BIT;

        LinearResampler resampler = inRate > 0 ? new LinearResampler(inRate, 16000) : null;
        boolean anyFed = false;
        boolean sawEos = false;
        boolean outEos = false;
        MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
        long lastOutWallMs = System.currentTimeMillis();
        long fedSamples = 0;
        try {
            while (!outEos) {
                if (!sawEos) {
                    int inIdx = codec.dequeueInputBuffer(10000);
                    if (inIdx >= 0) {
                        ByteBuffer inBuf = codec.getInputBuffer(inIdx);
                        if (inBuf != null) {
                            int size = extractor.readSampleData(inBuf, 0);
                            long pts = extractor.getSampleTime();
                            if (size < 0) {
                                codec.queueInputBuffer(inIdx, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM);
                                sawEos = true;
                            } else {
                                codec.queueInputBuffer(inIdx, 0, size, pts, 0);
                                extractor.advance();
                            }
                        }
                    }
                }
                int outIdx = codec.dequeueOutputBuffer(info, 10000);
                if (outIdx >= 0) {
                    lastOutWallMs = System.currentTimeMillis();
                    ByteBuffer outBuf = codec.getOutputBuffer(outIdx);
                    if (outBuf == null) {
                        codec.releaseOutputBuffer(outIdx, false);
                        continue;
                    }
                    if (info.size > 0) {
                        if (resampler == null) {
                            // Output arrived before any format event; use the
                            // extractor's rate if we have one, else 44100 guess
                            // is useless — bail with a clear error.
                            if (inRate <= 0) {
                                codec.releaseOutputBuffer(outIdx, false);
                                throw new Exception("Could not determine the audio sample rate of that file.");
                            }
                            resampler = new LinearResampler(inRate, 16000);
                        }
                        outBuf.position(info.offset);
                        outBuf.limit(info.offset + info.size);
                        float[] mono = toMonoFloat(outBuf, channels, encoding);
                        fedSamples += mono.length;
                        anyFed = true;
                        resampler.feed(mono, sink);
                    }
                    codec.releaseOutputBuffer(outIdx, false);
                    if ((info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) outEos = true;
                } else if (outIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    lastOutWallMs = System.currentTimeMillis();
                    MediaFormat outFmt = codec.getOutputFormat();
                    int newRate = outFmt.containsKey(MediaFormat.KEY_SAMPLE_RATE)
                            ? outFmt.getInteger(MediaFormat.KEY_SAMPLE_RATE) : inRate;
                    if (outFmt.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) channels = outFmt.getInteger(MediaFormat.KEY_CHANNEL_COUNT);
                    if (outFmt.containsKey(MediaFormat.KEY_PCM_ENCODING)) encoding = outFmt.getInteger(MediaFormat.KEY_PCM_ENCODING);
                    if (newRate > 0 && (resampler == null || newRate != inRate)) {
                        if (anyFed && resampler != null) resampler.flush(sink);
                        inRate = newRate;
                        resampler = new LinearResampler(inRate, 16000);
                        anyFed = false;
                    }
                } else if (outIdx == MediaCodec.INFO_TRY_AGAIN_LATER) {
                    if (System.currentTimeMillis() - lastOutWallMs > 30000) {
                        throw new Exception("Audio decoding stalled (the decoder stopped producing audio).");
                    }
                }
            }
            if (resampler != null) resampler.flush(sink);
        } finally {
            try { codec.stop(); } catch (Exception ignored) { }
            try { codec.release(); } catch (Exception ignored) { }
            extractor.release();
        }
        Log.i(TAG, "extractor decode done inputFrames(worst-rate)=" + fedSamples
                + " durationUs=" + durationUs + " mime=" + mime);
        return durationUs;
    }

    private static final class MediaCodecInfoEncoding {
        static final int PCM_16BIT = 2;
    }

    private float[] toMonoFloat(ByteBuffer buf, int channels, int encoding) {
        int ch = Math.max(1, channels);
        int base = buf.position(); // info.offset set by the decoder; absolute get() ignores position
        int remaining = buf.remaining();
        float[] monoTmp;
        if (encoding == AudioFormat.ENCODING_PCM_FLOAT) {
            buf.order(ByteOrder.LITTLE_ENDIAN);
            int floats = remaining / 4;
            int frames = floats / ch;
            monoTmp = new float[Math.max(0, frames)];
            for (int i = 0; i < frames; i++) {
                float sum = 0f;
                int o = base + i * ch * 4;
                for (int c = 0; c < ch; c++) sum += buf.getFloat(o + c * 4);
                monoTmp[i] = sum / ch;
            }
        } else if (encoding == AudioFormat.ENCODING_PCM_8BIT) {
            int frames = remaining / ch;
            monoTmp = new float[Math.max(0, frames)];
            for (int i = 0; i < frames; i++) {
                float sum = 0f;
                int o = base + i * ch;
                for (int c = 0; c < ch; c++) sum += ((buf.get(o + c) & 0xFF) - 128) / 128.0f;
                monoTmp[i] = sum / ch;
            }
        } else { // PCM 16-bit (default)
            buf.order(ByteOrder.LITTLE_ENDIAN);
            int shorts = remaining / 2;
            int frames = shorts / ch;
            monoTmp = new float[Math.max(0, frames)];
            for (int i = 0; i < frames; i++) {
                float sum = 0f;
                int o = base + i * ch * 2;
                for (int c = 0; c < ch; c++) sum += buf.getShort(o + c * 2) / 32768.0f;
                monoTmp[i] = sum / ch;
            }
        }
        return monoTmp;
    }

    /** Streaming linear-interpolation resampler to 16 kHz mono. */
    static class LinearResampler {
        private final double ratio;
        private double nextPos = 0.0;
        private long chunkStart = 0;
        private float prevLast = 0f;
        private boolean havePrev = false;
        private boolean flushed = false;
        private float[] outBuf = new float[1024];

        LinearResampler(int inRate, int outRate) {
            this.ratio = (double) inRate / (double) outRate;
        }

        interface Sink { void onSamples(float[] mono16k); }

        void feed(float[] mono, Sink sink) {
            if (mono.length == 0) return;
            int n = mono.length;
            int need = (int) (n * ratio) + 2;
            if (need > outBuf.length) ensureOutBuf(Math.max(need, outBuf.length * 2));
            int w = 0;
            while (true) {
                long lo = (long) Math.floor(nextPos);
                double frac = nextPos - lo;
                long loRel = lo - chunkStart;
                if (loRel >= n) break;
                if (loRel + 1 >= n && frac > 0) break; // need next chunk's first sample
                if (w >= outBuf.length) ensureOutBuf(outBuf.length * 2);
                float a = sampleAt(mono, loRel);
                float b = sampleAt(mono, loRel + 1);
                outBuf[w++] = (float) (a * (1.0 - frac) + b * frac);
                nextPos += ratio;
            }
            prevLast = mono[n - 1];
            havePrev = true;
            chunkStart += n;
            if (w > 0) sink.onSamples(sliceOf(outBuf, w));
        }

        void flush(Sink sink) {
            if (flushed) return;
            flushed = true;
            int w = 0;
            while (true) {
                long lo = (long) Math.floor(nextPos);
                long loRel = lo - chunkStart;
                if (loRel >= 0) break;
                // positions before current chunk use prevLast
                if (w >= outBuf.length) ensureOutBuf(outBuf.length * 2);
                outBuf[w++] = prevLast;
                nextPos += ratio;
            }
            if (w > 0) sink.onSamples(sliceOf(outBuf, w));
        }

        private float sampleAt(float[] mono, long rel) {
            if (rel < 0) return havePrev ? prevLast : 0f;
            if (rel >= mono.length) return mono.length > 0 ? mono[mono.length - 1] : 0f;
            return mono[(int) rel];
        }

        private float[] sliceOf(float[] src, int len) {
            float[] arr = new float[len];
            System.arraycopy(src, 0, arr, 0, len);
            return arr;
        }

        private void ensureOutBuf(int need) {
            if (need <= outBuf.length) return;
            int n = outBuf.length;
            while (n < need) n *= 2;
            float[] nb = new float[n];
            System.arraycopy(outBuf, 0, nb, 0, outBuf.length);
            outBuf = nb;
        }
    }

    /**
     * Streaming chunk transcriber: accumulates 16 kHz mono samples into
     * 30-second windows (whisper's native window), transcribes each window
     * as soon as it fills, and advances by 25 seconds so the next window
     * includes 5 seconds of overlap context. Segments starting inside the
     * overlap region of a non-final window are dropped (they are emitted by
     * the next window with fuller context), which avoids duplicates while
     * keeping mid-word cuts rare. Memory stays bounded (~2 MB of audio)
     * regardless of file length, and progress advances per window.
     */
    class ChunkTranscriber implements LinearResampler.Sink {
        static final int RATE = 16000;
        static final int WINDOW = 30 * RATE;
        static final int STRIDE = 25 * RATE;
        static final int OVERLAP = WINDOW - STRIDE;

        private final int threads;
        private final String language;
        private final String vadModelPath;
        private boolean vadEnabled;
        private final float[] buf = new float[WINDOW];
        private int filled = 0;
        private double windowStartSec = 0;
        final List<Seg> segments = new ArrayList<>();
        long totalSamples = 0;
        int windowCount = 0;
        double totalDurationSec = 0; // set by decoders when known up front

        ChunkTranscriber(int threads, String language, String vadModelPath) {
            this.threads = threads;
            this.language = language == null ? "" : language;
            this.vadModelPath = vadModelPath;
            this.vadEnabled = vadModelPath != null && !vadModelPath.isEmpty();
        }

        @Override
        public void onSamples(float[] mono16k) {
            totalSamples += mono16k.length;
            int off = 0;
            while (off < mono16k.length) {
                int take = Math.min(WINDOW - filled, mono16k.length - off);
                System.arraycopy(mono16k, off, buf, filled, take);
                filled += take;
                off += take;
                if (filled == WINDOW) {
                    runWindow(false);
                }
            }
        }

        void finish() {
            if (filled > 0) {
                runWindow(true);
                filled = 0;
            }
        }

        private void runWindow(boolean last) {
            windowCount++;
            int len = filled;
            if (len < 1600) { // <0.1s: whisper would return nothing anyway
                if (!last) shiftWindow();
                return;
            }
            long t0 = System.currentTimeMillis();
            int pct;
            if (totalDurationSec > 0) {
                double frac = Math.min(1.0, windowStartSec / totalDurationSec);
                pct = 25 + (int) Math.round(65 * frac);
            } else {
                pct = 30 + Math.min(60, windowCount * 4);
            }
            notifyProgress(pct, "Transcribing on-device… " + formatClock(windowStartSec));
            float[] window = (len == WINDOW) ? buf : Arrays.copyOf(buf, len);
            int ret = WhisperNative.fullTranscribe(whisperCtx, threads, window, language,
                    vadEnabled ? vadModelPath : "");
            if (ret != 0 && vadEnabled) {
                // VAD is an optimisation: retry this window without it and
                // keep it off for the rest of the job.
                Log.w(TAG, "whisper_full with VAD failed (code " + ret + "), retrying without VAD");
                vadEnabled = false;
                ret = WhisperNative.fullTranscribe(whisperCtx, threads, window, language, "");
            }
            long ms = System.currentTimeMillis() - t0;
            if (ret != 0) {
                throw new RuntimeException("Whisper transcription failed (code " + ret
                        + " at " + formatClock(windowStartSec) + ")");
            }
            int count = WhisperNative.getTextSegmentCount(whisperCtx);
            int kept = 0;
            double limitSec = last ? Double.MAX_VALUE : STRIDE / (double) RATE;
            for (int i = 0; i < count; i++) {
                String text = cleanCaptionText(WhisperNative.getTextSegment(whisperCtx, i));
                if (text.isEmpty()) continue;
                double relStart = WhisperNative.getTextSegmentT0(whisperCtx, i) / 100.0;
                double relEnd = WhisperNative.getTextSegmentT1(whisperCtx, i) / 100.0;
                if (relStart >= limitSec) continue;
                Seg seg = new Seg(windowStartSec + relStart,
                        windowStartSec + Math.max(relEnd, relStart), text);
                // Drop exact repeats from the overlap region.
                if (!segments.isEmpty()) {
                    Seg prev = segments.get(segments.size() - 1);
                    if (prev.text.equals(seg.text) && Math.abs(prev.start - seg.start) < 1.0) {
                        prev.end = Math.max(prev.end, seg.end);
                        continue;
                    }
                }
                segments.add(seg);
                kept++;
            }
            Log.i(TAG, "window " + windowCount + " start=" + formatClock(windowStartSec)
                    + " samples=" + len + " segs=" + count + " kept=" + kept + " ms=" + ms
                    + (last ? " (final)" : ""));
            // Live in-app preview: ship the segments transcribed so far with
            // every window so the UI can show the growing transcript instead
            // of only a downloaded file at the end.
            notifyProgressWithSegments(pct, "Transcribing on-device… " + formatClock(windowStartSec), segments);
            if (!last) shiftWindow();
        }

        private void shiftWindow() {
            System.arraycopy(buf, STRIDE, buf, 0, OVERLAP);
            filled = OVERLAP;
            windowStartSec += STRIDE / (double) RATE;
        }

        private String formatClock(double sec) {
            int s = (int) Math.floor(sec);
            int m = s / 60;
            int h = m / 60;
            if (h > 0) return String.format("%d:%02d:%02d", h, m % 60, s % 60);
            return String.format("%d:%02d", m, s % 60);
        }
    }

    private JSObject buildResult(List<Seg> segs, String language, String engine,
                                   String sourceLabel, String title, double duration) throws Exception {
        JSArray arr = new JSArray();
        StringBuilder allText = new StringBuilder();
        for (Seg s : segs) {
            JSONObject o = new JSONObject();
            o.put("start", s.start);
            o.put("end", s.end);
            o.put("text", s.text);
            arr.put(o);
            if (allText.length() > 0) allText.append('\n');
            allText.append(s.text);
        }
        JSObject res = new JSObject();
        res.put("ok", true);
        res.put("segments", arr);
        res.put("text", allText.toString());
        res.put("language", language == null ? "" : language);
        res.put("engine", engine);
        res.put("source_label", sourceLabel);
        res.put("title", title == null || title.isEmpty() ? "transcript" : title);
        res.put("duration", duration);
        return res;
    }

    // ------------------------------------------------------------ models

    // Exact sizes on Hugging Face (verified via HEAD):
    // ggml-base-q8_0.bin (multilingual base, the standalone app's default
    // model size) and the Silero VAD model used for vad_filter=True parity.
    private static final long WHISPER_MODEL_BYTES = 81768585L;
    private static final String WHISPER_MODEL_URL =
            "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base-q8_0.bin";
    private static final long VAD_MODEL_BYTES = 885098L;
    private static final String VAD_MODEL_URL =
            "https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v6.2.0.bin";

    private boolean isValidModelFile(File f, long expectedBytes) {
        if (!f.exists() || f.length() != expectedBytes) return false;
        try (RandomAccessFile raf = new RandomAccessFile(f, "r")) {
            byte[] magic = new byte[4];
            raf.readFully(magic);
            // GGML files start with GGML_FILE_MAGIC = 0x67676d6c ("ggml" as a
            // little-endian uint32), i.e. the bytes 'l','m','g','g' on disk.
            // (Checking ASCII "ggml" rejected every valid model download.)
            return magic[0] == 'l' && magic[1] == 'm' && magic[2] == 'g' && magic[3] == 'g';
        } catch (Exception e) {
            return false;
        }
    }

    private void logModelRejected(String label, File f, long expectedBytes) {
        try {
            String magic = "";
            try (RandomAccessFile raf = new RandomAccessFile(f, "r")) {
                byte[] m = new byte[4];
                raf.readFully(m);
                StringBuilder sb = new StringBuilder();
                for (byte b : m) sb.append(String.format("%02x ", b));
                magic = sb.toString().trim();
            } catch (Exception ignored) { }
            Log.w(TAG, label + " rejected: size=" + f.length() + " expected=" + expectedBytes
                    + " magic=[" + magic + "]");
        } catch (Throwable ignored) { }
    }

    private boolean isValidWhisperModel(File f) {
        boolean ok = isValidModelFile(f, WHISPER_MODEL_BYTES);
        if (!ok && f.exists()) logModelRejected("Whisper model", f, WHISPER_MODEL_BYTES);
        return ok;
    }

    private void moveIntoPlace(File tmp, File dest) throws Exception {
        if (dest.exists()) dest.delete();
        if (!tmp.renameTo(dest)) {
            // rename can fail across filesystems on some OEMs; copy instead.
            try (InputStream in = new BufferedInputStream(new FileInputStream(tmp));
                 OutputStream out = new BufferedOutputStream(new FileOutputStream(dest))) {
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) >= 0) {
                    if (n > 0) out.write(buf, 0, n);
                }
            }
            try { tmp.delete(); } catch (Exception ignored) { }
        }
    }

    // Releases bundle both models inside assets/whisper-models so first use
    // needs no network at all. If an asset is absent (e.g. a slim build), we
    // transparently fall back to downloading from Hugging Face.
    private static final String BUNDLED_MODEL_DIR = "whisper-models/";

    private boolean copyBundledModel(String assetName, String label, File dir, File dest,
                                     long expectedBytes, int pctStart, int pctEnd) {
        File tmp = new File(dir, dest.getName() + ".bundled.tmp");
        try {
            InputStream raw;
            try {
                raw = getContext().getAssets().open(BUNDLED_MODEL_DIR + assetName);
            } catch (IOException missing) {
                return false;
            }
            try (InputStream in = new BufferedInputStream(raw, 65536);
                 OutputStream out = new BufferedOutputStream(new FileOutputStream(tmp), 65536)) {
                byte[] buf = new byte[65536];
                long done = 0;
                long lastNotify = 0;
                int n;
                while ((n = in.read(buf)) >= 0) {
                    if (n == 0) continue;
                    out.write(buf, 0, n);
                    done += n;
                    if (pctStart >= 0 && expectedBytes > 0 && done - lastNotify > expectedBytes / 20) {
                        lastNotify = done;
                        int pct = pctStart + (int) ((pctEnd - pctStart) * (done / (double) expectedBytes));
                        pct = Math.min(pctEnd, Math.max(pctStart, pct));
                        notifyProgress(pct, "Unpacking the built-in speech model… " + (done / (1024 * 1024)) + " MB");
                    }
                }
            }
            if (!isValidModelFile(tmp, expectedBytes)) {
                logModelRejected(label + " bundled asset", tmp, expectedBytes);
                try { tmp.delete(); } catch (Exception ignored) { }
                return false;
            }
            moveIntoPlace(tmp, dest);
            Log.i(TAG, "Installed bundled " + label + " (" + dest.length() + " bytes)");
            return true;
        } catch (Throwable t) {
            try { tmp.delete(); } catch (Exception ignored) { }
            Log.w(TAG, "Bundled " + label + " unavailable, will download", t);
            return false;
        }
    }

    private void installWhisperModel(File dir, File model) throws Exception {
        if (copyBundledModel("ggml-base-q8_0.bin", "Whisper model", dir, model,
                WHISPER_MODEL_BYTES, 18, 43)) {
            return;
        }
        downloadWhisperModel(dir, model);
    }

    private void downloadWhisperModel(File dir, File model) throws Exception {
        File tmp = new File(dir, model.getName() + ".tmp");
        try {
            notifyProgress(18, "Downloading the Whisper model (first time only, ~82 MB)…");
            downloadToFile(WHISPER_MODEL_URL, tmp);
            if (!isValidWhisperModel(tmp)) {
                throw new Exception("Downloaded Whisper model is incomplete or corrupt"
                        + " (got " + tmp.length() + " of " + WHISPER_MODEL_BYTES + " bytes).");
            }
        } catch (Exception e) {
            try { tmp.delete(); } catch (Exception ignored) { }
            throw e;
        }
        moveIntoPlace(tmp, model);
    }

    // Silero VAD model (faster-whisper vad_filter=True parity). Optional:
    // any failure means transcription proceeds without VAD.
    private String vadModelPathCache;
    private boolean vadModelChecked = false;

    private String ensureVadModelPath() {
        if (vadModelChecked) return vadModelPathCache;
        try {
            File dir = new File(getContext().getFilesDir(), "whisper-models");
            if (!dir.exists()) dir.mkdirs();
            File vad = new File(dir, "ggml-silero-v6.2.0.bin");
            if (!isValidModelFile(vad, VAD_MODEL_BYTES)) {
                boolean bundled = copyBundledModel("ggml-silero-v6.2.0.bin", "VAD model", dir, vad,
                        VAD_MODEL_BYTES, -1, -1);
                if (!bundled) {
                    File tmp = new File(dir, vad.getName() + ".tmp");
                    try {
                        downloadToFile(VAD_MODEL_URL, tmp);
                        if (!isValidModelFile(tmp, VAD_MODEL_BYTES)) {
                            logModelRejected("VAD model", tmp, VAD_MODEL_BYTES);
                            throw new Exception("VAD model download incomplete");
                        }
                        moveIntoPlace(tmp, vad);
                    } catch (Exception e) {
                        try { tmp.delete(); } catch (Exception ignored) { }
                        Log.w(TAG, "VAD model unavailable, transcribing without VAD", e);
                        return null; // not cached: retry next job
                    }
                }
            }
            vadModelPathCache = vad.getAbsolutePath();
            vadModelChecked = true;
        } catch (Throwable t) {
            Log.w(TAG, "VAD model setup failed, transcribing without VAD", t);
            vadModelPathCache = null;
        }
        return vadModelPathCache;
    }

    private long initWhisperContext(File model) throws Exception {
        notifyProgress(22, "Loading the Whisper engine…");
        try {
            WhisperNative.loadLibrary();
        } catch (Throwable t) {
            throw new Exception("Could not load the Whisper native library: " + t.getMessage());
        }
        return WhisperNative.initContext(model.getAbsolutePath());
    }

    private void ensureWhisperModel() throws Exception {
        File dir = new File(getContext().getFilesDir(), "whisper-models");
        if (!dir.exists()) dir.mkdirs();
        File model = new File(dir, "ggml-base-q8_0.bin");
        // Free the old tiny model from earlier builds (best effort).
        try { new File(dir, "ggml-tiny-q8_0.bin").delete(); } catch (Exception ignored) { }
        if (!isValidWhisperModel(model)) {
            // Covers first run and any truncated download saved by older builds.
            if (model.exists()) model.delete();
            installWhisperModel(dir, model);
        }
        if (whisperCtx == 0) {
            long ctx = initWhisperContext(model);
            if (ctx == 0) {
                // Size/magic looked right but whisper rejects it: install a
                // fresh copy once before giving up.
                Log.w(TAG, "whisper init failed for seemingly-valid model; restoring model");
                installWhisperModel(dir, model);
                ctx = initWhisperContext(model);
            }
            if (ctx == 0) {
                throw new Exception("Whisper failed to load the model file (it may be corrupt) — please clear the app storage and retry");
            }
            whisperCtx = ctx;
        }
    }

    private void downloadToFile(String urlStr, File dest) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL(urlStr).openConnection();
        conn.setRequestProperty("User-Agent", DESKTOP_UA);
        conn.setConnectTimeout(30000);
        conn.setReadTimeout(600000);
        conn.connect();
        int code = conn.getResponseCode();
        if (code < 200 || code >= 300) {
            throw new Exception("model download failed (HTTP " + code + ")");
        }
        long total = conn.getContentLengthLong();
        long done = 0;
        long lastNotify = 0;
        try (InputStream in = new BufferedInputStream(conn.getInputStream());
             OutputStream out = new BufferedOutputStream(new FileOutputStream(dest))) {
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) >= 0) {
                if (n == 0) continue;
                out.write(buf, 0, n);
                done += n;
                if (total > 0 && done - lastNotify > total / 20) {
                    lastNotify = done;
                    notifyProgress(18 + (int) (25 * done / (double) total), "Downloading the Whisper model… " + (done / (1024 * 1024)) + " MB");
                }
            }
        } finally {
            conn.disconnect();
        }
        if (total > 0 && done != total) {
            throw new Exception("model download incomplete (got " + done + " of " + total + " bytes)");
        }
    }

    // ------------------------------------------------------------ helpers

    private void notifyProgress(int pct, String text) {
        lastProgressPct = pct;
        lastProgressText = text == null ? "" : text;
        lastProgressAt = System.currentTimeMillis();
        try {
            JSObject data = new JSObject();
            data.put("pct", pct);
            data.put("text", text);
            notifyListeners("transcribeProgress", data);
        } catch (Exception ignored) { }
    }

    /**
     * Progress update carrying the transcript segments transcribed so far,
     * so the UI can render a live preview instead of only saving files.
     */
    private void notifyProgressWithSegments(int pct, String text, List<Seg> segs) {
        JSONArray arr = new JSONArray();
        for (Seg s : segs) {
            JSONObject o = new JSONObject();
            try {
                o.put("start", s.start);
                o.put("end", s.end);
                o.put("text", s.text);
            } catch (Exception ignored) { }
            arr.put(o);
        }
        lastProgressSegments = arr;
        lastProgressPct = pct;
        lastProgressText = text == null ? "" : text;
        lastProgressAt = System.currentTimeMillis();
        try {
            JSObject data = new JSObject();
            data.put("pct", pct);
            data.put("text", text);
            data.put("segments", arr);
            notifyListeners("transcribeProgress", data);
        } catch (Exception ignored) { }
    }

    @PluginMethod
    public void getLastProgress(PluginCall call) {
        JSObject out = new JSObject();
        out.put("pct", lastProgressPct);
        out.put("text", lastProgressText);
        out.put("at", lastProgressAt);
        if (lastProgressSegments != null) {
            out.put("segments", lastProgressSegments);
        }
        call.resolve(out);
    }

    private String friendlyError(Throwable e) {
        String msg = e.getMessage();
        if (msg == null || msg.isEmpty()) msg = e.toString();
        return msg;
    }

    private String sha(Exception e) {
        String m = e.getMessage();
        return m == null || m.isEmpty() ? e.toString() : m;
    }

    private String optString(JSONObject obj, String key) {
        if (obj == null) return "";
        return obj.optString(key, "");
    }

    private String regexGroup(String text, String pattern) {
        if (text == null) return "";
        Matcher m = Pattern.compile(pattern).matcher(text);
        return m.find() ? m.group(1) : "";
    }

    private String extractVideoId(String url) {
        if (url == null) return null;
        String u = url.trim();
        if (u.matches("[A-Za-z0-9_-]{11}")) return u;
        String[] patterns = {
                "[?&]v=([A-Za-z0-9_-]{11})",
                "youtu\\.be/([A-Za-z0-9_-]{11})",
                "/shorts/([A-Za-z0-9_-]{11})",
                "/embed/([A-Za-z0-9_-]{11})",
                "/live/([A-Za-z0-9_-]{11})",
                "/v/([A-Za-z0-9_-]{11})"
        };
        for (String p : patterns) {
            Matcher m = Pattern.compile(p).matcher(u);
            if (m.find()) return m.group(1);
        }
        return null;
    }

    private String queryDisplayName(Uri uri) {
        try {
            Cursor c = getContext().getContentResolver().query(uri, null, null, null, null);
            if (c != null) {
                try {
                    int idx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                    if (idx >= 0 && c.moveToFirst()) {
                        String name = c.getString(idx);
                        if (name != null && !name.isEmpty()) return name;
                    }
                } finally {
                    c.close();
                }
            }
        } catch (Exception ignored) { }
        String path = uri.getLastPathSegment();
        return path == null || path.isEmpty() ? "file" : path;
    }

    private File copyUriToTemp(Uri uri) throws Exception {
        File tmp = new File(getContext().getCacheDir(), "transcribe_input_" + System.currentTimeMillis() + ".tmp");
        try (InputStream in = getContext().getContentResolver().openInputStream(uri);
             OutputStream out = new BufferedOutputStream(new FileOutputStream(tmp))) {
            if (in == null) throw new Exception("Could not open the chosen file.");
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) >= 0) {
                if (n > 0) out.write(buf, 0, n);
            }
        }
        return tmp;
    }

    private String httpGetText(String urlStr, String userAgent, Map<String, String> headers) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL(urlStr).openConnection();
        conn.setRequestMethod("GET");
        conn.setConnectTimeout(30000);
        conn.setReadTimeout(120000);
        if (userAgent != null) conn.setRequestProperty("User-Agent", userAgent);
        if (headers != null) {
            for (Map.Entry<String, String> h : headers.entrySet()) conn.setRequestProperty(h.getKey(), h.getValue());
        }
        int code = conn.getResponseCode();
        InputStream in = code >= 200 && code < 300 ? conn.getInputStream() : conn.getErrorStream();
        String body = readAll(in);
        conn.disconnect();
        if (code < 200 || code >= 300) throw new Exception("HTTP " + code + " for " + urlStr);
        return body;
    }

    private String httpPostText(String urlStr, String jsonBody, Map<String, String> headers) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL(urlStr).openConnection();
        conn.setRequestMethod("POST");
        conn.setDoOutput(true);
        conn.setConnectTimeout(30000);
        conn.setReadTimeout(120000);
        if (headers != null) {
            for (Map.Entry<String, String> h : headers.entrySet()) conn.setRequestProperty(h.getKey(), h.getValue());
        }
        try (OutputStream out = conn.getOutputStream()) {
            out.write(jsonBody.getBytes(StandardCharsets.UTF_8));
        }
        int code = conn.getResponseCode();
        InputStream in = code >= 200 && code < 300 ? conn.getInputStream() : conn.getErrorStream();
        String body = readAll(in);
        conn.disconnect();
        if (code < 200 || code >= 300) throw new Exception("HTTP " + code + " from player endpoint");
        return body;
    }

    private byte[] httpGetRange(String urlStr, long start, long end) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL(urlStr).openConnection();
        conn.setRequestMethod("GET");
        conn.setConnectTimeout(30000);
        conn.setReadTimeout(180000);
        conn.setRequestProperty("User-Agent", VR_UA);
        if (end >= start && end >= 0) {
            conn.setRequestProperty("Range", "bytes=" + start + "-" + end);
        }
        int code = conn.getResponseCode();
        InputStream in = code >= 200 && code < 300 ? conn.getInputStream() : conn.getErrorStream();
        byte[] body = readAllBytes(in);
        conn.disconnect();
        if (code < 200 || code >= 300) throw new Exception("HTTP " + code + " downloading audio");
        return body;
    }

    private String readAll(InputStream in) throws IOException {
        if (in == null) return "";
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) >= 0) {
            if (n > 0) out.write(buf, 0, n);
        }
        try { in.close(); } catch (Exception ignored) { }
        return new String(out.toByteArray(), StandardCharsets.UTF_8);
    }

    private byte[] readAllBytes(InputStream in) throws IOException {
        if (in == null) return new byte[0];
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) >= 0) {
            if (n > 0) out.write(buf, 0, n);
        }
        try { in.close(); } catch (Exception ignored) { }
        return out.toByteArray();
    }

    static class Seg {
        double start;
        double end;
        String text;
        Seg(double start, double end, String text) {
            this.start = start;
            this.end = end;
            this.text = text;
        }
    }

    static String cleanCaptionText(String text) {
        if (text == null) return "";
        String cleaned = text
                .replaceAll("<[^>]*>", " ")
                .replace("&amp;", "&")
                .replace("&lt;", "<")
                .replace("&gt;", ">")
                .replace("&quot;", "\"")
                .replace("&apos;", "'")
                .replace("&#39;", "'")
                .replace("&nbsp;", " ");
        return cleaned.replaceAll("\\s+", " ").trim();
    }
}
