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
//   cover     the cover photo on their Notion dashboard → their portal banner
// Steps run through supabase/functions/notion-client-import, except precall,
// which reuses supabase/functions/notion-checkins with a client_id filter.
// Re-running is safe: everything is keyed on its Notion page.
//
// The same window opens from the roster: tick the steps, then pick one client
// — someone already on the portal, or someone in the Notion CRM who isn't
// yet (they're added to the roster first, with no email sent, and the log
// then offers to send their invite) — or "All clients" for everyone.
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
      replaceLast('<b>Cook Book:</b> ' + (d.created || d.updated ? 'copied to the Body page (' + plural(d.blocks || 0, 'block') + ').' : 'not imported.'));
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
  var ORDER = ['crm', 'onboarding', 'homework', 'goals', 'precall', 'uploads', 'cookbook', 'cover'];

  // ─── the import window ──────────────────────────────────────────────────
  // One window for everything: tick what to import, then pick who it's for.
  // From the roster the list has everyone on the portal, plus everyone in
  // the Notion CRM who isn't on the portal yet (picking one of those adds
  // them to the roster first — no email goes out until you invite them),
  // plus "All clients" for a full re-sync. Opened from a client's dashboard
  // it starts on that client.
  var ALL = '__all';
  var NOTION = 'notion:';
  var notionRows = null;   // crm_list result, once loaded
  var listLoading = null;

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

  function targets(){
    var v = $('cpNiClient').value, list = clientList();
    if (v === ALL) return list;
    return list.filter(function(c){ return c.id === v; });
  }

  function notionPick(){
    var v = $('cpNiClient').value;
    if (v.indexOf(NOTION) !== 0 || !notionRows) return null;
    var id = v.slice(NOTION.length);
    return notionRows.filter(function(r){ return r.page_id === id; })[0] || null;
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

  function fillSelect(keep){
    var list = clientList(), sel = $('cpNiClient');
    var fresh = newFromNotion();
    var notionStatus = {};
    (notionRows || []).forEach(function(r){ if (r.portal_id && r.status) notionStatus[r.portal_id] = r.status; });
    var rows = list.map(function(c){
      var name = c.name || 'Unnamed client';
      return { name: name, off: isOffboarded(c.status || notionStatus[c.id] || ''),
        html: '<option value="' + esc(c.id) + '">' + esc(name) + '</option>' };
    }).concat(fresh.map(function(r){
      return { name: r.name, off: isOffboarded(r.status),
        html: '<option value="' + NOTION + esc(r.page_id) + '">' + esc(r.name) + ' · not on the portal yet' + (r.notion_status ? ' · ' + esc(r.notion_status) : '') + '</option>' };
    }));
    var current = rows.filter(function(r){ return !r.off; }).sort(byName);
    var gone = rows.filter(function(r){ return r.off; }).sort(byName);
    var h = '<option value="">Choose a client…</option>';
    if (current.length) h += '<optgroup label="Current clients (' + current.length + ')">' + current.map(function(r){ return r.html; }).join('') + '</optgroup>';
    if (gone.length) h += '<optgroup label="Offboarded clients (' + gone.length + ')">' + gone.map(function(r){ return r.html; }).join('') + '</optgroup>';
    if (list.length) h += '<optgroup label="Everyone"><option value="' + ALL + '">All clients on the portal (' + list.length + ')</option></optgroup>';
    sel.innerHTML = h;
    sel.value = keep && sel.querySelector('option[value="' + keep.replace(/"/g, '') + '"]') ? keep : '';
    var note = $('cpNiListNote');
    if (notionRows === null) { note.hidden = !listLoading; note.textContent = 'Loading your Notion clients…'; }
    else if (notionRows === false) { note.hidden = false; note.textContent = 'Couldn’t load the Notion client list, so only people already on the portal are shown.'; }
    else { note.hidden = false; note.textContent = fresh.length ? plural(fresh.length, 'person', 'people') + ' in Notion aren’t on the portal yet — pick one to bring them over.' : 'Everyone in your Notion CRM is already on the portal.'; }
  }

  function loadNotionList(){
    if (listLoading) return listLoading;
    notionRows = null;
    listLoading = call(FN, { action:'crm_list' })
      .then(function(d){ notionRows = d.clients || []; })
      .catch(function(e){ notionRows = false; log(esc(e.message), 'is-error'); })
      .then(function(){ listLoading = null; if (!running) { fillSelect($('cpNiClient').value); syncWho(); } });
    return listLoading;
  }

  function syncWho(){
    var v = $('cpNiClient').value;
    var all = v === ALL, nr = notionPick();
    var n = clientList().length;
    var label = (($('cpNiClient').selectedOptions[0] || {}).textContent || '').split(' · ')[0];
    $('cpNiEmailField').hidden = !nr;
    if (nr && $('cpNiEmail').dataset.for !== nr.page_id) { $('cpNiEmail').value = nr.email || ''; }
    if (nr) $('cpNiEmail').dataset.for = nr.page_id;
    $('cpNiTitle').textContent = !v ? 'Import a client from Notion' : all ? 'Import from Notion' : 'Import ' + label + ' from Notion';
    $('cpNiSub').textContent = !v
      ? 'Pick one person. Someone who isn’t on the portal yet is added to your roster with everything you tick below — then invite them when you’re ready.'
      : all
        ? 'Runs what you tick below for every client on the roster (' + plural(n, 'client') + '), one at a time. Safe to run again — nothing is duplicated.'
        : nr
          ? 'Adds ' + label + ' to your roster (no email is sent) and copies what you tick below from Notion. You can invite them afterwards.'
          : 'Copies what you tick below from their Notion dashboard into this portal. Safe to run again — nothing is duplicated.';
    if (!running) {
      $('cpNiRun').textContent = all ? 'Import for all clients' : nr ? 'Add & import' : 'Import';
      $('cpNiRun').disabled = !v;
    }
  }

  function open(forClient){
    var cur = forClient && hooks.client && hooks.client();
    lines = []; paint();
    if (!cur) loadNotionList();
    fillSelect(cur ? cur.id : '');
    $('cpNiEmail').value = ''; delete $('cpNiEmail').dataset.for;
    $('cpNiOverwrite').checked = false;
    syncToggle();
    syncWho();
    $('cpNiOverlay').hidden = false;
    document.body.style.overflow = 'hidden';
  }

  function close(){
    if (running) return;
    $('cpNiOverlay').hidden = true;
    document.body.style.overflow = '';
  }

  function lock(on){
    running = on;
    $('cpNiClient').disabled = on;
    stepBoxes().forEach(function(el){ el.disabled = on; });
    $('cpNiOverwrite').disabled = on;
    $('cpNiEmail').disabled = on;
    $('cpNiRun').disabled = on;
    if (on) $('cpNiRun').textContent = 'Importing…';
  }

  async function importClient(c, picked, overwrite){
    var ctx = { id:c.id, name:c.name || 'this client', overwrite:overwrite, link:null };
    var failed = false;
    try {
      await STEPS.link(ctx);
      for (var i = 0; i < picked.length; i++) {
        try { await STEPS[picked[i]](ctx); }
        catch (e) { replaceLast('<b>' + esc(picked[i]) + ':</b> ' + esc(e.message), 'is-error'); failed = true; }
      }
    } catch (e) {
      replaceLast(esc(e.message), 'is-error'); failed = true;
    }
    return !failed;
  }

  async function run(){
    if (running) return;
    var picked = ORDER.filter(function(k){ var el = document.querySelector('[data-ni-step="' + k + '"]'); return el && el.checked; });
    lines = []; paint();
    if (!picked.length) { log('Pick at least one thing to import.', 'is-error'); return; }
    var all = $('cpNiClient').value === ALL;
    var nr = notionPick();
    var list = nr ? [] : targets();
    if (!nr && !list.length) { log('Pick who to import.', 'is-error'); return; }
    var overwrite = $('cpNiOverwrite').checked;
    var added = null;
    lock(true);
    var clean = 0, problems = [];
    try {
      if (nr) {
        log('Adding ' + esc(nr.name) + ' to the portal…');
        try {
          var made = await call(FN, { action:'create', crm_page_id:nr.page_id, email:$('cpNiEmail').value.trim() });
          added = { id:made.client_id, name:made.name || nr.name, login:made.email, created:made.created };
          nr.portal_id = made.client_id;
          replaceLast('<b>' + esc(added.name) + ':</b> ' + (made.created ? 'added to your roster (not invited yet).' : 'already on the portal — importing into their account.'));
          list = [{ id:added.id, name:added.name }];
        } catch (e) {
          replaceLast(esc(e.message), 'is-error');
          if (/no email/i.test(e.message)) { $('cpNiEmailField').hidden = false; $('cpNiEmail').focus(); }
          return;
        }
      }
      for (var i = 0; i < list.length; i++) {
        if (all) log('<b>— ' + esc(list[i].name || 'Unnamed client') + ' (' + (i + 1) + ' of ' + list.length + ') —</b>');
        if (await importClient(list[i], picked, overwrite)) clean++; else problems.push(list[i].name || 'Unnamed client');
      }
      if (all) {
        log('<b>Done: ' + plural(clean, 'client') + ' imported cleanly.</b>');
        if (problems.length) log('Had problems (see above): ' + esc(problems.join(', ')) + '.', 'is-error');
      } else {
        log(problems.length ? 'Finished with problems — see above.' : 'Done.', problems.length ? 'is-error' : '');
      }
      if (added && added.created && added.login && hooks.invite) {
        lines.push('<button type="button" class="cp-ni-invite" data-ni-invite="' + esc(added.login) + '">Send ' + esc(added.name.split(' ')[0] || 'them') + ' their portal invite</button>');
        paint();
      }
    } finally {
      lock(false);
      var cur = hooks.client && hooks.client();
      try {
        if (cur && hooks.done && list.some(function(c){ return c.id === cur.id; })) await hooks.done(cur.id);
        if (hooks.rosterDone) await hooks.rosterDone();
      } catch (e) { /* reload is best-effort */ }
      // They're on the roster now: select them, so "Import again" is a normal import.
      if (added) { fillSelect(added.id); syncWho(); }
      $('cpNiRun').textContent = 'Import again';
    }
  }

  async function sendInvite(btn){
    if (btn.disabled) return;
    btn.disabled = true; btn.textContent = 'Sending…';
    var res = await hooks.invite(btn.getAttribute('data-ni-invite'));
    if (!res || !res.ok) { btn.disabled = false; btn.textContent = 'Retry invite'; log(esc((res && res.error) || 'Could not send the invite.'), 'is-error'); return; }
    // Swap the button for the result so it stays put when the log repaints.
    lines = lines.map(function(l){ return l.indexOf('data-ni-invite') >= 0 ? '<p><b>Invite sent.</b> ' + esc(res.message || '') + '</p>' : l; });
    paint();
    if (hooks.rosterDone) hooks.rosterDone();
  }

  window.NotionClientImport = {
    start: function(client, h){
      sb = client; hooks = h || {};
      $('cpNotionImportBtn').addEventListener('click', function(){ open(true); });
      $('cpNiRosterBtn').addEventListener('click', function(){ open(false); });
      $('cpNiRun').addEventListener('click', run);
      $('cpNiClient').addEventListener('change', function(){ lines = []; paint(); syncWho(); });
      $('cpNiToggleAll').addEventListener('click', toggleAll);
      $('cpNiLog').addEventListener('click', function(e){ var b = e.target.closest('[data-ni-invite]'); if (b) sendInvite(b); });
      stepBoxes().forEach(function(el){ el.addEventListener('change', syncToggle); });
      document.querySelectorAll('[data-ni-close]').forEach(function(el){ el.addEventListener('click', close); });
      document.addEventListener('keydown', function(e){ if (e.key === 'Escape' && !$('cpNiOverlay').hidden) close(); });
    }
  };
})();
