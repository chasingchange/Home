// Trainerize, next to the coach pages.
//
//   CCTrainerize.url()            → the coach's Trainerize address (saved on this device)
//   CCTrainerize.askUrl()         → prompt to change it; returns the new one (or null)
//   CCTrainerize.openWindow()     → a floating window over the page: drag it by its
//                                   bar, resize from the corner, minimise or close
//   CCTrainerize.popOut()         → Trainerize in its own browser window, tiled on the
//                                   right half of the screen (always works)
//   CCTrainerize.workspaceUrl(base) → the Workspace link that opens the dashboard and
//                                   Trainerize side by side
//
// Trainerize refuses to be shown inside another site (X-Frame-Options /
// frame-ancestors), so the buttons on the pages all use popOut(): a real
// browser window on the right half of the screen. openWindow() is kept for
// sites that do allow framing but nothing calls it for Trainerize.
(function(){
  if (window.CCTrainerize) return;

  var KEY = 'ccTrainerizeUrl';
  var GEO_KEY = 'ccTrainerizeWin';
  var DEFAULT_URL = 'https://www.trainerize.com/';

  function lsGet(k){ try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v){ try { localStorage.setItem(k, v); } catch (e) {} }
  function esc(s){ return String(s).replace(/[&<>"]/g, function(c){ return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;' }[c]; }); }

  function normalize(u){
    u = String(u || '').trim();
    if (!u) return '';
    if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
    try { var x = new URL(u); return x.protocol === 'https:' || x.protocol === 'http:' ? x.href : ''; } catch (e) { return ''; }
  }
  function url(){ return normalize(lsGet(KEY)) || DEFAULT_URL; }
  function askUrl(){
    var v = window.prompt('Your Trainerize address (the page you sign in on, e.g. https://yourbusiness.trainerize.com):', url());
    if (v == null) return null;
    var n = normalize(v);
    if (!n) { window.alert('That doesn’t look like a web address.'); return null; }
    lsSet(KEY, n);
    if (frame) { frame.src = n; addr.textContent = hostOf(n); }
    return n;
  }
  function hostOf(u){ try { return new URL(u).host; } catch (e) { return u; } }

  function popOut(){
    ensureUrl();
    var sw = screen.availWidth || 1440, sh = screen.availHeight || 900;
    var left = (screen.availLeft || 0) + Math.round(sw / 2), w = Math.round(sw / 2);
    var win = window.open(url(), 'ccTrainerize', 'popup=yes,left=' + left + ',top=' + (screen.availTop || 0) + ',width=' + w + ',height=' + sh);
    if (win) { try { win.focus(); } catch (e) {} }
    else window.open(url(), '_blank', 'noopener');
  }

  function workspaceUrl(base){ return (base || '../coach-workspace/') + '?open=trainerize&split=1'; }

  // ─── floating window ────────────────────────────────────────────────────
  var CSS = ''
    + '.cc-tz{position:fixed;z-index:9500;display:flex;flex-direction:column;background:#fff;border-radius:14px;box-shadow:0 24px 60px rgba(7,31,53,.35);overflow:hidden;resize:both;min-width:320px;min-height:240px;max-width:calc(100vw - 16px);max-height:calc(100vh - 16px);font-family:"Muli","Mulish",system-ui,-apple-system,"Segoe UI",sans-serif;}'
    + '.cc-tz[hidden]{display:none;}'
    + '.cc-tz.is-min{resize:none;min-height:0;height:auto !important;}'
    + '.cc-tz.is-min .cc-tz-body,.cc-tz.is-min .cc-tz-hint{display:none;}'
    + '.cc-tz-bar{flex:none;display:flex;align-items:center;gap:6px;padding:7px 8px 7px 14px;background:#071f35;color:#fff;cursor:move;user-select:none;touch-action:none;}'
    + '.cc-tz-title{font-weight:800;font-size:13px;}'
    + '.cc-tz-addr{all:unset;cursor:pointer;flex:1;min-width:0;font-size:12px;color:rgba(255,255,255,.6);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}'
    + '.cc-tz-addr:hover{color:#fff;text-decoration:underline;}'
    + '.cc-tz-btn{all:unset;box-sizing:border-box;cursor:pointer;flex:none;height:28px;min-width:28px;padding:0 9px;border-radius:8px;display:inline-flex;align-items:center;justify-content:center;font-size:12.5px;font-weight:700;color:#fff;background:rgba(255,255,255,.1);text-decoration:none;}'
    + '.cc-tz-btn:hover{background:rgba(255,255,255,.2);}'
    + '.cc-tz-btn:focus-visible,.cc-tz-addr:focus-visible{outline:2px solid #2a9df0;outline-offset:1px;}'
    + '.cc-tz-hint{flex:none;margin:0;padding:6px 14px;font-size:12px;line-height:1.4;color:rgba(7,31,53,.6);background:#f4f5f7;border-bottom:1px solid rgba(7,31,53,.08);}'
    + '.cc-tz-hint button{all:unset;cursor:pointer;font-weight:700;color:#1a6fa8;}'
    + '.cc-tz-hint button:hover{text-decoration:underline;}'
    + '.cc-tz-body{flex:1;min-height:0;position:relative;background:#eaeaee;}'
    + '.cc-tz-body iframe{position:absolute;inset:0;width:100%;height:100%;border:0;background:#fff;}'
    + '.cc-tz.is-drag .cc-tz-body iframe{pointer-events:none;}'
    + '@media(max-width:700px){.cc-tz-addr,.cc-tz-wide{display:none;}}';

  var win = null, frame = null, addr = null;

  function geo(){
    var g = null;
    try { g = JSON.parse(lsGet(GEO_KEY) || 'null'); } catch (e) {}
    var vw = window.innerWidth, vh = window.innerHeight;
    var w = Math.min(g && g.w || Math.round(vw * 0.45), vw - 16), h = Math.min(g && g.h || Math.round(vh * 0.8), vh - 16);
    var x = g && g.x != null ? g.x : vw - w - 16, y = g && g.y != null ? g.y : 72;
    return { x: Math.max(8, Math.min(x, vw - 120)), y: Math.max(8, Math.min(y, vh - 48)), w: w, h: h };
  }
  function saveGeo(){
    if (!win || win.classList.contains('is-min')) return;
    var r = win.getBoundingClientRect();
    lsSet(GEO_KEY, JSON.stringify({ x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }));
  }

  function build(){
    if (win) return;
    var st = document.createElement('style');
    st.textContent = CSS;
    document.head.appendChild(st);
    win = document.createElement('section');
    win.className = 'cc-tz';
    win.setAttribute('role', 'dialog');
    win.setAttribute('aria-label', 'Trainerize');
    win.innerHTML = '<div class="cc-tz-bar">'
      + '<span class="cc-tz-title">Trainerize</span>'
      + '<button type="button" class="cc-tz-addr" data-tz="addr" title="Change your Trainerize address"></button>'
      + '<button type="button" class="cc-tz-btn" data-tz="reload" title="Reload" aria-label="Reload">↻</button>'
      + '<a class="cc-tz-btn cc-tz-wide" data-tz="ws" title="Open the dashboard and Trainerize side by side in the Workspace">Side by side</a>'
      + '<button type="button" class="cc-tz-btn cc-tz-wide" data-tz="pop" title="Open Trainerize in its own window on the right half of the screen">Pop out</button>'
      + '<button type="button" class="cc-tz-btn" data-tz="min" title="Minimise" aria-label="Minimise">–</button>'
      + '<button type="button" class="cc-tz-btn" data-tz="close" title="Close" aria-label="Close">×</button>'
      + '</div>'
      + '<p class="cc-tz-hint">Blank, or “refused to connect”? Trainerize may not allow being shown inside another site — <button type="button" data-tz="pop">pop it out beside this window</button> instead.</p>'
      + '<div class="cc-tz-body"></div>';
    document.body.appendChild(win);
    addr = win.querySelector('[data-tz="addr"]');
    var g = geo();
    win.style.left = g.x + 'px'; win.style.top = g.y + 'px';
    win.style.width = g.w + 'px'; win.style.height = g.h + 'px';

    win.addEventListener('click', function(e){
      var b = e.target.closest('[data-tz]'); if (!b) return;
      var act = b.getAttribute('data-tz');
      if (act === 'addr') askUrl();
      else if (act === 'reload') { if (frame) frame.src = url(); }
      else if (act === 'pop') popOut();
      else if (act === 'min') { win.classList.toggle('is-min'); b.textContent = win.classList.contains('is-min') ? '▢' : '–'; }
      else if (act === 'close') { saveGeo(); win.hidden = true; }
    });
    var ws = win.querySelector('[data-tz="ws"]');
    ws.href = workspaceUrl(window.CC_WORKSPACE_BASE);

    // Drag by the bar.
    var bar = win.querySelector('.cc-tz-bar');
    bar.addEventListener('pointerdown', function(e){
      if (e.target.closest('[data-tz]')) return;
      e.preventDefault();
      var r = win.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
      bar.setPointerCapture(e.pointerId);
      win.classList.add('is-drag');
      function move(ev){
        win.style.left = Math.max(0, Math.min(ev.clientX - dx, window.innerWidth - 120)) + 'px';
        win.style.top = Math.max(0, Math.min(ev.clientY - dy, window.innerHeight - 40)) + 'px';
      }
      function up(){
        win.classList.remove('is-drag');
        bar.removeEventListener('pointermove', move);
        bar.removeEventListener('pointerup', up);
        bar.removeEventListener('pointercancel', up);
        saveGeo();
      }
      bar.addEventListener('pointermove', move);
      bar.addEventListener('pointerup', up);
      bar.addEventListener('pointercancel', up);
    });
    // Remember the size after a corner resize.
    if (window.ResizeObserver) {
      var t = null;
      new ResizeObserver(function(){ clearTimeout(t); t = setTimeout(saveGeo, 300); }).observe(win);
    }
  }

  // First time on this device: ask for their own Trainerize sign-in page.
  function ensureUrl(){ if (!normalize(lsGet(KEY))) { askUrl(); if (!normalize(lsGet(KEY))) lsSet(KEY, DEFAULT_URL); } }

  function openWindow(){
    ensureUrl();
    build();
    var u = url();
    addr.textContent = hostOf(u);
    if (!frame) {
      frame = document.createElement('iframe');
      frame.title = 'Trainerize';
      frame.setAttribute('allow', 'clipboard-read; clipboard-write; fullscreen');
      frame.src = u;
      win.querySelector('.cc-tz-body').appendChild(frame);
    }
    win.hidden = false;
    win.classList.remove('is-min');
    win.querySelector('[data-tz="min"]').textContent = '–';
  }

  // Any page can wire buttons with data-trainerize="window|pop|address", and
  // links with data-trainerize="workspace".
  document.addEventListener('click', function(e){
    var b = e.target.closest('[data-trainerize]'); if (!b) return;
    var act = b.getAttribute('data-trainerize');
    if (act === 'workspace') { ensureUrl(); return; }  // the link itself navigates
    e.preventDefault();
    // Trainerize refuses to be shown inside another site (its pages send
    // X-Frame-Options), so the in-page window only ever showed an error.
    // Every button now opens it in its own window beside this one.
    if (act === 'window' || act === 'pop') popOut();
    else if (act === 'address') askUrl();
  });

  window.CCTrainerize = { url: url, askUrl: askUrl, ensureUrl: ensureUrl, openWindow: openWindow, popOut: popOut, workspaceUrl: workspaceUrl, normalize: normalize };
})();
