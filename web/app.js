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
  const transcribeModelSelect = document.getElementById('transcribeModelSelect');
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

  // ---------- State ----------
  let backend = null;
  let currentSourceUrl = '';
  let hasImage = false;
  let busy = false;
  let selectedThumbFormat = 'JPG';
  let dlTimer = null;
  let dlPct = 0;
  let dlStartTime = 0;
  let pickerMode = 'video';
  let pickerBusy = false;
  let pickerParticipants = [];
  let pickerCommentCount = 0;
  let transcribeMode = 'file';
  let transcribeBusy = false;
  let transcribeFilePath = '';
  let lastTranscript = null;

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
    thumbFormatBtns.forEach((btn) => { btn.disabled = isBusy; });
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
          : 'Saving to your computer…';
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
    dlTimer = setInterval(() => {
      if (dlPct >= 92) return;
      dlPct += (92 - dlPct) * 0.07 + 0.7;
      if (dlPct > 92) dlPct = 92;
      renderDownloadProgress();
    }, 60);
  }

  function finishDownloadAnimation() {
    stopDownloadAnimation();
    const waitMs = Math.max(0, 1100 - (Date.now() - dlStartTime));
    setTimeout(() => {
      dlCard.classList.add('is-done');
      dlSpinner.classList.add('done');
      dlSpinner.textContent = '✓';
      dlLabel.textContent = 'Download complete';
      dlPct = 100;
      renderDownloadProgress();
      setTimeout(hideDownloadOverlay, 950);
    }, waitMs);
  }

  function failDownloadAnimation() {
    stopDownloadAnimation();
    dlCard.classList.add('is-error');
    dlLabel.textContent = 'Download failed';
    renderDownloadProgress();
    setTimeout(hideDownloadOverlay, 1000);
  }

  function handleDownload() {
    if (!backend || !hasImage || busy) return;
    setBusy(true);
    startDownloadAnimation();
    setStatus('Choose where to save the ' + selectedThumbFormat + '...', 'busy');
    try {
      backend.saveThumbnail(selectedThumbFormat);
    } catch (err) {
      failDownloadAnimation();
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
      failDownloadAnimation();
      setBusy(false);
      setStatus('Received an invalid response from the backend.', 'error');
      return;
    }

    setBusy(false);

    if (data.cancelled) {
      stopDownloadAnimation();
      hideDownloadOverlay();
      setStatus('Save cancelled.', 'idle');
      return;
    }

    if (!data.ok) {
      failDownloadAnimation();
      setStatus('Save failed: ' + (data.error || 'Unknown error'), 'error');
      return;
    }

    finishDownloadAnimation();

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
  if (transcribeDropzone) {
    transcribeDropzone.addEventListener('dragover', (e) => { e.preventDefault(); });
    transcribeDropzone.addEventListener('drop', handleTranscribeDrop);
  }
  if (transcribeLinkPanel) {
    transcribeLinkPanel.addEventListener('dragover', (e) => { e.preventDefault(); });
    transcribeLinkPanel.addEventListener('drop', handleTranscribeDrop);
  }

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

  // ---------- Comment Picker (backend-driven) ----------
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
      avatar.textContent = (p.name || '?').trim().replace(/^@/, '').charAt(0).toUpperCase() || '?';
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

  function handlePickerFetch() {
    const raw = pickerUrlInput ? pickerUrlInput.value.trim() : '';
    if (!raw) {
      setPickerStatus('Paste a video or community post link first.', 'error');
      if (pickerUrlInput) pickerUrlInput.focus();
      return;
    }
    const postId = extractPostId(raw);
    const videoId = extractVideoIdClient(raw);
    if (postId) setPickerMode('community');
    else if (videoId) setPickerMode('video');

    if (!backend) {
      setPickerStatus('Backend is not connected. Please run this app via main.py.', 'error');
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

    try {
      backend.fetchPickerComments(
        raw,
        optReplies ? optReplies.checked : true,
        optUnique ? optUnique.checked : true
      );
    } catch (err) {
      setPickerBusy(false);
      setPickerStatus('Could not start fetching: ' + err, 'error');
    }
  }

  function onPickerProgress(payloadJson) {
    let data;
    try { data = JSON.parse(payloadJson); } catch (e) { return; }
    setPickerProgress(data.pct, data.text);
  }

  function onPickerReady(payloadJson) {
    let data;
    try { data = JSON.parse(payloadJson); } catch (e) { data = null; }
    setPickerBusy(false);
    setTimeout(() => { if (pickerProgressWrap) pickerProgressWrap.hidden = true; }, 1200);

    if (!data || !data.ok) {
      setPickerStatus((data && data.error) || 'Could not fetch comments.', 'error');
      return;
    }

    pickerCommentCount = data.total || 0;
    pickerParticipants = data.participants || [];
    setPickerProgress(100, 'Done — ' + pickerCommentCount + ' comments fetched.');
    renderParticipants();
    setPickerStatus(
      'Fetched ' + pickerCommentCount + ' comments · ' + pickerParticipants.length + ' ' +
      (data.unique ? 'unique participants' : 'entries') + '. Ready to pick a winner.',
      'ok'
    );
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

  // ---------- Transcribe (added) ----------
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
    if (transcribeBtnLabel) transcribeBtnLabel.textContent = isBusy ? 'Transcribing…' : 'Transcribe';
    if (transcribeUrlInput) transcribeUrlInput.disabled = isBusy;
    if (transcribePasteBtn) transcribePasteBtn.disabled = isBusy;
    if (transcribeDropzone) transcribeDropzone.disabled = isBusy;
    if (transcribeLangSelect) transcribeLangSelect.disabled = isBusy;
    if (transcribeModelSelect) transcribeModelSelect.disabled = isBusy;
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

  function requestTranscribeFile() {
    if (transcribeBusy) return;
    setTranscribeMode(transcribeMode || 'file');
    if (backend && backend.pickTranscribeFile) {
      try {
        backend.pickTranscribeFile();
        setTranscribeStatus('Choose a video or audio file to transcribe…', '');
        return;
      } catch (err) {
        setTranscribeStatus('Could not open the file picker: ' + err, 'error');
        return;
      }
    }
    // Browser preview fallback.
    if (transcribeFileInput) transcribeFileInput.click();
  }

  function onTranscribeFileChosen(payloadJson) {
    let data;
    try { data = JSON.parse(payloadJson); } catch (e) { data = null; }
    if (!data || data.cancelled) {
      setTranscribeStatus('No file chosen. Pick a file, or switch to Link and paste a URL.', '');
      return;
    }
    if (!data.ok || !data.path) {
      setTranscribeStatus((data && data.error) || 'Could not use that file.', 'error');
      return;
    }
    transcribeFilePath = data.path;
    if (transcribeDropzoneTitle) transcribeDropzoneTitle.textContent = data.name || 'File chosen';
    if (transcribeDropzoneSub) {
      transcribeDropzoneSub.textContent = formatBytes(data.size_bytes) + ' · click to choose a different file';
    }
    // Uploaded a file → transcribe it right away.
    startTranscription('file', data.path);
  }

  function handleTranscribeFileInput() {
    const f = transcribeFileInput && transcribeFileInput.files && transcribeFileInput.files[0];
    if (!f) return;
    if (transcribeDropzoneTitle) transcribeDropzoneTitle.textContent = f.name;
    if (transcribeDropzoneSub) {
      transcribeDropzoneSub.textContent = formatBytes(f.size) + ' · click to choose a different file';
    }
    if (backend && backend.transcribeFile) {
      setTranscribeStatus('This preview picked "' + f.name + '". In the desktop app the native picker path is used automatically.', '');
    } else {
      setTranscribeStatus('File picked: ' + f.name + '. Run the app via main.py to transcribe it locally.', 'error');
    }
  }

  function handleTranscribeDrop(e) {
    e.preventDefault();
    e.stopPropagation();
    if (transcribeBusy) return;
    const urlText = e.dataTransfer && e.dataTransfer.getData('text/plain');
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    const droppedPath = file && (file.path || '');
    if (droppedPath) {
      transcribeFilePath = droppedPath;
      const name = droppedPath.split(/[\\\/]/).pop();
      if (transcribeDropzoneTitle) transcribeDropzoneTitle.textContent = name;
      setTranscribeMode('file');
      startTranscription('file', droppedPath);
      return;
    }
    if (file) {
      if (transcribeDropzoneTitle) transcribeDropzoneTitle.textContent = file.name;
      setTranscribeStatus('File dropped: ' + file.name + '. Run the app via main.py to transcribe it locally.', 'error');
      return;
    }
    if (urlText && transcribeUrlInput) {
      transcribeUrlInput.value = urlText.trim();
      setTranscribeMode('link');
      refreshTranscribeBtn();
      setTranscribeStatus('Link added. Press “Transcribe”.', '');
    }
  }

  function handleTranscribeButton() {
    if (transcribeBusy) return;
    if (transcribeMode === 'link') {
      const url = transcribeUrlInput ? transcribeUrlInput.value.trim() : '';
      if (!url) {
        setTranscribeStatus('Paste a YouTube link or a direct media link first.', 'error');
        if (transcribeUrlInput) transcribeUrlInput.focus();
        return;
      }
      startTranscription('url', url);
    } else if (transcribeFilePath) {
      startTranscription('file', transcribeFilePath);
    } else {
      requestTranscribeFile();
    }
  }

  function startTranscription(kind, value) {
    if (transcribeBusy) return;
    if (!backend || (kind === 'file' ? !backend.transcribeFile : !backend.transcribeUrl)) {
      setTranscribeStatus('Backend is not connected. Please run this app via main.py.', 'error');
      return;
    }
    const language = transcribeLangSelect ? transcribeLangSelect.value : '';
    const model = transcribeModelSelect ? transcribeModelSelect.value : 'small';
    lastTranscript = null;
    if (transcribeResult) transcribeResult.hidden = true;
    setTranscribeBusy(true);
    setTranscribeProgress(5, kind === 'file' ? 'Preparing your file…' : 'Preparing your link…');
    setTranscribeStatus(kind === 'file' ? 'Transcribing your file…' : 'Transcribing from link…', '');
    try {
      if (kind === 'file') backend.transcribeFile(value, language, model);
      else backend.transcribeUrl(value, language, model);
    } catch (err) {
      setTranscribeBusy(false);
      if (transcribeProgressWrap) transcribeProgressWrap.hidden = true;
      setTranscribeStatus('Could not start transcription: ' + err, 'error');
    }
  }

  function onTranscribeProgress(payloadJson) {
    let data;
    try { data = JSON.parse(payloadJson); } catch (e) { return; }
    setTranscribeProgress(data.pct, data.text);
  }

  function fmtClock(seconds) {
    const total = Math.max(0, Math.floor(Number(seconds) || 0));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const mm = String(m).padStart(2, '0');
    const ss = String(s).padStart(2, '0');
    return h ? (h + ':' + mm + ':' + ss) : (mm + ':' + ss);
  }

  function renderTranscribeResult(data) {
    lastTranscript = data;
    const segments = data.segments || [];
    const bits = [];
    if (data.source_label) bits.push(data.source_label);
    if (data.engine) bits.push(data.engine);
    if (data.language) bits.push('Language: ' + data.language);
    bits.push(segments.length + ' segment' + (segments.length === 1 ? '' : 's'));
    if (data.duration) bits.push(fmtClock(data.duration) + ' long');
    if (transcribeMeta) transcribeMeta.textContent = bits.join(' · ');

    if (transcribeSegments) {
      transcribeSegments.innerHTML = '';
      const shown = segments.slice(0, 500);
      shown.forEach((seg) => {
        const row = document.createElement('div');
        row.className = 'transcribe-segment';
        const time = document.createElement('span');
        time.className = 'transcribe-segment-time';
        time.textContent = fmtClock(seg.start);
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
    if (transcribeText) transcribeText.value = data.text || '';
    if (transcribeResult) transcribeResult.hidden = false;
  }

  function onTranscribeReady(payloadJson) {
    let data;
    try { data = JSON.parse(payloadJson); } catch (e) { data = null; }
    setTranscribeBusy(false);
    setTimeout(() => { if (transcribeProgressWrap) transcribeProgressWrap.hidden = true; }, 900);
    if (!data || !data.ok) {
      setTranscribeStatus((data && data.error) || 'Transcription failed.', 'error');
      return;
    }
    setTranscribeProgress(100, 'Done.');
    renderTranscribeResult(data);
    setTranscribeStatus('Transcription ready — copy it or download it as .txt / .srt.', 'ok');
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

  function handleTranscriptDownload(kind) {
    if (!lastTranscript) {
      setTranscribeStatus('Nothing to download yet — transcribe something first.', 'error');
      return;
    }
    if (backend && backend.saveTranscript) {
      try {
        backend.saveTranscript(kind);
        return;
      } catch (err) {
        setTranscribeStatus('Could not open the save dialog: ' + err, 'error');
        return;
      }
    }
    // Browser preview fallback.
    const content = kind === 'srt' ? (lastTranscript.srt || '') : (lastTranscript.text || '');
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'transcript.' + kind;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  function onTranscriptSaveFinished(payloadJson) {
    let data;
    try { data = JSON.parse(payloadJson); } catch (e) { data = null; }
    if (!data) {
      setTranscribeStatus('Received an invalid response while saving.', 'error');
      return;
    }
    if (data.cancelled) {
      setTranscribeStatus('Save cancelled.', '');
      return;
    }
    if (!data.ok) {
      setTranscribeStatus('Save failed: ' + (data.error || 'Unknown error'), 'error');
      return;
    }
    const name = (data.path || '').split(/[\\\/]/).pop();
    setTranscribeStatus('Saved as ' + (name || 'file') + ' (' + formatBytes(data.size_bytes) + ').', 'ok');
  }

  // ---------- Init ----------
  resetAll();
  setPickerMode('video');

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
      if (backend.pickerProgress) backend.pickerProgress.connect(onPickerProgress);
      if (backend.pickerReady) backend.pickerReady.connect(onPickerReady);
      if (backend.transcribeProgress) backend.transcribeProgress.connect(onTranscribeProgress);
      if (backend.transcribeReady) backend.transcribeReady.connect(onTranscribeReady);
      if (backend.transcribeFileChosen) backend.transcribeFileChosen.connect(onTranscribeFileChosen);
      if (backend.transcriptSaveFinished) backend.transcriptSaveFinished.connect(onTranscriptSaveFinished);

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
