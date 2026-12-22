// Coach workspace: coach pages in tabs, optionally two side by side.
//
// Each tab is one same-origin <iframe>. Frames never move in the DOM (moving
// an iframe reloads it): they all sit in one layer over the stage and are
// positioned over whichever pane shows them; the rest are hidden, so their
// state (scroll, half-typed notes) survives switching tabs. Tabs, their
// current page and the split are remembered per browser in localStorage.
//
// A tab can also hold an outside site (Trainerize, or any https address from
// "+ → Web page…"): those panes get an address bar. Some sites refuse to be
// shown inside another page; for those "Pop out beside" opens the site in
// its own window on the right half of the screen.
(function(){
  var PAGES = [
    { label: 'Dashboard',            url: '../client-portal/' },
    { label: 'Agenda',               url: '../checkin-notes/' },
    { label: 'Assignment Library',   url: '../assignment-library/' },
    { label: 'Reminders',            url: '../reminders/' },
    { label: 'Forms',                url: '../client-portal/?open=forms' },
    { label: 'Competencies', url: '../client-portal/?open=curriculum' },
    { label: 'Client Database',      url: '../client-portal/?open=database' },
    { label: 'Trainerize',           trainerize: true },
    { label: 'Web page…',            ask: true }
  ];
  function trainerizeUrl(){ return window.CCTrainerize ? window.CCTrainerize.url() : 'https://www.trainerize.com/'; }
  var STORE_KEY = 'ccCoachWorkspace.v1';
  var SPLIT_MIN_WIDTH = 861;

  function $(id){ return document.getElementById(id); }
  function esc(s){ return String(s).replace(/[&<>"]/g, function(c){ return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;' }[c]; }); }

  var stage = $('wsStage');
  var panes = [$('wsPane0'), $('wsPane1')];
  var divider = $('wsDivider');
  var layer = document.createElement('div');
  stage.style.position = 'relative';
  stage.appendChild(layer);

  // state.panes[i] = id of the tab shown in pane i (pane 1 only when split).
  var state = { tabs: [], panes: [null, null], split: false, focus: 0, ratio: 0.5, seq: 0 };
  var frames = {};   // tab id → iframe

  function tabById(id){ for (var i = 0; i < state.tabs.length; i++) if (state.tabs[i].id === id) return state.tabs[i]; return null; }
  function splitAllowed(){ return window.innerWidth >= SPLIT_MIN_WIDTH; }
  function isSplit(){ return state.split && splitAllowed(); }
  function labelFor(url){
    for (var i = 0; i < PAGES.length; i++) if (PAGES[i].url === url) return PAGES[i].label;
    if (isWeb(url)) return /trainerize\./i.test(hostOf(url)) ? 'Trainerize' : hostOf(url);
    return 'Loading…';
  }
  function hostOf(u){ try { return new URL(u, location.href).host.replace(/^www\./, ''); } catch (e) { return u; } }
  // Sites known to refuse being shown inside another page (X-Frame-Options).
  var NO_FRAME = /(^|\.)(trainerize\.com|google\.com|facebook\.com|instagram\.com|linkedin\.com|notion\.so|github\.com)$/i;
  function refusesFrames(u){
    if (!isWeb(u)) return false;
    var h = hostOf(u);
    if (/^docs\.google\.com$|^drive\.google\.com$/i.test(h) && /\/(preview|pubhtml|embed)\b|embedded=true/.test(u)) return false;
    return NO_FRAME.test(h);
  }
  // Stand-in for a site that won't load in a frame: a button that opens it
  // beside this window (srcdoc shares this page's origin, so it can call us).
  function blockedPage(u){
    var name = /trainerize\./i.test(hostOf(u)) ? 'Trainerize' : hostOf(u);
    return '<!doctype html><meta charset="utf-8"><style>'
      + 'body{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;background:#f4f5f7;font-family:"Mulish",system-ui,-apple-system,"Segoe UI",sans-serif;color:#071f35;}'
      + 'div{max-width:420px;padding:24px;text-align:center;}h2{margin:0 0 8px;font-size:20px;}p{margin:0 0 18px;line-height:1.5;color:rgba(7,31,53,.65);font-size:15px;}'
      + 'button{border:0;border-radius:999px;background:#071f35;color:#fff;font:inherit;font-weight:800;font-size:14px;padding:12px 20px;cursor:pointer;}button:hover{background:#12385c;}'
      + '</style><div><h2>' + esc(name) + ' opens in its own window</h2>'
      + '<p>' + esc(name) + ' doesn’t allow itself to be shown inside another page, so it opens on the right half of your screen instead.</p>'
      + '<button type="button" onclick="parent.ccWsPopOut(' + esc(JSON.stringify(u)) + ')">Open ' + esc(name) + ' beside →</button></div>';
  }
  window.ccWsPopOut = function(u){ if (isSafeUrl(u)) popOutBeside(u); };
  // An outside site (not one of this site's own pages).
  function isWeb(u){
    try { return new URL(u, location.href).origin !== location.origin; } catch (e) { return false; }
  }

  // ─── Persistence (per-browser convenience; works fine without it) ─────
  function save(){
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({
        tabs: state.tabs.map(function(t){ return { id: t.id, url: t.url, title: t.title }; }),
        panes: state.panes, split: state.split, focus: state.focus, ratio: state.ratio, seq: state.seq
      }));
    } catch (e) {}
  }
  function load(){
    try {
      var s = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
      if (!s || !Array.isArray(s.tabs) || !s.tabs.length) return false;
      state.tabs = s.tabs.filter(function(t){ return t && typeof t.url === 'string' && isSafeUrl(t.url); })
        .map(function(t){ return { id: String(t.id), url: t.url, title: t.title || labelFor(t.url) }; });
      if (!state.tabs.length) return false;
      state.seq = +s.seq || state.tabs.length;
      state.panes = [tabById(s.panes && s.panes[0]) ? s.panes[0] : state.tabs[0].id,
                     tabById(s.panes && s.panes[1]) ? s.panes[1] : null];
      state.split = !!s.split && !!state.panes[1] && state.panes[1] !== state.panes[0];
      if (!state.split) state.panes[1] = null;
      state.focus = state.split && s.focus === 1 ? 1 : 0;
      state.ratio = Math.min(.8, Math.max(.2, +s.ratio || .5));
      return true;
    } catch (e) { return false; }
  }
  // This site's own pages, or an outside http(s) site.
  function isSafeUrl(u){
    try {
      var x = new URL(u, location.href);
      return x.origin === location.origin || x.protocol === 'https:' || x.protocol === 'http:';
    } catch (e) { return false; }
  }

  // ─── Tabs ─────────────────────────────────────────────────────────────
  function newTab(url, title){
    var t = { id: 't' + (++state.seq), url: url, title: title || labelFor(url) };
    state.tabs.push(t);
    return t;
  }
  function frameFor(t){
    var f = frames[t.id];
    if (f) return f;
    f = document.createElement('iframe');
    f.className = 'ws-frame';
    f.title = t.title;
    f.hidden = true;
    if (isWeb(t.url)) {
      f.setAttribute('allow', 'clipboard-read; clipboard-write; fullscreen');
      f.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
    }
    if (refusesFrames(t.url)) {
      // Would only show the browser's "refused to connect" page.
      f.srcdoc = blockedPage(t.url);
    } else {
      f.src = t.url;
    }
    t.loading = true;
    f.addEventListener('load', function(){ t.loading = false; readFrame(t); renderTabs(); });
    layer.appendChild(f);
    frames[t.id] = f;
    return f;
  }

  // What the page in a tab is showing right now, for the tab's label.
  function readFrame(t){
    var f = frames[t.id]; if (!f || isWeb(t.url)) return;
    var doc, win;
    try { win = f.contentWindow; doc = f.contentDocument; } catch (e) { return; }
    if (!doc || !win) return;
    var title = '';
    try {
      var url = win.location.pathname + win.location.search + win.location.hash;
      // Store relative to this page so a saved workspace survives a domain change.
      if (url && win.location.href !== 'about:blank') t.url = url;
      var nav = doc.querySelector('[data-coach-nav] .is-active');
      if (nav && nav.offsetParent !== null) title = nav.textContent.trim();
      if (!title) {
        var w = doc.getElementById('cpWelcome');
        var m = w && w.offsetParent !== null && /Welcome to Your Race, (.+?)\.?$/.exec(w.textContent.trim());
        if (m) title = m[1];
      }
      if (!title) title = (doc.title || '').replace(/\s*\|\s*Chasing Change\s*$/, '').trim();
    } catch (e) {}
    if (title && title !== t.title) { t.title = title; f.title = title; return true; }
    return false;
  }

  function showTab(id){
    var p = state.focus;
    if (isSplit() && state.panes[1 - p] === id) {
      // Already on the other side: swap the two.
      state.panes[1 - p] = state.panes[p];
    }
    state.panes[p] = id;
    render();
  }

  function openPage(url, title){
    var t = newTab(url, title);
    state.panes[isSplit() ? state.focus : 0] = t.id;
    render();
  }

  function closeTab(id){
    var idx = -1;
    state.tabs.forEach(function(t, i){ if (t.id === id) idx = i; });
    if (idx < 0) return;
    state.tabs.splice(idx, 1);
    if (frames[id]) { frames[id].remove(); delete frames[id]; }
    if (!state.tabs.length) { newTab(PAGES[0].url); }
    [0, 1].forEach(function(p){
      if (state.panes[p] !== id) return;
      var other = state.panes[1 - p];
      var pick = state.tabs[Math.min(idx, state.tabs.length - 1)];
      if (pick && pick.id === other) pick = state.tabs.filter(function(t){ return t.id !== other; })[0] || null;
      state.panes[p] = pick ? pick.id : null;
    });
    if (state.split && (!state.panes[0] || !state.panes[1])) unsplit(state.panes[0] ? 1 : 0, true);
    render();
  }

  // ─── Split ────────────────────────────────────────────────────────────
  function split(){
    if (!splitAllowed()) return;
    var left = state.panes[0];
    var other = state.tabs.filter(function(t){ return t.id !== left; })[0];
    if (!other) {
      // Nothing else open: pair the dashboard with check-ins (or vice versa).
      var cur = tabById(left);
      var url = cur && /checkin-notes/.test(cur.url) ? PAGES[0].url : PAGES[1].url;
      other = newTab(url);
    }
    state.split = true;
    state.panes[1] = other.id;
    state.focus = 1;
    render();
  }
  // Close pane p; the other one fills the screen.
  function unsplit(p, quiet){
    if (p === 0) state.panes[0] = state.panes[1];
    state.panes[1] = null;
    state.split = false;
    state.focus = 0;
    if (!quiet) render();
  }
  function setFocus(p){
    if (!isSplit() || state.focus === p) return;
    state.focus = p;
    render();
  }

  // ─── Rendering ────────────────────────────────────────────────────────
  function renderTabs(){
    var splitOn = isSplit();
    var activeId = state.panes[splitOn ? state.focus : 0];
    $('wsTabs').innerHTML = state.tabs.map(function(t){
      var side = splitOn ? (state.panes[0] === t.id ? 'L' : state.panes[1] === t.id ? 'R' : '') : '';
      var cls = 'ws-tab' + (t.id === activeId ? ' is-active' : side ? ' is-shown' : '') + (t.loading ? ' is-loading' : '');
      return '<div class="' + cls + '" role="tab" tabindex="0" data-tab="' + esc(t.id) + '" aria-selected="' + (t.id === activeId) + '" title="' + esc(t.title) + '">'
        + (isWeb(t.url) ? '<span class="ws-tab-web" aria-hidden="true">🌐</span>' : '')
        + '<span class="ws-tab-title">' + esc(t.title) + '</span>'
        + (side ? '<span class="ws-tab-side" aria-label="' + (side === 'L' ? 'Left side' : 'Right side') + '">' + side + '</span>' : '')
        + '<button type="button" class="ws-tab-close" data-close="' + esc(t.id) + '" aria-label="Close ' + esc(t.title) + '" title="Close tab">×</button>'
        + '</div>';
    }).join('');
    [0, 1].forEach(function(p){
      var t = tabById(state.panes[p]);
      var head = panes[p].querySelector('.ws-pane-head');
      head.querySelector('.ws-pane-title').textContent = t ? t.title : '';
      head.querySelector('[data-act="open"]').href = t ? t.url : '#';
      var bar = panes[p].querySelector('.ws-webbar');
      var web = !!t && isWeb(t.url);
      bar.hidden = !web;
      var inp = bar.querySelector('.ws-webbar-url');
      if (web && document.activeElement !== inp) inp.value = t.url;
    });
    var ft = tabById(state.panes[isSplit() ? state.focus : 0]);
    $('wsOpenBtn').href = ft ? ft.url : '#';
    $('wsReloadBtn').hidden = $('wsOpenBtn').hidden = isSplit();
    document.title = (tabById(activeId) ? tabById(activeId).title + ' · ' : '') + 'Workspace | Chasing Change';
  }

  function render(){
    var splitOn = isSplit();
    stage.classList.toggle('is-split', splitOn);
    panes[1].hidden = !splitOn;
    divider.hidden = !splitOn;
    panes[0].querySelector('[data-act="unsplit"]').hidden = !splitOn;
    panes.forEach(function(el, p){ el.classList.toggle('is-focus', !splitOn || state.focus === p); });
    panes[0].style.flex = splitOn ? '0 0 calc(' + (state.ratio * 100) + '% - 5px)' : '1 1 auto';
    panes[1].style.flex = '1 1 0';
    $('wsSplitBtn').setAttribute('aria-pressed', String(state.split));
    $('wsSplitBtn').title = state.split ? 'Back to one page' : 'Show two tabs side by side';

    var shown = {};
    [0, 1].forEach(function(p){
      if (p === 1 && !splitOn) return;
      var t = tabById(state.panes[p]);
      if (t) { frameFor(t); shown[t.id] = p; }
    });
    Object.keys(frames).forEach(function(id){ frames[id].hidden = !(id in shown); frames[id].dataset.pane = id in shown ? shown[id] : ''; });
    renderTabs();
    place();
    save();
  }

  // Lay each visible frame over its pane's body.
  function place(){
    var base = stage.getBoundingClientRect();
    Object.keys(frames).forEach(function(id){
      var f = frames[id];
      if (f.hidden) return;
      var r = panes[+f.dataset.pane].querySelector('.ws-pane-body').getBoundingClientRect();
      f.style.left = (r.left - base.left) + 'px';
      f.style.top = (r.top - base.top) + 'px';
      f.style.width = r.width + 'px';
      f.style.height = r.height + 'px';
    });
  }
  window.addEventListener('resize', function(){ render(); });
  if (window.ResizeObserver) new ResizeObserver(place).observe(stage);

  // Keep tab labels and saved pages current as you click around inside them.
  setInterval(function(){
    var changed = false;
    state.tabs.forEach(function(t){ if (frames[t.id] && readFrame(t)) changed = true; });
    if (changed) renderTabs();
    save();
  }, 1500);

  // ─── Events ───────────────────────────────────────────────────────────
  $('wsTabs').addEventListener('click', function(e){
    var c = e.target.closest('[data-close]');
    if (c) { e.stopPropagation(); closeTab(c.getAttribute('data-close')); return; }
    var t = e.target.closest('[data-tab]');
    if (t) showTab(t.getAttribute('data-tab'));
  });
  $('wsTabs').addEventListener('auxclick', function(e){
    var t = e.target.closest('[data-tab]');
    if (t && e.button === 1) { e.preventDefault(); closeTab(t.getAttribute('data-tab')); }
  });
  $('wsTabs').addEventListener('keydown', function(e){
    var t = e.target.closest('[data-tab]');
    if (!t || e.target.closest('[data-close]')) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); showTab(t.getAttribute('data-tab')); }
    else if (e.key === 'Delete') { e.preventDefault(); closeTab(t.getAttribute('data-tab')); }
  });

  var menu = $('wsMenu'), newBtn = $('wsNewBtn');
  menu.innerHTML = '<p class="ws-menu-label">Open in a new tab</p>' + PAGES.map(function(pg, i){
    return (pg.trainerize ? '<div class="ws-menu-sep" role="separator"></div>' : '')
      + '<button type="button" class="ws-menu-item" role="menuitem" data-page="' + i + '">' + esc(pg.label) + '</button>';
  }).join('');
  function toggleMenu(open){
    menu.hidden = !open;
    newBtn.setAttribute('aria-expanded', String(open));
    if (open) menu.querySelector('button').focus();
  }
  newBtn.addEventListener('click', function(){ toggleMenu(menu.hidden); });
  menu.addEventListener('click', function(e){
    var b = e.target.closest('[data-page]'); if (!b) return;
    var pg = PAGES[+b.getAttribute('data-page')];
    toggleMenu(false);
    if (pg.trainerize) { if (window.CCTrainerize) window.CCTrainerize.ensureUrl(); popOutBeside(trainerizeUrl()); return; }
    if (pg.ask) {
      var u = askWebUrl('');
      if (u && refusesFrames(u)) popOutBeside(u);
      else if (u) openPage(u);
      return;
    }
    openPage(pg.url, pg.label);
  });
  document.addEventListener('click', function(e){
    if (!menu.hidden && !e.target.closest('#wsMenu') && !e.target.closest('#wsNewBtn')) toggleMenu(false);
  });
  document.addEventListener('keydown', function(e){
    if (e.key === 'Escape' && !menu.hidden) { toggleMenu(false); newBtn.focus(); }
  });

  $('wsSplitBtn').addEventListener('click', function(){
    if (state.split) unsplit(1); else split();
  });

  function reloadPane(p){
    var t = tabById(state.panes[p]); if (!t || !frames[t.id]) return;
    try { frames[t.id].contentWindow.location.reload(); } catch (e) { frames[t.id].src = t.url; }
    t.loading = true; renderTabs();
  }
  $('wsReloadBtn').addEventListener('click', function(){ reloadPane(0); });
  panes.forEach(function(el, p){
    el.addEventListener('pointerdown', function(){ setFocus(p); });
    el.querySelector('[data-act="reload"]').addEventListener('click', function(){ reloadPane(p); });
    el.querySelector('[data-act="unsplit"]').addEventListener('click', function(e){ e.stopPropagation(); unsplit(p); });
  });
  // Clicking into a page moves keyboard focus into its frame; follow it so
  // that pane becomes the one the tab strip fills.
  window.addEventListener('blur', function(){
    setTimeout(function(){
      var a = document.activeElement;
      if (a && a.classList && a.classList.contains('ws-frame') && a.dataset.pane !== '') setFocus(+a.dataset.pane);
    }, 0);
  });

  function askWebUrl(cur){
    var v = window.prompt('Web address to open in a tab:', cur || 'https://');
    return v == null ? null : cleanUrl(v);
  }
  function cleanUrl(v){
    v = String(v || '').trim();
    if (!v) return null;
    if (!/^[a-z]+:\/\//i.test(v) && !/^[.\/]/.test(v)) v = 'https://' + v;
    return isSafeUrl(v) ? v : null;
  }
  // Point a pane's tab somewhere new (outside sites only; coach pages keep
  // their own navigation).
  function navigatePane(p, u){
    var t = tabById(state.panes[p]); if (!t || !u) return;
    t.url = u;
    t.title = labelFor(u);
    if (frames[t.id]) {
      if (refusesFrames(u)) { frames[t.id].removeAttribute('src'); frames[t.id].srcdoc = blockedPage(u); }
      else { frames[t.id].removeAttribute('srcdoc'); frames[t.id].src = u; }
      t.loading = true;
    }
    render();
  }
  function popOutBeside(u){
    var sw = screen.availWidth || 1440, sh = screen.availHeight || 900;
    var w = window.open(u, 'ccWorkspacePop', 'popup=yes,left=' + ((screen.availLeft || 0) + Math.round(sw / 2)) + ',top=' + (screen.availTop || 0) + ',width=' + Math.round(sw / 2) + ',height=' + sh);
    if (!w) window.open(u, '_blank', 'noopener');
  }
  panes.forEach(function(el, p){
    var bar = el.querySelector('.ws-webbar');
    bar.addEventListener('submit', function(e){
      e.preventDefault();
      var u = cleanUrl(bar.querySelector('.ws-webbar-url').value);
      if (u) navigatePane(p, u);
    });
    bar.querySelector('[data-act="popout"]').addEventListener('click', function(){
      var t = tabById(state.panes[p]); if (t) popOutBeside(t.url);
    });
  });

  // Divider: drag (or arrow keys) to resize the two sides.
  divider.addEventListener('pointerdown', function(e){
    e.preventDefault();
    divider.setPointerCapture(e.pointerId);
    divider.classList.add('is-drag');
    document.body.classList.add('is-dragging');
    function move(ev){
      var r = stage.getBoundingClientRect();
      state.ratio = Math.min(.8, Math.max(.2, (ev.clientX - r.left - 10) / (r.width - 20)));
      render();
    }
    function up(){
      divider.classList.remove('is-drag');
      document.body.classList.remove('is-dragging');
      divider.removeEventListener('pointermove', move);
      divider.removeEventListener('pointerup', up);
      divider.removeEventListener('pointercancel', up);
    }
    divider.addEventListener('pointermove', move);
    divider.addEventListener('pointerup', up);
    divider.addEventListener('pointercancel', up);
  });
  divider.addEventListener('dblclick', function(){ state.ratio = .5; render(); });
  divider.addEventListener('keydown', function(e){
    var d = e.key === 'ArrowLeft' ? -.05 : e.key === 'ArrowRight' ? .05 : 0;
    if (!d) return;
    e.preventDefault();
    state.ratio = Math.min(.8, Math.max(.2, state.ratio + d));
    render();
  });

  // ─── Start ────────────────────────────────────────────────────────────
  // ?open=<url> (same site) adds that page as a tab.
  if (!load()) {
    var first = newTab(PAGES[0].url);
    newTab(PAGES[1].url);
    state.panes = [first.id, null];
  }
  var params = new URLSearchParams(location.search);
  var q = params.get('open');
  if (q === 'trainerize') { try { history.replaceState(null, '', location.pathname); } catch (e) {} q = null; }
  if (q && isSafeUrl(q)) {
    // Reuse an open tab for the same page instead of stacking duplicates.
    var t = state.tabs.filter(function(x){ return x.url === q; })[0] || newTab(q);
    if (params.get('split') === '1' && splitAllowed()) {
      // Dashboard on the left, this on the right.
      var dash = state.tabs.filter(function(x){ return x.id !== t.id && /client-portal\/?$/.test(x.url.split(/[?#]/)[0]); })[0] || newTab(PAGES[0].url);
      state.split = true;
      state.panes = [dash.id, t.id];
      state.focus = 1;
    } else {
      state.panes[isSplit() ? state.focus : 0] = t.id;
    }
    try { history.replaceState(null, '', location.pathname); } catch (e) {}
  }
  render();
})();
