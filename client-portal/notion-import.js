// Client portal → "Import from Notion" (coach only).
//
// Ports one client's Notion dashboard into their portal, step by step:
//   link      find them in Notion (CRM page, Notion person, dashboard, Cook Book)
//   crm       their Current Clients row: program dates (→ week + route),
//             status, email, time zone, address, cores, weight, renewal…
//   homework  Assigned Homework → assignments (linked to a Master Assignment)
//             and to-dos (plain-text rows)
//   onboarding their Onboarding Audit → their portal onboarding form (done)
//   goals     Client Goals (+ sub-items as milestones, Quest) and the
//             Onboarding Audit goal as The Quest
//   precall   past Client Pre Call Forms → Check-ins (notion-checkins)
//   uploads   homework uploaded on those forms → attached to its assignment
//   cookbook  Cook Book → their Body page
//   lists     Master Grocery List → Body page; Circle of Influence, Companion
//             Chart, Home Sweet Home, Prospecting Peace → Life page
//   cover     the cover photo on their Notion dashboard → their portal banner
// Steps run through supabase/functions/notion-client-import, except precall,
// which reuses supabase/functions/notion-checkins with a client_id filter.
// Re-running is safe: everything is keyed on its Notion page.
//
// The same window opens from the roster: tick the steps, then tick any number
// of clients — current, offboarded/legacy, or people in the Notion CRM who
// aren't on the portal yet (added to the roster first, nothing sent; the log
// then offers their invites). It runs in the background with a progress
// pill, and offers to resume after a reload.
//
// portal.js calls NotionClientImport.start(sb, hooks) once, where hooks are
//   client()  → { id, name } of the client being viewed (or null)
//   clients() → [{ id, name }] on the roster
//   done(id)  → called after an import so the portal reloads that client
//   rosterDone() → called after a roster-wide import so the roster reloads
(function () {
  var FN = 'notion-client-import';
  var $ = function(id){ return document.getElementById(id); };
  var sb = null, hooks = {}, running = false;

  function esc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){ return { '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]; }); }
  function plural(n, one, many){ return n + ' ' + (n === 1 ? one : (many || one + 's')); }

  async function call(fn, body){
    var r = await sb.functions.invoke(fn, { body: body });
    if (r.error) {
      var st = r.error.context && r.error.context.status;
      if (st === 404) throw new Error('The ' + fn + ' function is not deployed yet. Run: supabase functions deploy ' + fn);
      var msg = r.error.message;
      try { var j = await r.error.context.json(); if (j && j.error) msg = j.error; } catch (e) { /* not json */ }
      throw new Error(msg);
    }
    if (r.data && r.data.error) throw new Error(r.data.error);
    return r.data || {};
  }

  // ─── log ────────────────────────────────────────────────────────────────
  var lines = [];
  function log(html, cls){ lines.push('<p' + (cls ? ' class="' + cls + '"' : '') + '>' + html + '</p>'); paint(); }
  function logList(items, cls){ if (items.length) { lines.push('<ul' + (cls ? ' class="' + cls + '"' : '') + '>' + items.map(function(i){ return '<li>' + i + '</li>'; }).join('') + '</ul>'); paint(); } }
  function replaceLast(html, cls){ lines.pop(); log(html, cls); }
  function paint(){ var el = $('cpNiLog'); el.hidden = !lines.length; el.innerHTML = lines.join(''); el.scrollTop = el.scrollHeight; }
  function notes(d){ (d.notes || []).forEach(function(n){ log(esc(n), 'is-note'); }); }
  function counts(d){
    var parts = [];
    if (d.created) parts.push(d.created + ' added');
    if (d.updated) parts.push(d.updated + ' updated');
    if (d.unchanged) parts.push(d.unchanged + ' already up to date');
    return parts.join(', ') || 'nothing new';
  }

  // ─── steps ──────────────────────────────────────────────────────────────
  var STEPS = {
    link: async function(ctx){
      log('Finding ' + esc(ctx.name) + ' in Notion…');
      var d = await call(FN, { action:'link', client_id:ctx.id });
      ctx.link = d.link;
      var found = [];
      if (d.link.crm_url) found.push('<a href="' + esc(d.link.crm_url) + '" target="_blank" rel="noopener">CRM page</a>');
      if (d.link.notion_user_id) found.push('Notion person' + (d.link.notion_user_name ? ' (' + esc(d.link.notion_user_name) + ')' : ''));
      if (d.link.cookbook) found.push('<a href="' + esc(d.link.cookbook.url) + '" target="_blank" rel="noopener">' + esc(d.link.cookbook.title) + '</a>');
      replaceLast('<b>Found:</b> ' + (found.join(' · ') || 'nothing'));
      notes(d);
    },
    crm: async function(ctx){
      log('Client details…');
      var d = await call(FN, { action:'crm', client_id:ctx.id, link:ctx.link, overwrite:ctx.overwrite });
      replaceLast('<b>Client details:</b> ' + crmLine(d));
      notes(d);
    },
    homework: async function(ctx){
      log('Homework…');
      var d = await call(FN, { action:'homework', client_id:ctx.id, link:ctx.link, overwrite:ctx.overwrite });
      replaceLast('<b>Homework:</b> ' + plural(d.assignments || 0, 'assignment') + ' and ' + plural(d.todos || 0, 'to-do') + ' — ' + counts(d) + '.');
      notes(d);
    },
    goals: async function(ctx){
      log('Goals…');
      var d = await call(FN, { action:'goals', client_id:ctx.id, link:ctx.link, overwrite:ctx.overwrite });
      replaceLast('<b>Goals:</b> ' + counts(d) + '.');
      notes(d);
    },
    precall: async function(ctx){
      log('Pre-call forms…');
      var t = { created:0, updated:0, unchanged:0, errors:[] }, cursor = null, page = 0;
      do {
        page++;
        var d = await call('notion-checkins', { action:'pull', source:'precall', client_id:ctx.id, cursor:cursor });
        t.created += d.created || 0; t.updated += d.updated || 0; t.unchanged += d.unchanged || 0;
        (d.errors || []).forEach(function(e){ if (t.errors.indexOf(e) < 0) t.errors.push(e); });
        cursor = d.next_cursor;
        if (cursor) replaceLast('Pre-call forms… page ' + (page + 1));
      } while (cursor);
      replaceLast('<b>Pre-call forms:</b> ' + counts(t) + '.');
      logList(t.errors.slice(0, 6).map(esc), 'is-error');
    },
    uploads: async function(ctx){
      log('Matching homework uploads to assignments…');
      var d = await call(FN, { action:'uploads', client_id:ctx.id });
      replaceLast('<b>Homework uploads:</b> ' + plural(d.attached || 0, 'upload') + ' attached to assignments'
        + (d.unmatched && d.unmatched.length ? ', ' + d.unmatched.length + ' didn’t match one:' : '.'));
      logList((d.unmatched || []).map(function(u){
        return esc(u.name) + (u.submitted_at ? ' <span class="is-note">(' + esc(new Date(u.submitted_at).toLocaleDateString()) + ')</span>' : '');
      }));
      notes(d);
    },
    cookbook: async function(ctx){
      log('Cook Book…');
      var d = await call(FN, { action:'cookbook', client_id:ctx.id, link:ctx.link });
      // The Body page shows the Cook Book as cards (client_cookbooks.sections):
      // clear them so the freshly imported page is read into cards again.
      if (d.created || d.updated) { try { await sb.from('client_cookbooks').update({ sections:null }).eq('client_id', ctx.id); } catch (e) {} }
      replaceLast('<b>Cook Book:</b> ' + (d.created || d.updated ? 'copied to the Body page (' + plural(d.blocks || 0, 'block') + ').' : 'not imported.'));
      notes(d);
    },
    lists: async function(ctx){
      log('Grocery List &amp; Life charts…');
      var d = await call(FN, { action:'lists', client_id:ctx.id, link:ctx.link, overwrite:ctx.overwrite });
      var names = { grocery:'Grocery List', circle:'Circle of Influence', companion:'Companion Chart', homes:'Home Sweet Home', peace:'Prospecting Peace' };
      var bits = Object.keys(names).filter(function(k){ return d.lists && d.lists[k] != null; }).map(function(k){ return names[k] + ' (' + d.lists[k] + ')'; });
      replaceLast('<b>Grocery List &amp; Life charts:</b> ' + (bits.length ? bits.join(', ') + ' — ' + (d.created || 0) + ' new, ' + (d.updated || 0) + ' updated.' : 'none found on their dashboard.'));
      notes(d);
    },
    onboarding: async function(ctx){
      log('Onboarding form…');
      var d = await call(FN, { action:'onboarding', client_id:ctx.id, link:ctx.link, overwrite:ctx.overwrite });
      replaceLast('<b>Onboarding form:</b> ' + onbLine(d));
      notes(d);
    },
    cover: async function(ctx){
      log('Cover photo…');
      var d = await call(FN, { action:'cover', client_id:ctx.id, link:ctx.link, overwrite:ctx.overwrite });
      replaceLast('<b>Cover photo:</b> ' + (d.created || d.updated ? 'now the banner on their dashboard.' : (d.unchanged ? 'kept their current banner.' : 'not imported.')));
      notes(d);
    }
  };
  function crmLine(d){
    var f = d.fields || {}, bits = [];
    if (f.start && f.end) bits.push(esc(f.start) + ' → ' + esc(f.end) + (f.weeks ? ' (' + plural(f.weeks, 'week') + ')' : ''));
    if (f.status) bits.push(esc(f.status));
    if (f.email) bits.push(esc(f.email));
    if (f.time_zone) bits.push(esc(f.time_zone));
    var what = d.changed && d.changed.length ? d.changed.join(', ') + ' saved' : 'already up to date';
    return (bits.length ? bits.join(' · ') + ' — ' : '') + what + '.';
  }

  function onbLine(d){
    if (d.created || d.updated) return 'copied from their <a href="' + esc(d.audit_url) + '" target="_blank" rel="noopener">Onboarding Audit</a> — they won’t be asked to fill it in again.';
    if (d.unchanged) return 'already up to date.';
    return 'no Onboarding Audit found.';
  }

  // Pre-calls before uploads: uploads are matched from the imported forms.
  var ORDER = ['crm', 'onboarding', 'homework', 'goals', 'precall', 'uploads', 'cookbook', 'lists', 'cover'];

  // ─── the import window ──────────────────────────────────────────────────
  // One window for everything: tick what to import, then tick who it's for —
  // one person, a handful, or whole groups (current / offboarded / people in
  // Notion who aren't on the portal yet). Picking someone who isn't on the
  // portal adds them to the roster first — no email goes out until you
  // invite them.
  //
  // Imports run in the background: close the window and keep using the
  // portal (switch clients, open tabs); a pill in the corner shows progress
  // and reopens the log. The queue is saved on this device after every
  // client, so a reload or closed tab can pick up where it left off.
  var NOTION = 'notion:';
  var QUEUE_KEY = 'ccNotionImportQueue.v1';
  var notionRows = null;   // crm_list result, once loaded
  var listLoading = null;
  var picked = {};         // value → true  (portal id, or "notion:<page id>")
  var stopAsked = false;
  var progress = { done: 0, total: 0, name: '' };
  var finished = null;     // { ok, problems } after a run, until dismissed

  function lsGet(){ try { return JSON.parse(localStorage.getItem(QUEUE_KEY) || 'null'); } catch (e) { return null; } }
  function lsSet(v){ try { if (v) localStorage.setItem(QUEUE_KEY, JSON.stringify(v)); else localStorage.removeItem(QUEUE_KEY); } catch (e) {} }

  function stepBoxes(){ return Array.prototype.slice.call(document.querySelectorAll('[data-ni-step]')); }
  // "Select all" until every step is ticked, then "Deselect all".
  function syncToggle(){
    var all = stepBoxes().every(function(el){ return el.checked; });
    $('cpNiToggleAll').textContent = all ? 'Deselect all' : 'Select all';
  }
  function toggleAll(){
    if (running) return;
    var boxes = stepBoxes();
    var check = !boxes.every(function(el){ return el.checked; });
    boxes.forEach(function(el){ el.checked = check; });
    syncToggle();
  }

  // The roster, plus the client being viewed if the roster hasn't loaded them.
  function clientList(){
    var list = ((hooks.clients && hooks.clients()) || []).slice();
    var c = hooks.client && hooks.client();
    if (c && !list.some(function(x){ return x.id === c.id; })) list.unshift(c);
    return list;
  }

  // Notion-only people: in the CRM, not matched to anyone on the portal.
  function newFromNotion(){
    var onPortal = {};
    clientList().forEach(function(c){ onPortal[c.id] = true; });
    return (notionRows || []).filter(function(r){ return !r.portal_id || !onPortal[r.portal_id]; });
  }

  // Graduated / Terminated count as offboarded (the same clients the roster
  // folds to the bottom); everyone else is current. A portal client with no
  // status yet falls back to their Notion CRM status.
  function isOffboarded(status){ return status === 'Graduated' || status === 'Terminated'; }
  function byName(a, b){ return a.name.localeCompare(b.name, undefined, { sensitivity:'base' }); }

  // Everyone who can be picked, in three groups.
  function people(){
    var notionStatus = {};
    (notionRows || []).forEach(function(r){ if (r.portal_id && r.status) notionStatus[r.portal_id] = r.status; });
    var portal = clientList().map(function(c){
      var name = c.name || 'Unnamed client';
      return { value: c.id, name: name, grp: isOffboarded(c.status || notionStatus[c.id] || '') ? 'off' : 'cur', target: { id: c.id, name: name } };
    });
    var fresh = newFromNotion().map(function(r){
      return { value: NOTION + r.page_id, name: r.name || 'Unnamed', grp: 'new', tag: r.notion_status || r.status || '',
        target: { notion: r.page_id, name: r.name || 'Unnamed', email: r.email || '' } };
    });
    return portal.concat(fresh);
  }
  var GROUPS = [
    { key: 'cur', label: 'Current clients' },
    { key: 'off', label: 'Offboarded clients' },
    { key: 'new', label: 'In Notion, not on the portal yet' }
  ];

  function renderPick(){
    var q = $('cpNiSearch').value.trim().toLowerCase();
    var all = people();
    var h = '';
    GROUPS.forEach(function(g){
      var rows = all.filter(function(p){ return p.grp === g.key; }).sort(byName);
      if (!rows.length) return;
      var shown = q ? rows.filter(function(p){ return p.name.toLowerCase().indexOf(q) >= 0; }) : rows;
      if (!shown.length) return;
      var allOn = shown.every(function(p){ return picked[p.value]; });
      h += '<div class="cp-ni-grp"><span>' + esc(g.label) + ' (' + rows.length + ')</span>'
        + '<button type="button" data-ni-grp="' + g.key + '"' + (running ? ' disabled' : '') + '>' + (allOn ? 'Clear' : 'Select ' + (q ? 'matches' : 'all')) + '</button></div>';
      h += shown.map(function(p){
        return '<label class="cp-ni-person"><input type="checkbox" data-ni-who="' + esc(p.value) + '"' + (picked[p.value] ? ' checked' : '') + (running ? ' disabled' : '') + ' />'
          + '<span>' + esc(p.name) + '</span>'
          + (g.key === 'new' ? '<small class="is-new">new' + (p.target.email ? '' : ' · no email') + '</small>' : '') + '</label>';
      }).join('');
    });
    if (!h) h = '<p class="cp-ni-empty">' + (q ? 'No one matches “' + esc(q) + '”.' : 'No clients yet.') + '</p>';
    $('cpNiPick').innerHTML = h;

    var note = $('cpNiListNote');
    if (notionRows === null) { note.hidden = !listLoading; note.textContent = 'Loading your Notion clients…'; }
    else if (notionRows === false) { note.hidden = false; note.textContent = 'Couldn’t load the Notion client list, so only people already on the portal are shown.'; }
    else {
      var fresh = all.filter(function(p){ return p.grp === 'new'; }).length;
      note.hidden = false;
      note.textContent = fresh ? plural(fresh, 'person', 'people') + ' in Notion aren’t on the portal yet — tick them to bring them over (no email is sent).' : 'Everyone in your Notion CRM is already on the portal.';
    }
  }

  function selection(){
    return people().filter(function(p){ return picked[p.value]; });
  }

  function syncWho(){
    var sel = selection();
    var n = sel.length;
    var fresh = sel.filter(function(p){ return p.grp === 'new'; });
    $('cpNiCount').textContent = n ? plural(n, 'client') + ' selected' : '';
    // One new person with no email in Notion: ask for it here.
    var one = n === 1 && fresh.length === 1 ? fresh[0] : null;
    $('cpNiEmailField').hidden = !one || !!one.target.email;
    if (one && $('cpNiEmail').dataset.for !== one.value) { $('cpNiEmail').value = ''; $('cpNiEmail').dataset.for = one.value; }
    $('cpNiTitle').textContent = n === 1 ? 'Import ' + sel[0].name + ' from Notion' : 'Import from Notion';
    $('cpNiSub').textContent = !n
      ? 'Tick one client or many. Imports run in the background — close this window and keep working; the corner pill shows progress.'
      : n === 1
        ? (fresh.length ? 'Adds them to your roster (no email is sent) and copies what you tick below from Notion.' : 'Copies what you tick below from their Notion dashboard into this portal. Safe to run again — nothing is duplicated.')
        : 'Runs what you tick below for ' + plural(n, 'client') + ', one at a time, in the background. Safe to run again — nothing is duplicated.'
          + (fresh.length ? ' ' + plural(fresh.length, 'new person', 'new people') + ' will be added to your roster first (no emails sent).' : '');
    if (!running) {
      $('cpNiRun').textContent = !n ? 'Import' : n === 1 ? (fresh.length ? 'Add & import' : 'Import') : 'Import ' + n + ' clients';
      $('cpNiRun').disabled = !n;
    }
  }

  function loadNotionList(){
    if (listLoading) return listLoading;
    notionRows = null;
    listLoading = call(FN, { action:'crm_list' })
      .then(function(d){ notionRows = d.clients || []; })
      .catch(function(e){ notionRows = false; log(esc(e.message), 'is-error'); })
      .then(function(){ listLoading = null; renderPick(); syncWho(); });
    renderPick();
    return listLoading;
  }

  function open(forClient){
    if (!running) {
      var cur = forClient && hooks.client && hooks.client();
      if (!finished) { lines = []; paint(); }
      picked = {};
      if (cur) picked[cur.id] = true;
      $('cpNiSearch').value = '';
      $('cpNiEmail').value = ''; delete $('cpNiEmail').dataset.for;
      $('cpNiOverwrite').checked = false;
      if (notionRows === null || notionRows === false) loadNotionList();
      syncToggle();
    }
    renderPick();
    syncWho();
    $('cpNiOverlay').hidden = false;
    document.body.style.overflow = 'hidden';
    paintPill();
  }

  // Closing while an import runs just hides the window; it keeps going.
  function close(){
    $('cpNiOverlay').hidden = true;
    document.body.style.overflow = '';
    if (!running && finished && !finished.problems.length) finished = null;
    paintPill();
  }

  function lock(on){
    running = on;
    stepBoxes().forEach(function(el){ el.disabled = on; });
    $('cpNiOverwrite').disabled = on;
    $('cpNiEmail').disabled = on;
    $('cpNiSearch').disabled = on;
    $('cpNiRun').disabled = on;
    $('cpNiStop').hidden = !on;
    $('cpNiStop').disabled = false;
    $('cpNiStop').textContent = 'Stop after this client';
    $('cpNiCloseBtn').textContent = on ? 'Hide — keep importing' : 'Close';
    if (on) $('cpNiRun').textContent = 'Importing…';
    renderPick();
  }

  // ─── progress pill (bottom-left, over every page view) ────────────────
  var pill = null;
  function ensurePill(){
    if (pill) return pill;
    pill = document.createElement('div');
    pill.className = 'cp-ni-pill';
    pill.setAttribute('role', 'status');
    pill.hidden = true;
    document.body.appendChild(pill);
    pill.addEventListener('click', function(e){
      var b = e.target.closest('[data-ni-pill]'); if (!b) return;
      var act = b.getAttribute('data-ni-pill');
      if (act === 'open') open(false);
      else if (act === 'resume') resume();
      else if (act === 'dismiss') { finished = null; if (!running) lsSet(null); paintPill(); }
    });
    return pill;
  }
  function paintPill(){
    ensurePill();
    var showing = !$('cpNiOverlay').hidden;
    var saved = !running && lsGet();
    if (running && !showing) {
      var pct = progress.total ? Math.round(progress.done / progress.total * 100) : 0;
      pill.innerHTML = '<span class="cp-ni-pill-text">Importing ' + (progress.total > 1 ? (progress.done + 1) + ' of ' + progress.total + ' · ' : '') + esc(progress.name) + '…</span>'
        + '<span class="cp-ni-pill-bar" aria-hidden="true"><i style="width:' + pct + '%"></i></span>'
        + '<button type="button" data-ni-pill="open">View</button>';
      pill.hidden = false;
    } else if (finished && !showing) {
      pill.innerHTML = '<span class="cp-ni-pill-text">' + (finished.problems.length ? 'Import finished with ' + plural(finished.problems.length, 'problem') : 'Import done · ' + plural(finished.ok, 'client')) + '</span>'
        + '<button type="button" data-ni-pill="open">View log</button><button type="button" class="cp-ni-pill-x" data-ni-pill="dismiss" aria-label="Dismiss">×</button>';
      pill.hidden = false;
    } else if (saved && saved.queue && saved.queue.length && !showing) {
      pill.innerHTML = '<span class="cp-ni-pill-text">Notion import paused · ' + plural(saved.queue.length, 'client') + ' left</span>'
        + '<button type="button" data-ni-pill="resume">Resume</button><button type="button" class="cp-ni-pill-x" data-ni-pill="dismiss" aria-label="Forget this import">×</button>';
      pill.hidden = false;
    } else {
      pill.hidden = true;
    }
  }

  // Leaving the page stops the import (it runs in this tab); warn first.
  window.addEventListener('beforeunload', function(e){
    if (!running) return;
    e.preventDefault();
    e.returnValue = 'A Notion import is still running. Leaving pauses it — you can resume later.';
    return e.returnValue;
  });

  async function importClient(c, steps, overwrite){
    var ctx = { id:c.id, name:c.name || 'this client', overwrite:overwrite, link:null };
    var failed = false;
    try {
      await STEPS.link(ctx);
      for (var i = 0; i < steps.length; i++) {
        try { await STEPS[steps[i]](ctx); }
        catch (e) { replaceLast('<b>' + esc(steps[i]) + ':</b> ' + esc(e.message), 'is-error'); failed = true; }
      }
    } catch (e) {
      replaceLast(esc(e.message), 'is-error'); failed = true;
    }
    return !failed;
  }

  // A Notion-only person: make their portal account (no email sent).
  async function addFromNotion(t){
    log('Adding ' + esc(t.name) + ' to the portal…');
    var made = await call(FN, { action:'create', crm_page_id:t.notion, email:t.email || '' });
    replaceLast('<b>' + esc(made.name || t.name) + ':</b> ' + (made.created ? 'added to your roster (not invited yet).' : 'already on the portal — importing into their account.'));
    (notionRows || []).forEach(function(r){ if (r.page_id === t.notion) r.portal_id = made.client_id; });
    return { id: made.client_id, name: made.name || t.name, login: made.email, created: made.created };
  }

  function run(){
    if (running) return;
    var steps = ORDER.filter(function(k){ var el = document.querySelector('[data-ni-step="' + k + '"]'); return el && el.checked; });
    lines = []; paint(); finished = null;
    if (!steps.length) { log('Pick at least one thing to import.', 'is-error'); return; }
    var sel = selection();
    if (!sel.length) { log('Tick who to import.', 'is-error'); return; }
    var queue = sel.map(function(p){
      var t = Object.assign({}, p.target);
      if (t.notion && !t.email && sel.length === 1) t.email = $('cpNiEmail').value.trim();
      return t;
    });
    var job = { queue: queue, steps: steps, overwrite: $('cpNiOverwrite').checked, total: queue.length, ok: 0, problems: [], invites: [] };
    lsSet(job);
    process(job);
  }

  function resume(){
    if (running) return;
    var job = lsGet();
    if (!job || !job.queue || !job.queue.length) { lsSet(null); paintPill(); return; }
    lines = []; paint(); finished = null;
    log('Resuming: ' + plural(job.queue.length, 'client') + ' left of ' + job.total + '.');
    process(job);
  }

  async function process(job){
    lock(true);
    stopAsked = false;
    var many = job.total > 1;
    try {
      while (job.queue.length) {
        if (stopAsked) { log('<b>Stopped.</b> ' + plural(job.queue.length, 'client') + ' left — resume from the corner pill whenever you like.'); break; }
        var t = job.queue[0];
        var idx = job.total - job.queue.length;
        progress = { done: idx, total: job.total, name: t.name || 'Unnamed client' };
        paintPill();
        if (many) log('<b>— ' + esc(t.name || 'Unnamed client') + ' (' + (idx + 1) + ' of ' + job.total + ') —</b>');
        var c = t, ok = true;
        if (t.notion) {
          try {
            var added = await addFromNotion(t);
            c = { id: added.id, name: added.name };
            if (added.created && added.login) job.invites.push({ email: added.login, name: added.name });
          } catch (e) {
            replaceLast(esc(t.name) + ': ' + esc(e.message), 'is-error');
            ok = false; c = null;
            if (!many && /no email/i.test(e.message)) { $('cpNiEmailField').hidden = false; $('cpNiEmail').focus(); }
          }
        }
        if (c && !(await importClient(c, job.steps, job.overwrite))) ok = false;
        if (ok) job.ok++; else job.problems.push(t.name || 'Unnamed client');
        job.queue.shift();
        lsSet(job.queue.length ? job : null);
        // Refresh whatever the coach is looking at, if it's this client.
        var cur = hooks.client && hooks.client();
        if (c && cur && cur.id === c.id && hooks.done) { try { await hooks.done(c.id); } catch (e) {} }
        if (c && t.notion && hooks.rosterDone) { try { await hooks.rosterDone(); } catch (e) {} }
      }
      if (!job.queue.length) {
        lsSet(null);
        if (many) log('<b>Done: ' + plural(job.ok, 'client') + ' imported cleanly.</b>');
        if (job.problems.length) log((many ? 'Had problems (see above): ' + esc(job.problems.join(', ')) + '.' : 'Finished with problems — see above.'), 'is-error');
        else if (!many) log('Done.');
      }
      job.invites.forEach(function(inv){
        if (!hooks.invite) return;
        lines.push('<button type="button" class="cp-ni-invite" data-ni-invite="' + esc(inv.email) + '">Send ' + esc(String(inv.name || '').split(' ')[0] || 'them') + ' their portal invite</button>');
      });
      paint();
      finished = { ok: job.ok, problems: job.problems };
    } finally {
      lock(false);
      try { if (hooks.rosterDone) await hooks.rosterDone(); } catch (e) { /* best effort */ }
      picked = {};
      renderPick(); syncWho();
      $('cpNiRun').textContent = 'Import again';
      paintPill();
    }
  }

  async function sendInvite(btn){
    if (btn.disabled) return;
    btn.disabled = true; btn.textContent = 'Sending…';
    var res = await hooks.invite(btn.getAttribute('data-ni-invite'));
    if (!res || !res.ok) { btn.disabled = false; btn.textContent = 'Retry invite'; log(esc((res && res.error) || 'Could not send the invite.'), 'is-error'); return; }
    var email = btn.getAttribute('data-ni-invite');
    // Swap the button for the result so it stays put when the log repaints.
    lines = lines.map(function(l){ return l.indexOf('data-ni-invite="' + esc(email) + '"') >= 0 ? '<p><b>Invite sent.</b> ' + esc(res.message || '') + '</p>' : l; });
    paint();
    if (hooks.rosterDone) hooks.rosterDone();
  }

  window.NotionClientImport = {
    start: function(client, h){
      sb = client; hooks = h || {};
      $('cpNotionImportBtn').addEventListener('click', function(){ open(true); });
      $('cpNiRosterBtn').addEventListener('click', function(){ open(false); });
      $('cpNiRun').addEventListener('click', run);
      $('cpNiStop').addEventListener('click', function(){ stopAsked = true; this.disabled = true; this.textContent = 'Stopping…'; });
      $('cpNiSearch').addEventListener('input', renderPick);
      $('cpNiPick').addEventListener('change', function(e){
        var b = e.target.closest('[data-ni-who]'); if (!b || running) return;
        var v = b.getAttribute('data-ni-who');
        if (b.checked) picked[v] = true; else delete picked[v];
        renderPick(); syncWho();
      });
      $('cpNiPick').addEventListener('click', function(e){
        var g = e.target.closest('[data-ni-grp]'); if (!g || running) return;
        var q = $('cpNiSearch').value.trim().toLowerCase();
        var rows = people().filter(function(p){ return p.grp === g.getAttribute('data-ni-grp') && (!q || p.name.toLowerCase().indexOf(q) >= 0); });
        var allOn = rows.every(function(p){ return picked[p.value]; });
        rows.forEach(function(p){ if (allOn) delete picked[p.value]; else picked[p.value] = true; });
        renderPick(); syncWho();
      });
      $('cpNiToggleAll').addEventListener('click', toggleAll);
      $('cpNiLog').addEventListener('click', function(e){ var b = e.target.closest('[data-ni-invite]'); if (b) sendInvite(b); });
      stepBoxes().forEach(function(el){ el.addEventListener('change', syncToggle); });
      document.querySelectorAll('[data-ni-close]').forEach(function(el){ el.addEventListener('click', close); });
      document.addEventListener('keydown', function(e){ if (e.key === 'Escape' && !$('cpNiOverlay').hidden) close(); });
      paintPill();  // an import paused by a reload offers to resume
    }
  };
})();
