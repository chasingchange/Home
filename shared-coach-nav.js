// Coach navigation: one tab bar shared by the coach dashboard, the assignment
// library and the check-in notes page, styled like the client portal's tabs.
//
// Usage: <nav data-coach-nav="library"></nav> where the value is the active
// tab key. On the coach dashboard add data-coach-nav-local: the dashboard,
// forms, curriculum and database tabs then stay on the page and fire a "coachnav"
// event ({ detail: { key } }) instead of following their link.
(function(){
  var ITEMS = [
    { key: 'dashboard',  label: 'Dashboard',            href: '../client-portal/',                  local: true },
    { key: 'library',    label: 'Assignment Library',   href: '../assignment-library/' },
    { key: 'checkins',   label: 'Check-ins',            href: '../checkin-notes/' },
    { key: 'forms',      label: 'Forms',                href: '../client-portal/?open=forms',       local: true },
    { key: 'curriculum', label: 'Education Curriculum', href: '../client-portal/?open=curriculum',  local: true },
    { key: 'database',   label: 'Master Database',      href: '../client-portal/?open=database',    local: true }
  ];

  var CSS = ''
    + '.cc-coach-nav{display:flex;gap:6px;margin:0 0 20px;overflow-x:auto;scrollbar-width:none;-webkit-overflow-scrolling:touch;}'
    + '.cc-coach-nav::-webkit-scrollbar{display:none;}'
    + '.cc-coach-nav-tab{all:unset;box-sizing:border-box;cursor:pointer;white-space:nowrap;padding:10px 20px;border-radius:12px;font-family:"Raleway",sans-serif;font-weight:700;font-size:14px;color:rgba(7,31,53,.5);text-decoration:none;}'
    + '.cc-coach-nav-tab:hover{color:rgba(7,31,53,.8);}'
    + '.cc-coach-nav-tab:focus-visible{outline:2px solid #071f35;outline-offset:2px;}'
    + '.cc-coach-nav-tab.is-active{background:#071f35;color:#fff;}'
    + '@media(max-width:600px){.cc-coach-nav-tab{padding:9px 14px;font-size:13.5px;}}';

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
