// Page shell for the core pages built on core-lists.js (Life, Mind):
// tabs remembered in the URL hash, the portal pop-up (?embed=1) hand-offs,
// the signed-out / coach-without-client message, and the coach's
// "Import from Notion" button. Same behaviour as the Body page.
(function(){
  var embed = document.documentElement.classList.contains('cp-embed');
  if (embed) {
    // Links back into the portal are handed to the portal page instead of
    // loading the whole portal inside the frame (see openCorePopup in portal.js).
    document.addEventListener('click', function(e){
      var a = e.target.closest && e.target.closest('a[href]');
      if (!a || a.target === '_blank' || a.hasAttribute('download')) return;
      var url = new URL(a.getAttribute('href'), location.href);
      e.preventDefault();
      if (url.origin !== location.origin) { window.top.location.href = url.href; return; }
      window.parent.postMessage({ type:'cp-core-nav', href:url.pathname + url.search + url.hash }, location.origin);
    });
    document.addEventListener('keydown', function(e){
      if (e.key === 'Escape' && !(e.target && e.target.closest && e.target.closest('input, textarea, select')))
        window.parent.postMessage({ type:'cp-core-close' }, location.origin);
    });
  }

  function tabs(names){
    var btns = document.querySelectorAll('[data-core-tab]');
    function show(name){
      if (names.indexOf(name) === -1) name = names[0];
      btns.forEach(function(t){
        var on = t.getAttribute('data-core-tab') === name;
        t.classList.toggle('is-active', on); t.setAttribute('aria-selected', on);
      });
      document.querySelectorAll('[data-core-panel]').forEach(function(p){ p.hidden = p.getAttribute('data-core-panel') !== name; });
    }
    btns.forEach(function(t){
      t.addEventListener('click', function(){
        var name = t.getAttribute('data-core-tab');
        var url = name === names[0] ? location.pathname + location.search : '#' + name;
        var cur = location.hash.slice(1) || names[0];
        show(name);
        // A new history entry per tab, so the browser's Back returns to the last one.
        if (cur !== name) { try { history.pushState(null, '', url); } catch (e) {} }
      });
    });
    window.addEventListener('popstate', function(){ show(location.hash.slice(1)); });
    show(location.hash.slice(1));
  }

  function gate(el, kind, what){
    el.hidden = false;
    el.innerHTML = kind === 'signin'
      ? '<a href="../">Sign in to the client portal</a> to see your ' + what + '.'
      : 'Open a client’s ' + what + ' from their portal.';
  }

  // One button for the page: imports the lists from the client's Notion
  // dashboard, then reloads every list on the page.
  function importButton(lists, ctx, busyText){
    var tabsEl = document.querySelector('.bd-tabs');
    var bar = document.createElement('div');
    bar.className = 'cp-coachbar';
    bar.innerHTML = '<button type="button" class="cl-mini">Import from Notion</button><span role="status"></span>';
    tabsEl.parentNode.insertBefore(bar, tabsEl.nextSibling);
    var btn = bar.querySelector('button'), msg = bar.querySelector('span');
    btn.addEventListener('click', async function(){
      btn.disabled = true; msg.className = ''; msg.textContent = busyText;
      try {
        var d = await CoreLists.importFromNotion(ctx);
        await Promise.all(lists.map(function(l){ return l.reload(); }));
        var found = Object.keys(d.lists || {}).filter(function(k){ return d.lists[k] != null; }).length;
        msg.textContent = found ? 'Imported from Notion: ' + (d.created || 0) + ' new, ' + (d.updated || 0) + ' updated, ' + (d.unchanged || 0) + ' kept as edited here.' : 'None of these charts were found on their Notion dashboard.';
        if ((d.notes || []).length) msg.textContent += ' ' + d.notes.join(' ');
      } catch (e) { msg.className = 'is-error'; msg.textContent = e.message; }
      btn.disabled = false;
    });
  }

  window.CorePage = { tabs:tabs, gate:gate, importButton:importButton };
})();
