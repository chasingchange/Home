// Attachment viewer: images, PDFs and videos open in a pop-up over the page
// instead of a new window. Used by the client portal and the assignment
// library.
//
//   CCFileViewer.show(name, kind, url | Promise<url>[, opts])   kind: img | pdf | video | web
//     (web: any embeddable page in a frame, e.g. a Google Doc's /preview)
//   CCFileViewer.kindOf(nameOrUrl)                      → 'img' | 'pdf' | 'video' | ''
//
// Clicks on embedded assignment images / PDF links (.cp-hw-embed, .hw-embed)
// open here automatically; ctrl/cmd-click still opens a new tab.
(function(){
  if (window.CCFileViewer) return;

  var CSS = ''
    + '.cc-viewer{position:fixed;inset:0;z-index:10500;background:rgba(7,31,53,.82);display:flex;flex-direction:column;animation:ccViewerIn .15s ease-out;font-family:"Muli","Mulish",system-ui,-apple-system,"Segoe UI",sans-serif;}'
    + '.cc-viewer[hidden]{display:none;}'
    + '@keyframes ccViewerIn{from{opacity:0;}to{opacity:1;}}'
    + '.cc-viewer-bar{flex:none;display:flex;align-items:center;gap:10px;padding:12px 16px;color:#fff;}'
    + '.cc-viewer-name{flex:1;min-width:0;font-weight:700;font-size:14px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}'
    + '.cc-viewer-btn{all:unset;box-sizing:border-box;cursor:pointer;flex:none;height:34px;padding:0 14px;border-radius:999px;display:inline-flex;align-items:center;font-size:13px;font-weight:700;color:#fff;background:rgba(255,255,255,.14);text-decoration:none;}'
    + '.cc-viewer-btn:hover{background:rgba(255,255,255,.24);}'
    + '.cc-viewer-btn:focus-visible{outline:2px solid #fff;outline-offset:2px;}'
    + '.cc-viewer-btn[hidden]{display:none;}'
    + '.cc-viewer-close{width:34px;padding:0;justify-content:center;font-size:20px;}'
    + '.cc-viewer-body{flex:1;min-height:0;display:flex;align-items:center;justify-content:center;padding:0 16px 16px;}'
    + '.cc-viewer-body img,.cc-viewer-body video{max-width:100%;max-height:100%;border-radius:10px;background:#fff;box-shadow:0 20px 50px rgba(0,0,0,.35);}'
    + '.cc-viewer-body iframe{width:min(1000px,100%);height:100%;border:0;border-radius:10px;background:#fff;}'
    + '.cc-viewer-msg{margin:0;color:rgba(255,255,255,.8);font-size:15px;}'
    + '.cc-viewer-body:has(.cc-viewer-web){flex-direction:column;gap:8px;}'
    + '.cc-viewer-body iframe.cc-viewer-web{flex:1;min-height:0;width:min(1100px,100%);}'
    + '.cc-viewer-tip{flex:none;margin:0;font-size:12.5px;color:rgba(255,255,255,.65);text-align:center;}'
    + '.cp-hw-embed--img img,.hw-embed--img img,.cp-file-preview--img img{cursor:zoom-in;}';

  function esc(s){ return String(s).replace(/[&<>"]/g, function(c){ return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;' }[c]; }); }

  function kindOf(s){
    var n = String(s || '').toLowerCase().replace(/[?#].*$/, '');
    if (/\.(png|jpe?g|gif|webp|avif|svg)$/.test(n)) return 'img';
    if (/\.pdf$/.test(n)) return 'pdf';
    if (/\.(mp4|webm|mov|m4v)$/.test(n)) return 'video';
    return '';
  }

  var el = null, prevOverflow = '', lastFocus = null;
  function build(){
    if (el) return el;
    var st = document.createElement('style');
    st.textContent = CSS;
    document.head.appendChild(st);
    el = document.createElement('div');
    el.className = 'cc-viewer';
    el.hidden = true;
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.innerHTML = '<div class="cc-viewer-bar"><span class="cc-viewer-name"></span>'
      + '<a class="cc-viewer-btn" data-viewer-open target="_blank" rel="noopener">Open in new tab ↗</a>'
      + '<button type="button" class="cc-viewer-btn cc-viewer-close" aria-label="Close">×</button></div>'
      + '<div class="cc-viewer-body"></div>';
    document.body.appendChild(el);
    el.addEventListener('click', function(e){
      var ob = e.target.closest('[data-viewer-open]');
      if (ob && el._onOpen && !(e.metaKey || e.ctrlKey || e.shiftKey)) { e.preventDefault(); el._onOpen(); return; }
      if (e.target.closest('.cc-viewer-close') || e.target === el || e.target.classList.contains('cc-viewer-body')) close();
    });
    document.addEventListener('keydown', function(e){
      if (e.key === 'Escape' && !el.hidden) { e.stopPropagation(); close(); }
    }, true);
    return el;
  }

  // opts (optional): { openUrl, openLabel, onOpen } — where the top-right
  // button goes (default: the URL shown), its label, and a click handler
  // used instead of following the link (e.g. pop the doc out beside).
  function show(name, kind, urlOrPromise, opts){
    opts = opts || {};
    var v = build(), body = v.querySelector('.cc-viewer-body'), open = v.querySelector('[data-viewer-open]');
    v._onOpen = opts.onOpen || null;
    open.textContent = opts.openLabel || 'Open in new tab ↗';
    name = name || 'Attachment';
    v.querySelector('.cc-viewer-name').textContent = name;
    v.setAttribute('aria-label', name);
    body.innerHTML = '<p class="cc-viewer-msg">Loading…</p>';
    open.hidden = true;
    if (v.hidden) { prevOverflow = document.body.style.overflow; document.body.style.overflow = 'hidden'; lastFocus = document.activeElement; }
    v.hidden = false;
    v.querySelector('.cc-viewer-close').focus();
    var token = v._token = {};
    Promise.resolve(urlOrPromise).then(function(url){
      if (v._token !== token) return;
      if (!url) { body.innerHTML = '<p class="cc-viewer-msg">Could not open this file.</p>'; return; }
      var u = esc(url), n = esc(name);
      open.href = opts.openUrl || url; open.hidden = false;
      if (kind === 'img') body.innerHTML = '<img src="' + u + '" alt="' + n + '" />';
      else if (kind === 'pdf') body.innerHTML = '<iframe src="' + u + '#view=FitH" title="' + n + '"></iframe>';
      else if (kind === 'web') body.innerHTML = '<iframe class="cc-viewer-web" src="' + u + '" title="' + n + '" allow="clipboard-write; fullscreen"></iframe>'
        + '<p class="cc-viewer-tip">Blank, or asking you to sign in? The document may not be shared for viewing — use “' + esc(open.textContent) + '”.</p>';
      else body.innerHTML = '<video src="' + u + '" controls autoplay playsinline></video>';
    }, function(){
      if (v._token === token) body.innerHTML = '<p class="cc-viewer-msg">Could not open this file.</p>';
    });
  }

  function close(){
    if (!el || el.hidden) return;
    el._token = null;
    el.hidden = true;
    el.querySelector('.cc-viewer-body').innerHTML = '';
    document.body.style.overflow = prevOverflow;
    if (lastFocus && lastFocus.focus) try { lastFocus.focus(); } catch (e) {}
  }

  // Images / PDFs embedded in an assignment (portal and library).
  document.addEventListener('click', function(e){
    var a = e.target.closest('a.cp-hw-embed--img, .cp-hw-embed--pdf > a, a.hw-embed--img, .hw-embed--pdf > a');
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button) return;
    e.preventDefault();
    var img = a.querySelector('img');
    show(img ? img.getAttribute('alt') : a.textContent.replace(/\s*—\s*open PDF ↗\s*$/, ''), img ? 'img' : 'pdf', a.getAttribute('href'));
  });

  window.CCFileViewer = { show: show, close: close, kindOf: kindOf };
})();
