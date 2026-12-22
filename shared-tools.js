// The site's tools: everything in the Body / Art / Mind / Soul / Career / Life
// menus of the global nav. This list is the one place a tool's name and page
// live — the nav menus, the Assignment Library's "+ Tool link" inserter and
// the client's To Do sheet all read it.
//
// Assignments store a tool link as  [Label](tool:<id>) , not the page's URL,
// (and "+ Link article" stores  [Label](article:<library id>) , see ARTICLE_RE)
// so a link is looked up here each time it is shown:
//   • Moving a tool's page: change its `path` below. Every link follows.
//   • Renaming a tool's id: add the old id to `aliases` so old links still work.
//   • Retiring a tool: delete its entry. Links to it show as plain text marked
//     "no longer available" instead of a dead link, and the editor warns.
//
// "My portal" pages (PAGES below) are links to the signed-in client's OWN
// page in the client portal — their Body page, Cook Book, Grocery List, Race
// Plan… They aren't public tools (not in the nav, no tour): the same link
// opens each client's own page, and in the portal a coach looking at a client
// gets that client's page (linkify(html, { clientId })).
// node scripts/check-tool-links.js checks every path below points at a page.
(function () {
  if (window.CC_TOOLS) return;

  var TOOLS = [
    { id: 'strength-calculator', title: 'Strength Calculator', core: 'Body', section: 'Review', path: '1RM Calculator/Index.html' },
    { id: 'split-sculptor', title: 'Split Sculptor', core: 'Body', section: 'Fitness', path: 'split-sculptor/' },
    { id: 'exercise-matrix', title: 'Exercise Matrix', core: 'Body', section: 'Fitness', path: 'exercise-matrix/' },
    { id: 'race-planner', title: 'Race Planner', core: 'Body', section: 'Fitness', path: 'race-planner/' },
    { id: 'strong-analysis', title: 'Strong Analysis Tool', core: 'Body', section: 'Review', path: 'strong-analysis/' },
    { id: 'macro-calculator', title: 'Macro Calculator', core: 'Body', section: 'Nutrition', path: 'macro/' },
    { id: 'meal-prep-matrix', title: 'Meal Prep Matrix', core: 'Body', section: 'Nutrition', path: 'meal-prep-matrix/' },
    { id: 'meal-delivery', title: 'Meal Service Delivery', core: 'Body', section: 'Nutrition', path: 'meal-delivery/' },
    { id: 'food-log', title: 'The Food Log', core: 'Body', section: 'Nutrition', path: 'food-log/' },
    { id: 'body-scan-reader', title: 'Body Scan Reader', core: 'Body', section: 'Review', path: 'body-scan-reader/' },
    { id: 'word-counter', title: 'The Word Counter', core: 'Art', path: 'art/scriptor-system/' },
    { id: 'moments-map', title: 'The Moments Map', core: 'Art', path: 'art/moments-map/' },
    { id: 'character-studio', title: 'The Character Studio', core: 'Art', path: 'art/characters/' },
    { id: 'gagging-the-critic', title: 'Gagging the Critic', core: 'Mind', path: 'gagging-the-critic/' },
    { id: 'i-am-worksheet', title: 'I AM Worksheet', core: 'Mind', path: 'i-am-worksheet/' },
    { id: 'career-fit-calculator', title: '5 Ps Career Fit Calculator', core: 'Career', path: 'career-core/' },
    { id: 'proletariat', title: 'The Proletariat (Career Search)', core: 'Career', path: 'career-core/proletariat/' },
    { id: 'founders-calendar', title: 'Founder’s Calendar', core: 'Life', section: 'Environment', path: 'founders-calendar/' },
    { id: 'companion-chart', title: 'The Companion Chart', core: 'Life', section: 'Relationships', path: 'companion-chart/' }
  ];
  // The client's own portal pages. `path` is from the site root; the hash picks
  // the tab (see the Body page's #fitness/… #nutrition/… navigator).
  var PAGES = [
    { id: 'my-start-line', title: 'My Start Line', path: 'client-portal/' },
    { id: 'my-body', title: 'My Body page', path: 'client-portal/body/' },
    { id: 'my-training-week', title: 'My Training Week', section: 'Body › Fitness', path: 'client-portal/body/', hash: '' },
    { id: 'my-race-plan', title: 'My Race Plan', section: 'Body › Fitness › Cardio', path: 'client-portal/body/', hash: 'fitness/cardio' },
    { id: 'my-strong', title: 'My Strong Analysis', section: 'Body › Fitness', path: 'client-portal/body/', hash: 'fitness/strong' },
    { id: 'my-nutrition', title: 'My Nutrition', section: 'Body › Nutrition', path: 'client-portal/body/', hash: 'nutrition' },
    { id: 'my-cookbook', title: 'My Cook Book', section: 'Body › Nutrition', path: 'client-portal/body/', hash: 'nutrition' },
    { id: 'my-meal-plans', title: 'My Meal Plans', section: 'Body › Nutrition', path: 'client-portal/body/', hash: 'nutrition/mealplans' },
    { id: 'my-grocery-list', title: 'My Grocery List', section: 'Body › Nutrition', path: 'client-portal/body/', hash: 'nutrition/grocery' },
    { id: 'my-food-log', title: 'My Food Log', section: 'Body › Nutrition', path: 'client-portal/body/', hash: 'nutrition/foodlog' },
    { id: 'my-body-scans', title: 'My Body Scans', section: 'Body › Review', path: 'client-portal/body/', hash: 'review' },
    { id: 'my-mind', title: 'My Mind page', path: 'client-portal/mind/' },
    { id: 'my-life', title: 'My Life page', path: 'client-portal/life/' }
  ];
  PAGES.forEach(function (p) { p.core = 'My portal'; p.portal = true; });
  // Old id → current id, for tools whose id changed.
  var ALIASES = { 'scriptor-system': 'word-counter', 'macro': 'macro-calculator', '1rm-calculator': 'strength-calculator' };
  var CORES = ['Body', 'Art', 'Mind', 'Soul', 'Career', 'Life'];
  var PICK_GROUPS = ['My portal'].concat(CORES);

  var script = document.currentScript;
  var root = script && script.src
    ? new URL(script.src, location.href).pathname.replace(/[^/]*$/, '')
    : '/';

  var byId = {};
  TOOLS.concat(PAGES).forEach(function (t) {
    t.url = root + t.path.split('/').map(encodeURIComponent).join('/');
    byId[t.id] = t;
  });
  // A portal page's link: the client's id (when a coach is viewing a client)
  // goes in ?client=, the tab in the hash.
  function urlFor(t, clientId) {
    if (!t.portal) return t.url;
    return t.url + (clientId && t.path !== 'client-portal/' ? '?client=' + encodeURIComponent(clientId) : '') + (t.hash ? '#' + t.hash : '');
  }

  function get(id) {
    id = String(id || '').trim().toLowerCase();
    return byId[id] || byId[ALIASES[id]] || null;
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  var LINK_RE = /\[([^\]\n]{1,120})\]\(tool:([a-z0-9-]{1,60})\)/gi;
  // [Label](article:<library id>) links to an Article in the Assignment
  // Library. It opens as the client would see it (the portal and the library
  // preview catch clicks on .cc-article-link and show the article).
  var ARTICLE_RE = /\[([^\]\n]{1,120})\]\(article:([0-9a-f-]{36})\)/gi;

  // Runs on text that is already HTML-escaped: turns each [Label](tool:id)
  // into a link to the tool's page, or a "no longer available" note.
  // opts.clientId: the client being viewed, for "My portal" page links.
  function linkify(html, opts) {
    var clientId = opts && opts.clientId;
    return String(html).replace(LINK_RE, function (_, label, id) {
      var t = get(id);
      if (!t) return '<span class="cc-tool-link cc-tool-link--gone" title="This tool has been removed from the site">' + label + ' <em>(no longer available)</em></span>';
      return '<a class="cc-tool-link' + (t.portal ? ' cc-tool-link--portal' : '') + '" href="' + esc(urlFor(t, clientId)) + '" target="_blank" rel="noopener">' + label + '</a>';
    }).replace(ARTICLE_RE, function (_, label, id) {
      id = id.toLowerCase();
      return '<a class="cc-tool-link cc-article-link" href="#article-' + id + '" data-article-id="' + id + '">' + label + '</a>';
    });
  }
  // Article ids linked in raw text: [{ label, id }].
  function articleLinks(text) {
    var out = [];
    String(text || '').replace(ARTICLE_RE, function (m, label, id) { out.push({ label: label, id: id.toLowerCase() }); return m; });
    return out;
  }
  // Tool links in raw text whose tool no longer exists.
  function broken(text) {
    var out = [];
    String(text || '').replace(LINK_RE, function (m, label, id) { if (!get(id)) out.push({ label: label, id: id }); return m; });
    return out;
  }
  function token(t, label) {
    return '[' + String(label || t.title).replace(/[\[\]\n]+/g, ' ').trim() + '](' + (t.article ? 'article:' : 'tool:') + t.id + ')';
  }

  // ─── Picker ─────────────────────────────────────────────────────────────
  // CC_TOOLS.pick(anchorButton, function(tool){ … }) opens a small searchable
  // menu of every tool, grouped by core, under the button.
  var css = ''
    + '.cc-tool-link{font-weight:700;color:#1a6fa8;text-decoration:underline;text-underline-offset:2px;}'
    + '.cc-tool-link::before{content:"↗ ";text-decoration:none;display:inline-block;margin-right:1px;}'
    + '.cc-article-link::before{content:"📄 ";}'
    + '.cc-tool-link--gone{color:rgba(7,31,53,.55);text-decoration:line-through;font-weight:600;}'
    + '.cc-tool-link--gone::before{content:"";}'
    + '.cc-tool-link--gone em{text-decoration:none;display:inline-block;font-style:italic;font-weight:400;}'
    + '.cc-tool-pick{position:absolute;z-index:10000;width:300px;max-height:380px;display:flex;flex-direction:column;background:#fff;border:1px solid rgba(7,31,53,.14);border-radius:14px;box-shadow:0 18px 40px rgba(7,31,53,.18);font-family:"Muli","Mulish",system-ui,sans-serif;color:#071f35;overflow:hidden;}'
    + '.cc-tool-pick input{margin:10px;padding:8px 11px;border:1px solid rgba(7,31,53,.18);border-radius:9px;font:inherit;font-size:14px;outline:none;}'
    + '.cc-tool-pick input:focus{border-color:#2a9df0;}'
    + '.cc-tool-pick-list{overflow-y:auto;padding:0 6px 8px;}'
    + '.cc-tool-pick-core{margin:8px 8px 3px;font-size:11px;font-weight:800;letter-spacing:.08em;text-transform:uppercase;color:rgba(7,31,53,.5);}'
    + '.cc-tool-pick-opt{display:block;width:100%;text-align:left;border:0;background:none;border-radius:8px;padding:7px 10px;font:inherit;font-size:14px;color:inherit;cursor:pointer;}'
    + '.cc-tool-pick-opt small{color:rgba(7,31,53,.5);margin-left:6px;}'
    + '.cc-tool-pick-opt:hover,.cc-tool-pick-opt.is-active{background:rgba(42,157,240,.12);}'
    + '.cc-tool-pick-hint{margin:0 8px 4px;font-size:12px;color:rgba(7,31,53,.5);}'
    + '.cc-tool-pick-empty{padding:12px 14px;font-size:13px;color:rgba(7,31,53,.55);}';
  function addCss() {
    if (document.getElementById('ccToolsCss')) return;
    var s = document.createElement('style'); s.id = 'ccToolsCss'; s.textContent = css;
    (document.head || document.documentElement).appendChild(s);
  }
  if (document.head) addCss(); else document.addEventListener('DOMContentLoaded', addCss);

  var openPicker = null;
  function closePicker() { if (openPicker) { openPicker(); openPicker = null; } }

  // opts (optional): { items: [{ id, title, core, section }], placeholder,
  // label, empty } to pick from another list (the library's articles),
  // grouped by `core` in the order given.
  function pick(anchor, onPick, opts) {
    closePicker();
    addCss();
    opts = opts || {};
    var custom = opts.items || null;
    var box = document.createElement('div');
    box.className = 'cc-tool-pick';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', opts.label || 'Link a tool');
    box.innerHTML = '<input type="search" placeholder="' + esc(opts.placeholder || 'Search tools and portal pages…') + '" aria-label="' + esc(opts.label || 'Search tools') + '" /><div class="cc-tool-pick-list" role="listbox"></div>';
    document.body.appendChild(box);
    var input = box.querySelector('input'), list = box.querySelector('.cc-tool-pick-list');
    var shown = [], active = 0;

    function render() {
      var q = input.value.trim().toLowerCase();
      shown = (custom || TOOLS.concat(PAGES)).filter(function (t) {
        return !q || (t.title + ' ' + t.core + ' ' + (t.section || '')).toLowerCase().indexOf(q) !== -1;
      });
      // "My portal" first, in PAGES order; tools by core, then A–Z.
      if (!custom) shown.sort(function (a, b) {
        return PICK_GROUPS.indexOf(a.core) - PICK_GROUPS.indexOf(b.core)
          || (a.portal ? PAGES.indexOf(a) - PAGES.indexOf(b) : a.title.localeCompare(b.title));
      });
      active = Math.min(active, Math.max(0, shown.length - 1));
      var h = '', last = '';
      shown.forEach(function (t, i) {
        if (t.core !== last) {
          h += '<p class="cc-tool-pick-core">' + esc(t.core) + '</p>'
            + (t.portal ? '<p class="cc-tool-pick-hint">Opens each client’s own page</p>' : '');
          last = t.core;
        }
        h += '<button type="button" role="option" class="cc-tool-pick-opt' + (i === active ? ' is-active' : '') + '" data-i="' + i + '">'
          + esc(t.title) + (t.section ? '<small>' + esc(t.section) + '</small>' : '') + '</button>';
      });
      list.innerHTML = h || '<p class="cc-tool-pick-empty">' + esc(opts.empty || 'No tool matches.') + '</p>';
    }
    function place() {
      var r = anchor.getBoundingClientRect();
      var left = Math.min(r.right - 300, window.innerWidth - 310);
      box.style.left = Math.max(8, left) + window.scrollX + 'px';
      var below = r.bottom + 6, h = box.offsetHeight;
      var top = below + h > window.innerHeight && r.top - h - 6 > 0 ? r.top - h - 6 : below;
      box.style.top = top + window.scrollY + 'px';
    }
    function choose(i) {
      var t = shown[i]; if (!t) return;
      closePicker();
      onPick(t);
    }
    function onDoc(e) { if (!box.contains(e.target) && e.target !== anchor && !anchor.contains(e.target)) closePicker(); }
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); closePicker(); anchor.focus(); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        active = (active + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % Math.max(1, shown.length);
        render();
        var a = list.querySelector('.is-active'); if (a) a.scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Enter') { e.preventDefault(); choose(active); }
    }
    list.addEventListener('mousedown', function (e) { e.preventDefault(); });
    list.addEventListener('click', function (e) {
      var b = e.target.closest('[data-i]'); if (b) choose(parseInt(b.getAttribute('data-i'), 10));
    });
    input.addEventListener('input', function () { active = 0; render(); });
    input.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDoc, true);
    window.addEventListener('resize', closePicker);
    openPicker = function () {
      document.removeEventListener('mousedown', onDoc, true);
      window.removeEventListener('resize', closePicker);
      box.remove();
    };
    render();
    place();
    input.focus();
  }

  // Puts [Title](tool:id) into a textarea at the cursor (or over the selected
  // text, which becomes the link's label).
  function insertInto(ta, t) {
    var v = ta.value, s = ta.selectionStart == null ? v.length : ta.selectionStart;
    var e = ta.selectionEnd == null ? s : ta.selectionEnd;
    var sel = v.slice(s, e).trim();
    var before = v.slice(0, s), after = v.slice(e);
    var tok = token(t, sel && sel.indexOf('\n') === -1 ? sel : '');
    var pre = before && !/\s$/.test(before) ? ' ' : '';
    var post = after && !/^\s/.test(after) ? ' ' : '';
    ta.value = before + pre + tok + post + after;
    var pos = (before + pre + tok).length;
    ta.focus();
    try { ta.setSelectionRange(pos, pos); } catch (err) {}
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }

  window.CC_TOOLS = {
    cores: CORES.slice(),
    list: function () { return TOOLS.slice(); },     // public tools only (nav menus, tours)
    pages: function () { return PAGES.slice(); },    // the client's own portal pages
    urlFor: urlFor,
    get: get,
    linkify: linkify,
    broken: broken,
    articleLinks: articleLinks,
    token: token,
    pick: pick,
    insertInto: insertInto
  };
})();
