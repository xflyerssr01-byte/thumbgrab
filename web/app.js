(() => {
  // ---------- DOM ----------
  const urlInput = document.getElementById('urlInput');
  const fetchBtn = document.getElementById('fetchBtn');
  const clearBtn = document.getElementById('clearBtn');
  const pasteBtn = document.getElementById('pasteBtn');
  const downloadBtn = document.getElementById('downloadBtn');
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

  const downloadLabel = document.getElementById('downloadLabel');
  const thumbFormatBtns = document.querySelectorAll('.thumb-format-btn');

  // ---------- State ----------
  let backend = null;
  let currentSourceUrl = '';
  let hasImage = false;
  let busy = false;
  let selectedThumbFormat = 'JPG';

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
    downloadBtn.disabled = isBusy || !hasImage;
    const fetchLabel = fetchBtn.querySelector('span');
    if (fetchLabel) fetchLabel.textContent = isBusy ? 'Fetching...' : 'Get thumbnail';
  }

  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return '—';
    const units = ['B', 'KB', 'MB', 'GB'];
    let i = 0;
    let n = bytes;
    while (n >= 1024 && i < units.length - 1) {
      n /= 1024;
      i++;
    }
    const decimals = i === 0 ? 0 : (n >= 100 ? 0 : 1);
    return n.toFixed(decimals) + ' ' + units[i];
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

  function showImage(dataUrl) {
    thumbImage.src = dataUrl;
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

  function setMeta(data) {
    metaId.textContent = data.video_id || '—';
    metaRes.textContent = (data.width && data.height) ? (data.width + ' × ' + data.height + ' px') : '—';
    metaSize.textContent = formatBytes(data.size_bytes);
    metaFormat.textContent = (data.ext || 'jpg').toUpperCase() + ' (original)';
    qualityPill.textContent = qualityLabel(data.quality);
    qualityPill.classList.toggle('active', !!data.quality);
  }

  function resetAll() {
    currentSourceUrl = '';
    hasImage = false;
    showEmpty();
    resetMeta();
    downloadBtn.disabled = true;
    openSourceBtn.disabled = true;
    setStatus('Ready. Paste a YouTube link to begin.', 'idle');
  }

  function extractVideoIdClient(url) {
    // Lightweight client-side validation for quicker feedback (backend also validates).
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

  async function copyToClipboard(text) {
    if (!text) return false;
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) {
      // Fallback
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

  // ---------- Actions ----------
  function handleFetch() {
    const url = urlInput.value.trim();
    if (!url) {
      setStatus('Paste a YouTube URL to get started.', 'error');
      urlInput.focus();
      return;
    }

    // Quick client-side sanity check (non-blocking, but gives friendly message)
    const maybeId = extractVideoIdClient(url);
    if (!maybeId) {
      // Still let backend try, but warn clearly
      // (backend is the source of truth)
    }

    if (!backend) {
      setStatus('Backend is not connected. Please run this app via main.py.', 'error');
      return;
    }

    setBusy(true);
    showLoading();
    setStatus('Fetching the highest-quality thumbnail...', 'busy');
    downloadBtn.disabled = true;
    openSourceBtn.disabled = true;

    try {
      backend.fetchThumbnail(url);
    } catch (err) {
      setBusy(false);
      showEmpty();
      setStatus('Failed to request thumbnail: ' + err, 'error');
    }
  }

  function handleDownload() {
    if (!backend || !hasImage || busy) return;
    setBusy(true);
    setStatus('Choose where to save the ' + selectedThumbFormat + '...', 'busy');
    try {
      backend.saveThumbnail(selectedThumbFormat);
    } catch (err) {
      setBusy(false);
      setStatus('Could not open save dialog: ' + err, 'error');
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
      // Clipboard API may be restricted; focus input so user can Ctrl+V
      urlInput.focus();
      setStatus('Could not read clipboard automatically. Press Ctrl+V to paste.', 'idle');
    }
  }

  async function handleCopySource() {
    if (!currentSourceUrl) return;
    const ok = await copyToClipboard(currentSourceUrl);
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

  // ---------- Thumbnail download format ----------
  function setThumbFormat(fmt) {
    selectedThumbFormat = fmt;
    thumbFormatBtns.forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.format === fmt);
    });
    if (downloadLabel) downloadLabel.textContent = 'Download ' + fmt;
  }

  // ---------- Backend signal handlers ----------
  function onThumbnailReady(payloadJson) {
    let data;
    try {
      data = JSON.parse(payloadJson);
    } catch (e) {
      setBusy(false);
      showEmpty();
      setStatus('Received an invalid response from the backend.', 'error');
      return;
    }

    if (!data.ok) {
      hasImage = false;
      currentSourceUrl = '';
      resetMeta();
      showEmpty();
      setBusy(false);
      downloadBtn.disabled = true;
      openSourceBtn.disabled = true;
      setStatus(data.error || 'Could not fetch the thumbnail.', 'error');
      return;
    }

    currentSourceUrl = data.source_url || '';
    hasImage = true;
    setMeta(data);
    showImage(data.data_url);
    setBusy(false);
    downloadBtn.disabled = false;
    openSourceBtn.disabled = !currentSourceUrl;

    const res = (data.width && data.height) ? (data.width + '×' + data.height) : 'original';
    setStatus('Thumbnail ready · ' + res + ' · ' + qualityLabel(data.quality) + '.', 'ok');
  }

  function onSaveFinished(payloadJson) {
    let data;
    try {
      data = JSON.parse(payloadJson);
    } catch (e) {
      setBusy(false);
      setStatus('Received an invalid response from the backend.', 'error');
      return;
    }

    setBusy(false);

    if (data.cancelled) {
      setStatus('Save cancelled.', 'idle');
      return;
    }

    if (!data.ok) {
      setStatus('Save failed: ' + (data.error || 'Unknown error'), 'error');
      return;
    }

    const name = (data.path || '').split(/[\\\/]/).pop();
    const fmt = data.format ? (' · ' + data.format) : '';
    setStatus('Saved as ' + (name || 'file') + ' (' + formatBytes(data.size_bytes) + ')' + fmt + '.', 'ok');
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

  // Allow dropping a URL onto the input/stage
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

  function connectBackend() {
    if (typeof qt === 'undefined' || !qt.webChannelTransport) {
      setStatus('Running in browser preview mode. Launch main.py for full functionality.', 'idle');
      // In preview mode, keep UI usable but non-functional for fetch/save.
      return;
    }

    new QWebChannel(qt.webChannelTransport, function (channel) {
      backend = channel.objects.backend;
      if (!backend) {
        setStatus('Backend object not found.', 'error');
        return;
      }

      // Connect signals
      backend.thumbnailReady.connect(onThumbnailReady);
      backend.saveFinished.connect(onSaveFinished);

      setStatus('Ready. Paste a YouTube link to begin.', 'idle');
      urlInput.focus();
    });
  }

  // Wait for DOM and then connect
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', connectBackend);
  } else {
    connectBackend();
  }
})();
