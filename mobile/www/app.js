// ThumbGrab mobile (browser / Capacitor WebView) — no Qt backend.
// Thumbnails are fetched directly from YouTube's CDN in the browser and
// converted with Canvas (PNG/JPG) or gifenc (GIF). Downloads use a normal
// anchor in a browser, and the Capacitor Filesystem plugin inside the app.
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

  const CANDIDATES = ['maxresdefault', 'sddefault', 'hqdefault', 'mqdefault', 'default'];

  // ---------- State ----------
  let busy = false;
  let selectedThumbFormat = 'JPG';
  let thumbBlob = null;        // original downloaded thumbnail bytes
  let thumbObjectUrl = '';     // preview URL (revoked on replace/clear)
  let thumbMeta = null;        // {videoId, quality, width, height, size, sourceUrl}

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

  async function handleDownload() {
    if (!thumbBlob || !thumbMeta || busy) return;
    const format = selectedThumbFormat;
    const ext = format === 'JPG' ? 'jpg' : format.toLowerCase();
    const filename = thumbMeta.videoId + '_' + thumbMeta.quality + '.' + ext;

    setBusy(true);
    setStatus('Preparing ' + format + ' download...', 'busy');
    try {
      const outBlob = format === 'GIF' ? await blobToGif(thumbBlob) : await convertThumbBlob(format);
      const where = await saveBlob(outBlob, filename);
      setBusy(false);
      if (!where || where === 'download') downloadBtn.disabled = false;
      setStatus(
        'Saved ' + filename + ' (' + formatBytes(outBlob.size) + ')' +
        (where === 'documents' ? ' — find it in your Files app (Documents).' : '.'),
        'ok'
      );
    } catch (err) {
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

  // ---------- Init ----------
  resetAll();
  setThumbFormat('JPG');
  urlInput.focus();
})();
