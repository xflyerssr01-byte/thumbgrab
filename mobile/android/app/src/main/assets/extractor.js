/*
 * Runs inside the post page shown in the app's WebView. It reads only what the page loads or shows.
 * Sources, in order: (1) the JSON the page itself downloads for comments, (2) the rendered elements.
 * Kotlin calls window.__cp.step(postId, wantNewest) repeatedly.
 */
(function () {
  if (window.__cp) return;

  var seen = new Set();
  var unidentified = new Set(); /* comments read from the screen without an id */
  var queue = [];
  var state = { stated: '', netErrors: 0, skipped: 0, fromData: 0, idle: 0,
    order: 'top', sort: 'finding', wait: 0, tries: 0,
    reloads: 0, options: '', tapped: false };

  function text(v) {
    if (!v) return '';
    if (typeof v === 'string') return v;
    if (v.simpleText) return v.simpleText;
    if (v.content) return v.content;
    if (v.runs) return v.runs.map(function (r) { return r.text || ''; }).join('');
    return '';
  }
  function absolute(path) {
    if (!path) return '';
    if (path.indexOf('//') === 0) return 'https:' + path;
    if (path.indexOf('/') === 0) return 'https://www.youtube.com' + path;
    return path;
  }
  function handleFrom(name, url) {
    var m = /\/(@[^\/?#]+)/.exec(url || '');
    if (m) { try { return decodeURIComponent(m[1]); } catch (e) { return m[1]; } }
    return name && name.charAt(0) === '@' ? name : '';
  }
  function push(c) {
    if (!c.id || seen.has(c.id)) return;
    if (!c.name && !c.handle && !c.channelId) { state.skipped++; return; }
    seen.add(c.id);
    c.order = state.order;
    /* The same comment may later arrive with its real id; count it once. */
    var signature = c.name + '|' + c.text.trim();
    if (c.id.indexOf('dom:') === 0) unidentified.add(signature);
    else if (unidentified.delete(signature)) return;
    queue.push(c);
  }

  function fromEntity(p) {
    var props = p.properties || {}, a = p.author || {}, t = p.toolbar || {};
    var cmd = a.channelCommand && a.channelCommand.innertubeCommand;
    var path = cmd && cmd.browseEndpoint && cmd.browseEndpoint.canonicalBaseUrl;
    var url = path ? absolute(path) : (a.channelId ? 'https://www.youtube.com/channel/' + a.channelId : '');
    var id = props.commentId || '';
    state.fromData++;
    push({
      id: id, name: a.displayName || '', handle: handleFrom(a.displayName, url), channelId: a.channelId || '',
      profileUrl: url, avatarUrl: a.avatarThumbnailUrl || '', text: text(props.content),
      isReply: (props.replyLevel || 0) > 0 || id.indexOf('.') > 0, isOwner: !!a.isCreator,
      published: props.publishedTime || '', replies: String(t.replyCount || '')
    });
  }
  function fromRenderer(r) {
    var ep = r.authorEndpoint && r.authorEndpoint.browseEndpoint || {};
    var url = absolute(ep.canonicalBaseUrl) || (ep.browseId ? 'https://www.youtube.com/channel/' + ep.browseId : '');
    var thumbs = r.authorThumbnail && r.authorThumbnail.thumbnails || [];
    var name = text(r.authorText), id = r.commentId || '';
    state.fromData++;
    push({
      id: id, name: name, handle: handleFrom(name, url), channelId: ep.browseId || '', profileUrl: url,
      avatarUrl: thumbs.length ? absolute(thumbs[thumbs.length - 1].url) : '', text: text(r.contentText),
      isReply: id.indexOf('.') > 0, isOwner: !!r.authorIsChannelOwner,
      published: text(r.publishedTimeText), replies: String(r.replyCount || '')
    });
  }

  /* Walks any response object without assuming where comments sit in it. */
  function walk(root) {
    var stack = [root];
    while (stack.length) {
      var o = stack.pop();
      if (!o || typeof o !== 'object') continue;
      if (Array.isArray(o)) { for (var i = o.length - 1; i >= 0; i--) stack.push(o[i]); continue; }
      var keys = Object.keys(o);
      for (var k = keys.length - 1; k >= 0; k--) {
        var key = keys[k], v = o[key];
        if (!v || typeof v !== 'object') continue;
        if (key === 'commentEntityPayload') fromEntity(v);
        else if (key === 'commentRenderer') fromRenderer(v);
        else {
          if (key === 'reloadContinuationItemsCommand') state.reloads++;
          if (key === 'commentsHeaderRenderer') {
            var count = text(v.countText) || text(v.commentsCount);
            if (count) state.stated = count;
          }
          stack.push(v);
        }
      }
    }
  }

  /* True/false if the response says which sort option is active (the second one is Newest), else null. */
  function newestSelected(root) {
    var stack = [root];
    while (stack.length) {
      var o = stack.pop();
      if (!o || typeof o !== 'object') continue;
      var menu = o.sortFilterSubMenuRenderer;
      if (menu && menu.subMenuItems && menu.subMenuItems.length === 2) return !!menu.subMenuItems[1].selected;
      for (var key in o) stack.push(o[key]);
    }
    return null;
  }
  function ingest(json) {
    if (state.wantNewest && state.sort !== 'newest' && newestSelected(json) === true) {
      startNewestCount();
      state.sort = 'newest';
    }
    walk(json);
  }

  var realFetch = window.fetch;
  if (realFetch) {
    window.fetch = function (input) {
      var url = typeof input === 'string' ? input : (input && input.url) || String(input);
      var wanted = /\/youtubei\/v1\/(browse|next)/.test(url);
      var promise = realFetch.apply(this, arguments);
      if (!wanted) return promise;
      return promise.then(function (res) {
        if (!res.ok) state.netErrors++;
        else res.clone().json().then(ingest).catch(function () {});
        return res;
      }, function (err) { state.netErrors++; throw err; });
    };
  }

  function q(root, selectors) {
    for (var i = 0; i < selectors.length; i++) {
      var el = root.querySelector(selectors[i]);
      if (el) return el;
    }
    return null;
  }
  /* Desktop and mobile element names. Video-only layouts are not assumed. */
  var THREADS = 'ytd-comment-thread-renderer, ytm-comment-thread-renderer';

  function scanDom() {
    var threads = document.querySelectorAll(THREADS);
    for (var i = 0; i < threads.length; i++) {
      var thread = threads[i];
      if (thread.closest('ytd-comment-replies-renderer, ytm-comment-replies-renderer')) continue;
      var c = q(thread, ['#comment', 'ytd-comment-view-model', 'ytd-comment-renderer', 'ytm-comment-view-model',
        'ytm-comment-renderer', 'comment-view-model']) || thread;
      var author = q(c, ['#author-text', 'a.comment-author', '.comment-header a', 'a[href^="/@"]']);
      var link = q(c, ['#published-time-text a[href*="lc="]', 'a[href*="lc="]']);
      var body = q(c, ['#content-text', '.comment-text', '.comment-content']);
      if (!author || !body) continue;
      var name = (author.textContent || '').trim();
      var url = absolute(author.getAttribute('href'));
      var match = link && /[?&]lc=([^&]+)/.exec(link.getAttribute('href'));
      var id = match ? decodeURIComponent(match[1]) : '';
      if (!id) {
        /* Without an id we cannot match against downloaded data, so only use this when there is none. */
        if (state.fromData > 0) continue;
        var time = link ? link.textContent.trim() : '';
        id = 'dom:' + (url || name) + '|' + body.textContent + '|' + time;
      }
      var img = q(c, ['#author-thumbnail img', 'img']);
      var more = q(thread, ['#replies #more-replies', '#more-replies']);
      var reply = more && /\d[\d,.]*(?:[KkMm](?![A-Za-z]))?/.exec(more.textContent || '');
      push({
        id: id, name: name, handle: handleFrom(name, url), channelId: '', profileUrl: url,
        avatarUrl: img && /^https:/.test(img.src) ? img.src : '', text: body.textContent || '',
        isReply: id.indexOf('.') > 0,
        isOwner: !!c.querySelector('#author-comment-badge ytd-author-comment-badge-renderer'),
        published: link ? link.textContent.trim() : '', replies: reply ? reply[0] : ''
      });
    }
    var head = q(document, ['ytd-comments-header-renderer #count', 'ytm-comments-header-renderer h2',
      'ytm-comment-section-header-renderer h2']);
    if (!state.stated && head) state.stated = head.textContent.trim();
  }

  /* A visible "load more" spinner that does not belong to a reply thread. */
  function morePending() {
    var items = document.querySelectorAll('ytd-continuation-item-renderer, ytm-continuation-item-renderer');
    for (var i = 0; i < items.length; i++) {
      var el = items[i];
      if (el.closest('ytd-comment-replies-renderer, ytm-comment-replies-renderer, #replies')) continue;
      if (el.getClientRects().length) return el;
    }
    return null;
  }

  /*
   * Switching to "Newest first". States: finding -> opening -> clicked -> newest.
   * If the automatic clicks do not work, "manual": the user is asked to tap the option, and the
   * app notices it. Controls are found by their visible text, not by element names.
   */
  var atClick = null;
  var NEWEST = /^newest( first)?$/i;
  var SORT = /^sort( by)?( comments)?$/i;
  var COMMENT_AREA = THREADS + ', #content-text, ytd-comment-view-model, ytm-comment-view-model, ytd-backstage-post-renderer';

  function label(el) { return (el.textContent || '').replace(/\s+/g, ' ').trim(); }

  /* Innermost elements whose text or aria-label matches, ignoring the post and the comments. */
  function byText(pattern) {
    var all = document.querySelectorAll('a, button, span, div, yt-formatted-string, tp-yt-paper-item, tp-yt-paper-button, [role], [aria-label]');
    var found = [];
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      var aria = (el.getAttribute('aria-label') || '').trim();
      var text = el.textContent && el.textContent.length < 80 ? label(el) : '';
      if (!pattern.test(text) && !pattern.test(aria)) continue;
      if (el.closest(COMMENT_AREA)) continue;
      found.push(el);
    }
    return found.filter(function (el) {
      return !found.some(function (other) { return other !== el && el.contains(other); });
    });
  }
  function visible(list) {
    for (var i = 0; i < list.length; i++) if (list[i].getClientRects().length) return list[i];
    return null;
  }
  /* The same events a finger produces; they bubble to whichever ancestor is listening. */
  function press(el) {
    ['pointerdown', 'mousedown', 'pointerup', 'mouseup'].forEach(function (type) {
      var Type = type.indexOf('pointer') === 0 && window.PointerEvent ? PointerEvent : MouseEvent;
      el.dispatchEvent(new Type(type, { bubbles: true, cancelable: true, composed: true, button: 0 }));
    });
    el.click();
  }
  function isSelected(el) {
    for (var n = 0; el && n < 3; n++, el = el.parentElement) {
      if (el.classList.contains('iron-selected') || el.getAttribute('aria-selected') === 'true') return true;
    }
    return false;
  }
  function firstLink() {
    var a = document.querySelector('ytd-comment-thread-renderer a[href*="lc="], ytm-comment-thread-renderer a[href*="lc="]');
    return a ? a.getAttribute('href') : '';
  }
  /* From here on, comments are counted as seen in Newest order, including ones already collected. */
  function startNewestCount() {
    state.order = 'newest';
    seen.clear();
    unidentified.clear();
  }
  function rememberList() {
    atClick = { fromData: state.fromData, reloads: state.reloads, first: firstLink() };
    var old = document.querySelectorAll(THREADS);
    for (var i = 0; i < old.length; i++) old[i].setAttribute('data-cp-old', '');
  }
  function listChanged() { return !!firstLink() && firstLink() !== atClick.first; }
  function listReplaced() { return !!firstLink() && !document.querySelector('[data-cp-old]'); }

  /* A real tap by the user on the option. Script-generated clicks are not "trusted". */
  document.addEventListener('click', function (event) {
    if (!event.isTrusted || !state.wantNewest || state.sort === 'newest') return;
    for (var el = event.target, n = 0; el && el.nodeType === 1 && n < 6; el = el.parentElement, n++) {
      if (el.matches(COMMENT_AREA)) return;
      if (el.textContent.length < 80 && NEWEST.test(label(el))) {
        rememberList();
        state.tapped = true;
        state.sort = 'clicked';
        state.wait = 0;
        return;
      }
    }
  }, true);

  function askUser() {
    state.order = 'top';
    state.sort = 'manual';
    state.wait = 0;
    var anchor = visible(byText(SORT)) || document.querySelector('ytd-comments-header-renderer, ytd-comments, ytm-comments-header-renderer');
    if (anchor) anchor.scrollIntoView({ block: 'center' });
  }
  function retryOrAsk() {
    if (++state.tries < 2) { state.order = 'top'; state.sort = 'finding'; state.wait = 0; }
    else askUser();
  }

  function switchSort() {
    if (state.sort === 'newest' || state.sort === 'manual') return;
    var options = byText(NEWEST);
    if (options.length) state.options = label(options[0]) || 'found';

    if (state.sort === 'clicked') {
      var option = options[0];
      var selected = !!option && isSelected(option);
      var newData = state.fromData > atClick.fromData;
      /* A highlighted option alone is not proof: new data or a replaced list is needed as well. */
      var reloaded = state.reloads > atClick.reloads || (newData && (selected || listChanged())) ||
        (selected && (listChanged() || listReplaced()));
      state.wait++;
      /* The user chose it themselves, so after a short wait take their word for it. */
      if (reloaded || (state.tapped && state.wait >= 4)) { startNewestCount(); state.sort = 'newest'; }
      else if (state.wait >= 8) retryOrAsk();
      return;
    }
    if (options.length && state.tries === 0 && isSelected(options[0])) { startNewestCount(); state.sort = 'newest'; return; }
    if (state.sort === 'opening') {
      if (options.length) {
        rememberList();
        state.sort = 'clicked';
        state.wait = 0;
        press(visible(options) || options[0]);
      } else if (++state.wait >= 5) askUser();
      return;
    }
    var button = visible(byText(SORT)) ||
      document.querySelector('ytd-comments-header-renderer #sort-menu tp-yt-paper-button, ytd-comments-header-renderer yt-sort-filter-sub-menu-renderer tp-yt-paper-button');
    if (button) { press(button); state.sort = 'opening'; state.wait = 0; }
    else if (options.length) state.sort = 'opening';
    /* Comments are showing but no sort control can be found. */
    else if ((document.querySelector(THREADS) || state.fromData) && ++state.wait >= 6) askUser();
  }

  function sortPending() {
    if (state.sort === 'opening' || state.sort === 'clicked') return true;
    return state.sort === 'finding' && !!(document.querySelector(THREADS) || state.fromData);
  }

  var initialRead = false;

  function step(postId, wantNewest) {
    var host = location.hostname, href = location.href;
    var blocked = /\/sorry\//.test(href) || !!document.querySelector('#captcha-form, iframe[src*="recaptcha"]');
    var needsUser = /^(consent|accounts)\./.test(host) ||
      !!document.querySelector('ytd-consent-bump-v2-lightbox tp-yt-paper-dialog:not([aria-hidden="true"]), ytm-consent-bump-v2-renderer') ||
      (!!postId && href.indexOf(postId) < 0);
    var off = false;
    state.wantNewest = wantNewest !== false;
    if (!blocked && !needsUser) {
      if (!initialRead && window.ytInitialData) { initialRead = true; ingest(window.ytInitialData); }
      /* While the list is being replaced, what is on screen is still the old order. */
      if (state.sort !== 'clicked') scanDom();
      if (wantNewest !== false) switchSort();
      if (state.sort === 'newest') scanDom();
      var msg = document.querySelector('ytd-comments ytd-message-renderer, ytd-item-section-renderer ytd-message-renderer');
      off = !!msg && /comments are turned off/i.test(msg.textContent || '');

      var spinner = morePending();
      state.idle = queue.length ? 0 : state.idle + 1;
      var height = document.documentElement.scrollHeight;
      /* Do not move the page while the order is being changed, by the app or by the user. */
      var holding = state.wantNewest && /^(opening|clicked|manual)$/.test(state.sort);
      /* When stuck, move up first so the page's visibility observer fires again. */
      if (holding) state.idle = 0;
      else if (state.idle % 4 === 3) window.scrollBy(0, -900);
      else if (spinner) spinner.scrollIntoView({ block: 'center' });
      else window.scrollTo(0, height);
    }
    var batch = queue.splice(0, 200);
    return {
      items: batch, queued: queue.length, stated: state.stated, pending: !!morePending() || queue.length > 0,
      blocked: blocked, needsUser: needsUser, commentsOff: off, netErrors: state.netErrors,
      skipped: state.skipped, sort: wantNewest === false ? 'top' : state.sort,
      sortPending: wantNewest !== false && sortPending(),
      sortInfo: 'button ' + (byText(SORT).length ? 'found' : 'not found') + ', option "' + (state.options || 'not found') +
        '", tries ' + state.tries + ', data comments ' + state.fromData + ', reloads ' + state.reloads
    };
  }

  window.__cp = { step: step, ingest: ingest };
})();
