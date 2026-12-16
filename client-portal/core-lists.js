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
    var st = { items:[], labels:{}, view:0, timers:{}, pending:0, loaded:false };
    var cols = def.columns;
    var views = def.views && def.views.length ? def.views : [{ key:'all', label:'All' }];
    var viewKey = 'ccCoreList.' + def.key + '.view';
    var saved = store(viewKey);
    var tabKey = 'ccCoreList.' + def.key + '.tab';
    st.tab = store(tabKey);
    var tabCol = def.tabBy ? cols.filter(function(c){ return c.key === def.tabBy; })[0] : null;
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
      + '<p class="cl-status" role="status"></p>'
      + '<div class="cl-list"></div>'
      + (def.foot ? '<p class="cl-foot">' + def.foot + '</p>' : '');
    var listEl = host.querySelector('.cl-list');
    var statusEl = host.querySelector('.cl-status');
    var tabsEl = host.querySelector('.cl-tabs');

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
          return '<select class="cl-in' + (v ? ' has-value' : '') + '"' + k + aria + '><option value="">' + esc(c.placeholder || '—') + '</option>'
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
        return '<span' + (c.type === 'check' ? ' style="text-align:center"' : '') + '>' + esc(c.label) + '</span>';
      }).join('') + '<span></span></div>';
    }

    function sorted(list){
      var v = views[st.view];
      var s = v.sort || def.sort;
      return list.slice().sort(s ? function(a, b){ return s(a.data, b.data) || a.position - b.position; } : function(a, b){ return a.position - b.position; });
    }

    function render(newId){
      host.querySelectorAll('[data-cl-view]').forEach(function(b){
        var on = +b.getAttribute('data-cl-view') === st.view;
        b.classList.toggle('is-active', on); b.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      renderTabs();
      if (!st.loaded) { listEl.innerHTML = ''; return; }
      var v = views[st.view];
      var shown = sorted(st.items.filter(function(it){
        if (tabCol && (it.data[def.tabBy] || '') !== st.tab) return false;
        return !v.filter || v.filter(it.data);
      }));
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
      if (def.groupBy) {
        var gc = cols.filter(function(c){ return c.key === def.groupBy; })[0];
        var order = optsOf(gc), groups = {};
        shown.forEach(function(it){
          var g = it.data[def.groupBy] || '';
          if (g && order.indexOf(g) === -1) order.push(g);
          (groups[g] = groups[g] || []).push(it);
        });
        order.push('');
        var any = false;
        order.forEach(function(g){
          if (!groups[g]) return;
          any = true;
          var color = gc.colors && gc.colors[g];
          h += '<div class="cl-group"><p class="cl-group-head"><i' + (color ? ' style="background:' + color + '"' : '') + '></i>' + esc(g || def.groupEmpty || 'Other') + ' <small>' + groups[g].length + '</small></p>'
            + groups[g].map(function(it){ return rowHtml(it, it.id === newId); }).join('')
            + '</div>';
        });
        if (!any) h += '<p class="cl-empty">' + esc(v.empty || 'Nothing in this view.') + '</p>';
      } else {
        h += shown.length ? shown.map(function(it){ return rowHtml(it, it.id === newId); }).join('') : '<p class="cl-empty">' + esc(v.empty || 'Nothing in this view.') + '</p>';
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
      var max = st.items.reduce(function(m, it){ return Math.max(m, it.position || 0); }, 0);
      markSaving();
      var r = await ctx.sb.from('client_list_items')
        .insert({ client_id:ctx.clientId, list_key:def.key, data:data, position:max + 1, created_by:ctx.userId })
        .select('id, data, position, created_at').single();
      markSaved(r.error);
      if (r.error) return;
      st.items.push(r.data);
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
        if (x.c.key === def.doneBy) x.row.classList.toggle('is-done', t.checked);
        else setTimeout(render, views[st.view].filter ? 350 : 0);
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
