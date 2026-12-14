// Coach navigation: one tab bar shared by the coach dashboard, the assignment
// library and the check-in notes page, styled like the client portal's tabs.
//
// Usage: <nav data-coach-nav="library"></nav> where the value is the active
// tab key. On the coach dashboard add data-coach-nav-local: the dashboard,
// forms, curriculum, database and My Portal tabs then stay on the page and fire a "coachnav"
// event ({ detail: { key } }) instead of following their link.
(function(){
  var ITEMS = [
    { key: 'dashboard',  label: 'Dashboard',            href: '../client-portal/',                  local: true },
    { key: 'library',    label: 'Assignment Library',   href: '../assignment-library/' },
    { key: 'checkins',   label: 'Check-in Master Database', href: '../checkin-notes/' },
    { key: 'reminders',  label: 'Reminders',            href: '../reminders/' },
    { key: 'forms',      label: 'Forms',                href: '../client-portal/?open=forms',       local: true },
    { key: 'curriculum', label: 'Competencies',         href: '../client-portal/?open=curriculum',  local: true },
    { key: 'database',   label: 'Client Database',      href: '../client-portal/?open=database',    local: true },
    { key: 'me',         label: 'My Portal',            href: '../client-portal/?me=1',             local: true },
    { key: 'workspace',  label: 'Workspace',            href: '../coach-workspace/',                workspace: true }
  ];

  // Inside a Workspace tab (../coach-workspace/ shows coach pages in frames,
  // like a mini browser) the site nav, footer and the Workspace link itself
  // are hidden so each tab shows just the page.
  var IN_WORKSPACE = false;
  try {
    IN_WORKSPACE = window.self !== window.top && /\/coach-workspace\/?$/.test(window.parent.location.pathname);
  } catch (e) {}
  if (IN_WORKSPACE) document.documentElement.classList.add('cc-in-workspace');

  var CSS = ''
    + '.cc-coach-nav{display:flex;gap:2px;margin:0 0 20px;overflow-x:auto;scrollbar-width:none;-webkit-overflow-scrolling:touch;}'
    + '.cc-coach-nav::-webkit-scrollbar{display:none;}'
    + '.cc-coach-nav-tab{all:unset;box-sizing:border-box;cursor:pointer;white-space:nowrap;padding:9px 12px;border-radius:12px;font-family:"Raleway",sans-serif;font-weight:700;font-size:14px;color:rgba(7,31,53,.5);text-decoration:none;}'
    + '.cc-coach-nav-tab:hover{color:rgba(7,31,53,.8);}'
    + '.cc-coach-nav-tab:focus-visible{outline:2px solid #071f35;outline-offset:2px;}'
    + '.cc-coach-nav-tab.is-active{background:#071f35;color:#fff;}'
    + '.cc-coach-nav-tab--ws{margin-left:auto;display:inline-flex;align-items:center;gap:6px;border:1px solid rgba(7,31,53,.16);padding:8px 12px;}'
    + '.cc-coach-nav-tab--ws svg{width:15px;height:15px;flex:none;}'
    + '.cc-in-workspace .cc-global-nav-wrap,.cc-in-workspace .cc-global-footer,.cc-in-workspace .cc-coach-nav-tab--ws{display:none !important;}'
    + '@media(max-width:1100px){.cc-coach-nav-tab{padding:8px 10px;font-size:13px;}}';

  var WS_ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="11" rx="2"/><path d="M8 5.5v8M1.5 5.5h13"/></svg>';

  function injectCss(){
    if (document.getElementById('ccCoachNavCss')) return;
    var s = document.createElement('style');
    s.id = 'ccCoachNavCss';
    s.textContent = CSS;
    document.head.appendChild(s);
  }

  function esc(s){ return String(s).replace(/[&<>"]/g, function(c){ return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;' }[c]; }); }

  function render(nav){
    var active = nav.getAttribute('data-coach-nav');
    var local = nav.hasAttribute('data-coach-nav-local');
    nav.classList.add('cc-coach-nav');
    nav.setAttribute('aria-label', 'Coach');
    nav.innerHTML = ITEMS.map(function(it){
      var cls = 'cc-coach-nav-tab' + (it.key === active ? ' is-active' : '');
      var cur = it.key === active ? ' aria-current="page"' : '';
      if (it.workspace) {
        return '<a class="' + cls + ' cc-coach-nav-tab--ws" href="' + esc(it.href) + '" data-coach-nav-key="' + it.key + '" title="Open coach pages in tabs, side by side">' + WS_ICON + esc(it.label) + '</a>';
      }
      if (local && it.local) {
        return '<button type="button" class="' + cls + '" data-coach-nav-key="' + it.key + '"' + cur + '>' + esc(it.label) + '</button>';
      }
      return '<a class="' + cls + '" href="' + esc(it.href) + '" data-coach-nav-key="' + it.key + '"' + cur + '>' + esc(it.label) + '</a>';
    }).join('');
    if (local && !nav._ccBound) {
      nav._ccBound = true;
      nav.addEventListener('click', function(e){
        var b = e.target.closest('button[data-coach-nav-key]'); if (!b) return;
        nav.dispatchEvent(new CustomEvent('coachnav', { bubbles: true, detail: { key: b.getAttribute('data-coach-nav-key') } }));
      });
    }
  }

  function setActive(key){
    Array.prototype.forEach.call(document.querySelectorAll('[data-coach-nav]'), function(nav){
      nav.setAttribute('data-coach-nav', key);
      Array.prototype.forEach.call(nav.querySelectorAll('[data-coach-nav-key]'), function(t){
        var on = t.getAttribute('data-coach-nav-key') === key;
        t.classList.toggle('is-active', on);
        if (on) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current');
      });
    });
  }

  function init(){
    injectCss();
    Array.prototype.forEach.call(document.querySelectorAll('[data-coach-nav]'), render);
  }

  // Coach pages hold a live Supabase session; a copy restored by Back
  // (bfcache) comes back stale, so reload it fresh.
  window.addEventListener('pageshow', function(e){ if (e.persisted) location.reload(); });

  window.ccCoachNav = { setActive: setActive, init: init };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
