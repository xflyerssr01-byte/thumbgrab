// ThumbGrab mobile (browser / Capacitor WebView) — no Qt backend.
// Thumbnails are fetched directly from YouTube's CDN in the browser and
// converted with Canvas (PNG/JPG) or gifenc (GIF). Downloads use a normal
// anchor in a browser, and the Capacitor Filesystem plugin inside the app.
import * as TUtils from './transcribe-utils.js';

(() => {
  // ---------- DOM ----------
  const urlInput = document.getElementById('urlInput');
  const fetchBtn = document.getElementById('fetchBtn');
  const clearBtn = document.getElementById('clearBtn');
  const pasteBtn = document.getElementById('pasteBtn');
  const downloadBtn = document.getElementById('downloadBtn');
  const downloadLabel = document.getElementById('downloadLabel');
  const openSourceBtn = document.getElementById('openSourceBtn');
  const previewStage = document.getElementById('previewStage');
  const resultCard = document.getElementById('resultCard');
  const thumbImage = document.getElementById('thumbImage');
  const statusDot = document.getElementById('statusDot');
  const statusText = document.getElementById('statusText');
  const metaId = document.getElementById('metaId');
  const metaRes = document.getElementById('metaRes');
  const metaSize = document.getElementById('metaSize');
  const metaFormat = document.getElementById('metaFormat');
  const qualityPill = document.getElementById('qualityPill');
  const thumbFormatBtns = document.querySelectorAll('.thumb-format-btn');
  const downloadOverlay = document.getElementById('downloadOverlay');
  const dlCard = document.getElementById('dlCard');
  const dlSpinner = document.getElementById('dlSpinner');
  const dlLabel = document.getElementById('dlLabel');
  const dlPercent = document.getElementById('dlPercent');
  const dlFill = document.getElementById('dlFill');
  const dlTrack = document.getElementById('dlTrack');

  // Comment Picker DOM
  const tabThumbnailBtn = document.getElementById('tabThumbnailBtn');
  const tabPickerBtn = document.getElementById('tabPickerBtn');
  const thumbnailView = document.getElementById('thumbnailView');
  const pickerView = document.getElementById('pickerView');
  const pickerUrlInput = document.getElementById('pickerUrlInput');
  const pickerPasteBtn = document.getElementById('pickerPasteBtn');
  const pickerFetchBtn = document.getElementById('pickerFetchBtn');
  const optUnique = document.getElementById('optUnique');
  const optReplies = document.getElementById('optReplies');
  const pickerProgressWrap = document.getElementById('pickerProgressWrap');
  const pickerTrack = document.getElementById('pickerTrack');
  const pickerFill = document.getElementById('pickerFill');
  const pickerProgressText = document.getElementById('pickerProgressText');
  const pickerStats = document.getElementById('pickerStats');
  const statComments = document.getElementById('statComments');
  const statUsers = document.getElementById('statUsers');
  const statUsersLabel = document.getElementById('statUsersLabel');
  const participantsList = document.getElementById('participantsList');
  const winnerZone = document.getElementById('winnerZone');
  const winnerCard = document.getElementById('winnerCard');
  const winnerName = document.getElementById('winnerName');
  const winnerComment = document.getElementById('winnerComment');
  const winnerConfetti = document.getElementById('winnerConfetti');
  const pickWinnerBtn = document.getElementById('pickWinnerBtn');
  const pickWinnerLabel = document.getElementById('pickWinnerLabel');
  const pickerStatus = document.getElementById('pickerStatus');
  const pickerModeBtns = document.querySelectorAll('.picker-mode-btn');

  // Transcribe DOM (added below the Comment Picker)
  const tabTranscribeBtn = document.getElementById('tabTranscribeBtn');
  const transcribeView = document.getElementById('transcribeView');
  const openTranscribeBtn = document.getElementById('openTranscribeBtn');
  const transcribeModeBtns = document.querySelectorAll('.transcribe-mode-btn');
  const transcribeFilePanel = document.getElementById('transcribeFilePanel');
  const transcribeLinkPanel = document.getElementById('transcribeLinkPanel');
  const transcribeDropzone = document.getElementById('transcribeDropzone');
  const transcribeDropzoneTitle = document.getElementById('transcribeDropzoneTitle');
  const transcribeDropzoneSub = document.getElementById('transcribeDropzoneSub');
  const transcribeFileInput = document.getElementById('transcribeFileInput');
  const transcribeUrlInput = document.getElementById('transcribeUrlInput');
  const transcribePasteBtn = document.getElementById('transcribePasteBtn');
  const transcribeLangSelect = document.getElementById('transcribeLangSelect');
  const transcribeBtn = document.getElementById('transcribeBtn');
  const transcribeBtnLabel = document.getElementById('transcribeBtnLabel');
  const transcribeProgressWrap = document.getElementById('transcribeProgressWrap');
  const transcribeTrack = document.getElementById('transcribeTrack');
  const transcribeFill = document.getElementById('transcribeFill');
  const transcribeProgressText = document.getElementById('transcribeProgressText');
  const transcribeResult = document.getElementById('transcribeResult');
  const transcribeMeta = document.getElementById('transcribeMeta');
  const transcribeSegments = document.getElementById('transcribeSegments');
  const transcribeText = document.getElementById('transcribeText');
  const transcribeCopyBtn = document.getElementById('transcribeCopyBtn');
  const transcribeTxtBtn = document.getElementById('transcribeTxtBtn');
  const transcribeSrtBtn = document.getElementById('transcribeSrtBtn');
  const transcribeStatus = document.getElementById('transcribeStatus');
  const refreshAppBtn = document.getElementById('refreshAppBtn');

  const CANDIDATES = ['maxresdefault', 'sddefault', 'hqdefault', 'mqdefault', 'default'];

  // ---------- State ----------
  let busy = false;
  let selectedThumbFormat = 'JPG';
  let thumbBlob = null;        // original downloaded thumbnail bytes
  let thumbObjectUrl = '';     // preview URL (revoked on replace/clear)
  let thumbMeta = null;        // {videoId, quality, width, height, size, sourceUrl}
  let dlTimer = null;          // download-progress animation timer
  let dlPct = 0;               // current download progress (0-100)
  let dlStartTime = 0;         // when the current download animation started
  let pickerMode = 'video';    // 'video' | 'community'
  let pickerBusy = false;
  let pickerParticipants = []; // [{key, name, count, sampleText, sampleTime}]
  let pickerCommentCount = 0;  // total comments fetched in the last run
  let transcribeMode = 'file';
  let transcribeBusy = false;
  let transcribeFileObj = null;
  let lastTranscript = null;
  let transcriberPromise = null;
  let nativeTranscriber = null;
  let nativeProgressWired = false;
  let nativeLastProgressAt = 0;
  let lastNativeError = '';
  let transcribeStartedAt = 0;
  let nativeFileFallbackActive = false;

  const isNative = !!(window.Capacitor && typeof window.Capacitor.isNativePlatform === 'function' && window.Capacitor.isNativePlatform());

  // ---------- Helpers ----------
  function setStatus(message, state) {
    statusText.textContent = message;
    statusDot.className = 'status-dot ' + (state || 'idle');
  }

  function setBusy(isBusy) {
    busy = isBusy;
    fetchBtn.disabled = isBusy;
    urlInput.disabled = isBusy;
    pasteBtn.disabled = isBusy;
    clearBtn.disabled = isBusy;
    downloadBtn.disabled = isBusy || !thumbBlob;
    thumbFormatBtns.forEach((btn) => { btn.disabled = isBusy; });
    const fetchLabel = fetchBtn.querySelector('span');
    if (fetchLabel) fetchLabel.textContent = isBusy ? 'Fetching...' : 'Get thumbnail';
  }

  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return '—';
    const units = ['B', 'KB', 'MB', 'GB'];
    let i = 0;
    let n = bytes;
    while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
    return n.toFixed(i === 0 || n >= 100 ? 0 : 1) + ' ' + units[i];
  }

  function qualityLabel(name) {
    const map = {
      maxresdefault: 'Max resolution',
      sddefault: 'Standard definition',
      hqdefault: 'High quality',
      mqdefault: 'Medium quality',
      default: 'Default'
    };
    return map[name] || name || '—';
  }

  function extractVideoId(url) {
    if (!url) return null;
    url = url.trim();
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

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Could not load image'));
      img.src = src;
    });
  }

  async function copyToClipboard(text) {
    if (!text) return false;
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (_) { ok = false; }
      document.body.removeChild(ta);
      return ok;
    }
  }

  // ---------- Preview / meta UI ----------
  function showEmpty() {
    previewStage.classList.remove('is-loading', 'has-image');
    thumbImage.removeAttribute('src');
    if (resultCard) resultCard.hidden = true;
  }

  function showLoading() {
    previewStage.classList.add('is-loading');
    previewStage.classList.remove('has-image');
    if (resultCard) resultCard.hidden = false;
  }

  function showImage(objectUrl) {
    thumbImage.src = objectUrl;
    previewStage.classList.remove('is-loading');
    previewStage.classList.add('has-image');
    if (resultCard) resultCard.hidden = false;
  }

  function resetMeta() {
    metaId.textContent = '—';
    metaRes.textContent = '—';
    metaSize.textContent = '—';
    metaFormat.textContent = '—';
    qualityPill.textContent = 'Max quality';
    qualityPill.classList.remove('active');
  }

  function setMeta(meta) {
    metaId.textContent = meta.videoId || '—';
    metaRes.textContent = (meta.width && meta.height) ? (meta.width + ' × ' + meta.height + ' px') : '—';
    metaSize.textContent = formatBytes(meta.size);
    metaFormat.textContent = 'JPG (original)';
    qualityPill.textContent = qualityLabel(meta.quality);
    qualityPill.classList.toggle('active', !!meta.quality);
  }

  function clearThumb() {
    thumbBlob = null;
    thumbMeta = null;
    if (thumbObjectUrl) {
      URL.revokeObjectURL(thumbObjectUrl);
      thumbObjectUrl = '';
    }
  }

  function resetAll() {
    clearThumb();
    showEmpty();
    resetMeta();
    downloadBtn.disabled = true;
    openSourceBtn.disabled = true;
    setStatus('Ready. Paste a YouTube link to begin.', 'idle');
  }

  // ---------- Format selection ----------
  function setThumbFormat(fmt) {
    selectedThumbFormat = fmt;
    thumbFormatBtns.forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.format === fmt);
    });
    if (downloadLabel) downloadLabel.textContent = 'Download ' + fmt;
  }

  // ---------- Fetch thumbnail (browser) ----------
  async function handleFetch() {
    const url = urlInput.value.trim();
    if (!url) {
      setStatus('Paste a YouTube URL to get started.', 'error');
      urlInput.focus();
      return;
    }
    const videoId = extractVideoId(url);
    if (!videoId) {
      setStatus('Could not find a valid YouTube video ID in that URL.', 'error');
      return;
    }

    clearThumb();
    setBusy(true);
    showLoading();
    setStatus('Fetching the highest-quality thumbnail...', 'busy');
    downloadBtn.disabled = true;
    openSourceBtn.disabled = true;

    let lastError = 'No thumbnail found for this video.';
    try {
      for (const name of CANDIDATES) {
        const sourceUrl = 'https://img.youtube.com/vi/' + videoId + '/' + name + '.jpg';
        let blob;
        try {
          const resp = await fetch(sourceUrl, { mode: 'cors' });
          if (!resp.ok) { lastError = 'HTTP ' + resp.status + ' for ' + name; continue; }
          blob = await resp.blob();
        } catch (e) {
          lastError = 'Network error — check your connection and try again.';
          continue;
        }
        if (!blob || blob.size === 0) { lastError = 'Empty response for ' + name; continue; }

        const objectUrl = URL.createObjectURL(blob);
        let img;
        try {
          img = await loadImage(objectUrl);
        } catch (e) {
          URL.revokeObjectURL(objectUrl);
          lastError = 'Unrecognized image for ' + name;
          continue;
        }
        // YouTube's tiny placeholder for missing maxres thumbnails
        if (img.naturalWidth <= 120 && img.naturalHeight <= 90) {
          URL.revokeObjectURL(objectUrl);
          lastError = 'Placeholder image for ' + name;
          continue;
        }

        thumbBlob = blob;
        thumbObjectUrl = objectUrl;
        thumbMeta = {
          videoId: videoId,
          quality: name,
          width: img.naturalWidth,
          height: img.naturalHeight,
          size: blob.size,
          sourceUrl: sourceUrl
        };
        setMeta(thumbMeta);
        showImage(objectUrl);
        setBusy(false);
        downloadBtn.disabled = false;
        openSourceBtn.disabled = false;
        setStatus('Thumbnail ready · ' + thumbMeta.width + '×' + thumbMeta.height + ' · ' + qualityLabel(name) + '.', 'ok');
        return;
      }
      throw new Error(lastError);
    } catch (err) {
      clearThumb();
      resetMeta();
      showEmpty();
      setBusy(false);
      downloadBtn.disabled = true;
      openSourceBtn.disabled = true;
      setStatus(err.message || 'Could not fetch the thumbnail.', 'error');
    }
  }

  // ---------- Conversion + save ----------
  function canvasToBlob(canvas, type, quality) {
    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Could not encode image'));
      }, type, quality);
    });
  }

  async function blobToGif(blob) {
    const { GIFEncoder, quantize, applyPalette } = await import('./vendor/gifenc.esm.js');
    const objectUrl = URL.createObjectURL(blob);
    try {
      const img = await loadImage(objectUrl);
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
      const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const palette = quantize(data, 256);
      const index = applyPalette(data, palette);
      const gif = GIFEncoder();
      gif.writeFrame(index, width, height, { palette });
      gif.finish();
      return new Blob([gif.bytes()], { type: 'image/gif' });
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  async function convertThumbBlob(format) {
    if (format === 'JPG') return thumbBlob; // original bytes, untouched
    const objectUrl = URL.createObjectURL(thumbBlob);
    try {
      const img = await loadImage(objectUrl);
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d');
      if (format === 'PNG') {
        ctx.drawImage(img, 0, 0);
        return await canvasToBlob(canvas, 'image/png');
      }
      // GIF handled separately (needs gifenc + ImageData)
      throw new Error('Unsupported format');
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',', 2)[1]);
      reader.onerror = () => reject(new Error('Could not read image'));
      reader.readAsDataURL(blob);
    });
  }

  async function saveBlob(blob, filename) {
    if (isNative) {
      // Android WebView cannot download blob: links — save via Capacitor Filesystem.
      const { Filesystem, Directory } = await import('@capacitor/filesystem');
      const base64 = await blobToBase64(blob);
      await Filesystem.writeFile({ path: filename, data: base64, directory: Directory.Documents });
      return 'documents';
    }
    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 4000);
    return 'download';
  }

  // ---------- Download progress animation (in the preview window) ----------
  function renderDownloadProgress() {
    const p = Math.round(dlPct);
    dlFill.style.width = p + '%';
    dlPercent.textContent = p + '%';
    dlTrack.setAttribute('aria-valuenow', String(p));
    if (!dlCard.classList.contains('is-done') && !dlCard.classList.contains('is-error')) {
      dlLabel.textContent = dlPct < 30
        ? 'Preparing your file…'
        : dlPct < 72
          ? 'Converting…'
          : 'Saving to your phone…';
    }
  }

  function stopDownloadAnimation() {
    if (dlTimer) {
      clearInterval(dlTimer);
      dlTimer = null;
    }
  }

  function hideDownloadOverlay() {
    if (downloadOverlay) downloadOverlay.hidden = true;
    previewStage.classList.remove('is-downloading');
    dlCard.classList.remove('is-done', 'is-error');
    dlSpinner.classList.remove('done');
    dlSpinner.textContent = '';
  }

  function startDownloadAnimation() {
    stopDownloadAnimation();
    dlPct = 0;
    dlStartTime = Date.now();
    dlCard.classList.remove('is-done', 'is-error');
    dlSpinner.classList.remove('done');
    dlSpinner.textContent = '';
    downloadOverlay.hidden = false;
    previewStage.classList.add('is-downloading');
    renderDownloadProgress();
    // Ease toward 92% while conversion/save runs; finish jumps to 100%.
    dlTimer = setInterval(() => {
      if (dlPct >= 92) return;
      dlPct += (92 - dlPct) * 0.07 + 0.7;
      if (dlPct > 92) dlPct = 92;
      renderDownloadProgress();
    }, 60);
  }

  function finishDownloadAnimation() {
    stopDownloadAnimation();
    dlCard.classList.add('is-done');
    dlSpinner.classList.add('done');
    dlSpinner.textContent = '✓';
    dlLabel.textContent = 'Download complete';
    dlPct = 100;
    renderDownloadProgress();
    setTimeout(hideDownloadOverlay, 950);
  }

  function failDownloadAnimation() {
    stopDownloadAnimation();
    dlCard.classList.add('is-error');
    dlLabel.textContent = 'Download failed';
    renderDownloadProgress();
    setTimeout(hideDownloadOverlay, 1000);
  }

  async function handleDownload() {
    if (!thumbBlob || !thumbMeta || busy) return;
    const format = selectedThumbFormat;
    const ext = format === 'JPG' ? 'jpg' : format.toLowerCase();
    const filename = thumbMeta.videoId + '_' + thumbMeta.quality + '.' + ext;

    setBusy(true);
    startDownloadAnimation();
    setStatus('Preparing ' + format + ' download...', 'busy');
    try {
      const outBlob = format === 'GIF' ? await blobToGif(thumbBlob) : await convertThumbBlob(format);
      const where = await saveBlob(outBlob, filename);
      // Keep the animation visible briefly even for instant conversions.
      const waitMs = Math.max(0, 1100 - (Date.now() - dlStartTime));
      if (waitMs) await new Promise((resolve) => setTimeout(resolve, waitMs));
      finishDownloadAnimation();
      setBusy(false);
      if (!where || where === 'download') downloadBtn.disabled = false;
      setStatus(
        'Saved ' + filename + ' (' + formatBytes(outBlob.size) + ')' +
        (where === 'documents' ? ' — find it in your Files app (Documents).' : '.'),
        'ok'
      );
    } catch (err) {
      failDownloadAnimation();
      setBusy(false);
      downloadBtn.disabled = !thumbBlob;
      setStatus('Download failed: ' + (err.message || err), 'error');
    }
  }

  async function handlePaste() {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        urlInput.value = text.trim();
        urlInput.focus();
        setStatus('Link pasted. Ready to fetch.', 'idle');
      } else {
        setStatus('Clipboard is empty.', 'error');
      }
    } catch (e) {
      urlInput.focus();
      setStatus('Could not read clipboard automatically. Press Ctrl+V to paste.', 'idle');
    }
  }

  async function handleCopySource() {
    if (!thumbMeta || !thumbMeta.sourceUrl) return;
    const ok = await copyToClipboard(thumbMeta.sourceUrl);
    if (ok) {
      openSourceBtn.classList.add('copied');
      setStatus('Source image URL copied to clipboard.', 'ok');
      setTimeout(() => openSourceBtn.classList.remove('copied'), 1200);
    } else {
      setStatus('Could not copy the URL.', 'error');
    }
  }

  function handleClear() {
    urlInput.value = '';
    resetAll();
    urlInput.focus();
  }

  // ---------- Wire up UI ----------
  fetchBtn.addEventListener('click', handleFetch);
  downloadBtn.addEventListener('click', handleDownload);
  clearBtn.addEventListener('click', handleClear);
  pasteBtn.addEventListener('click', handlePaste);
  openSourceBtn.addEventListener('click', handleCopySource);
  thumbFormatBtns.forEach((btn) => {
    btn.addEventListener('click', () => setThumbFormat(btn.dataset.format));
  });

  // Comment Picker wiring
  if (tabThumbnailBtn) tabThumbnailBtn.addEventListener('click', () => setAppView('thumbnail'));
  if (tabPickerBtn) tabPickerBtn.addEventListener('click', () => setAppView('picker'));
  pickerModeBtns.forEach((btn) => {
    btn.addEventListener('click', () => setPickerMode(btn.dataset.mode));
  });
  if (pickerFetchBtn) pickerFetchBtn.addEventListener('click', handlePickerFetch);
  if (pickerPasteBtn) pickerPasteBtn.addEventListener('click', handlePickerPaste);
  if (pickWinnerBtn) pickWinnerBtn.addEventListener('click', pickWinner);
  if (pickerUrlInput) {
    pickerUrlInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handlePickerFetch();
      }
    });
  }

  // Transcribe wiring (added — leaving thumbnail/picker handlers above untouched)
  if (tabTranscribeBtn) tabTranscribeBtn.addEventListener('click', () => showTranscribeView(false));
  if (openTranscribeBtn) openTranscribeBtn.addEventListener('click', () => showTranscribeView(true));
  if (tabThumbnailBtn) tabThumbnailBtn.addEventListener('click', hideTranscribeView);
  if (tabPickerBtn) tabPickerBtn.addEventListener('click', hideTranscribeView);
  transcribeModeBtns.forEach((btn) => {
    btn.addEventListener('click', () => setTranscribeMode(btn.dataset.tmode));
  });
  if (transcribeDropzone) transcribeDropzone.addEventListener('click', requestTranscribeFile);
  if (transcribeFileInput) transcribeFileInput.addEventListener('change', handleTranscribeFileInput);
  if (transcribePasteBtn) transcribePasteBtn.addEventListener('click', handleTranscribePaste);
  if (transcribeBtn) transcribeBtn.addEventListener('click', handleTranscribeButton);
  if (transcribeCopyBtn) transcribeCopyBtn.addEventListener('click', handleTranscribeCopy);
  if (transcribeTxtBtn) transcribeTxtBtn.addEventListener('click', () => handleTranscriptDownload('txt'));
  if (transcribeSrtBtn) transcribeSrtBtn.addEventListener('click', () => handleTranscriptDownload('srt'));
  if (transcribeUrlInput) {
    transcribeUrlInput.addEventListener('input', refreshTranscribeBtn);
    transcribeUrlInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleTranscribeButton();
      }
    });
  }
  setTranscribeMode('file');
  if (refreshAppBtn) refreshAppBtn.addEventListener('click', () => { window.location.reload(); });

  urlInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleFetch();
    }
  });

  document.addEventListener('dragover', (e) => { e.preventDefault(); });
  document.addEventListener('drop', (e) => {
    e.preventDefault();
    const text = e.dataTransfer && e.dataTransfer.getData('text/plain');
    if (text) {
      urlInput.value = text.trim();
      setStatus('Link dropped. Ready to fetch.', 'idle');
    }
  });

  // ---------- Comment Picker ----------
  const PICKER_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
  const AVATAR_COLORS = ['#4285F4', '#EA4335', '#FBBC05', '#34A853', '#FF7444', '#576A8F', '#9C6DD7', '#2CA6A4'];

  function extractPostId(url) {
    if (!url) return null;
    const m = String(url).match(/\/post\/([A-Za-z0-9_-]+)/);
    return m ? m[1] : null;
  }

  function setPickerStatus(message, state) {
    if (!pickerStatus) return;
    pickerStatus.textContent = message;
    pickerStatus.className = 'picker-status ' + (state || '');
  }

  function setPickerProgress(pct, text) {
    const p = Math.max(0, Math.min(100, Math.round(pct)));
    if (pickerProgressWrap) pickerProgressWrap.hidden = false;
    if (pickerFill) pickerFill.style.width = p + '%';
    if (pickerTrack) pickerTrack.setAttribute('aria-valuenow', String(p));
    if (text && pickerProgressText) pickerProgressText.textContent = text;
  }

  function setPickerBusy(isBusy) {
    pickerBusy = isBusy;
    if (pickerUrlInput) pickerUrlInput.disabled = isBusy;
    if (pickerPasteBtn) pickerPasteBtn.disabled = isBusy;
    if (pickerFetchBtn) pickerFetchBtn.disabled = isBusy;
    if (optUnique) optUnique.disabled = isBusy;
    if (optReplies) optReplies.disabled = isBusy;
    pickerModeBtns.forEach((btn) => { btn.disabled = isBusy; });
    if (pickWinnerBtn) pickWinnerBtn.disabled = isBusy || !pickerParticipants.length;
  }

  function setPickerMode(mode) {
    pickerMode = mode;
    pickerModeBtns.forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === mode);
    });
    if (pickerUrlInput) {
      pickerUrlInput.placeholder = mode === 'community'
        ? 'Paste a community post link…'
        : 'Paste a YouTube video link…';
    }
  }

  function setAppView(view) {
    const isPicker = view === 'picker';
    if (thumbnailView) thumbnailView.hidden = isPicker;
    if (pickerView) pickerView.hidden = !isPicker;
    if (tabThumbnailBtn) {
      tabThumbnailBtn.classList.toggle('active', !isPicker);
      tabThumbnailBtn.setAttribute('aria-selected', String(!isPicker));
    }
    if (tabPickerBtn) {
      tabPickerBtn.classList.toggle('active', isPicker);
      tabPickerBtn.setAttribute('aria-selected', String(isPicker));
    }
  }

  function buildParticipants(comments, uniqueOnly) {
    const map = new Map();
    const list = [];
    (comments || []).forEach((c, idx) => {
      const baseKey = c.channel || c.author || ('user' + idx);
      const key = uniqueOnly ? baseKey : baseKey + '::' + idx;
      let entry = map.get(key);
      if (!entry) {
        entry = { key: key, name: c.author || 'Unknown', count: 0, sampleText: c.text || '', sampleTime: c.time || '' };
        map.set(key, entry);
        list.push(entry);
      }
      entry.count += 1;
      if (!entry.sampleText && c.text) entry.sampleText = c.text;
    });
    return list;
  }

  function renderParticipants() {
    if (statComments) statComments.textContent = pickerCommentCount;
    if (statUsers) statUsers.textContent = pickerParticipants.length;
    if (statUsersLabel) statUsersLabel.textContent = optUnique && optUnique.checked ? 'unique participants' : 'entries';
    if (pickerStats) pickerStats.hidden = false;
    if (!participantsList) return;
    participantsList.innerHTML = '';
    const shown = pickerParticipants.slice(0, 150);
    shown.forEach((p) => {
      const row = document.createElement('div');
      row.className = 'participant-row';
      const avatar = document.createElement('span');
      avatar.className = 'participant-avatar';
      let hash = 0;
      for (let i = 0; i < p.name.length; i++) hash += p.name.charCodeAt(i);
      avatar.style.background = AVATAR_COLORS[hash % AVATAR_COLORS.length];
      avatar.textContent = (p.name || '?').trim().charAt(0).toUpperCase() || '?';
      const name = document.createElement('span');
      name.className = 'participant-name';
      name.textContent = p.name;
      row.appendChild(avatar);
      row.appendChild(name);
      if (p.count > 1) {
        const count = document.createElement('span');
        count.className = 'participant-count';
        count.textContent = '×' + p.count;
        row.appendChild(count);
      }
      participantsList.appendChild(row);
    });
    if (pickerParticipants.length > shown.length) {
      const more = document.createElement('div');
      more.className = 'participants-more';
      more.textContent = '+' + (pickerParticipants.length - shown.length) + ' more';
      participantsList.appendChild(more);
    }
    participantsList.hidden = false;
  }



  function collectComments(data, includeReplies) {
    const out = [];
    const seen = new Set();
    (function walk(node, inReplies) {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) { node.forEach((x) => walk(x, inReplies)); return; }
      const cr = node.commentRenderer;
      if (cr && cr.authorText && !seen.has(cr)) {
        seen.add(cr);
        const name = cr.authorText.simpleText || '';
        const text = cr.contentText
          ? (cr.contentText.simpleText || (cr.contentText.runs || []).map((r) => r.text || '').join(''))
          : '';
        if (name && (!inReplies || includeReplies)) {
          out.push({
            author: name,
            channel: (cr.authorEndpoint && cr.authorEndpoint.browseEndpoint && cr.authorEndpoint.browseEndpoint.browseId) || '',
            text: (text || '').trim(),
            time: (cr.publishedTimeText && cr.publishedTimeText.simpleText) || ''
          });
        }
      }
      for (const entry of Object.entries(node)) {
        walk(entry[1], inReplies || entry[0] === 'replies');
      }
    })(data, false);
    return out;
  }

  function findTokenIn(node) {
    let token = '';
    (function walk(n) {
      if (token || !n || typeof n !== 'object') return;
      if (Array.isArray(n)) { for (const x of n) { walk(x); if (token) return; } return; }
      for (const entry of Object.entries(n)) {
        if (token) return;
        const k = entry[0];
        const v = entry[1];
        if (k === 'continuationCommand' && v && typeof v.token === 'string') { token = v.token; return; }
        if (k === 'nextContinuationData' && v && typeof v.continuation === 'string') { token = v.continuation; return; }
        walk(v);
      }
    })(node);
    return token;
  }


  async function httpGetText(url) {
    try {
      const core = await import('@capacitor/core');
      if (core.CapacitorHttp && core.CapacitorHttp.request) {
        const r = await core.CapacitorHttp.request({
          url: url, method: 'GET', responseType: 'text',
          headers: { 'User-Agent': PICKER_UA }
        });
        if (r.status >= 200 && r.status < 300) return typeof r.data === 'string' ? r.data : JSON.stringify(r.data);
        throw new Error('HTTP ' + r.status);
      }
    } catch (e) {
      if (isNative) { /* fall through to fetch as a last resort */ }
      else if (e && /HTTP /.test(e.message || '')) throw e;
    }
    const resp = await fetch(url, { headers: { 'User-Agent': PICKER_UA } });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    return resp.text();
  }

  async function httpPostJson(url, body) {
    try {
      const core = await import('@capacitor/core');
      if (core.CapacitorHttp && core.CapacitorHttp.request) {
        const r = await core.CapacitorHttp.request({
          url: url, method: 'POST', data: body, responseType: 'json',
          headers: { 'Content-Type': 'application/json', 'User-Agent': PICKER_UA }
        });
        if (r.status >= 200 && r.status < 300) return typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
        throw new Error('HTTP ' + r.status);
      }
    } catch (e) {
      if (isNative && e && /HTTP /.test(e.message || '')) throw e;
    }
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    return resp.json();
  }


  // No-API-key comment fetching via YouTube's Innertube endpoints.
  // Videos: generated comments-section continuation token + /next.
  // Community posts: /browse FEpost_detail (params built from channel + post
  // IDs) to get the comments continuation token, then /browse pages.
  const FALLBACK_INNERTUBE_KEY = 'AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8';
  const FALLBACK_CLIENT_VERSION = '2.20261217.11.00';

  function bytesToBase64(bytes) {
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(binary);
  }

  function concatBytes(parts) {
    const total = parts.reduce((n, p) => n + p.length, 0);
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) { out.set(p, off); off += p.length; }
    return out;
  }

  function generateCommentContinuation(id) {
    const idb = new TextEncoder().encode(id);
    const n = idb.length;
    const inner = concatBytes([new Uint8Array([0x22, n]), idb, new Uint8Array([0x30, 0x00, 0x78, 0x02])]);
    const field4 = concatBytes([new Uint8Array([0x22, inner.length]), inner]);
    const field6 = concatBytes([field4, new Uint8Array([0x30, 0x00])]);
    const bytes = concatBytes([
      new Uint8Array([0x12, 2 + n, 0x12, n]), idb,
      new Uint8Array([0x18, 0x06]),
      new Uint8Array([0x32, field6.length]), field6,
      new Uint8Array([0x42, 0x10]), new TextEncoder().encode('comments-section')
    ]);
    return bytesToBase64(bytes);
  }

  function buildPostDetailParams(channelId, postId) {
    const enc = new TextEncoder();
    const ch = enc.encode(channelId);
    const po = enc.encode(postId);
    const field = (tag, data) => concatBytes([new Uint8Array([tag, data.length]), data]);
    const inner = concatBytes([field(0x12, ch), field(0x1A, po), field(0x5A, ch)]);
    const outer = concatBytes([new Uint8Array([0xC2, 0x03, inner.length]), inner]);
    return bytesToBase64(outer);
  }

  function collectEntityComments(data, includeReplies) {
    const out = [];
    (function walk(node) {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) { node.forEach(walk); return; }
      const p = node.commentEntityPayload;
      if (p && p.properties) {
        const props = p.properties;
        const author = p.author || props.author || {};
        const name = author.displayName || props.authorButtonA11y || '';
        const level = typeof props.replyLevel === 'number' ? props.replyLevel : 0;
        if (name && (level === 0 || includeReplies)) {
          out.push({
            author: name,
            channel: author.channelId || '',
            text: ((props.content && props.content.content) || '').trim(),
            time: props.publishedTime || ''
          });
        }
      }
      for (const v of Object.values(node)) walk(v);
    })(data);
    return out;
  }

  function parseCommentsResponse(data, includeReplies) {
    const merged = collectComments(data, includeReplies).concat(collectEntityComments(data, includeReplies));
    const seen = new Set();
    return merged.filter((c) => {
      const k = (c.channel || c.author) + '|' + c.text + '|' + c.time;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }

  function findContinuationItemTokens(node) {
    const toks = [];
    (function walk(n) {
      if (!n || typeof n !== 'object') return;
      if (Array.isArray(n)) { n.forEach(walk); return; }
      for (const entry of Object.entries(n)) {
        if (entry[0] === 'continuationItemRenderer') {
          const t = findTokenIn(entry[1]);
          if (t) toks.push(t);
        }
        walk(entry[1]);
      }
    })(node);
    return toks;
  }

  function findLastContinuationToken(data) {
    const toks = findContinuationItemTokens(data);
    return toks.length ? toks[toks.length - 1] : '';
  }

  function findCommentsPanelToken(data) {
    const panels = (data && data.engagementPanels) || [];
    for (const panel of panels) {
      const renderer = panel && panel.engagementPanelSectionListRenderer;
      if (renderer && /comment/i.test(renderer.targetId || '')) {
        const toks = findContinuationItemTokens(renderer.content || renderer);
        if (toks.length) return toks[0];
      }
    }
    for (const panel of panels) {
      const renderer = panel && panel.engagementPanelSectionListRenderer;
      if (renderer && JSON.stringify(renderer).indexOf('sortFilterSubMenuRenderer') >= 0) {
        const toks = findContinuationItemTokens(renderer.content || renderer);
        if (toks.length) return toks[0];
      }
    }
    return '';
  }

  function innertubeContext(cfg) {
    const client = { clientName: 'WEB', clientVersion: cfg.version, platform: 'DESKTOP', hl: 'en', gl: 'US' };
    if (cfg.visitorData) client.visitorData = cfg.visitorData;
    return { client: client };
  }

  function configFromHtml(html) {
    const km = html.match(/"INNERTUBE_API_KEY"\s*:\s*"([^"]+)"/);
    const vm = html.match(/"INNERTUBE_CLIENT_VERSION"\s*:\s*"([^"]+)"/);
    const dm = html.match(/"visitorData"\s*:\s*"([^"]+)"/);
    return {
      key: km ? km[1] : FALLBACK_INNERTUBE_KEY,
      version: vm ? vm[1] : FALLBACK_CLIENT_VERSION,
      visitorData: dm ? dm[1] : ''
    };
  }

  async function getInnertubeConfig(seedUrl) {
    try {
      return configFromHtml(await httpGetText(seedUrl));
    } catch (e) {
      return { key: FALLBACK_INNERTUBE_KEY, version: FALLBACK_CLIENT_VERSION, visitorData: '' };
    }
  }

  async function fetchCommentsInnertube(mode, id, includeReplies, onProgress) {
    const isPost = mode === 'community';
    const seedUrl = isPost ? 'https://www.youtube.com/post/' + id : 'https://www.youtube.com/watch?v=' + id;
    let channelId = '';
    let cfg = null;

    if (isPost) {
      let seedHtml = '';
      try {
        seedHtml = await httpGetText(seedUrl);
      } catch (e) {
        throw new Error('Could not load the community post page. Check the link and your connection, then try again.');
      }
      const cm = seedHtml.match(/"browseId"\s*:\s*"(UC[0-9A-Za-z_-]{22})"/);
      if (!cm) throw new Error('Could not identify the post author channel from that link.');
      channelId = cm[1];
      cfg = configFromHtml(seedHtml);
    } else {
      cfg = await getInnertubeConfig(seedUrl);
    }

    const context = innertubeContext(cfg);
    const seen = new Set();
    const all = [];
    const pushAll = (batch) => {
      let added = 0;
      for (const c of batch) {
        const k = (c.channel || c.author) + '|' + c.text + '|' + c.time;
        if (seen.has(k)) continue;
        seen.add(k);
        all.push(c);
        added += 1;
      }
      return added;
    };

    const callInnertube = (endpoint, body) => httpPostJson(
      'https://www.youtube.com/youtubei/v1/' + endpoint + '?key=' + cfg.key + '&prettyPrint=false',
      Object.assign({ context: context }, body)
    );

    async function runContinuationLoop(startToken, preferredEndpoint) {
      let token = startToken;
      let pages = 0;
      while (token && pages < 25) {
        let response = null;
        let batch = [];
        const endpoints = preferredEndpoint === 'browse' ? ['browse', 'next'] : ['next', 'browse'];
        for (const ep of endpoints) {
          try {
            const r = await callInnertube(ep, { continuation: token });
            const parsed = parseCommentsResponse(r, includeReplies);
            if (parsed.length) { response = r; batch = parsed; break; }
            if (!response) response = r;
          } catch (e) { /* try the other endpoint */ }
        }
        if (!response) break;
        const added = pushAll(batch);
        pages += 1;
        if (onProgress) onProgress(Math.min(92, 8 + pages * 9), 'Fetched ' + all.length + ' comments so far…');
        const nextTok = findLastContinuationToken(response);
        if (!nextTok || nextTok === token) break;
        token = nextTok;
        if (added === 0 && pages > 1) break;
      }
      return all.length;
    }

    if (isPost) {
      const params = buildPostDetailParams(channelId, id);
      const detail = await callInnertube('browse', { browseId: 'FEpost_detail', params: params });
      pushAll(parseCommentsResponse(detail, includeReplies));
      const startToken = findLastContinuationToken(detail);
      if (startToken) await runContinuationLoop(startToken, 'browse');
    } else {
      await runContinuationLoop(generateCommentContinuation(id), 'next');
      if (!all.length) {
        try {
          const watch = await callInnertube('next', { videoId: id });
          const panelToken = findCommentsPanelToken(watch);
          if (panelToken) await runContinuationLoop(panelToken, 'next');
        } catch (e) { /* empty result handled below */ }
      }
    }

    if (!all.length) {
      throw new Error(isPost
        ? 'No comments could be fetched from that post (it may have comments turned off, or YouTube blocked the request). Try another post link.'
        : 'No comments could be fetched from that video (comments may be turned off, or YouTube blocked the request). Try another video link.');
    }
    return all;
  }

  function truncateText(text, max) {
    const t = (text || '').trim();
    return t.length > max ? t.slice(0, max - 1) + '…' : t;
  }

  function confettiBurst() {
    if (!winnerConfetti) return;
    winnerConfetti.innerHTML = '';
    const cols = ['#4285F4', '#EA4335', '#FBBC05', '#34A853', '#FF7444', '#B7BDF7'];
    for (let i = 0; i < 28; i++) {
      const s = document.createElement('span');
      s.className = 'pick-confetti-piece';
      s.style.left = (Math.random() * 100) + '%';
      s.style.background = cols[i % cols.length];
      s.style.animationDelay = (Math.random() * 0.35) + 's';
      s.style.transform = 'rotate(' + Math.round(Math.random() * 180) + 'deg)';
      winnerConfetti.appendChild(s);
    }
    setTimeout(() => { winnerConfetti.innerHTML = ''; }, 2400);
  }

  function pickWinner() {
    if (pickerBusy || !pickerParticipants.length) return;
    if (winnerZone) winnerZone.hidden = false;
    if (winnerCard) winnerCard.classList.remove('is-picked');
    if (pickWinnerBtn) pickWinnerBtn.disabled = true;
    let delay = 45;
    let elapsed = 0;
    const step = () => {
      const p = pickerParticipants[Math.floor(Math.random() * pickerParticipants.length)];
      if (winnerName) winnerName.textContent = p.name;
      if (winnerComment) {
        winnerComment.textContent = p.sampleText ? ('“' + truncateText(p.sampleText, 140) + '”') : '';
      }
      elapsed += delay;
      delay = Math.min(340, delay * 1.22);
      if (elapsed < 2800) {
        setTimeout(step, delay);
        return;
      }
      if (winnerName) winnerName.textContent = p.name;
      if (winnerComment) {
        winnerComment.textContent = p.sampleText ? ('“' + truncateText(p.sampleText, 180) + '”') : '';
      }
      if (winnerCard) {
        winnerCard.classList.remove('is-picked');
        void winnerCard.offsetWidth;
        winnerCard.classList.add('is-picked');
      }
      confettiBurst();
      if (pickWinnerLabel) pickWinnerLabel.textContent = 'Pick again';
      if (pickWinnerBtn) pickWinnerBtn.disabled = false;
      setPickerStatus('Winner selected from ' + pickerParticipants.length + ' entr' + (pickerParticipants.length === 1 ? 'y' : 'ies') + '. Congratulations, ' + p.name + '!', 'ok');
    };
    step();
  }

  async function handlePickerFetch() {
    const raw = pickerUrlInput ? pickerUrlInput.value.trim() : '';
    if (!raw) {
      setPickerStatus('Paste a video or community post link first.', 'error');
      if (pickerUrlInput) pickerUrlInput.focus();
      return;
    }
    const postId = extractPostId(raw);
    const videoId = extractVideoId(raw);
    let mode = pickerMode;
    if (postId) { mode = 'community'; setPickerMode('community'); }
    else if (videoId) { mode = 'video'; setPickerMode('video'); }

    if (mode === 'community' && !postId) {
      setPickerStatus('That does not look like a community post link — it should contain /post/…', 'error');
      return;
    }
    if (mode === 'video' && !videoId) {
      setPickerStatus('Could not find a video ID in that link.', 'error');
      return;
    }

    pickerParticipants = [];
    pickerCommentCount = 0;
    if (pickerStats) pickerStats.hidden = true;
    if (participantsList) participantsList.hidden = true;
    if (winnerZone) winnerZone.hidden = true;
    if (pickWinnerLabel) pickWinnerLabel.textContent = 'Pick a winner';
    setPickerBusy(true);
    setPickerProgress(5, 'Fetching comments…');
    setPickerStatus('Fetching comments…', '');

    const includeReplies = optReplies ? optReplies.checked : true;
    const uniqueOnly = optUnique ? optUnique.checked : true;
    const onProgress = (pct, text) => setPickerProgress(pct, text);

    try {
      let comments = null;
      const targetId = mode === 'community' ? postId : videoId;
      const targetUrl = mode === 'community'
        ? 'https://www.youtube.com/post/' + postId
        : 'https://www.youtube.com/watch?v=' + videoId;

      if (isNative) {
        // Primary path (from the CommunityPicker APK): a hidden native
        // WebView loads the page, injects extractor.js, and harvests
        // comments as the page itself downloads/scrolls them.
        let creepTimer = null;
        let creepPct = 8;
        try {
          const core = await import('@capacitor/core');
          const Harvester = core.registerPlugin('CommentHarvester');
          setPickerProgress(8, 'Opening the page and loading comments… this can take a minute.');
          creepTimer = setInterval(() => {
            if (creepPct < 92) creepPct += (92 - creepPct) * 0.03 + 0.4;
            setPickerProgress(Math.min(92, creepPct), 'Loading comments — scrolling through the page…');
          }, 250);
          const res = await Harvester.harvest({
            url: targetUrl,
            postId: targetId,
            wantNewest: true,
            timeoutSec: 150,
            maxItems: 5000
          });
          if (res && res.error) console.warn('CommentHarvester:', res.error);
          const items = (res && res.items) || [];
          if (items.length) {
            comments = items.map((it) => ({
              author: it.name || it.handle || '',
              channel: it.channelId || it.handle || '',
              text: it.text || '',
              time: it.published || '',
              isReply: !!it.isReply
            })).filter((c) => includeReplies || !c.isReply);
          }
        } catch (e) {
          comments = null; // fall through to the direct Innertube fetch below
        } finally {
          if (creepTimer) clearInterval(creepTimer);
        }
      }

      if (!comments || !comments.length) {
        if (mode === 'community') {
          comments = await fetchCommentsInnertube('community', postId, includeReplies, onProgress);
        } else {
          comments = await fetchCommentsInnertube('video', videoId, includeReplies, onProgress);
        }
      }
      if (!comments.length) throw new Error('No comments were found on that link.');

      pickerCommentCount = comments.length;
      pickerParticipants = buildParticipants(comments, uniqueOnly);
      setPickerProgress(100, 'Done — ' + comments.length + ' comments fetched.');
      renderParticipants();
      setPickerStatus(
        'Fetched ' + comments.length + ' comments · ' + pickerParticipants.length + ' ' +
        (uniqueOnly ? 'unique participants' : 'entries') + '. Ready to pick a winner.',
        'ok'
      );
    } catch (err) {
      const suffix = isNative
        ? ''
        : ' Note: live comment fetching works in the Android app — this browser preview is blocked by CORS.';
      setPickerStatus((err.message || 'Could not fetch comments.') + suffix, 'error');
    } finally {
      setPickerBusy(false);
      setTimeout(() => { if (pickerProgressWrap) pickerProgressWrap.hidden = true; }, 1200);
    }
  }

  async function handlePickerPaste() {
    try {
      const text = await navigator.clipboard.readText();
      if (text && pickerUrlInput) {
        pickerUrlInput.value = text.trim();
        pickerUrlInput.focus();
        setPickerStatus('Link pasted. Press “Fetch comments”.', '');
      } else {
        setPickerStatus('Clipboard is empty.', 'error');
      }
    } catch (e) {
      if (pickerUrlInput) pickerUrlInput.focus();
      setPickerStatus('Could not read clipboard automatically. Press Ctrl+V to paste.', '');
    }
  }

  // ---------- Transcribe (added below the Comment Picker) ----------
  const TRANSCRIBE_MODEL = 'Xenova/whisper-tiny';
  const TRANSCRIBE_MAX_FILE_BYTES = 150 * 1024 * 1024;

  function setTranscribeStatus(message, state) {
    if (!transcribeStatus) return;
    transcribeStatus.textContent = message;
    transcribeStatus.className = 'picker-status ' + (state || '');
  }

  function setTranscribeMode(mode) {
    transcribeMode = mode;
    transcribeModeBtns.forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tmode === mode);
    });
    if (transcribeFilePanel) transcribeFilePanel.hidden = mode !== 'file';
    if (transcribeLinkPanel) transcribeLinkPanel.hidden = mode !== 'link';
    refreshTranscribeBtn();
    if (mode === 'link' && transcribeUrlInput) transcribeUrlInput.focus();
  }

  function showTranscribeView(autoAsk) {
    if (thumbnailView) thumbnailView.hidden = true;
    if (pickerView) pickerView.hidden = true;
    if (transcribeView) transcribeView.hidden = false;
    if (tabThumbnailBtn) {
      tabThumbnailBtn.classList.remove('active');
      tabThumbnailBtn.setAttribute('aria-selected', 'false');
    }
    if (tabPickerBtn) {
      tabPickerBtn.classList.remove('active');
      tabPickerBtn.setAttribute('aria-selected', 'false');
    }
    if (tabTranscribeBtn) {
      tabTranscribeBtn.classList.add('active');
      tabTranscribeBtn.setAttribute('aria-selected', 'true');
    }
    setTranscribeMode(transcribeMode || 'file');
    // "Transcribe my video" below the picker: immediately ask for the file.
    if (autoAsk) setTimeout(requestTranscribeFile, 350);
  }

  function hideTranscribeView() {
    if (transcribeView) transcribeView.hidden = true;
    if (tabTranscribeBtn) {
      tabTranscribeBtn.classList.remove('active');
      tabTranscribeBtn.setAttribute('aria-selected', 'false');
    }
  }

  function refreshTranscribeBtn() {
    if (!transcribeBtn) return;
    if (transcribeBusy) {
      transcribeBtn.disabled = true;
      return;
    }
    if (transcribeMode === 'link') {
      transcribeBtn.disabled = !(transcribeUrlInput && transcribeUrlInput.value.trim());
    } else {
      transcribeBtn.disabled = false;
    }
  }

  function setTranscribeBusy(isBusy) {
    transcribeBusy = isBusy;
    if (isBusy) transcribeStartedAt = Date.now();
    if (transcribeBtnLabel) transcribeBtnLabel.textContent = isBusy ? 'Transcribing…' : 'Transcribe';
    if (transcribeUrlInput) transcribeUrlInput.disabled = isBusy;
    if (transcribePasteBtn) transcribePasteBtn.disabled = isBusy;
    if (transcribeDropzone) transcribeDropzone.disabled = isBusy;
    if (transcribeLangSelect) transcribeLangSelect.disabled = isBusy;
    transcribeModeBtns.forEach((btn) => { btn.disabled = isBusy; });
    refreshTranscribeBtn();
  }

  function setTranscribeProgress(pct, text) {
    const p = Math.max(0, Math.min(100, Math.round(pct)));
    if (transcribeProgressWrap) transcribeProgressWrap.hidden = false;
    if (transcribeFill) transcribeFill.style.width = p + '%';
    if (transcribeTrack) transcribeTrack.setAttribute('aria-valuenow', String(p));
    if (text && transcribeProgressText) transcribeProgressText.textContent = text;
  }

  function promiseWithTimeout(promise, ms, label) {
    return Promise.race([
      promise,
      new Promise((resolve, reject) => setTimeout(() => reject(new Error(label + ' timed out')), ms))
    ]);
  }

  async function getNativeTranscriber() {
    if (!isNative) return null;
    if (nativeTranscriber) return nativeTranscriber;
    try {
      const core = await promiseWithTimeout(import('@capacitor/core'), 8000, 'load Capacitor core');
      const plugin = core.registerPlugin('AudioTranscribe');
      if (!plugin || typeof plugin.beginFile !== 'function') return null;
      nativeTranscriber = plugin;
      if (!nativeProgressWired) {
        nativeProgressWired = true;
        try {
          const lp = plugin.addListener('transcribeProgress', (e) => {
            nativeLastProgressAt = Date.now();
            if (transcribeBusy && e) {
              setTranscribeProgress(e.pct, e.text);
              if (e.segments && e.segments.length) renderLivePreview(e.segments);
            }
          });
          if (lp && typeof lp.catch === 'function') lp.catch(() => { /* polling below is primary */ });
        } catch (err) { /* progress polling below is primary */ }
      }
      return nativeTranscriber;
    } catch (e) {
      return null;
    }
  }

  // Await a long native call while polling its progress reporter. Rejects when
  // the native side has been silent for idleMs instead of hanging forever.
  async function awaitNativeWithProgress(plugin, promise, idleMs) {
    nativeLastProgressAt = Date.now();
    let settled = false;
    const tracked = promise.then(
      (v) => { settled = true; return v; },
      (e) => { settled = true; throw e; }
    );
    while (!settled) {
      await new Promise((r) => setTimeout(r, 1000));
      if (settled) break;
      try {
        const lp = await promiseWithTimeout(plugin.getLastProgress(), 10000, 'native progress poll');
        if (lp && lp.at) {
          nativeLastProgressAt = lp.at;
          if (transcribeBusy) {
            setTranscribeProgress(lp.pct, lp.text);
            if (lp.segments && lp.segments.length) renderLivePreview(lp.segments);
          }
        }
      } catch (e) { /* poll failed; inactivity check below still applies */ }
      if (!settled && Date.now() - nativeLastProgressAt > idleMs) {
        throw new Error('native transcription stalled (no progress for ' + Math.round(idleMs / 1000) + 's)');
      }
    }
    return tracked;
  }

  // Native YouTube transcription. Returns true when the result was rendered,
  // false when the caller should fall back to the JS flow.
  async function startNativeTranscription(kind, value) {
    const language = transcribeLangSelect ? transcribeLangSelect.value : '';
    lastTranscript = null;
    lastNativeError = '';
    if (transcribeResult) transcribeResult.hidden = true;
    setTranscribeBusy(true);
    setTranscribeProgress(5, 'Preparing your link…');
    setTranscribeStatus('Transcribing from link…', '');
    const plugin = await getNativeTranscriber();
    if (!plugin) {
      setTranscribeBusy(false);
      if (transcribeProgressWrap) transcribeProgressWrap.hidden = true;
      return false;
    }
    try {
      const res = await awaitNativeWithProgress(
        plugin,
        plugin.transcribeYoutube({ url: value, language: language }),
        180000
      );
      if (res && res.cancelled) {
        setTranscribeStatus('Cancelled.', '');
        setTranscribeBusy(false);
        if (transcribeProgressWrap) transcribeProgressWrap.hidden = true;
        return true;
      }
      setTranscribeProgress(100, 'Done.');
      renderTranscribeResult(res);
      setTranscribeStatus('Transcription ready — copy it or save it as .txt / .srt.', 'ok');
    } catch (err) {
      lastNativeError = 'Native: ' + ((err && err.message) ? err.message : err);
      setTranscribeBusy(false);
      if (transcribeProgressWrap) transcribeProgressWrap.hidden = true;
      return false;
    }
    setTranscribeBusy(false);
    setTimeout(() => { if (transcribeProgressWrap) transcribeProgressWrap.hidden = true; }, 900);
    return true;
  }

  // Native file transcription: the WebView file input picks the file (that
  // chooser works everywhere), bytes are streamed to the native plugin in
  // chunks, and MediaExtractor + whisper.cpp do the rest on-device.
  async function startNativeFileUpload(file) {
    const language = transcribeLangSelect ? transcribeLangSelect.value : '';
    lastTranscript = null;
    lastNativeError = '';
    if (transcribeResult) transcribeResult.hidden = true;
    setTranscribeBusy(true);
    setTranscribeProgress(5, 'Uploading file to the transcription engine…');
    setTranscribeStatus('Transcribing your file…', '');
    const plugin = await promiseWithTimeout(getNativeTranscriber(), 10000, 'load transcription plugin')
      .catch(() => null);
    if (!plugin) {
      setTranscribeBusy(false);
      if (transcribeProgressWrap) transcribeProgressWrap.hidden = true;
      startTranscription('file', file);
      return;
    }
    try {
      const begin = await promiseWithTimeout(plugin.beginFile({ name: file.name }), 20000, 'start file upload');
      const sessionId = begin && begin.sessionId;
      if (!sessionId) throw new Error('could not start file upload');
      const CHUNK = 512 * 1024;
      let offset = 0;
      while (offset < file.size) {
        const slice = file.slice(offset, Math.min(file.size, offset + CHUNK));
        const b64 = await blobToBase64(slice);
        await promiseWithTimeout(
          plugin.appendFileChunk({ sessionId: sessionId, dataBase64: b64 }),
          60000,
          'file upload chunk'
        );
        offset += slice.size;
        setTranscribeProgress(
          5 + Math.round(25 * (offset / file.size)),
          'Uploading file… ' + formatBytes(offset) + ' of ' + formatBytes(file.size)
        );
      }
      const res = await awaitNativeWithProgress(
        plugin,
        plugin.finishFileTranscribe({ sessionId: sessionId, language: language, name: file.name }),
        180000
      );
      if (res && res.cancelled) {
        setTranscribeStatus('No file chosen. Pick a file, or switch to Link and paste a URL.', '');
      } else {
        setTranscribeProgress(100, 'Done.');
        renderTranscribeResult(res);
        setTranscribeStatus('Transcription ready — copy it or save it as .txt / .srt.', 'ok');
      }
    } catch (err) {
      lastNativeError = 'Native: ' + ((err && err.message) ? err.message : err);
      setTranscribeBusy(false);
      if (transcribeProgressWrap) transcribeProgressWrap.hidden = true;
      // The in-WebView (JS/WASM) engine is far too slow on a phone and made
      // native failures look like endless hangs. Only fall back to it when
      // the native decoder simply cannot read this container/codec format;
      // for every other native failure, surface the real error immediately.
      const msg = lastNativeError;
      const decodeOnly = /no audio track|no decoder|could not open that media|decoding stalled|sample rate|unsupported wav|not a readable wav/i.test(msg);
      if (decodeOnly) {
        nativeFileFallbackActive = true;
        try {
          await startTranscription('file', file);
        } finally {
          nativeFileFallbackActive = false;
        }
      } else {
        setTranscribeStatus('Transcription failed: ' + msg + '. Please try a shorter or different file.', 'error');
      }
      return;
    }
    setTranscribeBusy(false);
    setTimeout(() => { if (transcribeProgressWrap) transcribeProgressWrap.hidden = true; }, 900);
  }

  function requestTranscribeFile() {
    if (transcribeBusy) return;
    setTranscribeMode(transcribeMode || 'file');
    if (transcribeFileInput) transcribeFileInput.click();
  }

  function handleTranscribeFileInput() {
    const f = transcribeFileInput && transcribeFileInput.files && transcribeFileInput.files[0];
    if (!f) return;
    if (f.size > TRANSCRIBE_MAX_FILE_BYTES) {
      setTranscribeStatus('That file is over 150 MB — please trim it to a shorter clip first (on-device transcription needs the whole file in memory).', 'error');
      return;
    }
    transcribeFileObj = f;
    if (transcribeDropzoneTitle) transcribeDropzoneTitle.textContent = f.name;
    if (transcribeDropzoneSub) {
      transcribeDropzoneSub.textContent = formatBytes(f.size) + ' · tap to choose a different file';
    }
    // Uploaded a file → transcribe it right away (native engine on Android).
    if (isNative) {
      startNativeFileUpload(f);
      return;
    }
    startTranscription('file', f);
  }

  function handleTranscribeButton() {
    if (transcribeBusy) {
      // Safety net: a wedged job must never swallow taps forever.
      if (Date.now() - transcribeStartedAt > 600000) {
        setTranscribeBusy(false);
        if (transcribeProgressWrap) transcribeProgressWrap.hidden = true;
      } else {
        return;
      }
    }
    setTranscribeStatus('Starting transcription…', '');
    if (transcribeMode === 'link') {
      const url = transcribeUrlInput ? transcribeUrlInput.value.trim() : '';
      if (!url) {
        setTranscribeStatus('Paste a YouTube link first.', 'error');
        if (transcribeUrlInput) transcribeUrlInput.focus();
        return;
      }
      startTranscription('url', url);
    } else if (transcribeFileObj) {
      startTranscription('file', transcribeFileObj);
    } else {
      requestTranscribeFile();
    }
  }

  async function httpPostPlayerVR(req) {
    try {
      const core = await import('@capacitor/core');
      if (core.CapacitorHttp && core.CapacitorHttp.request) {
        const r = await core.CapacitorHttp.request({
          url: req.url, method: 'POST', data: req.body, responseType: 'json', headers: req.headers
        });
        if (r.status >= 200 && r.status < 300) return typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
        throw new Error('HTTP ' + r.status);
      }
    } catch (e) {
      if (isNative && e && /HTTP /.test(e.message || '')) throw e;
    }
    const resp = await fetch(req.url, {
      method: 'POST', headers: req.headers, body: JSON.stringify(req.body)
    });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    return resp.json();
  }

  async function transcribeYoutubeLink(url, language) {
    const videoId = TUtils.extractVideoId(url);
    if (!videoId) {
      throw new Error('Only YouTube links work here. For other videos, download the file and use the File option.');
    }
    const errors = [];
    setTranscribeProgress(12, 'Looking for captions for this video…');
    let visitorData = '';
    let apiKey = FALLBACK_INNERTUBE_KEY;
    let pageHtml = '';
    let title = '';
    try {
      pageHtml = await httpGetText('https://www.youtube.com/watch?v=' + videoId);
      const vm = pageHtml.match(/"visitorData"\s*:\s*"([^"]+)"/);
      if (vm) visitorData = vm[1];
      const km = pageHtml.match(/"INNERTUBE_API_KEY"\s*:\s*"([^"]+)"/);
      if (km) apiKey = km[1];
    } catch (e) {
      errors.push('watch page: ' + (e.message || e));
    }

    let tracks = [];
    let playerData = null;
    const notePlayer = (data) => {
      if (!data) return;
      if (!title) title = (data.videoDetails && data.videoDetails.title) || '';
      const t = TUtils.extractPlayerCaptionTracks(data);
      if (t.length && !tracks.length) tracks = t;
      if (!playerData && data.streamingData) playerData = data;
    };

    // Strategy 1+2: ANDROID_VR player (with, then without, visitorData).
    const vrAttempts = [
      { label: 'VR player', req: TUtils.buildAndroidVrPlayerRequest(videoId, visitorData, apiKey) },
      { label: 'VR player (no visitor)', req: TUtils.buildAndroidVrPlayerRequest(videoId, '', apiKey, { noVisitor: true, minimalHeaders: true }) }
    ];
    for (const attempt of vrAttempts) {
      try {
        const data = await httpPostPlayerVR(attempt.req);
        notePlayer(data);
        if (tracks.length) break;
        errors.push(attempt.label + ': no caption tracks in response');
      } catch (e) {
        errors.push(attempt.label + ': ' + (e.message || e));
      }
    }

    // Strategy 3: simple fetch (no preflight headers) — browser-preview friendly.
    if (!tracks.length) {
      try {
        const req = TUtils.buildAndroidVrPlayerRequest(videoId, visitorData, apiKey);
        notePlayer(await httpPostPlayerSimple(req));
        if (!tracks.length) errors.push('simple fetch player: no caption tracks in response');
      } catch (e) {
        errors.push('simple fetch player: ' + (e.message || e));
      }
    }

    // Strategy 4: WEB player via the proven picker transport.
    if (!tracks.length) {
      try {
        const webClient = {
          clientName: 'WEB', clientVersion: FALLBACK_CLIENT_VERSION,
          platform: 'DESKTOP', hl: 'en', gl: 'US'
        };
        if (visitorData) webClient.visitorData = visitorData;
        const data = await httpPostJson(
          'https://www.youtube.com/youtubei/v1/player?key=' + apiKey + '&prettyPrint=false',
          {
            context: { client: webClient },
            videoId: videoId,
            playbackContext: { contentPlaybackContext: { html5Preference: 'HTML5_PREF_WANTS' } },
            racyCheckOk: true,
            contentCheckOk: true
          }
        );
        notePlayer(data);
        if (!tracks.length) errors.push('WEB player: no caption tracks in response');
      } catch (e) {
        errors.push('WEB player: ' + (e.message || e));
      }
    }

    // Strategy 5: caption tracks scraped from the watch page.
    if (!tracks.length && pageHtml) {
      const ex = TUtils.extractCaptionTracksFromHtml(pageHtml);
      tracks = ex.tracks;
      if (!title) title = ex.title;
      if (!tracks.length) errors.push('watch page: no caption tracks found');
    }

    if (tracks.length) {
      const track = TUtils.pickCaptionTrack(tracks, language);
      setTranscribeProgress(40, 'Downloading captions (' + (track.languageCode || 'unknown language') + (track.kind === 'asr' ? ', auto-generated' : '') + ')…');
      let segments = [];
      try {
        const txt = await httpGetText(TUtils.buildTimedtextUrl(track.baseUrl, 'json3'));
        if (txt && txt.trim().charAt(0) === '{') segments = TUtils.parseJson3Captions(JSON.parse(txt));
      } catch (e) { errors.push('caption download: ' + (e.message || e)); }
      if (!segments.length) {
        try {
          const xml = await httpGetText(TUtils.buildTimedtextUrl(track.baseUrl, 'srv3'));
          if (xml && xml.indexOf('<p') >= 0) segments = TUtils.parseSrv3Captions(xml);
        } catch (e) { errors.push('caption download (srv3): ' + (e.message || e)); }
      }
      segments = TUtils.finalizeSegments(segments);
      if (segments.length) {
        setTranscribeProgress(85, 'Got ' + segments.length + ' caption segments…');
        return {
          segments: segments,
          language: track.languageCode || language || '',
          engine: 'YouTube captions' + (track.kind === 'asr' ? ' (auto-generated)' : ''),
          source_label: 'YouTube link · ' + videoId,
          title: title || videoId,
          duration: segments[segments.length - 1].end
        };
      }
      errors.push('caption track returned no segments');
    }

    // No usable captions: download the audio track and transcribe it on-device.
    const audioFmt = playerData ? TUtils.extractAudioFormat(playerData) : null;
    if (audioFmt) {
      try {
        setTranscribeProgress(25, 'No captions — downloading the audio track…');
        const bytes = await downloadAudioBytes(audioFmt);
        setTranscribeProgress(55, 'Decoding audio…');
        const audio = await decodeTo16kMonoFromBytes(bytes.buffer.slice(0));
        const result = await transcribeFloatAudio(audio, language, 'YouTube link (audio) · ' + videoId, title || videoId);
        return result;
      } catch (e) {
        errors.push('audio fallback: ' + (e.message || e));
      }
    } else {
      errors.push('audio fallback: no downloadable audio format in player response');
    }

    const detail = errors.slice(0, 4).join(' | ');
    throw new Error('Could not transcribe that YouTube link. ' + detail + ' If this keeps happening, download the video file and use the File option.');
  }

  function loadTranscriber() {
    if (!transcriberPromise) {
      transcriberPromise = (async () => {
        const mod = await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js');
        const env = mod.env;
        if (env) {
          env.allowLocalModels = false;
          try { env.backends.onnx.wasm.numThreads = 1; } catch (e) { /* older/newer API — defaults are fine */ }
        }
        return mod.pipeline('automatic-speech-recognition', TRANSCRIBE_MODEL, { dtype: 'q8' });
      })();
      transcriberPromise.catch(() => { transcriberPromise = null; });
    }
    return transcriberPromise;
  }

  async function callWhisper(transcriber, slice, language) {
    const opts = { return_timestamps: true, chunk_length_s: 30, stride_length_s: 5 };
    if (language) opts.language = language;
    try {
      return await transcriber(slice, opts);
    } catch (e) {
      if (!language) throw e;
      delete opts.language;
      return await transcriber(slice, opts);
    }
  }

  async function decodeTo16kMonoFromBytes(buf) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) throw new Error('This WebView cannot decode audio files. Please update Android System WebView and try again.');
    const ctx = new Ctx();
    let decoded;
    try {
      // resume() can hang indefinitely when the context starts suspended
      // without a user gesture — never block decoding on it (decodeAudioData
      // works on a suspended context too).
      try {
        await Promise.race([
          ctx.resume(),
          new Promise((resolve) => setTimeout(resolve, 1500))
        ]);
      } catch (e) { /* already running or no output device — decode anyway */ }
      decoded = await ctx.decodeAudioData(buf);
    } catch (e) {
      try { await ctx.close(); } catch (_) { /* ignore */ }
      throw new Error("Could not decode that file's audio. Supported: MP4, WebM, MP3, WAV, M4A, OGG. (MKV often cannot be decoded in the browser — convert it to MP4 first.)");
    }
    const channels = [];
    for (let i = 0; i < decoded.numberOfChannels; i++) channels.push(decoded.getChannelData(i));
    const audio = TUtils.downmixResample(channels, decoded.sampleRate, 16000);
    try { await ctx.close(); } catch (_) { /* ignore */ }
    return audio;
  }

  async function transcribeAudioFile(file, language) {
    setTranscribeProgress(12, 'Loading audio…');
    const audio = await decodeTo16kMonoFromBytes(await file.arrayBuffer());
    return transcribeFloatAudio(audio, language, 'File · ' + file.name, file.name);
  }

  async function transcribeFloatAudio(audio, language, sourceLabel, title) {
    if (!audio.length) throw new Error('No audio could be decoded from that file.');
    const totalSec = audio.length / 16000;
    if (totalSec < 0.2) throw new Error('That file is too short to contain speech.');

    setTranscribeProgress(18, 'Loading the Whisper model (first time only — downloading ~40 MB)…');
    let transcriber;
    try {
      transcriber = await loadTranscriber();
    } catch (e) {
      throw new Error('Could not load the on-device Whisper model (it needs internet for the first download): ' + (e.message || e));
    }

    const CHUNK_SEC = 30;
    const segments = [];
    for (let start = 0; start < totalSec; start += CHUNK_SEC) {
      const slice = TUtils.sliceAudio(audio, start, Math.min(totalSec, start + CHUNK_SEC), 16000);
      if (slice.length < 1600) break; // ignore sub-0.1s tail
      setTranscribeProgress(
        20 + Math.round(70 * (start / totalSec)),
        'Transcribing… ' + TUtils.fmtClock(start) + ' of ' + TUtils.fmtClock(totalSec)
      );
      const out = await callWhisper(transcriber, slice, language);
      if (out && Array.isArray(out.chunks) && out.chunks.length) {
        out.chunks.forEach((ch) => {
          const text = TUtils.cleanCaptionText(ch.text);
          if (!text) return;
          const ts = Array.isArray(ch.timestamp) ? ch.timestamp : [0, CHUNK_SEC];
          segments.push({
            start: start + (Number(ts[0]) || 0),
            end: start + (Number(ts[1]) || CHUNK_SEC),
            text: text
          });
        });
      } else if (out && out.text && TUtils.cleanCaptionText(out.text)) {
        segments.push({
          start: start,
          end: Math.min(totalSec, start + CHUNK_SEC),
          text: TUtils.cleanCaptionText(out.text)
        });
      }
      // Let the progress bar repaint between chunks.
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    const cleaned = TUtils.finalizeSegments(segments);
    if (!cleaned.length) throw new Error('No speech could be recognised in that audio.');
    return {
      segments: cleaned,
      language: language || 'auto',
      engine: 'Whisper tiny (on-device)',
      source_label: sourceLabel,
      title: title,
      duration: totalSec
    };
  }

  function bytesFromBase64(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function normalizeArrayBuffer(data) {
    if (!data) return null;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    if (typeof data === 'string') {
      try { return bytesFromBase64(data); } catch (e) { return null; }
    }
    return null;
  }

  // googlevideo URLs reject plain GETs (403) but serve Range requests (206),
  // so audio is downloaded in chunks with an explicit Range header.
  async function httpGetRangeBytes(url, start, end) {
    const range = 'bytes=' + start + '-' + end;
    try {
      const core = await import('@capacitor/core');
      if (core.CapacitorHttp && core.CapacitorHttp.request) {
        const r = await core.CapacitorHttp.request({
          url: url, method: 'GET', responseType: 'arraybuffer',
          headers: { Range: range }
        });
        if (r.status >= 200 && r.status < 300) {
          const bytes = normalizeArrayBuffer(r.data);
          if (bytes) return bytes;
        }
        throw new Error('HTTP ' + r.status);
      }
    } catch (e) {
      if (isNative && e && /HTTP /.test(e.message || '')) throw e;
    }
    const resp = await fetch(url, { headers: { Range: range } });
    if (!resp.ok && resp.status !== 206) throw new Error('HTTP ' + resp.status);
    return new Uint8Array(await resp.arrayBuffer());
  }

  async function downloadAudioBytes(fmt) {
    const total = fmt.contentLength || 0;
    const CHUNK = 4 * 1024 * 1024;
    const parts = [];
    let downloaded = 0;
    if (total > 0) {
      for (let start = 0; start < total; start += CHUNK) {
        const end = Math.min(total - 1, start + CHUNK - 1);
        const part = await httpGetRangeBytes(fmt.url, start, end);
        if (!part.length) throw new Error('Audio download stopped unexpectedly (empty chunk).');
        parts.push(part);
        downloaded += part.length;
        setTranscribeProgress(
          30 + Math.round(25 * (downloaded / total)),
          'Downloading audio… ' + formatBytes(downloaded) + ' of ' + formatBytes(total)
        );
      }
    } else {
      const part = await httpGetRangeBytes(fmt.url, 0, 0);
      // Unknown length: fall back to a single range-less fetch via CapacitorHttp/fetch.
      if (part.length < 65536) {
        const resp = await fetch(fmt.url);
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        return new Uint8Array(await resp.arrayBuffer());
      }
      parts.push(part);
    }
    const out = new Uint8Array(downloaded || parts.reduce((n, p) => n + p.length, 0));
    let off = 0;
    parts.forEach((p) => { out.set(p, off); off += p.length; });
    return out;
  }

  async function httpPostPlayerSimple(req) {
    // Browser-friendly variant: text/plain content type + no custom headers
    // avoids a CORS preflight (fallback path; native CapacitorHttp is primary).
    const resp = await fetch(req.url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify(req.body)
    });
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    return resp.json();
  }

  async function startTranscription(kind, value) {
    if (transcribeBusy) return;
    // On Android the native plugin handles links (captions or audio download
    // + whisper.cpp); the JS flow below remains the browser-preview fallback.
    if (isNative && kind === 'url') {
      const handled = await startNativeTranscription('url', value);
      if (handled) return;
    }
    if (isNative && kind === 'file' && value && typeof value === 'object' && !nativeFileFallbackActive) {
      startNativeFileUpload(value);
      return;
    }
    const language = transcribeLangSelect ? transcribeLangSelect.value : '';
    lastTranscript = null;
    if (transcribeResult) transcribeResult.hidden = true;
    setTranscribeBusy(true);
    setTranscribeProgress(5, kind === 'file' ? 'Preparing your file…' : 'Preparing your link…');
    setTranscribeStatus(kind === 'file' ? 'Transcribing your file…' : 'Transcribing from link…', '');
    try {
      const result = kind === 'file'
        ? await transcribeAudioFile(value, language)
        : await transcribeYoutubeLink(value, language);
      setTranscribeProgress(100, 'Done.');
      renderTranscribeResult(result);
      setTranscribeStatus('Transcription ready — copy it or save it as .txt / .srt.', 'ok');
    } catch (err) {
      const base = err.message || 'Transcription failed.';
      const suffix = lastNativeError ? ' (' + lastNativeError + ' also failed)' : '';
      setTranscribeStatus(base + suffix, 'error');
    } finally {
      setTranscribeBusy(false);
      setTimeout(() => { if (transcribeProgressWrap) transcribeProgressWrap.hidden = true; }, 900);
    }
  }

  // Live in-app preview while native transcription is still running: the
  // growing segment list + full text are shown immediately (and stay
  // copyable/savable), instead of appearing only after a file is produced.
  function renderLivePreview(segments) {
    if (!transcribeBusy || !segments || !segments.length) return;
    renderTranscribeResult({
      segments: segments,
      engine: 'Whisper base (whisper.cpp)',
      source_label: 'Live preview',
      title: 'transcript',
      duration: 0,
    });
  }

  function renderTranscribeResult(data) {
    const segments = data.segments || [];
    lastTranscript = {
      text: TUtils.segmentsToText(segments),
      srt: TUtils.segmentsToSrt(segments),
      title: data.title || 'transcript',
      source_label: data.source_label || ''
    };
    const bits = [];
    if (data.source_label) bits.push(data.source_label);
    if (data.engine) bits.push(data.engine);
    if (data.language) bits.push('Language: ' + data.language);
    bits.push(segments.length + ' segment' + (segments.length === 1 ? '' : 's'));
    if (data.duration) bits.push(TUtils.fmtClock(data.duration) + ' long');
    if (transcribeMeta) transcribeMeta.textContent = bits.join(' · ');

    if (transcribeSegments) {
      transcribeSegments.innerHTML = '';
      const shown = segments.slice(0, 300);
      shown.forEach((seg) => {
        const row = document.createElement('div');
        row.className = 'transcribe-segment';
        const time = document.createElement('span');
        time.className = 'transcribe-segment-time';
        time.textContent = TUtils.fmtClock(seg.start);
        const text = document.createElement('span');
        text.className = 'transcribe-segment-text';
        text.textContent = seg.text;
        row.appendChild(time);
        row.appendChild(text);
        transcribeSegments.appendChild(row);
      });
      if (segments.length > shown.length) {
        const more = document.createElement('div');
        more.className = 'transcribe-segment';
        more.textContent = '+' + (segments.length - shown.length) + ' more segments in the full transcript below.';
        transcribeSegments.appendChild(more);
      }
    }
    if (transcribeText) transcribeText.value = lastTranscript.text;
    if (transcribeResult) transcribeResult.hidden = false;
  }

  async function handleTranscribePaste() {
    try {
      const text = await navigator.clipboard.readText();
      if (text && transcribeUrlInput) {
        transcribeUrlInput.value = text.trim();
        refreshTranscribeBtn();
        setTranscribeStatus('Link pasted. Press “Transcribe”.', '');
        transcribeUrlInput.focus();
      } else {
        setTranscribeStatus('Clipboard is empty.', 'error');
      }
    } catch (e) {
      if (transcribeUrlInput) transcribeUrlInput.focus();
      setTranscribeStatus('Could not read clipboard automatically. Press Ctrl+V to paste.', '');
    }
  }

  async function handleTranscribeCopy() {
    const text = (lastTranscript && lastTranscript.text) || (transcribeText ? transcribeText.value : '');
    if (!text) {
      setTranscribeStatus('Nothing to copy yet — transcribe something first.', 'error');
      return;
    }
    const ok = await copyToClipboard(text);
    setTranscribeStatus(ok ? 'Transcript copied to clipboard.' : 'Could not copy the transcript.', ok ? 'ok' : 'error');
  }

  async function handleTranscriptDownload(kind) {
    if (!lastTranscript) {
      setTranscribeStatus('Nothing to save yet — transcribe something first.', 'error');
      return;
    }
    const content = kind === 'srt' ? lastTranscript.srt : lastTranscript.text;
    const stem = String(lastTranscript.title || 'transcript')
      .replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'transcript';
    const filename = stem + '.' + kind;
    try {
      const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
      const where = await saveBlob(blob, filename);
      setTranscribeStatus(
        'Saved ' + filename + ' (' + formatBytes(blob.size) + ')' +
        (where === 'documents' ? ' — find it in your Files app (Documents).' : '.'),
        'ok'
      );
    } catch (err) {
      setTranscribeStatus('Save failed: ' + (err.message || err), 'error');
    }
  }

  // Exposed for automated checks of the pure parsing helpers.
  window.ThumbGrabTranscribe = {
    extractVideoId: TUtils.extractVideoId,
    parseJson3Captions: TUtils.parseJson3Captions,
    parseSrv3Captions: TUtils.parseSrv3Captions,
    pickCaptionTrack: TUtils.pickCaptionTrack,
    extractCaptionTracksFromHtml: TUtils.extractCaptionTracksFromHtml,
    extractPlayerCaptionTracks: TUtils.extractPlayerCaptionTracks,
    segmentsToText: TUtils.segmentsToText,
    segmentsToSrt: TUtils.segmentsToSrt,
    downmixResample: TUtils.downmixResample,
    buildAndroidVrPlayerRequest: TUtils.buildAndroidVrPlayerRequest
  };

  window.ThumbGrabPicker = {
    extractVideoId: extractVideoId,
    extractPostId: extractPostId,
    collectComments: collectComments,
    collectEntityComments: collectEntityComments,
    parseCommentsResponse: parseCommentsResponse,
    buildParticipants: buildParticipants,
    generateCommentContinuation: generateCommentContinuation,
    buildPostDetailParams: buildPostDetailParams
  };

  // ---------- Init ----------
  resetAll();
  setThumbFormat('JPG');
  setPickerMode('video');
  urlInput.focus();
})();
