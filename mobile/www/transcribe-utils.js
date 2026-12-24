// Pure helpers for the Transcribe tool (no DOM, no Capacitor) so they can be
// unit-tested in Node and reused by app.js in the WebView.
// YouTube caption parsing mirrors the desktop transcriber.py logic.

export function extractVideoId(url) {
  if (!url) return null;
  url = String(url).trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(url)) return url;
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    if (host === 'youtu.be' || host === 'www.youtu.be') {
      const id = u.pathname.replace(/^\//, '').split('/')[0];
      return /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
    }
    const ytHosts = ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtube-nocookie.com', 'www.youtube-nocookie.com'];
    if (ytHosts.includes(host)) {
      if (u.pathname === '/watch') {
        const v = u.searchParams.get('v');
        return /^[A-Za-z0-9_-]{11}$/.test(v || '') ? v : null;
      }
      const m = u.pathname.match(/^\/(shorts|embed|v|live)\/([A-Za-z0-9_-]{11})/);
      if (m) return m[2];
    }
  } catch (e) {
    return null;
  }
  return null;
}

const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

export function decodeEntities(text) {
  return String(text == null ? '' : text)
    .replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g, (whole, body) => {
      if (body.charAt(0) === '#') {
        const code = (body.charAt(1) === 'x' || body.charAt(1) === 'X')
          ? parseInt(body.slice(2), 16)
          : parseInt(body.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
      }
      return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, body) ? NAMED_ENTITIES[body] : whole;
    });
}

export function cleanCaptionText(text) {
  return decodeEntities(String(text || '').replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseJson3Captions(data) {
  const segments = [];
  const events = (data && data.events) || [];
  for (const ev of events) {
    if (!ev || typeof ev !== 'object') continue;
    const segs = Array.isArray(ev.segs) ? ev.segs : [];
    const text = cleanCaptionText(segs.map((s) => (s && s.utf8) || '').join(''));
    if (!text) continue;
    const start = (ev.tStartMs || 0) / 1000;
    const dur = (ev.dDurationMs || 0) / 1000;
    segments.push({ start: start, end: start + dur, text: text });
  }
  return segments;
}

export function parseSrv3Captions(xmlText) {
  const segments = [];
  const re = /<p\b([^>]*)>([\s\S]*?)<\/p>/g;
  let m;
  const xml = String(xmlText || '');
  while ((m = re.exec(xml)) !== null) {
    const attrs = m[1] || '';
    const tMatch = attrs.match(/\bt="(\d+)"/);
    const dMatch = attrs.match(/\bd="(\d+)"/);
    const text = cleanCaptionText(m[2] || '');
    if (!text) continue;
    const start = tMatch ? parseInt(tMatch[1], 10) / 1000 : 0;
    const dur = dMatch ? parseInt(dMatch[1], 10) / 1000 : 0;
    segments.push({ start: start, end: start + dur, text: text });
  }
  return segments;
}

export function finalizeSegments(segments) {
  const list = Array.isArray(segments) ? segments : [];
  const out = [];
  list.forEach((seg, i) => {
    let s = seg;
    if (s.end <= s.start) {
      const nxt = i + 1 < list.length ? list[i + 1].start : s.start + 2;
      s = { start: s.start, end: Math.max(nxt, s.start + 0.5), text: s.text };
    }
    const prev = out[out.length - 1];
    if (prev && prev.text === s.text && Math.abs(prev.start - s.start) < 3) {
      prev.end = s.end;
      return;
    }
    out.push({ start: s.start, end: s.end, text: s.text });
  });
  return out;
}

// Decode the JSON array beginning at text[start] === '[' (string-aware scan).
export function decodeJsonArrayAt(text, start) {
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < text.length; i++) {
    const ch = text.charAt(i);
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '[') depth += 1;
    else if (ch === ']') {
      depth -= 1;
      if (depth === 0) return JSON.parse(text.slice(start, i + 1));
    }
  }
  return null;
}

export function extractCaptionTracksFromHtml(pageHtml) {
  const html = String(pageHtml || '');
  const marker = '"captionTracks":';
  const pos = html.indexOf(marker);
  if (pos < 0) return { tracks: [], title: '' };
  const arrStart = html.indexOf('[', pos);
  if (arrStart < 0) return { tracks: [], title: '' };
  let tracks = [];
  try {
    tracks = decodeJsonArrayAt(html, arrStart) || [];
  } catch (e) {
    tracks = [];
  }
  let title = '';
  const vd = html.indexOf('"videoDetails"');
  if (vd >= 0) {
    const m = html.slice(vd, vd + 2000).match(/"title"\s*:\s*"((?:[^"\\]|\\.)*)"/);
    if (m) {
      try { title = JSON.parse('"' + m[1] + '"'); } catch (e) { title = m[1]; }
    }
  }
  return {
    tracks: (Array.isArray(tracks) ? tracks : []).filter((t) => t && typeof t === 'object' && t.baseUrl),
    title: title
  };
}

export function pickCaptionTrack(tracks, language) {
  if (!tracks || !tracks.length) return null;
  const lang = String(language || '').trim().toLowerCase();
  function score(t) {
    const code = String(t.languageCode || '').toLowerCase();
    let s = 0;
    if (lang) {
      if (code === lang) s += 8;
      else if (code.indexOf(lang) === 0) s += 4;
    } else {
      if (code === 'en') s += 8;
      else if (code.indexOf('en') === 0) s += 4;
    }
    if (t.kind !== 'asr') s += 1; // prefer human captions on ties
    return s;
  }
  let best = tracks[0];
  let bestScore = score(best);
  for (let i = 1; i < tracks.length; i++) {
    const sc = score(tracks[i]);
    if (sc > bestScore) { best = tracks[i]; bestScore = sc; }
  }
  return best;
}

export function buildTimedtextUrl(baseUrl, fmt) {
  const sep = baseUrl.indexOf('?') >= 0 ? '&' : '?';
  return baseUrl + sep + 'fmt=' + fmt;
}

// ANDROID_VR Innertube player request (mirrors yt-dlp's jsless client):
// caption URLs issued to this client download without a PO token.
export const ANDROID_VR_UA = 'com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip';

export function buildAndroidVrPlayerRequest(videoId, visitorData, apiKey, options) {
  const opts = options || {};
  const client = {
    clientName: 'ANDROID_VR',
    clientVersion: '1.65.10',
    deviceMake: 'Oculus',
    deviceModel: 'Quest 3',
    androidSdkVersion: 32,
    userAgent: ANDROID_VR_UA,
    osName: 'Android',
    osVersion: '12L',
    hl: 'en',
    gl: 'US'
  };
  if (visitorData && !opts.noVisitor) client.visitorData = visitorData;
  const headers = {
    'User-Agent': ANDROID_VR_UA,
    'X-YouTube-Client-Name': '28',
    'X-YouTube-Client-Version': '1.65.10',
    'Content-Type': 'application/json'
  };
  if (visitorData && !opts.noVisitor) headers['X-Goog-Visitor-Id'] = visitorData;
  if (opts.minimalHeaders) {
    delete headers['X-Goog-Visitor-Id'];
  }
  return {
    url: 'https://www.youtube.com/youtubei/v1/player?key=' + apiKey + '&prettyPrint=false',
    headers: headers,
    body: {
      context: { client: client },
      videoId: videoId,
      playbackContext: { contentPlaybackContext: { html5Preference: 'HTML5_PREF_WANTS' } },
      racyCheckOk: true,
      contentCheckOk: true
    }
  };
}

// Pick the best downloadable audio format from a player response.
// Prefers audio-only MP4 (itag 140), then other audio-only, then muxed 18.
export function extractAudioFormat(playerData) {
  const sd = (playerData && playerData.streamingData) || {};
  const lists = [sd.adaptiveFormats || [], sd.formats || []];
  const withUrl = [];
  lists.forEach((list) => {
    (Array.isArray(list) ? list : []).forEach((f) => {
      if (f && f.url) withUrl.push(f);
    });
  });
  function pick(pred) {
    for (const f of withUrl) if (pred(f)) return f;
    return null;
  }
  const mimeOf = (f) => String(f.mimeType || '').toLowerCase();
  const chosen =
    pick((f) => f.itag === 140 && mimeOf(f).indexOf('audio/') === 0) ||
    pick((f) => mimeOf(f).indexOf('audio/mp4') === 0) ||
    pick((f) => mimeOf(f).indexOf('audio/') === 0) ||
    pick((f) => f.itag === 18);
  if (!chosen) return null;
  return {
    url: chosen.url,
    mimeType: chosen.mimeType || '',
    itag: chosen.itag,
    contentLength: parseInt(chosen.contentLength || '0', 10) || 0
  };
}

export function extractPlayerCaptionTracks(playerData) {
  const renderer = playerData && playerData.captions && playerData.captions.playerCaptionsTracklistRenderer;
  const tracks = renderer && Array.isArray(renderer.captionTracks) ? renderer.captionTracks : [];
  return tracks.filter((t) => t && t.baseUrl);
}

export function fmtSrtTs(seconds) {
  let total = Math.max(0, Math.floor(Number(seconds) || 0));
  let ms = Math.round(((Number(seconds) || 0) - total) * 1000);
  if (ms >= 1000) { ms -= 1000; total += 1; }
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return pad(h) + ':' + pad(m) + ':' + pad(s) + ',' + String(ms).padStart(3, '0');
}

export function fmtClock(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h ? (h + ':' + mm + ':' + ss) : (mm + ':' + ss);
}

export function segmentsToText(segments) {
  const lines = [];
  (segments || []).forEach((seg) => {
    const t = cleanCaptionText(seg && seg.text);
    if (t && lines[lines.length - 1] !== t) lines.push(t);
  });
  return lines.join('\n');
}

export function segmentsToSrt(segments) {
  const out = [];
  let idx = 1;
  (segments || []).forEach((seg) => {
    const t = cleanCaptionText(seg && seg.text);
    if (!t) return;
    out.push(String(idx));
    out.push(fmtSrtTs(seg.start) + ' --> ' + fmtSrtTs(seg.end));
    out.push(t);
    out.push('');
    idx += 1;
  });
  return out.join('\n');
}

// Mix channel data down to mono and resample (linear interpolation) to 16 kHz
// float32 samples for Whisper. Pure math — works on decoded AudioBuffers.
export function downmixResample(channelDatas, inputRate, outputRate) {
  const outRate = outputRate || 16000;
  if (!channelDatas || !channelDatas.length) return new Float32Array(0);
  const frames = channelDatas[0].length;
  if (!frames) return new Float32Array(0);
  const mono = new Float32Array(frames);
  if (channelDatas.length === 1) {
    mono.set(channelDatas[0]);
  } else {
    for (let i = 0; i < frames; i++) {
      let sum = 0;
      for (let c = 0; c < channelDatas.length; c++) sum += channelDatas[c][i] || 0;
      mono[i] = sum / channelDatas.length;
    }
  }
  if (!inputRate || inputRate === outRate) return mono;
  const ratio = inputRate / outRate;
  const outLen = Math.floor(frames / ratio);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const lo = Math.floor(pos);
    const hi = Math.min(frames - 1, lo + 1);
    const frac = pos - lo;
    out[i] = mono[lo] * (1 - frac) + mono[hi] * frac;
  }
  return out;
}

export function sliceAudio(audio, startSec, endSec, sampleRate) {
  const from = Math.max(0, Math.floor(startSec * sampleRate));
  const to = Math.min(audio.length, Math.floor(endSec * sampleRate));
  return audio.slice(from, to);
}
