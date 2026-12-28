// Coach Agenda → open work and the Assignments strip (one each per client row).
//
// Open work: everything a client still has open (assignments and to-dos),
// grouped as overdue, submitted, due in the next 7 days and later. Clicking
// one adds it to their Coach's Objectives. See "Open work" below.
//
// Assignments: one core at a time, every assignment in the Assignment Library
// (public.assignment_library, scripts/assignment_library.sql), listed by code
// (BN.1, BN.2 …) and coloured by what the client has done with each one. The
// tabs switch core. The coach can assign one with two clicks. Assigning copies the template into
// client_assignments exactly like the Assignment Library's Assign button
// (assignment-library/library.js → plannedRows), so it shows up on the
// client's To Do's tab the same way.
//
// "Expected" assignments are library items tagged "Expected" (set the tag in
// the Assignment Library editor). They're starred. Nothing is flagged as
// behind on its own: the coach runs "Audit assignments" whenever they like
// and goes through each open item one by one (see the audit section below).
//
// "Not needed": the coach can waive a required item for one client (they
// already have it, e.g. their Ideal Gem). Waived items are greyed out, drop
// out of the "expected done" count. Stored in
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

  var HW_COLS = 'id, client_id, library_id, kind, title, status, due_date, created_at, submitted_at, reviewed_at, client_note, files';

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
  // Core letter + component letter + week: BN.1 = Body · Nutrition, week 1.
  function codeOf(i, noComponent){
    var c = CORE_BY_KEY[i.core_key], hasWeek = i.week != null && i.week !== '';
    var cm = noComponent ? null : String(i.component || '').match(/[A-Za-z]/);
    var suf = (cm ? cm[0].toUpperCase() : '') + (isArticle(i) ? 'A' : isExtraCredit(i) ? 'EC' : '');
    if (!hasWeek && !suf) return '';
    return (c ? c.letter : 'G') + suf + (hasWeek ? '.' + i.week : '');
  }
  // "BN.2 · Title" / "B.2 · Title" / "B2 Title" / "[B.2] Title" → "BN.2" / "B.2"
  function titleCode(t){
    var m = String(t || '').trim().match(/^[\[(]?\s*([BMASCLGbmasclg][A-Z]?)\s*[.\-]?\s*(\d{1,2})(?![A-Za-z0-9])/);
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
    // Titles made before codes had a component letter still say "B.2".
    var code = codeOf(item), oldCode = codeOf(item, true);
    var best = null;
    (hw[cid] || []).forEach(function(a){
      var tc = code && !isOffTrack(item) ? titleCode(a.title) : '';
      var hit = a.library_id ? a.library_id === item.id : (tc && (tc === code || tc === oldCode));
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

  // Every library item, in week order whatever the letters: BN.1, BP.1, BPA.1,
  // BF.2 … Then items with no week: plain ones (BN), articles (BA, BPA), ones
  // with no code, and extra credit (BFEC) at the very bottom.
  function listRank(x){
    if (x.i.week != null && x.i.week !== '') return 0;
    return isExtraCredit(x.i) ? 4 : !x.code ? 3 : isArticle(x.i) ? 2 : 1;
  }
  function listed(core){
    return lib.filter(function(i){ return (i.core_key || 'general') === core; })
      .map(function(i){ return { i: i, code: codeOf(i) }; })
      .sort(function(a, b){
        var ra = listRank(a), rb = listRank(b);
        return ra - rb
          || (ra === 0 ? Number(a.i.week) - Number(b.i.week) || isOffTrack(a.i) - isOffTrack(b.i) : 0)
          || a.code.localeCompare(b.code)
          || String(a.i.title).localeCompare(String(b.i.title));
      }).map(function(x){ return x.i; });
  }
  function coresListed(){ return CORES.filter(function(c){ return lib.some(function(i){ return (i.core_key || 'general') === c.key; }); }); }
  // The core shown on their row: the one last picked, else coreFor's guess.
  function viewOf(cid){
    var avail = coresListed();
    return avail.some(function(c){ return c.key === picks[cid]; }) ? picks[cid] : coreFor(cid) || avail[0].key;
  }

  function isWaived(cid, item){ return !!(waived[cid] && waived[cid][item.id]); }

  function pillState(cid, item, wk){
    var r = rowFor(cid, item);
    var st = r ? (r.status === 'complete' ? 'done' : (r.status === 'submitted' || r.status === 'review') ? 'review' : 'open') : 'none';
    var off = isWaived(cid, item) && st !== 'done';
    if (off) st = 'waived';
    return { row: r, st: st, waived: off };
  }

  function html(cid){
    var inner;
    if (!ready) inner = '<p class="cn-as-note">' + (error ? esc(error) : 'Loading assignments…') + '</p>';
    else if (!lib.length) inner = '<p class="cn-as-note">Nothing in the Assignment Library yet. Assignments you add there show up here.</p>';
    else inner = body(cid, viewOf(cid));
    return '<div class="cn-as" data-assign="' + esc(cid) + '">' + inner + '</div>';
  }

  function body(cid, core){
    var wk = opts.programWeek ? opts.programWeek(cid) : null;
    var rows = listed(core).map(function(i){ return { i: i, s: pillState(cid, i, wk), star: isExpected(i) }; });
    var exp = rows.filter(function(x){ return x.star && !x.s.waived; });
    var expDone = exp.filter(function(x){ return x.s.st === 'done'; }).length;
    var open = rows.filter(function(x){ return x.s.st === 'open' || x.s.st === 'review'; }).length;
    var nWaived = rows.filter(function(x){ return x.s.waived; }).length;
    var h = '<div class="cn-as-head"><span class="cn-label">Assignments</span><span class="cn-as-sum">'
      + (exp.length ? '<b>' + expDone + '/' + exp.length + '</b> expected done' : 'None expected')
      + (open ? ' · ' + open + ' open' : '')
      + (nWaived ? ' · ' + nWaived + ' not needed' : '')
      + '</span></div>';
    var avail = coresListed();
    if (avail.length) {
      h += '<div class="cn-as-cores" role="group" aria-label="Core">' + avail.map(function(c){
        return '<button type="button" class="cn-as-core' + (c.key === core ? ' is-active' : '') + '" aria-pressed="' + (c.key === core) + '" data-as-core="' + c.key + '">' + esc(c.label) + '</button>';
      }).join('') + '</div>';
    }
    h += '<div class="cn-as-list">' + rows.map(function(x){
      var i = x.i, s = x.s, code = codeOf(i), on = sel[cid] === i.id, now = wk && i.week === wk;
      var status = s.waived ? 'Not needed' : s.row ? (LABELS[s.row.status] || s.row.status) : 'Not assigned';
      return '<button type="button" class="cn-as-item is-' + s.st + (on ? ' is-sel' : '') + '" aria-expanded="' + on + '" data-as-item="' + esc(i.id) + '">'
        + '<span class="cn-as-star">' + (x.star ? '<span role="img" aria-label="Expected" title="Expected">★</span>' : '') + '</span>'
        + '<span class="cn-as-code">' + esc(code || '–') + '</span>'
        + '<span class="cn-as-name">' + esc(i.title) + (now ? '<span class="cn-as-now">This week</span>' : '') + '</span>'
        + '<span class="cn-as-st">' + (s.st === 'done' ? '✓ ' : '') + esc(status) + '</span></button>'
        + (on ? detail(cid, i.id, wk) : '');
    }).join('') + '</div>';
    return h + '<p class="cn-as-legend">★ expected. Click one to assign it, see it or mark it not needed.</p>';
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
      var tmp = document.createElement('div'); tmp.innerHTML = html(cid);
      var next = tmp.firstChild, old = el.querySelector('.cn-as-list'), top = old ? old.scrollTop : 0;
      var f = el.contains(document.activeElement) ? document.activeElement : null;
      var key = f && ['data-as-item', 'data-as-core'].filter(function(k){ return f.hasAttribute(k); })[0];
      el.replaceWith(next);
      // Keep their place in the list, and the keyboard focus.
      var list = next.querySelector('.cn-as-list'); if (list) list.scrollTop = top;
      var again = key && next.querySelector('[' + key + '="' + f.getAttribute(key) + '"]');
      if (again) again.focus({ preventScroll: true });
    });
  }

  // Scroll the list (not the page) to the open item.
  function showSel(cid){
    var list = document.querySelector('.cn-as[data-assign="' + cid + '"] .cn-as-list'), it = list && list.querySelector('.is-sel');
    if (it) list.scrollTop += it.getBoundingClientRect().top - list.getBoundingClientRect().top;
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
    var r = await sb.from('client_assignments').insert(row).select(HW_COLS).single();
    busy[cid] = false;
    if (r.error) { if (opts.status) opts.status(cid, 'Not assigned — ' + r.error.message, true); refresh(cid); return; }
    (hw[cid] = hw[cid] || []).unshift(r.data);
    if (opts.assigned) opts.assigned(cid, code, i.title);
    refreshWork(cid);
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
    refreshWork(cid);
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
      refresh(cid);
      var list = document.querySelector('.cn-as[data-assign="' + cid + '"] .cn-as-list'); if (list) list.scrollTop = 0;
      return;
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
      sb.from('client_assignments').select(HW_COLS),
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
    document.querySelectorAll('.cn-wk[data-work]').forEach(function(el){ refreshWork(el.getAttribute('data-work'), true); });
    renderTotals();
    loadedAt = Date.now();
  }

  // ─── Open work ─────────────────────────────────────────────────────────
  // Overdue follows the portal: the Overdue status, or an open item whose due
  // date has passed (not on hold). Items marked "not needed" are left out.
  var GROUPS = [
    { key:'late',  label:'Overdue' },
    { key:'in',    label:'Submitted' },
    { key:'soon',  label:'Due in the next 7 days' },
    { key:'later', label:'Later, no due date or on hold' }
  ];
  var openTotal = '';    // group open in the panel at the top
  var laterOpen = {};    // client_id -> true while "Later" is unfolded
  var loadedAt = 0;

  function workOf(cid){
    var g = { late:[], 'in':[], soon:[], later:[] };
    var today = dayKey(new Date()), end = new Date(); end.setDate(end.getDate() + 7);
    var soon = dayKey(end);
    (hw[cid] || []).forEach(function(a){
      if (a.status === 'complete') return;
      if (a.library_id && waived[cid] && waived[cid][a.library_id]) return;
      var due = a.due_date ? String(a.due_date).slice(0, 10) : '';
      var k = isSent(a) ? 'in'
        : a.status === 'on_hold' ? 'later'
        : a.status === 'overdue' || (due && due < today) ? 'late'
        : due && due <= soon ? 'soon' : 'later';
      g[k].push(a);
    });
    Object.keys(g).forEach(function(k){
      g[k].sort(function(a, b){ return String(a.due_date || '9999').localeCompare(String(b.due_date || '9999')) || String(a.title).localeCompare(String(b.title)); });
    });
    return g;
  }

  // "3 days overdue", worded as in the portal; '' when it isn't past due.
  function overdueFor(a){
    var due = String(a.due_date || '').slice(0, 10), today = dayKey(new Date());
    if (!due || due >= today || isSent(a) || a.status === 'on_hold' || a.status === 'complete') return '';
    var days = Math.round((new Date(today + 'T00:00:00') - new Date(due + 'T00:00:00')) / 864e5);
    return days + (days === 1 ? ' day' : ' days') + ' overdue';
  }

  function isSent(a){ return a.status === 'submitted' || a.status === 'review'; }
  function cleanTitle(a){ return String(a.title || 'Untitled').replace(/\s+/g, ' ').trim(); }
  function objectiveText(a){ return (isSent(a) ? 'Review: ' : 'Follow up: ') + cleanTitle(a); }
  // Any wording this page may have used for the item (assigning one adds
  // "Review assignment B.2").
  function isAdded(cid, a){
    if (!opts.hasObjective) return false;
    var t = cleanTitle(a), code = a.kind === 'todo' ? '' : titleCode(t);
    return opts.hasObjective(cid, [t, 'Review: ' + t, 'Follow up: ' + t, 'Review assignment ' + t].concat(code ? ['Review assignment ' + code] : []));
  }

  function itemHtml(cid, a){
    var added = isAdded(cid, a), late = overdueFor(a);
    var meta =[a.kind === 'todo' ? 'To-do' : 'Assignment'];
    if (a.due_date) meta.push('due ' + shortDate(a.due_date));
    if (isSent(a)) {
      if (a.submitted_at) meta.push('sent ' + new Date(a.submitted_at).toLocaleDateString(undefined, { month:'short', day:'numeric' }));
      if (a.reviewed_at && (!a.submitted_at || new Date(a.reviewed_at) >= new Date(a.submitted_at))) meta.push('reviewed');
      if (Array.isArray(a.files) && a.files.length) meta.push(a.files.length + ' file' + (a.files.length === 1 ? '' : 's'));
    } else if (a.status !== 'assigned' && a.status !== 'overdue') meta.push(String(LABELS[a.status] || a.status).toLowerCase());
    var note = isSent(a) ? String(a.client_note || '').replace(/\s+/g, ' ').trim() : '';
    if (note.length > 160) note = note.slice(0, 159) + '…';
    return '<button type="button" class="cn-wk-item' + (added ? ' is-added' : '') + '" data-wk-add="' + esc(a.id) + '" data-wk-client="' + esc(cid) + '"' + (added ? ' aria-disabled="true"' : '') + '>'
      + '<span class="cn-wk-title">' + esc(cleanTitle(a)) + '<span class="cn-wk-meta">' + esc(meta.join(' · ')) + (late ? ' · <span class="cn-wk-late">' + late + '</span>' : '') + '</span>'
      + (note ? '<span class="cn-wk-meta">“' + esc(note) + '”</span>' : '') + '</span>'
      + '<span class="cn-wk-add">' + (added ? '✓ In agenda' : '+ Agenda') + '</span></button>';
  }

  // One client's list, in their row.
  function work(cid){
    var h = '<div class="cn-wk" data-work="' + esc(cid) + '"><div class="cn-wk-head"><span class="cn-label">Their to-dos &amp; assignments</span>';
    if (!ready) return h + '</div><p class="cn-as-note">' + (error ? esc(error) : 'Loading…') + '</p></div>';
    var g = workOf(cid);
    var any = GROUPS.some(function(x){ return g[x.key].length; });
    h += (any ? '<span class="cn-hint">Click one to add it to Coach Agenda</span>' : '')
      + '<a class="cn-minilink" href="../client-portal/?client=' + encodeURIComponent(cid) + '#homework">Open in portal →</a></div>';
    if (!any) return h + '<p class="cn-as-note">Nothing open.</p></div>';
    GROUPS.forEach(function(x){
      var list = g[x.key]; if (!list.length) return;
      var items = list.map(function(a){ return itemHtml(cid, a); }).join('');
      h += x.key === 'later'
        ? '<details data-wk-later' + (laterOpen[cid] ? ' open' : '') + '><summary class="cn-wk-group">' + x.label + ' (' + list.length + ')</summary>' + items + '</details>'
        : '<p class="cn-wk-group is-' + x.key + '">' + x.label + ' (' + list.length + ')</p>' + items;
    });
    return h + '</div>';
  }

  // Counts under the name of a folded client.
  function glanceChips(cid){
    if (!ready) return '';
    var g = workOf(cid);
    return [['late', ' overdue'], ['in', ' submitted'], ['soon', ' due soon']].map(function(x){
      return g[x[0]].length ? '<span class="cn-chip is-' + x[0] + '">' + g[x[0]].length + x[1] + '</span>' : '';
    }).join('');
  }
  function glance(cid){ return '<div class="cn-glance" data-glance="' + esc(cid) + '">' + glanceChips(cid) + '</div>'; }

  // Totals for every current client, each opening a list of the items.
  function renderTotals(){
    var el = document.getElementById('cnWork'); if (!el) return;
    if (!ready) { el.innerHTML = '<p class="cn-as-note">' + (error ? esc(error) : 'Loading assignments and to-dos…') + '</p>'; return; }
    var by = (opts.clients ? opts.clients() : []).map(function(c){ return { c: c, g: workOf(c.id) }; });
    var h = '<div class="cn-work-tabs">' + GROUPS.slice(0, 3).map(function(x){
      var n = 0, who = 0;
      by.forEach(function(b){ var k = b.g[x.key].length; n += k; if (k) who++; });
      return '<button type="button" class="cn-work-tab is-' + x.key + (openTotal === x.key ? ' is-on' : '') + '" data-wk-total="' + x.key + '" aria-expanded="' + (openTotal === x.key) + '">'
        + '<b>' + n + '</b><span>' + x.label + '</span><small>' + (who ? who + ' client' + (who === 1 ? '' : 's') : 'None') + '</small></button>';
    }).join('') + '</div>';
    if (openTotal) {
      var list = by.filter(function(b){ return b.g[openTotal].length; });
      h += '<div class="cn-work-panel">' + (list.length ? list.map(function(b){
        return '<div class="cn-work-client"><button type="button" class="cn-work-name" data-wk-jump="' + esc(b.c.id) + '" title="Go to their row">' + esc(b.c.name) + '</button>'
          + b.g[openTotal].map(function(a){ return itemHtml(b.c.id, a); }).join('') + '</div>';
      }).join('') : '<p class="cn-as-note">Nothing here.</p>') + '</div>';
    }
    var old = el.querySelector('.cn-work-panel'), top = old ? old.scrollTop : 0;
    el.innerHTML = h;
    var now = el.querySelector('.cn-work-panel'); if (now) now.scrollTop = top;
  }

  function refreshWork(cid, rowOnly){
    document.querySelectorAll('.cn-wk[data-work="' + cid + '"]').forEach(function(el){
      var tmp = document.createElement('div'); tmp.innerHTML = work(cid); el.replaceWith(tmp.firstChild);
    });
    document.querySelectorAll('.cn-glance[data-glance="' + cid + '"]').forEach(function(el){ el.innerHTML = glanceChips(cid); });
    if (!rowOnly) renderTotals();
  }

  document.addEventListener('click', function(e){
    if (!e.target.closest) return;
    var t = e.target.closest('[data-wk-total]');
    if (t) {
      var k = t.getAttribute('data-wk-total');
      openTotal = openTotal === k ? '' : k;
      renderTotals();
      var nt = document.querySelector('[data-wk-total="' + k + '"]'); if (nt) nt.focus();
      return;
    }
    var j = e.target.closest('[data-wk-jump]');
    if (j) { if (opts.jump) opts.jump(j.getAttribute('data-wk-jump')); return; }
    var b = e.target.closest('[data-wk-add]');
    if (!b || b.classList.contains('is-added')) return;
    var cid = b.getAttribute('data-wk-client'), id = b.getAttribute('data-wk-add');
    var a = (hw[cid] || []).filter(function(x){ return String(x.id) === id; })[0];
    if (!a || !opts.addObjective) return;
    if (!opts.addObjective(cid, objectiveText(a))) b.querySelector('.cn-wk-add').textContent = 'Week still loading, try again';
  });
  document.addEventListener('toggle', function(e){
    if (!e.target.matches || !e.target.matches('[data-wk-later]')) return;
    laterOpen[e.target.closest('[data-work]').getAttribute('data-work')] = e.target.open;
  }, true);
  // Back from the portal (reviewed something, a client sent work in): reload.
  document.addEventListener('visibilitychange', function(){
    if (document.hidden || !sb || !loadedAt || Date.now() - loadedAt < 60000) return;
    loadedAt = Date.now();
    load();
  });

  // ─── Audit assignments ─────────────────────────────────────────────────
  // On request only. Builds a list of every assignment on each current
  // client's track (the core shown on their row) up to their program week
  // that isn't complete or marked not needed, then shows them one at a time
  // so the coach can review each: assign it, mark it not needed, open it in
  // the portal, or mark it reviewed and move on. Nothing is changed unless
  // the coach clicks one of those.
  var AUDIT_KEY = 'cn-assign-audit-v1';
  var audit = null;   // { items: [{ cid, name, id, wk }], pos, done: {idx:'reviewed'|'skipped'}, box }
  function auditLast(){ try { return localStorage.getItem(AUDIT_KEY) || ''; } catch (e) { return ''; } }
  function itemById(id){ return lib.filter(function(x){ return x.id === id; })[0]; }

  function auditBuild(list){
    var items = [], noWeek = [];
    list.forEach(function(c){
      var wk = opts.programWeek ? opts.programWeek(c.id) : null;
      var core = coreFor(c.id);
      if (!core) return;
      if (!wk) { noWeek.push(c.name); return; }
      track(core).forEach(function(i){
        if (i.week == null || i.week > wk) return;
        var st = pillState(c.id, i, wk).st;
        if (st === 'done' || st === 'waived') return;
        items.push({ cid: c.id, name: c.name, id: i.id, wk: wk });
      });
    });
    return { items: items, noWeek: noWeek };
  }

  function auditHtml(){
    if (!audit) return '';
    var n = audit.items.length;
    var reviewed = Object.keys(audit.done).length;
    var h = '<div class="cn-imp-row" style="justify-content:space-between;"><span class="cn-label" style="margin:0;">Audit assignments</span>'
      + '<span class="cn-hint">' + reviewed + ' of ' + n + ' reviewed</span></div>';
    if (audit.noWeek.length) h += '<p class="cn-hint" style="margin:0;">Not included (no program start date, so no week): ' + esc(audit.noWeek.join(', ')) + '.</p>';
    if (!n) return h + '<p class="cn-hint" style="margin:0;">Nothing to review: every current client has their assignments up to their week complete or marked not needed.</p>'
      + '<div class="cn-imp-row"><button type="button" class="cn-btn" data-au-close>Close</button></div>';
    if (audit.pos >= n) {
      return h + '<p class="cn-hint" style="margin:0;">All ' + n + ' gone through. ' + reviewed + ' marked reviewed.</p>'
        + '<div class="cn-imp-row"><button type="button" class="cn-btn" data-au-go="0">Start over</button><button type="button" class="cn-btn" data-au-close>Close</button></div>';
    }
    var a = audit.items[audit.pos], i = itemById(a.id);
    var cid = a.cid;
    var s = i ? pillState(cid, i, a.wk) : null;
    var code = i ? codeOf(i) : '';
    h += '<p class="cn-hint" style="margin:0;">' + (audit.pos + 1) + ' of ' + n + (audit.done[audit.pos] ? ' · <b>' + (audit.done[audit.pos] === 'reviewed' ? 'Reviewed' : 'Skipped') + '</b>' : '') + '</p>';
    h += '<div class="cn-as-detail" style="margin-top:0;"><span class="cn-as-title"><b>' + esc(a.name) + '</b> · week ' + a.wk + '</span></div>';
    if (!i) h += '<p class="cn-hint" style="margin:0;">This item is no longer in the library.</p>';
    else {
      h += '<div class="cn-as-detail" style="margin-top:0;"><span class="cn-as-title">' + (code ? '<b>' + esc(code) + '</b> · ' : '') + esc(i.title) + '</span>'
        + (isExpected(i) ? '<span class="cn-chip">Expected</span>' : '');
      if (s.waived) h += '<span class="cn-chip">Not needed</span>';
      else if (s.row) {
        h += '<span class="cn-chip' + (s.st === 'done' ? ' cn-chip--in' : '') + '">' + esc(LABELS[s.row.status] || s.row.status) + '</span>'
          + (s.row.due_date ? '<span class="cn-hint">due ' + esc(shortDate(s.row.due_date)) + '</span>' : '')
          + (s.row.created_at ? '<span class="cn-hint">assigned ' + esc(shortDate(s.row.created_at)) + '</span>' : '');
      } else h += '<span class="cn-hint">Not assigned</span>';
      h += '<a class="cn-minilink" href="../client-portal/?client=' + encodeURIComponent(cid) + '#homework" target="_blank" rel="noopener">Open in portal →</a>'
        + (document.querySelector('.cn-row[data-client="' + cid + '"]') ? '<button type="button" class="cn-linkbtn" data-au-show>Show their row</button>' : '') + '</div>';
      h += '<div class="cn-imp-row">';
      if (!s.row && !s.waived) h += '<button type="button" class="cn-btn" data-au-assign' + (busy[cid] ? ' disabled' : '') + '>' + (busy[cid] ? 'Assigning…' : 'Assign') + '</button>';
      if (waiversOn && !s.waived && s.st !== 'done') h += '<button type="button" class="cn-btn" data-au-waive' + (busy[cid] ? ' disabled' : '') + '>Mark not needed</button>';
      if (s.waived) h += '<button type="button" class="cn-btn" data-au-unwaive' + (busy[cid] ? ' disabled' : '') + '>Needed again</button>';
      h += '</div>';
    }
    h += '<div class="cn-imp-row">'
      + '<button type="button" class="cn-btn" data-au-go="' + (audit.pos - 1) + '"' + (audit.pos ? '' : ' disabled') + '>‹ Back</button>'
      + '<button type="button" class="cn-btn cn-btn--primary" data-au-mark="reviewed">Reviewed · next ›</button>'
      + '<button type="button" class="cn-btn" data-au-mark="skipped">Skip</button>'
      + '<button type="button" class="cn-btn" data-au-close>Close</button></div>';
    return h;
  }
  function auditRender(){ if (audit && audit.box) audit.box.innerHTML = auditHtml(); }

  function auditStart(box, list){
    if (!ready) { box.hidden = false; box.innerHTML = '<p class="cn-hint" style="margin:0;">' + esc(error || 'Assignments are still loading, try again in a moment.') + '</p>'; return; }
    var b = auditBuild(list);
    audit = { items: b.items, noWeek: b.noWeek, pos: 0, done: {}, box: box };
    try { localStorage.setItem(AUDIT_KEY, new Date().toISOString()); } catch (e) { /* storage off */ }
    box.hidden = false;
    auditRender();
  }

  document.addEventListener('click', async function(e){
    if (!audit || !audit.box || !e.target.closest || !audit.box.contains(e.target)) return;
    var a = audit.items[audit.pos];
    if (e.target.closest('[data-au-close]')) { audit.box.hidden = true; if (opts.auditClosed) opts.auditClosed(); return; }
    var go = e.target.closest('[data-au-go]');
    if (go) { var to = Number(go.getAttribute('data-au-go')); if (to === 0 && audit.pos >= audit.items.length) audit.done = {}; audit.pos = Math.max(0, to); auditRender(); return; }
    var mk = e.target.closest('[data-au-mark]');
    if (mk) { audit.done[audit.pos] = mk.getAttribute('data-au-mark'); audit.pos++; auditRender(); return; }
    if (!a) return;
    if (e.target.closest('[data-au-show]')) {
      var row = document.querySelector('.cn-row[data-client="' + a.cid + '"]');
      if (row) { row.scrollIntoView({ behavior: 'smooth', block: 'start' }); sel[a.cid] = a.id; var it = itemById(a.id); if (it) picks[a.cid] = it.core_key || 'general'; refresh(a.cid); showSel(a.cid); }
      return;
    }
    if (e.target.closest('[data-au-assign]')) { var p1 = assign(a.cid, a.id); auditRender(); await p1; auditRender(); return; }
    if (e.target.closest('[data-au-waive]')) { var p2 = setWaived(a.cid, a.id, true); auditRender(); await p2; auditRender(); return; }
    if (e.target.closest('[data-au-unwaive]')) { var p3 = setWaived(a.cid, a.id, false); auditRender(); await p3; auditRender(); }
  });

  window.CheckinAssign = {
    // o: { programWeek(clientId) -> number|null, status(clientId, text, isError) }
    start: function(client, o){ sb = client; opts = o || {}; return load(); },
    reload: load,
    html: html,
    work: work, glance: glance, renderTotals: renderTotals, refreshWork: refreshWork,
    // Audit assignments: box is the panel element, list is [{ id, name }] of current clients.
    audit: auditStart,
    lastAudit: auditLast
  };
})();
