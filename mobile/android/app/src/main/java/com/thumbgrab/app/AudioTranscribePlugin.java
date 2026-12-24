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
import org.vosk.LibVosk;
import org.vosk.LogLevel;
import org.vosk.Model;
import org.vosk.Recognizer;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.ArrayList;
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
 * 16 kHz mono PCM -> Vosk offline recognizer (com.alphacephei:vosk-android)
 * with word timestamps grouped into segments.
 * YouTube links first try caption tracks (ANDROID_VR Innertube player);
 * without usable captions the audio track is downloaded (Range requests)
 * and transcribed the same way.
 */
@CapacitorPlugin(name = "AudioTranscribe")
public class AudioTranscribePlugin extends Plugin {

    private static final String VR_UA = "com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip";
    private static final String DESKTOP_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
    private static final String FALLBACK_KEY = "AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8";
    private static final int PICK_REQUEST_CODE = 7317;

    private static final Map<String, String> MODEL_ZIPS = new LinkedHashMap<>();
    static {
        MODEL_ZIPS.put("en", "vosk-model-small-en-us-0.15");
        MODEL_ZIPS.put("es", "vosk-model-small-es-0.42");
        MODEL_ZIPS.put("fr", "vosk-model-small-fr-pguyot-0.3");
        MODEL_ZIPS.put("de", "vosk-model-small-de-0.15");
        MODEL_ZIPS.put("ru", "vosk-model-small-ru-0.15");
        MODEL_ZIPS.put("pt", "vosk-model-small-pt-0.3");
        MODEL_ZIPS.put("it", "vosk-model-small-it-0.4");
        MODEL_ZIPS.put("ja", "vosk-model-small-ja-0.22");
    }

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final Map<String, File> uploadSessions = new ConcurrentHashMap<>();
    private PluginCall pendingCall;
    private Model cachedModel;
    private String cachedModelLang = "";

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
            } catch (Exception e) {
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
            } catch (Exception e) {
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
            } catch (Exception e) {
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
        String modelLang = MODEL_ZIPS.containsKey(lang) ? lang : "en";
        notifyProgress(18, "Loading the speech model (first time downloads ~40 MB)…");
        Model model = ensureModel(modelLang);

        List<Word> words = new ArrayList<>();
        long[] durationUs = new long[]{0};
        Recognizer rec = new Recognizer(model, 16000.0f);
        try {
            rec.setWords(true);
            decodeToRecognizer(media, rec, words, durationUs);
            collectWords(rec.getFinalResult(), words);
        } finally {
            try { rec.close(); } catch (Exception ignored) { }
        }

        List<Seg> segs = groupWords(words);
        if (segs.isEmpty()) {
            throw new Exception("No speech could be recognised in that media.");
        }
        return buildResult(segs, modelLang, "Vosk (on-device)", sourceLabel, title,
                durationUs[0] > 0 ? durationUs[0] / 1000000.0 : segs.get(segs.size() - 1).end);
    }

    private void decodeToRecognizer(File media, Recognizer rec, List<Word> words, long[] durationUs) throws Exception {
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
        if (format.containsKey(MediaFormat.KEY_DURATION)) {
            durationUs[0] = format.getLong(MediaFormat.KEY_DURATION);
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

        int inRate = format.getInteger(MediaFormat.KEY_SAMPLE_RATE);
        int channels = format.containsKey(MediaFormat.KEY_CHANNEL_COUNT)
                ? format.getInteger(MediaFormat.KEY_CHANNEL_COUNT) : 1;
        int encoding = format.containsKey(MediaFormat.KEY_PCM_ENCODING)
                ? format.getInteger(MediaFormat.KEY_PCM_ENCODING) : MediaCodecInfoEncoding.PCM_16BIT;

        LinearResampler resampler = new LinearResampler(inRate, 16000);
        PcmFeeder feeder = new PcmFeeder(rec, words);
        boolean sawEos = false;
        boolean outEos = false;
        MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
        long lastProgressPts = -1;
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
                    ByteBuffer outBuf = codec.getOutputBuffer(outIdx);
                    if (outBuf == null) {
                        codec.releaseOutputBuffer(outIdx, false);
                        continue;
                    }
                    if (info.size > 0) {
                        outBuf.position(info.offset);
                        outBuf.limit(info.offset + info.size);
                        float[] mono = toMonoFloat(outBuf, channels, encoding);
                        resampler.feed(mono, feeder);
                        if (durationUs[0] > 0 && info.presentationTimeUs > lastProgressPts + 5000000L) {
                            lastProgressPts = info.presentationTimeUs;
                            int pct = 55 + (int) (35 * Math.min(1.0, info.presentationTimeUs / (double) durationUs[0]));
                            notifyProgress(pct, "Transcribing…");
                        }
                    }
                    codec.releaseOutputBuffer(outIdx, false);
                    if ((info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) outEos = true;
                } else if (outIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
                    MediaFormat outFmt = codec.getOutputFormat();
                    if (outFmt.containsKey(MediaFormat.KEY_SAMPLE_RATE)) inRate = outFmt.getInteger(MediaFormat.KEY_SAMPLE_RATE);
                    if (outFmt.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) channels = outFmt.getInteger(MediaFormat.KEY_CHANNEL_COUNT);
                    if (outFmt.containsKey(MediaFormat.KEY_PCM_ENCODING)) encoding = outFmt.getInteger(MediaFormat.KEY_PCM_ENCODING);
                    resampler = new LinearResampler(inRate, 16000);
                }
            }
            // flush resampler tail
            resampler.flush(feeder);
            feeder.flush(rec, words);
        } finally {
            try { codec.stop(); } catch (Exception ignored) { }
            try { codec.release(); } catch (Exception ignored) { }
            extractor.release();
        }
    }

    private static final class MediaCodecInfoEncoding {
        static final int PCM_16BIT = 2;
    }

    private float[] toMonoFloat(ByteBuffer buf, int channels, int encoding) {
        int frames = 0;
        float[] monoTmp;
        if (encoding == AudioFormat.ENCODING_PCM_FLOAT) {
            buf.order(ByteOrder.nativeOrder());
            int floats = buf.remaining() / 4;
            frames = channels > 0 ? floats / channels : floats;
            monoTmp = new float[Math.max(0, frames)];
            for (int i = 0; i < frames; i++) {
                float sum = 0;
                for (int c = 0; c < channels; c++) sum += buf.getFloat((i * channels + c) * 4);
                monoTmp[i] = sum / Math.max(1, channels);
            }
        } else if (encoding == AudioFormat.ENCODING_PCM_8BIT) {
            int bytes = buf.remaining();
            frames = channels > 0 ? bytes / channels : bytes;
            monoTmp = new float[Math.max(0, frames)];
            for (int i = 0; i < frames; i++) {
                float sum = 0;
                for (int c = 0; c < channels; c++) sum += (buf.get((i * channels + c) & 0xFF) - 128) / 128.0f;
                monoTmp[i] = sum / Math.max(1, channels);
            }
        } else { // PCM 16-bit (default)
            buf.order(ByteOrder.LITTLE_ENDIAN);
            int shorts = buf.remaining() / 2;
            frames = channels > 0 ? shorts / channels : shorts;
            monoTmp = new float[Math.max(0, frames)];
            for (int i = 0; i < frames; i++) {
                float sum = 0;
                for (int c = 0; c < channels; c++) sum += buf.getShort((i * channels + c) * 2) / 32768.0f;
                monoTmp[i] = sum / Math.max(1, channels);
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

        LinearResampler(int inRate, int outRate) {
            this.ratio = (double) inRate / (double) outRate;
        }

        interface Sink { void onSamples(float[] mono16k); }

        void feed(float[] mono, Sink sink) {
            if (mono.length == 0) return;
            List<Float> out = new ArrayList<>();
            int n = mono.length;
            while (true) {
                long lo = (long) Math.floor(nextPos);
                double frac = nextPos - lo;
                long loRel = lo - chunkStart;
                if (loRel >= n) break;
                if (loRel + 1 >= n && frac > 0) break; // need next chunk's first sample
                float a = sampleAt(mono, loRel);
                float b = sampleAt(mono, loRel + 1);
                out.add(a * (1f - (float) frac) + b * (float) frac);
                nextPos += ratio;
            }
            prevLast = mono[n - 1];
            havePrev = true;
            chunkStart += n;
            if (!out.isEmpty()) sink.onSamples(toFloatArray(out));
        }

        void flush(Sink sink) {
            if (flushed) return;
            flushed = true;
            List<Float> out = new ArrayList<>();
            while (true) {
                long lo = (long) Math.floor(nextPos);
                long loRel = lo - chunkStart;
                if (loRel >= 0) break;
                // positions before current chunk use prevLast
                out.add(prevLast);
                nextPos += ratio;
            }
            if (!out.isEmpty()) sink.onSamples(toFloatArray(out));
        }

        private float sampleAt(float[] mono, long rel) {
            if (rel < 0) return havePrev ? prevLast : 0f;
            if (rel >= mono.length) return mono.length > 0 ? mono[mono.length - 1] : 0f;
            return mono[(int) rel];
        }

        private float[] toFloatArray(List<Float> list) {
            float[] arr = new float[list.size()];
            for (int i = 0; i < list.size(); i++) arr[i] = list.get(i);
            return arr;
        }
    }

    /** Accumulates 16 kHz float samples, converts to PCM16 bytes and feeds the recognizer. */
    static class PcmFeeder implements LinearResampler.Sink {
        private final Recognizer rec;
        private final List<Word> words;
        private final ByteArrayOutputStream pending = new ByteArrayOutputStream();

        PcmFeeder(Recognizer rec, List<Word> words) {
            this.rec = rec;
            this.words = words;
        }

        @Override
        public void onSamples(float[] mono16k) {
            byte[] pcm = new byte[mono16k.length * 2];
            for (int i = 0; i < mono16k.length; i++) {
                float v = Math.max(-1f, Math.min(1f, mono16k[i]));
                int s = (int) (v * 32767f);
                pcm[i * 2] = (byte) (s & 0xFF);
                pcm[i * 2 + 1] = (byte) ((s >> 8) & 0xFF);
            }
            try {
                pending.write(pcm);
                byte[] all = pending.toByteArray();
                if (all.length >= 3200) { // >= 100 ms blocks
                    int usable = (all.length / 3200) * 3200;
                    if (rec.acceptWaveForm(all, usable)) {
                        collectWordsStatic(rec.getResult(), words);
                    }
                    pending.reset();
                    if (all.length > usable) pending.write(all, usable, all.length - usable);
                }
            } catch (IOException ignored) { }
        }

        void flush(Recognizer rec, List<Word> words) {
            try {
                byte[] all = pending.toByteArray();
                pending.reset();
                if (all.length > 0) {
                    if (rec.acceptWaveForm(all, all.length)) {
                        collectWordsStatic(rec.getResult(), words);
                    }
                }
            } catch (Exception ignored) { }
        }
    }

    private void collectWords(String json, List<Word> words) {
        collectWordsStatic(json, words);
    }

    private static void collectWordsStatic(String json, List<Word> words) {
        if (json == null || json.isEmpty()) return;
        try {
            JSONObject obj = new JSONObject(json);
            JSONArray arr = obj.optJSONArray("result");
            if (arr == null) return;
            int before = words.size();
            List<Word> batch = new ArrayList<>();
            for (int i = 0; i < arr.length(); i++) {
                JSONObject w = arr.optJSONObject(i);
                if (w == null) continue;
                String word = w.optString("word", "").trim();
                if (word.isEmpty()) continue;
                batch.add(new Word(word, w.optDouble("start", 0), w.optDouble("end", 0)));
            }
            // Avoid duplicates if the same endpoint result is collected twice:
            // drop words that start before the last collected word's end.
            double lastEnd = words.isEmpty() ? -1 : words.get(words.size() - 1).end;
            for (Word w : batch) {
                if (w.start >= lastEnd - 0.001) {
                    words.add(w);
                    lastEnd = w.end;
                }
            }
        } catch (Exception ignored) { }
    }

    private List<Seg> groupWords(List<Word> words) {
        List<Seg> segs = new ArrayList<>();
        StringBuilder cur = new StringBuilder();
        double curStart = 0;
        double curEnd = 0;
        for (Word w : words) {
            if (cur.length() == 0) {
                curStart = w.start;
            } else if (w.start - curEnd > 0.9 || w.end - curStart > 10.0) {
                segs.add(new Seg(curStart, curEnd, cur.toString().trim()));
                cur = new StringBuilder();
                curStart = w.start;
            }
            if (cur.length() > 0) cur.append(' ');
            cur.append(w.word);
            curEnd = w.end;
        }
        if (cur.length() > 0) segs.add(new Seg(curStart, curEnd, cur.toString().trim()));
        return segs;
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

    private synchronized Model ensureModel(String lang) throws Exception {
        String zipName = MODEL_ZIPS.get(lang);
        if (zipName == null) zipName = MODEL_ZIPS.get("en");
        File baseDir = new File(getContext().getFilesDir(), "vosk-models");
        File modelDir = new File(baseDir, zipName);
        File marker = new File(modelDir, ".ready");
        if (marker.exists() && new File(modelDir, "am").exists()) {
            return modelFor(modelDir, lang);
        }
        notifyProgress(18, "Downloading the speech model (first time only, ~40 MB)…");
        if (!baseDir.exists()) baseDir.mkdirs();
        File zipFile = new File(getContext().getCacheDir(), zipName + ".zip");
        downloadToFile("https://alphacephei.com/vosk/models/" + zipName + ".zip", zipFile);
        notifyProgress(42, "Unpacking the speech model…");
        unzip(zipFile, baseDir);
        zipFile.delete();
        if (!marker.exists()) {
            // unzip may have created the folder or nested it; normalize.
            File nested = new File(baseDir, zipName);
            if (!nested.exists()) {
                File[] kids = baseDir.listFiles();
                if (kids != null) {
                    for (File k : kids) {
                        if (k.isDirectory() && new File(k, "am").exists()) {
                            // rename/move into place by symlink-free copy marker handled by path choice below
                            modelDir = k;
                            break;
                        }
                    }
                }
            }
            File m = new File(modelDir, ".ready");
            m.createNewFile();
        }
        notifyProgress(48, "Speech model ready.");
        return modelFor(modelDir, lang);
    }

    private Model modelFor(File modelDir, String lang) throws Exception {
        if (cachedModel != null && cachedModelLang.equals(lang)) return cachedModel;
        if (cachedModel != null) {
            try { cachedModel.close(); } catch (Exception ignored) { }
            cachedModel = null;
        }
        cachedModel = new Model(modelDir.getAbsolutePath());
        cachedModelLang = lang;
        return cachedModel;
    }

    private void downloadToFile(String urlStr, File dest) throws Exception {
        HttpURLConnection conn = (HttpURLConnection) new URL(urlStr).openConnection();
        conn.setRequestProperty("User-Agent", DESKTOP_UA);
        conn.setConnectTimeout(30000);
        conn.setReadTimeout(300000);
        conn.connect();
        int code = conn.getResponseCode();
        if (code < 200 || code >= 300) {
            throw new Exception("model download failed (HTTP " + code + ")");
        }
        long total = conn.getContentLengthLong();
        long done = 0;
        try (InputStream in = new BufferedInputStream(conn.getInputStream());
             OutputStream out = new BufferedOutputStream(new FileOutputStream(dest))) {
            byte[] buf = new byte[8192];
            int n;
            long lastNotify = 0;
            while ((n = in.read(buf)) >= 0) {
                if (n == 0) continue;
                out.write(buf, 0, n);
                done += n;
                if (total > 0 && done - lastNotify > total / 20) {
                    lastNotify = done;
                    notifyProgress(18 + (int) (25 * done / (double) total), "Downloading the speech model… " + (done / (1024 * 1024)) + " MB");
                }
            }
        } finally {
            conn.disconnect();
        }
    }

    private void unzip(File zipFile, File destDir) throws Exception {
        String destCanonical = destDir.getCanonicalPath();
        try (ZipInputStream zin = new ZipInputStream(new FileInputStream(zipFile))) {
            ZipEntry entry;
            byte[] buf = new byte[8192];
            while ((entry = zin.getNextEntry()) != null) {
                File target = new File(destDir, entry.getName());
                String targetCanonical = target.getCanonicalPath();
                if (!targetCanonical.startsWith(destCanonical)) {
                    continue; // zip-slip guard
                }
                if (entry.isDirectory()) {
                    target.mkdirs();
                } else {
                    target.getParentFile().mkdirs();
                    try (OutputStream out = new BufferedOutputStream(new FileOutputStream(target))) {
                        int n;
                        while ((n = zin.read(buf)) >= 0) out.write(buf, 0, n);
                    }
                }
                zin.closeEntry();
            }
        }
    }

    // ------------------------------------------------------------ helpers

    private void notifyProgress(int pct, String text) {
        try {
            JSObject data = new JSObject();
            data.put("pct", pct);
            data.put("text", text);
            notifyListeners("transcribeProgress", data);
        } catch (Exception ignored) { }
    }

    private String friendlyError(Exception e) {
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

    static class Word {
        String word;
        double start;
        double end;
        Word(String word, double start, double end) {
            this.word = word;
            this.start = start;
            this.end = end;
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
