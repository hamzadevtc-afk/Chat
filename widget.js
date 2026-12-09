/*! Live Chat widget v2.6.0 - vanilla JS, Shadow DOM, no dependencies */
(function () {
  'use strict';
  var S = document.currentScript;
  if (!S || !S.src) return;
  var KEY = S.getAttribute('data-key') || '';
  var PREVIEW = S.hasAttribute('data-preview');
  var API = new URL('api/widget.php', S.src).href;
  var REG = window.__lcw = window.__lcw || {};
  if (REG[KEY]) return;
  REG[KEY] = 1;

  /* ---------- storage (localStorage with in-memory fallback) ---------- */
  var mem = {}, PFX = 'lcw_' + KEY + '_';
  function get(k, ss) {
    try { var v = (ss ? sessionStorage : localStorage).getItem(PFX + k); if (v !== null) return v; } catch (e) {}
    return k in mem ? mem[k] : null;
  }
  function put(k, v, ss) {
    mem[k] = v;
    try { var st = ss ? sessionStorage : localStorage; v == null ? st.removeItem(PFX + k) : st.setItem(PFX + k, v); } catch (e) {}
  }

  /* ---------- state ---------- */
  var C = null, online = true, isOpen = false;
  var token = get('t'), readId = +get('r') || 0, lastId = 0, firstId = 0, agentRead = 0;
  var vName = get('n') || '', vEmail = get('e') || '', skipped = get('s') === '1';
  var seen = {}, agentIds = [], pending = [], formRequired = false, failed = [];
  var timer = 0, fails = 0, inflight = false, loaded = false, more = false, grTimer = 0;
  var outbox = [], sending = false, retryT = 0, retries = 0;
  var MOBILE = function () { return window.innerWidth <= 480; };

  /*
   * ---------- visitor journey ----------
   * Kept in this browser only (localStorage): visits, where this visit came from, the pages
   * read and the active seconds on each (a page left in the background, or idle for 2 minutes,
   * stops counting). It reaches the server only once the visitor is in a chat.
   */
  var PASS = '', CF_KEY = '', hpField = null;
  var J = (function () {
    var GAP = 30 * 60000, IDLE = 120000, TICK = 5000, MAXP = 60;
    var act = Date.now(), cur = null, dirty = true, dev = device();
    function cut(v, n) { v = String(v || ''); return v.length > n ? v.slice(0, n) : v; }
    function url(u) { // drop the fragment and tracking noise; keep the path and query
      try { var x = new URL(u, location.href); x.hash = ''; return cut(x.href, 400); } catch (e) { return ''; }
    }
    function load() {
      var j = null;
      try { j = JSON.parse(get('j') || 'null'); } catch (e) {}
      return j && typeof j === 'object' && j.session ? j : null;
    }
    function utm() {
      var q = new URLSearchParams(location.search), o = {};
      ['source', 'medium', 'campaign', 'term', 'content'].forEach(function (k) { var v = q.get('utm_' + k); if (v) o[k] = cut(v, 100); });
      if (!o.source) {
        if (q.get('gclid') || q.get('gbraid') || q.get('wbraid')) { o.source = 'Google Ads'; o.medium = o.medium || 'cpc'; }
        else if (q.get('msclkid')) { o.source = 'Microsoft Ads'; o.medium = o.medium || 'cpc'; }
        else if (q.get('fbclid')) o.source = 'Facebook';
        else if (q.get('ttclid')) o.source = 'TikTok Ads';
        else if (q.get('li_fat_id')) o.source = 'LinkedIn Ads';
      }
      return o;
    }
    function device() {
      var n = navigator, d = {
        sw: screen.width, sh: screen.height, vw: window.innerWidth, vh: window.innerHeight,
        dpr: window.devicePixelRatio || 1, lang: n.language || '', langs: (n.languages || []).join(', '),
        tz: '', tzo: -new Date().getTimezoneOffset(), touch: (n.maxTouchPoints || 0) > 0,
        platform: (n.userAgentData && n.userAgentData.platform) || n.platform || '',
        model: '', mobile: n.userAgentData ? !!n.userAgentData.mobile : /Mobi|Android|iPhone/i.test(n.userAgent)
      };
      try { d.tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) {}
      try {
        n.userAgentData.getHighEntropyValues(['model', 'platformVersion']).then(function (v) {
          if (v.model) d.model = cut(v.model, 60);
          if (v.platformVersion && d.platform) d.platform = cut(d.platform + ' ' + v.platformVersion, 60);
          dirty = true;
        }, function () {});
      } catch (e) {}
      return d;
    }
    function save(j) { put('j', JSON.stringify(j)); }
    // Read, change, write back at once: other tabs of the same site share the record.
    function extRef() {
      try { if (document.referrer && new URL(document.referrer).host !== location.host) return url(document.referrer); } catch (e) {}
      return '';
    }
    function edit(fn, arriving) {
      var now = Date.now(), j = load(), u = arriving ? utm() : null, r = arriving ? extRef() : '';
      // Like analytics tools: arriving from another website or a new campaign link starts a new visit.
      var fresh = j && arriving && ((r && r !== j.session.ref) || (u.source && JSON.stringify(u) !== JSON.stringify(j.session.utm || {})));
      if (!j || fresh || now - (j.last || 0) > GAP) {
        var p = j || { visits: 0, first: now, total_time: 0, total_pages: 0, prev: [] };
        if (j) {
          var sec = 0; j.session.pages.forEach(function (x) { sec += x.s; });
          p.prev = (p.prev || []).concat([{ start: j.session.start, ref: j.session.ref, land: j.session.land, pages: j.session.pages.length, s: sec }]).slice(-10);
        }
        p.visits = (p.visits || 0) + 1;
        p.session = { start: now, ref: extRef(), land: url(location.href), utm: u || utm(), pages: [] };
        j = p;
        cur = null;
      }
      fn(j, now);
      j.last = now;
      save(j);
      dirty = true;
      return j;
    }
    var loaded = false;
    function page() {
      var u = url(location.href);
      if (cur && cur.u === u) return;
      var arriving = !loaded; loaded = true; // a real page load, not an in-page address change
      edit(function (j, now) {
        cur = { u: u, t: cut(document.title, 120), at: now, s: 0 };
        j.session.pages.push(cur);
        if (j.session.pages.length > MAXP) j.session.pages = j.session.pages.slice(-MAXP);
        j.total_pages = (j.total_pages || 0) + 1;
      }, arriving);
    }
    function tick() {
      if (document.hidden || Date.now() - act > IDLE || !cur) return;
      edit(function (j) {
        var mine = null;
        j.session.pages.forEach(function (x) { if (x.at === cur.at && x.u === cur.u) mine = x; });
        if (!mine) { mine = cur; j.session.pages.push(mine); } // a new visit began in another tab
        mine.s += TICK / 1000;
        if (document.title && mine.t !== document.title) mine.t = cut(document.title, 120); // pages that set their title late
        cur = mine;
        j.total_time = (j.total_time || 0) + TICK / 1000;
      });
    }
    function seen() { act = Date.now(); }
    ['pointerdown', 'pointermove', 'keydown', 'scroll', 'touchstart', 'wheel'].forEach(function (e) {
      window.addEventListener(e, seen, { passive: true, capture: true });
    });
    document.addEventListener('visibilitychange', function () { if (!document.hidden) { seen(); page(); } });
    // Single-page sites change the address without loading a page.
    ['pushState', 'replaceState'].forEach(function (m) {
      var o = history[m];
      if (typeof o === 'function') history[m] = function () { var r = o.apply(this, arguments); setTimeout(page, 0); return r; };
    });
    window.addEventListener('popstate', function () { setTimeout(page, 0); });
    if (!PREVIEW) { page(); setInterval(tick, TICK); }
    return {
      // The journey as the server takes it; null when nothing changed since the last send.
      info: function (force) {
        if (!dirty && !force) return null;
        var j = load();
        if (!j) return null;
        dirty = false;
        var o = { visits: j.visits, first: j.first, total_time: j.total_time, total_pages: j.total_pages, session: j.session, prev: j.prev || [], device: dev };
        var s = JSON.stringify(o);
        while (s.length > 20000 && o.session.pages.length > 1) { o.session.pages = o.session.pages.slice(Math.ceil(o.session.pages.length / 4)); s = JSON.stringify(o); }
        return s;
      },
      changed: function () { dirty = true; }
    };
  })();
  var lastInfo = 0;
  function infoForPoll() { // at most every 30 s
    if (Date.now() - lastInfo < 30000) return null;
    var i = J.info();
    if (i) lastInfo = Date.now();
    return i;
  }
  // When the visitor leaves a page, the time read on it is sent once more, and the team sees
  // the visitor as gone (red) until another page of the site checks in again.
  window.addEventListener('pagehide', function () {
    if (!token || PREVIEW || !navigator.sendBeacon) return;
    var p = new URLSearchParams();
    p.append('key', KEY); p.append('token', token); p.append('info', J.info(true) || ''); p.append('left', '1');
    try { navigator.sendBeacon(API + '?action=track', p); } catch (e) {}
  });

  /*
   * ---------- Cloudflare Turnstile (only when the site owner set it up) ----------
   * Its script and box live in the page, outside the chat's Shadow DOM, which it can't render in.
   * Mostly invisible; a "Verify you are human" box shows above the chat only when Cloudflare
   * is unsure. Each new chat gets a fresh, single-use token.
   */
  var cfBox = null, cfWid = null, cfWait = null, cfLoading = null;
  function cfLoad(cb) {
    if (window.turnstile) return cb(true);
    if (cfLoading) return cfLoading.push(cb);
    cfLoading = [cb];
    var sc = document.createElement('script');
    sc.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    sc.async = true;
    sc.onload = function () { var l = cfLoading; cfLoading = null; l.forEach(function (f) { f(!!window.turnstile); }); };
    sc.onerror = function () { var l = cfLoading; cfLoading = null; sc.remove(); l.forEach(function (f) { f(false); }); };
    document.head.appendChild(sc);
  }
  function cfToken(cb) {
    if (!CF_KEY) return cb('');
    cfLoad(function (ok) {
      if (!ok) return cb('');
      var done = false;
      function fin(t) { if (done) return; done = true; clearTimeout(tm); cfWait = null; if (cfBox) cfBox.style.display = 'none'; cb(t || ''); }
      var tm = setTimeout(function () { fin(''); }, 60000); // time to tick the box if one is shown
      cfWait = fin;
      try {
        if (!cfBox) {
          cfBox = document.createElement('div');
          cfBox.setAttribute('style', 'position:fixed;z-index:2147483647;right:16px;bottom:96px;display:none');
          document.body.appendChild(cfBox);
          cfWid = window.turnstile.render(cfBox, {
            sitekey: CF_KEY, appearance: 'interaction-only', execution: 'execute',
            callback: function (t) { if (cfWait) cfWait(t); },
            'error-callback': function () { if (cfWait) cfWait(''); return true; },
            'expired-callback': function () {},
            'before-interactive-callback': function () { cfBox.style.display = 'block'; },
            'after-interactive-callback': function () { cfBox.style.display = 'none'; }
          });
        } else window.turnstile.reset(cfWid);
        window.turnstile.execute(cfBox);
      } catch (e) { fin(''); }
    });
  }

  /* ---------- helpers ---------- */
  function h(tag, cls, parent, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    if (parent) parent.appendChild(e);
    return e;
  }
  var ICONS = {
    chat: 'M20 2H4a2 2 0 0 0-2 2v18l4-4h14a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2z',
    dots: 'M20 2H4a2 2 0 0 0-2 2v18l4-4h14a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2zM8 11.5a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zm4 0a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3zm4 0a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3z',
    help: 'M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 17h-2v-2h2v2zm2.07-7.75-.9.92C13.45 12.9 13 13.5 13 15h-2v-.5c0-1.1.45-2.1 1.17-2.83l1.24-1.26A2 2 0 1 0 10 9H8a4 4 0 1 1 8 0c0 .88-.36 1.68-.93 2.25z',
    headset: 'M12 1a9 9 0 0 0-9 9v7a3 3 0 0 0 3 3h3v-8H5v-2a7 7 0 0 1 14 0v2h-4v8h4v1h-7v2h6a3 3 0 0 0 3-3V10a9 9 0 0 0-9-9z',
    close: 'M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z',
    send: 'M2.01 21 23 12 2.01 3 2 10l15 2-15 2z'
  };
  function svg(name) { // static constants only
    return '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" d="' + ICONS[name] + '"/></svg>';
  }
  function fmt(iso) {
    var d = iso ? new Date(iso) : new Date();
    if (isNaN(d)) return '';
    var t = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    return d.toDateString() === new Date().toDateString() ? t : d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ', ' + t;
  }
  function cid() {
    var a = new Uint8Array(12), s = '';
    try { crypto.getRandomValues(a); } catch (e) { for (var i = 0; i < 12; i++) a[i] = Math.random() * 256; }
    for (var j = 0; j < 12; j++) s += ('0' + a[j].toString(16)).slice(-2);
    return s;
  }
  var URL_RE = /\bhttps?:\/\/[^\s<>"']+/gi;
  function linkify(el, text) { // textContent + safe anchors, never innerHTML
    var i = 0, m;
    URL_RE.lastIndex = 0;
    while ((m = URL_RE.exec(text))) {
      var u = m[0].replace(/[.,!?;:)\]]+$/, '');
      if (m.index > i) el.appendChild(document.createTextNode(text.slice(i, m.index)));
      var a = h('a', '', el, u);
      a.href = u; a.target = '_blank'; a.rel = 'noopener nofollow';
      i = m.index + u.length;
      URL_RE.lastIndex = i;
    }
    if (i < text.length) el.appendChild(document.createTextNode(text.slice(i)));
  }
  function req(action, data, cb) {
    var url = API + '?action=' + action, opt = { method: 'GET', credentials: 'omit' };
    if (data) {
      var p = new URLSearchParams();
      p.append('key', KEY);
      for (var k in data) if (data[k] != null) p.append(k, data[k]);
      opt.method = 'POST';
      opt.body = p;
    } else url += '&key=' + encodeURIComponent(KEY);
    var ctl = window.AbortController ? new AbortController() : null, to;
    if (ctl) { opt.signal = ctl.signal; to = setTimeout(function () { ctl.abort(); }, 15000); }
    fetch(url, opt)
      .then(function (r) { return r.json(); })
      .then(function (j) { clearTimeout(to); if (j && j.ok) net(true); else if (off) off.hidden = true; cb(j && j.ok ? null : (j && j.error) || 'error', j); },
        function () { clearTimeout(to); net(false); cb('network'); });
  }
  var actx;
  function ding() {
    if (!C || C.sound !== 'on') return;
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      if (actx.state !== 'running') return; // browsers block sound until the visitor interacts
      var o = actx.createOscillator(), g = actx.createGain(), t = actx.currentTime;
      o.type = 'sine'; o.frequency.setValueAtTime(880, t); o.frequency.setValueAtTime(1175, t + 0.09);
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.15, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
      o.connect(g); g.connect(actx.destination); o.start(t); o.stop(t + 0.4);
    } catch (e) {}
  }
  function unlockAudio() { try { actx = actx || new (window.AudioContext || window.webkitAudioContext)(); if (actx.state !== 'running') actx.resume(); } catch (e) {} }

  /* ---------- styles ---------- */
  var CSS =
    ':host{all:initial}*{box-sizing:border-box;margin:0;padding:0;font:inherit;color:inherit}[hidden]{display:none!important}' +
    '.w{font-family:var(--ff);font-size:14px;line-height:1.45;color:var(--pt);-webkit-font-smoothing:antialiased}' +
    'button{cursor:pointer;border:0;background:none}button:focus-visible,a:focus-visible,input:focus-visible,textarea:focus-visible{outline:2px solid var(--bc);outline-offset:2px}' +
    '.launcher{position:fixed;bottom:var(--oy);right:var(--ox);z-index:var(--z);width:var(--ls);height:var(--ls);border-radius:50%;background:var(--lb);color:var(--li);display:flex;align-items:center;justify-content:center;box-shadow:0 6px 24px rgba(0,0,0,.2);transition:transform .2s cubic-bezier(.2,.8,.2,1),filter .15s,box-shadow .2s;animation:lIn .45s cubic-bezier(.2,.8,.2,1)}' +
    '.open .launcher{background:var(--lob);color:var(--loi)}' +
    '.launcher:hover{transform:scale(1.06);box-shadow:0 10px 30px rgba(0,0,0,.24)}.launcher:active{transform:scale(.96)}' +
    '.send:hover,.btn:hover,.lbl:hover{filter:brightness(1.1)}.send:active,.btn:active{filter:brightness(.9)}' +
    '.launcher svg{width:46%;height:46%;animation:ic .25s ease}.launcher img{width:100%;height:100%;border-radius:50%;object-fit:cover}' +
    '.badge{position:absolute;top:-3px;right:-3px;min-width:20px;height:20px;padding:0 6px;border-radius:10px;background:var(--bd);color:#fff;font-size:12px;font-weight:700;line-height:20px;text-align:center;animation:pop .3s cubic-bezier(.2,.8,.2,1)}' +
    '.lbl{position:fixed;z-index:var(--z);bottom:calc(var(--oy) + var(--ls)/2 - 18px);right:calc(var(--ox) + var(--ls) + 10px);height:36px;padding:0 16px;border-radius:18px;background:var(--pb);color:var(--pt);font-weight:600;box-shadow:0 4px 18px rgba(0,0,0,.15);white-space:nowrap;animation:fade .3s}' +
    '.gr{position:fixed;z-index:var(--z);bottom:calc(var(--oy) + var(--ls) + 14px);right:var(--ox);width:max-content;max-width:min(300px,calc(100vw - var(--ox)*2));background:var(--pb);color:var(--pt);border-radius:min(16px,var(--r) + 4px);padding:14px 40px 14px 14px;box-shadow:0 10px 36px rgba(0,0,0,.18);cursor:pointer;transform-origin:bottom right;animation:grIn .4s cubic-bezier(.2,.8,.2,1);overflow-wrap:anywhere;width:300px}' +
    '.gr .who{display:flex;align-items:center;gap:10px;margin-bottom:8px}' +
    '.av{width:36px;height:36px;border-radius:50%;flex:none;background:var(--avb);color:var(--avt);display:flex;align-items:center;justify-content:center;font-weight:700;font-size:13px;letter-spacing:.02em;position:relative}' +
    '.av img{width:100%;height:100%;border-radius:50%;object-fit:cover}.hd .av{width:42px;height:42px;font-size:15px;background:var(--hab)}' +
    /* online dot: large, white ring, soft pulse while online */
    '.od{position:absolute;right:-2px;bottom:-2px;width:13px;height:13px;border-radius:50%;background:var(--on);border:2.5px solid #fff;box-sizing:border-box}' +
    '.od::after,.ldot::after,.dot::after{content:"";position:absolute;inset:-3px;border-radius:50%;border:2px solid var(--on);opacity:0;animation:pulse 2.2s ease-out infinite}' +
    '.away .od,.away .ldot,.away .dot{background:var(--aw)}.away .od::after,.away .ldot::after,.away .dot::after{display:none}' +
    '.gr .wn{font-weight:600;font-size:13px;line-height:1.2}.gr .ws{font-size:11.5px;opacity:.6}.gr .gt{white-space:pre-wrap;line-height:1.45}.gr .go{display:inline-block;margin-top:10px;font-weight:600;font-size:13px;color:var(--bc)}' +
    '.gb{position:absolute;top:-3px;right:-3px;min-width:20px;height:20px;border-radius:10px;background:var(--bd);color:#fff;font-size:12px;font-weight:700;line-height:20px;text-align:center;animation:pop .3s cubic-bezier(.2,.8,.2,1);box-shadow:0 0 0 2px var(--pb)}' +
    '.gr::after{content:"";position:absolute;bottom:-6px;right:calc(var(--ls)/2 - 6px);width:12px;height:12px;background:var(--pb);transform:rotate(45deg);border-radius:0 0 3px 0}' +
    '.gr.out{animation:grOut .2s ease forwards}.gr .x{position:absolute;top:6px;right:6px;width:28px;height:28px;color:var(--pt);opacity:.6}.gr .x:hover{opacity:1;background:rgba(127,127,127,.12);background:color-mix(in srgb,var(--pt) 8%,transparent)}.gr .x svg{width:16px;height:16px}' +
    '.left .launcher{right:auto;left:var(--ox)}.left .lbl{right:auto;left:calc(var(--ox) + var(--ls) + 10px)}.left .panel,.left .gr{right:auto;left:var(--ox);transform-origin:bottom left}.left .gr::after{right:auto;left:calc(var(--ls)/2 - 6px)}' +
    '.panel{position:fixed;bottom:calc(var(--oy) + var(--ls) + 14px);right:var(--ox);z-index:var(--z);width:var(--pw);max-width:calc(100vw - 24px);height:min(var(--ph),calc(100vh - var(--oy) - var(--ls) - 36px));background:var(--pb);border-radius:var(--r);box-shadow:0 12px 48px rgba(0,0,0,.22);display:flex;flex-direction:column;overflow:hidden;transform-origin:bottom right;opacity:0;transform:translateY(16px) scale(.97);transition:opacity .22s ease,transform .22s cubic-bezier(.2,.8,.2,1)}' +
    '.panel.show{opacity:1;transform:none}' +
    '.hd{background:var(--bg);color:var(--tb);padding:14px 12px 14px 16px;display:flex;align-items:center;gap:12px;flex:none}' +
    '.ldot{position:absolute;right:1px;bottom:1px;width:16px;height:16px;border-radius:50%;background:var(--on);border:3px solid #fff;box-sizing:border-box;box-shadow:0 1px 4px rgba(0,0,0,.25)}' +
    '.ht{flex:1;min-width:0}.tt{font-weight:700;font-size:16px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
    '.st{font-size:12.5px;font-weight:600;display:flex;align-items:center;gap:7px;margin-top:2px}.sub{font-size:12px;opacity:.8}' +
    '.dot{position:relative;width:10px;height:10px;border-radius:50%;background:var(--on);flex:none;box-shadow:0 0 0 2px #fff}' +
    '.x{color:inherit;width:34px;height:34px;border-radius:8px;display:flex;align-items:center;justify-content:center;flex:none}.hd .x:hover{background:rgba(255,255,255,.16)}.x svg{width:20px;height:20px}' +
    '.nt{flex:none;padding:8px 16px;font-size:12px;background:rgba(127,127,127,.1);background:color-mix(in srgb,var(--bc) 9%,var(--pb));border-bottom:1px solid var(--ln)}' +
    '.off{flex:none;padding:7px 16px;font-size:12px;font-weight:600;background:#FFF4E5;color:#7A4B00;text-align:center}' +
    '.body{flex:1;overflow-y:auto;padding:16px;display:flex;flex-direction:column;gap:6px;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:transparent transparent}.body:hover{scrollbar-color:rgba(127,127,127,.35) transparent}' +
    '.body::-webkit-scrollbar{width:6px}.body::-webkit-scrollbar-track{background:transparent}.body::-webkit-scrollbar-thumb{background:transparent;border-radius:3px}.body:hover::-webkit-scrollbar-thumb{background:rgba(127,127,127,.35)}.body::-webkit-scrollbar-button{display:none;height:0}' +
    '.list{display:flex;flex-direction:column;gap:6px}' +
    '.ld{align-self:center;font-size:12px;padding:5px 12px;border-radius:99px;border:1px solid var(--ln);opacity:.8;margin-bottom:4px}.ld:hover{opacity:1}' +
    '.msg{max-width:82%;display:flex;flex-direction:column;align-self:flex-start;animation:mIn .25s cubic-bezier(.2,.8,.2,1)}' +
    '.b{padding:9px 13px;border-radius:min(16px,var(--r) + 4px);white-space:pre-wrap;overflow-wrap:anywhere}' +
    '.a .b{background:var(--ab);color:var(--at);border-bottom-left-radius:4px}' +
    '.v{align-self:flex-end;align-items:flex-end}.v .b{background:var(--bg);color:var(--tb);border-bottom-right-radius:4px}' +
    '.s{align-self:center;max-width:90%;font-size:12px;opacity:.6;text-align:center;margin:4px 0}' +
    '.nm{font-size:11.5px;opacity:.65;margin:0 4px 2px}.tm{font-size:11px;opacity:.55;margin:2px 4px 4px}' +
    '.b a{text-decoration:underline}.p .b{opacity:.7}.f{cursor:pointer}.f .b{opacity:.55}.f .tm{color:#E5484D;opacity:1;font-weight:600}' +
    '.ty .b{display:flex;gap:4px;padding:12px 14px}.ty i{width:6px;height:6px;border-radius:50%;background:currentColor;opacity:.35;animation:bl 1.2s infinite}.ty i:nth-child(2){animation-delay:.2s}.ty i:nth-child(3){animation-delay:.4s}' +
    '.form{border:1px solid var(--ln);border-radius:min(14px,var(--r) + 2px);padding:14px;margin-top:8px;display:flex;flex-direction:column;gap:8px;animation:mIn .25s}' +
    '.form b{font-weight:600}.form input{width:100%;border:1px solid var(--ln);border-radius:10px;padding:9px 11px;font-size:16px;background:var(--pb);color:var(--pt)}' +
    '.form input:focus{outline:none;border-color:var(--bc)}.row{display:flex;gap:8px;justify-content:flex-end}' +
    '.btn{background:var(--bg);color:var(--tb);border-radius:10px;padding:8px 16px;font-weight:600;min-height:36px}.btn.l{background:none;color:var(--pt);opacity:.7}.err{color:#E5484D;font-size:12px}' +
    /* form before the chat */
    '.pre{border:1px solid var(--ln);border-radius:min(14px,var(--r) + 2px);padding:16px;margin-top:6px;display:flex;flex-direction:column;gap:12px;animation:mIn .25s;background:var(--pb)}' +
    '.pre p{font-size:13.5px;line-height:1.5}.fld{display:flex;flex-direction:column;gap:5px}.fld label{font-size:12.5px;font-weight:600}.fld label span{font-weight:400;opacity:.6}' +
    '.pre input,.pre select{width:100%;border:1px solid var(--ln);border-radius:10px;padding:9px 11px;font-size:16px;background:var(--pb);color:var(--pt);min-height:42px}' +
    '.pre select{-webkit-appearance:none;appearance:none;padding-right:34px;background-image:linear-gradient(45deg,transparent 50%,currentColor 50%),linear-gradient(135deg,currentColor 50%,transparent 50%);background-position:calc(100% - 17px) 18px,calc(100% - 12px) 18px;background-size:5px 5px;background-repeat:no-repeat}' +
    '.pre input:focus,.pre select:focus{outline:none;border-color:var(--bc);box-shadow:0 0 0 3px rgba(127,127,127,.12);box-shadow:0 0 0 3px color-mix(in srgb,var(--bc) 16%,transparent)}' +
    '.pre [aria-invalid=true]{border-color:#E5484D}.fe{color:#E5484D;font-size:12px}.pre .btn{width:100%;min-height:44px;font-size:14.5px;margin-top:2px}.pre .btn:disabled{opacity:.6;cursor:default}' +
    '.fmw{display:flex;flex-direction:column;gap:6px}.card{align-self:flex-end;max-width:86%;border:1px solid var(--ln);border-radius:min(16px,var(--r) + 4px);border-bottom-right-radius:4px;padding:10px 13px;display:grid;grid-template-columns:auto 1fr;gap:3px 10px;font-size:13px;animation:mIn .25s}' +
    '.card dt{opacity:.6}.card dd{overflow-wrap:anywhere;font-weight:500}.card+.tm{align-self:flex-end}' +
    '.ft{flex:none;padding:10px 12px;padding-bottom:max(10px,env(safe-area-inset-bottom));border-top:1px solid var(--ln);background:var(--pb)}' +
    '.cmp{display:flex;align-items:flex-end;gap:6px;border:1px solid var(--ln);border-radius:24px;padding:4px 4px 4px 16px;background:var(--pb);transition:border-color .15s,box-shadow .15s}' +
    '.cmp:focus-within{border-color:var(--bc);box-shadow:0 0 0 3px rgba(127,127,127,.12);box-shadow:0 0 0 3px color-mix(in srgb,var(--bc) 16%,transparent)}' +
    'textarea{flex:1;display:block;resize:none;border:0;border-radius:0;margin:0;padding:8px 0;font-size:16px;line-height:1.4;height:38px;max-height:120px;overflow-y:hidden;background:transparent;color:var(--pt);outline:none;box-shadow:none;-webkit-appearance:none;appearance:none;scrollbar-width:none}' +
    'textarea::-webkit-scrollbar{display:none}textarea:focus,textarea:focus-visible{outline:none;box-shadow:none}textarea::placeholder{color:var(--pt);opacity:.45}' +
    '.send{width:36px;height:36px;margin:1px 0;border-radius:50%;background:var(--bg);color:var(--tb);display:flex;align-items:center;justify-content:center;flex:none;transition:transform .15s,opacity .15s}.send:active{transform:scale(.92)}.send svg{width:17px;height:17px;margin-left:2px}.send.idle{opacity:.4}' +
    '@keyframes lIn{from{opacity:0;transform:scale(.4)}to{opacity:1;transform:none}}@keyframes ic{from{opacity:0;transform:rotate(-60deg) scale(.6)}to{opacity:1;transform:none}}' +
    '@keyframes pop{from{transform:scale(.3)}to{transform:none}}@keyframes fade{from{opacity:0}to{opacity:1}}@keyframes mIn{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}' +
    '@keyframes grIn{from{opacity:0;transform:translateY(10px) scale(.9)}to{opacity:1;transform:none}}@keyframes grOut{to{opacity:0;transform:translateY(6px) scale(.95)}}@keyframes bl{0%,80%,100%{opacity:.25}40%{opacity:.9}}@keyframes pulse{0%{opacity:.7;transform:scale(.8)}80%,100%{opacity:0;transform:scale(1.9)}}' +
    '@media(prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}' +
    '@media(min-width:481px){textarea{font-size:14px;line-height:1.5;height:37px}.form input,.pre input,.pre select{font-size:14px}}' +
    '@media(pointer:coarse){.gr .x{width:36px;height:36px;top:4px;right:4px}.hd .x{width:44px;height:44px}.send{width:44px;height:44px}.cmp{padding:2px 2px 2px 16px}textarea{height:44px;padding:11px 0}}' +
    '@media(max-width:480px){.m .panel{top:0;right:0;bottom:0;left:0;width:100%;height:100%;height:100dvh;max-width:none;border-radius:0;transform:translateY(24px)}.m .panel.show{transform:none}.m.open .launcher,.m.open .lbl{display:none}.m .gr{max-width:calc(100vw - var(--ox)*2 - 8px)}.m .lbl{display:none}}';

  /* ---------- DOM ---------- */
  var grAv, grName, grSub, grBadge, lDot, aoTimer = 0;
  var host, wrap, launcher, badge, lbl, gr, grText, panel, hdr, logo, title, stRow, stText, sub, nt, off, body, ldBtn, welcome, awayB, list, typing, pre, preIntro, preBtn, preF = {}, preErr, ftEl, preSent = false, form, fTitle, fName, fEmail, fErr, fSkip, ta, sendBtn, userCss;

  function build() {
    host = document.createElement('lc-chat-widget');
    var root = host.attachShadow({ mode: 'open' });
    h('style', '', root).textContent = CSS;
    userCss = h('style', '', root);
    wrap = h('div', PREVIEW ? 'w' : 'w m', root); // .m = full-screen on phones (not in dashboard preview)

    panel = h('div', 'panel', wrap);
    panel.hidden = true;
    panel.setAttribute('role', 'dialog');
    hdr = h('div', 'hd', panel);
    logo = h('span', 'av logo', hdr);
    logo.setAttribute('aria-hidden', 'true');
    var ht = h('div', 'ht', hdr);
    title = h('div', 'tt', ht);
    stRow = h('div', 'st', ht);
    h('span', 'dot', stRow);
    stText = h('span', '', stRow);
    sub = h('div', 'sub', ht);
    var x = h('button', 'x', hdr);
    x.type = 'button';
    x.setAttribute('aria-label', 'Close chat');
    x.innerHTML = svg('close');
    x.onclick = function () { setOpen(false, true); };
    nt = h('div', 'nt', panel);
    off = h('div', 'off', panel, 'Connection lost \u2014 reconnecting\u2026');
    off.hidden = true;
    off.setAttribute('role', 'status');

    body = h('div', 'body', panel);
    body.setAttribute('aria-live', 'polite');
    ldBtn = h('button', 'ld', body, 'Load earlier messages');
    ldBtn.type = 'button';
    ldBtn.hidden = true;
    ldBtn.onclick = loadOlder;
    welcome = h('div', 'msg a', body);
    h('div', 'b', welcome);
    awayB = h('div', 'msg a', body);
    h('div', 'b', awayB);
    list = h('div', 'list', body);
    typing = h('div', 'msg a ty', body);
    var tb = h('div', 'b', typing);
    h('i', '', tb); h('i', '', tb); h('i', '', tb);
    typing.hidden = true;
    typing.setAttribute('aria-label', 'Agent is typing');

    buildPre();
    form = h('form', 'form', body);
    form.hidden = true;
    form.noValidate = true;
    fTitle = h('b', '', form);
    fName = h('input', '', form);
    fName.autocomplete = 'name'; fName.maxLength = 100;
    fEmail = h('input', '', form);
    fEmail.type = 'email'; fEmail.autocomplete = 'email'; fEmail.maxLength = 190;
    fErr = h('div', 'err', form);
    fErr.setAttribute('role', 'alert');
    var row = h('div', 'row', form);
    fSkip = h('button', 'btn l', row, 'Skip');
    fSkip.type = 'button';
    h('button', 'btn', row, 'Save').type = 'submit';
    form.onsubmit = saveForm;
    fSkip.onclick = function () { skipped = true; put('s', '1'); form.hidden = true; };

    var ft = ftEl = h('form', 'ft', panel);
    var cmp = h('div', 'cmp', ft);
    ta = h('textarea', '', cmp);
    ta.rows = 1; ta.maxLength = 2000;
    ta.setAttribute('aria-label', 'Message');
    sendBtn = h('button', 'send idle', cmp);
    sendBtn.type = 'submit';
    sendBtn.setAttribute('aria-label', 'Send message');
    sendBtn.innerHTML = svg('send');
    // Trap field: off-screen and skipped by keyboard and screen readers; only bots fill it in.
    hpField = h('input', '', ft);
    hpField.type = 'text'; hpField.name = 'website'; hpField.tabIndex = -1; hpField.autocomplete = 'off';
    hpField.setAttribute('aria-hidden', 'true');
    hpField.setAttribute('style', 'position:absolute;left:-9999px;width:1px;height:1px;opacity:0');
    ft.onsubmit = function (e) { e.preventDefault(); submitText(); };
    ta.onkeydown = function (e) {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submitText(); }
    };
    ta.oninput = grow;

    gr = h('div', 'gr', wrap);
    gr.hidden = true;
    gr.setAttribute('role', 'status');
    var who = h('div', 'who', gr);
    grAv = h('span', 'av', who);
    grAv.setAttribute('aria-hidden', 'true');
    var wt = h('div', '', who);
    grName = h('div', 'wn', wt);
    grSub = h('div', 'ws', wt);
    grText = h('div', 'gt', gr);
    h('span', 'go', gr, 'Reply \u2192');
    var gx = h('button', 'x', gr);
    gx.type = 'button';
    gx.setAttribute('aria-label', 'Dismiss greeting');
    gx.innerHTML = svg('close');
    gx.onclick = function (e) { e.stopPropagation(); hideGreeting('dismissed'); clearTimeout(aoTimer); dismissInvite(); };
    gr.onclick = function () { hideGreeting(true); setOpen(true); };

    lbl = h('button', 'lbl', wrap);
    lbl.type = 'button';
    lbl.onclick = function () { setOpen(true); };
    launcher = h('button', 'launcher', wrap);
    launcher.type = 'button';
    launcher.onclick = function () { unlockAudio(); setOpen(!isOpen, isOpen); };
    badge = h('span', 'badge', null);
    badge.hidden = true;
    grBadge = h('span', 'gb', null, '1'); // "1 new message" on the button while the popup shows
    grBadge.hidden = true;
    grBadge.setAttribute('aria-hidden', 'true');

    wrap.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      if (isOpen) setOpen(false, true); else if (!gr.hidden) { hideGreeting('dismissed'); clearTimeout(aoTimer); }
    });
    host.style.display = 'none'; // shown by applyConfig(), so no unstyled buttons flash on slow networks
    document.body.appendChild(host);
  }

  function grow() {
    ta.style.height = '';
    var h0 = ta.offsetHeight;
    if (ta.scrollHeight > h0) ta.style.height = Math.min(ta.scrollHeight, 120) + 'px';
    ta.style.overflowY = ta.scrollHeight > 120 ? 'auto' : 'hidden'; // scrolls only past 5 lines, scrollbar stays hidden
    sendBtn.classList.toggle('idle', !ta.value.trim());
  }
  function scrollEnd() { body.scrollTop = body.scrollHeight; }
  function net(ok) {
    fails = ok ? 0 : fails;
    if (off) off.hidden = ok || (fails < 1 && navigator.onLine !== false);
    if (ok && failed.length) retryFailed();
  }
  function retryFailed() { clearTimeout(retryT); pump(); }
  function scheduleRetry() {
    clearTimeout(retryT);
    retries++;
    retryT = setTimeout(retryFailed, Math.min(60000, 2000 * Math.pow(2, Math.min(retries, 5))));
  }

  function font() {
    var f = C.font_family || 'system';
    if (f === 'inherit') { try { return getComputedStyle(document.body).fontFamily; } catch (e) { f = 'system'; } }
    return f === 'system' ? '-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif' : f + ',sans-serif';
  }

  /* Apply every customisable option from the project settings. */
  function applyConfig() {
    var g = C.accent_color ? 'linear-gradient(135deg,' + C.brand_color + ',' + C.accent_color + ')' : C.brand_color;
    var v = {
      '--bc': C.brand_color, '--bg': g, '--tb': C.text_on_brand, '--pb': C.panel_bg, '--pt': C.panel_text,
      '--lb': C.launcher_bg || g, '--li': C.launcher_icon_color || C.text_on_brand,
      '--lob': C.launcher_open_bg || C.launcher_bg || g, '--loi': C.launcher_open_icon || C.launcher_icon_color || C.text_on_brand,
      '--ab': C.agent_bubble_bg, '--at': C.agent_bubble_text, '--on': C.online_color,
      '--avb': C.avatar_bg || g, '--hab': C.avatar_bg || 'rgba(255,255,255,.22)', '--avt': C.avatar_color || C.text_on_brand, '--aw': C.away_color, '--bd': C.badge_color,
      '--r': C.radius + 'px', '--ls': C.launcher_size + 'px', '--ox': C.offset_x + 'px', '--oy': C.offset_y + 'px',
      '--pw': C.panel_width + 'px', '--ph': C.panel_height + 'px', '--z': C.z_index, '--ff': font(),
      '--ln': window.CSS && CSS.supports && CSS.supports('color', 'color-mix(in srgb,red 50%,blue)') ? 'color-mix(in srgb,' + C.panel_text + ' 14%,transparent)' : 'rgba(127,127,127,.22)'
    };
    for (var k in v) wrap.style.setProperty(k, v[k]);
    host.style.display = "";
    wrap.classList.toggle('left', C.position === 'left');
    panel.setAttribute('aria-label', C.header_title);
    title.textContent = C.header_title;
    sub.textContent = C.subtitle;
    sub.hidden = !C.subtitle;
    nt.textContent = C.notice_text;
    nt.hidden = !C.notice_text;
    welcome.firstChild.textContent = '';
    linkify(welcome.firstChild, C.welcome_message);
    welcome.hidden = !C.welcome_message;
    awayB.firstChild.textContent = '';
    linkify(awayB.firstChild, C.away_message);
    ta.placeholder = C.placeholder;
    lbl.textContent = C.launcher_label;
    grText.textContent = C.greeting_text || '';
    var gname = C.greeting_name || C.header_title || '';
    grName.textContent = gname;
    fillAvatar(logo, gname);
    fillAvatar(grAv, gname);
    fName.placeholder = 'Name';
    userCss.textContent = C.custom_css || '';
    renderPre();
    renderLauncher();
    renderState();
  }

  /* Round avatar: the project's picture, or its letters, with the online dot. */
  function fillAvatar(el, name) {
    el.textContent = '';
    if (C.logo_url) { var im = h('img', '', el); im.src = C.logo_url; im.alt = ''; }
    else el.textContent = (C.avatar_text || name.split(/\s+/).filter(Boolean).slice(0, 2).map(function (w) { return w.charAt(0); }).join('')).toUpperCase() || '?';
    h('i', 'od', el);
  }

  function renderLauncher() {
    launcher.setAttribute('aria-label', isOpen ? 'Close chat' : 'Open chat');
    launcher.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    if (isOpen) launcher.innerHTML = svg('close');
    else if (C.launcher_icon === 'image' && C.launcher_image) {
      launcher.textContent = '';
      var img = h('img', '', launcher);
      img.src = C.launcher_image; img.alt = '';
    } else launcher.innerHTML = svg(ICONS[C.launcher_icon] ? C.launcher_icon : 'chat');
    launcher.appendChild(badge);
    launcher.appendChild(grBadge);
    lDot = lDot || h('i', 'ldot');
    lDot.hidden = isOpen || C.launcher_status === 'off' || (C.launcher_status === 'online' && !online);
    launcher.appendChild(lDot);
    lbl.hidden = isOpen || !C.launcher_label || !gr.hidden;
  }

  function renderState() {
    wrap.classList.toggle('away', !online);
    if (lDot) lDot.hidden = isOpen || C.launcher_status === 'off' || (C.launcher_status === 'online' && !online);
    stText.textContent = online ? C.online_title : C.away_title;
    // No status text: hide the line, so the avatar's own dot is the only one in the header.
    stRow.hidden = !stText.textContent.trim();
    gr.classList.toggle('away', !online);
    grSub.textContent = online ? C.online_title : C.away_title;
    awayB.hidden = online || !C.away_message;
    updateBadge();
  }

  function updateBadge() {
    var n = 0;
    for (var i = 0; i < agentIds.length; i++) if (agentIds[i] > readId) n++;
    badge.textContent = n > 9 ? '9+' : n;
    badge.hidden = isOpen || !n;
    launcher.setAttribute('aria-label', isOpen ? 'Close chat' : 'Open chat' + (n ? ', ' + n + ' unread' : ''));
    if (n) hideGreeting(false);
  }
  function markRead() {
    if (lastId > readId) { readId = lastId; put('r', String(readId)); }
    updateBadge();
  }

  /* ---------- greeting bubble ----------
   * Shown once per session / day / week (project setting), only while the chat
   * is closed, never over unread replies, never to a visitor already chatting,
   * hidden for good once dismissed or once the chat is opened. */
  var WINDOW = { day: 864e5, week: 6048e5 };
  function greetingAllowed() {
    if (!C || C.greeting_enabled !== 'on' || !C.greeting_text || isOpen) return false;
    if (PREVIEW) return true;
    if (token || (MOBILE() && C.greeting_mobile !== 'on')) return false;
    if (C.greeting_frequency === 'session') return !get('gs', true);
    var last = +get('g') || 0;
    return Date.now() - last > (WINDOW[C.greeting_frequency] || WINDOW.day);
  }
  function scheduleGreeting() {
    clearTimeout(grTimer);
    if (!greetingAllowed()) return;
    grTimer = setTimeout(function () {
      if (!greetingAllowed() || !badge.hidden) return;
      gr.classList.remove('out');
      gr.hidden = false;
      grBadge.hidden = false;
      lbl.hidden = true;
      if (!PREVIEW) { put('g', String(Date.now())); put('gs', '1', true); }
    }, PREVIEW ? 0 : (C.greeting_delay || 0) * 1000);
  }
  function hideGreeting(user) {
    clearTimeout(grTimer);
    grBadge.hidden = true;
    if (gr.hidden) return;
    if (user && !PREVIEW) { put('g', String(Date.now())); put('gs', '1', true); }
    if (user === 'dismissed' && !PREVIEW) { put('gx', String(Date.now())); put('gxs', '1', true); }
    gr.classList.add('out');
    setTimeout(function () { gr.hidden = true; if (C) lbl.hidden = isOpen || !C.launcher_label; }, 200);
  }

  /* ---------- auto-open (project setting) ----------
   * Same "how often" rule as the greeting, never for a visitor who already has a
   * conversation, who dismissed the greeting, or (setting) on phones. It doesn't
   * take the keyboard focus away from the website. */
  function recent(k) { var t = +get(k) || 0; return C.greeting_frequency === 'session' ? !!get(k + 's', true) : Date.now() - t <= (WINDOW[C.greeting_frequency] || WINDOW.day); }
  function autoOpenAllowed() {
    if (!C || PREVIEW || isOpen || token || !C.auto_open || C.auto_open === 'off') return false;
    if (MOBILE() && C.auto_open !== 'all') return false;
    return !recent('ao') && !recent('gx');
  }
  function scheduleAutoOpen() {
    clearTimeout(aoTimer);
    if (!autoOpenAllowed()) return;
    aoTimer = setTimeout(function () {
      if (!autoOpenAllowed()) return;
      put('ao', String(Date.now())); put('aos', '1', true);
      setOpen(true, false, true);
    }, Math.max(0, +C.auto_open_delay || 0) * 1000);
  }

  var closeT = 0, openSent = null;

  /* Full-screen on phones. iPhones ignore overflow:hidden on the page, so the page behind is pinned in place
     (and put back where it was on close), and the chat is fitted to the part of the screen that is really
     visible (between Safari's bars and above the keyboard), so its header always stays at the top. */
  var lock = null;
  function lockPage(on) {
    var b = document.body, de = document.documentElement;
    if (on && !lock && b) {
      lock = { y: window.pageYOffset || de.scrollTop || 0, b: b.getAttribute('style'), h: de.getAttribute('style') };
      de.style.overflow = 'hidden';
      b.style.overflow = 'hidden';
      b.style.position = 'fixed';
      b.style.top = -lock.y + 'px';
      b.style.left = '0';
      b.style.right = '0';
      b.style.width = '100%';
    } else if (!on && lock) {
      var l = lock; lock = null;
      if (l.b === null) b.removeAttribute('style'); else b.setAttribute('style', l.b);
      if (l.h === null) de.removeAttribute('style'); else de.setAttribute('style', l.h);
      var sb = de.style.scrollBehavior; de.style.scrollBehavior = 'auto'; // jump straight back, no smooth scrolling
      window.scrollTo(0, l.y);
      de.style.scrollBehavior = sb;
    }
  }
  function fitPanel() {
    var v = window.visualViewport;
    if (!panel || PREVIEW || !isOpen || !MOBILE() || !v) { if (panel) { panel.style.top = ''; panel.style.height = ''; panel.style.bottom = ''; } return; }
    panel.style.top = Math.max(0, v.offsetTop) + 'px';
    panel.style.bottom = 'auto';
    panel.style.height = v.height + 'px';
  }
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', fitPanel);
    window.visualViewport.addEventListener('scroll', fitPanel);
  }
  window.addEventListener('resize', function () {
    if (!isOpen || PREVIEW) return;
    lockPage(MOBILE()); // e.g. a phone turned sideways past the phone width
    fitPanel();
  });
  function setOpen(o, focusLauncher, auto) {
    if (o) clearTimeout(aoTimer);
    isOpen = o;
    if (!PREVIEW) put('o', o ? '1' : '0');
    wrap.classList.toggle('open', o);
    clearTimeout(closeT);
    if (o) {
      hideGreeting(true);
      panel.hidden = false;
      void panel.offsetWidth; // start the open transition
      panel.classList.add('show');
      // Full-screen on phones: the page behind stays still, the chat fills what is visible.
      if (!PREVIEW && MOBILE()) lockPage(true);
      fitPanel();
    } else {
      panel.classList.remove('show');
      closeT = setTimeout(function () { panel.hidden = true; }, 220);
      lockPage(false);
      fitPanel();
    }
    renderLauncher();
    if (o) {
      markRead();
      maybeForm();
      if (preActive()) body.scrollTop = 0; else scrollEnd(); // the form is read from its top
      if (!MOBILE() && !PREVIEW && !auto) (preActive() ? preF.name.el : ta).focus();
    } else if (focusLauncher) launcher.focus();
    if (token && !PREVIEW && openSent !== o) poll(); // the team sees open/closed at once
    if (!PREVIEW && C) ping();
    if (!o && PREVIEW) scheduleGreeting();
    schedule();
  }

  /* ---------- messages ---------- */
  function msgNode(m) {
    if (m.kind === 'form') { var w = formNode(m); if (m.id) seen[m.id] = w; return w; }
    var cls = m.sender === 'visitor' ? 'v' : m.sender === 'agent' ? 'a' : 's';
    var row = h('div', 'msg ' + cls);
    if (cls === 'a' && m.name) h('div', 'nm', row, m.name);
    linkify(h('div', cls === 's' ? '' : 'b', row), m.body);
    if (cls !== 's') { var t = h('div', 'tm', row, fmt(m.created_at)); t._t = t.textContent; }
    if (m.id) seen[m.id] = row;
    if (cls === 'v') { row._id = m.id > 0 ? m.id : 0; status(row); }
    return row;
  }
  function addMsg(m) {
    if (m.id && seen[m.id]) return seen[m.id];
    var row = msgNode(m);
    list.appendChild(row);
    if (m.sender === 'agent' && m.id) agentIds.push(m.id);
    scrollEnd();
    return row;
  }
  /** "Sent" / "Seen" on the visitor's own messages. */
  function status(row) {
    if (!row._id || /\b[pf]\b/.test(row.className)) return;
    var t = row.lastChild;
    t.textContent = t._t + (row._id <= agentRead ? ' \u00b7 Seen' : ' \u00b7 Sent');
  }
  function refreshStatus() { for (var id in seen) if (seen[id]._id) status(seen[id]); }

  function loadOlder() {
    if (!more || !firstId || ldBtn.disabled) return;
    ldBtn.disabled = true;
    req('history', { token: token, before_id: firstId }, function (err, j) {
      ldBtn.disabled = false;
      if (err) return;
      var h0 = body.scrollHeight, top0 = body.scrollTop, frag = document.createDocumentFragment();
      j.messages.forEach(function (m) {
        if (seen[m.id]) return;
        frag.appendChild(msgNode(m));
        if (m.sender === 'agent') agentIds.push(m.id);
      });
      list.insertBefore(frag, list.firstChild);
      if (j.messages.length) firstId = j.messages[0].id;
      more = j.has_more;
      ldBtn.hidden = !more;
      refreshStatus();
      body.scrollTop = body.scrollHeight - h0 + top0;
    });
  }

  /* ---------- visitor details form ---------- */
  function dropToken() { token = null; put('t', null); preSent = false; renderPre(); }
  function needForm() {
    if (C.prechat === 'on' && !token) return false; // the form before the chat asks instead
    if (invite && !token && online) return false; // answering an agent's invite
    return (C.ask_details === 'required' && !(vName && vEmail)) || (!online && !vEmail);
  }
  function maybeForm() {
    if (needForm()) showForm(true);
  }
  function showForm(required) {
    formRequired = required;
    var nameReq = C.ask_details === 'required';
    fTitle.textContent = !online && !vEmail ? C.away_title + ' \u2014 leave your email so we can reply' : C.form_title;
    fName.placeholder = nameReq ? 'Name' : 'Name (optional)';
    fEmail.placeholder = required ? 'Email' : 'Email (optional)';
    fName.setAttribute('aria-label', fName.placeholder);
    fEmail.setAttribute('aria-label', fEmail.placeholder);
    fName.value = vName;
    fEmail.value = vEmail;
    fErr.textContent = '';
    fSkip.hidden = required;
    form.hidden = false;
    scrollEnd();
  }
  function saveForm(e) {
    e.preventDefault();
    var n = fName.value.trim().slice(0, 100), em = fEmail.value.trim().slice(0, 190);
    var emailReq = formRequired, nameReq = C.ask_details === 'required';
    if ((nameReq && !n) || (emailReq && !em)) { fErr.textContent = 'Please fill in the required fields.'; return; }
    if (em && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) { fErr.textContent = 'Please enter a valid email.'; return; }
    if (n) { vName = n; put('n', n); }
    if (em) { vEmail = em; put('e', em); }
    form.hidden = true;
    if (PREVIEW) return;
    if (token) req('identify', { token: token, name: vName, email: vEmail }, function () {});
    var t = pending; pending = []; t.forEach(function (x) { submitText(x); }); // every held message, in order
  }

  /*
   * ---------- form before the chat (project setting) ----------
   * Name and email always, phone and speciality as the project sets them. Sending it starts the
   * chat at once: the answers reach the team as the first message, the visitor sees a short
   * "we're bringing someone in" note, and only then can they type. Bots get no chat without it.
   */
  function buildPre() {
    pre = h('form', 'pre', body);
    pre.hidden = true;
    pre.noValidate = true;
    preIntro = h('p', '', pre);
    function field(k, label, type, auto) {
      var f = h('div', 'fld', pre), id = 'lcw-' + k;
      var l = h('label', '', f);
      l.htmlFor = id;
      var el = h(type === 'select' ? 'select' : 'input', '', f);
      el.id = id; el.name = k;
      if (type !== 'select') { el.type = type; el.autocomplete = auto; el.maxLength = k === 'phone' ? 25 : k === 'email' ? 190 : k === 'practice' ? 150 : 100; }
      if (k === 'phone') el.inputMode = 'tel';
      var e = h('div', 'fe', f);
      e.id = id + '-e'; e.hidden = true;
      el.setAttribute('aria-describedby', e.id);
      el.addEventListener('input', function () { fieldErr(k, ''); });
      el.addEventListener('change', function () { fieldErr(k, ''); });
      preF[k] = { wrap: f, label: l, el: el, err: e, name: label };
    }
    field('name', 'Name', 'text', 'name');
    field('email', 'Email', 'email', 'email');
    field('phone', 'Phone', 'tel', 'tel');
    field('practice', '', 'text', 'organization');
    preErr = h('div', 'fe', pre);
    preErr.setAttribute('role', 'alert');
    preBtn = h('button', 'btn', pre);
    preBtn.type = 'submit';
    pre.onsubmit = submitPre;
  }
  function preMode(k) { // 'required' | 'optional' | 'hidden'
    if (k === 'name' || k === 'email') return 'required';
    return C['prechat_' + k] || 'optional';
  }
  function preActive() { return !!C && C.prechat === 'on' && !token && !preSent && !invite; } // an agent's invite is answered directly
  function renderPre() {
    if (!pre || !C) return;
    var on = preActive();
    pre.hidden = !on;
    ftEl.hidden = on; // nothing to type into until the form is sent
    if (PREVIEW) list.hidden = on;
    if (!on) return;
    preIntro.textContent = C.prechat_intro || '';
    preIntro.hidden = !C.prechat_intro;
    preF.practice.name = C.prechat_practice_label || 'Practice name';
    ['name', 'email', 'phone', 'practice'].forEach(function (k) {
      var f = preF[k], m = preMode(k);
      f.wrap.hidden = m === 'hidden';
      f.label.textContent = f.name + ' ';
      if (m === 'optional') h('span', '', f.label, '(optional)');
      f.el.required = m === 'required';
      f.el.setAttribute('aria-required', m === 'required' ? 'true' : 'false');
    });
    if (!preF.name.el.value && vName) preF.name.el.value = vName;
    if (!preF.email.el.value && vEmail) preF.email.el.value = vEmail;
    if (!preBtn.disabled) preBtn.textContent = C.prechat_button || 'Start chat';
  }
  var FIELD_MSG = {
    required: function (n) { return 'Please enter your ' + n.toLowerCase() + '.'; },
    invalid: function (n, k) { return k === 'email' ? 'Please enter a valid email, like name@example.com.' : k === 'phone' ? 'Please enter a valid phone number.' : 'Please check this.'; }
  };
  function fieldErr(k, code) {
    var f = preF[k];
    if (!f) return;
    var msg = code ? (FIELD_MSG[code] ? FIELD_MSG[code](f.name, k) : code) : '';
    f.err.textContent = msg;
    f.err.hidden = !msg;
    f.el.setAttribute('aria-invalid', msg ? 'true' : 'false');
  }
  function preValues() {
    return {
      name: preF.name.el.value.trim().slice(0, 100),
      email: preF.email.el.value.trim().slice(0, 190),
      phone: preMode('phone') === 'hidden' ? '' : preF.phone.el.value.trim().slice(0, 25),
      practice: preMode('practice') === 'hidden' ? '' : preF.practice.el.value.trim().slice(0, 150)
    };
  }
  function preCheck(v) {
    var bad = {};
    if (!v.name) bad.name = 'required';
    if (!v.email) bad.email = 'required';
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email)) bad.email = 'invalid';
    if (!v.phone && preMode('phone') === 'required') bad.phone = 'required';
    else if (v.phone && (!/^\+?[0-9 ()\-.]{6,25}$/.test(v.phone) || v.phone.replace(/\D/g, '').length < 6)) bad.phone = 'invalid';
    if (!v.practice && preMode('practice') === 'required') bad.practice = 'required';
    return bad;
  }
  function showPreErrors(bad) {
    var first = null;
    ['name', 'email', 'phone', 'practice'].forEach(function (k) { fieldErr(k, bad[k] || ''); if (bad[k] && !first) first = preF[k].el; });
    if (first) first.focus();
    return !!first;
  }
  function preBusy(b, text) {
    preBtn.disabled = b;
    preBtn.textContent = b ? text || 'Connecting…' : C.prechat_button || 'Start chat';
  }
  function submitPre(e) {
    if (e) e.preventDefault();
    if (preBtn.disabled) return;
    unlockAudio();
    preErr.textContent = '';
    var v = preValues();
    if (showPreErrors(preCheck(v))) return;
    if (PREVIEW) { preSent = true; list.textContent = ''; seen = {}; renderPre(); addMsg({ id: -3, sender: 'visitor', kind: 'form', body: preBody(v) }); return; }
    preBusy(true);
    var id = cid(), cf = null, fresh = false;
    function go() {
      if (CF_KEY && cf === null) {
        preBusy(true, 'Checking…');
        return cfToken(function (t) { cf = t; preBusy(true); go(); });
      }
      req('send', {
        token: token || '', form: '1', vid: VID, name: v.name, email: v.email, phone: v.phone, practice: v.practice, client_id: id,
        page_url: location.href.slice(0, 1000), referrer: document.referrer.slice(0, 1000),
        pass: PASS || null, cf: CF_KEY ? cf : null, hp: hpField ? hpField.value : '', info: J.info(true)
      }, function (err, j) {
        if (err === 'bad_pass' && !fresh) {
          fresh = true;
          return req('config', null, function (e2, c) { if (!e2) { PASS = c.pass; CF_KEY = c.turnstile || ''; } cf = null; go(); });
        }
        if (err === 'too_fast') return setTimeout(go, ((j && j.retry_in) || 1) * 1000 + 200);
        if (err === 'busy') return setTimeout(go, 1500);
        if (err === 'invalid_form') { preBusy(false); showPreErrors((j && j.fields) || {}); return; }
        if (err) {
          preBusy(false);
          if (err === 'bot_check_failed' || err === 'rejected') cf = null;
          preErr.textContent = err === 'blocked' ? 'Sorry, this chat is not available.'
            : err === 'rate_limited' ? 'Too many chats were started from your network. Please try again a little later.'
            : err === 'network' ? 'You seem to be offline. Check your connection and try again.'
            : err === 'bot_check_failed' || err === 'rejected' ? 'We couldn’t confirm you’re a person. Please try again.'
            : 'Something went wrong. Please try again.';
          return;
        }
        preBusy(false);
        token = j.token; put('t', token);
        vName = v.name; put('n', v.name);
        vEmail = v.email; put('e', v.email);
        online = j.online;
        preSent = true;
        renderPre();
        renderState();
        var mid = j.message.id;
        if (!seen[mid]) addMsg(j.message);
        if (mid > lastId) lastId = mid;
        if (!MOBILE()) ta.focus();
        poll();
        var t = pending; pending = []; t.forEach(function (x) { submitText(x); }); // typed before the chat was removed
      });
    }
    go();
  }
  function preBody(v) {
    var l = ['Name: ' + v.name, 'Email: ' + v.email];
    if (v.phone) l.push('Phone: ' + v.phone);
    if (v.practice) l.push((C.prechat_practice_label || 'Practice name') + ': ' + v.practice);
    return l.join('\n');
  }
  /* The form's answers as a tidy card, then the "bringing someone in" note while the team is online. */
  function formNode(m) {
    var w = h('div', 'fmw');
    w.setAttribute('aria-label', 'Your details');
    var card = h('dl', 'card', w), first = '';
    String(m.body || '').split('\n').forEach(function (line) {
      var i = line.indexOf(': ');
      if (i < 0) return;
      var k = line.slice(0, i), val = line.slice(i + 2);
      if (k === 'Name') first = val.split(/\s+/)[0];
      h('dt', '', card, k);
      h('dd', '', card, val);
    });
    if (m.created_at) h('div', 'tm', w, fmt(m.created_at));
    var txt = C.prechat_connecting || '';
    if (txt && online) {
      var a = h('div', 'msg a', w);
      linkify(h('div', 'b', a), txt.replace(/\{name\}/g, first || 'there'));
    }
    return w;
  }

  /* ---------- sending ---------- */
  function submitText(text) {
    if (text == null) { text = ta.value; ta.value = ''; grow(); }
    text = String(text).trim();
    if (!text) return;
    unlockAudio();
    if (PREVIEW) { addMsg({ sender: 'visitor', body: text }); return; }
    if (needForm()) { pending.push(text); showForm(true); return; }
    var row = addMsg({ sender: 'visitor', body: text });
    doSend(text, row, cid());
  }
  /*
   * Outbox: one message in flight at a time, in the order typed. This keeps the order on the
   * server, makes the first message create the conversation before any other is sent, and the
   * same client id is reused on every retry, so the server stores each message once.
   */
  function doSend(text, row, id) {
    row.className = 'msg v p';
    row.onclick = null;
    row.lastChild.textContent = 'Sending\u2026';
    // A retry (tap) of a failed message, or a new one: either way earlier failed messages go first.
    failed = failed.filter(function (f) { return f.row !== row; });
    outbox.push([text, row, id]);
    pump();
  }
  function showFailed(r, t, i, err) {
    r.className = 'msg v f';
    r.lastChild.textContent = err === 'rate_limited' ? 'Too many messages \u2014 tap to retry' : err === 'network' ? 'Not sent \u2014 will retry when you\'re back online' : 'Not sent \u2014 tap to retry';
    r.onclick = function () { doSend(t, r, i); };
    if (err === 'network') failed.push({ text: t, row: r, cid: i });
  }
  function pump() {
    if (sending) return;
    if (failed.length) { // earlier messages that failed go before anything newer
      outbox = failed.map(function (f) { return [f.text, f.row, f.cid]; }).concat(outbox);
      failed = [];
      clearTimeout(retryT);
    }
    if (!outbox.length) return;
    sending = true;
    var x = outbox.shift(), text = x[0], row = x[1], id = x[2], tm = row.lastChild;
    row.className = 'msg v p'; row.onclick = null; tm.textContent = 'Sending\u2026';
    function done() { sending = false; pump(); }
    function again(ms) { outbox.unshift(x); sending = false; clearTimeout(retryT); retryT = setTimeout(pump, ms); }
    var newChat = !token;
    // A new chat needs a fresh Cloudflare token (when set up) before it is sent.
    if (newChat && CF_KEY && x.cf == null) {
      tm.textContent = 'Checking\u2026';
      return cfToken(function (t) { x.cf = t; sending = false; outbox.unshift(x); pump(); });
    }
    var cf = x.cf || ''; x.cf = null;
    req('send', {
      token: token || '', body: text, name: vName, email: vEmail, client_id: id,
      vid: VID, invite: invite && newChat ? invite.id : null,
      page_url: location.href.slice(0, 1000), referrer: document.referrer.slice(0, 1000),
      pass: PASS || null, // needed whenever this message may start a new chat (also after one was deleted)
      cf: newChat && CF_KEY ? cf : null, hp: hpField ? hpField.value : '',
      info: J.info(true)
    }, function (err, j) {
      if (err === 'bad_pass' && !x.fresh) { // the page was open for over a day: get a new pass, then send
        x.fresh = 1;
        return req('config', null, function (e2, c) { if (!e2) { PASS = c.pass; CF_KEY = c.turnstile || ''; } again(0); });
      }
      if (err === 'too_fast') return again(((j && j.retry_in) || 1) * 1000 + 200);
      if (err === 'not_found' && token) { dropToken(); return again(0); } // the chat was removed: start a new one
      if (err === 'blocked' || err === 'bot_check_failed' || err === 'rejected') {
        row.className = 'msg v f';
        tm.textContent = err === 'blocked' ? 'Sorry, this chat is not available.' : 'Couldn\u2019t confirm you\u2019re a person \u2014 tap to try again';
        row.onclick = err === 'blocked' ? null : function () { doSend(text, row, id); };
        return done();
      }
      if (err === 'form_required') { // the chat was removed and the project asks the form first
        row.remove();
        pending = pending.concat([text], outbox.map(function (o) { o[1].remove(); return o[0]; }));
        outbox = [];
        dropToken();
        return done();
      }
      if (err === 'email_required' || err === 'details_required') {
        // Hold this message and every one behind it; all are sent, in order, after the form.
        row.remove();
        pending = [text].concat(outbox.map(function (o) { o[1].remove(); return o[0]; }), pending);
        outbox = [];
        if (err === 'email_required') { online = false; renderState(); }
        showForm(true);
        return done();
      }
      if (err) {
        showFailed(row, text, id, err);
        if (err === 'network') {
          // The connection is down: everything behind it waits too, so the order is kept on retry.
          outbox.forEach(function (o) { showFailed(o[1], o[0], o[2], err); });
          outbox = [];
          scheduleRetry();
          sending = false;
          return; // restarted by the backoff timer, the 'online' event, or the next message
        }
        if (err === 'not_found') { dropToken(); }
        return done();
      }
      retries = 0;
      var first = !token;
      if (first || token !== j.token) { token = j.token; put('t', token); }
      if (j.intro) { // the invite this answered is now the chat's first message
        dropInviteNode();
        if (!seen[j.intro.id]) { var iv = msgNode(j.intro); list.insertBefore(iv, row.parentNode === list ? row : null); agentIds.push(j.intro.id); }
        if (j.intro.id > readId) { readId = j.intro.id; put('r', String(readId)); }
      }
      if (first) invite = null;
      online = j.online;
      renderState();
      var mid = j.message.id;
      if (seen[mid] && seen[mid] !== row) row.remove();
      else {
        seen[mid] = row; row._id = mid; row.className = 'msg v';
        tm._t = fmt(j.message.created_at); status(row);
      }
      if (C.ask_details === 'optional' && !vEmail && !skipped && form.hidden) showForm(false);
      if (first) poll(); else schedule();
      done();
    });
  }

  /* ---------- polling ---------- */
  function schedule() {
    clearTimeout(timer);
    if (!token || PREVIEW) return;
    var d = fails ? Math.min(60000, 3000 * Math.pow(2, fails)) : document.hidden ? 30000 : isOpen ? 3000 : 12000;
    if (!fails && openSent !== null && openSent !== (isOpen && !document.hidden)) d = 0; // opened/closed while a check was running
    timer = setTimeout(poll, d);
  }
  function poll() {
    if (inflight || !token) return;
    inflight = true;
    clearTimeout(timer);
    openSent = isOpen && !document.hidden;
    var vis = isOpen && !document.hidden ? 1 : 0;
    req('poll', { token: token, after_id: lastId, seen: vis, open: vis, info: infoForPoll() }, function (err, j) {
      inflight = false;
      if (err === 'not_found') { dropToken(); return; }
      if (err) { fails++; if (off) off.hidden = fails < 2; schedule(); return; }
      online = j.online;
      if (j.visitor) {
        if (j.visitor.email && !vEmail) vEmail = j.visitor.email;
        if (j.visitor.name && !vName) vName = j.visitor.name;
      }
      if (!loaded) { more = !!j.has_more; ldBtn.hidden = !more; if (j.messages.length) firstId = j.messages[0].id; }
      var fresh = 0;
      j.messages.forEach(function (m) {
        if (m.id > lastId) lastId = m.id;
        if (!seen[m.id]) {
          addMsg(m);
          if (m.sender === 'agent' && loaded) fresh++;
        }
      });
      loaded = true;
      typing.hidden = !j.typing;
      if (j.typing && isOpen) scrollEnd();
      if (j.agent_read_id !== agentRead) { agentRead = j.agent_read_id; refreshStatus(); }
      if (fresh && (!isOpen || document.hidden)) ding();
      if (isOpen && !document.hidden) markRead();
      renderState();
      schedule();
    });
  }

  /*
   * ---------- Live visitors check-in ----------
   * A small anonymous id for this browser, the page being read, and whether the chat box is open.
   * On arrival, every 25 s while the tab is shown (60 s in the background), when the chat opens
   * or closes, and once more when the page closes. The answer can carry an agent's invite.
   */
  var VID = get('vid');
  if (!/^[a-f0-9]{24}$/.test(VID || '')) { VID = cid(); put('vid', VID); }
  var pingT = 0, pingBusy = false, invite = null, invAck = null, invNode = null, lastPingInfo = 0;
  function pingData() {
    var d = { vid: VID, page: location.href.slice(0, 1000), title: (document.title || '').slice(0, 160),
      open: isOpen && !document.hidden ? 1 : 0, hidden: document.hidden ? 1 : 0, token: token || null };
    if (Date.now() - lastPingInfo > 60000) { var i = J.info(true); if (i) { d.info = i; lastPingInfo = Date.now(); } }
    if (invAck) { d.inv = invAck[0]; d.inv_state = invAck[1]; }
    return d;
  }
  function ping() {
    if (PREVIEW || !C) return;
    clearTimeout(pingT);
    if (pingBusy) { pingT = setTimeout(ping, 1000); return; }
    pingBusy = true;
    var ack = invAck;
    req('ping', pingData(), function (err, j) {
      pingBusy = false;
      if (!err && ack === invAck) invAck = null;
      if (!err) gotInvite(j.invite || null);
      pingT = setTimeout(ping, document.hidden ? 60000 : 25000);
    });
  }
  window.addEventListener('pagehide', function () {
    if (PREVIEW || !C || !navigator.sendBeacon) return;
    var p = new URLSearchParams(), d = pingData();
    p.append('key', KEY);
    for (var k in d) if (d[k] != null) p.append(k, d[k]);
    p.append('left', '1');
    try { navigator.sendBeacon(API + '?action=ping', p); } catch (e) {}
  });
  document.addEventListener('visibilitychange', function () { if (C && !PREVIEW) ping(); });
  ['pushState', 'replaceState'].forEach(function (m) { // single-page sites: the new page shows at once
    var o = history[m];
    if (typeof o === 'function') history[m] = function () { var r = o.apply(this, arguments); setTimeout(function () { if (C && !PREVIEW) ping(); }, 50); return r; };
  });

  /* An agent's invite: pops up like the greeting, with their name; answering starts the chat. */
  function gotInvite(inv) {
    if (token) inv = null;
    var dismissed = +get('invx') || 0;
    if (inv && inv.id === dismissed) inv = null;
    if (!inv) {
      if (invite && !token) { invite = null; dropInviteNode(); renderPre(); }
      return;
    }
    if (invite && invite.id === inv.id) return;
    invite = inv;
    invAck = [inv.id, 'seen'];
    showInviteNode();
    renderPre();
    if (isOpen) { scrollEnd(); ding(); ping(); return; }
    clearTimeout(grTimer);
    grName.textContent = inv.name || C.greeting_name || C.header_title || '';
    grText.textContent = inv.body;
    gr.classList.remove('out');
    gr.hidden = false;
    grBadge.hidden = false;
    lbl.hidden = true;
    ding();
    ping(); // tell the team it was shown
  }
  function showInviteNode() {
    dropInviteNode();
    invNode = msgNode({ sender: 'agent', name: invite.name, body: invite.body, created_at: new Date(invite.id * 1000).toISOString() });
    list.appendChild(invNode);
  }
  function dropInviteNode() { if (invNode) { invNode.remove(); invNode = null; } }
  function dismissInvite() {
    if (!invite || token) return;
    put('invx', String(invite.id));
    invAck = [invite.id, 'dismissed'];
    invite = null;
    dropInviteNode();
    renderPre();
    ping();
  }

  /* ---------- start ---------- */
  function start() {
    build();
    if (PREVIEW) {
      window.addEventListener('message', function (e) {
        if (e.source !== window.parent || !e.data || e.data.type !== 'lcw-preview') return;
        C = e.data.config;
        online = C.online !== false;
        applyConfig();
        if (!list.firstChild) {
          addMsg({ id: -1, sender: 'visitor', body: 'Hi, do you handle orthodontic billing?' });
          addMsg({ id: -2, sender: 'agent', name: C.agent_name_mode === 'brand' ? C.brand_agent_name : C.agent_name_mode === 'none' ? '' : 'Sarah', body: 'Yes we do! How many providers are in your practice?' });
        }
        var nm = list.querySelector('.nm');
        if (nm) nm.textContent = C.agent_name_mode === 'brand' ? C.brand_agent_name : C.agent_name_mode === 'none' ? '' : 'Sarah';
        if (!loaded) { loaded = true; setOpen(true); }
        else if (!isOpen) { gr.hidden = true; scheduleGreeting(); }
      });
      window.parent.postMessage({ type: 'lcw-ready' }, '*');
      return;
    }
    req('config', null, function (err, j) {
      if (err) { console.warn('[Live chat] not shown: ' + err); host.remove(); return; }
      C = j.config;
      PASS = j.pass || '';
      CF_KEY = j.turnstile || '';
      online = C.online;
      applyConfig();
      if (token) poll();
      ping();
      if (get('o') === '1' && !MOBILE()) setOpen(true);
      else { scheduleGreeting(); scheduleAutoOpen(); }
    });
    // Shown / hidden tab: checked in at once, so the team's green / yellow light is current.
    document.addEventListener('visibilitychange', function () { if (token) poll(); });
    window.addEventListener('online', function () { fails = 0; net(true); if (token) poll(); });
    window.addEventListener('offline', function () { if (off) off.hidden = false; });
  }

  if (document.body) start();
  else document.addEventListener('DOMContentLoaded', start);
})();
