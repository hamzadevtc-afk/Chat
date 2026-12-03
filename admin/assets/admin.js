/* Live Chat dashboard — vanilla JS, no build step. */
(function () {
  'use strict';
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  var CSRF = ($('meta[name="csrf-token"]') || {}).content || '';
  var IS_ADMIN = document.body.dataset.admin === '1';
  var BASE_TITLE = document.body.dataset.title || document.title;

  function store(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { return null; } }

  /* ---------- API ---------- */
  function api(action, params, method) {
    method = method || 'GET';
    var url = 'api.php?action=' + encodeURIComponent(action);
    var opt = { method: method, credentials: 'same-origin', headers: {} };
    if (method === 'GET' && params) url += '&' + new URLSearchParams(params).toString();
    if (method === 'POST') {
      opt.headers['X-CSRF-Token'] = CSRF;
      opt.body = new URLSearchParams(params || {});
    }
    return fetch(url, opt).then(function (r) {
      if (r.status === 401) { location.href = 'login.php'; throw new Error('logged out'); }
      return r.json();
    }).then(function (j) {
      if (!j.ok) throw new Error(j.error || 'error');
      return j;
    });
  }

  /* ---------- helpers ---------- */
  function el(tag, cls, text, parent) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    if (parent) parent.appendChild(e);
    return e;
  }
  function timeAgo(iso) {
    if (!iso) return '—';
    var d = new Date(iso), s = (Date.now() - d) / 1000;
    if (s < 60) return 'now';
    if (s < 3600) return Math.floor(s / 60) + 'm';
    if (s < 86400) return Math.floor(s / 3600) + 'h';
    if (s < 604800) return Math.floor(s / 86400) + 'd';
    return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  }
  function fullTime(iso) {
    var d = new Date(iso);
    var t = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    return d.toDateString() === new Date().toDateString() ? t : d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }) + ' ' + t;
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
  function toast(msg, type) {
    var t = el('div', 'toast ' + (type || ''), msg, document.body);
    setTimeout(function () { t.remove(); }, 3000);
  }
  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    var ta = el('textarea', '', null, document.body);
    ta.value = text; ta.select();
    try { document.execCommand('copy'); } finally { ta.remove(); }
    return Promise.resolve();
  }

  /* ---------- sound + notifications ---------- */
  var actx = null;
  function isMuted() { return store('lc_muted') === '1'; }
  function chime() {
    if (isMuted()) return;
    var audioFile = new Audio('assets/notify.mp3');
    audioFile.volume = 0.6;
    audioFile.play().catch(function () {
      try {
        actx = actx || new (window.AudioContext || window.webkitAudioContext)();
        var t = actx.currentTime;
        [660, 880, 1320].forEach(function (f, i) {
          var o = actx.createOscillator(), g = actx.createGain();
          o.frequency.value = f; o.type = 'sine';
          g.gain.setValueAtTime(0.0001, t + i * 0.09);
          g.gain.exponentialRampToValueAtTime(0.18, t + i * 0.09 + 0.02);
          g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.09 + 0.3);
          o.connect(g); g.connect(actx.destination); o.start(t + i * 0.09); o.stop(t + i * 0.09 + 0.32);
        });
      } catch (e) {}
    });
  }
  function notify(n) {
    if (!document.hidden || !('Notification' in window) || Notification.permission !== 'granted') return;
    try { new Notification('New chat message', { body: n + ' unread conversation' + (n === 1 ? '' : 's'), tag: 'lc-unread' }); } catch (e) {}
  }
  // Ask once, on the first click (browsers require a user gesture).
  document.addEventListener('click', function askOnce() {
    document.removeEventListener('click', askOnce);
    if (actx === null) { try { actx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) {} }
    if ('Notification' in window && Notification.permission === 'default' && !store('lc_notif_asked')) {
      store('lc_notif_asked', '1');
      Notification.requestPermission();
    }
  });

  var muteBtn = $('[data-mute-toggle]');
  function renderMute() { if (muteBtn) { muteBtn.textContent = isMuted() ? '🔕' : '🔔'; muteBtn.setAttribute('aria-pressed', isMuted() ? 'true' : 'false'); } }
  if (muteBtn) muteBtn.onclick = function () { store('lc_muted', isMuted() ? '0' : '1'); renderMute(); };
  renderMute();

  /* ---------- online / away ---------- */
  var awayBtn = $('[data-away-toggle]');
  function renderAway(away) {
    if (!awayBtn) return;
    awayBtn.classList.toggle('is-away', away);
    awayBtn.classList.toggle('is-online', !away);
    awayBtn.setAttribute('aria-pressed', away ? 'true' : 'false');
    $('.label', awayBtn).textContent = away ? 'Away' : 'Online';
  }
  if (awayBtn) awayBtn.onclick = function () {
    var away = !awayBtn.classList.contains('is-away');
    renderAway(away);
    api('set_away', { away: away ? 1 : 0 }, 'POST').catch(function () { renderAway(!away); toast('Could not change status', 'error'); });
  };

  /* ---------- heartbeat: online status, badges, tab title, sound ---------- */
  var lastUnreadMsgs = null;
  function heartbeat() {
    api('heartbeat', {}, 'POST').then(function (j) {
      $$('[data-badge-project]').forEach(function (b) {
        var n = j.projects[b.dataset.badgeProject] || 0;
        b.textContent = n; b.hidden = !n;
      });
      $$('[data-badge-total]').forEach(function (b) { b.textContent = j.unread_chats; b.hidden = !j.unread_chats; });
      document.title = (j.unread_chats ? '(' + j.unread_chats + ') ' : '') + BASE_TITLE;
      if (lastUnreadMsgs !== null && j.unread_msgs > lastUnreadMsgs) { chime(); notify(j.unread_chats); }
      lastUnreadMsgs = j.unread_msgs;
      renderAway(j.is_away);
    }).catch(function () {}).then(function () { setTimeout(heartbeat, 5000); });
  }
  if (document.body.dataset.page) heartbeat();

  /* ---------- small UI behaviours ---------- */
  $$('form[data-confirm]').forEach(function (f) {
    f.addEventListener('submit', function (e) { if (!confirm(f.dataset.confirm)) e.preventDefault(); });
  });
  $$('[data-copy]').forEach(function (b) {
    b.onclick = function () {
      var src = $(b.dataset.copy);
      copyText(src.textContent).then(function () { var t = b.textContent; b.textContent = 'Copied ✓'; setTimeout(function () { b.textContent = t; }, 1800); });
    };
  });
  $$('[data-time]').forEach(function (n) { if (n.dataset.time) { n.textContent = timeAgo(n.dataset.time); n.title = fullTime(n.dataset.time); } });
  var sideBtn = $('[data-toggle-sidebar]');
  if (sideBtn) sideBtn.onclick = function () { document.body.classList.toggle('sidebar-open'); };
  $$('[data-collapse]').forEach(function (h) { h.onclick = function () { h.parentNode.classList.toggle('collapsed'); }; });

  // colour picker <-> hex text
  function bindColor(picker) {
    var txt = document.getElementById(picker.dataset.colorFor);
    if (!txt) return;
    picker.addEventListener('input', function () { txt.value = picker.value.toUpperCase(); txt.dispatchEvent(new Event('input', { bubbles: true })); });
    txt.addEventListener('input', function () { if (/^#[0-9a-f]{6}$/i.test(txt.value)) picker.value = txt.value; });
  }
  $$('input[type=color][data-color-for]').forEach(bindColor);
  $$('[data-clear]').forEach(function (b) {
    b.onclick = function () { var t = document.getElementById(b.dataset.clear); t.value = ''; t.dispatchEvent(new Event('input', { bubbles: true })); };
  });

  // settings page: live dashboard colours
  $$('[data-app-var]').forEach(function (i) {
    i.addEventListener('input', function () { if (/^#[0-9a-f]{6}$/i.test(i.value)) document.documentElement.style.setProperty(i.dataset.appVar, i.value); });
  });

  // users page: project ticks only for agents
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
    var fakeSite =
      '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>' +
      'body{margin:0;font-family:system-ui,sans-serif;background:#F4F3F8;color:#999}.n{height:56px;background:#fff;border-bottom:1px solid #e7e5ee}' +
      '.c{max-width:520px;margin:28px auto;padding:0 20px}.l{height:14px;background:#E4E1EC;border-radius:7px;margin:12px 0}.h{height:28px;width:60%;background:#D9D5E4}' +
      '</style></head><body><div class="n"></div><div class="c"><div class="l h"></div><div class="l"></div><div class="l" style="width:85%"></div>' +
      '<div class="l" style="width:70%"></div><div class="l" style="width:90%"></div></div>' +
      '<script src="' + new URL(P.widgetUrl, location.href).href + '" data-preview data-key="preview"><\/script></body></html>';
    frame.srcdoc = fakeSite;

    function collect() {
      var c = {};
      Object.keys(P.defaults).forEach(function (k) { c[k] = P.defaults[k]; });
      $$('[data-w]', form).forEach(function (i) {
        var v = i.value;
        c[i.dataset.w] = i.type === 'number' ? (parseInt(v, 10) || 0) : v;
      });
      ['brand_color', 'text_on_brand', 'panel_bg', 'panel_text', 'agent_bubble_bg', 'agent_bubble_text', 'online_color', 'away_color', 'badge_color'].forEach(function (k) {
        if (!/^#[0-9a-f]{6}$/i.test(c[k])) c[k] = P.defaults[k];
      });
      if (c.accent_color && !/^#[0-9a-f]{6}$/i.test(c.accent_color)) c.accent_color = '';
      c.online = previewOnline;
      return c;
    }
    function push() {
      clearTimeout(pend);
      pend = setTimeout(function () {
        if (ready && frame.contentWindow) frame.contentWindow.postMessage({ type: 'lcw-preview', config: collect() }, '*');
      }, 40);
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
  var inbox = $('[data-inbox]');
  if (inbox) initInbox(inbox);

  function initInbox(root) {
    var S = {
      project: +root.dataset.project || 0, status: 'open', q: '', page: 1,
      conv: +root.dataset.conversation || 0, lastId: 0, convData: null,
      listTimer: 0, msgTimer: 0, loadingMsgs: false
    };
    var listBox = $('[data-conv-items]', root), moreBtn = $('[data-more]', root), view = $('[data-conv-view]', root);
    var projSel = $('[data-filter-project]', root), search = $('[data-search]', root);
    var V = {}; // view elements

    projSel.onchange = function () { S.project = +projSel.value; S.page = 1; syncUrl(); loadList(); };
    $$('[data-status]', root).forEach(function (b) {
      b.onclick = function () {
        S.status = b.dataset.status; S.page = 1;
        $$('[data-status]', root).forEach(function (x) { x.classList.toggle('on', x === b); });
        loadList();
      };
    });
    var st = 0;
    search.oninput = function () { clearTimeout(st); st = setTimeout(function () { S.q = search.value.trim(); S.page = 1; loadList(); }, 300); };
    moreBtn.onclick = function () { S.page++; loadList(true); };

    function syncUrl() {
      var p = new URLSearchParams();
      if (S.project) p.set('project', S.project);
      if (S.conv) p.set('c', S.conv);
      history.replaceState(null, '', 'inbox.php' + (p.toString() ? '?' + p : ''));
    }

    /* ----- list ----- */
    function loadList(append) {
      clearTimeout(S.listTimer);
      var pages = append ? [S.page] : [];
      if (!append) for (var i = 1; i <= S.page; i++) pages.push(i);
      Promise.all(pages.map(function (pg) {
        return api('conversations', { project_id: S.project, status: S.status, q: S.q, page: pg });
      })).then(function (res) {
        var items = [];
        res.forEach(function (r) { items = items.concat(r.conversations); });
        renderList(items, append);
        moreBtn.hidden = !res[res.length - 1].has_more;
      }).catch(function () {}).then(function () {
        S.listTimer = setTimeout(function () { loadList(); }, 5000);
      });
    }
    function renderList(items, append) {
      if (!append) listBox.textContent = '';
      if (!items.length && !append) { el('p', 'muted pad', S.q ? 'No matches.' : 'No conversations here yet.', listBox); return; }
      items.forEach(function (c) {
        var row = el('button', 'conv-item' + (c.unread ? ' unread' : '') + (c.id === S.conv ? ' active' : ''), null, listBox);
        row.type = 'button';
        row.dataset.id = c.id;
        var top = el('div', 'ci-top', null, row);
        el('span', 'ci-name', c.visitor_name || 'Visitor #' + c.id, top);
        var tm = el('span', 'ci-time', timeAgo(c.last_message_at), top);
        tm.title = fullTime(c.last_message_at);
        var bot = el('div', 'ci-bot', null, row);
        el('span', 'ci-preview', (c.preview_sender === 'agent' ? 'You: ' : '') + (c.preview || ''), bot);
        if (c.unread) el('span', 'badge', c.unread, bot);
        var meta = el('div', 'ci-meta', null, row);
        if (!S.project) { var pt = el('span', 'ci-project', c.project_name, meta); pt.style.setProperty('--c', c.brand_color); }
        if (c.status === 'closed') el('span', 'pill muted xs', 'closed', meta);
        row.onclick = function () { openConv(c.id); };
      });
    }

    /* ----- conversation view ----- */
    function openConv(id) {
      S.conv = id; S.lastId = 0; S.convData = null;
      clearTimeout(S.msgTimer);
      syncUrl();
      $$('.conv-item', listBox).forEach(function (r) {
        var on = +r.dataset.id === id;
        r.classList.toggle('active', on);
        if (on) { r.classList.remove('unread'); var b = $('.badge', r); if (b) b.remove(); }
      });
      root.classList.add('has-conv');
      buildView();
      loadMessages();
    }

    function buildView() {
      view.textContent = '';
      var head = el('div', 'cv-head', null, view);
      var back = el('button', 'btn ghost sm back', '← Back', head);
      back.type = 'button';
      back.onclick = function () { root.classList.remove('has-conv'); S.conv = 0; clearTimeout(S.msgTimer); syncUrl(); };
      var titles = el('div', 'cv-titles', null, head);
      V.name = el('h2', '', 'Loading…', titles);
      V.sub = el('div', 'muted small', '', titles);
      var actions = el('div', 'cv-actions', null, head);
      V.toggle = el('button', 'btn ghost sm', 'Close chat', actions);
      V.toggle.type = 'button';
      V.toggle.onclick = toggleStatus;
      V.copy = el('button', 'btn ghost sm', 'Copy email', actions);
      V.copy.type = 'button';
      V.copy.onclick = function () { if (S.convData && S.convData.visitor_email) copyText(S.convData.visitor_email).then(function () { toast('Email copied'); }); };
      if (IS_ADMIN) {
        var del = el('button', 'btn ghost sm danger-text', 'Delete', actions);
        del.type = 'button';
        del.onclick = deleteConv;
      }

      var body = el('div', 'cv-body', null, view);
      var main = el('div', 'cv-main', null, body);
      V.thread = el('div', 'thread', null, main);
      var form = el('form', 'reply', null, main);
      V.input = el('textarea', '', null, form);
      V.input.rows = 2; V.input.maxLength = 2000;
      V.input.placeholder = 'Type your reply…  (Enter to send, Shift+Enter for a new line)';
      var sendBtn = el('button', 'btn primary', 'Send', form);
      form.onsubmit = function (e) { e.preventDefault(); sendReply(); };
      V.input.onkeydown = function (e) { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendReply(); } };
      V.send = sendBtn;

      V.info = el('aside', 'visitor-panel', null, body);
    }

    function renderInfo(c) {
      S.convData = c;
      V.name.textContent = c.visitor_name || 'Visitor #' + c.id;
      V.sub.textContent = c.project_name + ' · ' + (c.status === 'open' ? 'Open' : 'Closed') + (c.assigned_to ? ' · ' + c.assigned_to : '');
      V.toggle.textContent = c.status === 'open' ? 'Close chat' : 'Reopen';
      V.copy.hidden = !c.visitor_email;
      V.info.textContent = '';
      el('h3', '', 'Visitor', V.info);
      var dl = el('dl', '', null, V.info);
      function row(label, value, link) {
        el('dt', '', label, dl);
        var dd = el('dd', '', null, dl);
        if (value && link) { var a = el('a', '', value, dd); a.href = value; a.target = '_blank'; a.rel = 'noopener noreferrer'; }
        else dd.textContent = value || '—';
      }
      row('Name', c.visitor_name);
      row('Email', c.visitor_email);
      row('Page', c.page_url, /^https?:/i.test(c.page_url || ''));
      row('Referrer', c.referrer, /^https?:/i.test(c.referrer || ''));
      row('Browser', browserName(c.user_agent));
      row('IP', c.ip_address);
      row('First seen', c.created_at ? fullTime(c.created_at) : '');
    }

    function addMessage(m) {
      if ($('[data-mid="' + m.id + '"]', V.thread)) return;
      var near = V.thread.scrollHeight - V.thread.scrollTop - V.thread.clientHeight < 80;
      var cls = m.sender === 'visitor' ? 'visitor' : m.sender === 'agent' ? 'agent' : 'system';
      var r = el('div', 'tm ' + cls, null, V.thread);
      r.dataset.mid = m.id;
      if (cls === 'system') { r.textContent = m.body + ' · ' + fullTime(m.created_at); }
      else {
        var b = el('div', 'bubble', null, r);
        linkify(b, m.body);
        el('div', 'meta', (cls === 'agent' ? (m.name || 'Agent') + ' · ' : '') + fullTime(m.created_at), r);
      }
      if (near || !S.lastId) V.thread.scrollTop = V.thread.scrollHeight;
    }

    function loadMessages() {
      if (!S.conv || S.loadingMsgs) return;
      var id = S.conv;
      S.loadingMsgs = true;
      api('messages', { conversation_id: id, after_id: S.lastId }).then(function (j) {
        if (id !== S.conv) return;
        renderInfo(j.conversation);
        var first = !S.lastId;
        j.messages.forEach(function (m) { addMessage(m); if (m.id > S.lastId) S.lastId = m.id; });
        if (first) V.thread.scrollTop = V.thread.scrollHeight;
      }).catch(function (err) {
        if (id === S.conv && err.message === 'not_found') {
          view.textContent = '';
          el('div', 'conv-empty', 'This conversation no longer exists or you do not have access.', view);
          S.conv = 0; syncUrl();
        }
      }).then(function () {
        S.loadingMsgs = false;
        if (!S.conv) return;
        clearTimeout(S.msgTimer);
        // switched conversation while this request was in flight → load the new one now
        S.msgTimer = setTimeout(loadMessages, S.conv === id ? 3000 : 0);
      });
    }

    function sendReply() {
      var text = V.input.value.trim();
      if (!text || V.send.disabled) return;
      V.send.disabled = true;
      api('reply', { conversation_id: S.conv, body: text }, 'POST').then(function (j) {
        V.input.value = '';
        addMessage(j.message);
        V.thread.scrollTop = V.thread.scrollHeight;
        if (S.convData && S.convData.status === 'closed') loadMessages();
      }).catch(function (e) { toast(e.message === 'too_long' ? 'Message is too long (2,000 max)' : 'Reply not sent — try again', 'error'); })
        .then(function () { V.send.disabled = false; V.input.focus(); });
    }

    function toggleStatus() {
      if (!S.convData) return;
      var next = S.convData.status === 'open' ? 'closed' : 'open';
      api('set_status', { conversation_id: S.conv, status: next }, 'POST').then(function () {
        S.convData.status = next;
        renderInfo(S.convData);
        loadMessages();
        loadList();
      }).catch(function () { toast('Could not update the chat', 'error'); });
    }

    function deleteConv() {
      if (!confirm('Delete this conversation and all its messages? This cannot be undone.')) return;
      api('delete_conversation', { conversation_id: S.conv }, 'POST').then(function () {
        toast('Conversation deleted');
        S.conv = 0; syncUrl();
        root.classList.remove('has-conv');
        view.textContent = '';
        el('div', 'conv-empty', 'Select a conversation.', view);
        loadList();
      }).catch(function () { toast('Could not delete', 'error'); });
    }

    loadList();
    if (S.conv) openConv(S.conv);
  }
})();
