// Check-in Master Database → Assignments strip (one per client row).
//
// Shows a client's weekly assignment track for a core — B.1, B.2, B.3 … from
// the Assignment Library (public.assignment_library, scripts/assignment_library.sql)
// — as pills coloured by what the client has done with each one, and lets the
// coach assign one with two clicks. Assigning copies the template into
// client_assignments exactly like the Assignment Library's Assign button
// (assignment-library/library.js → plannedRows), so it shows up on the
// client's To Do's tab the same way.
//
// "Expected" assignments are library items tagged "Expected" (set the tag in
// the Assignment Library editor). They're starred, and once the client is
// past that week without it done, the pill turns orange.
//
// "Not needed": the coach can waive a required item for one client (they
// already have it, e.g. their Ideal Gem). Waived items are greyed out, drop
// out of the "expected done" count and never show as behind. Stored in
// public.client_assignment_waivers (scripts/client_assignment_waivers.sql).
//
// A client's homework counts as a library item when it has that library_id,
// or (older / Notion-imported homework) when its title starts with the code,
// e.g. "B.2 · Protein anchor" or "B2 Protein anchor".
(function () {
  var CORES = [
    { key:'body', label:'Body', letter:'B' }, { key:'mind', label:'Mind', letter:'M' },
    { key:'art', label:'Art', letter:'A' }, { key:'soul', label:'Soul', letter:'S' },
    { key:'career', label:'Career', letter:'C' }, { key:'life', label:'Life', letter:'L' },
    // Library items with no core (G.1, G.2 …).
    { key:'general', label:'General', letter:'G' }
  ];
  var CORE_BY_KEY = {}; CORES.forEach(function(c){ CORE_BY_KEY[c.key] = c; });
  var LABELS = { assigned:'Assigned', in_progress:'In progress', submitted:'Submitted', review:'In review',
    needs_revision:'Needs revision', overdue:'Overdue', on_hold:'On hold', complete:'Complete' };
  var RANK = { complete:4, submitted:3, review:3, needs_revision:2, in_progress:2, overdue:2, assigned:1, on_hold:1 };
  var PICK_KEY = 'cn-assign-core-v1';
  var SECTIONS = ['article','relevance','outcome','instructions','implementation','alternative','examples'];
  var SECTION_LABEL = { article:'ARTICLE', relevance:'RELEVANCE', outcome:'OUTCOME', instructions:'TO DO', implementation:'IMPLEMENTATION', alternative:'ALTERNATIVE', examples:'EXAMPLES' };

  var sb = null, opts = {};
  var ready = false, error = '';
  var lib = [];          // active library items
  var hw = {};           // client_id -> [client_assignments rows]
  var waived = {};       // client_id -> { library_id: true }
  var waiversOn = false; // client_assignment_waivers exists
  var hasCover = false;
  var picks = (function(){ try { return JSON.parse(localStorage.getItem(PICK_KEY) || '{}') || {}; } catch (e) { return {}; } })();
  var sel = {};          // client_id -> selected library id (detail line open)
  var busy = {};         // client_id -> true while assigning

  function esc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){ return { '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]; }); }
  function isArticle(i){ return /^articles?$/i.test(String(i.category || '').trim()); }
  function isExtraCredit(i){ return /^extra[\s-]*credits?$/i.test(String(i.category || '').trim()); }
  function isOffTrack(i){ return isArticle(i) || isExtraCredit(i); }  // not part of the weekly track
  // Expected (★) = Required in the Assignment Library: the `required` column
  // when set, else every assignment except Articles / Extra Credit. Old
  // "Expected" / "Required" tags still count.
  function isExpected(i){
    if (i.required === true || i.required === false) return i.required;
    return !isOffTrack(i) || (i.tags || []).some(function(t){ return /^(expected|required)$/i.test(String(t).trim()); });
  }
  function codeOf(i){
    var c = CORE_BY_KEY[i.core_key], hasWeek = i.week != null && i.week !== '';
    var suf = isArticle(i) ? 'A' : isExtraCredit(i) ? 'EC' : '';
    if (!hasWeek && !suf) return '';
    return (c ? c.letter : 'G') + suf + (hasWeek ? '.' + i.week : '');
  }
  // "B.2 · Title" / "B2 Title" / "[B.2] Title" → "B.2"
  function titleCode(t){
    var m = String(t || '').trim().match(/^[\[(]?\s*([BMASCLG])\s*[.\-]?\s*(\d{1,2})(?![A-Za-z0-9])/i);
    return m ? m[1].toUpperCase() + '.' + Number(m[2]) : '';
  }
  function clientText(r){
    var withSections = SECTIONS.some(function(k){ return k !== 'instructions' && String(r[k] || '').trim(); });
    if (!withSections) return String(r.instructions || '').trim();
    return SECTIONS.filter(function(k){ return String(r[k] || '').trim(); })
      .map(function(k){ return SECTION_LABEL[k] + '\n' + String(r[k]).trim(); }).join('\n\n');
  }
  function dayKey(d){ return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0'); }
  function shortDate(k){ var p = String(k).slice(0, 10).split('-').map(Number); return new Date(p[0], p[1]-1, p[2]).toLocaleDateString(undefined, { month:'short', day:'numeric' }); }

  // The client's best row for a library item (complete beats open beats none).
  function rowFor(cid, item){
    var code = codeOf(item);
    var best = null;
    (hw[cid] || []).forEach(function(a){
      var hit = a.library_id ? a.library_id === item.id : (code && !isOffTrack(item) && titleCode(a.title) === code);
      if (!hit) return;
      if (!best || (RANK[a.status] || 0) > (RANK[best.status] || 0)) best = a;
    });
    return best;
  }

  function track(core){
    // Weekly items, plus anything explicitly Required (e.g. a required Article) or tagged so.
    var pinned = function(i){ return i.required === true || (i.required !== false && (i.tags || []).some(function(t){ return /^(expected|required)$/i.test(String(t).trim()); })); };
    return lib.filter(function(i){ return (i.core_key || 'general') === core && ((i.week != null && !isOffTrack(i)) || pinned(i)); })
      .sort(function(a, b){
        var wa = a.week == null ? 999 : a.week, wb = b.week == null ? 999 : b.week;
        return wa - wb || String(a.title).localeCompare(String(b.title));
      });
  }
  function coresWithTrack(){ return CORES.filter(function(c){ return track(c.key).length; }); }
  function coreFor(cid){
    var avail = coresWithTrack();
    if (!avail.length) return '';
    if (picks[cid] && avail.some(function(c){ return c.key === picks[cid]; })) return picks[cid];
    // The core they've done the most library homework in, else Body.
    var best = '', most = 0;
    avail.forEach(function(c){
      var n = track(c.key).filter(function(i){ return rowFor(cid, i); }).length;
      if (n > most) { most = n; best = c.key; }
    });
    return best || (avail.some(function(c){ return c.key === 'body'; }) ? 'body' : avail[0].key);
  }

  function isWaived(cid, item){ return !!(waived[cid] && waived[cid][item.id]); }

  function pillState(cid, item, wk){
    var r = rowFor(cid, item);
    var st = r ? (r.status === 'complete' ? 'done' : (r.status === 'submitted' || r.status === 'review') ? 'review' : 'open') : 'none';
    var off = isWaived(cid, item) && st !== 'done';
    if (off) st = 'waived';
    var behind = !off && isExpected(item) && st !== 'done' && st !== 'review' && wk && item.week != null && item.week < wk;
    return { row: r, st: st, behind: behind, waived: off };
  }

  function html(cid){
    var inner;
    if (!ready) inner = '<p class="cn-as-note">' + (error ? esc(error) : 'Loading assignments…') + '</p>';
    else {
      var core = coreFor(cid);
      if (!core) inner = '<p class="cn-as-note">No weekly assignments in the Assignment Library yet. Give library items a core and a week (B.1, B.2…) and they show up here.</p>';
      else inner = body(cid, core);
    }
    return '<div class="cn-as" data-assign="' + esc(cid) + '">' + inner + '</div>';
  }

  function body(cid, core){
    var wk = opts.programWeek ? opts.programWeek(cid) : null;
    var items = track(core);
    var exp = items.filter(function(i){ return isExpected(i) && !pillState(cid, i, wk).waived; });
    var expDone = exp.filter(function(i){ var s = pillState(cid, i, wk).st; return s === 'done'; }).length;
    var open = items.filter(function(i){ var s = pillState(cid, i, wk).st; return s === 'open' || s === 'review'; }).length;
    var nWaived = items.filter(function(i){ return pillState(cid, i, wk).waived; }).length;
    var behind = items.filter(function(i){ return pillState(cid, i, wk).behind; }).length;
    var avail = coresWithTrack();
    var h = '<div class="cn-as-head"><span class="cn-label">Assignments</span>';
    h += avail.length > 1
      ? '<span class="cn-as-cores" role="tablist">' + avail.map(function(c){
          return '<button type="button" role="tab" class="cn-as-core' + (c.key === core ? ' is-active' : '') + '" aria-selected="' + (c.key === core) + '" data-as-core="' + c.key + '">' + esc(c.label) + '</button>';
        }).join('') + '</span>'
      : '<span class="cn-as-coreone">' + esc(CORE_BY_KEY[core].label) + '</span>';
    h += '<span class="cn-as-sum">'
      + (exp.length ? '<b>' + expDone + '/' + exp.length + '</b> expected done' : 'No expected assignments tagged')
      + (open ? ' · ' + open + ' open' : '')
      + (nWaived ? ' · ' + nWaived + ' not needed' : '')
      + (behind ? ' · <span class="cn-as-behind">' + behind + ' expected behind</span>' : '')
      + '</span></div>';
    h += '<div class="cn-as-pills">' + items.map(function(i){
      var s = pillState(cid, i, wk);
      var code = codeOf(i);
      var label = code || (String(i.title).length > 16 ? String(i.title).slice(0, 15) + '…' : i.title);
      var tip = (code ? code + ' · ' : '') + i.title + (isExpected(i) ? ' (expected)' : '') + ' — '
        + (s.waived ? 'not needed for this client' : s.row ? (LABELS[s.row.status] || s.row.status) : 'not assigned') + (wk && i.week === wk ? ' · this week' : '');
      return '<button type="button" class="cn-as-pill is-' + s.st + (s.behind ? ' is-behind' : '') + (isExpected(i) ? ' is-expected' : '')
        + (wk && i.week === wk ? ' is-now' : '') + (sel[cid] === i.id ? ' is-sel' : '') + '" data-as-item="' + esc(i.id) + '" title="' + esc(tip) + '">'
        + (s.st === 'done' ? '✓ ' : '') + esc(label) + (isExpected(i) ? '<span class="cn-as-star" aria-label="expected">★</span>' : '') + '</button>';
    }).join('') + '</div>';
    if (sel[cid]) h += detail(cid, sel[cid], wk);
    else h += '<p class="cn-as-legend">✓ done · <span class="cn-as-key is-open"></span> assigned · <span class="cn-as-key is-review"></span> sent in · <span class="cn-as-key is-none"></span> not assigned · <s>struck</s> not needed · ★ expected · ring = their week now. Click one to assign, see it or mark it not needed.</p>';
    return h;
  }

  function detail(cid, id, wk){
    var i = lib.filter(function(x){ return x.id === id; })[0]; if (!i) return '';
    var s = pillState(cid, i, wk);
    var code = codeOf(i);
    var h = '<div class="cn-as-detail"><span class="cn-as-title">' + (code ? '<b>' + esc(code) + '</b> · ' : '') + esc(i.title) + '</span>'
      + (isExpected(i) ? '<span class="cn-chip">Expected</span>' : '');
    if (s.waived) {
      h += '<span class="cn-chip">Not needed</span><span class="cn-hint">Waived for this client'
        + (s.row ? ' · still on their To Do’s — remove it in the portal if you like' : '') + '</span>'
        + '<button type="button" class="cn-btn" data-as-unwaive="' + esc(i.id) + '"' + (busy[cid] ? ' disabled' : '') + '>Needed again</button>';
    } else if (s.row) {
      h += '<span class="cn-chip' + (s.st === 'done' ? ' cn-chip--in' : '') + '">' + esc(LABELS[s.row.status] || s.row.status) + '</span>'
        + (s.row.due_date ? '<span class="cn-hint">due ' + esc(shortDate(s.row.due_date)) + '</span>' : '')
        + (s.row.created_at ? '<span class="cn-hint">assigned ' + esc(shortDate(s.row.created_at)) + '</span>' : '')
        + '<a class="cn-minilink" href="../client-portal/?client=' + encodeURIComponent(cid) + '#homework">Open in portal →</a>';
    } else {
      var due = i.default_due_days != null ? dayKey(new Date(Date.now() + i.default_due_days * 864e5)) : null;
      h += '<span class="cn-hint">Not assigned' + (due ? ' · due ' + esc(shortDate(due)) + ' if you assign it now' : '') + '</span>'
        + '<button type="button" class="cn-btn cn-btn--primary cn-as-go" data-as-assign="' + esc(i.id) + '"' + (busy[cid] ? ' disabled' : '') + '>' + (busy[cid] ? 'Assigning…' : 'Assign') + '</button>';
    }
    if (waiversOn && !s.waived && s.st !== 'done') {
      h += '<button type="button" class="cn-linkbtn" data-as-waive="' + esc(i.id) + '"' + (busy[cid] ? ' disabled' : '') + ' title="They don’t need to do this one (e.g. they already have it)">Mark not needed</button>';
    }
    h += '<button type="button" class="cn-linkbtn" data-as-close>Close</button></div>';
    return h;
  }

  function refresh(cid){
    document.querySelectorAll('.cn-as[data-assign="' + cid + '"]').forEach(function(el){
      var tmp = document.createElement('div'); tmp.innerHTML = html(cid); el.replaceWith(tmp.firstChild);
    });
  }

  async function assign(cid, id){
    var i = lib.filter(function(x){ return x.id === id; })[0];
    if (!i || busy[cid]) return;
    busy[cid] = true; refresh(cid);
    var code = codeOf(i);
    var row = { client_id: cid, library_id: i.id, title: (code ? code + ' · ' : '') + i.title, instructions: clientText(i),
      core_key: i.core_key || '', status: 'assigned',
      due_date: i.default_due_days != null ? dayKey(new Date(Date.now() + i.default_due_days * 864e5)) : null };
    if (hasCover && i.cover_url) row.cover_url = i.cover_url;
    var r = await sb.from('client_assignments').insert(row).select('id, client_id, library_id, title, status, due_date, created_at').single();
    busy[cid] = false;
    if (r.error) { if (opts.status) opts.status(cid, 'Not assigned — ' + r.error.message, true); refresh(cid); return; }
    (hw[cid] = hw[cid] || []).unshift(r.data);
    if (opts.status) opts.status(cid, 'Assigned ' + (code || i.title) + ' · it’s on their To Do’s');
    refresh(cid);
  }

  async function setWaived(cid, id, on){
    var i = lib.filter(function(x){ return x.id === id; })[0];
    if (!i || busy[cid]) return;
    busy[cid] = true; refresh(cid);
    var r = on
      ? await sb.from('client_assignment_waivers').upsert({ client_id: cid, library_id: id, waived_at: new Date().toISOString() }, { onConflict: 'client_id,library_id' })
      : await sb.from('client_assignment_waivers').delete().eq('client_id', cid).eq('library_id', id);
    busy[cid] = false;
    if (r.error) { if (opts.status) opts.status(cid, 'Not saved — ' + r.error.message, true); refresh(cid); return; }
    waived[cid] = waived[cid] || {};
    if (on) waived[cid][id] = true; else delete waived[cid][id];
    var code = codeOf(i) || i.title;
    if (opts.status) opts.status(cid, on ? code + ' marked not needed for this client' : code + ' is needed again');
    refresh(cid);
  }

  document.addEventListener('click', function(e){
    var box = e.target.closest && e.target.closest('.cn-as[data-assign]'); if (!box) return;
    var cid = box.getAttribute('data-assign');
    var c = e.target.closest('[data-as-core]');
    if (c) {
      picks[cid] = c.getAttribute('data-as-core'); delete sel[cid];
      try { localStorage.setItem(PICK_KEY, JSON.stringify(picks)); } catch (err) { /* storage off */ }
      refresh(cid); return;
    }
    var p = e.target.closest('[data-as-item]');
    if (p) { var id = p.getAttribute('data-as-item'); sel[cid] = sel[cid] === id ? null : id; refresh(cid); return; }
    var a = e.target.closest('[data-as-assign]');
    if (a) { assign(cid, a.getAttribute('data-as-assign')); return; }
    var w = e.target.closest('[data-as-waive]');
    if (w) { setWaived(cid, w.getAttribute('data-as-waive'), true); return; }
    var u = e.target.closest('[data-as-unwaive]');
    if (u) { setWaived(cid, u.getAttribute('data-as-unwaive'), false); return; }
    if (e.target.closest('[data-as-close]')) { sel[cid] = null; refresh(cid); }
  });

  async function load(){
    var res = await Promise.all([
      sb.from('assignment_library').select('*'),
      sb.from('client_assignments').select('id, client_id, library_id, title, status, due_date, created_at'),
      sb.from('client_assignment_waivers').select('client_id, library_id')
    ]);
    // Waivers are optional: without scripts/client_assignment_waivers.sql
    // the strip works as before, just without "Mark not needed".
    waiversOn = !res[2].error;
    waived = {};
    (res[2].data || []).forEach(function(w){ (waived[w.client_id] = waived[w.client_id] || {})[w.library_id] = true; });
    if (res[0].error) { error = 'Assignment Library isn’t set up (run scripts/assignment_library.sql).'; ready = false; }
    else if (res[1].error) { error = 'Couldn’t load homework: ' + res[1].error.message; ready = false; }
    else {
      var all = res[0].data || [];
      hasCover = all.length ? 'cover_url' in all[0] : false;
      lib = all.filter(function(i){ return !i.archived_at; });
      hw = {};
      (res[1].data || []).forEach(function(a){ (hw[a.client_id] = hw[a.client_id] || []).push(a); });
      ready = true; error = '';
    }
    document.querySelectorAll('.cn-as[data-assign]').forEach(function(el){ refresh(el.getAttribute('data-assign')); });
  }

  window.CheckinAssign = {
    // o: { programWeek(clientId) -> number|null, status(clientId, text, isError) }
    start: function(client, o){ sb = client; opts = o || {}; return load(); },
    reload: load,
    html: html
  };
})();
