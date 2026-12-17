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
//     sortable?: true — click a column name (or use the Sort dropdown on a
//       phone) to sort by it; click again to flip it
//     A select with colors gets its choice's colour in the editor; choices
//     with no colour of their own get one from a fixed palette.
//     views?: [{ key, label, filter?(data), sort?(a, b) }] — first is the default
//     actions?: [{ label, run(api, button) }]
//     importable?: { template:[[…row]], hint? } — the coach gets an
//       "Import CSV / Excel" button (shared-sheet-import.js must be loaded).
//       Columns match the file's headers by key, label or column `aliases`;
//       rows whose title matches an existing item update it, the rest are added.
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
    var st = { items:[], labels:{}, view:0, timers:{}, pending:0, loaded:false, fresh:{} };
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
    var sortCols = def.sortable ? cols.filter(function(c){ return c.type !== 'calc' && c.type !== 'tags' && c.type !== 'long'; }) : [];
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
    if (def.importable && ctx.isCoach && window.CCSheet) actions.push({ label:'Import CSV / Excel', run:function(api, btn){
      var fields = cols.filter(function(c){ return c.type !== 'calc'; }).map(function(c){ return { key:c.key, label:label(c), aliases:c.aliases || [] }; });
      window.CCSheet.panel(btn, {
        title:'Import ' + def.title,
        hint: def.importable.hint || 'Pick a CSV or Excel file. The first row should name the columns; only the ' + label(titleCol()) + ' column is required.',
        fields: fields,
        modes: true,
        addNote: 'items with the same name are updated',
        template: { name: def.key + '-template.csv', rows: def.importable.template || [fields.map(function(f){ return f.label; })] },
        onFile: importFile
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
          + filterCols.map(function(c){ return '<select class="cl-filter" data-cl-f="' + esc(c.key) + '" aria-label="Filter by ' + esc(label(c)) + '"></select>'; }).join('')
          + (sortCols.length ? '<select class="cl-filter cl-sortsel" data-cl-sort aria-label="Sort"></select>' : '')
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
        var on = t.key === st.tab, color = tabCol.colors && tabCol.colors[t.key];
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
      var opts = (c.options || []).slice(), low = opts.map(function(o){ return o.toLowerCase(); });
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
      if (st.q && String(it.data[titleCol().key] || '').toLowerCase().indexOf(st.q.toLowerCase()) === -1 && !st.fresh[it.id]) return false;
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
    function setSort(k, dir){
      st.sort = k ? { key:k, dir:dir } : null;
      store(sortKey, JSON.stringify(st.sort));
      render();
    }
    function renderFilters(){
      if (!filtersEl) return;
      filtersEl.querySelectorAll('[data-cl-f]').forEach(function(sel){
        var c = cols.filter(function(x){ return x.key === sel.getAttribute('data-cl-f'); })[0];
        var cur = st.f[c.key] || '';
        var lc = label(c).toLowerCase();
        var h = '<option value="">' + esc(c.filterAll || (c.type === 'check' ? label(c) + ': all' : 'All ' + (/[^aeiou]y$/.test(lc) ? lc.slice(0, -1) + 'ies' : lc + 's'))) + '</option>';
        if (c.type === 'check') {
          var fl = c.filterLabels || ['Yes', 'No'];
          h += '<option value="yes">' + esc(fl[0]) + '</option><option value="no">' + esc(fl[1]) + '</option>';
        } else {
          h += optsOf(c).map(function(o){ return '<option value="' + esc(o) + '">' + esc(o) + '</option>'; }).join('');
          h += '<option value="__none__">' + esc('No ' + label(c).toLowerCase()) + '</option>';
        }
        sel.innerHTML = h;
        sel.value = cur;
        if (sel.value !== cur) { delete st.f[c.key]; sel.value = ''; }
        sel.classList.toggle('is-on', !!st.f[c.key]);
        var col = c.type === 'select' && st.f[c.key] && st.f[c.key] !== '__none__' ? colorOf(c, st.f[c.key]) : '';
        sel.style.backgroundColor = col ? tint(col, .16) : '';
        sel.style.boxShadow = col ? 'inset 3px 0 0 ' + col : '';
      });
      var ss = filtersEl.querySelector('[data-cl-sort]');
      if (ss) {
        ss.innerHTML = '<option value="">Sort: ' + esc(def.sortDefault || 'as added') + '</option>' + sortCols.map(function(c){
          return [1, -1].map(function(d){ return '<option value="' + esc(c.key) + ':' + d + '">Sort: ' + esc(sortLabel(c, d)) + '</option>'; }).join('');
        }).join('');
        ss.value = st.sort ? st.sort.key + ':' + st.sort.dir : '';
        ss.classList.toggle('is-on', !!st.sort);
      }
      var clr = filtersEl.querySelector('[data-cl-clear]');
      if (clr) clr.hidden = !filtering();
    }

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
        if (sortCols.indexOf(c) !== -1) {
          var on = st.sort && st.sort.key === c.key;
          return '<span' + (c.type === 'check' ? ' style="text-align:center"' : '') + '><button type="button" class="cl-sorth' + (on ? ' is-on' : '') + '" data-cl-sorth="' + esc(c.key) + '" title="Sort by ' + esc(label(c)) + '">'
            + esc(label(c)) + '<i aria-hidden="true">' + (on ? (st.sort.dir > 0 ? '▲' : '▼') : '↕') + '</i></button></span>';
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
        case 'select': return window.CCSheet.option(v, c.options || []);
        case 'number': case 'money': { var n = parseFloat(String(v).replace(/[$,\s]/g, '')); return isNaN(n) ? null : n; }
        case 'tags': return String(v).split(/[,;]+/).map(function(t){ return t.trim(); }).filter(Boolean);
        default: return v;
      }
    }
    function nameKey(v){ return String(v || '').trim().toLowerCase().replace(/\s+/g, ' '); }

    async function importFile(file, mode, say){
      var tk = titleCol().key;
      var fields = cols.filter(function(c){ return c.type !== 'calc'; }).map(function(c){ return { key:c.key, label:label(c), aliases:c.aliases || [] }; });
      var res = window.CCSheet.records(await window.CCSheet.read(file), fields);
      if (res.matched.indexOf(tk) === -1)
        throw new Error('Couldn’t find a “' + label(titleCol()) + '” column. Name the first row’s columns like the template.');
      // One entry per name (a name twice in the file: later cells fill in).
      var byName = {}, order = [];
      res.records.forEach(function(r){
        var name = String(r[tk] || '').trim(); if (!name) return;
        var d = {};
        res.matched.forEach(function(k){
          var c = cols.filter(function(x){ return x.key === k; })[0];
          if (!c || r[k] === '') return;
          d[k] = k === tk ? name : cellValue(c, r[k]);
        });
        var key = nameKey(name);
        if (!byName[key]) { byName[key] = d; order.push(key); } else Object.assign(byName[key], d);
      });
      if (!order.length) throw new Error('No rows with a ' + label(titleCol()) + ' in that file.');

      say('Saving ' + order.length + ' item' + (order.length === 1 ? '' : 's') + '…');
      if (mode === 'replace') {
        var del = await ctx.sb.from('client_list_items').delete().eq('client_id', ctx.clientId).eq('list_key', def.key);
        if (del.error) throw new Error('Couldn’t clear the list: ' + del.error.message);
        st.items = [];
      }
      var existing = {};
      st.items.forEach(function(it){ var k = nameKey(it.data[tk]); if (k && !existing[k]) existing[k] = it; });
      var updates = [], inserts = [];
      var pos = st.items.reduce(function(m, it){ return Math.max(m, it.position || 0); }, 0);
      order.forEach(function(k){
        var d = byName[k], it = existing[k];
        if (it) { delete d[tk]; Object.assign(it.data, d); updates.push(it); return; }   // keeps the name as it's written here
        var data = {};
        cols.forEach(function(c){ if (c.type === 'tags') data[c.key] = []; else if (c.type === 'check') data[c.key] = false; });
        inserts.push({ client_id:ctx.clientId, list_key:def.key, data:Object.assign(data, d), position:++pos, created_by:ctx.userId });
      });
      for (var i = 0; i < inserts.length; i += 200) {
        var ins = await ctx.sb.from('client_list_items').insert(inserts.slice(i, i + 200));
        if (ins.error) throw new Error('Couldn’t add the items: ' + ins.error.message);
      }
      var bad = (await Promise.all(updates.map(function(it){
        return ctx.sb.from('client_list_items').update({ data:it.data }).eq('id', it.id);
      }))).filter(function(r){ return r.error; });
      await load();
      var parts = [];
      if (inserts.length) parts.push(inserts.length + ' added');
      if (updates.length) parts.push(updates.length + ' updated');
      status('Imported ' + file.name + ': ' + parts.join(', ') + '.' + (bad.length ? ' ' + bad.length + ' couldn’t be updated: ' + bad[0].error.message : ''), !!bad.length);
    }

    async function saveLabels(){
      markSaving();
      var r = await ctx.sb.from('client_list_settings')
        .upsert({ client_id:ctx.clientId, list_key:def.key, config:{ labels:st.labels } }, { onConflict:'client_id,list_key' });
      markSaved(r.error);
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
    listEl.addEventListener('click', function(e){
      var b = e.target.closest('[data-cl-sorth]'); if (!b) return;
      var k = b.getAttribute('data-cl-sorth');
      if (!st.sort || st.sort.key !== k) setSort(k, 1);
      else if (st.sort.dir > 0) setSort(k, -1);
      else setSort(null);
    });
    if (filtersEl) {
      var qTimer = null;
      filtersEl.addEventListener('input', function(e){
        if (!e.target.hasAttribute('data-cl-q')) return;
        clearTimeout(qTimer);
        qTimer = setTimeout(function(){ st.q = e.target.value.trim(); st.fresh = {}; render(); }, 120);
      });
      filtersEl.addEventListener('change', function(e){
        var t = e.target;
        if (t.hasAttribute('data-cl-f')) { st.f[t.getAttribute('data-cl-f')] = t.value; st.fresh = {}; render(); }
        else if (t.hasAttribute('data-cl-sort')) {
          if (!t.value) setSort(null);
          else { var p = t.value.split(':'); setSort(p[0], +p[1]); }
        }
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
      st.labels = (res[1].data && res[1].data.config && res[1].data.config.labels) || {};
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
