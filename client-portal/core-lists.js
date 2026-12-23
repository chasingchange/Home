// Editable lists for the core pages — one engine, many lists:
//   Body → Grocery List (grocery)
//   Life → Relationships (circle, companion), Environment (homes), Experiences (peace)
//   Mind → Fear List (fears), Skills (skills)
// Rows live in client_list_items, one per item, fields in data (jsonb);
// per-list settings (custom column names) in client_list_settings —
// scripts/client_core_lists.sql. The client and the coach can both add,
// edit and delete; edits save as you type.
//
// The Notion lists come over with the "lists" step of the Notion import
// (supabase/functions/notion-client-import), from the roster or from the
// coach's "Import from Notion" button on the page (CoreLists.importFromNotion).
//
// A list is described by a def:
//   { key, kicker, title, desc,
//     columns: [{ key, label, type, options?, colors?, w?, placeholder?, title?, wide?, editableLabel?, calc?, addable? }],
//       type: text | long | select | tags | check | number | money | date | url | calc
//       addable (select): the dropdown ends with "+ New…", so the client can
//         add their own choice. A choice used on any row shows in every row's
//         dropdown (and as a group, when it's the groupBy column).
//     groupBy?: column key (a select) — items are grouped under its options
//     tabBy?: column key (a select) — one tab per choice that has items (in
//       place of views); "Add" in a tab files the new item under it
//     doneBy?: column key (a check) — ticked rows stay put, crossed out
//     sections?: [{ key, label, groupBy? }] — a switch over the list (e.g.
//       All / By category / By cadence); a section's groupBy groups its rows
//     filters?: true — a bar with a search on the title column and a
//       dropdown for each column marked filterable (select or check;
//       a check's choices come from its filterLabels: [yes, no])
//     sortable?: true — click a column name to open its menu: sort it, and
//       filter it (filterable columns) or search it (the title column). On a
//       phone, where there's no header row, the same menus hang off a row of
//       column chips under the search.
//     linkBy?: column key (a url with compact:true) — the item's link. A
//       title that is only a link (a CSV that holds links, not names) is
//       split: the link goes here and a name is made from the URL, on import
//       and for rows already saved that way.
//     A select with colors gets its choice's colour in the editor; choices
//     with no colour of their own get one from a fixed palette.
//     editChoices (select): the list gets an "Edit …" button (def.choicesLabel)
//       that opens an editor to rename, add, remove, reorder and recolour
//       that column's choices. Saved per client in client_list_settings
//       (config.options: { colKey: [{ name, color }] }); renames and removals
//       carry over to the rows that use them.
//     views?: [{ key, label, filter?(data), sort?(a, b) }] — first is the default
//     actions?: [{ label, run(api, button) }]
//     importable?: { template:[[…row]] or examples:[[…row]], hint?, matchBy?, addNote? }
//       — the client and the coach both get an "Import CSV / Excel" button
//       (shared-sheet-import.js must be loaded). `template` is the whole sample
//       file; `examples` is just its rows, under the list's own column names.
//       Columns match the file's headers by key, label or column `aliases`;
//       rows whose title (or every matchBy column) matches an existing item
//       update it, the rest are added.
//     pasteable?: { hint, placeholder, noun, …how to read it, see list-paste.js }
//       — a "Paste a list" button for the client and the coach
//       (shared-sheet-import.js and list-paste.js must be loaded).
//     empty, foot? }
(function(){
  var SUPABASE_URL = window.CC_SUPABASE_URL || 'https://datrgkjqwyfcbmtwwifm.supabase.co';
  var SUPABASE_KEY = window.CC_SUPABASE_KEY || 'sb_publishable_HrGR9fNaldor1FvDa0sDWA_VM3EPTZ9';
  var COACH_EMAIL  = 'tywadebusiness@gmail.com';
  var sb = null;
  var uid = 0;

  function client(){ return sb || (sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY)); }
  function esc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){ return { '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]; }); }
  function safeUrl(u){ u = String(u || '').trim(); if (!u) return ''; if (!/^https?:\/\//i.test(u)) u = 'https://' + u; return /^https?:\/\/[^\s]+$/i.test(u) ? u : ''; }
  // Links in place of names: "https://…", "www.…", "Name (https://…)",
  // "[Name](https://…)". splitLink → { name, link } (link '' when none).
  var URL_RE = /^(?:https?:\/\/|www\.)\S+$/i;
  function looksUrl(v){ v = String(v || '').trim(); return URL_RE.test(v) || /^[a-z0-9-]+(\.[a-z0-9-]+)+\/\S*$/i.test(v); }
  function splitLink(v){
    v = String(v || '').trim();
    var m = /^\[([^\]]+)\]\((\S+)\)$/.exec(v);
    if (m) return { name:m[1].trim(), link:m[2] };
    if (looksUrl(v)) return { name:'', link:v };
    m = /^(.*?)\s*[(<]?((?:https?:\/\/|www\.)[^\s)>]+)[)>]?$/i.exec(v);
    if (m && m[1].trim()) return { name:m[1].trim().replace(/[\s:–—-]+$/, ''), link:m[2] };
    return { name:v, link:'' };
  }
  // A readable name from a product link: the slug with the most words
  // ("/Kirkland-Signature-Peanut-Butter/dp/B0…" → "Kirkland Signature Peanut
  // Butter"), else a search term (?q=, ?k=), else "<Store> item".
  var SLUG_NOISE = /^(dp|gp|product|products|p|ip|s|item|items|itm|shop|store|en|en-us|us|browse|catalog|c|-|aisle|collections|buy|pd)$/i;
  function nameFromUrl(u){
    var url;
    try { url = new URL(/^https?:\/\//i.test(u) ? u : 'https://' + u); } catch (e) { return ''; }
    var host = url.hostname.replace(/^www\d?\./i, '').toLowerCase();
    var best = '', bestScore = 0;
    url.pathname.split('/').forEach(function(seg){
      try { seg = decodeURIComponent(seg); } catch (e) { /* keep raw */ }
      seg = seg.replace(/\.(html?|php|aspx?|product\.\d+\.html)$/i, '').replace(/\.product\.\d+$/i, '');
      if (!seg || SLUG_NOISE.test(seg)) return;
      // Drop ids: long numbers, letter+digit codes (B07XYZ1234), a leading item number.
      var words = seg.split(/[-_+\s.]+/).filter(function(w){ return w && !/^\d{5,}$/.test(w) && !(/\d/.test(w) && /[a-z]/i.test(w) && w.length >= 6); });
      while (words.length && /^\d+$/.test(words[0])) words.shift();
      var letters = words.join('').replace(/[^a-z]/gi, '').length;
      var wordy = words.filter(function(w){ return /[a-z]{2,}/i.test(w); }).length;
      var single = wordy === 1 && words.length === 1 && /^([a-z]+|[A-Z][a-z]+)$/.test(words[0]);
      var score = wordy >= 2 ? letters + wordy * 4 : (single && letters >= 4 ? letters : 0);
      if (score > bestScore) { bestScore = score; best = words.join(' '); }
    });
    if (!best) ['q', 'k', 'query', 'search', 'searchTerm', 'term'].some(function(k){ var q = url.searchParams.get(k); if (q) { best = q; return true; } });
    best = best.replace(/\s+/g, ' ').trim().slice(0, 80);
    if (best && best === best.toLowerCase()) best = best.replace(/\b([a-z])/g, function(m){ return m.toUpperCase(); });
    if (best) return best;
    var brand = host.split('.').slice(-2, -1)[0] || host;
    if (/^(a|amzn)$/.test(brand)) brand = 'amazon';
    return brand.charAt(0).toUpperCase() + brand.slice(1) + ' item';
  }
  function linkKey(u){ return String(u || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[?#].*$/, '').replace(/\/+$/, ''); }
  function hostOf(u){ try { return new URL(u).hostname.replace(/^www\d?\./i, ''); } catch (e) { return ''; } }
  function store(k, v){ try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) { return null; } }

  // Who is looking, and whose lists: the client sees their own; the coach
  // sees the client named in ?client=. Returns { gate } when there's nothing
  // to show yet.
  async function session(){
    var c = client();
    var res = await c.auth.getSession();
    var user = res.data && res.data.session && res.data.session.user;
    if (!user) return { gate:'signin' };
    var prof = (await c.from('profiles').select('id, role, full_name, preferred_name').eq('id', user.id).maybeSingle()).data;
    var isCoach = (prof && prof.role === 'coach') || user.email === COACH_EMAIL;
    var param = new URLSearchParams(location.search).get('client');
    if (isCoach && !param) return { gate:'coach' };
    var clientId = isCoach ? param : user.id;
    if (isCoach) prof = (await c.from('profiles').select('full_name, preferred_name').eq('id', param).maybeSingle()).data || {};
    var name = String((prof && (prof.preferred_name || prof.full_name)) || '').split(' ')[0];
    return { sb:c, user:user, userId:user.id, isCoach:isCoach, clientId:clientId, name:name };
  }

  // Coach: pull this client's lists from their Notion dashboard now.
  async function importFromNotion(ctx){
    async function call(body){
      var r = await ctx.sb.functions.invoke('notion-client-import', { body: body });
      if (r.error) {
        var msg = r.error.message;
        try { var j = await r.error.context.json(); if (j && j.error) msg = j.error; } catch (e) { /* not json */ }
        throw new Error(msg);
      }
      if (r.data && r.data.error) throw new Error(r.data.error);
      return r.data || {};
    }
    var l = await call({ action:'link', client_id:ctx.clientId });
    return await call({ action:'lists', client_id:ctx.clientId, link:l.link });
  }

  function mount(host, def, ctx){
    var id = 'cl' + (++uid);
    var st = { items:[], labels:{}, opts:{}, view:0, timers:{}, pending:0, loaded:false, fresh:{} };
    var cols = def.columns;
    var views = def.views && def.views.length ? def.views : [{ key:'all', label:'All' }];
    var viewKey = 'ccCoreList.' + def.key + '.view';
    var saved = store(viewKey);
    var tabKey = 'ccCoreList.' + def.key + '.tab';
    st.tab = store(tabKey);
    var tabCol = def.tabBy ? cols.filter(function(c){ return c.key === def.tabBy; })[0] : null;
    var sections = def.sections || null;
    var secKey = 'ccCoreList.' + def.key + '.section';
    st.section = 0;
    if (sections) sections.forEach(function(x, i){ if (x.key === store(secKey)) st.section = i; });
    var sortKey = 'ccCoreList.' + def.key + '.sort';
    st.sort = null;
    try { st.sort = JSON.parse(store(sortKey) || 'null'); } catch (e) { st.sort = null; }
    if (st.sort && !cols.some(function(c){ return c.key === st.sort.key; })) st.sort = null;
    st.q = ''; st.f = {};
    var filterCols = def.filters ? cols.filter(function(c){ return c.filterable && (c.type === 'select' || c.type === 'check'); }) : [];
    var sortCols = def.sortable ? cols.filter(function(c){ return c.type !== 'calc' && c.type !== 'tags' && c.type !== 'long' && !(c.type === 'url' && c.compact); }) : [];
    // Columns whose header opens a menu (sort, filter, or search the title).
    var menuCols = cols.filter(function(c){ return sortCols.indexOf(c) !== -1 || filterCols.indexOf(c) !== -1 || (def.filters && c.title); });
    var linkCol = def.linkBy ? cols.filter(function(c){ return c.key === def.linkBy; })[0] : null;
    // Lists with nameable columns get a "Rename" button (the header inputs
    // aren't there on a phone or in the card layout).
    var nameable = cols.filter(function(c){ return c.editableLabel; });
    var actions = (def.actions || []).slice();
    if (nameable.length) actions.push({ label: def.renameLabel || 'Rename columns', run: function(){
      var changed = false;
      for (var i = 0; i < nameable.length; i++) {
        var c = nameable[i];
        var v = prompt('Name for “' + label(c) + '” (' + (i + 1) + ' of ' + nameable.length + ')', label(c));
        if (v === null) break;
        v = v.trim();
        if (v && v !== label(c)) { st.labels[c.key] = v === c.label ? '' : v; changed = true; }
      }
      if (changed) { render(); return saveLabels(); }
    } });
    var choiceCols = cols.filter(function(c){ return c.editChoices && c.type === 'select'; });
    if (choiceCols.length) actions.push({ label: def.choicesLabel || 'Edit ' + choiceCols.map(function(c){ return label(c).toLowerCase(); }).join(' & '), run: function(){ openChoices(); } });
    if (def.importable && window.CCSheet) actions.push({ label:'Import CSV / Excel', run:function(api, btn){
      var fields = cols.filter(function(c){ return c.type !== 'calc'; }).map(function(c){ return { key:c.key, label:label(c), aliases:c.aliases || [] }; });
      window.CCSheet.panel(btn, {
        title:'Import ' + def.title,
        hint: def.importable.hint || 'Pick a CSV or Excel file. The first row should name the columns; only the ' + label(titleCol()) + ' column is required.',
        fields: fields,
        modes: true,
        addNote: def.importable.addNote || 'items with the same name are updated',
        template: { name: def.key + '-template.csv', rows: def.importable.template || [fields.map(function(f){ return f.label; })].concat(def.importable.examples || []) },
        onFile: importFile
      });
    } });
    // The same list as plain text, sorted into columns (list-paste.js).
    if (def.pasteable && window.CCSheet && window.CCListPaste) actions.push({ label:'Paste a list', run:function(api, btn){
      window.CCSheet.panel(btn, {
        title:'Paste into ' + def.title, hint: def.pasteable.hint, modes: true,
        addNote: (def.importable && def.importable.addNote) || 'items with the same name are updated',
        paste: {
          placeholder: def.pasteable.placeholder, noun: def.pasteable.noun,
          parse: function(text){
            return window.CCListPaste.parse(text, Object.assign({ title:titleCol().key, fields:cols.filter(function(c){ return c.type !== 'calc'; }).map(function(c){
              return { key:c.key, label:label(c), aliases:c.aliases, type:c.type, options:c.type === 'select' ? optsOf(c) : c.options };
            }) }, def.pasteable));
          },
          line: function(r){
            return [r[titleCol().key] || r[(cols.filter(function(c){ return c.type === 'url'; })[0] || {}).key] || '', cols.filter(function(c){ return !c.title && r[c.key]; }).map(function(c){
              return c.type === 'check' ? label(c) : c.type === 'select' ? r[c.key] : label(c) + ': ' + r[c.key];
            }).join(' · ')];
          },
          onRecords: function(res, mode, say){ return importRecords(res, 'your list', mode, say); }
        }
      });
    } });
    views.forEach(function(v, i){ if (v.key === saved) st.view = i; });

    host.classList.add('cl-section');
    if (def.cards) host.classList.add('is-cards');
    host.style.setProperty('--cl-cols', cols.map(function(c){ return c.w || 'minmax(0,1fr)'; }).join(' ') + ' 32px');
    host.innerHTML =
      '<div class="cl-head"><div>'
      + (def.kicker ? '<p class="cp-kicker">' + esc(def.kicker) + '</p>' : '')
      + '<h2 class="cl-title">' + esc(def.title) + '</h2>'
      + (def.desc ? '<p class="cl-desc">' + esc(def.desc) + '</p>' : '')
      + '</div><div class="cl-tools">'
      + (views.length > 1 ? '<div class="cl-seg" role="tablist" aria-label="' + esc(def.title) + ' view">' + views.map(function(v, i){
          return '<button type="button" role="tab" data-cl-view="' + i + '">' + esc(v.label) + '</button>';
        }).join('') + '</div>' : '')
      + actions.map(function(a, i){ return '<button type="button" class="cl-mini" data-cl-action="' + i + '">' + esc(a.label) + '</button>'; }).join('')
      + '</div></div>'
      + (tabCol ? '<div class="cl-tabs" role="tablist" aria-label="' + esc(def.title) + ' categories"></div>' : '')
      + (sections ? '<div class="cl-sections" role="tablist" aria-label="' + esc(def.title) + ' sections">' + sections.map(function(x, i){
          return '<button type="button" role="tab" data-cl-section="' + i + '">' + esc(x.label) + '</button>';
        }).join('') + '</div>' : '')
      + (def.filters || sortCols.length ? '<div class="cl-filters">'
          + (def.filters ? '<label class="cl-search"><span aria-hidden="true">⌕</span><input type="search" data-cl-q placeholder="Search ' + esc(label(titleCol()).toLowerCase()) + 's…" aria-label="Search ' + esc(label(titleCol()).toLowerCase()) + 's" /></label>' : '')
          + (menuCols.length ? '<div class="cl-colbar" aria-label="Sort and filter"></div>' : '')
          + '<button type="button" class="cl-clear" data-cl-clear hidden>Clear</button>'
          + '</div>' : '')
      + '<p class="cl-status" role="status"></p>'
      + '<div class="cl-list"></div>'
      + (def.foot ? '<p class="cl-foot">' + def.foot + '</p>' : '');
    var listEl = host.querySelector('.cl-list');
    var statusEl = host.querySelector('.cl-status');
    var tabsEl = host.querySelector('.cl-tabs');
    var filtersEl = host.querySelector('.cl-filters');

    // Tabs (tabBy): each choice that has items, then "No …" for rows without one.
    function tabList(){
      var have = {};
      st.items.forEach(function(it){ have[it.data[def.tabBy] || ''] = (have[it.data[def.tabBy] || ''] || 0) + 1; });
      var t = optsOf(tabCol).filter(function(o){ return have[o]; });
      if (have['']) t.push('');
      return t.map(function(o){ return { key:o, n:have[o] }; });
    }
    function renderTabs(){
      if (!tabsEl) return;
      var tabs = st.loaded ? tabList() : [];
      if (tabs.length && !tabs.some(function(t){ return t.key === st.tab; })) st.tab = tabs[0].key;
      tabsEl.hidden = !tabs.length;
      tabsEl.innerHTML = tabs.map(function(t){
        var on = t.key === st.tab, color = colorOf(tabCol, t.key);
        return '<button type="button" role="tab" data-cl-tab="' + esc(t.key) + '" class="' + (on ? 'is-active' : '') + '" aria-selected="' + on + '">'
          + '<i' + (color ? ' style="background:' + color + '"' : '') + '></i>' + esc(t.key || def.groupEmpty || 'Other') + ' <small>' + t.n + '</small></button>';
      }).join('');
    }

    function status(msg, isError){ statusEl.textContent = msg || ''; statusEl.classList.toggle('is-error', !!isError); }
    function label(c){ return (c.editableLabel && st.labels[c.key]) || c.label; }
    function find(rowId){ for (var i = 0; i < st.items.length; i++) if (st.items[i].id === rowId) return st.items[i]; return null; }
    function titleCol(){ return cols.filter(function(c){ return c.title; })[0] || cols[0]; }
    // A select's choices: the def's, then any others used on the list's rows.
    function optsOf(c){
      var own = st.opts[c.key];
      var opts = (own ? own.map(function(o){ return o.name; }) : (c.options || [])).slice(), low = opts.map(function(o){ return o.toLowerCase(); });
      if (c.addable) st.items.forEach(function(it){
        var v = it.data[c.key];
        if (v && typeof v === 'string' && low.indexOf(v.toLowerCase()) === -1) { opts.push(v); low.push(v.toLowerCase()); }
      });
      return opts;
    }
    var NEW_OPT = '__cl_new__';
    var PALETTE = ['#2a9df0','#77d770','#f58b1c','#aa70d7','#f06aa5','#5ec8e5','#ffbd59','#a5714a','#9aa5b1','#e5534b','#3bb08f','#6c7ae0'];
    // A choice's colour: its own, else a steady one picked from its name.
    function colorOf(c, v){
      if (!c || !c.colors || !v) return '';
      var own = (st.opts[c.key] || []).filter(function(o){ return o.name === v && o.color; })[0];
      if (own) return own.color;
      if (c.colors[v]) return c.colors[v];
      var h = 0, s2 = String(v).toLowerCase();
      for (var i = 0; i < s2.length; i++) h = (h * 31 + s2.charCodeAt(i)) >>> 0;
      return PALETTE[h % PALETTE.length];
    }
    function tint(hex, a){
      var m = /^#?([0-9a-f]{6})$/i.exec(hex || ''); if (!m) return '';
      var n = parseInt(m[1], 16);
      return 'rgba(' + (n >> 16) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
    }

    // ─── search / filter / sort ───────────────────────────────────────
    function filtering(){ return !!(st.q || Object.keys(st.f).some(function(k){ return st.f[k] !== ''; })); }
    function passes(it){
      if (st.q && !st.fresh[it.id]) {
        var hay = String(it.data[titleCol().key] || '') + (linkCol ? ' ' + (it.data[linkCol.key] || '') : '');
        if (hay.toLowerCase().indexOf(st.q.toLowerCase()) === -1) return false;
      }
      for (var i = 0; i < filterCols.length; i++) {
        var c = filterCols[i], want = st.f[c.key];
        if (want == null || want === '' || st.fresh[it.id]) continue;
        var v = it.data[c.key];
        if (c.type === 'check') { if ((want === 'yes') !== !!v) return false; }
        else if (want === '__none__') { if (v) return false; }
        else if ((v || '') !== want) return false;
      }
      return true;
    }
    function cmp(c, a, b){
      var x = a[c.key], y = b[c.key];
      if (c.type === 'check') return (y ? 1 : 0) - (x ? 1 : 0);
      var ex = x == null || x === '', ey = y == null || y === '';
      if (ex || ey) return ex && ey ? 0 : ex ? 1 : -1;   // blanks last
      if (c.type === 'select') {
        var o = optsOf(c), ix = o.indexOf(x), iy = o.indexOf(y);
        if (ix !== iy) return (ix === -1 ? 999 : ix) - (iy === -1 ? 999 : iy);
        return 0;
      }
      if (c.type === 'number' || c.type === 'money') return (+x) - (+y);
      return String(x).localeCompare(String(y), undefined, { sensitivity:'base', numeric:true });
    }
    function sortLabel(c, dir){
      if (c.type === 'check') { var fl = c.filterLabels || ['Yes', 'No']; return label(c) + ': ' + (dir > 0 ? fl[0] : fl[1]) + ' first'; }
      if (c.type === 'select') return label(c) + (dir > 0 ? ' (list order)' : ' (reversed)');
      return label(c) + (dir > 0 ? ' (A → Z)' : ' (Z → A)');
    }
    function menuSortLabel(c, dir){
      if (c.type === 'check') { var fl = c.filterLabels || ['Yes', 'No']; return (dir > 0 ? fl[0] : fl[1]) + ' first'; }
      if (c.type === 'select') return dir > 0 ? 'List order' : 'List order, reversed';
      if (c.type === 'number' || c.type === 'money') return dir > 0 ? 'Low → high' : 'High → low';
      if (c.type === 'date') return dir > 0 ? 'Oldest first' : 'Newest first';
      return dir > 0 ? 'A → Z' : 'Z → A';
    }
    function setSort(k, dir){
      st.sort = k ? { key:k, dir:dir } : null;
      store(sortKey, JSON.stringify(st.sort));
      render();
    }
    function filterText(c){
      var want = st.f[c.key];
      if (!want) return '';
      if (c.type === 'check') { var fl = c.filterLabels || ['Yes', 'No']; return want === 'yes' ? fl[0] : fl[1]; }
      return want === '__none__' ? 'No ' + label(c).toLowerCase() : want;
    }
    function colState(c){
      var on = st.sort && st.sort.key === c.key;
      var ft = c.title ? (st.q ? '“' + st.q + '”' : '') : filterText(c);
      return { sorted:on, arrow: on ? (st.sort.dir > 0 ? '▲' : '▼') : '', filter:ft };
    }
    function renderFilters(){
      if (!filtersEl) return;
      var clr = filtersEl.querySelector('[data-cl-clear]');
      if (clr) clr.hidden = !filtering();
      var bar = filtersEl.querySelector('.cl-colbar');
      if (bar) bar.innerHTML = menuCols.map(function(c){
        var x = colState(c);
        return '<button type="button" class="cl-chip' + (x.sorted || x.filter ? ' is-on' : '') + '" data-cl-menu="' + esc(c.key) + '" aria-haspopup="true">'
          + esc(label(c)) + (x.filter && !c.title ? ': ' + esc(x.filter) : '') + ' <i aria-hidden="true">' + (x.arrow || '▾') + '</i></button>';
      }).join('');
    }

    // ─── column menus (click a column name: sort / filter / search) ────
    var menuEl = null;
    function closeMenu(){
      if (!menuEl) return;
      menuEl.remove(); menuEl = null;
      document.removeEventListener('mousedown', menuOutside, true);
      document.removeEventListener('keydown', menuKey);
      window.removeEventListener('resize', closeMenu);
    }
    function menuOutside(e){ if (menuEl && !menuEl.contains(e.target) && !e.target.closest('[data-cl-menu]')) closeMenu(); }
    function menuKey(e){ if (e.key === 'Escape') closeMenu(); }
    function openMenu(btn){
      var k = btn.getAttribute('data-cl-menu');
      if (menuEl && menuEl.getAttribute('data-for') === k) { closeMenu(); return; }
      closeMenu();
      var c = cols.filter(function(x){ return x.key === k; })[0]; if (!c) return;
      var h = '';
      if (c.title && def.filters) h += '<p class="cl-menu-h">Search</p><input type="search" class="cl-menu-q" data-cl-mq placeholder="' + esc(label(c)) + ' contains…" value="' + esc(st.q) + '" />';
      if (sortCols.indexOf(c) !== -1) {
        h += '<p class="cl-menu-h">Sort</p>' + [1, -1].map(function(d){
          var on = st.sort && st.sort.key === c.key && st.sort.dir === d;
          return '<button type="button" class="cl-menu-o' + (on ? ' is-on' : '') + '" data-cl-msort="' + d + '">' + esc(menuSortLabel(c, d)) + '</button>';
        }).join('');
        if (st.sort && st.sort.key === c.key) h += '<button type="button" class="cl-menu-o cl-menu-o--plain" data-cl-msort="0">Don’t sort</button>';
      }
      if (filterCols.indexOf(c) !== -1) {
        var cur = st.f[c.key] || '';
        var opts = c.type === 'check'
          ? [{ v:'yes', t:(c.filterLabels || ['Yes'])[0] }, { v:'no', t:(c.filterLabels || ['Yes', 'No'])[1] }]
          : optsOf(c).map(function(o){ return { v:o, t:o, col:colorOf(c, o) }; }).concat([{ v:'__none__', t:'No ' + label(c).toLowerCase() }]);
        h += '<p class="cl-menu-h">Show</p>'
          + '<button type="button" class="cl-menu-o' + (!cur ? ' is-on' : '') + '" data-cl-mf="">' + esc(c.filterAll || 'All') + '</button>'
          + opts.map(function(o){
              return '<button type="button" class="cl-menu-o' + (cur === o.v ? ' is-on' : '') + '" data-cl-mf="' + esc(o.v) + '">'
                + (o.col ? '<i style="background:' + o.col + '"></i>' : '') + esc(o.t) + '</button>';
            }).join('');
      }
      menuEl = document.createElement('div');
      menuEl.className = 'cl-menu';
      menuEl.setAttribute('role', 'menu');
      menuEl.setAttribute('data-for', k);
      menuEl.innerHTML = h;
      document.body.appendChild(menuEl);
      var r = btn.getBoundingClientRect(), w = menuEl.offsetWidth;
      menuEl.style.left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8)) + window.scrollX + 'px';
      menuEl.style.top = r.bottom + 6 + window.scrollY + 'px';
      menuEl.addEventListener('click', function(e){
        var so = e.target.closest('[data-cl-msort]'), fo = e.target.closest('[data-cl-mf]');
        if (so) { var d = +so.getAttribute('data-cl-msort'); closeMenu(); setSort(d ? k : null, d); }
        else if (fo) { st.f[k] = fo.getAttribute('data-cl-mf'); st.fresh = {}; closeMenu(); render(); }
      });
      var mq = menuEl.querySelector('[data-cl-mq]');
      if (mq) {
        var t = null;
        mq.addEventListener('input', function(){
          clearTimeout(t);
          t = setTimeout(function(){
            st.q = mq.value.trim(); st.fresh = {};
            var qi = filtersEl && filtersEl.querySelector('[data-cl-q]'); if (qi) qi.value = mq.value;
            render();
          }, 120);
        });
        mq.addEventListener('keydown', function(e){ if (e.key === 'Enter') closeMenu(); });
        mq.focus();
      } else { var first = menuEl.querySelector('button'); if (first) first.focus(); }
      document.addEventListener('mousedown', menuOutside, true);
      document.addEventListener('keydown', menuKey);
      window.addEventListener('resize', closeMenu);
    }
    host.addEventListener('click', function(e){
      var b = e.target.closest('[data-cl-menu]'); if (b) openMenu(b);
    });

    // ─── rendering ────────────────────────────────────────────────────
    function control(c, item){
      var v = item.data[c.key], k = ' data-k="' + esc(c.key) + '"';
      var ph = c.placeholder ? ' placeholder="' + esc(c.placeholder) + '"' : '';
      var aria = ' aria-label="' + esc(label(c)) + '"';
      switch (c.type) {
        case 'long':
          return '<textarea class="cl-in" rows="1"' + k + ph + aria + '>' + esc(v || '') + '</textarea>';
        case 'select': {
          var opts = optsOf(c);
          if (v && opts.indexOf(v) === -1) opts.push(v);
          var col = colorOf(c, v);
          var sty = col ? ' style="background-color:' + tint(col, .16) + ';box-shadow:inset 3px 0 0 ' + col + '"' : '';
          return '<select class="cl-in' + (v ? ' has-value' : '') + (col ? ' is-colored' : '') + '"' + k + aria + sty + '><option value="">' + esc(c.placeholder || '—') + '</option>'
            + opts.map(function(o){ return '<option' + (o === v ? ' selected' : '') + '>' + esc(o) + '</option>'; }).join('')
            + (c.addable ? '<option value="' + NEW_OPT + '">+ New ' + esc(label(c).toLowerCase()) + '…</option>' : '') + '</select>';
        }
        case 'tags': {
          var tags = Array.isArray(v) ? v : [];
          return '<div class="cl-tags"' + k + '>' + tags.map(function(t, i){
              return '<button type="button" class="cl-tag" data-tag="' + i + '" title="Remove ' + esc(t) + '">' + esc(t) + '</button>';
            }).join('')
            + '<input class="cl-tag-in" list="' + id + '-' + esc(c.key) + '" placeholder="' + esc(tags.length ? '+' : (c.placeholder || 'Add…')) + '"' + aria + ' /></div>';
        }
        case 'check':
          return '<div class="cl-check"><input type="checkbox"' + k + (v ? ' checked' : '') + aria + ' /></div>';
        case 'number': case 'money':
          return '<input type="number" step="any" inputmode="decimal" class="cl-in"' + k + ph + aria + ' value="' + (v == null ? '' : esc(v)) + '" />';
        case 'date':
          return '<input type="date" class="cl-in"' + k + aria + ' value="' + esc(v || '') + '" />';
        case 'url': {
          var href = safeUrl(v);
          if (c.compact) return href
            ? '<div class="cl-link"' + k + '><a href="' + esc(href) + '" target="_blank" rel="noopener" title="' + esc(href) + '">↗ ' + esc(hostOf(href) || 'Open') + '</a><button type="button" class="cl-link-ed" data-cl-link title="Change or remove the link" aria-label="Edit link">✎</button></div>'
            : '<div class="cl-link"' + k + '><button type="button" class="cl-link-add" data-cl-link>+ Link</button></div>';
          return '<div class="cl-url"><input type="url" class="cl-in"' + k + ph + aria + ' value="' + esc(v || '') + '" />'
            + (href ? '<a href="' + esc(href) + '" target="_blank" rel="noopener" title="Open link">↗</a>' : '') + '</div>';
        }
        case 'calc':
          return '<span class="cl-calc" data-calc="' + esc(c.key) + '">' + esc(c.calc(item.data, st)) + '</span>';
        default:
          return '<input type="text" class="cl-in' + (c.title ? ' cl-in--title' : '') + '"' + k + ph + aria + ' value="' + esc(v || '') + '" />';
      }
    }

    function rowHtml(item, isNew){
      return '<div class="cl-row' + (isNew ? ' is-new' : '') + (def.doneBy && item.data[def.doneBy] ? ' is-done' : '') + '" data-id="' + esc(item.id) + '">'
        + cols.map(function(c){
            return '<div class="cl-cell' + (c.title ? ' cl-cell--title' : '') + (c.wide ? ' cl-cell--wide' : '') + '">'
              + '<span class="cl-lab">' + esc(label(c)) + '</span>' + control(c, item) + '</div>';
          }).join('')
        + '<div class="cl-cell cl-cell--x"><button type="button" class="cl-x" data-del aria-label="Delete">×</button></div></div>';
    }

    function headHtml(){
      return '<div class="cl-hrow">' + cols.map(function(c){
        if (c.editableLabel) return '<span><input data-label="' + esc(c.key) + '" value="' + esc(label(c)) + '" aria-label="Name this column" title="Rename this column" /></span>';
        if (menuCols.indexOf(c) !== -1) {
          var x = colState(c);
          var tip = (sortCols.indexOf(c) !== -1 ? 'Sort' : '') + (filterCols.indexOf(c) !== -1 ? (sortCols.indexOf(c) !== -1 ? ' or filter' : 'Filter') : c.title ? ' or search' : '') + ' by ' + label(c);
          return '<span' + (c.type === 'check' ? ' style="text-align:center"' : '') + '><button type="button" class="cl-sorth' + (x.sorted || x.filter ? ' is-on' : '') + '" data-cl-menu="' + esc(c.key) + '" aria-haspopup="true" title="' + esc(tip) + '">'
            + '<b>' + esc(label(c)) + '</b>' + (x.filter ? '<em>' + esc(x.filter) + '</em>' : '') + '<i aria-hidden="true">' + (x.arrow || '▾') + '</i></button></span>';
        }
        return '<span' + (c.type === 'check' ? ' style="text-align:center"' : '') + '>' + esc(c.label) + '</span>';
      }).join('') + '<span></span></div>';
    }

    function sorted(list){
      var v = views[st.view];
      var s = v.sort || def.sort;
      if (st.sort) {
        var sc = cols.filter(function(c){ return c.key === st.sort.key; })[0], dir = st.sort.dir, tc = titleCol();
        s = function(a, b){
          var r = cmp(sc, a, b);
          if (r && !(sc.type !== 'check' && (a[sc.key] == null || a[sc.key] === '' || b[sc.key] == null || b[sc.key] === ''))) r *= dir;
          return r || (sc !== tc ? cmp(tc, a, b) : 0);
        };
      }
      return list.slice().sort(s ? function(a, b){ return s(a.data, b.data) || a.position - b.position; } : function(a, b){ return a.position - b.position; });
    }

    function render(newId){
      host.querySelectorAll('[data-cl-view]').forEach(function(b){
        var on = +b.getAttribute('data-cl-view') === st.view;
        b.classList.toggle('is-active', on); b.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      host.querySelectorAll('[data-cl-section]').forEach(function(b){
        var on = +b.getAttribute('data-cl-section') === st.section;
        b.classList.toggle('is-active', on); b.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      renderTabs();
      renderFilters();
      if (!st.loaded) { listEl.innerHTML = ''; return; }
      var v = views[st.view];
      var groupBy = sections ? sections[st.section].groupBy : def.groupBy;
      var shown = sorted(st.items.filter(function(it){
        if (tabCol && (it.data[def.tabBy] || '') !== st.tab) return false;
        if (!passes(it)) return false;
        return !v.filter || v.filter(it.data);
      }));
      var emptyMsg = filtering() ? 'Nothing matches your search or filters.' : (v.empty || 'Nothing in this view.');
      var h = headHtml();
      var datalists = cols.filter(function(c){ return c.type === 'tags'; }).map(function(c){
        var all = (c.options || []).slice();
        st.items.forEach(function(it){ (it.data[c.key] || []).forEach(function(t){ if (all.indexOf(t) === -1) all.push(t); }); });
        return '<datalist id="' + id + '-' + esc(c.key) + '">' + all.map(function(t){ return '<option value="' + esc(t) + '">'; }).join('') + '</datalist>';
      }).join('');

      if (!st.items.length) {
        listEl.innerHTML = '<p class="cl-empty">' + esc(def.empty || 'Nothing here yet.') + '</p>' + addHtml('') + datalists;
        return;
      }
      if (groupBy) {
        var gc = cols.filter(function(c){ return c.key === groupBy; })[0];
        var order = optsOf(gc), groups = {};
        shown.forEach(function(it){
          var g = it.data[groupBy] || '';
          if (g && order.indexOf(g) === -1) order.push(g);
          (groups[g] = groups[g] || []).push(it);
        });
        order.push('');
        var any = false;
        order.forEach(function(g){
          if (!groups[g]) return;
          any = true;
          var color = colorOf(gc, g);
          h += '<div class="cl-group"><p class="cl-group-head"><i' + (color ? ' style="background:' + color + '"' : '') + '></i>' + esc(g || (sections ? 'No ' + label(gc).toLowerCase() : def.groupEmpty || 'Other')) + ' <small>' + groups[g].length + '</small></p>'
            + groups[g].map(function(it){ return rowHtml(it, it.id === newId); }).join('')
            + '</div>';
        });
        if (!any) h += '<p class="cl-empty">' + esc(emptyMsg) + '</p>';
      } else {
        h += shown.length ? shown.map(function(it){ return rowHtml(it, it.id === newId); }).join('') : '<p class="cl-empty">' + esc(emptyMsg) + '</p>';
      }
      listEl.innerHTML = h + addHtml() + datalists;
      autosizeAll();
    }

    function addHtml(){
      return '<div class="cl-add-row"><button type="button" class="cl-add" data-add>+ ' + esc(def.addLabel || 'Add') + '</button></div>';
    }

    function autosize(t){ t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight + 2, 320) + 'px'; }
    function autosizeAll(){ listEl.querySelectorAll('textarea.cl-in').forEach(autosize); }

    function refreshCalcs(rowEl, item){
      rowEl.querySelectorAll('[data-calc]').forEach(function(el){
        var c = cols.filter(function(x){ return x.key === el.getAttribute('data-calc'); })[0];
        if (c) el.textContent = c.calc(item.data, st);
      });
    }

    // ─── saving ───────────────────────────────────────────────────────
    function markSaving(){ st.pending++; status('Saving…'); }
    function markSaved(err){
      st.pending = Math.max(0, st.pending - 1);
      if (err) { status('Couldn’t save: ' + err.message, true); return; }
      if (!st.pending) status('Saved');
    }
    async function saveItem(item){
      clearTimeout(st.timers[item.id]); delete st.timers[item.id];
      markSaving();
      var r = await ctx.sb.from('client_list_items').update({ data:item.data }).eq('id', item.id);
      markSaved(r.error);
    }
    function saveSoon(item){
      clearTimeout(st.timers[item.id]);
      st.timers[item.id] = setTimeout(function(){ saveItem(item); }, 600);
    }
    window.addEventListener('pagehide', function(){
      Object.keys(st.timers).forEach(function(k){ var it = find(k); if (it) saveItem(it); });
    });

    async function addItem(){
      var data = {};
      cols.forEach(function(c){ if (c.type === 'tags') data[c.key] = []; else if (c.type === 'check') data[c.key] = false; });
      if (def.defaults) Object.assign(data, def.defaults(views[st.view]));
      if (tabCol && st.tab) data[def.tabBy] = st.tab;
      filterCols.forEach(function(c){
        var want = st.f[c.key]; if (!want || want === '__none__') return;
        data[c.key] = c.type === 'check' ? want === 'yes' : want;
      });
      var max = st.items.reduce(function(m, it){ return Math.max(m, it.position || 0); }, 0);
      markSaving();
      var r = await ctx.sb.from('client_list_items')
        .insert({ client_id:ctx.clientId, list_key:def.key, data:data, position:max + 1, created_by:ctx.userId })
        .select('id, data, position, created_at').single();
      markSaved(r.error);
      if (r.error) return;
      st.items.push(r.data);
      st.fresh[r.data.id] = true;   // stays in view while you type, filters or not
      render(r.data.id);
      var row = listEl.querySelector('.cl-row[data-id="' + r.data.id + '"]');
      var first = row && row.querySelector('[data-k="' + titleCol().key + '"]');
      if (first) { first.focus(); row.scrollIntoView({ block:'nearest' }); }
    }

    function editLink(item, c){
      var name = String(item.data[titleCol().key] || '').trim();
      var v = prompt((item.data[c.key] ? 'Change the link' : 'Paste a link') + (name ? ' for “' + name + '”' : '') + ' (leave empty to remove it)', item.data[c.key] || '');
      if (v === null) return;
      v = v.trim();
      if (v && !safeUrl(v)) { status('That doesn’t look like a link.', true); return; }
      item.data[c.key] = v;
      if (v && !name) item.data[titleCol().key] = nameFromUrl(v);
      saveItem(item); render();
    }

    // A title that's only a link (or "Name (link)") → name + link column.
    function fixLinkTitle(data){
      if (!linkCol) return false;
      var tk = titleCol().key, raw = String(data[tk] || '').trim();
      if (!raw) return false;
      var p = splitLink(raw);
      if (!p.link) return false;
      data[tk] = p.name || nameFromUrl(p.link);
      if (!data[linkCol.key]) data[linkCol.key] = p.link;
      return true;
    }

    async function deleteItem(item){
      var name = String(item.data[titleCol().key] || '').trim();
      if (!confirm(name ? 'Delete “' + name + '”?' : 'Delete this row?')) return;
      clearTimeout(st.timers[item.id]); delete st.timers[item.id];
      markSaving();
      var r = await ctx.sb.from('client_list_items').delete().eq('id', item.id);
      markSaved(r.error);
      if (r.error) return;
      st.items = st.items.filter(function(x){ return x.id !== item.id; });
      render();
    }

    // ─── import (CSV / Excel) ─────────────────────────────────────────
    function cellValue(c, v){
      switch (c.type) {
        case 'check': return window.CCSheet.truthy(v);
        case 'select': return window.CCSheet.option(v, optsOf(c));
        case 'number': case 'money': { var n = parseFloat(String(v).replace(/[$,\s]/g, '')); return isNaN(n) ? null : n; }
        case 'tags': return String(v).split(/[,;]+/).map(function(t){ return t.trim(); }).filter(Boolean);
        case 'date': return isoDate(v);
        case 'url': return splitLink(v).link || v;
        default: return v;
      }
    }
    // "2026-01-05", "1/5/26", "Jan 5, 2026" → "2026-01-05" ('' when it isn't a date).
    function isoDate(v){
      v = String(v || '').trim();
      function p2(n){ return (n < 10 ? '0' : '') + n; }
      function iso(y, m, d){
        var t = new Date(y, m - 1, d);
        return t.getFullYear() === y && t.getMonth() === m - 1 && t.getDate() === d ? y + '-' + p2(m) + '-' + p2(d) : '';
      }
      var m = /^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})(?!\d)/.exec(v);
      if (m) return iso(+m[1], +m[2], +m[3]);
      m = /^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{4}|\d{2})(?!\d)/.exec(v);
      if (m) {
        var y = +m[3] < 100 ? 2000 + +m[3] : +m[3];
        return +m[1] > 12 ? iso(y, +m[2], +m[1]) : iso(y, +m[1], +m[2]);   // 25/12/2026 can only be day first
      }
      if (!/[a-z]{3}/i.test(v) || !/\d{4}/.test(v)) return '';
      var t = new Date(v);
      return isNaN(t) ? '' : iso(t.getFullYear(), t.getMonth() + 1, t.getDate());
    }
    function nameKey(v){ return String(v || '').trim().toLowerCase().replace(/\s+/g, ' '); }

    async function importFile(file, mode, say){
      var fields = cols.filter(function(c){ return c.type !== 'calc'; }).map(function(c){ return { key:c.key, label:label(c), aliases:c.aliases || [] }; });
      var links = cols.some(function(c){ return c.type === 'url'; });
      return importRecords(window.CCSheet.records(await window.CCSheet.read(file, { links: links }), fields), file.name, mode, say);
    }
    // Rows from a file or a paste → the list. source: what to call it.
    async function importRecords(res, source, mode, say){
      var tk = titleCol().key;
      // The item's link: linkBy, else the list's first link column.
      var linkCol = cols.filter(function(c){ return def.linkBy ? c.key === def.linkBy : c.type === 'url'; })[0] || null;
      var matchBy = def.importable.matchBy || [tk];
      function rowKey(d){ return nameKey(d[tk]) && matchBy.map(function(k){ return nameKey(d[k]); }).join('|'); }
      if (res.matched.indexOf(tk) === -1 && !(linkCol && res.matched.indexOf(linkCol.key) !== -1))
        throw new Error('Couldn’t find a “' + label(titleCol()) + '” column. Name the first row’s columns like the template.');
      // One entry per name (a name twice in the file: later cells fill in).
      var byName = {}, order = [];
      res.records.forEach(function(r){
        var name = String(r[tk] || '').trim(), link = linkCol ? String(r[linkCol.key] || '').trim() : '';
        if (linkCol) {
          var p = splitLink(name);
          if (p.link) { name = p.name; link = link || p.link; }
          if (!name && link) name = nameFromUrl(link);
        }
        if (!name) return;
        var d = {};
        res.matched.forEach(function(k){
          var c = cols.filter(function(x){ return x.key === k; })[0];
          if (!c || r[k] === '') return;
          var val = k === tk ? name : cellValue(c, r[k]);
          if (c.type === 'date' && !val) return;   // not a date: leave it as it was
          d[k] = val;
        });
        d[tk] = name;
        if (link) d[linkCol.key] = link = splitLink(link).link || link;
        // Same link = same item (two links can make the same name, e.g. "Amazon item").
        var key = link ? 'url:' + linkKey(link) : rowKey(d);
        if (!byName[key]) { byName[key] = d; order.push(key); } else Object.assign(byName[key], d);
      });
      if (!order.length) throw new Error('No rows with a ' + label(titleCol()) + ' in ' + source + '.');

      say('Saving ' + order.length + ' item' + (order.length === 1 ? '' : 's') + '…');
      // Replace: the old rows go only once the new ones are saved.
      var old = mode === 'replace' ? st.items : [], keep = mode === 'replace' ? [] : st.items;
      var existing = {};
      keep.forEach(function(it){
        var k = rowKey(it.data); if (k && !existing[k]) existing[k] = it;
        var lk = linkCol && it.data[linkCol.key] ? 'url:' + linkKey(it.data[linkCol.key]) : '';
        if (lk && !existing[lk]) existing[lk] = it;
      });
      var updates = [], inserts = [];
      var pos = st.items.reduce(function(m, it){ return Math.max(m, it.position || 0); }, 0);
      order.forEach(function(k){
        var d = byName[k], it = existing[k] || (k.indexOf('url:') === 0 ? existing[rowKey(d)] : null);
        if (it && linkCol && k.indexOf('url:') === 0 && it.data[linkCol.key] && linkKey(it.data[linkCol.key]) !== k.slice(4)) it = null;   // same name, different link: its own item
        if (it) { delete d[tk]; Object.assign(it.data, d); updates.push(it); return; }   // keeps the name as it's written here
        var data = {};
        cols.forEach(function(c){ if (c.type === 'tags') data[c.key] = []; else if (c.type === 'check') data[c.key] = false; });
        if (def.defaults) Object.assign(data, def.defaults(views[st.view]));
        inserts.push({ client_id:ctx.clientId, list_key:def.key, data:Object.assign(data, d), position:++pos, created_by:ctx.userId });
      });
      for (var i = 0; i < inserts.length; i += 200) {
        var ins = await ctx.sb.from('client_list_items').insert(inserts.slice(i, i + 200));
        if (ins.error) { if (i) await load(); throw new Error('Couldn’t add the items: ' + ins.error.message); }
      }
      for (var j = 0; j < old.length; j += 100) {
        var del = await ctx.sb.from('client_list_items').delete().in('id', old.slice(j, j + 100).map(function(it){ return it.id; }));
        if (del.error) { await load(); throw new Error('The new items are in, but the old ones couldn’t be removed: ' + del.error.message); }
      }
      var bad = (await Promise.all(updates.map(function(it){
        return ctx.sb.from('client_list_items').update({ data:it.data }).eq('id', it.id);
      }))).filter(function(r){ return r.error; });
      await load();
      var parts = [];
      if (inserts.length) parts.push(inserts.length + ' added');
      if (updates.length) parts.push(updates.length + ' updated');
      status('Imported ' + source + ': ' + parts.join(', ') + '.' + (bad.length ? ' ' + bad.length + ' couldn’t be updated: ' + bad[0].error.message : ''), !!bad.length);
    }

    async function saveLabels(){
      markSaving();
      var r = await ctx.sb.from('client_list_settings')
        .upsert({ client_id:ctx.clientId, list_key:def.key, config:{ labels:st.labels, options:st.opts } }, { onConflict:'client_id,list_key' });
      markSaved(r.error);
    }

    // ─── choices editor (editChoices columns): rename, add, remove,
    // reorder and recolour a select's choices ─────────────────────────
    function hex6(v){ return /^#[0-9a-f]{6}$/i.test(v || '') ? v.toLowerCase() : '#9aa5b1'; }
    function openChoices(){
      var draft = {};
      choiceCols.forEach(function(c){
        draft[c.key] = optsOf(c).map(function(o){ return { name:o, color:hex6(colorOf(c, o)), orig:o }; });
      });
      var wrap = document.createElement('div');
      wrap.className = 'cl-modal';
      wrap.innerHTML = '<div class="cl-dialog" role="dialog" aria-modal="true" aria-label="' + esc(def.choicesLabel || 'Edit choices') + '">'
        + '<button type="button" class="cl-dialog-x" data-ch-close aria-label="Close">✕</button>'
        + '<h3 class="cl-dialog-h">' + esc(def.choicesLabel || 'Edit choices') + '</h3>'
        + '<p class="cl-dialog-sub">Rename, add, remove or reorder, and tap a colour to change it. Renaming one moves its items with it.</p>'
        + '<div data-ch-body></div><p class="cl-status is-error" data-ch-err></p>'
        + '<div class="cl-dialog-foot"><button type="button" class="cl-mini" data-ch-close>Cancel</button><button type="button" class="cl-mini cl-mini--primary" data-ch-save>Save</button></div></div>';
      document.body.appendChild(wrap);
      var body = wrap.querySelector('[data-ch-body]'), err = wrap.querySelector('[data-ch-err]');
      function draw(focus){
        body.innerHTML = choiceCols.map(function(c){
          var list = draft[c.key];
          return '<div class="cl-ch-col"><p class="cl-menu-h">' + esc(label(c)) + '</p>'
            + list.map(function(o, i){
                return '<div class="cl-ch-row" data-col="' + esc(c.key) + '" data-i="' + i + '">'
                  + '<label class="cl-ch-sw" style="background:' + o.color + '" title="Change colour"><input type="color" data-ch-color value="' + o.color + '" aria-label="Colour for ' + esc(o.name || 'new choice') + '"></label>'
                  + '<input type="text" class="cl-in cl-ch-name" data-ch-name maxlength="60" value="' + esc(o.name) + '" placeholder="Name" aria-label="' + esc(label(c)) + ' name">'
                  + '<button type="button" class="cl-ch-btn" data-ch-move="-1"' + (i ? '' : ' disabled') + ' aria-label="Move up">↑</button>'
                  + '<button type="button" class="cl-ch-btn" data-ch-move="1"' + (i < list.length - 1 ? '' : ' disabled') + ' aria-label="Move down">↓</button>'
                  + '<button type="button" class="cl-ch-btn" data-ch-del aria-label="Remove ' + esc(o.name) + '">×</button></div>';
              }).join('')
            + '<button type="button" class="cl-add" data-ch-add="' + esc(c.key) + '">+ Add a ' + esc(label(c).toLowerCase()) + '</button></div>';
        }).join('');
        if (focus) { var f = body.querySelector(focus); if (f) f.focus(); }
      }
      function rowOf(el){ var r = el.closest('.cl-ch-row'); return r ? { list:draft[r.getAttribute('data-col')], i:+r.getAttribute('data-i'), col:r.getAttribute('data-col') } : null; }
      function close(){ wrap.remove(); document.removeEventListener('keydown', onKey); }
      function onKey(e){ if (e.key === 'Escape') close(); }
      document.addEventListener('keydown', onKey);
      wrap.addEventListener('mousedown', function(e){ if (e.target === wrap) close(); });
      body.addEventListener('input', function(e){
        var x = rowOf(e.target); if (!x) return;
        if (e.target.hasAttribute('data-ch-name')) x.list[x.i].name = e.target.value;
        if (e.target.hasAttribute('data-ch-color')) { x.list[x.i].color = e.target.value; e.target.parentNode.style.background = e.target.value; }
      });
      wrap.addEventListener('click', function(e){
        var t = e.target;
        if (t.closest('[data-ch-close]')) { close(); return; }
        var add = t.closest('[data-ch-add]');
        if (add) {
          var k = add.getAttribute('data-ch-add'), list = draft[k];
          var used = list.map(function(o){ return o.color; });
          list.push({ name:'', color:PALETTE.filter(function(x){ return used.indexOf(x) === -1; })[0] || PALETTE[list.length % PALETTE.length], orig:null });
          draw('.cl-ch-row[data-col="' + k + '"][data-i="' + (list.length - 1) + '"] [data-ch-name]');
          return;
        }
        var mv = t.closest('[data-ch-move]');
        if (mv) {
          var x = rowOf(mv), j = x.i + +mv.getAttribute('data-ch-move');
          var o = x.list.splice(x.i, 1)[0]; x.list.splice(j, 0, o); draw();
          return;
        }
        var del = t.closest('[data-ch-del]');
        if (del) { var y = rowOf(del); y.list.splice(y.i, 1); draw(); return; }
        if (t.closest('[data-ch-save]')) save();
      });
      async function save(){
        err.textContent = '';
        var maps = {}, gone = {}, nGone = 0;
        for (var ci = 0; ci < choiceCols.length; ci++) {
          var c = choiceCols[ci], list = draft[c.key].filter(function(o){ o.name = String(o.name || '').trim(); return o.name || o.orig; });
          var seen = {};
          for (var i = 0; i < list.length; i++) {
            if (!list[i].name) { err.textContent = 'Give every ' + label(c).toLowerCase() + ' a name, or remove it.'; return; }
            var low = list[i].name.toLowerCase();
            if (seen[low]) { err.textContent = 'There are two ' + label(c).toLowerCase() + ' choices called “' + list[i].name + '”.'; return; }
            seen[low] = 1;
          }
          draft[c.key] = list;
          var m = {}, kept = {};
          list.forEach(function(o){ if (o.orig) { kept[o.orig] = 1; if (o.orig !== o.name) m[o.orig] = o.name; } });
          optsOf(c).forEach(function(o){ if (!kept[o]) m[o] = ''; });
          maps[c.key] = m;
          st.items.forEach(function(it){ var v = it.data[c.key]; if (v && m[v] === '') { gone[c.key] = (gone[c.key] || 0) + 1; nGone++; } });
        }
        if (nGone && !confirm(choiceCols.filter(function(c){ return gone[c.key]; }).map(function(c){
            return gone[c.key] + ' item' + (gone[c.key] === 1 ? '' : 's') + ' will have no ' + label(c).toLowerCase();
          }).join(' and ') + '. Save anyway?')) return;
        var changed = [];
        st.items.forEach(function(it){
          var hit = false;
          choiceCols.forEach(function(c){
            var v = it.data[c.key];
            if (v && Object.prototype.hasOwnProperty.call(maps[c.key], v)) { it.data[c.key] = maps[c.key][v]; hit = true; }
          });
          if (hit) changed.push(it);
        });
        choiceCols.forEach(function(c){
          st.opts[c.key] = draft[c.key].map(function(o){ return { name:o.name, color:o.color }; });
          var f = st.f[c.key];
          if (f && f !== '__none__' && Object.prototype.hasOwnProperty.call(maps[c.key], f)) st.f[c.key] = maps[c.key][f];
          if (tabCol === c && st.tab && Object.prototype.hasOwnProperty.call(maps[c.key], st.tab)) st.tab = maps[c.key][st.tab];
        });
        close();
        render();
        await Promise.all([saveLabels()].concat(changed.map(saveItem)));
      }
      draw();
      var first = body.querySelector('[data-ch-name]'); if (first) first.focus();
    }

    function addTag(item, c, input){
      var v = String(input.value || '').replace(/,+$/, '').trim();
      if (!v) return;
      var tags = Array.isArray(item.data[c.key]) ? item.data[c.key].slice() : [];
      if (tags.map(function(t){ return t.toLowerCase(); }).indexOf(v.toLowerCase()) === -1) tags.push(v);
      item.data[c.key] = tags;
      saveItem(item);
      render();
      var row = listEl.querySelector('.cl-row[data-id="' + item.id + '"] .cl-tags[data-k="' + c.key + '"] .cl-tag-in');
      if (row) row.focus();
    }

    // ─── events ───────────────────────────────────────────────────────
    function ctxOf(el){
      var row = el.closest('.cl-row'); if (!row) return null;
      var item = find(row.getAttribute('data-id')); if (!item) return null;
      var holder = el.closest('[data-k]');
      var c = holder ? cols.filter(function(x){ return x.key === holder.getAttribute('data-k'); })[0] : null;
      return { row:row, item:item, c:c };
    }

    listEl.addEventListener('input', function(e){
      var t = e.target;
      if (t.classList.contains('cl-tag-in')) return;
      if (t.hasAttribute('data-label')) { st.labels[t.getAttribute('data-label')] = t.value.trim(); return; }
      var x = ctxOf(t); if (!x || !x.c) return;
      if (x.c.type === 'select' || x.c.type === 'check') return;
      x.item.data[x.c.key] = (x.c.type === 'number' || x.c.type === 'money') ? (t.value === '' || isNaN(+t.value) ? null : +t.value) : t.value;
      if (t.tagName === 'TEXTAREA') autosize(t);
      refreshCalcs(x.row, x.item);
      saveSoon(x.item);
    });

    listEl.addEventListener('change', function(e){
      var t = e.target;
      if (t.hasAttribute('data-label')) { saveLabels(); render(); return; }
      var x = ctxOf(t); if (!x || !x.c) return;
      if (t.classList.contains('cl-tag-in')) { addTag(x.item, x.c, t); return; }
      if (x.c.type === 'select') {
        var val = t.value;
        if (val === NEW_OPT) {
          var typed = prompt('Name your new ' + label(x.c).toLowerCase(), '');
          typed = typed == null ? '' : typed.trim().slice(0, 60);
          if (!typed) { render(); return; }
          // Same name, any case, as a choice that's already there → use that one.
          var hit = optsOf(x.c).filter(function(o){ return o.toLowerCase() === typed.toLowerCase(); })[0];
          val = hit || typed;
        }
        x.item.data[x.c.key] = val; saveItem(x.item); render();
      }
      else if (x.c.type === 'check') {
        x.item.data[x.c.key] = t.checked; saveItem(x.item);
        if (x.c.key === def.doneBy) {
          x.row.classList.toggle('is-done', t.checked);
          if (st.f[x.c.key] || (st.sort && st.sort.key === x.c.key)) setTimeout(render, 350);
        }
        else setTimeout(render, views[st.view].filter || st.f[x.c.key] ? 350 : 0);
      }
      else if (x.c.type === 'url') { saveItem(x.item); render(); }
    });

    listEl.addEventListener('keydown', function(e){
      var t = e.target;
      if (t.classList.contains('cl-tag-in')) {
        if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); var x = ctxOf(t); if (x && x.c) addTag(x.item, x.c, t); }
        else if (e.key === 'Backspace' && !t.value) {
          var y = ctxOf(t); if (!y || !y.c) return;
          var tags = (y.item.data[y.c.key] || []).slice(); if (!tags.length) return;
          tags.pop(); y.item.data[y.c.key] = tags; saveItem(y.item); render();
          var again = listEl.querySelector('.cl-row[data-id="' + y.item.id + '"] .cl-tags[data-k="' + y.c.key + '"] .cl-tag-in'); if (again) again.focus();
        }
        return;
      }
      // Enter in a single-line field of the last row adds a new one.
      if (e.key === 'Enter' && t.tagName === 'INPUT' && t.classList.contains('cl-in--title')) {
        e.preventDefault();
        var rows = listEl.querySelectorAll('.cl-row');
        if (rows[rows.length - 1] === t.closest('.cl-row')) addItem(); else t.blur();
      }
    });

    listEl.addEventListener('click', function(e){
      var t = e.target;
      if (t.closest('[data-add]')) { addItem(); return; }
      var le = t.closest('[data-cl-link]');
      if (le) { var z = ctxOf(le); if (z && z.c) editLink(z.item, z.c); return; }
      var del = t.closest('[data-del]');
      if (del) { var x = ctxOf(del); if (x) deleteItem(x.item); return; }
      var tag = t.closest('.cl-tag');
      if (tag) {
        var y = ctxOf(tag); if (!y || !y.c) return;
        var tags = (y.item.data[y.c.key] || []).slice();
        tags.splice(+tag.getAttribute('data-tag'), 1);
        y.item.data[y.c.key] = tags; saveItem(y.item); render();
      }
    });

    host.querySelectorAll('[data-cl-section]').forEach(function(b){
      b.addEventListener('click', function(){
        st.section = +b.getAttribute('data-cl-section'); store(secKey, sections[st.section].key); render();
      });
    });
    if (filtersEl) {
      var qTimer = null;
      filtersEl.addEventListener('input', function(e){
        if (!e.target.hasAttribute('data-cl-q')) return;
        clearTimeout(qTimer);
        qTimer = setTimeout(function(){ st.q = e.target.value.trim(); st.fresh = {}; render(); }, 120);
      });
      filtersEl.addEventListener('click', function(e){
        if (!e.target.closest('[data-cl-clear]')) return;
        st.q = ''; st.f = {}; st.fresh = {};
        var qi = filtersEl.querySelector('[data-cl-q]'); if (qi) qi.value = '';
        render();
      });
    }

    if (tabsEl) tabsEl.addEventListener('click', function(e){
      var b = e.target.closest('[data-cl-tab]'); if (!b) return;
      st.tab = b.getAttribute('data-cl-tab'); store(tabKey, st.tab); render();
    });

    host.querySelector('.cl-tools').addEventListener('click', function(e){
      var v = e.target.closest('[data-cl-view]');
      if (v) { st.view = +v.getAttribute('data-cl-view'); store(viewKey, views[st.view].key); render(); return; }
      var a = e.target.closest('[data-cl-action]');
      if (a) {
        var act = actions[+a.getAttribute('data-cl-action')];
        a.disabled = true;
        Promise.resolve(act.run(api, a)).catch(function(err){ status(err.message, true); }).then(function(){ a.disabled = false; });
      }
    });

    // ─── loading ──────────────────────────────────────────────────────
    async function load(){
      status('Loading…');
      var res = await Promise.all([
        ctx.sb.from('client_list_items').select('id, data, position, created_at').eq('client_id', ctx.clientId).eq('list_key', def.key)
          .order('position', { ascending:true }).order('created_at', { ascending:true }),
        ctx.sb.from('client_list_settings').select('config').eq('client_id', ctx.clientId).eq('list_key', def.key).maybeSingle()
      ]);
      if (res[0].error) { status(ctx.isCoach ? 'Run scripts/client_core_lists.sql in Supabase to turn this on.' : 'Couldn’t load this list. Try again in a bit.', true); return; }
      st.items = (res[0].data || []).map(function(r){ r.data = r.data || {}; return r; });
      // Rows saved with a link for a name (an earlier import): split them now.
      if (linkCol) st.items.forEach(function(it){ if (fixLinkTitle(it.data)) saveItem(it); });
      var cfg = (res[1].data && res[1].data.config) || {};
      st.labels = cfg.labels || {};
      st.opts = cfg.options && typeof cfg.options === 'object' ? cfg.options : {};
      st.loaded = true;
      status('');
      render();
    }

    var api = {
      items: function(){ return st.items; },
      saveItem: saveItem, render: render, status: status, reload: load
    };
    render();
    load();
    return api;
  }

  window.CoreLists = { client:client, session:session, mount:mount, importFromNotion:importFromNotion, esc:esc };
})();
