/* Live Chat dashboard — vanilla JS, no build step, no dependencies. */
(function () {
  'use strict';
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var CSRF = ($('meta[name="csrf-token"]') || {}).content || '';
  var IS_ADMIN = document.body.dataset.admin === '1';
  var BASE_TITLE = document.body.dataset.title || document.title;
  var BOOT = window.LC_BOOT || {};
  var ME = BOOT.user || { id: 0, name: '' };
  var PREFS = BOOT.prefs || { sound: true, volume: 70, tone: 'chime', desktop: true, only_mine: false, repeat: true };
  var COARSE = window.matchMedia && matchMedia('(pointer: coarse)').matches;

  function store(k, v) {
    try { if (v === undefined) return localStorage.getItem(k); if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, String(v)); } catch (e) { return null; }
  }
  /* Timers that keep running in background tabs. Browsers slow page timers in hidden tabs
     to once a minute after a few minutes; timers inside a Web Worker are not slowed, so
     alerts keep arriving on time while the agent works in another tab. */
  var Tick = (function () {
    var w = null, n = 0, cbs = {};
    try {
      var src = 'var t={};onmessage=function(e){var d=e.data;if(d.c){clearTimeout(t[d.c]);delete t[d.c];return}' +
        't[d.i]=setTimeout(function(){delete t[d.i];postMessage(d.i)},d.ms)}';
      w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
      w.onmessage = function (e) { var f = cbs[e.data]; delete cbs[e.data]; if (f) f(); };
      w.onerror = function () { w = null; };
    } catch (e) { w = null; }
    return {
      set: function (fn, ms) {
        if (!w) return setTimeout(fn, ms);
        var i = 't' + (++n); cbs[i] = fn; w.postMessage({ i: i, ms: ms }); return i;
      },
      clear: function (id) {
        if (!id) return;
        if (typeof id === 'string') { delete cbs[id]; if (w) w.postMessage({ c: id }); } else clearTimeout(id);
      }
    };
  })();
  function uid() {
    var a = new Uint8Array(12);
    (window.crypto || window.msCrypto).getRandomValues(a);
    return Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
  }

  /* ================================================================== */
  /*  Network                                                            */
  /* ================================================================== */
  var netFails = 0, connEl = $('[data-conn]');
  function setConn(ok) {
    netFails = ok ? 0 : netFails + 1;
    if (connEl) connEl.hidden = ok || netFails < 2;
  }
  /** Rejects with Error(code); err.status and err.data carry the server answer. */
  function api(action, params, method, timeoutMs) {
    method = method || 'GET';
    var url = 'api.php?action=' + encodeURIComponent(action);
    var ctrl = window.AbortController ? new AbortController() : null;
    var opt = { method: method, credentials: 'same-origin', headers: {}, signal: ctrl ? ctrl.signal : undefined };
    if (method === 'GET' && params) url += '&' + new URLSearchParams(params).toString();
    opt.headers['X-CSRF-Token'] = CSRF; // also on GET: the server only marks chats read for its own dashboard
    if (method === 'POST') opt.body = new URLSearchParams(params || {});
    var t = ctrl ? setTimeout(function () { ctrl.abort(); }, timeoutMs || 15000) : 0;
    return fetch(url, opt).then(function (r) {
      clearTimeout(t);
      setConn(true);
      if (r.status === 401) { location.href = 'login.php'; throw new Error('logged_out'); }
      return r.json().catch(function () { return { ok: false, error: 'bad_response' }; }).then(function (j) {
        if (!j.ok) { var e = new Error(j.error || 'error'); e.status = r.status; e.data = j; throw e; }
        return j;
      });
    }, function () {
      clearTimeout(t);
      setConn(false);
      var e = new Error('network'); e.status = 0; throw e;
    });
  }
  window.addEventListener('online', function () { setConn(true); Heartbeat.now(); });
  window.addEventListener('offline', function () { netFails = 1; setConn(false); });

  /* ================================================================== */
  /*  UI helpers                                                         */
  /* ================================================================== */
  function el(tag, cls, text, parent) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    if (parent) parent.appendChild(e);
    return e;
  }
  var SVGNS = 'http://www.w3.org/2000/svg';
  function icon(name, parent, cls) {
    var s = document.createElementNS(SVGNS, 'svg');
    s.setAttribute('class', 'ic' + (cls ? ' ' + cls : ''));
    s.setAttribute('aria-hidden', 'true');
    var u = document.createElementNS(SVGNS, 'use');
    u.setAttribute('href', '#i-' + name);
    s.appendChild(u);
    if (parent) parent.appendChild(s);
    return s;
  }
  function btn(label, cls, iconName, parent, title) {
    var b = el('button', 'btn ' + (cls || ''), null, parent);
    b.type = 'button';
    if (iconName) icon(iconName, b);
    if (label) el('span', 'lbl', label, b);
    if (title || !label) { b.title = title || ''; b.setAttribute('aria-label', title || label); }
    return b;
  }
  function busy(b, on) { if (!b) return; b.disabled = on; b.classList.toggle('is-busy', on); }
  function timeAgo(iso) {
    if (!iso) return '—';
    var d = new Date(iso), s = (Date.now() - d) / 1000;
    if (s < 60) return 'now';
    if (s < 3600) return Math.floor(s / 60) + 'm';
    if (s < 86400) return Math.floor(s / 3600) + 'h';
    if (s < 604800) return Math.floor(s / 86400) + 'd';
    return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  }
  function clock(iso) { return new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); }
  function fullTime(iso) {
    var d = new Date(iso);
    return d.toDateString() === new Date().toDateString() ? clock(iso) : d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }) + ' ' + clock(iso);
  }
  function dayKey(iso) { return new Date(iso).toDateString(); }
  function dayLabel(iso) {
    var d = new Date(iso), today = new Date(), y = new Date(Date.now() - 864e5);
    if (d.toDateString() === today.toDateString()) return 'Today';
    if (d.toDateString() === y.toDateString()) return 'Yesterday';
    return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
  }
  function linkify(node, text) {
    var re = /\bhttps?:\/\/[^\s<>"']+/gi, i = 0, m;
    while ((m = re.exec(text))) {
      var u = m[0].replace(/[.,!?;:)\]]+$/, '');
      if (m.index > i) node.appendChild(document.createTextNode(text.slice(i, m.index)));
      var a = el('a', '', u, node);
      a.href = u; a.target = '_blank'; a.rel = 'noopener nofollow noreferrer';
      i = m.index + u.length; re.lastIndex = i;
    }
    if (i < text.length) node.appendChild(document.createTextNode(text.slice(i)));
  }
  function browserName(ua) {
    if (!ua) return '—';
    var b = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
    var o = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
    return b + (o ? ' on ' + o : '');
  }
  function tSig(c) { return c && c.transfer ? c.transfer.id + c.transfer.status : ''; }
  /* ---------- visitor panel helpers ---------- */
  function dur(sec) {
    sec = Math.round(+sec || 0);
    if (sec < 60) return sec + ' s';
    var m = Math.floor(sec / 60), h = Math.floor(m / 60);
    if (h) return h + ' h ' + (m % 60) + ' min';
    return m + ' min' + (sec % 60 ? ' ' + (sec % 60) + ' s' : '');
  }
  function ago(iso) {
    var s = (Date.now() - new Date(iso)) / 1000;
    if (s < 60) return 'just now';
    if (s < 3600) return Math.floor(s / 60) + ' min ago';
    if (s < 86400) return Math.floor(s / 3600) + ' h ago';
    return fullTime(iso);
  }
  /* Where the visitor is now: green = chat box open, yellow = on the site with the chat closed, red = left. */
  var PRES = {
    chat: ['In the chat', 'Has the chat box open right now'],
    site: ['On the website', 'On your website, chat box closed or tab in the background'],
    left: ['Left', 'Has left the website']
  };
  function presDot(i, p, lastAt, always) {
    // Red only for chats from the last day; older chats get no light, so the list stays calm.
    var show = !!PRES[p] && (always || p !== 'left' || (lastAt && Date.now() - new Date(lastAt) < 864e5));
    i.className = 'pres' + (show ? ' ' + p : '');
    i.hidden = !show;
    i.title = show ? PRES[p][1] : '';
    if (show) i.setAttribute('aria-label', PRES[p][0]); else i.removeAttribute('aria-label');
  }
  function flag(cc) {
    if (!/^[A-Z]{2}$/.test(cc || '')) return '';
    return String.fromCodePoint(0x1F1E6 + cc.charCodeAt(0) - 65, 0x1F1E6 + cc.charCodeAt(1) - 65);
  }
  function uniq(x, i, a) { return a.indexOf(x) === i; }
  function path(u) { try { var x = new URL(u); return (x.pathname + x.search) || '/'; } catch (e) { return u || ''; } }
  function short(u) { try { var x = new URL(u); return x.host.replace(/^www\./, '') + (x.pathname !== '/' ? x.pathname : ''); } catch (e) { return u; } }
  var SOURCES = [
    [/(^|\.)google\./, 'Google search'], [/(^|\.)bing\.com$/, 'Bing search'], [/duckduckgo\.com$/, 'DuckDuckGo search'],
    [/(^|\.)yahoo\./, 'Yahoo search'], [/yandex\./, 'Yandex search'], [/baidu\.com$/, 'Baidu search'], [/ecosia\.org$/, 'Ecosia search'],
    [/(^|\.)(facebook\.com|fb\.com|fb\.me)$/, 'Facebook'], [/instagram\.com$/, 'Instagram'], [/^(t\.co|x\.com|twitter\.com)$/, 'X (Twitter)'],
    [/linkedin\.com$|^lnkd\.in$/, 'LinkedIn'], [/youtube\.com$|^youtu\.be$/, 'YouTube'], [/reddit\.com$/, 'Reddit'], [/pinterest\./, 'Pinterest'],
    [/tiktok\.com$/, 'TikTok'], [/whatsapp\.com$/, 'WhatsApp'], [/(chatgpt\.com|openai\.com)$/, 'ChatGPT'], [/perplexity\.ai$/, 'Perplexity'],
    [/gemini\.google\.com$/, 'Gemini'], [/copilot\.microsoft\.com$/, 'Copilot'], [/(mail\.|outlook\.)/, 'Email']
  ];
  function sourceName(ref, utm) {
    if (utm && utm.source) return utm.source + (utm.medium ? ' (' + utm.medium + ')' : '');
    if (!ref) return 'Direct — typed the address, a bookmark or an app';
    var host = ''; try { host = new URL(ref).host.replace(/^www\./, ''); } catch (e) { return ref; }
    if (/gemini\.google\.com$/.test(host)) return 'Gemini';
    for (var i = 0; i < SOURCES.length; i++) if (SOURCES[i][0].test(host)) return SOURCES[i][1];
    return host;
  }
  function parseUA(ua) {
    ua = ua || '';
    var m, b = '', o = '', t = '';
    if ((m = ua.match(/Edg(?:A|iOS)?\/([\d]+)/))) b = 'Edge ' + m[1];
    else if ((m = ua.match(/(?:OPR|Opera)\/([\d]+)/))) b = 'Opera ' + m[1];
    else if ((m = ua.match(/SamsungBrowser\/([\d]+)/))) b = 'Samsung Internet ' + m[1];
    else if ((m = ua.match(/(?:Chrome|CriOS)\/([\d]+)/))) b = 'Chrome ' + m[1];
    else if ((m = ua.match(/(?:Firefox|FxiOS)\/([\d]+)/))) b = 'Firefox ' + m[1];
    else if ((m = ua.match(/Version\/([\d.]+).*Safari/))) b = 'Safari ' + m[1];
    else if (/Safari\//.test(ua)) b = 'Safari';
    if (/FBAN|FBAV|Instagram|Line\//.test(ua)) b += ' (in-app browser)';
    if ((m = ua.match(/(iPhone|iPad|iPod).*? OS ([\d_]+)/))) { o = 'iOS ' + m[2].replace(/_/g, '.'); t = m[1]; }
    else if ((m = ua.match(/Android ([\d.]+)/))) { o = 'Android ' + m[1]; t = /Mobile/.test(ua) ? 'Phone' : 'Tablet'; }
    else if (/Windows NT 10/.test(ua)) { o = 'Windows 10 / 11'; t = 'Computer'; }
    else if ((m = ua.match(/Windows NT ([\d.]+)/))) { o = 'Windows (NT ' + m[1] + ')'; t = 'Computer'; }
    else if ((m = ua.match(/Mac OS X ([\d_]+)/))) { o = 'macOS ' + m[1].replace(/_/g, '.'); t = 'Mac'; }
    else if (/CrOS/.test(ua)) { o = 'ChromeOS'; t = 'Chromebook'; }
    else if (/Linux/.test(ua)) { o = 'Linux'; t = 'Computer'; }
    if (/bot|crawl|spider|headless/i.test(ua)) t = 'Robot (says so itself)';
    return { browser: b || (ua ? 'Unknown' : ''), os: o, type: t };
  }
  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    var ta = el('textarea', '', null, document.body);
    ta.value = text; ta.select();
    try { document.execCommand('copy'); } finally { ta.remove(); }
    return Promise.resolve();
  }
  var ERR_TEXT = {
    network: 'Connection problem — check your internet and try again.',
    too_long: 'Message is too long (2,000 characters max).',
    forbidden: 'You do not have permission to do that.',
    not_found: 'That conversation no longer exists or you lost access to it.',
    deleted: 'This conversation was deleted by an admin.',
    server_error: 'Something went wrong on the server. Please try again.',
    bad_csrf: 'Your session expired. Reload the page.'
  };
  function errText(e) { return ERR_TEXT[e && e.message] || 'Something went wrong. Please try again.'; }

  /* ---------- toasts ---------- */
  var toastBox = $('[data-toasts]');
  function toast(msg, opts) {
    opts = typeof opts === 'string' ? { type: opts } : (opts || {});
    if (!toastBox) return;
    var t = el('div', 'toast ' + (opts.type || ''), null, toastBox);
    t.setAttribute('role', opts.type === 'error' ? 'alert' : 'status');
    el('span', 'msg', msg, t);
    var timer;
    function close() { clearTimeout(timer); t.classList.add('out'); setTimeout(function () { t.remove(); }, 200); }
    (opts.actions || (opts.action ? [opts.action] : [])).forEach(function (a) {
      var b = el('button', a.primary ? 'primary' : '', a.label, t);
      b.type = 'button';
      b.onclick = function () { if (a.keep !== true) close(); a.fn(close); };
    });
    if (opts.title) { var tt = el('strong', 'ttl', opts.title); t.insertBefore(tt, t.firstChild); t.classList.add('tcard'); }
    if (opts.timeout !== 0) timer = setTimeout(close, opts.timeout || (opts.action ? 8000 : 3500)); // 0 = stays until acted on
    return { close: close };
  }

  /* ---------- confirm dialog (native <dialog>, Promise based) ---------- */
  var modal = $('[data-modal]');
  function confirmDialog(o) {
    if (!modal || typeof modal.showModal !== 'function') {
      // Very old browser: fall back to the built-in prompt/confirm.
      if (o.typeText) return Promise.resolve(window.prompt((o.body || '') + '\n\nType ' + o.typeText + ' to confirm') === o.typeText);
      if (o.choices) { var c0 = o.choices.filter(function (c) { return !c.disabled; })[0]; return Promise.resolve(c0 && window.confirm(o.title + '\n\n' + c0.label) ? String(c0.value) : false); }
      return Promise.resolve(window.confirm(o.title + (o.body ? '\n\n' + o.body : '')));
    }
    $('[data-modal-title]', modal).textContent = o.title;
    var mi = $('[data-modal-icon]', modal); mi.textContent = ''; icon(o.icon || (o.danger ? 'trash' : 'alert'), mi);
    $('[data-modal-body]', modal).textContent = o.body || '';
    var okB = $('[data-modal-ok]', modal), typeBox = $('[data-modal-type]', modal), input = $('[data-modal-input]', modal);
    okB.textContent = o.ok || 'OK';
    okB.className = 'btn ' + (o.danger ? 'danger' : 'primary');
    modal.classList.toggle('danger', !!o.danger);
    typeBox.hidden = !o.typeText;
    input.value = '';
    // Optional list of choices (radio buttons); the promise then resolves to the chosen value, or false.
    var chBox = $('[data-modal-choices]', modal);
    $$('.choice', chBox).forEach(function (n) { n.remove(); });
    chBox.hidden = !o.choices;
    if (o.choices) {
      $('[data-modal-choices-legend]', modal).textContent = o.title;
      o.choices.forEach(function (c, i) {
        var lab = el('label', 'choice' + (c.disabled ? ' disabled' : ''), null, chBox);
        var r = el('input', '', null, lab);
        r.type = 'radio'; r.name = 'modal_choice'; r.value = String(c.value); r.disabled = !!c.disabled;
        if (c.value === o.selected || (o.selected === undefined && i === 0 && !c.disabled)) r.checked = true;
        var tx = el('span', 'choice-text', null, lab);
        el('strong', '', c.label, tx);
        if (c.hint) el('small', 'muted', c.hint, tx);
        if (c.dot) { var d = el('i', 'choice-dot ' + c.dot, null, lab); d.setAttribute('aria-hidden', 'true'); }
      });
    }
    okB.disabled = !!o.typeText;
    if (o.typeText) {
      $('[data-modal-type-label]', modal).textContent = 'Type ' + o.typeText + ' to confirm';
      input.oninput = function () { okB.disabled = input.value.trim() !== o.typeText; };
      input.onkeydown = function (e) {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        if (!okB.disabled) modal.close('ok');
      };
    }
    modal.returnValue = '';
    modal.showModal();
    var first = o.choices && ($('input:checked', chBox) || $('input:not(:disabled)', chBox));
    (o.typeText ? input : first || $('[data-modal-cancel]', modal)).focus();
    return new Promise(function (resolve) {
      modal.addEventListener('close', function onClose() {
        modal.removeEventListener('close', onClose);
        var ok = modal.returnValue === 'ok' && (!o.typeText || input.value.trim() === o.typeText);
        if (ok && o.choices) { var picked = $('input:checked', chBox); ok = picked ? picked.value : false; }
        resolve(ok);
      });
    });
  }

  /* ================================================================== */
  /*  Sound (synthesised with WebAudio — no file to download or 404)     */
  /* ================================================================== */
  var Sound = (function () {
    var ctx = null, missed = false, unlockBar = $('[data-sound-unlock]');
    var OK_KEY = 'lc_sound_ok_' + ME.id; // this browser has enabled sound before
    var TONES = {
      chime: [[660, 0, .3, 'sine'], [880, .09, .3, 'sine'], [1320, .18, .35, 'sine']],
      soft:  [[523.25, 0, .5, 'triangle'], [783.99, .14, .6, 'triangle']],
      pop:   [[920, 0, .12, 'sine'], [620, .07, .16, 'sine']]
    };
    function context() {
      if (!ctx) { try { ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { ctx = null; } }
      return ctx;
    }
    function render(tone, volume) {
      var c = context(), t = c.currentTime + .02, peak = Math.max(.0002, .35 * volume / 100);
      (TONES[tone] || TONES.chime).forEach(function (n) {
        var o = c.createOscillator(), g = c.createGain();
        o.type = n[3]; o.frequency.value = n[0];
        g.gain.setValueAtTime(.0001, t + n[1]);
        g.gain.exponentialRampToValueAtTime(peak, t + n[1] + .02);
        g.gain.exponentialRampToValueAtTime(.0001, t + n[1] + n[2]);
        o.connect(g); g.connect(c.destination);
        o.start(t + n[1]); o.stop(t + n[1] + n[2] + .05);
      });
    }
    /** Plays if the browser allows it; otherwise shows the "Enable sound" bar. */
    function play(tone, volume) {
      var c = context();
      if (!c || volume <= 0) return;
      if (c.state === 'running') return render(tone, volume);
      function blocked() { missed = true; if (unlockBar) unlockBar.hidden = false; }
      c.resume().then(function () {
        if (c.state === 'running') { store(OK_KEY, 1); render(tone, volume); } else blocked();
      }, blocked);
      setTimeout(function () { if (c.state !== 'running') blocked(); }, 300);
    }
    function hideBar() { if (unlockBar) unlockBar.hidden = true; }
    function unlock() {
      var c = context();
      if (!c) return hideBar();
      if (c.state === 'running') { store(OK_KEY, 1); return hideBar(); }
      c.resume().then(function () { if (c.state === 'running') { store(OK_KEY, 1); hideBar(); } }, function () {});
    }
    // Browsers block page audio after every page load until the user clicks or presses a key
    // on the page; a site can't make that permanent. So unlock silently on the first
    // interaction, and keep listening until it worked (some events don't count on every browser).
    var GESTURES = ['pointerdown', 'pointerup', 'touchend', 'click', 'keydown'];
    function onGesture() {
      unlock();
      var c = context();
      if (!c || c.state === 'running') GESTURES.forEach(function (ev) { document.removeEventListener(ev, onGesture, true); });
    }
    GESTURES.forEach(function (ev) { document.addEventListener(ev, onGesture, true); });
    // Coming from another page of the dashboard counts as interaction in some browsers: try now.
    if (navigator.userActivation && navigator.userActivation.hasBeenActive) unlock();
    // Ask up front only until sound has been enabled once in this browser. After that the bar
    // only appears if an alert actually arrives before the first click (see play()).
    if (PREFS.sound && unlockBar && !store(OK_KEY) && !(navigator.userActivation && navigator.userActivation.hasBeenActive)) {
      var probe = context();
      if (probe && probe.state !== 'running') unlockBar.hidden = false;
    }
    var ub = $('[data-unlock-sound]');
    if (ub) ub.onclick = function () { unlock(); play(PREFS.tone, PREFS.volume); };
    /** System notifications are on: they ring by themselves, so drop the up-front request. */
    function systemRings() { var c = context(); if (unlockBar && !(c && c.state !== 'running' && missed)) unlockBar.hidden = true; }
    return { play: play, unlock: unlock, systemRings: systemRings };
  })();

  /* ================================================================== */
  /*  Notifications                                                      */
  /*  Server alerts (heartbeat) → one tab claims each message (Web Lock + */
  /*  shared high-water mark) → delivery channels. A Web Push / mobile   */
  /*  app channel can consume the same server alerts later.              */
  /* ================================================================== */
  var Notifier = (function () {
    var KEY = 'lc_alerted_' + ME.id, FOCUS = 'lc_focus_' + ME.id, mem = null;
    // Storage can be blocked (privacy settings): fall back to memory so alerts keep working in this tab.
    function mark() { var v = store(KEY); if (v === null) return mem; v = +v || 0; return mem !== null && mem > v ? mem : v; }
    function setMark(v) { mem = v; store(KEY, v); }
    // Which conversation the agent is looking at in a focused tab (shared with the other tabs).
    function noteFocus() { if (!document.hidden && document.hasFocus()) store(FOCUS, JSON.stringify({ c: Inbox.viewing(), t: Date.now() })); }
    function focusedOn(id) {
      if (Inbox.viewing() === id && !document.hidden && document.hasFocus()) return true;
      try { var f = JSON.parse(store(FOCUS) || 'null'); return !!f && f.c === id && Date.now() - f.t < 12000; } catch (e) { return false; }
    }
    function dropFocus() { try { var f = JSON.parse(store(FOCUS) || 'null'); if (f && f.c === Inbox.viewing()) store(FOCUS, null); } catch (e) {} }
    setInterval(noteFocus, 4000);
    window.addEventListener('focus', noteFocus);
    window.addEventListener('blur', dropFocus); // stop suppressing alerts as soon as the agent looks away
    document.addEventListener('visibilitychange', function () { if (document.hidden) dropFocus(); else noteFocus(); });
    function withLock(fn) {
      if (navigator.locks && navigator.locks.request) return navigator.locks.request('lc-alerts-' + ME.id, function () { return fn(); });
      return Promise.resolve().then(fn);
    }
    var channels = {
      sound: function (list) { if (PREFS.sound) Sound.play(PREFS.tone, PREFS.volume); Ringer.started(); },
      desktop: function (list) {
        if (!PREFS.desktop || !('Notification' in window) || Notification.permission !== 'granted') return;
        if (Push.isOn()) return; // this device already gets a push notification from the server for it
        if (!document.hidden && document.hasFocus()) return; // the in-app toast covers a visible tab
        list.slice(0, 3).forEach(function (a) {
          try {
            var n = new Notification((a.visitor_name || 'Visitor #' + a.conversation_id) + ' · ' + a.project_name, {
              body: a.preview || 'New message', tag: 'lc-conv-' + a.conversation_id, renotify: true
            });
            n.onclick = function () { window.focus(); openConversation(a.conversation_id); n.close(); };
          } catch (e) {}
        });
      },
      // Phones / tablets only. Desktop browsers have no vibration hardware, so we never fake it.
      vibrate: function () { if (COARSE && PREFS.sound && navigator.vibrate) { try { navigator.vibrate([90, 60, 90]); } catch (e) {} } },
      inapp: function (list) {
        if (document.hidden) return;
        var a = list[0];
        toast('New message from ' + (a.visitor_name || 'Visitor #' + a.conversation_id) + (list.length > 1 ? ' (+' + (list.length - 1) + ' more)' : ''),
          { action: { label: 'Open', fn: function () { openConversation(a.conversation_id); } }, timeout: 6000 });
      }
    };
    function deliver(list) {
      list = list.filter(function (a) {
        if (PREFS.only_mine && a.assigned_user_id && a.assigned_user_id !== ME.id) return false;
        // Already looking at it in a visible tab: no alert needed.
        if (focusedOn(a.conversation_id)) return false;
        return true;
      });
      if (!list.length) return;
      Object.keys(channels).forEach(function (k) { try { channels[k](list); } catch (e) {} });
    }
    function handle(j) {
      var cur = mark();
      if (cur === null) { setMark(j.latest_visitor_id); return; } // first run on this device: baseline, no backlog alerts
      if (!j.alerts || !j.alerts.length) return;
      function claim() {
        return withLock(function () {
          var m = mark() || 0;
          var fresh = j.alerts.filter(function (a) { return a.message_id > m; });
          if (!fresh.length) return;
          setMark(Math.max.apply(null, fresh.map(function (a) { return a.message_id; })));
          deliver(fresh);
        });
      }
      // A visible tab (where the agent is looking) gets the first chance. A background tab waits
      // only while some other tab of this dashboard is visible; otherwise it alerts at once.
      var vis = +store('lc_vis_' + ME.id) || 0;
      if (document.hidden && Date.now() - vis < 6000) Tick.set(claim, 3000); else claim();
    }
    return { handle: handle, since: function () { var m = mark(); return m === null ? '' : m; } };
  })();

  /* Keep ringing until read: one tab (whichever holds the lock) repeats the alert sound every
     30 s while there are unread chats, for up to 10 minutes after the last new visitor message.
     Stops as soon as the chats are read. */
  var Ringer = (function () {
    var KEY = 'lc_ring_since_' + ME.id, EVERY = 30000, FOR = 10 * 60000, last = 0;
    var leader = !(navigator.locks && navigator.locks.request); // no Web Locks: each tab decides alone
    if (!leader) navigator.locks.request('lc-ring-' + ME.id, function () { leader = true; return new Promise(function () {}); });
    function started() { store(KEY, Date.now()); last = Date.now(); }
    function check(unread) {
      if (!unread) { store(KEY, null); return; }
      var since = +store(KEY) || 0, now = Date.now();
      if (!leader || !since || !PREFS.repeat || !PREFS.sound || now - since > FOR || now - since < EVERY || now - last < EVERY) return;
      last = now;
      Sound.play(PREFS.tone, PREFS.volume);
    }
    return { started: started, check: check };
  })();

  function openConversation(id) {
    if (Inbox.active()) Inbox.open(id);
    else location.href = 'inbox.php?c=' + id;
  }

  /* ---------- notification settings popover ---------- */
  var notifBtn = $('[data-notif-toggle]'), notifPop = $('[data-notif-pop]');
  var userBtn = $('[data-user-toggle]'), userPop = $('[data-user-pop]');
  function setPop(b, p, open) {
    if (!b || !p) return;
    p.hidden = !open;
    b.setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  function closePops() { setPop(notifBtn, notifPop, false); setPop(userBtn, userPop, false); }
  if (notifBtn) notifBtn.onclick = function (e) { e.stopPropagation(); var o = notifPop.hidden; closePops(); setPop(notifBtn, notifPop, o); if (o) renderPrefs(); };
  if (userBtn) userBtn.onclick = function (e) { e.stopPropagation(); var o = userPop.hidden; closePops(); setPop(userBtn, userPop, o); };
  document.addEventListener('click', function (e) {
    if (notifPop && !notifPop.hidden && !notifPop.contains(e.target)) setPop(notifBtn, notifPop, false);
    if (userPop && !userPop.hidden && !userPop.contains(e.target)) setPop(userBtn, userPop, false);
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') { if ((notifPop && !notifPop.hidden) || (userPop && !userPop.hidden)) { closePops(); (notifBtn || document.body).focus(); } } });

  function renderPrefs() {
    $$('[data-pref]').forEach(function (i) {
      var k = i.dataset.pref;
      if (i.type === 'checkbox') i.checked = !!PREFS[k]; else i.value = PREFS[k];
    });
    var vo = $('[data-vol-out]'); if (vo) vo.textContent = PREFS.volume + '%';
    var vol = $('[data-pref="volume"]'); if (vol) vol.disabled = !PREFS.sound;
    var ni = $('[data-notif-icon]');
    if (ni) { ni.textContent = ''; icon(PREFS.sound || PREFS.desktop ? 'bell' : 'bell-off', ni); }
    var ds = $('[data-desktop-state]'), ask = $('[data-ask-permission]');
    if (ds) {
      if (!('Notification' in window)) ds.textContent = 'Not supported by this browser';
      else if (Notification.permission === 'denied') ds.textContent = 'Blocked in browser settings for this site';
      else if (Notification.permission === 'default') ds.textContent = 'Needs your browser\'s permission';
      else ds.textContent = 'When this tab is in the background';
    }
    if (ask) ask.hidden = !('Notification' in window) || Notification.permission !== 'default' || !PREFS.desktop;
  }
  var prefTimer = 0, prefSaving = false;
  function savePrefs(patch) {
    Object.keys(patch).forEach(function (k) { PREFS[k] = patch[k]; });
    renderPrefs();
    clearTimeout(prefTimer);
    prefTimer = setTimeout(function () {
      prefTimer = 0;
      var body = {};
      Object.keys(PREFS).forEach(function (k) { body[k] = typeof PREFS[k] === 'boolean' ? (PREFS[k] ? 1 : 0) : PREFS[k]; });
      prefSaving = true;
      api('set_prefs', body, 'POST').then(function (j) { PREFS = j.prefs; renderPrefs(); }, function (e) { toast('Could not save notification settings. ' + errText(e), 'error'); })
        .then(function () { prefSaving = false; });
    }, 350);
  }
  $$('[data-pref]').forEach(function (i) {
    i.addEventListener(i.type === 'range' ? 'input' : 'change', function () {
      var p = {}; p[i.dataset.pref] = i.type === 'checkbox' ? i.checked : i.type === 'range' ? +i.value : i.value;
      savePrefs(p);
      if (i.dataset.pref === 'desktop' && i.checked && 'Notification' in window && Notification.permission === 'default') askPermission();
    });
  });
  var vol = $('[data-pref="volume"]');
  if (vol) vol.addEventListener('change', function () { Sound.play(PREFS.tone, PREFS.volume); });
  var testB = $('[data-test-sound]');
  if (testB) testB.onclick = function () { Sound.unlock(); Sound.play(PREFS.tone, Math.max(PREFS.volume, 5)); };
  function askPermission() {
    try { var r = Notification.requestPermission(renderPrefs); if (r && r.then) r.then(renderPrefs, renderPrefs); } catch (e) {}
  }
  var askB = $('[data-ask-permission]');
  if (askB) askB.onclick = askPermission;
  renderPrefs();

  /* ================================================================== */
  /*  Push notifications: lock screen and closed app.                    */
  /*  iPhone: only in the Home Screen app (iOS 16.4+). Also Android and  */
  /*  desktop browsers. Server side: includes/push.php.                  */
  /* ================================================================== */
  var Push = (function () {
    var UA = navigator.userAgent || '';
    var IOS = /iPad|iPhone|iPod/.test(UA) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    var STANDALONE = navigator.standalone === true || !!(window.matchMedia && matchMedia('(display-mode: standalone)').matches);
    var SUPPORTED = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && window.isSecureContext !== false;
    var LATER = 'lc_push_later_' + ME.id;
    var card = $('[data-push-card]'), row = $('[data-push-row]'), stateEl = $('[data-push-state]');
    var reg = null, sub = null, key = null, busyNow = false, readyP = null;
    // unsupported | install (iPhone, open in Safari) | reinstall (Home Screen app without push) | denied | off | on | error
    var state = 'loading';

    function b64ToBytes(s) {
      s = String(s).replace(/-/g, '+').replace(/_/g, '/');
      while (s.length % 4) s += '=';
      var r = atob(s), a = new Uint8Array(r.length);
      for (var i = 0; i < r.length; i++) a[i] = r.charCodeAt(i);
      return a;
    }
    function bytesToB64(buf) {
      var a = new Uint8Array(buf), s = '';
      for (var i = 0; i < a.length; i++) s += String.fromCharCode(a[i]);
      return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    }
    /** Was this subscription made with the server's current key? */
    function sameKey(s) {
      try { var k = s.options && s.options.applicationServerKey; return !k || bytesToB64(k) === key; } catch (e) { return true; }
    }
    function setBadge(n) {
      try {
        if (typeof n !== 'number' || !navigator.setAppBadge) return;
        (n > 0 ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(function () {});
      } catch (e) {}
    }
    function save(s) {
      var j = s.toJSON();
      return api('push_subscribe', { endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth }, 'POST')
        .then(function (r) { sub = s; setBadge(r.badge); });
    }
    /** Give up on a push service that never answers, instead of "Checking…" forever. */
    function limit(p, ms) {
      return Promise.race([p, new Promise(function (res, rej) { setTimeout(function () { rej(new Error('The push service did not answer. Check the connection and try again.')); }, ms); })]);
    }
    function subscribe() {
      return limit(reg.pushManager.getSubscription().then(function (old) {
        if (old && !sameKey(old)) return old.unsubscribe().then(function () { return null; });
        return old;
      }).then(function (old) {
        return old || reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) });
      }), 20000).then(save);
    }
    function ready() {
      if (!readyP) {
        readyP = Promise.all([
          navigator.serviceWorker.register('sw.js', { scope: './' }).then(function () { return navigator.serviceWorker.ready; }),
          api('push_key')
        ]).then(function (r) { reg = r[0]; key = r[1].key; });
        readyP.catch(function () { readyP = null; });
      }
      return readyP;
    }

    var TEXT = {
      loading: 'Checking…',
      install: 'Add this site to your Home Screen first: tap Share, then “Add to Home Screen”, and open the app from there.',
      reinstall: 'Needs iOS 16.4 or newer. If your iPhone is up to date, delete this Home Screen icon and add it again from Safari.',
      unsupported: 'This browser can’t show notifications while the dashboard is closed.',
      denied: IOS ? 'Blocked. Allow them in iPhone Settings → Notifications → this app.' : 'Blocked in this browser’s settings for this site.',
      off: 'Off on this device. Turn on to be alerted even when the app is closed or the screen is locked.',
      on: 'On for this device ✓ — even when the app is closed or the screen is locked.',
      error: 'The server can’t send notifications yet (it needs PHP’s OpenSSL and cURL extensions).'
    };
    function render() {
      if (row) {
        row.hidden = state === 'unsupported';
        if (stateEl) stateEl.textContent = TEXT[state] || '';
        var on = $('[data-push-on]', row), test = $('[data-push-test]', row), off = $('[data-push-off]', row);
        if (on) { on.hidden = state !== 'off'; on.disabled = busyNow; }
        if (test) test.hidden = state !== 'on';
        if (off) off.hidden = state !== 'on';
      }
      if (card) {
        var later = +store(LATER) || 0;
        var show = (state === 'off' || (state === 'install' && COARSE) || state === 'reinstall') && Date.now() - later > 3 * 864e5;
        card.hidden = !show;
        var b = $('[data-push-on]', card);
        if (b) { b.hidden = state !== 'off'; b.disabled = busyNow; }
        var t = $('[data-push-card-title]', card), d = $('[data-push-card-body]', card);
        if (state === 'install') { t.textContent = 'Install the app to get notifications'; d.textContent = 'Tap Share ⬆︎, then “Add to Home Screen”. Open the app from your Home Screen and turn on notifications.'; }
        else if (state === 'reinstall') { t.textContent = 'Notifications need a quick re-install'; d.textContent = TEXT.reinstall; }
        else { t.textContent = 'Get notified of new chats'; d.textContent = 'Your ' + (IOS ? 'iPhone' : COARSE ? 'phone' : 'computer') + ' alerts you for every new visitor message, even when the app is closed or the screen is locked.'; }
      }
    }

    function enable() {
      if (busyNow) return;
      busyNow = true; render();
      // Ask first, straight from the tap: iPhone only shows the permission prompt for a user action.
      var perm = Notification.permission === 'granted' ? Promise.resolve('granted') : new Promise(function (res) {
        try { var r = Notification.requestPermission(res); if (r && r.then) r.then(res, function () { res('default'); }); } catch (e) { res('default'); }
      });
      perm.then(function (p) {
        if (p !== 'granted') { var e = new Error('permission'); e.perm = p; throw e; }
        return limit(ready(), 20000).then(subscribe);
      }).then(function () {
        state = 'on'; store(LATER, null); Sound.systemRings();
        toast('Notifications are on for this device.', 'success');
        renderPrefs();
      }, function (e) {
        if (e && e.message === 'permission') {
          state = Notification.permission === 'denied' ? 'denied' : 'off';
          if (state === 'denied') toast(TEXT.denied, 'error');
        } else if (e && e.message === 'push_unavailable') {
          state = 'error'; toast(TEXT.error, 'error');
        } else {
          toast('Could not turn on notifications. ' + (e && e.status !== undefined ? errText(e) : (e && e.message) || ''), 'error');
        }
      }).then(function () { busyNow = false; render(); });
    }
    function disable() {
      var s = sub;
      state = 'off'; sub = null; render();
      if (!s) return;
      api('push_unsubscribe', { endpoint: s.endpoint }, 'POST').catch(function () {});
      s.unsubscribe().catch(function () {});
      toast('Notifications are off for this device.');
    }
    function test() {
      if (!sub) return;
      var b = $('[data-push-test]');
      busy(b, true);
      api('push_test', { endpoint: sub.endpoint }, 'POST').then(function (j) {
        if (j.sent) toast(IOS || COARSE ? 'Test sent. Lock your phone: it should ring in a few seconds.' : 'Test notification sent.', 'success');
        else toast('The push service refused it: ' + ((j.errors || [])[0] || 'unknown error'), 'error');
      }, function (e) { toast('Could not send a test. ' + errText(e), 'error'); }).then(function () { busy(b, false); });
    }

    function init() {
      if (!SUPPORTED) {
        state = IOS ? (STANDALONE ? 'reinstall' : 'install') : 'unsupported';
        return render();
      }
      // A tapped notification while the dashboard is open: show that chat.
      navigator.serviceWorker.addEventListener('message', function (e) {
        var d = e.data || {};
        if (d.type !== 'lc-open') return;
        if (d.conversation_id) openConversation(d.conversation_id); else if (d.url) location.href = d.url;
      });
      render();
      limit(ready(), 20000).then(function () { return reg.pushManager.getSubscription(); }).then(function (s) {
        if (Notification.permission === 'denied') { state = 'denied'; return; }
        if (Notification.permission !== 'granted') { state = 'off'; return; }
        // Permission given earlier: (re)register this device with the server on every open,
        // so it follows whoever is logged in and survives key or browser changes.
        return (s && sameKey(s) ? save(s) : subscribe()).then(function () { state = 'on'; Sound.systemRings(); }, function () { state = 'off'; });
      }).catch(function (e) {
        state = e && e.message === 'push_unavailable' ? 'error' : 'off';
      }).then(render);
    }

    $$('[data-push-on]').forEach(function (b) { b.onclick = enable; });
    $$('[data-push-off]').forEach(function (b) { b.onclick = disable; });
    $$('[data-push-test]').forEach(function (b) { b.onclick = test; });
    $$('[data-push-later]').forEach(function (b) { b.onclick = function () { store(LATER, Date.now()); render(); }; });
    // Log out: this device stops getting the account's notifications (server side, see logout.php).
    $$('form[action="logout.php"]').forEach(function (f) {
      f.addEventListener('submit', function () {
        if (!sub) return;
        var i = f.querySelector('input[name="push_endpoint"]') || el('input', null, null, f);
        i.type = 'hidden'; i.name = 'push_endpoint'; i.value = sub.endpoint;
      });
    });
    init();
    return { isOn: function () { return state === 'on'; }, badge: setBadge };
  })();

  /* ---------- online / away ---------- */
  var awayBtn = $('[data-away-toggle]');
  function renderAway(away) {
    if (!awayBtn) return;
    awayBtn.classList.toggle('is-away', away);
    awayBtn.classList.toggle('is-online', !away);
    awayBtn.setAttribute('aria-pressed', away ? 'true' : 'false');
    $('.label', awayBtn).textContent = away ? 'Away' : 'Online';
    awayBtn.title = (away ? 'You are away for your team' : 'You are online for your team — click to go away') + '. What visitors see is set per project under Availability.';
  }
  if (awayBtn) awayBtn.onclick = function () {
    var away = !awayBtn.classList.contains('is-away');
    renderAway(away);
    api('set_away', { away: away ? 1 : 0 }, 'POST').then(function () { toast(away ? 'You are now away' : 'You are now online'); },
      function (e) { renderAway(!away); toast('Could not change status. ' + errText(e), 'error'); });
  };

  /* ================================================================== */
  /*  Heartbeat: presence, badges, title, alerts (one loop per tab)      */
  /* ================================================================== */
  /* ================================================================== */
  /*  Chat handovers: "Sam wants to hand you a chat" → Accept / Decline  */
  /* ================================================================== */
  var Transfers = (function () {
    var cards = {}, seenUpdates = {};
    function goTo(cid) { if (Inbox.active()) Inbox.open(cid); else location.href = 'inbox.php?c=' + cid; }
    function answer(t, accept, close) {
      return api('transfer_answer', { id: t.id, accept: accept ? 1 : 0 }, 'POST').then(function () {
        close();
        toast(accept ? (t.kind === 'offer' ? 'The chat with ' + t.visitor + ' is now yours' : 'You handed the chat to ' + t.to) : 'Declined');
        Inbox.refresh(t.conversation_id);
        if (accept && t.kind === 'offer') goTo(t.conversation_id);
      }, function (e) {
        close();
        toast(e.message === 'stale' || e.message === 'not_pending' ? 'This handover is no longer valid — the chat changed hands or was withdrawn.' : 'Could not answer. ' + errText(e), 'error');
        Inbox.refresh(t.conversation_id);
      });
    }
    function show(t) {
      var title = t.kind === 'offer' ? 'Chat assigned to you' : 'Handover request';
      var msg = t.kind === 'offer'
        ? t.by + ' wants to hand you the chat with ' + t.visitor + ' (' + t.project + '). It stays with ' + (t.from || 'the team') + ' until you accept.'
        : t.by + ' asks for your chat with ' + t.visitor + ' (' + t.project + ').';
      if (t.note) msg += ' “' + t.note + '”';
      cards[t.id] = toast(msg, { title: title, timeout: 0, actions: [
        { label: t.kind === 'offer' ? 'Accept' : 'Hand over', primary: true, keep: true, fn: function (close) { answer(t, true, close); } },
        { label: 'Decline', keep: true, fn: function (close) { answer(t, false, close); } },
        { label: 'View', keep: true, fn: function () { goTo(t.conversation_id); } }
      ] });
      if (PREFS.sound) Sound.play(PREFS.tone, PREFS.volume);
      if (window.Notification && Notification.permission === 'granted' && document.hidden && !Push.isOn()) {
        try { new Notification(title, { body: msg, tag: 'transfer-' + t.id }); } catch (e) {}
      }
    }
    function handle(j) {
      var live = {};
      (j.transfers || []).forEach(function (t) { live[t.id] = 1; if (!cards[t.id]) show(t); });
      Object.keys(cards).forEach(function (id) { if (!live[id]) { cards[id].close(); delete cards[id]; } }); // answered elsewhere
      (j.transfer_updates || []).forEach(function (t) {
        var k = 'lc_tu_' + t.id;
        if (seenUpdates[k] || store(k)) return;
        seenUpdates[k] = 1; store(k, '1');
        var ok = t.status === 'accepted', who = t.decided_by || (t.kind === 'offer' ? t.to : t.from) || 'Your colleague';
        toast(t.kind === 'offer'
          ? who + (ok ? ' accepted the chat with ' + t.visitor + '.' : ' declined the chat with ' + t.visitor + '. It stays with you.')
          : who + (ok ? ' handed you the chat with ' + t.visitor + '.' : ' declined your request for the chat with ' + t.visitor + '.'),
          { type: ok ? '' : 'error', timeout: 8000, action: ok && t.kind === 'request' ? { label: 'Open', fn: function () { goTo(t.conversation_id); } } : null });
        Inbox.refresh(t.conversation_id);
      });
    }
    return { handle: handle };
  })();

  var Heartbeat = (function () {
    var timer = 0, inflight = false, again = false, typingUntil = 0, viewing = 0, last = null, nowTimer = 0, expired = false;
    function run() {
      Tick.clear(timer);
      if (inflight) { again = true; return; }
      inflight = true;
      if (!document.hidden) store('lc_vis_' + ME.id, Date.now()); // a visible tab exists (see Notifier.handle)
      var p = { since: Notifier.since() };
      // Only a tab with a conversation open reports presence (per conversation, so other tabs
      // never make you "leave"); typing only counts while the tab is visible.
      if (viewing) { p.viewing = viewing; p.typing = !document.hidden && Date.now() < typingUntil ? 1 : 0; }
      api('heartbeat', p, 'POST').then(function (j) {
        $$('[data-badge-project]').forEach(function (b) {
          var n = j.projects[b.dataset.badgeProject] || 0;
          if (b.textContent !== String(n)) b.textContent = n;
          b.hidden = !n;
        });
        $$('[data-badge-total]').forEach(function (b) { b.textContent = j.unread_chats; b.hidden = !j.unread_chats; });
        document.title = (j.unread_chats ? '(' + j.unread_chats + ') ' : '') + BASE_TITLE;
        Push.badge(j.unread_chats); // red number on the Home Screen icon
        renderAway(j.is_away);
        if (j.prefs && (!notifPop || notifPop.hidden) && !prefTimer && !prefSaving) { PREFS = j.prefs; renderPrefs(); }
        Notifier.handle(j);
        Transfers.handle(j);
        Ringer.check(j.unread_chats);
        Inbox.onHeartbeat(j, last);
        last = j;
      }).catch(function (e) {
        if (e && (e.status === 401 || e.message === 'bad_csrf') && !expired) {
          expired = true; // alerts can't work any more: say so instead of failing silently
          toast('Your session has ended. Reload to keep receiving messages.', { type: 'error', timeout: 0, action: { label: 'Reload', fn: function () { location.reload(); } } });
        }
      }).then(function () {
        inflight = false;
        if (again) { again = false; return run(); }
        timer = Tick.set(run, document.hidden ? 8000 : 3500); // phones and closed tabs are reached by push
      });
    }
    function now() { clearTimeout(nowTimer); nowTimer = setTimeout(run, 150); }
    document.addEventListener('visibilitychange', function () { if (!document.hidden) now(); });
    window.addEventListener('pagehide', function () {
      if (viewing && navigator.sendBeacon) {
        var f = new FormData(); f.append('_csrf', CSRF); f.append('conversation_id', viewing);
        navigator.sendBeacon('api.php?action=leave', f);
      }
    });
    return {
      start: run, now: now,
      setViewing: function (id) {
        if (id === viewing) return;
        if (viewing) api('leave', { conversation_id: viewing }, 'POST').catch(function () {}); // explicit "left" for the old one
        viewing = id; typingUntil = 0; now();
      },
      typing: function () { var first = Date.now() > typingUntil; typingUntil = Date.now() + 5000; if (first) now(); },
      stopTyping: function () { typingUntil = 0; }
    };
  })();

  /* ================================================================== */
  /*  Small page behaviours                                              */
  /* ================================================================== */
  $$('form[data-confirm]').forEach(function (f) {
    f.addEventListener('submit', function (e) {
      if (f.dataset.confirmed) return;
      e.preventDefault();
      var typeText = f.dataset.typeConfirm || '';
      confirmDialog({ title: f.dataset.confirm, body: f.dataset.confirmBody || '', typeText: typeText, ok: f.dataset.confirmOk || 'Continue', danger: f.hasAttribute('data-danger') }).then(function (ok) {
        if (!ok) return;
        if (typeText && f.elements.confirm_name) f.elements.confirm_name.value = typeText; // typed correctly in the dialog
        f.dataset.confirmed = '1'; f.submit();
      });
    });
  });
  $$('[data-copy]').forEach(function (b) {
    b.onclick = function () {
      var src = $(b.dataset.copy);
      copyText(src.textContent).then(function () { toast('Copied to clipboard'); }, function () { toast('Copy failed — select the text and copy it manually', 'error'); });
    };
  });
  $$('[data-time]').forEach(function (n) { if (n.dataset.time) { n.textContent = timeAgo(n.dataset.time); n.title = fullTime(n.dataset.time); } });
  $$('[data-fulltime]').forEach(function (n) { if (n.dataset.fulltime) n.textContent = fullTime(n.dataset.fulltime); });

  var sideBtn = $('[data-toggle-sidebar]'), scrim = $('[data-scrim]');
  function setSidebar(open) {
    document.body.classList.toggle('sidebar-open', open);
    if (sideBtn) { sideBtn.setAttribute('aria-expanded', open ? 'true' : 'false'); sideBtn.setAttribute('aria-label', open ? 'Close menu' : 'Open menu'); }
    if (scrim) scrim.hidden = !open;
  }
  if (sideBtn) sideBtn.onclick = function () { setSidebar(!document.body.classList.contains('sidebar-open')); };
  if (scrim) scrim.onclick = function () { setSidebar(false); };
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && document.body.classList.contains('sidebar-open')) setSidebar(false); });
  $$('[data-collapse]').forEach(function (h) {
    h.tabIndex = 0; h.setAttribute('role', 'button');
    var toggle = function () { h.parentNode.classList.toggle('collapsed'); h.setAttribute('aria-expanded', h.parentNode.classList.contains('collapsed') ? 'false' : 'true'); };
    h.onclick = toggle;
    h.onkeydown = function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } };
  });

  // colour picker <-> hex text
  $$('input[type=color][data-color-for]').forEach(function (picker) {
    var txt = document.getElementById(picker.dataset.colorFor);
    if (!txt) return;
    picker.addEventListener('input', function () { txt.value = picker.value.toUpperCase(); txt.dispatchEvent(new Event('input', { bubbles: true })); });
    txt.addEventListener('input', function () { if (/^#[0-9a-f]{6}$/i.test(txt.value)) picker.value = txt.value; });
  });
  $$('[data-clear]').forEach(function (b) {
    b.onclick = function () { var t = document.getElementById(b.dataset.clear); t.value = ''; t.dispatchEvent(new Event('input', { bubbles: true })); };
  });
  // Picture fields (project page): upload, thumbnail, remove.
  $$('[data-image-field]').forEach(function (box) {
    var url = $('input[type=url]', box), file = $('input[type=file]', box), thumb = $('.image-thumb', box),
      rm = $('[data-clear]', box), msg = $('.upload-msg', box);
    function show() {
      var v = url.value.trim();
      thumb.textContent = '';
      if (/^https?:\/\//i.test(v)) { var im = document.createElement('img'); im.src = v; im.alt = ''; thumb.appendChild(im); }
      rm.hidden = !v;
    }
    url.addEventListener('input', show);
    file.addEventListener('change', function () {
      var f = file.files && file.files[0];
      if (!f) return;
      if (f.size > 5 * 1024 * 1024) { msg.textContent = 'That picture is over 5 MB. Choose a smaller one.'; file.value = ''; return; }
      msg.textContent = 'Uploading…';
      var fd = new FormData(); fd.append('image', f);
      fetch('api.php?action=upload_image', { method: 'POST', body: fd, credentials: 'same-origin', headers: { 'X-CSRF-Token': CSRF } })
        .then(function (r) { return r.json().catch(function () { return { ok: false, error: r.status === 413 ? 'too_large' : 'failed' }; }); })
        .then(function (j) {
          file.value = '';
          if (!j.ok) {
            msg.textContent = j.error === 'too_large' ? 'That picture is too large. Use one under 5 MB.' : j.error === 'not_an_image' ? 'Use a PNG, JPG, WebP or GIF picture.' : 'Upload failed. Try again.';
            return;
          }
          url.value = j.url;
          url.dispatchEvent(new Event('input', { bubbles: true }));
          msg.textContent = 'Uploaded. Save changes to use it on your website.';
        })
        .catch(function () { file.value = ''; msg.textContent = 'Upload failed. Check your connection and try again.'; });
    });
  });
  // Working hours editor (project page) -> hidden field "mon 09:00-17:00,tue ...".
  $$('[data-hours-for]').forEach(function (grid) {
    var out = document.getElementById(grid.dataset.hoursFor);
    function sync() {
      var parts = [];
      $$('.hours-row', grid).forEach(function (r) {
        var on = $('[data-h="on"]', r).checked, f = $('[data-h="from"]', r), t = $('[data-h="to"]', r);
        r.classList.toggle('off', !on); f.disabled = t.disabled = !on;
        if (on && f.value && t.value && f.value !== t.value) parts.push(r.dataset.day + ' ' + f.value + '-' + (t.value === '23:59' ? '24:00' : t.value));
      });
      out.value = parts.join(',');
    }
    grid.addEventListener('input', sync);
    grid.addEventListener('change', sync);
    var cp = $('[data-hours-copy]', grid);
    if (cp) cp.onclick = function () {
      var rows = $$('.hours-row', grid), m = rows[0];
      rows.slice(1, 5).forEach(function (r) {
        $('[data-h="on"]', r).checked = $('[data-h="on"]', m).checked;
        $('[data-h="from"]', r).value = $('[data-h="from"]', m).value;
        $('[data-h="to"]', r).value = $('[data-h="to"]', m).value;
      });
      sync();
      toast('Monday’s hours copied to Tuesday – Friday');
    };
  });
  $$('[data-tz-mine]').forEach(function (b) {
    var tz = ''; try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) {}
    var sel = document.getElementById(b.dataset.tzMine);
    if (!tz || !sel || !$$('option', sel).some(function (o) { return o.value === tz; })) { b.hidden = true; return; }
    b.textContent = 'Use my time zone (' + tz + ')';
    b.onclick = function () { sel.value = tz; sel.dispatchEvent(new Event('change', { bubbles: true })); };
  });
  // Availability: show the working-hours fields only when they apply.
  var availSel = document.getElementById('f_availability');
  if (availSel) {
    var showHours = function () {
      ['f_hours', 'f_hours_tz'].forEach(function (id) {
        var f = document.getElementById(id); if (f) f.closest('.field').hidden = availSel.value !== 'hours';
      });
    };
    availSel.addEventListener('change', showHours); showHours();
  }
  $$('[data-app-var]').forEach(function (i) {
    i.addEventListener('input', function () { if (/^#[0-9a-f]{6}$/i.test(i.value)) document.documentElement.style.setProperty(i.dataset.appVar, i.value); });
  });
  var roleSel = $('[data-role-select]'), roleProj = $('[data-role-projects]');
  if (roleSel && roleProj) {
    var syncRole = function () { roleProj.hidden = roleSel.value === 'admin'; };
    roleSel.onchange = syncRole; syncRole();
  }

  /* ================================================================== */
  /*  Project page: live preview                                         */
  /* ================================================================== */
  var frame = $('#previewFrame');
  if (frame && window.LC_PROJECT) initProjectPage(window.LC_PROJECT);

  function initProjectPage(P) {
    var previewOnline = true, ready = false, pend = 0;
    var form = $('#projectForm');
    frame.srcdoc =
      '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>' +
      'body{margin:0;font-family:system-ui,sans-serif;background:#F4F3F8;color:#999}.n{height:56px;background:#fff;border-bottom:1px solid #e7e5ee}' +
      '.c{max-width:520px;margin:28px auto;padding:0 20px}.l{height:14px;background:#E4E1EC;border-radius:7px;margin:12px 0}.h{height:28px;width:60%;background:#D9D5E4}' +
      '</style></head><body><div class="n"></div><div class="c"><div class="l h"></div><div class="l"></div><div class="l" style="width:85%"></div>' +
      '<div class="l" style="width:70%"></div><div class="l" style="width:90%"></div></div>' +
      '<script src="' + new URL(P.widgetUrl, location.href).href + '" data-preview data-key="preview"><\/script></body></html>';

    function collect() {
      var c = {};
      Object.keys(P.defaults).forEach(function (k) { c[k] = P.defaults[k]; });
      $$('[data-w]', form).forEach(function (i) { c[i.dataset.w] = i.type === 'number' ? (parseInt(i.value, 10) || 0) : i.value; });
      ['brand_color', 'text_on_brand', 'panel_bg', 'panel_text', 'agent_bubble_bg', 'agent_bubble_text', 'online_color', 'away_color', 'badge_color'].forEach(function (k) {
        if (!/^#[0-9a-f]{6}$/i.test(c[k])) c[k] = P.defaults[k];
      });
      ['accent_color', 'avatar_bg', 'avatar_color'].forEach(function (k) { if (c[k] && !/^#[0-9a-f]{6}$/i.test(c[k])) c[k] = ''; });
      ['logo_url', 'launcher_image'].forEach(function (k) { if (c[k] && !/^https?:\/\//i.test(c[k])) c[k] = ''; });
      c.online = previewOnline;
      return c;
    }
    function push() {
      clearTimeout(pend);
      pend = setTimeout(function () { if (ready && frame.contentWindow) frame.contentWindow.postMessage({ type: 'lcw-preview', config: collect() }, '*'); }, 40);
    }
    window.addEventListener('message', function (e) {
      if (e.source === frame.contentWindow && e.data && e.data.type === 'lcw-ready') { ready = true; push(); }
    });
    form.addEventListener('input', push);
    form.addEventListener('change', push);
    $$('[data-preview-online]').forEach(function (b) {
      b.onclick = function () {
        previewOnline = b.dataset.previewOnline === '1';
        $$('[data-preview-online]').forEach(function (x) { x.classList.toggle('on', x === b); });
        push();
      };
    });
    function setField(k, v) {
      var i = document.getElementById('f_' + k);
      if (!i) return;
      i.value = v;
      var pick = $('input[type=color][data-color-for="f_' + k + '"]');
      if (pick && /^#[0-9a-f]{6}$/i.test(v)) pick.value = v;
      if (i.type === 'url') i.dispatchEvent(new Event('input', { bubbles: true }));
    }
    var PRESETS = {
      purple: { brand_color: '#6A36AE', accent_color: '#B44FD1', text_on_brand: '#FFFFFF', panel_bg: '#FFFFFF', panel_text: '#1F1B2D', agent_bubble_bg: '#F1EEF7', agent_bubble_text: '#1F1B2D', online_color: '#7CB342' },
      ocean:  { brand_color: '#1D4ED8', accent_color: '#06B6D4', text_on_brand: '#FFFFFF', panel_bg: '#FFFFFF', panel_text: '#0F172A', agent_bubble_bg: '#EEF4FF', agent_bubble_text: '#0F172A', online_color: '#22C55E' },
      forest: { brand_color: '#15803D', accent_color: '#7CB342', text_on_brand: '#FFFFFF', panel_bg: '#FFFFFF', panel_text: '#14231A', agent_bubble_bg: '#EEF7EF', agent_bubble_text: '#14231A', online_color: '#22C55E' },
      sunset: { brand_color: '#EA580C', accent_color: '#DB2777', text_on_brand: '#FFFFFF', panel_bg: '#FFFFFF', panel_text: '#26150F', agent_bubble_bg: '#FFF1EA', agent_bubble_text: '#26150F', online_color: '#22C55E' },
      mono:   { brand_color: '#111827', accent_color: '', text_on_brand: '#FFFFFF', panel_bg: '#FFFFFF', panel_text: '#111827', agent_bubble_bg: '#F3F4F6', agent_bubble_text: '#111827', online_color: '#22C55E' },
      dark:   { brand_color: '#7C3AED', accent_color: '#C026D3', text_on_brand: '#FFFFFF', panel_bg: '#16121F', panel_text: '#EDE9F6', agent_bubble_bg: '#2A2338', agent_bubble_text: '#EDE9F6', online_color: '#84CC16' }
    };
    $$('[data-preset]').forEach(function (b) {
      b.setAttribute('aria-label', 'Preset ' + b.dataset.preset);
      b.title = b.dataset.preset;
      b.onclick = function () { var p = PRESETS[b.dataset.preset]; Object.keys(p).forEach(function (k) { setField(k, p[k]); }); push(); };
    });
    var copyBtn = $('#copyBtn');
    if (copyBtn) copyBtn.onclick = function () {
      var id = +$('#copyFrom').value, src = P.others.filter(function (o) { return o.id === id; })[0];
      if (!src) return;
      Object.keys(src.settings).forEach(function (k) { setField(k, src.settings[k]); });
      push();
      toast('Design copied from ' + src.name + ' — review and save.');
    };
  }

  /* ================================================================== */
  /*  Inbox                                                              */
  /* ================================================================== */
  var inboxRoot = $('[data-inbox]');
  var Inbox = inboxRoot ? initInbox(inboxRoot) : {
    active: function () { return false; }, open: function () {}, viewing: function () { return 0; }, onHeartbeat: function () {}, refresh: function () {}
  };
  Heartbeat.start();

  function initInbox(root) {
    var S = {
      project: +root.dataset.project || 0, status: 'open', q: '', limit: 30,
      conv: 0, conv0: +root.dataset.conversation || 0, data: null,
      lastId: 0, lastEvent: 0, oldestId: 0, moreBefore: false,
      items: [], ids: {}, pending: {},
      listTimer: 0, msgTimer: 0, listBusy: false, msgBusy: false, listLoaded: false, gen: 0
    };
    var listBox = $('[data-conv-items]', root), moreBtn = $('[data-more]', root), view = $('[data-conv-view]', root);
    var projSel = $('[data-filter-project]', root), search = $('[data-search]', root);
    var rows = {};     // conversation id -> row element
    var lastUnread = {}; // conversation id -> unread count (for the flash effect)
    var V = {};
    var TZ = (function () { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch (e) { return 'UTC'; } })();

    /* ---------- select several conversations: export, Trash, restore, delete forever ---------- */
    var Sel = { on: false, ids: {}, anchor: 0 };
    var selBtn = $('[data-select-mode]', root), bar = $('[data-bulk-bar]', root), allBox = $('[data-select-all]', root);
    var countEl = $('[data-bulk-count]', root), emptyBtn = $('[data-empty-trash]', root);
    function bulkBtn(k) { return $('[data-bulk="' + k + '"]', root); }
    function selIds() { return Object.keys(Sel.ids).filter(function (id) { return rows[id]; }).map(Number); }
    function paintRow(row) {
      var on = !!Sel.ids[row.dataset.id];
      row.classList.toggle('picked', Sel.on && on);
      if (Sel.on) { row.setAttribute('role', 'checkbox'); row.setAttribute('aria-checked', on ? 'true' : 'false'); }
      else { row.removeAttribute('role'); row.removeAttribute('aria-checked'); }
    }
    function setSelecting(on) {
      Sel.on = on; Sel.ids = {}; Sel.anchor = 0;
      root.classList.toggle('selecting', on);
      bar.hidden = !on;
      selBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
      selBtn.classList.toggle('on', on);
      Object.keys(rows).forEach(function (k) { paintRow(rows[k]); });
      refreshBar();
      if (on) allBox.focus(); else selBtn.focus();
    }
    function setLabel(b, text) { if (b) { $('span', b).textContent = text; } }
    function refreshBar() {
      var trash = S.status === 'trash';
      if (emptyBtn) { emptyBtn.hidden = !trash; emptyBtn.disabled = trash && S.listLoaded && !Object.keys(rows).length; }
      if (!Sel.on) return;
      var ids = selIds(), n = ids.length, total = Object.keys(rows).length;
      countEl.textContent = n ? n + ' selected' : 'Select all';
      allBox.checked = n > 0 && n === total;
      allBox.indeterminate = n > 0 && n < total;
      allBox.disabled = !total;
      allBox.setAttribute('aria-label', n === total && n ? 'Clear selection' : 'Select all ' + total + ' conversations shown');
      var ex = bulkBtn('export'), tr = bulkBtn('trash'), rs = bulkBtn('restore'), pg = bulkBtn('purge');
      ex.disabled = !n; setLabel(ex, n ? 'Export ' + n : 'Export');
      if (tr) { tr.hidden = trash; tr.disabled = !n; setLabel(tr, n ? 'Move ' + n + ' to Trash' : 'Move to Trash'); }
      if (rs) { rs.hidden = !trash; rs.disabled = !n; setLabel(rs, n ? 'Restore ' + n : 'Restore'); }
      if (pg) { pg.hidden = !trash; pg.disabled = !n; setLabel(pg, n ? 'Delete ' + n + ' forever' : 'Delete forever'); }
    }
    function pick(row, e) {
      var id = +row.dataset.id;
      if (e && e.shiftKey && Sel.anchor && rows[Sel.anchor]) {
        // Shift-click: everything between the last clicked row and this one.
        var list = $$('.conv-item', listBox), a = list.indexOf(rows[Sel.anchor]), b = list.indexOf(row), on = !Sel.ids[id];
        list.slice(Math.min(a, b), Math.max(a, b) + 1).forEach(function (r) { if (on) Sel.ids[r.dataset.id] = 1; else delete Sel.ids[r.dataset.id]; paintRow(r); });
      } else {
        if (Sel.ids[id]) delete Sel.ids[id]; else Sel.ids[id] = 1;
        paintRow(row);
      }
      Sel.anchor = id;
      refreshBar();
    }
    selBtn.onclick = function () { setSelecting(!Sel.on); };
    $('[data-bulk-cancel]', root).onclick = function () { setSelecting(false); };
    allBox.onchange = function () {
      var all = allBox.checked;
      Sel.ids = {};
      if (all) Object.keys(rows).forEach(function (k) { Sel.ids[k] = 1; });
      Object.keys(rows).forEach(function (k) { paintRow(rows[k]); });
      refreshBar();
    };
    root.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && Sel.on && !(modal && modal.open)) { e.preventDefault(); setSelecting(false); }
    });
    function afterBulk(ids) {
      ids.forEach(function (id) { if (rows[id]) { rows[id].remove(); delete rows[id]; } delete Sel.ids[id]; });
      if (ids.indexOf(S.conv) >= 0) closeView();
      refreshBar();
      loadList();
    }
    function bulk(op, ids, b) {
      busy(b, true);
      return api('bulk', { op: op, ids: ids.join(','), confirm: op === 'purge' ? 'DELETE' : '' }, 'POST').then(function (j) {
        afterBulk(ids);
        return j;
      }, function (e) { toast('Could not update the conversations. ' + errText(e), 'error'); loadList(); throw e; })
        .then(function (j) { busy(b, false); return j; }, function () { busy(b, false); });
    }
    function plural(n, one) { return n + ' ' + one + (n === 1 ? '' : 's'); }
    bulkBtn('export').onclick = function () { exportChats(selIds()); };
    if (bulkBtn('trash')) bulkBtn('trash').onclick = function () {
      var ids = selIds(), b = this;
      confirmDialog({
        title: 'Move ' + plural(ids.length, 'conversation') + ' to Trash?', ok: 'Move to Trash', danger: true,
        body: 'They disappear from the visitors\' chat boxes. Messages are kept and can be restored from the Trash.'
      }).then(function (ok) {
        if (!ok) return;
        bulk('trash', ids, b).then(function (j) {
          if (!j) return;
          toast(plural(j.done, 'conversation') + ' moved to Trash' + (j.retention_days ? ' (kept ' + j.retention_days + ' days)' : ''), {
            action: { label: 'Undo', fn: function () { api('bulk', { op: 'restore', ids: ids.join(',') }, 'POST').then(function () { toast('Restored'); loadList(); }, function (e) { toast('Could not restore. ' + errText(e), 'error'); }); } },
            timeout: 10000
          });
        });
      });
    };
    if (bulkBtn('restore')) bulkBtn('restore').onclick = function () {
      var ids = selIds();
      bulk('restore', ids, this).then(function (j) { if (j) toast(plural(j.done, 'conversation') + ' restored'); });
    };
    if (bulkBtn('purge')) bulkBtn('purge').onclick = function () {
      var ids = selIds(), b = this;
      confirmDialog({
        title: 'Delete ' + plural(ids.length, 'conversation') + ' forever?', ok: 'Delete forever', danger: true, typeText: 'DELETE',
        body: 'Every message and its activity log is erased from the database. This cannot be undone.'
      }).then(function (ok) {
        if (!ok) return;
        bulk('purge', ids, b).then(function (j) { if (j) toast(plural(j.done, 'conversation') + ' permanently deleted'); });
      });
    };
    if (emptyBtn) emptyBtn.onclick = function () {
      var b = emptyBtn;
      confirmDialog({
        title: 'Empty the Trash?', ok: 'Empty Trash', danger: true, typeText: 'DELETE',
        body: 'Every conversation in the Trash, in all projects, is erased for good with its messages. This cannot be undone.'
      }).then(function (ok) {
        if (!ok) return;
        busy(b, true);
        api('empty_trash', { confirm: 'DELETE' }, 'POST').then(function (j) {
          afterBulk(Object.keys(rows).map(Number));
          toast(j.done ? 'Trash emptied: ' + plural(j.done, 'conversation') + ' deleted' : 'The Trash was already empty');
        }, function (e) { toast('Could not empty the Trash. ' + errText(e), 'error'); }).then(function () { busy(b, false); refreshBar(); });
      });
    };
    function exportChats(ids) {
      if (!ids.length) return;
      confirmDialog({
        title: ids.length === 1 ? 'Export this conversation' : 'Export ' + ids.length + ' conversations', ok: 'Download', icon: 'download',
        body: 'Includes every message, with times in your time zone (' + TZ + ').',
        choices: [
          { value: 'txt', label: 'Text file (.txt)', hint: 'Easy to read, print or attach to an email' },
          { value: 'csv', label: 'Spreadsheet (.csv)', hint: 'Opens in Excel or Google Sheets, one row per message' }
        ]
      }).then(function (fmt) {
        if (!fmt) return;
        var a = el('a', '', null, document.body);
        a.href = 'export.php?' + new URLSearchParams({ ids: ids.join(','), format: fmt, tz: TZ });
        a.download = '';
        a.click();
        a.remove();
        toast('Download started');
      });
    }

    projSel.onchange = function () { S.project = +projSel.value; S.limit = 30; syncUrl(); resetList(); loadList(); };
    $$('[data-status]', root).forEach(function (b) {
      b.onclick = function () {
        S.status = b.dataset.status; S.limit = 30;
        Sel.ids = {}; Sel.anchor = 0;
        $$('[data-status]', root).forEach(function (x) { x.classList.toggle('on', x === b); x.setAttribute('aria-selected', x === b ? 'true' : 'false'); });
        resetList(); loadList();
      };
    });
    var st = 0;
    search.oninput = function () { clearTimeout(st); st = setTimeout(function () { S.q = search.value.trim(); S.limit = 30; loadList(); }, 300); };
    moreBtn.onclick = function () { S.limit = Math.min(300, S.limit + 30); busy(moreBtn, true); loadList(); };

    function syncUrl() {
      var p = new URLSearchParams();
      if (S.project) p.set('project', S.project);
      if (S.conv) p.set('c', S.conv);
      history.replaceState(null, '', 'inbox.php' + (p.toString() ? '?' + p : ''));
    }

    /* ----------------------------- list ----------------------------- */
    function resetList() {
      Object.keys(rows).forEach(function (k) { rows[k].remove(); });
      rows = {};
      listBox.textContent = '';
      listBox.setAttribute('aria-busy', 'true');
      for (var i = 0; i < 3; i++) { var s = el('div', 'skeleton', null, listBox); el('i', '', null, s).style.width = (40 + i * 10) + '%'; el('i', '', null, s).style.width = '80%'; }
      S.listLoaded = false;
    }
    function loadList() {
      Tick.clear(S.listTimer);
      if (S.listBusy) { S.listAgain = true; return; }
      S.listBusy = true;
      var key = [S.project, S.status, S.q, S.limit].join('|');
      api('conversations', { project_id: S.project, status: S.status, q: S.q, limit: S.limit }).then(function (j) {
        if (key !== [S.project, S.status, S.q, S.limit].join('|')) return; // filters changed meanwhile
        renderList(j.conversations);
        moreBtn.hidden = !j.has_more;
      }, function (e) {
        if (!S.listLoaded) listState('alert', 'Could not load conversations. ' + errText(e), true);
      }).then(function () {
        S.listBusy = false;
        busy(moreBtn, false);
        if (S.listAgain) { S.listAgain = false; return loadList(); }
        S.listTimer = Tick.set(loadList, document.hidden ? 15000 : 4000);
      });
    }
    function listState(ic, text, retry) {
      Object.keys(rows).forEach(function (k) { rows[k].remove(); }); rows = {};
      listBox.textContent = '';
      listBox.setAttribute('aria-busy', 'false');
      var d = el('div', 'list-state', null, listBox);
      icon(ic, d); el('p', '', text, d);
      if (retry) btn('Try again', 'ghost sm', 'restore', d).onclick = function () { resetList(); loadList(); };
    }
    var EMPTY = {
      open: 'No open conversations. New chats appear here instantly.', mine: 'Nothing assigned to you.', unassigned: 'Every open chat has an owner.',
      closed: 'No closed conversations.', all: 'No conversations yet.', trash: 'Trash is empty. Deleted conversations stay here so they can be restored.'
    };
    /* Keyed update: rows are reused, so focus, hover and scroll survive refreshes. */
    function renderList(items) {
      S.listLoaded = true;
      listBox.setAttribute('aria-busy', 'false');
      $$('.skeleton, .list-state', listBox).forEach(function (n) { n.remove(); });
      if (!items.length) {
        Object.keys(rows).forEach(function (k) { rows[k].remove(); }); rows = {};
        Sel.ids = {}; refreshBar();
        listState(S.status === 'trash' ? 'trash' : 'inbox', S.q ? 'No conversations match “' + S.q + '”.' : EMPTY[S.status] || EMPTY.all);
        return;
      }
      var seen = {};
      items.forEach(function (c, i) {
        seen[c.id] = 1;
        var row = rows[c.id] || createRow(c.id);
        updateRow(row, c);
        if (listBox.children[i] !== row) listBox.insertBefore(row, listBox.children[i] || null);
        if (lastUnread[c.id] !== undefined && c.unread > lastUnread[c.id] && c.id !== S.conv) {
          row.classList.remove('flash'); void row.offsetWidth; row.classList.add('flash');
        }
        lastUnread[c.id] = c.unread;
      });
      Object.keys(rows).forEach(function (id) { if (!seen[id]) { rows[id].remove(); delete rows[id]; delete Sel.ids[id]; } });
      refreshBar();
    }
    function createRow(id) {
      var row = el('button', 'conv-item');
      row.type = 'button';
      row.dataset.id = id;
      icon('check', el('span', 'ci-check', null, row));
      var top = el('div', 'ci-top', null, row);
      row._pres = el('i', 'pres', null, top);
      row._name = el('span', 'ci-name', '', top);
      row._time = el('span', 'ci-time', '', top);
      var bot = el('div', 'ci-bot', null, row);
      row._prev = el('span', 'ci-preview', '', bot);
      row._badge = el('span', 'badge', '', bot);
      row._meta = el('div', 'ci-meta', null, row);
      row.onclick = function (e) { if (Sel.on) { e.preventDefault(); pick(row, e); } else open(+row.dataset.id); };
      rows[id] = row;
      paintRow(row);
      return row;
    }
    function setText(n, t) { if (n.textContent !== t) n.textContent = t; }
    function updateRow(row, c) {
      var unread = c.unread > 0 && c.id !== S.conv && S.status !== 'trash';
      row._owner = c.assigned_user_id || 0;
      row.classList.toggle('unread', unread);
      row.classList.toggle('active', c.id === S.conv);
      var name = c.visitor_name || 'Visitor #' + c.id;
      setText(row._name, name);
      presDot(row._pres, S.status === 'trash' ? '' : c.presence, c.last_message_at);
      var when = S.status === 'trash' ? c.deleted_at : c.last_message_at;
      setText(row._time, timeAgo(when));
      row._time.title = fullTime(when);
      setText(row._prev, S.status === 'trash'
        ? 'Deleted' + (c.deleted_by ? ' by ' + c.deleted_by : '')
        : (c.preview_sender === 'agent' ? 'Agent: ' : '') + (c.preview || ''));
      setText(row._badge, unread ? String(c.unread) : '');
      row._badge.hidden = !unread;
      var sig = [S.project ? '' : c.project_name, c.status, c.assigned_to, c.viewers.map(function (v) { return v.name + (v.typing ? '*' : ''); }).join(',')].join('|');
      if (row._sig !== sig) {
        row._sig = sig;
        row._meta.textContent = '';
        if (!S.project) { var pt = el('span', 'ci-project', c.project_name, row._meta); pt.style.setProperty('--c', c.brand_color); }
        if (c.status === 'closed' && S.status !== 'closed') { var cl = el('span', 'pill xs', null, row._meta); icon('lock', cl); cl.appendChild(document.createTextNode('closed')); }
        if (c.assigned_to) { var as = el('span', 'pill xs' + (c.assigned_user_id === ME.id ? ' primary' : ''), null, row._meta); icon('user-check', as); as.appendChild(document.createTextNode(c.assigned_user_id === ME.id ? 'You' : c.assigned_to)); }
        if (c.viewers.length) {
          var vw = el('span', 'ci-viewers', null, row._meta); icon('eye', vw);
          vw.appendChild(document.createTextNode(c.viewers.map(function (v) { return v.name; }).join(', ') + (c.viewers.some(function (v) { return v.typing; }) ? ' typing…' : '')));
        }
      }
      row.setAttribute('aria-label', name + (row._pres.title ? ', ' + row._pres.title : '') + (unread ? ', ' + c.unread + ' unread' : '') + ', ' + (c.preview || ''));
    }

    /* ----------------------- conversation view ----------------------- */
    function open(id) {
      if (!id) return;
      if (S.conv === id && V.thread) { root.classList.add('has-conv'); return; }
      S.gen++;
      S.conv = id; S.data = null; S.lastId = 0; S.lastEvent = 0; S.oldestId = 0; S.moreBefore = false;
      S.items = []; S.ids = {}; S.pending = {}; S.ackOwner = false;
      Tick.clear(S.msgTimer);
      syncUrl();
      Object.keys(rows).forEach(function (k) {
        var on = +k === id;
        rows[k].classList.toggle('active', on);
        if (on) { rows[k].classList.remove('unread'); rows[k]._badge.hidden = true; }
      });
      root.classList.add('has-conv');
      Heartbeat.setViewing(S.status === 'trash' ? 0 : id);
      buildView();
      loadMessages(true);
    }
    function closeView() {
      S.gen++;
      S.conv = 0; S.data = null; Tick.clear(S.msgTimer);
      Heartbeat.setViewing(0);
      root.classList.remove('has-conv');
      syncUrl();
      view.textContent = '';
      var d = el('div', 'conv-empty', null, view); icon('message', d); el('p', '', 'Select a conversation to read and reply.', d);
      Object.keys(rows).forEach(function (k) { rows[k].classList.remove('active'); });
      V = {};
    }

    function buildView() {
      view.textContent = '';
      V = {};
      var head = el('header', 'cv-head', null, view);
      var back = btn('', 'ghost sm back', 'back', head, 'Back to conversations');
      back.onclick = closeView;
      var titles = el('div', 'cv-titles', null, head);
      V.name = el('h2', '', 'Loading…', titles);
      V.sub = el('div', 'cv-sub', null, titles);
      V.actions = el('div', 'cv-actions', null, head);
      V.presence = el('div', 'presence', null, view); V.presence.hidden = true; V.presence.setAttribute('aria-live', 'polite');
      V.banner = el('div', 'banner', null, view); V.banner.hidden = true;
      var body = el('div', 'cv-body', null, view);
      var main = el('div', 'cv-main', null, body);
      V.thread = el('div', 'thread', null, main);
      V.thread.setAttribute('role', 'log');
      V.thread.setAttribute('aria-label', 'Messages');
      V.top = el('div', 'thread-top', null, V.thread);
      V.older = btn('Load earlier messages', 'ghost sm', 'clock', V.top);
      V.older.hidden = true;
      V.older.onclick = loadOlder;
      V.list = el('div', '', null, V.thread);
      V.list.style.display = 'contents';
      V.thread.addEventListener('scroll', function () { if (V.thread.scrollTop < 60 && S.moreBefore && !S.loadingOlder) loadOlder(); });
      V.foot = el('div', '', null, main);
      V.info = el('aside', 'visitor-panel', null, body);
      V.info.setAttribute('aria-label', 'Visitor details');
      var skel = el('div', 'list-state', null, V.list); el('p', '', 'Loading conversation…', skel);
    }

    function buildReplyBox() {
      V.foot.textContent = '';
      var c = S.data;
      if (c.deleted_at) { el('div', 'reply-closed', 'This conversation is in the Trash. Restore it to reply.', V.foot); V.input = null; return; }
      if (!c.can_reply) {
        V.input = null;
        var box = el('div', 'reply-closed locked', null, V.foot);
        icon('lock', box);
        var t = c.transfer;
        el('span', 'grow', t && t.kind === 'request' && t.by_me
          ? 'You asked ' + (c.assigned_to || 'the owner') + ' for this chat. You can reply once they hand it over.'
          : (c.assigned_to || 'Another agent') + ' is handling this chat. Only ' + (c.assigned_to || 'they') + ' can reply.', box);
        if (!t) {
          var rq = btn('Request this chat', 'primary sm', 'user-check', box);
          rq.onclick = function () { requestChat(rq); };
        }
        if (IS_ADMIN) {
          var to = btn('Take over now', 'ghost sm', null, box);
          to.onclick = function () { takeOver(to); };
        }
        return;
      }
      var form = el('form', 'reply', null, V.foot);
      V.input = el('textarea', '', null, form);
      V.input.rows = 2; V.input.maxLength = 2000;
      V.input.placeholder = COARSE ? 'Type your reply…' : 'Type your reply…  (Enter to send, Shift+Enter for a new line)';
      V.input.setAttribute('aria-label', 'Reply');
      var draftKey = 'lc_draft_' + c.id;
      V.input.value = store(draftKey) || '';
      V.send = btn('Send', 'primary', 'send', form);
      V.send.type = 'submit';
      form.onsubmit = function (e) { e.preventDefault(); sendReply(); };
      V.input.onkeydown = function (e) { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendReply(); } };
      V.input.oninput = function () {
        grow();
        store(draftKey, V.input.value || null);
        if (V.input.value.trim()) Heartbeat.typing(); else Heartbeat.stopTyping();
      };
      grow();
      if (!COARSE) V.input.focus();
    }
    function grow() {
      if (!V.input) return;
      V.input.style.height = 'auto';
      V.input.style.height = Math.min(V.input.scrollHeight + 2, 160) + 'px';
      V.input.style.overflowY = V.input.scrollHeight + 2 > 160 ? 'auto' : 'hidden';
    }

    function renderHeader() {
      var c = S.data, mine = c.assigned_user_id === ME.id;
      setText(V.name, c.visitor_name || 'Visitor #' + c.id);
      V.sub.textContent = '';
      var pj = el('span', 'ci-project', c.project_name, V.sub); pj.style.setProperty('--c', c.brand_color);
      var stp = el('span', 'pill xs ' + (c.deleted_at ? 'warn' : c.status === 'open' ? 'success' : ''), null, V.sub);
      icon(c.deleted_at ? 'trash' : c.status === 'open' ? 'message' : 'lock', stp);
      stp.appendChild(document.createTextNode(c.deleted_at ? 'In trash' : c.status));
      if (c.visitor_email) el('span', '', c.visitor_email, V.sub);
      if (c.visitor_phone) { var ph = el('a', 'hd-tel', c.visitor_phone, V.sub); ph.href = 'tel:' + c.visitor_phone.replace(/[^\d+]/g, ''); ph.title = 'Call ' + c.visitor_phone; }
      if (c.practice) el('span', 'pill xs topic', c.practice, V.sub).title = (c.practice_label || 'Practice name') + ' (from the form)';
      else if (c.topic) el('span', 'pill xs topic', c.topic, V.sub).title = 'Chose this in the form';
      if (!c.deleted_at) { var hp = el('span', 'hd-pres', null, V.sub); presDot(el('i', 'pres', null, hp), c.presence, null, true); el('span', '', PRES[c.presence] ? PRES[c.presence][0] : '', hp); hp.title = PRES[c.presence] ? PRES[c.presence][1] : ''; }

      V.actions.textContent = '';
      if (c.deleted_at) {
        if (c.can_delete) {
          btn('Restore', 'primary sm', 'restore', V.actions).onclick = function () { restoreConv(this); };
          btn('Delete forever', 'ghost sm danger-text', 'trash', V.actions).onclick = function () { purgeConv(this); };
        }
      } else {
        // Who owns the chat, in words; the owner (or an admin) can hand it over. The first person to open a
        // new chat becomes its owner automatically; nobody else can reply until it is handed over.
        var cur = c.assigned_user_id || 0, owner = cur === ME.id;
        var chip = el('span', 'owner-chip' + (owner ? ' me' : cur ? '' : ' none'), null, V.actions);
        icon('user-check', chip);
        el('span', '', cur ? (owner ? 'Assigned to you' : 'Assigned to ' + c.assigned_to) : 'Unassigned', chip);
        chip.title = cur ? (owner ? 'Only you can reply to this chat' : 'Only ' + c.assigned_to + ' can reply to this chat') : 'Nobody owns this chat yet';
        if (!cur) {
          var tk = btn('Take chat', 'primary sm', 'user-check', V.actions, 'Make this chat yours');
          tk.onclick = function () { assign(ME.id, 0, tk); };
        }
        if (owner || IS_ADMIN) {
          var hb = btn('Hand over', 'ghost sm', 'handover', V.actions, 'Hand this chat to a colleague');
          if (c.transfer) { hb.disabled = true; hb.title = 'A handover is already waiting for an answer'; }
          hb.onclick = function () { handOver(hb); };
        }
        btn('', 'ghost sm', 'download', V.actions, 'Export conversation').onclick = function () { exportChats([c.id]); };
        var tg = btn(c.status === 'open' ? 'Close' : 'Reopen', 'ghost sm', c.status === 'open' ? 'lock' : 'unlock', V.actions, c.status === 'open' ? 'Close conversation' : 'Reopen conversation');
        tg.onclick = function () { toggleStatus(tg); };
        if (c.visitor_email) btn('', 'ghost sm', 'copy', V.actions, 'Copy visitor email').onclick = function () { copyText(c.visitor_email).then(function () { toast('Email copied'); }); };
        if (c.can_delete) btn('', 'ghost sm danger-text', 'trash', V.actions, 'Delete conversation').onclick = function () { deleteConv(this); };
      }
      var ib = btn('', 'ghost sm info-btn', 'info', V.actions, 'Visitor details');
      ib.onclick = function () { V.info.classList.toggle('open'); };

      // Banners
      V.banner.hidden = true; V.banner.textContent = ''; V.banner.className = 'banner';
      if (c.deleted_at) {
        showBanner('danger', 'trash', 'Deleted' + (c.deleted_by ? ' by ' + c.deleted_by : '') + ' · ' + fullTime(c.deleted_at) + '. Hidden from the visitor. Restore it to continue the conversation.');
      } else if (c.transfer) {
        transferBanner(c);
      }
      var mode = c.deleted_at ? 'trash' : c.can_reply ? 'reply' : 'locked:' + c.assigned_user_id + ':' + tSig(c);
      if (V.replyMode !== mode) { V.replyMode = mode; buildReplyBox(); }
      renderInfo(c);
    }
    function showBanner(kind, ic, text, actions) {
      V.banner.textContent = '';
      V.banner.className = 'banner ' + kind;
      icon(ic, V.banner);
      el('span', 'grow', text, V.banner);
      (actions || []).forEach(function (a) { btn(a.label, a.cls || 'ghost sm', null, V.banner).onclick = a.fn; });
      V.banner.hidden = false;
    }

    /* ---------- visitor details panel ---------- */
    var infoSig = '', infoOpen = {};
    function renderInfo(c) {
      var v = c.visitor || {}, info = v.info || null, ip = v.ip || null, tr = c.trust || { level: 'ok', reasons: [] };
      // The panel is redrawn on every poll only when something in it changed; scroll and open sections stay.
      var sig = JSON.stringify([c.id, c.visitor_name, c.visitor_email, c.visitor_phone, c.topic, c.practice, c.presence, c.status, v, tr, Math.floor(Date.now() / 30000)]);
      if (sig === infoSig && V.info.firstChild) return;
      infoSig = sig;
      var keepScroll = V.info.scrollTop;
      V.info.textContent = '';
      var x = btn('', 'ghost sm vp-close', 'x', V.info, 'Close details');
      x.onclick = function () { V.info.classList.remove('open'); };

      // Who + verdict
      var top = el('div', 'vp-top', null, V.info);
      el('div', 'vp-name', c.visitor_name || 'Visitor #' + c.id, top);
      if (c.visitor_email) {
        var em = el('div', 'vp-sub', c.visitor_email, top);
        if (v.disposable) el('span', 'tag warn', 'throwaway email', em);
      }
      if (c.visitor_phone) { var tel = el('a', 'vp-sub vp-tel', c.visitor_phone, top); tel.href = 'tel:' + c.visitor_phone.replace(/[^\d+]/g, ''); }
      if (c.practice) el('div', 'vp-sub', (c.practice_label || 'Practice name') + ': ' + c.practice, top);
      if (c.topic) el('div', 'vp-sub', (c.topic_label || 'Speciality') + ': ' + c.topic, top);
      var pr = PRES[c.presence] || PRES.left;
      var live = el('div', 'vp-live ' + (c.presence || 'left'), null, top);
      el('i', '', null, live);
      el('span', '', c.presence === 'left' ? (v.seen_at ? 'Left the website · last seen ' + ago(v.seen_at) : 'Not on the website') : pr[1], live);

      var LV = { ok: ['Looks like a real person', 'ok'], warn: ['Worth a second look', 'warn'], bad: ['Likely fake or a robot', 'bad'] }[tr.level] || ['', 'ok'];
      var vd = el('div', 'verdict ' + LV[1], null, V.info);
      el('strong', '', LV[0], vd);
      var ul = el('ul', '', null, vd);
      tr.reasons.forEach(function (r) { el('li', r.good ? 'good' : 'bad', r.text, ul); });
      if (!tr.reasons.length) el('li', 'muted', 'No warning signs found yet.', ul);
      if (v.blocked && (v.blocked.ip || v.blocked.email)) el('div', 'tag bad', 'Blocked' + (v.blocked.ip ? ' (IP)' : '') + (v.blocked.email ? ' (email)' : ''), vd);

      function section(key, title, open) {
        var d = el('details', 'vp-sec', null, V.info);
        d.open = key in infoOpen ? infoOpen[key] : open !== false;
        d.ontoggle = function () { infoOpen[key] = d.open; };
        el('summary', '', title, d);
        return el('dl', '', null, d);
      }
      function row(dl, label, value, href) {
        if (value == null || value === '') return null;
        el('dt', '', label, dl);
        var dd = el('dd', '', null, dl);
        if (href && /^(https?:\/\/|settings\.php)/i.test(href)) { var a = el('a', '', value, dd); a.href = href; a.target = '_blank'; a.rel = 'noopener noreferrer'; }
        else if (value instanceof Node) dd.appendChild(value);
        else dd.textContent = value;
        return dd;
      }
      var sess = info && info.session, pages = sess ? sess.pages || [] : [];

      // Right now
      if (pages.length) {
        var dl0 = section('now', 'Right now');
        var last = pages[pages.length - 1];
        row(dl0, v.online ? 'Reading' : 'Last page', last.t || path(last.u), last.u);
        row(dl0, 'Time on that page', dur(last.s));
      }

      // Location & network
      var dl1 = section('loc', 'Location & network');
      if (ip && (ip.country || ip.city)) {
        row(dl1, 'Location', (flag(ip.cc) + ' ' + [ip.city, ip.region, ip.country].filter(Boolean).filter(uniq).join(', ')).trim());
        var tz = ip.tz || (info && info.device && info.device.tz);
        if (tz) { try { row(dl1, 'Their local time', new Date().toLocaleTimeString([], { timeZone: tz, hour: 'numeric', minute: '2-digit' }) + ' (' + tz + ')'); } catch (e) {} }
        if (ip.lat != null && ip.lon != null) row(dl1, 'Map', 'Open in Google Maps (approximate)', 'https://www.google.com/maps?q=' + ip.lat + ',' + ip.lon);
      } else row(dl1, 'Location', { off: 'Look-up is turned off in Settings', private: 'Private or local network address — no location', pending: 'Looking up…' }[v.lookup] || 'Unknown');
      if (ip) {
        row(dl1, 'Internet provider', [ip.org, ip.org_type ? '(' + ip.org_type + ')' : ''].filter(Boolean).join(' '));
        row(dl1, 'Network', ip.asn);
        var conn = [];
        if (ip.full) {
          if (ip.tor) conn.push('Tor');
          if (ip.vpn) conn.push('VPN' + (ip.vpn_service ? ' (' + ip.vpn_service + ')' : ''));
          if (ip.proxy) conn.push('Proxy');
          if (ip.datacenter) conn.push('Data centre / server');
          row(dl1, 'VPN / proxy', conn.length ? conn.join(', ') : 'None detected');
          row(dl1, 'Connection type', ip.mobile ? 'Mobile network' : ip.datacenter ? 'Server' : 'Home / business');
          if (ip.abuser) row(dl1, 'Reputation', 'Reported for abuse or spam');
        } else {
          row(dl1, 'VPN / proxy', ip.hosting_guess ? 'Probably — provider is a hosting / VPN company' : 'No sign (basic check)');
          if (ME.role === 'admin') row(dl1, 'Exact VPN check', 'Add a free ipapi.is key in Settings', 'settings.php#security');
        }
        row(dl1, 'Host name', ip.host);
      }
      var ipDd = row(dl1, 'IP address', c.ip_address || '—');
      if (ipDd && c.ip_address) { var cp = btn('', 'ghost sm vp-copy', 'copy', ipDd, 'Copy IP'); cp.onclick = function () { copyText(c.ip_address).then(function () { toast('IP copied'); }); }; }

      // Source
      var dl2 = section('src', 'How they found you');
      var ref = (sess && sess.ref) || c.referrer || '';
      row(dl2, 'Source', sourceName(ref, sess && sess.utm));
      if (ref) row(dl2, 'Came from', short(ref), ref);
      if (sess && sess.land) row(dl2, 'Landing page', path(sess.land), sess.land);
      var utm = (sess && sess.utm) || {};
      ['source', 'medium', 'campaign', 'term', 'content'].forEach(function (k) { if (utm[k]) row(dl2, 'Campaign ' + k, utm[k]); });
      row(dl2, 'Chat started on', c.page_url ? path(c.page_url) : '', /^https?:/i.test(c.page_url || '') ? c.page_url : null);

      // Activity
      if (info) {
        var dl3 = section('act', 'Activity on your website');
        var now = 0; pages.forEach(function (p) { now += p.s; });
        row(dl3, 'This visit', dur(now) + ' · ' + pages.length + ' page' + (pages.length === 1 ? '' : 's') + (sess.start ? ' · started ' + fullTime(new Date(sess.start).toISOString()) : ''));
        row(dl3, 'All visits', info.visits + ' visit' + (info.visits === 1 ? '' : 's') + ' · ' + dur(info.total_time) + ' · ' + info.total_pages + ' pages');
        if (info.first) row(dl3, 'First visit', fullTime(new Date(info.first).toISOString()));
        if (pages.length) {
          var ol = el('ol', 'vp-pages', null, dl3.parentNode);
          pages.slice().reverse().forEach(function (p) {
            var li = el('li', '', null, ol);
            var a = el('a', '', p.t || path(p.u), li); if (/^https?:\/\//i.test(p.u)) a.href = p.u; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.title = p.u;
            var meta = el('small', '', path(p.u) + ' · ' + dur(p.s) + (p.at ? ' · ' + clock(new Date(p.at).toISOString()) : ''), li);
            meta.title = p.u;
          });
        }
        if (info.prev && info.prev.length) {
          el('div', 'vp-h', 'Earlier visits', dl3.parentNode);
          var ol2 = el('ol', 'vp-pages', null, dl3.parentNode);
          info.prev.slice().reverse().forEach(function (p) {
            var li = el('li', '', null, ol2);
            el('span', '', p.start ? fullTime(new Date(p.start).toISOString()) : 'Earlier', li);
            el('small', '', sourceName(p.ref, null) + ' · ' + p.pages + ' page' + (p.pages === 1 ? '' : 's') + ' · ' + dur(p.s), li);
          });
        }
      } else {
        var dl3b = section('act', 'Activity on your website');
        row(dl3b, 'Pages read', 'Not available — this chat started before page tracking was added, or the visitor has an older copy of the chat box.');
      }

      // Device
      var dl4 = section('dev', 'Device', false);
      var d = (info && info.device) || {}, ua = parseUA(c.user_agent);
      row(dl4, 'Browser', ua.browser);
      row(dl4, 'System', ua.os || d.platform);
      row(dl4, 'Device', [d.model, ua.type || (d.mobile ? 'Mobile' : d.touch ? 'Touch screen' : '')].filter(Boolean).join(' · '));
      if (d.sw) row(dl4, 'Screen', d.sw + ' × ' + d.sh + (d.dpr && d.dpr !== 1 ? ' (' + d.dpr + '× sharp)' : ''));
      if (d.vw) row(dl4, 'Browser window', d.vw + ' × ' + d.vh);
      row(dl4, 'Language', d.langs || d.lang);
      row(dl4, 'Device timezone', d.tz);
      row(dl4, 'User agent', c.user_agent);

      // Conversation
      var dl5 = section('conv', 'Conversation', false);
      row(dl5, 'Chat', '#' + c.id + ' · ' + (c.project_name || ''));
      row(dl5, 'Started', c.created_at ? fullTime(c.created_at) : '');

      // Block
      var act = el('div', 'vp-actions', null, V.info);
      var bl = v.blocked || {};
      if (c.ip_address) blockBtn(act, c, 'ip', c.ip_address, bl.ip);
      if (c.visitor_email) blockBtn(act, c, 'email', c.visitor_email, bl.email);
      V.info.scrollTop = keepScroll;
    }
    function blockBtn(parent, c, kind, value, isBlocked) {
      var label = kind === 'ip' ? 'IP address' : 'email';
      if (isBlocked) {
        if (ME.role !== 'admin') { el('div', 'muted small', 'This ' + label + ' is blocked.', parent); return; }
        var u = btn('Unblock ' + label, 'ghost sm', 'unlock', parent);
        u.onclick = function () {
          busy(u, true);
          api('unblock', { kind: kind, value: value, conversation_id: c.id }, 'POST').then(function () { toast('Unblocked ' + value); infoSig = ''; loadMessages(false); },
            function (e) { busy(u, false); toast('Could not unblock. ' + errText(e), 'error'); });
        };
        return;
      }
      var b = btn('Block ' + label, 'ghost sm danger-text', 'block', parent);
      b.onclick = function () {
        confirmDialog({
          title: 'Block ' + value + '?', ok: 'Block', danger: true,
          body: kind === 'ip'
            ? 'The chat box disappears for anyone on this IP address, on all your websites. People sharing the same network (an office, a mobile carrier) are blocked too. An admin can unblock it in Settings.'
            : 'This email can no longer start or continue a chat. An admin can unblock it in Settings.'
        }).then(function (ok) {
          if (!ok) return;
          busy(b, true);
          var p = { conversation_id: c.id }; p[kind] = '1';
          api('block', p, 'POST').then(function () { toast('Blocked ' + value); infoSig = ''; loadMessages(false); },
            function (e) { busy(b, false); toast('Could not block. ' + errText(e), 'error'); });
        });
      };
    }

    function renderPresence(viewers) {
      if (!V.presence) return;
      viewers = viewers || [];
      V.presence.textContent = '';
      V.presence.hidden = !viewers.length;
      if (!viewers.length) return;
      var typing = viewers.filter(function (v) { return v.typing; });
      icon(typing.length ? 'message' : 'eye', V.presence);
      var names = function (l) { return l.map(function (v) { return v.name; }).join(', '); };
      if (typing.length) {
        el('span', '', names(typing) + (typing.length > 1 ? ' are' : ' is') + ' typing a reply', V.presence);
        var d = el('span', 'typing-dots', null, V.presence); el('i', '', null, d); el('i', '', null, d); el('i', '', null, d);
      } else {
        el('span', '', names(viewers) + (viewers.length > 1 ? ' are' : ' is') + ' also viewing this conversation', V.presence);
      }
    }

    /* ---------- thread rendering: messages + activity, chronological ---------- */
    var EV = {
      joined: ['eye', 'opened the conversation'], left: ['door', 'left the conversation'], replied: ['message', 'replied'],
      closed: ['lock', 'closed the conversation'], reopened: ['unlock', 'reopened the conversation'],
      deleted: ['trash', 'deleted the conversation'], restored: ['restore', 'restored the conversation'],
      blocked: ['info', 'blocked'], unblocked: ['info', 'unblocked'],
      transfer_offered: ['user-check', 'offered the chat to'], transfer_requested: ['user-check', 'asked for the chat'],
      transferred: ['user-check', 'accepted the handover:'], transfer_declined: ['user-check', 'declined the handover'],
      transfer_cancelled: ['user-check', 'withdrew the handover'], taken_over: ['user-check', 'took over the chat from'],
      claimed: ['user-check', 'became the owner (opened it first)'],
      invited: ['send', 'invited the visitor from Live visitors; they answered']
    };
    function who(item) { return item.user_id === ME.id ? 'You' : (item.actor || 'Someone'); }
    function itemNode(it) {
      if (it.kind === 'event') {
        var e = el('div', 'ev' + (it.type === 'deleted' ? ' danger' : ''));
        var d = EV[it.type];
        if (it.type === 'assigned' || it.type === 'unassigned') {
          icon('user-check', e);
          var self = it.detail && it.detail === it.actor;
          el('b', '', who(it), e);
          e.appendChild(document.createTextNode(it.type === 'assigned' ? (self ? ' took the conversation' : ' assigned it to ') : ' unassigned '));
          if (!(it.type === 'assigned' && self)) el('b', '', it.detail || 'someone', e);
        } else if (it.type === 'note') { // migrated v1 system line
          icon('info', e);
          e.appendChild(document.createTextNode(it.detail || ''));
        } else {
          icon(d ? d[0] : 'info', e);
          el('b', '', who(it), e);
          e.appendChild(document.createTextNode(' ' + (d ? d[1] : it.type) + (/^(blocked|unblocked|transfer_offered|transferred|taken_over)$/.test(it.type) && it.detail ? ' ' + it.detail : '')));
        }
        var tm = el('time', '', '· ' + clock(it.created_at), e);
        tm.dateTime = it.created_at; tm.title = fullTime(it.created_at);
        return e;
      }
      var m = it, cls = m.sender === 'visitor' ? 'visitor' : m.sender === 'agent' ? 'agent' : 'system';
      var r = el('div', 'tm ' + cls + (cls === 'agent' && m.user_id && m.user_id !== ME.id ? ' other' : ''));
      r.dataset.mid = m.id;
      if (cls === 'system') { r.textContent = m.body + ' · ' + fullTime(m.created_at); return r; }
      if (m.form) formCard(el('div', 'bubble form-card', null, r), m.body);
      else linkify(el('div', 'bubble', null, r), m.body);
      var meta = el('div', 'meta', null, r);
      el('span', '', (cls === 'agent' ? (m.user_id === ME.id ? 'You' : (m.name || 'Agent')) + ' · ' : '') + clock(m.created_at), meta).title = fullTime(m.created_at);
      if (cls === 'agent') { r._status = el('span', '', null, meta); setSeen(r, m.id); }
      return r;
    }
    /* The form before the chat, as the visitor filled it in. */
    function formCard(b, body) {
      var hd = el('div', 'fc-hd', null, b);
      icon('user', hd);
      el('span', '', 'Filled in the form before the chat', hd);
      var dl = el('dl', '', null, b);
      String(body || '').split('\n').forEach(function (line) {
        var i = line.indexOf(': ');
        if (i < 0) return;
        var k = line.slice(0, i), v = line.slice(i + 2);
        el('dt', '', k, dl);
        var dd = el('dd', '', null, dl);
        if (k === 'Email') { var a = el('a', '', v, dd); a.href = 'mailto:' + v; }
        else if (k === 'Phone') { var t = el('a', '', v, dd); t.href = 'tel:' + v.replace(/[^\d+]/g, ''); }
        else dd.textContent = v;
      });
    }
    function setSeen(node, id) {
      if (!node._status || !S.data) return;
      var seen = id <= (S.data.visitor_read_id || 0);
      if (node._seen === seen) return;
      node._seen = seen;
      node._status.textContent = '';
      node._status.className = seen ? 'seen' : '';
      icon(seen ? 'checks' : 'check', node._status);
      node._status.title = seen ? 'Seen by visitor' : 'Sent';
      node._status.setAttribute('aria-label', seen ? 'Seen by visitor' : 'Sent');
    }
    function itemTime(it) { return it.created_at; }
    function sortItems(a, b) {
      var d = new Date(a.created_at) - new Date(b.created_at);
      if (d) return d;
      // Same second: "opened" precedes messages; other activity (replied, closed…) follows them.
      if (a.kind !== b.kind) { var ev = a.kind === 'event' ? a : b, first = ev.type === 'joined' ? -1 : 1; return a === ev ? first : -first; }
      return a.id - b.id;
    }
    function nearBottom() { return V.thread.scrollHeight - V.thread.scrollTop - V.thread.clientHeight < 120; }
    function scrollBottom() { V.thread.scrollTop = V.thread.scrollHeight; }
    /** Full rebuild (initial load and older pages). Pending sends stay at the end. */
    function renderAll() {
      V.list.textContent = '';
      var lastDay = '';
      S.items.forEach(function (it) {
        var dk = dayKey(itemTime(it));
        if (dk !== lastDay) { el('div', 'day-sep', dayLabel(itemTime(it)), V.list); lastDay = dk; }
        var n = itemNode(it); n.style.animation = 'none'; it._node = n; V.list.appendChild(n);
      });
      S.lastDay = lastDay;
      Object.keys(S.pending).forEach(function (k) { V.list.appendChild(S.pending[k].node); });
      if (!S.items.length && !Object.keys(S.pending).length) {
        var d = el('div', 'list-state', null, V.list); icon('message', d); el('p', '', 'No messages yet.', d);
      }
    }
    function addItems(list) {
      var stick = nearBottom(), added = 0;
      list.forEach(function (it) {
        var key = it.kind + it.id;
        if (S.ids[key]) return;
        // My own reply arriving through polling: replace the "sending" bubble.
        if (it.kind === 'msg' && it.client_id && S.pending[it.client_id]) { S.pending[it.client_id].node.remove(); delete S.pending[it.client_id]; }
        S.ids[key] = 1;
        S.items.push(it);
        var empty = $('.list-state', V.list); if (empty) empty.remove();
        var dk = dayKey(itemTime(it));
        var firstPending = V.list.querySelector('.tm.pending, .tm.failed');
        if (dk !== S.lastDay) { V.list.insertBefore(el('div', 'day-sep', dayLabel(itemTime(it))), firstPending); S.lastDay = dk; }
        it._node = itemNode(it);
        V.list.insertBefore(it._node, firstPending);
        added++;
      });
      if (added && stick) scrollBottom();
      return added;
    }
    function toItems(j) {
      return (j.messages || []).map(function (m) { m.form = m.kind === 'form'; m.kind = 'msg'; return m; })
        .concat((j.events || []).map(function (e) { e.kind = 'event'; return e; }))
        .sort(sortItems);
    }

    function loadMessages(initial) {
      if (!S.conv) return;
      if (S.msgBusy) { S.msgAgain = true; return; }
      var id = S.conv, gen = S.gen;
      S.msgBusy = true;
      var p = { conversation_id: id };
      if (!initial) { p.after_id = S.lastId; p.after_event = S.lastEvent; }
      else if (S.status !== 'trash') p.claim = 1; // the first person to open a new chat becomes its owner
      api('messages', p).then(function (j) {
        if (gen !== S.gen) return;
        var prevStatus = S.data && S.data.status, prevDeleted = S.data && S.data.deleted_at, prevAssigned = S.data && S.data.assigned_user_id, prevTransfer = S.data && tSig(S.data);
        var prevRead = S.data && S.data.visitor_read_id;
        S.data = j.conversation;
        if (initial && rows[id] && !rows[id]._owner && S.data.assigned_user_id) {
          if (S.data.assigned_user_id === ME.id) toast('You opened this chat first, so it’s yours now');
          loadList();
        }
        var items = toItems(j);
        if (initial) {
          S.items = []; S.ids = {};
          items.forEach(function (it) { S.ids[it.kind + it.id] = 1; S.items.push(it); });
          S.moreBefore = j.has_more_before;
          S.oldestId = j.messages.length ? j.messages[0].id : 0;
          renderAll();
          renderHeader();
          scrollBottom();
        } else {
          addItems(items);
          if (prevStatus !== S.data.status || prevDeleted !== S.data.deleted_at || prevAssigned !== S.data.assigned_user_id || prevTransfer !== tSig(S.data)) renderHeader();
          else renderInfo(S.data);
          if (prevRead !== S.data.visitor_read_id) S.items.forEach(function (it) { if (it.kind === 'msg' && it._node) setSeen(it._node, it.id); });
        }
        items.forEach(function (it) {
          if (it.kind === 'msg' && it.id > S.lastId) S.lastId = it.id;
          if (it.kind === 'event' && it.id > S.lastEvent) S.lastEvent = it.id;
        });
        V.older.hidden = !S.moreBefore;
        renderPresence(j.viewers);
        if (rows[id]) { rows[id].classList.remove('unread'); rows[id]._badge.hidden = true; }
      }, function (e) {
        if (gen !== S.gen) return;
        if (e.message === 'not_found' || e.message === 'deleted') { // gone, or moved to Trash by an admin
          toast(errText(e), 'error');
          if (rows[id]) { rows[id].remove(); delete rows[id]; }
          closeView();
        } else if (initial) {
          V.list.textContent = '';
          var d = el('div', 'list-state', null, V.list); icon('alert', d); el('p', '', 'Could not load this conversation. ' + errText(e), d);
          btn('Try again', 'ghost sm', 'restore', d).onclick = function () { loadMessages(true); };
        }
      }).then(function () {
        S.msgBusy = false;
        if (gen !== S.gen) { if (S.conv) loadMessages(true); return; } // switched while loading → load the new one now
        if (S.msgAgain) { S.msgAgain = false; return loadMessages(false); }
        Tick.clear(S.msgTimer);
        if (S.conv) S.msgTimer = Tick.set(function () { loadMessages(!S.data); }, document.hidden ? 8000 : 2000);
      });
    }

    function loadOlder() {
      if (!S.moreBefore || S.loadingOlder || !S.oldestId) return;
      S.loadingOlder = true;
      busy(V.older, true);
      var gen = S.gen, h0 = V.thread.scrollHeight, top0 = V.thread.scrollTop;
      api('messages', { conversation_id: S.conv, before_id: S.oldestId }).then(function (j) {
        if (gen !== S.gen) return;
        toItems(j).forEach(function (it) { var k = it.kind + it.id; if (!S.ids[k]) { S.ids[k] = 1; S.items.push(it); } });
        S.items.sort(sortItems);
        S.moreBefore = j.has_more_before;
        if (j.messages.length) S.oldestId = j.messages[0].id;
        renderAll();
        V.older.hidden = !S.moreBefore;
        V.thread.scrollTop = V.thread.scrollHeight - h0 + top0; // keep the reader's place
      }, function (e) { toast('Could not load earlier messages. ' + errText(e), 'error'); })
        .then(function () { S.loadingOlder = false; busy(V.older, false); });
    }

    /* ---------- replying ---------- */
    function pendingNode(text) {
      var r = el('div', 'tm agent pending');
      linkify(el('div', 'bubble', null, r), text);
      r._meta = el('div', 'meta', 'Sending…', r);
      return r;
    }
    function sendReply(force, cid) {
      if (!V.input) return;
      var p = cid ? S.pending[cid] : null;
      var text = p ? p.text : V.input.value.trim();
      if (!text) return;
      if (text.length > 2000) { toast(ERR_TEXT.too_long, 'error'); return; }
      if (!p) {
        cid = uid();
        p = S.pending[cid] = { text: text, node: pendingNode(text) };
        var empty = $('.list-state', V.list); if (empty) empty.remove();
        V.list.appendChild(p.node);
        V.input.value = ''; grow();
        store('lc_draft_' + S.conv, null);
        scrollBottom();
      } else {
        p.node.className = 'tm agent pending';
        p.node._meta.textContent = 'Sending…';
      }
      Heartbeat.stopTyping();
      var convId = S.conv, gen = S.gen;
      api('reply', { conversation_id: convId, body: text, client_id: cid, last_seen_id: S.lastId, force: force ? 1 : 0 }, 'POST').then(function (j) {
        // Sent: a draft saved by an earlier failed attempt of this text must not come back.
        if (store('lc_draft_' + convId) === text) store('lc_draft_' + convId, null);
        if (gen !== S.gen) return;
        // Keep the bubble until the incremental load brings the stored message (matched by client_id).
        // Not touching S.lastId here: a visitor message stored just before this reply must still load.
        if (S.pending[cid]) { S.pending[cid].node.className = 'tm agent'; S.pending[cid].node._meta.textContent = 'Sent'; }
        V.banner.hidden = true;
        loadMessages(false); // the reply, anything newer, and the assignment / reopen events
        loadList();
      }, function (e) {
        if (e.message !== 'deleted' && e.message !== 'not_found' && !store('lc_draft_' + convId)) store('lc_draft_' + convId, text);
        if (gen !== S.gen) return;
        var pp = S.pending[cid];
        if (e.message === 'assigned_to_other') {
          if (pp) { pp.node.remove(); delete S.pending[cid]; }
          toast((e.data && e.data.assigned_to || 'Another agent') + ' is handling this chat, so your message was not sent. It is kept as a draft.', 'error');
          loadMessages(false); loadList();
          return;
        }
        if (e.message === 'conflict') {
          // Another agent answered since we last looked: don't send twice.
          if (pp) { pp.node.remove(); delete S.pending[cid]; }
          if (V.input && !V.input.value) { V.input.value = text; grow(); }
          var by = (e.data && e.data.replied_by || []).join(', ');
          var why = by + ' replied while you were typing. Read their reply first — your message was not sent.';
          showBanner('warn', 'users', why, [
            { label: 'Send anyway', cls: 'primary sm', fn: function () { V.banner.hidden = true; if (V.input) { V.input.value = ''; grow(); } var c2 = uid(); S.pending[c2] = { text: text, node: pendingNode(text) }; V.list.appendChild(S.pending[c2].node); scrollBottom(); sendReply(true, c2); } },
            { label: 'Dismiss', fn: function () { V.banner.hidden = true; } }
          ]);
          loadMessages(false);
          return;
        }
        if (e.message === 'deleted' || e.message === 'not_found') { if (pp) { pp.node.remove(); delete S.pending[cid]; } toast(errText(e), 'error'); loadMessages(true); return; }
        if (!pp) return;
        // Network / server error: keep the bubble, retry with the SAME client_id (idempotent).
        pp.node.className = 'tm agent failed';
        pp.node._meta.textContent = (e.message === 'too_long' ? ERR_TEXT.too_long : 'Not sent') + ' · ';
        var rb = el('button', '', 'Retry', pp.node._meta); rb.type = 'button';
        rb.onclick = function () { sendReply(!!force, cid); };
        var db = el('button', '', 'Discard', pp.node._meta); db.type = 'button';
        db.onclick = function () { pp.node.remove(); delete S.pending[cid]; };
      });
    }

    function transferBanner(c) {
      var t = c.transfer, acts = [];
      var text;
      if (t.kind === 'offer') {
        if (t.for_me) {
          text = t.by + ' wants to hand you this chat. ' + (t.from ? t.from + ' keeps it' : 'It stays unassigned') + ' until you accept.';
          acts.push({ label: 'Accept', cls: 'primary sm', fn: function () { answerTransfer(t, true); } });
          acts.push({ label: 'Decline', fn: function () { answerTransfer(t, false); } });
        } else {
          text = 'Waiting for ' + t.to + ' to accept this chat. ' + (t.from ? (t.from_id === ME.id ? 'You keep' : t.from + ' keeps') + ' it until then.' : '');
        }
      } else {
        if (t.can_answer && !t.by_me) {
          text = t.by + ' asks for this chat.';
          acts.push({ label: 'Hand over', cls: 'primary sm', fn: function () { answerTransfer(t, true); } });
          acts.push({ label: 'Decline', fn: function () { answerTransfer(t, false); } });
        } else {
          text = (t.by_me ? 'You asked ' : t.by + ' asked ') + (t.from || 'the owner') + ' for this chat. Waiting for an answer.';
        }
      }
      if (t.note) text += ' “' + t.note + '”';
      if (t.can_cancel && !(t.for_me && t.kind === 'offer')) acts.push({ label: t.by_me ? 'Withdraw' : 'Cancel', fn: function () { cancelTransfer(t); } });
      showBanner('info', 'user-check', text, acts);
    }
    function afterTransfer() { loadMessages(false); loadList(); }
    function answerTransfer(t, accept) {
      api('transfer_answer', { id: t.id, accept: accept ? 1 : 0 }, 'POST').then(function () {
        toast(accept ? (t.kind === 'offer' ? 'This chat is now yours' : 'Chat handed to ' + t.to) : 'Declined');
        afterTransfer();
      }, function (e) { toast(e.message === 'stale' || e.message === 'not_pending' ? 'This handover is no longer valid.' : 'Could not answer. ' + errText(e), 'error'); afterTransfer(); });
    }
    function cancelTransfer(t) {
      api('transfer_cancel', { id: t.id }, 'POST').then(function () { toast('Handover withdrawn'); afterTransfer(); },
        function (e) { toast('Could not cancel. ' + errText(e), 'error'); afterTransfer(); });
    }
    function requestChat(b) {
      busy(b, true);
      api('request_chat', { conversation_id: S.conv }, 'POST').then(function () {
        toast('Request sent to ' + (S.data.assigned_to || 'the owner') + '. You’ll be notified when they answer.');
        afterTransfer();
      }, function (e) { busy(b, false); toast(e.message === 'transfer_pending' ? 'A handover for this chat is already waiting for an answer.' : 'Could not send the request. ' + errText(e), 'error'); afterTransfer(); });
    }
    function takeOver(b) {
      confirmDialog({ title: 'Take over this chat?', ok: 'Take over', body: (S.data.assigned_to || 'The current agent') + ' will no longer be able to reply. The change is shown in the activity log.' }).then(function (ok) {
        if (!ok) return;
        if (b) busy(b, true);
        api('take_over', { conversation_id: S.conv }, 'POST').then(function () { toast('The chat is now yours'); afterTransfer(); },
          function (e) { if (b) busy(b, false); toast('Could not take over. ' + errText(e), 'error'); afterTransfer(); });
      });
    }
    function handOver(b) {
      var c = S.data, cur = c.assigned_user_id || 0, owner = cur === ME.id;
      var choices = c.team.filter(function (m) { return m.id !== ME.id && m.id !== cur; }).map(function (m) {
        return { value: m.id, label: m.name, hint: m.online ? 'Online now' : 'Offline — gets a phone notification', dot: m.online ? 'on' : 'off' };
      });
      if (owner) choices.push({ value: 0, label: 'Nobody — put it back in Unassigned', hint: 'The next person who opens it becomes the owner' });
      if (!choices.length) { toast('Nobody else is on this project\'s team yet. Add agents under Projects.'); return; }
      confirmDialog({
        title: 'Hand this chat over', ok: 'Hand over', icon: 'handover',
        body: cur ? (owner ? 'You' : c.assigned_to) + ' keep' + (owner ? '' : 's') + ' the chat until the colleague accepts. They get a notification.' : 'The colleague gets a notification and must accept.',
        choices: choices
      }).then(function (v) {
        if (v === false) return;
        var to = +v, name = (c.team.filter(function (m) { return m.id === to; })[0] || {}).name || 'them';
        if (to === 0) return assign(0, cur, b);
        busy(b, true);
        api('transfer', { conversation_id: S.conv, user_id: to }, 'POST').then(function () {
          toast('Sent to ' + name + '. You’ll be notified when they answer.');
          afterTransfer();
        }, function (e) {
          busy(b, false);
          toast(e.message === 'transfer_pending' ? 'A handover for this chat is already waiting for an answer.' : 'Could not hand over. ' + errText(e), 'error');
          afterTransfer();
        });
      });
    }
    function toggleStatus(b) {
      var next = S.data.status === 'open' ? 'closed' : 'open';
      busy(b, true);
      api('set_status', { conversation_id: S.conv, status: next }, 'POST').then(function () {
        toast(next === 'closed' ? 'Conversation closed' : 'Conversation reopened');
        loadMessages(false); loadList();
      }, function (e) { busy(b, false); toast('Could not update the conversation. ' + errText(e), 'error'); });
    }
    function assign(target, expect, b) {
      busy(b, true);
      api('assign', { conversation_id: S.conv, user_id: target, expect: expect }, 'POST').then(function () {
        toast(target === 0 ? 'Back in Unassigned — the next person who opens it gets it' : 'This chat is now yours');
        loadMessages(false); loadList();
      }, function (e) {
        busy(b, false);
        toast(e.message === 'conflict' ? 'Someone changed the owner a moment ago' + (e.data && e.data.assigned_to ? ' — it is now ' + e.data.assigned_to : '') + '.' : errText(e), 'error');
        loadMessages(false);
      });
    }
    function deleteConv(b) {
      var id = S.conv, name = V.name.textContent;
      confirmDialog({
        title: 'Delete this conversation?', ok: 'Move to Trash', danger: true,
        body: name + ' will move to the Trash and disappear from the visitor\'s chat. Messages and history are kept, and an admin can restore it.'
      }).then(function (ok) {
        if (!ok) return;
        busy(b, true);
        api('delete_conversation', { conversation_id: id }, 'POST').then(function (j) {
          if (rows[id]) { rows[id].remove(); delete rows[id]; }
          if (S.conv === id) closeView();
          toast('Conversation moved to Trash' + (j.retention_days ? ' (kept ' + j.retention_days + ' days)' : ''), {
            action: { label: 'Undo', fn: function () { restore(id, true); } }, timeout: 10000
          });
          loadList();
        }, function (e) { busy(b, false); toast('Could not delete. ' + errText(e), 'error'); });
      });
    }
    function restore(id, reopen) {
      return api('restore_conversation', { conversation_id: id }, 'POST').then(function () {
        toast('Conversation restored');
        loadList();
        if (reopen) { if (S.status === 'trash') { S.conv = 0; } open(id); }
      }, function (e) { toast('Could not restore. ' + errText(e), 'error'); });
    }
    function restoreConv(b) {
      var id = S.conv;
      busy(b, true);
      restore(id, false).then(function () {
        if (rows[id] && S.status === 'trash') { rows[id].remove(); delete rows[id]; }
        S.conv = 0; open(id);
      });
    }
    function purgeConv(b) {
      var id = S.conv;
      confirmDialog({
        title: 'Permanently delete?', ok: 'Delete forever', danger: true, typeText: 'DELETE',
        body: 'This erases the conversation, every message and its activity log from the database. It cannot be undone. The action is recorded in the audit log.'
      }).then(function (ok) {
        if (!ok) return;
        busy(b, true);
        api('purge_conversation', { conversation_id: id, confirm: 'DELETE' }, 'POST').then(function () {
          if (rows[id]) { rows[id].remove(); delete rows[id]; }
          closeView();
          toast('Conversation permanently deleted');
          loadList();
        }, function (e) { busy(b, false); toast('Could not delete. ' + errText(e), 'error'); });
      });
    }

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && V.info && V.info.classList.contains('open')) V.info.classList.remove('open');
    });

    loadList();
    if (S.conv0) open(S.conv0);

    return {
      active: function () { return true; },
      open: function (id) { open(id); },
      viewing: function () { return S.conv; },
      refresh: function (cid) { loadList(); if (S.conv && (!cid || cid === S.conv)) loadMessages(false); },
      onHeartbeat: function (j, prev) {
        if (S.conv && !S.data) return;
        if (S.conv && j.viewing === S.conv) renderPresence(j.viewers);
        if (prev && (prev.latest_visitor_id !== j.latest_visitor_id || prev.unread_msgs !== j.unread_msgs)) {
          loadList();
          if (S.conv) loadMessages(false);
        }
      }
    };
  }

  /* ================================================================== */
  /*  Live visitors: radar + list, details, invite to chat               */
  /* ================================================================== */
  $$('select[data-autosubmit]').forEach(function (s) { s.addEventListener('change', function () { s.form.submit(); }); });
  var liveRoot = $('[data-live]');
  if (liveRoot) initLive(liveRoot);

  function initLive(root) {
    var L = { project: +root.dataset.project || 0, view: store('lc_live_view') === 'list' ? 'list' : 'radar', list: [], byId: {}, sel: 0, skew: 0, timer: 0, busy: false, loaded: false };
    var radar = $('[data-radar]', root), dotsBox = $('[data-radar-dots]', root), radarWrap = $('[data-radar-wrap]', root);
    var listWrap = $('[data-live-list]', root), rowsBox = $('[data-live-rows]', root), empty = $('[data-live-empty]', root);
    var side = $('[data-live-side]', root), sum = $('[data-live-sum]', root), projSel = $('[data-live-project]', root);
    var dots = {}, rows = {};
    var STATUS = {
      chatting: ['Chatting', 'In a chat with your team'],
      invited: ['Invited', 'You invited them; waiting for an answer'],
      browsing: ['Browsing', 'Reading your website now'],
      idle: ['Tab in background', 'Your website is open in a tab they are not looking at'],
      left: ['Left', 'Has left the website']
    };

    function now() { return Date.now() + L.skew; }
    function onSite(v) { return Math.max(0, ((v.left_at ? new Date(v.left_at) : now()) - new Date(v.arrived_at)) / 1000); }
    function who(v) { return v.name || v.label; }
    function place(v) { var g = v.geo || {}; return [g.city, g.country].filter(Boolean).join(', '); }
    function initials(v) {
      if (v.geo && v.geo.cc && flag(v.geo.cc)) return flag(v.geo.cc);
      if (v.name) return v.name.split(/\s+/).filter(Boolean).slice(0, 2).map(function (w) { return w.charAt(0); }).join('').toUpperCase();
      return '';
    }
    function deviceText(v, brief) {
      var p = parseUA(v.user_agent), d = v.device || {};
      var b = p.browser && p.browser.replace(/ [\d.]+$/, '');
      return brief ? [p.type || (d.mobile ? 'Phone' : 'Computer'), b].filter(Boolean).join(' · ')
        : [p.type || (d.mobile ? 'Phone' : 'Computer'), p.browser, p.os].filter(Boolean).join(' · ');
    }
    function pageText(v) { return v.page_title || path(v.page_url) || '—'; }
    function hash(n) { n = (n * 2654435761) >>> 0; return n / 4294967296; }

    function setView(vw) {
      L.view = vw; store('lc_live_view', vw);
      $$('[data-live-view]', root).forEach(function (b) { var on = b.dataset.liveView === vw; b.classList.toggle('on', on); b.setAttribute('aria-selected', on ? 'true' : 'false'); });
      render();
    }
    $$('[data-live-view]', root).forEach(function (b) { b.onclick = function () { setView(b.dataset.liveView); }; });
    // The project last looked at opens again next time.
    if (root.dataset.pinned !== '1') {
      var last = +store('lc_live_project') || 0;
      if (last && last !== L.project && $('option[value="' + last + '"]', projSel)) { projSel.value = String(last); L.project = last; }
    }
    store('lc_live_project', L.project);
    projSel.onchange = function () {
      L.project = +projSel.value;
      store('lc_live_project', L.project);
      var u = new URL(location.href);
      u.searchParams.set('project', L.project);
      history.replaceState(null, '', u.pathname + u.search);
      load(true);
    };

    function load(force) {
      clearTimeout(L.timer);
      if (L.busy && !force) return;
      L.busy = true;
      api('live_visitors', { project_id: L.project }).then(function (j) {
        L.busy = false; L.loaded = true;
        L.skew = new Date(j.now) - Date.now();
        L.list = j.visitors.filter(function (v) { return v.status !== 'left'; }); L.byId = {};
        L.list.forEach(function (v) { L.byId[v.id] = v; });
        render();
        next();
      }, function () { L.busy = false; next(true); });
    }
    function next(failed) { L.timer = setTimeout(load, document.hidden ? 30000 : failed ? 15000 : 6000); }
    document.addEventListener('visibilitychange', function () { if (!document.hidden) load(); });

    function render() {
      // Only people on the website right now (the server deletes everyone who has left).
      var here = L.list.filter(function (v) { return v.status !== 'left'; });
      var n = function (s) { return here.filter(function (v) { return v.status === s; }).length; };
      sum.textContent = !L.loaded ? 'Looking for visitors…' : here.length
        ? here.length + (here.length === 1 ? ' person' : ' people') + ' on your website' + (L.project ? '' : 's') + ' now'
          + (n('chatting') ? ' · ' + n('chatting') + ' chatting' : '') + (n('invited') ? ' · ' + n('invited') + ' invited' : '')
        : 'Nobody on your website' + (L.project ? '' : 's') + ' right now';
      empty.hidden = !L.loaded || L.list.length > 0;
      radarWrap.hidden = L.view !== 'radar' || (L.loaded && !L.list.length);
      listWrap.hidden = L.view !== 'list' || !L.list.length;
      if (L.view === 'radar') renderRadar(here); else renderList();
      if (L.sel && !L.byId[L.sel]) closeSide();
      else if (L.sel) renderSide(L.byId[L.sel]);
    }

    /* ---------- radar ---------- */
    // [from s, to s, inner radius, outer radius]: new arrivals start on the outside and move in the longer they stay.
    var BANDS = [[0, 60, .76, .94], [60, 300, .54, .74], [300, 900, .32, .52], [900, Infinity, .1, .3]];
    function spot(v) {
      var t = onSite(v), b = BANDS[0];
      for (var i = 0; i < BANDS.length; i++) if (t >= BANDS[i][0] && t < BANDS[i][1]) b = BANDS[i];
      var f = b[1] === Infinity ? Math.min(1, (t - b[0]) / 3600) : (t - b[0]) / (b[1] - b[0]);
      var r = b[3] - (b[3] - b[2]) * Math.max(0, Math.min(1, f));
      var a = hash(v.id) * Math.PI * 2;
      return [r * Math.cos(a), r * Math.sin(a)];
    }
    function renderRadar(here) {
      var seen = {};
      // Spread out people who would sit on top of each other.
      var pts = here.map(function (v) { return { v: v, p: spot(v) }; });
      for (var k = 0; k < (pts.length > 150 ? 0 : 8); k++) pts.forEach(function (a) {
        pts.forEach(function (b) {
          if (a === b) return;
          var dx = a.p[0] - b.p[0], dy = a.p[1] - b.p[1], d = Math.sqrt(dx * dx + dy * dy) || .001;
          if (d < .13) { var m = (.13 - d) / 2 / d; a.p[0] += dx * m; a.p[1] += dy * m; }
        });
      });
      pts.forEach(function (x) {
        var v = x.v;
        seen[v.id] = 1;
        var d = dots[v.id];
        if (!d) {
          d = dots[v.id] = el('button', 'rdot', null, dotsBox);
          d.type = 'button';
          d._face = el('span', 'rface', null, d);
          d._tip = el('span', 'rtip', null, d);
          d.onclick = function () { select(v.id); };
        }
        var r = Math.sqrt(x.p[0] * x.p[0] + x.p[1] * x.p[1]);
        if (r > .95) { x.p[0] *= .95 / r; x.p[1] *= .95 / r; }
        d.style.left = (50 + x.p[0] * 50) + '%';
        d.style.top = (50 + x.p[1] * 50) + '%';
        d.className = 'rdot ' + v.status + (v.chat_open ? ' open' : '') + (L.sel === v.id ? ' sel' : '')
          + (x.p[1] < -.25 ? ' tip-below' : '') + (x.p[0] > .4 ? ' tip-left' : x.p[0] < -.4 ? ' tip-right' : '');
        var ini = initials(v);
        if (d._face.textContent !== ini) d._face.textContent = ini;
        d._face.classList.toggle('anon', !ini);
        d.style.setProperty('--pc', v.brand_color || '#6A36AE');
        d._tip.textContent = who(v) + (place(v) ? ' · ' + place(v) : '') + '\n' + pageText(v) + '\n' + dur(onSite(v)) + ' on site · ' + STATUS[v.status][0];
        d.setAttribute('aria-label', who(v) + ', ' + STATUS[v.status][0] + ', ' + dur(onSite(v)) + ' on the site' + (place(v) ? ', ' + place(v) : ''));
      });
      Object.keys(dots).forEach(function (id) { if (!seen[id]) { dots[id].remove(); delete dots[id]; } });
    }

    /* ---------- list ---------- */
    function renderList() {
      var seen = {}, order = L.list.slice().sort(function (a, b) {
        var la = a.status === 'left' ? 1 : 0, lb = b.status === 'left' ? 1 : 0;
        return la - lb || new Date(a.arrived_at) - new Date(b.arrived_at);
      });
      order.forEach(function (v, i) {
        seen[v.id] = 1;
        var tr = rows[v.id];
        if (!tr) {
          tr = rows[v.id] = el('tr', 'lrow');
          tr.tabIndex = 0;
          tr.onclick = function (e) { if (!e.target.closest('button,a')) select(v.id); };
          tr.onkeydown = function (e) { if (e.key === 'Enter' && e.target === tr) select(v.id); };
        }
        fillRow(tr, v);
        if (rowsBox.children[i] !== tr) rowsBox.insertBefore(tr, rowsBox.children[i] || null);
      });
      Object.keys(rows).forEach(function (id) { if (!seen[id]) { rows[id].remove(); delete rows[id]; } });
    }
    function fillRow(tr, v) {
      var sig = JSON.stringify([v.status, v.name, v.page_url, v.page_title, v.geo, v.chat_open, v.invite && v.invite.state, Math.floor(onSite(v) / 30), L.sel === v.id]);
      if (tr._sig === sig) return;
      tr._sig = sig;
      tr.className = 'lrow ' + v.status + (L.sel === v.id ? ' sel' : '');
      tr.textContent = '';
      var c1 = el('td', 'lv-who', null, tr);
      var av = el('span', 'lv-av ' + v.status, initials(v) || null, c1);
      if (!initials(v)) icon('user', av);
      var nm = el('span', 'lv-nm', null, c1);
      el('strong', '', who(v), nm);
      el('small', '', [place(v), v.visits > 1 ? 'Visit ' + v.visits : 'New visitor', L.project ? '' : v.project_name].filter(Boolean).join(' · '), nm);
      var c2 = el('td', 'lv-page', null, tr);
      var a = el('a', '', pageText(v), c2); a.href = v.page_url || '#'; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.title = v.page_url || '';
      el('small', '', v.pages + (v.pages === 1 ? ' page' : ' pages') + ' this visit', c2);
      el('td', 'lv-time', dur(onSite(v)), tr);
      el('td', 'lv-src', sourceName(v.ref, v.utm).replace(/ — .*/, ''), tr);
      el('td', 'lv-dev', deviceText(v, true), tr).title = deviceText(v);
      var st = el('td', '', null, tr);
      var pill = el('span', 'lv-pill ' + v.status, null, st);
      el('i', 'lv-c ' + v.status, null, pill);
      pill.appendChild(document.createTextNode(STATUS[v.status][0] + (v.status === 'browsing' && v.chat_open ? ' · chat open' : '')));
      pill.title = STATUS[v.status][1];
      actionBtn(el('td', 'lv-act', null, tr), v, true);
    }
    function actionBtn(box, v, small) {
      if (v.conversation_id) {
        var a = el('a', 'btn ' + (small ? 'ghost sm' : 'primary'), null, box);
        a.href = 'inbox.php?c=' + v.conversation_id;
        icon('message', a); el('span', 'lbl', 'Open chat', a);
        a.title = 'Open chat';
        return a;
      }
      if (v.status === 'left') return null;
      var b = btn(v.status === 'invited' ? 'Invite again' : 'Invite to chat', small ? 'ghost sm' : 'primary', 'send', box);
      b.title = v.status === 'invited' ? 'Invite again' : 'Invite to chat';
      b.onclick = function (e) { e.stopPropagation(); inviteDialog(v); };
      return b;
    }

    /* ---------- details panel ---------- */
    function select(id) {
      L.sel = id;
      side.hidden = false;
      root.classList.add('has-side');
      render();
      var f = $('.lv-side-close', side); if (f && window.innerWidth < 900) f.focus();
    }
    function closeSide() {
      L.sel = 0; side.hidden = true; side.textContent = ''; side._sig = '';
      root.classList.remove('has-side');
      Object.keys(dots).forEach(function (k) { dots[k].classList.remove('sel'); });
    }
    function renderSide(v) {
      var sig = JSON.stringify(v) + Math.floor(onSite(v) / 15);
      if (side._sig === sig) return;
      side._sig = sig;
      var keep = side.scrollTop;
      side.textContent = '';
      var x = btn('', 'ghost sm lv-side-close', 'x', side, 'Close details');
      x.onclick = closeSide;
      var top = el('div', 'lv-side-top', null, side);
      var av = el('span', 'lv-av big ' + v.status, initials(v) || null, top);
      if (!initials(v)) icon('user', av);
      var tt = el('div', '', null, top);
      el('h2', '', who(v), tt);
      if (v.email) el('div', 'muted small', v.email, tt);
      var pill = el('span', 'lv-pill ' + v.status, null, tt);
      el('i', 'lv-c ' + v.status, null, pill);
      pill.appendChild(document.createTextNode(STATUS[v.status][1]));
      var acts = el('div', 'lv-side-acts', null, side);
      actionBtn(acts, v, false);
      if (v.invite && (v.invite.state === 'sent' || v.invite.state === 'seen' || v.invite.state === 'dismissed') && !v.conversation_id) {
        var iv = el('div', 'lv-invite ' + v.invite.state, null, side);
        el('strong', '', v.invite.state === 'dismissed' ? 'They closed the invite' : v.invite.state === 'seen' ? 'Invite shown to them' : 'Invite sent — not shown yet', iv);
        el('p', '', '“' + v.invite.body + '”', iv);
        el('small', 'muted', (v.invite.by || 'Someone') + ' · ' + ago(v.invite.at), iv);
      }
      var dl = el('dl', 'lv-facts', null, side);
      function fact(k, val, ic) { if (!val) return null; var dt = el('dt', '', null, dl); if (ic) icon(ic, dt); dt.appendChild(document.createTextNode(k)); return el('dd', '', val, dl); }
      var dt0 = el('dt', '', null, dl); icon('eye', dt0); dt0.appendChild(document.createTextNode(v.status === 'left' ? 'Last page' : 'Now reading'));
      var dd0 = el('dd', '', null, dl);
      var pa = el('a', '', pageText(v), dd0); pa.href = v.page_url || '#'; pa.target = '_blank'; pa.rel = 'noopener noreferrer';
      if (v.page_url) el('small', 'muted', short(v.page_url), dd0);
      fact('On the site', dur(onSite(v)) + (v.status === 'left' ? ' (left ' + ago(v.left_at) + ')' : ''), 'clock');
      fact('Visits', v.visits > 1 ? 'Returning — visit number ' + v.visits : 'First visit', 'restore');
      fact('Came from', sourceName(v.ref, v.utm), 'link');
      var g = v.geo || {};
      fact('Location', (flag(g.cc) ? flag(g.cc) + ' ' : '') + ([g.city, g.region, g.country].filter(uniq).filter(Boolean).join(', ') || 'Looking up…'), 'globe');
      if (g.vpn) fact('Network', 'VPN, proxy or data centre' + (g.org ? ' (' + g.org + ')' : ''), 'alert');
      else if (g.org) fact('Network', g.org, 'wifi-off');
      fact('Device', deviceText(v), (v.device && v.device.mobile) ? 'smartphone' : 'monitor');
      if (v.device && v.device.lang) fact('Language', v.device.lang + (v.device.tz ? ' · ' + v.device.tz : ''), 'globe');
      if (!L.project) fact('Website', v.project_name, 'grid');
      if (v.ip) fact('IP address', v.ip, 'info');
      if (v.page_list && v.page_list.length) {
        el('h3', 'lv-h', 'Pages this visit', side);
        var ol = el('ol', 'lv-pages', null, side);
        v.page_list.slice().reverse().forEach(function (p) {
          var li = el('li', '', null, ol);
          var a = el('a', '', p.t || path(p.u), li); a.href = p.u; a.target = '_blank'; a.rel = 'noopener noreferrer';
          el('small', 'muted', dur(p.s), li);
        });
      }
      side.scrollTop = keep;
    }
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && L.sel && !$('dialog[open]')) closeSide(); });

    /* ---------- invite ---------- */
    var dlg = $('[data-invite-modal]'), body = $('[data-invite-body]', dlg), quick = $('[data-invite-quick]', dlg);
    var me = (root.dataset.me || '').split(/\s+/)[0];
    function inviteDialog(v) {
      $('[data-invite-title]', dlg).textContent = 'Invite ' + who(v) + ' to chat';
      $('[data-invite-sub]', dlg).textContent = 'Reading: ' + pageText(v);
      var pg = pageText(v);
      var opts = [
        'Hi there! 👋 I\'m ' + me + ' from ' + v.project_name + '. Can I help you find anything?',
        'Hi! I see you\'re looking at “' + pg.slice(0, 60) + '”. Any questions I can answer?',
        'Hello! If you have a question, I\'m right here and happy to help.'
      ];
      body.value = opts[0];
      quick.textContent = '';
      opts.forEach(function (t, i) {
        var q = btn(i === 0 ? 'Friendly hello' : i === 1 ? 'About this page' : 'Short and simple', 'ghost sm', null, quick);
        q.onclick = function () { body.value = t; body.focus(); };
      });
      dlg._v = v;
      dlg.showModal();
      body.focus();
      body.setSelectionRange(body.value.length, body.value.length);
    }
    $('[data-invite-cancel]', dlg).onclick = function () { dlg.close(); };
    body.onkeydown = function (e) { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $('[data-invite-form]', dlg).requestSubmit(); } };
    $('[data-invite-form]', dlg).onsubmit = function (e) {
      e.preventDefault();
      var v = dlg._v, text = body.value.trim(), b = $('[data-invite-send]', dlg);
      if (!text) { body.focus(); return; }
      busy(b, true);
      api('invite_visitor', { visitor_id: v.id, body: text }, 'POST').then(function () {
        busy(b, false); dlg.close();
        toast('Invite sent to ' + who(v) + '. If they answer, the chat comes to you.');
        load(true);
      }, function (err) {
        busy(b, false);
        var m = err.message === 'visitor_left' ? who(v) + ' has just left the website.' : err.message === 'already_chatting' ? who(v) + ' is already in a chat.' : errText(err);
        toast('Could not send the invite. ' + m, 'error');
        if (err.message !== 'network') { dlg.close(); load(true); }
      });
    };

    // Time on site ticks every second without asking the server.
    setInterval(function () {
      if (document.hidden || !L.loaded) return;
      if (L.view === 'list') L.list.forEach(function (v) { var tr = rows[v.id]; if (tr && tr.children[2]) tr.children[2].textContent = dur(onSite(v)); });
      else renderRadar(L.list.filter(function (v) { return v.status !== 'left'; }));
    }, 1000);

    setView(L.view);
    load(true);
  }
})();
