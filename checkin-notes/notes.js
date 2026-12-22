// Agenda (was "Coach Agenda", "Check-in Master Database"): coach-only.
// The field labelled "Coach Agenda" is coach_objectives ("Objectives" in the
// comments below); "Client Agenda" is their form's coaching_call_objective.
//
// Open work (assign.js): each client's overdue, submitted and upcoming
// assignments and to-dos, with totals for everyone at the top. Clicking one
// adds it to that client's Coach's Objectives for the week shown.
//
// The coach's side of each client's weekly check-in ("Wins" and "Coach's
// Objectives"), for every client on one page, one week at a time. Rows live
// in public.client_checkin_coach_notes (scripts/client_checkin_coach_notes.sql),
// one per client per week (week_start = Monday). The client portal's
// Check-ins tab shows the same rows on that week's card
// (client-portal/portal.js → coachNotesHtml).
//
// Each row also has two checkboxes (scripts/client_checkin_scheduling.sql):
// "Went over routine" and "Next meeting scheduled". With the coach's
// Google Calendar connected, the page finds each client's meetings ("Name x
// Tyler", or the client as a guest) and shows this week's meeting, the next
// one, and the repeating series behind it. "Next meeting scheduled" follows
// the calendar until the coach ticks or unticks it by hand.
//
// The list is grouped by the day of each client's meeting that week: from
// the coach's Google Calendar when it's connected, else from the Notion
// Check In row's "Check-In Time" (the Monday scheduled run fills it in and
// the Notion bridge copies it to checkin_at).
//
// Notion bridge (scripts/notion_bridge.sql, notion-checkins "sync"):
//   - "Claude's talking points" (client_checkin_prep) show on each client,
//     one box per bullet: tick it to move that point into Coach's
//     Objectives (untick takes it back out). "Edit" shows the raw text.
//   - "On Notion" marks clients who still use Notion; their Wins and
//     Objectives are copied to their Notion Check In row.
//   - Opening the page runs a sync, and so does "Sync Notion".
//
// Program week: each row shows "Week 6 of 12" — the week of their program
// the client is on at that check-in, from client_dashboard's onboard /
// offboard dates (same math as the portal's programTimeline()).
//
// Navigator: a sticky panel down the left lists the week's days with each
// client under them (time, name, week); clicking jumps to their row.
//
// Archive (scripts/client_checkin_archive.sql): after the check-in, the
// coach can archive a client's row for the week; it folds down to one line
// and "Reopen" brings it back. Saved as archived_at on the notes row; until
// that script is run it's kept in this browser only.
//
// Cancel (scripts/client_checkin_cancel.sql): when the coach and a client
// don't meet this week, "Cancel" marks the check-in cancelled; the row folds
// down to one line and "Undo" brings it back. Saved as cancelled_at; until
// that script is run it's kept in this browser only.
//
// Meeting time (scripts/client_checkin_meeting_time.sql): click a client's
// time chip (or "Set time") to change the date and time of their check-in
// when they move. Saved as meeting_at; it wins over the calendar and Notion,
// and "Use calendar" clears it. Until that script is run it's kept in this
// browser only.
(function () {
  var SUPABASE_URL = window.CC_SUPABASE_URL || 'https://datrgkjqwyfcbmtwwifm.supabase.co';
  var SUPABASE_KEY = window.CC_SUPABASE_KEY || 'sb_publishable_HrGR9fNaldor1FvDa0sDWA_VM3EPTZ9';
  var COACH_EMAIL = 'tywadebusiness@gmail.com';
  var FIELDS = [
    // Both are checklists (shared-todo-box.js): tick items off while you go
    // over their check-in. Only Objectives carry unfinished items to next week.
    { key:'wins',             label:'Wins',                placeholder:'What went well for them this week?', todo:true },
    { key:'coach_objectives', label:'Coach Agenda', placeholder:'What do you want to cover or push on?', todo:true, carry:true }
  ];
  var INACTIVE = { Graduated:1, Terminated:1 };
  // Same OAuth client and token function as the client portal's Calendar tab
  // (client-portal/portal.js → CALENDAR_CONFIG), so connecting there or here
  // connects both.
  var GOOGLE = {
    clientId: '976458437286-ufpguk5m0aoa3ob8ghjhf1bvqih747h0.apps.googleusercontent.com',
    scope: 'https://www.googleapis.com/auth/calendar.events email',
    tokenFunction: 'google-calendar-token'
  };
  var CAL_WEEKS_AHEAD = 6;

  var sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
  var $ = function(id){ return document.getElementById(id); };

  var user = null;
  var clients = [];     // { id, name, status, email, names: [lowercase full names], first }
  var week = null;      // 'YYYY-MM-DD' (Monday)
  var notes = {};       // client_id -> note row for `week`
  var notesWeek = null; // week `notes` holds; null while a week is loading
  var prevNotes = {};   // client_id -> same, for the week before
  var subs = {};        // client_id -> latest submission this week (the whole row)
  var preCallFields = window.CC_PRECALL ? window.CC_PRECALL.normalize(window.CC_PRECALL.defaults) : [];
  var DAY_OPEN_KEY = 'cn-day-open-v1';
  var dayOpen = loadDayOpen(); // 'week|day' -> true/false once the coach opens or folds a day (kept across reloads)
  function loadDayOpen(){
    try { var o = JSON.parse(localStorage.getItem(DAY_OPEN_KEY) || '{}'); return (o && typeof o === 'object') ? o : {}; }
    catch (e) { return {}; }
  }
  function saveDayOpen(){
    // Keep only the last ~10 weeks so this never grows without bound.
    var cutoff = new Date(Date.now() - 70 * 864e5).toISOString().slice(0, 10);
    Object.keys(dayOpen).forEach(function(k){ if (k.split('|')[0] < cutoff) delete dayOpen[k]; });
    try { localStorage.setItem(DAY_OPEN_KEY, JSON.stringify(dayOpen)); } catch (e) { /* storage off */ }
  }
  var ARCH_KEY = 'cn-archived-v1';  // fallback before client_checkin_archive.sql: 'week|client' -> true
  var localArch = (function(){ try { var o = JSON.parse(localStorage.getItem(ARCH_KEY) || '{}'); return (o && typeof o === 'object') ? o : {}; } catch (e) { return {}; } })();
  function saveLocalArch(){
    var cutoff = new Date(Date.now() - 70 * 864e5).toISOString().slice(0, 10);
    Object.keys(localArch).forEach(function(k){ if (k.split('|')[0] < cutoff) delete localArch[k]; });
    try { localStorage.setItem(ARCH_KEY, JSON.stringify(localArch)); } catch (e) { /* storage off */ }
  }
  var archCols = true;  // false until client_checkin_archive.sql has been run
  var CANCEL_KEY = 'cn-cancelled-v1';  // fallback before client_checkin_cancel.sql: 'week|client' -> true
  var localCancel = (function(){ try { var o = JSON.parse(localStorage.getItem(CANCEL_KEY) || '{}'); return (o && typeof o === 'object') ? o : {}; } catch (e) { return {}; } })();
  function saveLocalCancel(){
    var cutoff = new Date(Date.now() - 70 * 864e5).toISOString().slice(0, 10);
    Object.keys(localCancel).forEach(function(k){ if (k.split('|')[0] < cutoff) delete localCancel[k]; });
    try { localStorage.setItem(CANCEL_KEY, JSON.stringify(localCancel)); } catch (e) { /* storage off */ }
  }
  var cancelCols = true;  // false until client_checkin_cancel.sql has been run
  var TIME_KEY = 'cn-meeting-at-v1';  // fallback before client_checkin_meeting_time.sql: 'week|client' -> ISO time
  var localTime = (function(){ try { var o = JSON.parse(localStorage.getItem(TIME_KEY) || '{}'); return (o && typeof o === 'object') ? o : {}; } catch (e) { return {}; } })();
  function saveLocalTime(){
    var cutoff = new Date(Date.now() - 70 * 864e5).toISOString().slice(0, 10);
    Object.keys(localTime).forEach(function(k){ if (k.split('|')[0] < cutoff) delete localTime[k]; });
    try { localStorage.setItem(TIME_KEY, JSON.stringify(localTime)); } catch (e) { /* storage off */ }
  }
  var timeCols = true;  // false until client_checkin_meeting_time.sql has been run
  var timeEditing = null; // client_id whose time editor is open
  var ROW_FOLD_KEY = 'cn-row-fold-v1';
  var rowFold = (function(){ try { var o = JSON.parse(localStorage.getItem(ROW_FOLD_KEY) || '{}'); return (o && typeof o === 'object') ? o : {}; } catch (e) { return {}; } })(); // 'week|client' -> true while folded
  // A checked-in client starts folded; the coach can still open it (archOpen).
  var archOpen = {};  // 'week|client' -> true while a checked-in row is open
  function rowIsFolded(id){
    if (String($('cnSearch').value || '').trim()) return false;
    if (isArchived(id)) return !archOpen[week + '|' + id];
    return !!rowFold[week + '|' + id];
  }
  function setRowFold(row, fold){
    var id = row.getAttribute('data-client');
    if (row.classList.contains('is-checked')) { if (fold) delete archOpen[week + '|' + id]; else archOpen[week + '|' + id] = true; }
    else if (fold) rowFold[week + '|' + id] = true; else delete rowFold[week + '|' + id];
    var cutoff = new Date(Date.now() - 70 * 864e5).toISOString().slice(0, 10);
    Object.keys(rowFold).forEach(function(k){ if (k.split('|')[0] < cutoff) delete rowFold[k]; });
    try { localStorage.setItem(ROW_FOLD_KEY, JSON.stringify(rowFold)); } catch (e) { /* storage off */ }
    row.classList.toggle('is-folded', fold);
    var b = row.querySelector('[data-row-toggle]'); if (b) b.setAttribute('aria-expanded', String(!fold));
    var body = row.querySelector('.cn-row-body'); if (body) body.hidden = fold;
    if (!fold && window.ccNoteBox) row.querySelectorAll('[data-note-box]').forEach(function(ta){ window.ccNoteBox.fit(ta); });
  }
  var clientCals = {};  // client_id -> { connected, synced_at } (their own calendar, see client_calendar_snapshot.sql)
  var dash = {};        // client_id -> client_dashboard row (onboard_date / offboard_date / week_now / week_total)
  var pauseRow = {};    // client_id -> client_status row (paused_at / pauses, scripts/client_pause.sql)
  // Milestone forms: same colors and default weeks as PROGRAM_FORMS in
  // client-portal/portal.js. ink = a darker shade, for white text on top.
  // The coach's saved weeks (form_settings pf_*) replace these on load.
  var MILESTONES = [
    { key:'midpoint',    label:'Midpoint check-in',   color:'#f58b1c', ink:'#a5560a', mode:'half',       weeks:0 },
    { key:'renewal',     label:'Next phase planning', color:'#aa70d7', ink:'#7a45a3', mode:'before_end', weeks:2 },
    { key:'offboarding', label:'Program reflection',  color:'#f02348', ink:'#c01a38', mode:'before_end', weeks:0 }
  ];
  var timers = {};      // client_id -> debounce timer
  var pending = {};     // client_id -> true while unsaved
  var loadSeq = 0;
  var schedCols = true; // false until client_checkin_scheduling.sql has been run
  var bridgeCols = true; // false until notion_bridge.sql has been run
  var onNotion = {};     // client_id -> true while they still use Notion
  var prep = {};         // client_id -> { talking_points, source_title, source_url } for `week`
  var prepTimers = {};
  var sync = { running:false, at:null, msg:'', error:'' };

  // Coach's Google Calendar.
  var cal = {
    status: 'off',      // off | loading | on | error
    email: '', token: null, exp: 0,
    server: null,       // google-calendar-token deployed? null = unknown
    error: '',
    week: null,         // week the meetings below were loaded for
    byClient: {}        // client_id -> { thisWeek, next, series }
  };
  var calSeq = 0;

  // ─── helpers ────────────────────────────────────────────────────────────
  function esc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){ return { '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]; }); }
  function dayKey(d){ return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0'); }
  function parseKey(k){ var p = k.split('-').map(Number); return new Date(p[0], p[1]-1, p[2]); }
  function mondayOf(d){ var x = new Date(d); x.setHours(0,0,0,0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; }
  function shiftWeek(k, n){ var d = parseKey(k); d.setDate(d.getDate() + 7 * n); return dayKey(d); }
  function thisWeek(){ return dayKey(mondayOf(new Date())); }
  // Last week's checklist as plain lines for the "Last week:" hint.
  function prevShown(text){ return String(text || '').replace(/^☐ /gm, '• ').replace(/^☑ /gm, '✓ '); }
  function carryOver(text){ return window.ccTodoBox ? window.ccTodoBox.openOnly(text) : String(text || ''); }
  function hasNote(n){ return !!(n && (String(n.wins || '').trim() || String(n.coach_objectives || '').trim())); }
  function blankNote(){ return { wins:'', coach_objectives:'', calendar_reviewed:false, next_scheduled:null, checkin_at:null, meeting_at:null, updated_at:null, notion_pushed_at:null, archived_at:null, cancelled_at:null }; }
  // Their pre-call form for the week, marked reviewed (here or on their
  // Check-ins tab in the portal; Notion "Done" also counts).
  function isSubReviewed(id){ return !!(subs[id] && /^(reviewed|done)$/i.test(subs[id].status || '')); }
  function reviewBtn(id){
    if (!subs[id]) return '';
    var on = isSubReviewed(id);
    return '<button type="button" class="cn-revbtn' + (on ? ' is-on' : '') + '" data-review="' + (on ? '0' : '1') + '" aria-pressed="' + on + '"'
      + ' title="' + (on ? 'Reviewed. Click to mark it not reviewed' : 'One click: you’ve reviewed their check-in') + '">'
      + (on ? '✓ Reviewed' : 'Mark reviewed') + '</button>';
  }
  function isArchived(id){ return archCols ? !!(notes[id] && notes[id].archived_at) : !!localArch[week + '|' + id]; }
  function isCancelled(id){ return cancelCols ? !!(notes[id] && notes[id].cancelled_at) : !!localCancel[week + '|' + id]; }
  // Archived or cancelled: the row is folded to one line and done for the week.
  function isClosed(id){ return isArchived(id) || isCancelled(id); }
  function closedMark(id){ return isCancelled(id) ? ' ✕' : isArchived(id) ? ' ✓' : ''; }
  function noteFor(id){ return notes[id] || (notes[id] = blankNote()); }
  function norm(s){ return String(s || '').toLowerCase().replace(/\s+/g, ' ').trim(); }
  function fmtWhen(d){
    return d.toLocaleDateString(undefined, { weekday:'short', month:'short', day:'numeric' })
      + ' · ' + d.toLocaleTimeString(undefined, { hour:'numeric', minute:'2-digit' });
  }
  function fmtAgo(d){
    var days = Math.floor((Date.now() - d.getTime()) / 864e5);
    return days <= 0 ? 'today' : days === 1 ? 'yesterday' : days + ' days ago';
  }

  // Calendar booked → ticked, unless the coach ticked / unticked it by hand.
  function calFresh(){ return cal.status === 'on' && cal.week === week; }
  function nextMeeting(id){ var m = calFresh() && cal.byClient[id]; return m && m.next; }
  function isScheduled(id){
    var n = notes[id];
    if (n && n.next_scheduled != null) return !!n.next_scheduled;
    return !!nextMeeting(id);
  }
  function isReviewed(id){ return !!(notes[id] && notes[id].calendar_reviewed); }

  // ─── auth gate ──────────────────────────────────────────────────────────
  async function boot(){
    var { data: { session } } = await sb.auth.getSession();
    if (!session) return gate('Sign in to continue', 'Check-in notes are for the coach. Sign in through the client portal, then come back here.');
    user = session.user;
    var { data: profile } = await sb.from('profiles').select('role').eq('id', user.id).maybeSingle();
    var coach = (profile && profile.role === 'coach') || user.email === COACH_EMAIL;
    if (!coach) return gate('Coach only', 'This page is where your coach keeps their check-in notes. Your check-ins live in your client portal.');

    var res = await Promise.all([
      sb.from('profiles').select('id, full_name, preferred_name, email, role'),
      // '*' so pause columns (client_pause.sql) come along when they exist.
      sb.from('client_status').select('*'),
      sb.from('client_calendar_connections').select('client_id, connected, synced_at'),
      sb.from('client_notion_bridge').select('client_id, on_notion'),
      sb.from('form_settings').select('fields').eq('key', 'pre_call').maybeSingle(),
      // Program dates, for "Week 6 of 12" (same source as the portal's route header).
      sb.from('client_dashboard').select('*'),
      // Which week each milestone form falls in, for the track by the name.
      sb.from('form_settings').select('key, fields').in('key', MILESTONES.map(function(m){ return 'pf_' + m.key; }))
    ]);
    (res[6].data || []).forEach(function(r){
      var due = r.fields && r.fields.due, m = MILESTONES.filter(function(x){ return 'pf_' + x.key === r.key; })[0];
      if (!m || !due) return;
      if (due.mode === 'half' || due.mode === 'before_end') m.mode = due.mode;
      if (isFinite(parseInt(due.weeks, 10))) m.weeks = Math.max(0, Math.min(52, parseInt(due.weeks, 10)));
    });
    (res[5].data || []).forEach(function(r){ dash[r.client_id] = r; });
    // The coach's current wording of the check-in questions (see form.js).
    if (window.CC_PRECALL && res[4].data && res[4].data.fields) preCallFields = window.CC_PRECALL.normalize(res[4].data.fields);
    (res[3].data || []).forEach(function(r){ if (r.on_notion) onNotion[r.client_id] = true; });
    var statusBy = {};
    (res[1].data || []).forEach(function(r){ statusBy[r.client_id] = r.status || ''; pauseRow[r.client_id] = r; });
    (res[2].data || []).forEach(function(r){
      if (!r.connected) return;
      var c = clientCals[r.client_id] || (clientCals[r.client_id] = { connected:true, synced_at:null });
      var t = r.synced_at ? new Date(r.synced_at) : null;
      if (t && (!c.synced_at || t > c.synced_at)) c.synced_at = t;
    });
    clients = (res[0].data || []).filter(function(p){ return p.role !== 'coach' && p.email !== COACH_EMAIL; }).map(function(p){
      var names = [p.full_name, p.preferred_name].map(norm).filter(Boolean);
      return {
        id: p.id, name: p.preferred_name || p.full_name || p.email || 'Client', status: statusBy[p.id] || '',
        email: norm(p.email), names: names, firsts: names.map(function(n){ return n.split(' ')[0]; })
      };
    }).sort(function(a, b){ return a.name.localeCompare(b.name); });

    var q = new URLSearchParams(location.search).get('week');
    week = q && /^\d{4}-\d{2}-\d{2}$/.test(q) ? dayKey(mondayOf(parseKey(q))) : thisWeek();

    $('cnLoading').hidden = true;
    $('cnApp').hidden = false;
    if (window.CheckinForm) window.CheckinForm.start(sb);   // Form tab (form.js)
    if (window.CheckinImport) window.CheckinImport.start(sb, { before: flushAll, after: loadWeek });   // import.js
    if (window.CheckinAssign) window.CheckinAssign.start(sb, {   // assign.js
      programWeek: function(id){ var pw = programWeek(id); return pw && pw.num || null; },
      status: setStatus,
      assigned: addReviewObjective,
      clients: function(){ return clients.filter(function(c){ return !INACTIVE[c.status] && !isPausedIdle(c); }); },
      hasObjective: hasObjective,
      addObjective: addObjective,
      jump: function(id){
        // Hidden by the search or filter: clear those first.
        if (!document.querySelector('.cn-row[data-client="' + id + '"]')) { $('cnSearch').value = ''; $('cnFilter').value = ''; renderList(); }
        navJump(id);
      },
      auditClosed: function(){ $('cnAuditBtn').setAttribute('aria-expanded', 'false'); }
    });
    renderCalBar();
    await loadWeek();
    calResume();
    runSync(true);
  }

  function gate(title, body, hideLink){
    $('cnLoading').hidden = true;
    $('cnGateTitle').textContent = title;
    $('cnGateBody').textContent = body;
    $('cnGateLink').hidden = !!hideLink;
    $('cnGate').hidden = false;
  }

  // ─── data ───────────────────────────────────────────────────────────────
  function notesQuery(wk, withSched, withBridge, withArch, withTime, withCancel){
    return sb.from('client_checkin_coach_notes')
      .select('client_id, week_start, wins, coach_objectives' + (withSched ? ', calendar_reviewed, next_scheduled' : '')
        + (withBridge ? ', checkin_at, updated_at, notion_pushed_at' : '') + (withArch ? ', archived_at' : '') + (withTime ? ', meeting_at' : '') + (withCancel ? ', cancelled_at' : ''))
      .in('week_start', [wk, shiftWeek(wk, -1)]);
  }

  async function loadWeek(){
    var seq = ++loadSeq;
    var wk = week;
    notesWeek = null;
    writeWeekParam();
    renderWeekBar();
    $('cnList').innerHTML = '<p class="cn-empty">Loading…</p>';
    var from = parseKey(wk), to = parseKey(shiftWeek(wk, 1));
    var res = await Promise.all([
      notesQuery(wk, schedCols, bridgeCols, archCols, timeCols, cancelCols),
      sb.from('client_pre_call_submissions').select('*')
        .gte('submitted_at', from.toISOString()).lt('submitted_at', to.toISOString()).order('submitted_at', { ascending:false }),
      sb.from('client_checkin_prep').select('client_id, talking_points, source_title, source_url').eq('week_start', wk)
    ]);
    // These columns come from separate scripts; work without them.
    if (res[0].error && cancelCols && /cancelled_at/.test(res[0].error.message || '')) {
      cancelCols = false;
      res[0] = await notesQuery(wk, schedCols, bridgeCols, archCols, timeCols, false);
    }
    if (res[0].error && timeCols && /meeting_at/.test(res[0].error.message || '')) {
      timeCols = false;
      res[0] = await notesQuery(wk, schedCols, bridgeCols, archCols, false, cancelCols);
    }
    if (res[0].error && archCols && /archived_at/.test(res[0].error.message || '')) {
      archCols = false;
      res[0] = await notesQuery(wk, schedCols, bridgeCols, false, timeCols, cancelCols);
    }
    if (res[0].error && bridgeCols && /checkin_at|notion_pushed_at/.test(res[0].error.message || '')) {
      bridgeCols = false;
      res[0] = await notesQuery(wk, schedCols, false, archCols, timeCols, cancelCols);
    }
    if (res[0].error && schedCols && /calendar_reviewed|next_scheduled/.test(res[0].error.message || '')) {
      schedCols = false;
      $('cnBanner').hidden = false;
      res[0] = await notesQuery(wk, false, bridgeCols, archCols, timeCols, cancelCols);
    }
    if (seq !== loadSeq) return;
    if (res[0].error) {
      $('cnApp').hidden = true;
      gate('Notes not set up yet', 'Run scripts/client_checkin_coach_notes.sql in the Supabase SQL editor, then reload. (' + res[0].error.message + ')', true);
      return;
    }
    notes = {}; prevNotes = {}; subs = {}; prep = {}; timeEditing = null;
    (res[0].data || []).forEach(function(r){
      var n = {
        wins: r.wins || '', coach_objectives: r.coach_objectives || '',
        calendar_reviewed: !!r.calendar_reviewed, next_scheduled: r.next_scheduled == null ? null : !!r.next_scheduled,
        checkin_at: r.checkin_at || null, updated_at: r.updated_at || null, notion_pushed_at: r.notion_pushed_at || null,
        archived_at: r.archived_at || null, meeting_at: r.meeting_at || null, cancelled_at: r.cancelled_at || null
      };
      if (r.week_start === wk) notes[r.client_id] = n; else prevNotes[r.client_id] = n;
    });
    (res[1].data || []).forEach(function(r){ if (!subs[r.client_id]) subs[r.client_id] = r; });
    (res[2].data || []).forEach(function(r){ prep[r.client_id] = r; });
    notesWeek = wk;
    renderList();
    if (cal.status === 'on' && cal.week !== wk) calLoad();
  }

  async function save(clientId){
    var n = notes[clientId] || blankNote();
    var wk = week;
    setStatus(clientId, 'Saving…');
    var row = { client_id: clientId, week_start: wk, wins: n.wins, coach_objectives: n.coach_objectives, updated_at: new Date().toISOString() };
    if (schedCols) { row.calendar_reviewed = !!n.calendar_reviewed; row.next_scheduled = n.next_scheduled; }
    if (archCols) row.archived_at = n.archived_at || null;
    if (timeCols) row.meeting_at = n.meeting_at || null;
    if (cancelCols) row.cancelled_at = n.cancelled_at || null;
    var { error } = await sb.from('client_checkin_coach_notes').upsert(row, { onConflict: 'client_id,week_start' });
    if (!error) delete pending[clientId];
    if (wk !== week) return !error;
    if (error) { setStatus(clientId, 'Not saved — ' + error.message, true); return false; }
    n.updated_at = new Date().toISOString();
    setStatus(clientId, onNotion[clientId] ? 'Saved · copies to Notion on the next sync' : 'Saved');
    renderStats();
    return true;
  }

  // ─── Message everyone: one note added to every current client's Coach's
  // Objectives for the week shown. Added as a new line at the end; a client
  // whose objectives already contain it is skipped, so pressing it twice
  // doesn't double it up.
  function bcNorm(s){ return String(s || '').replace(/^\s*[•*-]\s*/gm, '').replace(/\s+/g, ' ').trim().toLowerCase(); }
  function bcToggle(open){
    $('cnBc').hidden = !open;
    $('cnBcBtn').setAttribute('aria-expanded', String(open));
    if (open) { $('cnBcLog').textContent = ''; $('cnBcText').focus(); }
  }
  async function bcRun(){
    var text = $('cnBcText').value.replace(/\s+$/, '').replace(/^\s*\n/, '');
    if (!text.trim()) { $('cnBcLog').textContent = 'Write something first.'; $('cnBcText').focus(); return; }
    var targets = clients.filter(function(c){ return !INACTIVE[c.status]; });
    if (!targets.length) { $('cnBcLog').textContent = 'No current clients.'; return; }
    var wk = week;
    var label = $('cnWeekLabel').textContent.trim();
    if (!confirm('Add this to the Coach Agenda of all ' + targets.length + ' current clients' + (label ? ' for ' + label : '') + '?')) return;
    $('cnBcRun').disabled = true;
    $('cnBcLog').textContent = 'Adding…';
    await flushAll();
    if (wk !== week) { $('cnBcRun').disabled = false; $('cnBcLog').textContent = ''; return; }
    var key = bcNorm(text), added = [], skipped = 0;
    targets.forEach(function(c){
      var n = noteFor(c.id);
      var cur = String(n.coach_objectives || '');
      if (key && bcNorm(cur).indexOf(key) !== -1) { skipped++; return; }
      n.coach_objectives = cur.replace(/\s+$/, '') ? cur.replace(/\s+$/, '') + '\n' + text : text;
      added.push(c.id);
    });
    var ok = await Promise.all(added.map(save));
    var failed = ok.filter(function(x){ return !x; }).length;
    if (wk === week) renderList();
    $('cnBcRun').disabled = false;
    $('cnBcLog').textContent = 'Added to ' + (added.length - failed) + ' client' + (added.length - failed === 1 ? '' : 's')
      + (skipped ? ' · ' + skipped + ' already had it' : '')
      + (failed ? ' · ' + failed + ' didn\'t save, try again' : '') + '.';
    if (!failed) $('cnBcText').value = '';
  }
  $('cnBcBtn').addEventListener('click', function(){ bcToggle($('cnBc').hidden); });
  $('cnBcClose').addEventListener('click', function(){ bcToggle(false); });
  $('cnBcRun').addEventListener('click', bcRun);

  // ─── Audit assignments (assign.js): runs only when the coach asks for it.
  $('cnAuditBtn').addEventListener('click', function(){
    var box = $('cnAudit');
    if (!box.hidden) { box.hidden = true; $('cnAuditBtn').setAttribute('aria-expanded', 'false'); return; }
    if (!window.CheckinAssign) return;
    $('cnAuditBtn').setAttribute('aria-expanded', 'true');
    window.CheckinAssign.audit(box, clients.filter(function(c){ return !INACTIVE[c.status]; }));
  });

  // Claude's talking points (coach only; the Monday scheduled run writes them).
  async function savePrep(clientId){
    var p = prep[clientId] || { talking_points:'' };
    var wk = week;
    var { error } = await sb.from('client_checkin_prep').upsert(
      { client_id: clientId, week_start: wk, talking_points: p.talking_points, updated_at: new Date().toISOString() },
      { onConflict: 'client_id,week_start' });
    if (wk !== week) return;
    setStatus(clientId, error ? 'Talking points not saved — ' + error.message : 'Saved', !!error);
  }

  // ─── Talking points → Coach's Objectives. Each bullet Claude suggests has
  // a box; ticking it adds the bullet to the client's Objectives for the
  // week (as an open item) and takes it out of the talking points for good,
  // so it doesn't come back even after it's reworded in Objectives. A line
  // like "(from meeting on Dec 2)" is a note about where the points came
  // from, not a point: it shows as small grey text with no box.
  var TP_BULLET = /^\s*(?:[•*\-–]|\d+[.)]|☐|☑|\[[ x]\])\s*/i;
  function tpIsNote(line){
    var t = String(line || '').replace(TP_BULLET, '').trim();
    return /^\(.*\)$/.test(t) || /^\(?\s*(?:from|based on|source:?)\s+(?:the\s+|your\s+|last\s+)?(?:meeting|call|session|fathom)\b/i.test(t);
  }
  function tpLines(text){
    return String(text || '').split('\n').map(function(raw){
      return { raw: raw, text: raw.replace(TP_BULLET, '').trim(), note: tpIsNote(raw) };
    }).filter(function(l){ return l.text; });
  }
  function tpItems(text){
    return tpLines(text).filter(function(l){ return !l.note; }).map(function(l){ return l.text; });
  }
  function tpNotes(text){
    return tpLines(text).filter(function(l){ return l.note; }).map(function(l){ return l.text.replace(/^\((.*)\)$/, '$1').trim(); });
  }
  function tpKey(s){ return bcNorm(s).replace(/^(☐|☑|\[[ x]\])\s*/i, ''); }
  function objItems(text){
    return window.ccTodoBox ? window.ccTodoBox.parse(text)
      : String(text || '').split('\n').map(function(l){ return { text: l.trim(), done: false }; }).filter(function(i){ return i.text; });
  }
  function objSerialize(items){
    return window.ccTodoBox ? window.ccTodoBox.serialize(items)
      : items.map(function(i){ return (i.done ? '☑ ' : '☐ ') + i.text; }).join('\n');
  }
  function tpInObjectives(id, text){
    var key = tpKey(text);
    return objItems(noteFor(id).coach_objectives).some(function(i){ return tpKey(i.text) === key; });
  }
  function tpListHtml(id){
    var text = prep[id] && prep[id].talking_points;
    var all = tpItems(text), notes = tpNotes(text);
    if (!all.length && !notes.length) return '';
    // Points already in Objectives (moved before this change) stay hidden.
    var shown = all.map(function(t, i){ return { t: t, i: i }; }).filter(function(x){ return !tpInObjectives(id, x.t); });
    var h = shown.length
      ? '<p class="cn-tp-help">Tick a point to move it to Coach Agenda.</p><ul class="cn-tp-list">'
        + shown.map(function(x){
          return '<li class="cn-tp-item"><label><input type="checkbox" data-tp-move="' + x.i + '" />'
            + '<span>' + esc(x.t) + '</span></label></li>';
        }).join('') + '</ul>'
      : '<p class="cn-tp-help">All talking points are in Coach Agenda.</p>';
    if (notes.length) h += notes.map(function(n){ return '<p class="cn-tp-note">' + esc(n) + '</p>'; }).join('');
    return h;
  }
  function refreshTpList(id){
    var el = document.querySelector('.cn-row[data-client="' + id + '"] [data-tp-list]');
    if (el) el.innerHTML = tpListHtml(id);
  }
  function tpMove(id, idx){
    var p = prep[id];
    var text = tpItems(p && p.talking_points)[idx];
    if (!text) return;
    var n = noteFor(id), key = tpKey(text);
    var items = objItems(n.coach_objectives);
    if (!items.some(function(i){ return tpKey(i.text) === key; })) items.push({ text: text, done: false });
    n.coach_objectives = objSerialize(items);
    var ta = document.querySelector('.cn-row[data-client="' + id + '"] [data-field="coach_objectives"]');
    if (ta) {
      ta.value = n.coach_objectives;
      if (window.ccTodoBox) window.ccTodoBox.sync(ta);
      // The "Copy unfinished" button only makes sense on an empty list.
      var cp = ta.closest('.cn-field').querySelector('[data-copy]');
      if (cp && n.coach_objectives.trim()) cp.remove();
    }
    // Take the point out of the talking points themselves.
    var k = -1;
    p.talking_points = String(p.talking_points || '').split('\n').filter(function(raw){
      var t = raw.replace(TP_BULLET, '').trim();
      if (!t || tpIsNote(raw)) return true;
      k++;
      return k !== idx;
    }).join('\n').replace(/^\n+|\n+$/g, '');
    var tpta = document.querySelector('.cn-row[data-client="' + id + '"] [data-prep]');
    if (tpta) tpta.value = p.talking_points;
    clearTimeout(prepTimers[id]); delete prepTimers[id];
    savePrep(id);
    refreshTpList(id);
    refreshWork(id);
    queueSave(id, 0);
  }

  // Assigning homework from the Assignments strip (or the audit) adds
  // "Review assignment G.2" to that client's Coach's Objectives for the week
  // on screen, so it's checked on the next call.
  function addReviewObjective(id, code, title){ addObjective(id, 'Review assignment ' + (code || title)); }

  // Is any of these lines already an objective for the week on screen?
  function hasObjective(id, texts){
    var keys = texts.map(tpKey);
    return objItems(notes[id] && notes[id].coach_objectives).some(function(i){ return keys.indexOf(tpKey(i.text)) !== -1; });
  }
  function refreshWork(id){ if (window.CheckinAssign) window.CheckinAssign.refreshWork(id); }

  // Adds one open item to a client's Objectives. False while a week is still
  // loading: `notes` isn't that week's yet, and saving would overwrite it.
  function addObjective(id, text){
    if (notesWeek !== week) return false;
    var n = noteFor(id), key = tpKey(text);
    var items = objItems(n.coach_objectives);
    if (items.some(function(i){ return tpKey(i.text) === key; })) return true;
    items.push({ text: text, done: false });
    n.coach_objectives = objSerialize(items);
    var ta = document.querySelector('.cn-row[data-client="' + id + '"] [data-field="coach_objectives"]');
    if (ta) {
      ta.value = n.coach_objectives;
      if (window.ccTodoBox) window.ccTodoBox.sync(ta);
      var cp = ta.closest('.cn-field').querySelector('[data-copy]');
      if (cp) cp.remove();
    }
    refreshTpList(id);
    refreshWork(id);
    queueSave(id, 0);
    return true;
  }

  async function setOnNotion(clientId, on){
    if (on) onNotion[clientId] = true; else delete onNotion[clientId];
    var { error } = await sb.from('client_notion_bridge').upsert(
      { client_id: clientId, on_notion: !!on, updated_at: new Date().toISOString() }, { onConflict: 'client_id' });
    if (error) { setStatus(clientId, 'Not saved — ' + error.message, true); return; }
    setStatus(clientId, on ? 'On Notion: notes copy to their Notion Check In' : 'Portal only: nothing is copied to Notion');
  }

  // ─── Notion sync (notion-checkins → action "sync") ──────────────────────
  async function runSync(quiet){
    if (sync.running) return;
    sync.running = true; sync.error = ''; renderSyncBar();
    try {
      await flushAll();
      var r = await sb.functions.invoke('notion-checkins', { body: { action: 'sync', days: 21 } });
      if (r.error) {
        var msg = r.error.message;
        try { var j = await r.error.context.json(); if (j && j.error) msg = j.error; } catch (e) { /* not json */ }
        throw new Error(msg);
      }
      if (r.data && r.data.error) throw new Error(r.data.error);
      var d = r.data || {};
      var got = 0;
      ['checkin', 'precall'].forEach(function(k){ var t = d[k]; if (t && !t.error) got += (t.created || 0) + (t.updated || 0); });
      var errs = (d.push_errors || []).concat(['checkin', 'precall'].map(function(k){ return d[k] && d[k].error; }).filter(Boolean));
      sync.at = new Date();
      sync.msg = got + ' updated from Notion · ' + (d.pushed || 0) + ' copied to Notion';
      if (errs.length) sync.error = errs.slice(0, 3).join(' · ');
      var typing = document.activeElement && document.activeElement.closest && document.activeElement.closest('#cnList');
      if (!Object.keys(pending).length && !Object.keys(prepTimers).length && !typing) await loadWeek();
    } catch (e) {
      sync.error = (e && e.message) || 'Sync failed.';
    } finally {
      sync.running = false;
      renderSyncBar();
    }
  }

  function renderSyncBar(){
    var el = $('cnSync'); if (!el) return;
    var h;
    if (sync.running) h = '<span class="cn-cal-dot"></span><span>Syncing with Notion…</span>';
    else if (sync.at) h = '<span class="cn-cal-dot ' + (sync.error ? 'is-error' : 'is-on') + '"></span><span>Notion synced '
      + esc(sync.at.toLocaleTimeString(undefined, { hour:'numeric', minute:'2-digit' })) + ' · ' + esc(sync.msg) + '</span>';
    else h = '<span class="cn-cal-dot' + (sync.error ? ' is-error' : '') + '"></span><span>Notion sync runs every 10 minutes.</span>';
    if (sync.error) h += '<span class="cn-hint is-error">' + esc(sync.error) + '</span>';
    h += '<button type="button" class="cn-linkbtn" data-sync' + (sync.running ? ' disabled' : '') + '>Sync Notion</button>';
    el.innerHTML = h;
  }

  async function flushAll(){
    Object.keys(prepTimers).forEach(function(id){ clearTimeout(prepTimers[id]); delete prepTimers[id]; savePrep(id); });
    var ids = Object.keys(timers);
    ids.forEach(function(id){ clearTimeout(timers[id]); delete timers[id]; });
    await Promise.all(Object.keys(pending).map(save));
  }

  // ─── coach's Google Calendar ────────────────────────────────────────────
  // Connecting works like the portal's Calendar tab: one Google approval,
  // then the google-calendar-token Edge Function keeps it alive. The token is
  // cached under the same key the portal uses, so either page picks it up.
  function cacheKey(){ return 'cc_gcal_token_' + (user && user.id || ''); }
  function remember(token, expiresIn, email){
    cal.token = token;
    cal.exp = Date.now() + (Number(expiresIn) || 3600) * 1000;
    if (email) cal.email = email;
    try { localStorage.setItem(cacheKey(), JSON.stringify({ t:token, e:cal.exp, m:cal.email || '' })); } catch (e) { /* storage off */ }
  }
  function forget(){
    cal.token = null; cal.exp = 0;
    try { localStorage.removeItem(cacheKey()); } catch (e) { /* storage off */ }
  }

  async function serverCall(body){
    if (cal.server === false) return null;
    try {
      var r = await sb.functions.invoke(GOOGLE.tokenFunction, { body: body });
      if (r.error || !r.data) {
        var st = r.error && r.error.context && r.error.context.status;
        if (st === 404) cal.server = false;
        return null;
      }
      cal.server = true;
      return r.data;
    } catch (e) { return null; }
  }

  async function accessToken(){
    if (cal.token && cal.exp - Date.now() > 60 * 1000) return cal.token;
    var d = await serverCall({ action:'token' });
    if (d && d.access_token) { remember(d.access_token, d.expires_in, d.email); return d.access_token; }
    return null;
  }

  async function calResume(){
    try {
      var c = JSON.parse(localStorage.getItem(cacheKey()) || 'null');
      if (c && c.t && c.e - Date.now() > 2 * 60 * 1000) { cal.token = c.t; cal.exp = c.e; cal.email = c.m || ''; }
    } catch (e) { /* storage off */ }
    cal.status = 'loading'; renderCalBar();
    var token = await accessToken();
    if (!token) { cal.status = 'off'; renderCalBar(); return; }
    calLoad();
  }

  function gisReady(){ return window.google && google.accounts && google.accounts.oauth2; }

  function requestCode(){
    return new Promise(function(resolve, reject){
      google.accounts.oauth2.initCodeClient({
        client_id: GOOGLE.clientId, scope: GOOGLE.scope, ux_mode: 'popup',
        login_hint: cal.email || COACH_EMAIL,
        callback: function(resp){ resp && resp.code ? resolve(resp.code) : reject(new Error((resp && (resp.error_description || resp.error)) || 'No code returned.')); },
        error_callback: function(err){ reject(new Error((err && err.message) || 'Google sign-in was closed.')); }
      }).requestCode();
    });
  }

  function requestTokenPopup(){
    return new Promise(function(resolve, reject){
      var client = google.accounts.oauth2.initTokenClient({
        client_id: GOOGLE.clientId, scope: GOOGLE.scope,
        callback: function(resp){ resp && resp.access_token ? resolve(resp) : reject(new Error((resp && resp.error) || 'No access token returned.')); },
        error_callback: function(err){ reject(new Error((err && err.message) || 'Google sign-in was closed.')); }
      });
      client.requestAccessToken({ prompt: '', login_hint: cal.email || COACH_EMAIL });
    });
  }

  async function calConnect(){
    if (!gisReady()) { cal.status = 'error'; cal.error = 'Google sign-in is still loading — try again in a moment.'; renderCalBar(); return; }
    cal.status = 'loading'; cal.error = ''; renderCalBar();
    try {
      if (cal.server !== false) {
        var code = await requestCode();
        var d = await serverCall({ action:'exchange', code: code });
        if (d && d.access_token) { remember(d.access_token, d.expires_in, d.email); return calLoad(); }
        if (d && d.error) throw new Error(d.error === 'calendar_scope_missing' ? 'Calendar access wasn’t allowed — tick the calendar box when Google asks.' : d.error);
      }
      // Token function not deployed: an hour-long browser-only token.
      var resp = await requestTokenPopup();
      remember(resp.access_token, resp.expires_in);
      calLoad();
    } catch (e) {
      cal.status = 'error'; cal.error = (e && e.message) || 'Couldn’t connect Google Calendar.'; renderCalBar();
    }
  }

  async function gapi(token, path){
    var r = await fetch('https://www.googleapis.com/calendar/v3/' + path, { headers: { Authorization: 'Bearer ' + token } });
    if (r.status === 401) { var e = new Error('reconnect'); e.status = 401; throw e; }
    if (!r.ok) throw new Error('Google Calendar said ' + r.status);
    return r.json();
  }

  async function fetchEvents(token, from, to){
    var out = [], pageToken = '';
    for (var i = 0; i < 5; i++) {
      var d = await gapi(token, 'calendars/primary/events?singleEvents=true&orderBy=startTime&maxResults=250'
        + '&timeMin=' + encodeURIComponent(from.toISOString()) + '&timeMax=' + encodeURIComponent(to.toISOString())
        + (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : ''));
      out = out.concat(d.items || []);
      if (!d.nextPageToken) break;
      pageToken = d.nextPageToken;
    }
    return out;
  }

  // Which client is this meeting with? A guest's email first, then the
  // "Name x Tyler" title. Anything else (gym, writing blocks…) is skipped.
  function matchClient(ev){
    var emails = (ev.attendees || []).map(function(a){ return norm(a.email); }).filter(function(e){ return e && e !== COACH_EMAIL; });
    for (var i = 0; i < emails.length; i++) {
      var byEmail = clients.filter(function(c){ return c.email && c.email === emails[i]; });
      if (byEmail.length === 1) return byEmail[0];
    }
    var title = norm(ev.summary);
    var m = title.match(/^(.+?)\s+(?:x|<>|\/|&)\s+tyler\b/) || title.match(/^tyler(?:\s+wade)?\s+(?:x|<>|\/|&)\s+(.+)$/);
    if (!m) return null;
    var who = m[1].replace(/[^a-z' -]/g, '').trim();
    if (!who) return null;
    var full = clients.filter(function(c){ return c.names.indexOf(who) !== -1; });
    if (full.length === 1) return full[0];
    var first = who.split(' ')[0];
    var byFirst = clients.filter(function(c){ return c.firsts.indexOf(first) !== -1; });
    if (byFirst.length > 1) {
      // Two clients share a first name: an active one, or a last-name hint.
      var narrowed = byFirst.filter(function(c){ return c.names.some(function(n){ return n.indexOf(who) === 0; }); });
      if (narrowed.length === 1) return narrowed[0];
      var active = byFirst.filter(function(c){ return !INACTIVE[c.status]; });
      if (active.length === 1) return active[0];
    }
    return byFirst.length === 1 ? byFirst[0] : null;
  }

  var DAYS = { MO:'Mon', TU:'Tue', WE:'Wed', TH:'Thu', FR:'Fri', SA:'Sat', SU:'Sun' };
  function describeSeries(master){
    var rule = (master.recurrence || []).filter(function(r){ return /^RRULE:/.test(r); })[0];
    if (!rule || !master.start || !master.start.dateTime) return '';
    var p = {};
    rule.slice(6).split(';').forEach(function(kv){ var x = kv.split('='); p[x[0]] = x[1]; });
    var n = Number(p.INTERVAL || 1);
    var freq = p.FREQ === 'WEEKLY' ? (n === 1 ? 'Weekly' : 'Every ' + n + ' weeks')
      : p.FREQ === 'MONTHLY' ? (n === 1 ? 'Monthly' : 'Every ' + n + ' months')
      : p.FREQ === 'DAILY' ? (n === 1 ? 'Daily' : 'Every ' + n + ' days') : 'Repeats';
    var start = new Date(master.start.dateTime);
    var days = p.BYDAY ? p.BYDAY.split(',').map(function(d){ return DAYS[d.slice(-2)] || d; }).join(' & ')
      : start.toLocaleDateString(undefined, { weekday:'short' });
    return freq + ' · ' + days + ' ' + start.toLocaleTimeString(undefined, { hour:'numeric', minute:'2-digit' });
  }

  function toMeeting(ev){
    var start = new Date(ev.start.dateTime);
    var orig = ev.originalStartTime && ev.originalStartTime.dateTime ? new Date(ev.originalStartTime.dateTime) : null;
    return {
      start: start,
      seriesId: ev.recurringEventId || '',
      movedFrom: orig && Math.abs(orig - start) > 60 * 1000 ? orig : null,
      link: ev.htmlLink || ''
    };
  }

  async function calLoad(){
    var seq = ++calSeq;
    var wk = week;
    cal.status = 'loading'; cal.error = ''; renderCalBar();
    try {
      var token = await accessToken();
      if (!token) throw Object.assign(new Error('reconnect'), { status: 401 });
      var from = parseKey(wk), nextMon = parseKey(shiftWeek(wk, 1)), to = parseKey(shiftWeek(wk, CAL_WEEKS_AHEAD));
      var events = await fetchEvents(token, from, to);
      var byClient = {};
      events.forEach(function(ev){
        if (ev.status === 'cancelled' || !ev.start || !ev.start.dateTime) return;
        var c = matchClient(ev); if (!c) return;
        var m = byClient[c.id] || (byClient[c.id] = { thisWeek:null, next:null, series:'' });
        var mt = toMeeting(ev);
        if (mt.start < nextMon) { if (!m.thisWeek) m.thisWeek = mt; }
        else if (!m.next) m.next = mt;
      });
      // The repeating series behind each client's meetings ("Weekly · Tue 3 PM").
      var seriesIds = {};
      Object.keys(byClient).forEach(function(id){
        var m = byClient[id], s = (m.next && m.next.seriesId) || (m.thisWeek && m.thisWeek.seriesId);
        if (s) seriesIds[s] = true;
      });
      var masters = {};
      await Promise.all(Object.keys(seriesIds).slice(0, 60).map(function(sid){
        return gapi(token, 'calendars/primary/events/' + encodeURIComponent(sid)).then(function(d){ masters[sid] = d; }, function(){});
      }));
      Object.keys(byClient).forEach(function(id){
        var m = byClient[id], s = (m.next && m.next.seriesId) || (m.thisWeek && m.thisWeek.seriesId);
        if (s && masters[s]) m.series = describeSeries(masters[s]);
      });
      if (seq !== calSeq || wk !== week) return;
      cal.byClient = byClient; cal.week = wk; cal.status = 'on';
    } catch (e) {
      if (seq !== calSeq) return;
      if (e && e.status === 401) { forget(); cal.status = 'off'; cal.error = 'Google Calendar needs reconnecting.'; }
      else { cal.status = 'error'; cal.error = (e && e.message) || 'Couldn’t load your calendar.'; }
      cal.byClient = {}; cal.week = null;
    }
    renderCalBar();
    // Calendar times can move clients to another day; regroup unless typing.
    var typing = document.activeElement && document.activeElement.closest && document.activeElement.closest('#cnList');
    if (!typing && groupSignature() !== renderedGroups) renderList();
    else { clients.forEach(refreshRowParts); renderStats(); renderNav(); }
  }

  // ─── render ─────────────────────────────────────────────────────────────
  function writeWeekParam(){
    var q = new URLSearchParams(location.search);
    if (week === thisWeek()) q.delete('week'); else q.set('week', week);
    var s = q.toString() ? '?' + q.toString() : '';
    try { history.replaceState(null, '', location.pathname + s); } catch (e) {}
  }

  function renderWeekBar(){
    var d = parseKey(week);
    var cur = week === thisWeek();
    $('cnWeekLabel').innerHTML = 'Week of ' + esc(d.toLocaleDateString(undefined, { month:'short', day:'numeric', year:'numeric' }))
      + (cur ? '<span class="cn-week-tag">· this week</span>' : '');
    $('cnToday').hidden = cur;
  }

  function renderCalBar(){
    var el = $('cnCal'), h = '';
    if (cal.status === 'on') {
      h = '<span class="cn-cal-dot is-on"></span><span>Google Calendar' + (cal.email ? ' · ' + esc(cal.email) : '') + '</span>'
        + '<button type="button" class="cn-linkbtn" data-cal="refresh">Refresh</button>';
    } else if (cal.status === 'loading') {
      h = '<span class="cn-cal-dot"></span><span>Checking your calendar…</span>';
    } else {
      h = '<span class="cn-cal-dot' + (cal.status === 'error' ? ' is-error' : '') + '"></span>'
        + '<span>' + esc(cal.error || 'Connect your Google Calendar to see each client’s next meeting.') + '</span>'
        + '<button type="button" class="cn-btn" data-cal="connect">' + (cal.error ? 'Reconnect' : 'Connect Google Calendar') + '</button>';
    }
    el.innerHTML = h;
  }

  // Paused with nothing booked this week: they're not meeting, so they stay
  // out of the list and Jump to (search their name to find them anyway).
  function isPausedIdle(c){ return c.status === 'Paused' && !meetingTime(c.id); }

  function visibleClients(){
    var q = $('cnSearch').value.trim().toLowerCase();
    var f = $('cnFilter').value;
    var showInactive = $('cnShowInactive').checked;
    return clients.filter(function(c){
      if (!showInactive && INACTIVE[c.status]) return false;
      if (!q && isPausedIdle(c)) return false;
      if (q && c.name.toLowerCase().indexOf(q) === -1) return false;
      if (f === 'todo' && hasNote(notes[c.id])) return false;
      if (f === 'in' && !subs[c.id]) return false;
      if (f === 'out' && subs[c.id]) return false;
      if (f === 'unreviewed' && isReviewed(c.id)) return false;
      if (f === 'subunreviewed' && (!subs[c.id] || isSubReviewed(c.id))) return false;
      if (f === 'unscheduled' && isScheduled(c.id)) return false;
      if (f === 'notion' && !onNotion[c.id]) return false;
      if (f === 'open' && isClosed(c.id)) return false;
      if (f === 'archived' && !isArchived(c.id)) return false;
      if (f === 'cancelled' && !isCancelled(c.id)) return false;
      return true;
    });
  }

  function renderStats(){
    var active = clients.filter(function(c){ return !INACTIVE[c.status] && !isPausedIdle(c); });
    var written = active.filter(function(c){ return hasNote(notes[c.id]); }).length;
    var checkedIn = active.filter(function(c){ return subs[c.id]; }).length;
    var reviewed = active.filter(function(c){ return isReviewed(c.id); }).length;
    var scheduled = active.filter(function(c){ return isScheduled(c.id); }).length;
    var archived = active.filter(function(c){ return isArchived(c.id) && !isCancelled(c.id); }).length;
    var cancelled = active.filter(function(c){ return isCancelled(c.id); }).length;
    var subsReviewed = active.filter(function(c){ return isSubReviewed(c.id); }).length;
    $('cnStats').textContent = written + ' / ' + active.length + ' notes · ' + checkedIn + ' checked in · ' + subsReviewed + ' check-ins reviewed · '
      + reviewed + ' routines reviewed · ' + scheduled + ' next booked · ' + archived + ' archived'
      + (cancelled ? ' · ' + cancelled + ' cancelled' : '');
  }

  // When this week's meeting is: the time you set by hand first, then Google
  // Calendar, then the Notion Check In time.
  function manualTime(id){
    var v = timeCols ? (notes[id] && notes[id].meeting_at) : localTime[week + '|' + id];
    var d = v ? new Date(v) : null;
    return d && !isNaN(d) ? d : null;
  }
  function autoTime(id){
    var m = calFresh() && cal.byClient[id];
    if (m && m.thisWeek) return { at: m.thisWeek.start, from: 'calendar' };
    var n = notes[id];
    if (n && n.checkin_at) {
      var d = new Date(n.checkin_at);
      if (!isNaN(d)) return { at: d, from: 'notion' };
    }
    return null;
  }
  function meetingTime(id){
    var d = manualTime(id);
    return d ? { at: d, from: 'manual' } : autoTime(id);
  }

  // The time chip: click to change the meeting's date and time.
  function pad2(n){ return String(n).padStart(2, '0'); }
  function localInputValue(d){ return dayKey(d) + 'T' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()); }
  function timeChipHtml(id){
    var mt = meetingTime(id);
    var src = mt ? { manual:'Set by you', calendar:'From your Google Calendar', notion:'From the Notion Check In row' }[mt.from] : '';
    var h = mt
      ? '<button type="button" class="cn-plain cn-plain--time' + (mt.from === 'manual' ? ' is-manual' : '') + '" data-time-edit title="' + esc(src) + ' · click to change">'
        + esc(mt.at.toLocaleDateString(undefined, { weekday:'short' }) + ' ' + mt.at.toLocaleTimeString(undefined, { hour:'numeric', minute:'2-digit' }))
        + (mt.from === 'manual' ? ' ✎' : '') + '</button>'
      : '<button type="button" class="cn-chip cn-chip--settime" data-time-edit title="Set this week’s meeting date and time">+ Set time</button>';
    if (timeEditing === id) {
      var start = mt ? mt.at : (function(){ var d = parseKey(week); d.setHours(9, 0, 0, 0); return d; })();
      var auto = autoTime(id);
      h += '<span class="cn-time-edit">'
        + '<input type="datetime-local" class="cn-time-input" data-time-input value="' + esc(localInputValue(start)) + '" />'
        + '<button type="button" class="cn-btn cn-btn--sm" data-time-save>Save</button>'
        + (manualTime(id) ? '<button type="button" class="cn-linkbtn" data-time-reset title="' + esc(auto ? 'Go back to ' + fmtWhen(auto.at) + ' (' + (auto.from === 'calendar' ? 'calendar' : 'Notion') + ')' : 'Clear the time you set') + '">'
          + (auto ? 'Use ' + (auto.from === 'calendar' ? 'calendar' : 'Notion') : 'Clear') + '</button>' : '')
        + '<button type="button" class="cn-linkbtn" data-time-cancel>Cancel</button></span>';
    }
    return h;
  }
  function setManualTime(id, iso){
    if (timeCols) noteFor(id).meeting_at = iso;
    else { if (iso) localTime[week + '|' + id] = iso; else delete localTime[week + '|' + id]; saveLocalTime(); }
    timeEditing = null;
    renderList();
    if (timeCols) queueSave(id, 0);
    else setStatus(id, 'Time saved in this browser only — run scripts/client_checkin_meeting_time.sql to keep it');
    var row = document.querySelector('.cn-row[data-client="' + id + '"]');
    if (row) row.scrollIntoView({ block: 'nearest' });
  }

  function groupKey(id){ var t = meetingTime(id); return t ? dayKey(t.at) : ''; }

  // Which week of their program the client is on at this check-in: counted
  // from their program start (client_dashboard.onboard_date) to the day of
  // this week's meeting, or the Monday of the week shown when there's no
  // meeting. Same math as the portal's programTimeline(), so the numbers
  // match what the client sees. → { label, short, state } or null.
  function dateOnly(s){ return s && /^\d{4}-\d{2}-\d{2}/.test(String(s)) ? parseKey(String(s).slice(0, 10)) : null; }
  // Days paused between two dates (scripts/client_pause.sql): paused weeks
  // don't count, same as the portal's pausedDaysIn().
  function pausedDaysIn(st, from, to, openToo){
    if (!st || !from || !to) return 0;
    var list = (Array.isArray(st.pauses) ? st.pauses : []).slice();
    if (openToo && st.paused_at) list.push({ from: st.paused_at, to: null });
    var n = 0;
    list.forEach(function(p){
      var a = dateOnly(p.from), b = p.to ? dateOnly(p.to) : to;
      if (!a || !b) return;
      if (a < from) a = from;
      if (b > to) b = to;
      if (b > a) n += Math.round((b - a) / 864e5);
    });
    return n;
  }
  function programWeek(id){
    var d = dash[id]; if (!d) return null;
    var on = dateOnly(d.onboard_date), off = dateOnly(d.offboard_date);
    if (on && off && off > on) {
      var st = pauseRow[id];
      var total = Math.max(1, Math.ceil((Math.round((off - on) / 864e5) - pausedDaysIn(st, on, off, false)) / 7));
      var t = meetingTime(id);
      var day = t ? new Date(t.at) : parseKey(week);
      day.setHours(0, 0, 0, 0);
      var elapsed = Math.round((day - on) / 864e5) - pausedDaysIn(st, on, day, true);
      if (elapsed < 0) return { label: 'Starts ' + on.toLocaleDateString(undefined, { month:'short', day:'numeric' }), short: 'Pre', frac: 'Pre', state: 'pre', total: total, at: 0 };
      var w = Math.floor(elapsed / 7) + 1;
      if (w > total) return { label: 'Program ended (' + total + ' wks)', short: 'Done', frac: 'Done', state: 'post', total: total, at: total + 1 };
      return { label: 'Week ' + w + ' of ' + total, short: 'Wk ' + w, frac: w + '/' + total, state: w === total ? 'last' : '', num: w, total: total, at: w };
    }
    // No dates on file: the stored week is only right for the current week.
    if (d.week_now && week === thisWeek()) {
      return { label: 'Week ' + d.week_now + (d.week_total ? ' of ' + d.week_total : ''), short: 'Wk ' + d.week_now, frac: d.week_now + (d.week_total ? '/' + d.week_total : ''), state: '', num: Number(d.week_now), total: Number(d.week_total) || 0, at: Number(d.week_now) };
    }
    return null;
  }
  // Same math as the portal's pfDueWeek().
  function milestonesIn(w, total){
    return !total ? [] : MILESTONES.filter(function(m){
      var due = m.mode === 'half' ? Math.ceil(total / 2) : total - m.weeks;
      return Math.max(1, Math.min(total, due)) === w;
    });
  }
  // "6 / 28" pill: blue, or the milestone's color in a milestone week.
  function weekChip(id){
    var pw = programWeek(id); if (!pw) return '';
    var ms = pw.num ? milestonesIn(pw.num, pw.total) : [];
    var tip = 'Program week at this check-in: ' + pw.label + ms.map(function(m){ return ' · ' + m.label; }).join('');
    return '<span class="cn-wkpill' + (pw.num ? '' : ' is-off') + '"' + (ms.length ? ' style="--wk:' + ms[0].ink + '"' : '') + ' title="' + esc(tip) + '">'
      + (pw.num ? '<b>' + pw.num + '</b>' + (pw.total ? ' / ' + pw.total : '') : esc(pw.frac)) + '</span>';
  }
  // The portal's program track (pfTrackHtml) in miniature: one mark per week,
  // past weeks filled, this week tall, milestone weeks in their color.
  function weekTrack(id){
    var pw = programWeek(id); if (!pw || !pw.total) return '';
    var h = '';
    for (var w = 1; w <= pw.total; w++) {
      var ms = milestonesIn(w, pw.total);
      h += '<span class="cn-trk-wk' + (w < pw.at ? ' is-past' : w === pw.at ? ' is-now' : '') + (ms.length ? ' is-mile' : '') + '"'
        + (ms.length ? ' style="--pf:' + ms[0].color + '"' : '')
        + ' title="' + esc('Week ' + w + ms.map(function(m){ return ' · ' + m.label; }).join('') + (w === pw.at ? ' (this check-in)' : '')) + '"></span>';
    }
    return '<span class="cn-trk" role="img" aria-label="' + esc(pw.label) + '">' + h + '</span>';
  }

  // ─── navigator: every day this week with its clients, down the left side.
  // Clicking a name unfolds that day and jumps to the client's row.
  var navGroups = [];   // [{ key, clients }] in the order the list shows them
  function renderNav(){
    var el = $('cnNav'); if (!el) return;
    var today = dayKey(new Date());
    var h = '<p class="cn-nav-title">Jump to</p>';
    if (!navGroups.length) { el.innerHTML = h + '<p class="cn-nav-empty">No clients to show.</p>'; return; }
    h += navGroups.map(function(g){
      var title = g.key ? parseKey(g.key).toLocaleDateString(undefined, { weekday:'short', month:'short', day:'numeric' }) : 'No meeting';
      return '<div class="cn-nav-day' + (g.key === today ? ' is-today' : '') + '">'
        + '<button type="button" class="cn-nav-date" data-nav-day="' + esc(g.key) + '">' + esc(title)
        + (g.key === today ? ' <span class="cn-nav-today">today</span>' : '') + '</button>'
        + '<ul class="cn-nav-list">' + g.clients.map(function(c){
          var t = meetingTime(c.id), pw = programWeek(c.id), arch = isClosed(c.id), canc = isCancelled(c.id);
          return '<li><button type="button" class="cn-nav-client' + (arch ? ' is-archived' : '') + (canc ? ' is-cancelled' : '') + '" data-nav-client="' + esc(c.id) + '"'
            + (canc ? ' title="Cancelled — didn’t meet"' : '') + '>'
            + '<span class="cn-nav-time">' + (t ? esc(t.at.toLocaleTimeString(undefined, { hour:'numeric', minute:'2-digit' })) : '') + '</span>'
            + '<span class="cn-nav-name">' + esc(c.name) + closedMark(c.id) + '</span>'
            + (pw ? '<span class="cn-nav-wk">' + esc(pw.short) + '</span>' : '') + '</button></li>';
        }).join('') + '</ul></div>';
    }).join('');
    el.innerHTML = h;
  }
  function navJump(id){
    var row = document.querySelector('.cn-row[data-client="' + id + '"]'); if (!row) return;
    var sec = row.closest('.cn-day');
    if (sec && sec.classList.contains('is-folded')) toggleDay(sec);
    if (row.classList.contains('is-folded')) setRowFold(row, false);
    row.scrollIntoView({ behavior: 'smooth', block: 'start' });
    row.classList.remove('is-flash'); void row.offsetWidth; row.classList.add('is-flash');
  }
  function navDay(k){
    var sec = document.querySelector('.cn-day[data-day="' + (window.CSS && CSS.escape ? CSS.escape(k) : k) + '"]'); if (!sec) return;
    if (sec.classList.contains('is-folded')) toggleDay(sec);
    sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  $('cnNav').addEventListener('click', function(e){
    var c = e.target.closest('[data-nav-client]');
    if (c) { navJump(c.getAttribute('data-nav-client')); return; }
    var d = e.target.closest('[data-nav-day]');
    if (d) navDay(d.getAttribute('data-nav-day'));
  });

  function renderList(){
    renderStats();
    if (window.CheckinAssign) window.CheckinAssign.renderTotals();
    var list = visibleClients();
    if (!clients.length) { navGroups = []; renderNav(); $('cnList').innerHTML = '<p class="cn-empty">No clients yet.</p>'; return; }
    if (!list.length) { navGroups = []; renderNav(); $('cnList').innerHTML = '<p class="cn-empty">No clients match.</p>'; return; }
    var groups = {};
    list.forEach(function(c){ var k = groupKey(c.id); (groups[k] = groups[k] || []).push(c); });
    var keys = Object.keys(groups).filter(Boolean).sort();
    if (groups['']) keys.push('');
    var today = dayKey(new Date());
    navGroups = [];
    $('cnList').innerHTML = keys.map(function(k){
      var open = dayIsOpen(k, today);
      var rows = groups[k].slice().sort(function(a, b){
        var ta = meetingTime(a.id), tb = meetingTime(b.id);
        return ta && tb ? ta.at - tb.at : a.name.localeCompare(b.name);
      });
      navGroups.push({ key: k, clients: rows });
      var title = k ? parseKey(k).toLocaleDateString(undefined, { weekday:'long', month:'short', day:'numeric' }) : 'No meeting found this week';
      var names = rows.map(function(c){ return c.name.split(' ')[0] + closedMark(c.id); }).join(', ');
      return '<section class="cn-day' + (k === today ? ' is-today' : '') + (open ? '' : ' is-folded') + '" data-day="' + esc(k) + '">'
        + '<h3 class="cn-day-title"><button type="button" class="cn-day-toggle" data-day-toggle aria-expanded="' + open + '">'
        + '<span class="cn-day-caret" aria-hidden="true"></span>' + esc(title)
        + (k === today ? ' <span class="cn-week-tag">· today</span>' : '')
        + ' <span class="cn-day-count">' + rows.length + '</span>'
        + '<span class="cn-day-names">' + esc(names) + '</span></button></h3>'
        + '<div class="cn-day-body"' + (open ? '' : ' hidden') + '>' + rows.map(rowHtml).join('') + '</div></section>';
    }).join('');
    renderedGroups = groupSignature();
    renderNav();
    syncFoldAll();
  }

  // "12/1 3:42 PM"
  function slashDateTime(d){ return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + d.toLocaleTimeString(undefined, { hour:'numeric', minute:'2-digit' }); }

  // Days before today start folded; a day you open or fold stays that way.
  function dayIsOpen(k, today){
    if (String($('cnSearch').value || '').trim()) return true;   // searching: show every match
    var saved = dayOpen[week + '|' + k];
    if (saved != null) return saved;
    return !k || k >= today;
  }
  function toggleDay(sec){
    var k = sec.getAttribute('data-day');
    var open = sec.classList.contains('is-folded');
    dayOpen[week + '|' + k] = open;
    saveDayOpen();
    sec.classList.toggle('is-folded', !open);
    sec.querySelector('[data-day-toggle]').setAttribute('aria-expanded', String(open));
    var body = sec.querySelector('.cn-day-body');
    body.hidden = !open;
  }

  // Everything the client answered on this week's check-in.
  function subAnswersHtml(sub){
    var answers = (sub.answers && typeof sub.answers === 'object') ? sub.answers : {};
    var rows = '';
    preCallFields.forEach(function(f){
      if (f.key === 'coaching_call_objective') return;   // already shown above as "Client Agenda"
      var v = f.custom ? answers[f.key] : sub[f.key];
      if (v == null || (Array.isArray(v) ? !v.length : !String(v).trim())) return;
      var html;
      if (f.type === 'files') {
        html = v.map(function(file){ return '<span class="cn-file">📎 ' + esc(file && file.name || 'File') + '</span>'; }).join('')
          + ' <a class="cn-minilink" href="../client-portal/?client=' + encodeURIComponent(sub.client_id) + '#checkins">Open files →</a>';
      } else if (Array.isArray(v)) {
        html = esc(v.join(', '));
      } else {
        html = linkify(String(v));
      }
      rows += '<div class="cn-ans-row"><span class="cn-ans-key">' + esc(f.label) + '</span><div class="cn-ans-val">' + html + '</div></div>';
    });
    if (sub.url_upload) rows += '<div class="cn-ans-row"><span class="cn-ans-key">Link</span><div class="cn-ans-val">' + linkify(sub.url_upload) + '</div></div>';
    return rows || '<p class="cn-hint">No answers recorded.</p>';
  }
  function linkify(text){
    return esc(text).replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');
  }

  var renderedGroups = '';
  function groupSignature(){ return clients.map(function(c){ var t = meetingTime(c.id); return c.id + ':' + (t ? t.at.getTime() : ''); }).join('|'); }

  function meetingHtml(label, mt){
    var h = '<span class="cn-meet"><b>' + label + ':</b> ' + esc(fmtWhen(mt.start));
    if (mt.movedFrom) h += ' <span class="cn-moved">moved from ' + esc(mt.movedFrom.toLocaleDateString(undefined, { weekday:'short' })) + ' '
      + esc(mt.movedFrom.toLocaleTimeString(undefined, { hour:'numeric', minute:'2-digit' })) + '</span>';
    return h + '</span>';
  }

  function calHtml(c){
    if (!calFresh()) return '';
    var m = cal.byClient[c.id];
    if (!m) return '<p class="cn-cal-line is-none">No meetings with them on your calendar in the next ' + CAL_WEEKS_AHEAD + ' weeks.</p>';
    var parts = [];
    parts.push(m.thisWeek ? meetingHtml('This week', m.thisWeek) : '<span class="cn-meet"><b>This week:</b> none</span>');
    parts.push(m.next ? meetingHtml('Next', m.next) : '<span class="cn-meet is-warn"><b>Next:</b> nothing booked after this week</span>');
    if (m.series) parts.push('<span class="cn-meet"><b>Usual:</b> ' + esc(m.series) + '</span>');
    return '<p class="cn-cal-line">' + parts.join('') + '</p>';
  }

  function checksHtml(c){
    var n = notes[c.id] || blankNote();
    var dis = schedCols ? '' : ' disabled';
    var cc = clientCals[c.id];
    var theirCal = cc
      ? '<span class="cn-hint">' + (cc.synced_at ? 'synced ' + esc(fmtAgo(cc.synced_at)) : 'connected') + '</span>'
      : '<span class="cn-hint">not connected</span>';
    var sched = isScheduled(c.id);
    var schedHint = '';
    if (n.next_scheduled == null) {
      schedHint = calFresh() && sched ? 'from your calendar' : '';
    } else if (calFresh() && n.next_scheduled !== !!nextMeeting(c.id)) {
      schedHint = 'marked by you · <button type="button" class="cn-linkbtn" data-reset="next_scheduled">use calendar</button>';
    }
    return '<label class="cn-check"><input type="checkbox" data-flag="calendar_reviewed"' + (n.calendar_reviewed ? ' checked' : '') + dis + ' /> Went over routine</label>'
      + '<a class="cn-minilink" href="../client-portal/?client=' + encodeURIComponent(c.id) + '#calendar">Open their calendar</a>' + theirCal
      + '<span class="cn-sep"></span>'
      + '<label class="cn-check"><input type="checkbox" data-flag="next_scheduled"' + (sched ? ' checked' : '') + dis + ' /> Next meeting scheduled</label>'
      + (schedHint ? '<span class="cn-hint">' + schedHint + '</span>' : '');
  }

  function rowHtml(c){
    var n = notes[c.id] || blankNote();
    var prev = prevNotes[c.id];
    var sub = subs[c.id];
    var subChip = sub
      ? '<span class="cn-chip cn-chip--in">Checked in ' + esc(slashDateTime(new Date(sub.submitted_at))) + '</span>'
      : '<span class="cn-chip cn-chip--out">No check-in yet</span>';
    var timeChip = '<span class="cn-time" data-time>' + timeChipHtml(c.id) + '</span>';
    // One line, same columns on every row: name · program week · day & time ·
    // your status (reviewed their check-in?) · their status (sent it?) · actions.
    function head(name, mine, actions){
      return '<div class="cn-row-head">'
        + '<div class="cn-col cn-col--name" title="' + esc(c.name) + '">' + name + weekTrack(c.id) + '</div>'
        + '<div class="cn-col cn-col--week">' + (weekChip(c.id) || '<span class="cn-none">—</span>') + '</div>'
        + '<div class="cn-col cn-col--time">' + timeChip + '</div>'
        + '<div class="cn-col cn-col--mine">' + mine + '</div>'
        + '<div class="cn-col cn-col--theirs">' + subChip + '</div>'
        + '<div class="cn-col cn-col--actions">' + actions + '</div></div>';
    }
    var mine = reviewBtn(c.id) || '<span class="cn-none" title="Nothing to review until they send their check-in">—</span>';
    if (isCancelled(c.id)) {
      var ct = n.cancelled_at ? new Date(n.cancelled_at) : null;
      return '<div class="cn-row is-archived is-cancelled" data-client="' + esc(c.id) + '">'
        + head('<h2 class="cn-name">' + esc(c.name) + '</h2>',
          '<span class="cn-chip cn-chip--cancel" title="' + (ct && !isNaN(ct) ? 'Cancelled ' + esc(slashDateTime(ct)) : 'Cancelled') + '">Didn’t meet</span>',
          '<span class="cn-status" data-status></span>'
          + '<button type="button" class="cn-archbtn cn-undo" data-cancel="0" title="We’re meeting after all: bring the check-in back">Undo</button>')
        + '</div>';
    }
    // Checked in: the full row, folded to its name line. Click the name to
    // open it again; Undo takes the check-in back.
    var checked = isArchived(c.id);
    var at = checked && n.archived_at ? new Date(n.archived_at) : null;
    // Your side, kept small so it doesn't read like their green "Checked in" chip.
    var okAt = at && !isNaN(at);
    var doneChip = checked ? '<span class="cn-done" title="' + (okAt ? 'You checked in ' + esc(slashDateTime(at)) : 'You checked in') + '">✓ Done'
      + (okAt ? ' ' + esc(at.toDateString() === new Date().toDateString() ? at.toLocaleTimeString(undefined, { hour:'numeric', minute:'2-digit' }) : slashDateTime(at)) : '') + '</span>' : '';
    var folded = rowIsFolded(c.id);
    var h = '<div class="cn-row' + (checked ? ' is-checked' : '') + (folded ? ' is-folded' : '') + '" data-client="' + esc(c.id) + '">'
      + head('<h2 class="cn-name"><button type="button" class="cn-row-toggle" data-row-toggle aria-expanded="' + !folded + '" title="Fold / unfold">'
        + '<span class="cn-day-caret" aria-hidden="true"></span>' + esc(c.name) + '</button></h2>', mine,
        '<span class="cn-status" data-status>' + (pending[c.id] ? 'Unsaved' : '') + '</span>'
        + '<a class="cn-row-link" href="../client-portal/?client=' + encodeURIComponent(c.id) + '#checkins" title="Open their check-ins in the client portal">Check-ins →</a>'
        + (checked ? doneChip + '<button type="button" class="cn-archbtn cn-undo" data-archive="0" title="Not done after all: take the check-in back">Undo</button>'
          : '<button type="button" class="cn-archbtn cn-cancelbtn" data-cancel="1" title="Not meeting this week: mark the check-in cancelled">Cancel</button>'
          + '<button type="button" class="cn-archbtn" data-archive="1" title="Done with this check-in: fold it down to one line">Archive</button>'));
    if (window.CheckinAssign && !checked) h += window.CheckinAssign.glance(c.id);
    h += '<div class="cn-row-body"' + (folded ? ' hidden' : '') + '>';
    h += '<div data-calpart>' + calHtml(c) + '</div>';
    h += '<div class="cn-checks" data-checks>' + checksHtml(c) + '</div>';
    // Side by side: what they sent, your notes, then their to-dos and
    // assignments to the right of your agenda (narrow screens: see .cn-split).
    h += '<div class="cn-split"><section class="cn-theirs" aria-label="' + esc(c.name) + '’s check-in">'
      + '<p class="cn-pane-title">Their check-in'
      + (sub ? ' <span class="cn-hint">sent ' + esc(new Date(sub.submitted_at).toLocaleDateString(undefined, { weekday:'short', month:'short', day:'numeric' })) + '</span>' : '') + '</p>';
    if (sub) {
      if (sub.coaching_call_objective) h += '<div class="cn-client-agenda"><p class="cn-label">Client Agenda</p><p class="cn-client-agenda-text">' + linkify(String(sub.coaching_call_objective)) + '</p></div>';
      h += '<div class="cn-ans">' + subAnswersHtml(sub) + '</div>';
    } else {
      h += '<p class="cn-theirs-empty">They haven’t filled out this week’s check-in yet.</p>';
    }
    h += '</section><section class="cn-mine">';
    var tp = prep[c.id];
    var tpId = 'cn_' + c.id + '_tp';
    var hasTp = tpLines(tp && tp.talking_points).length > 0;
    h += '<div class="cn-field cn-claude"><label class="cn-label" for="' + esc(tpId) + '">Claude’s talking points'
      + (tp && tp.source_url ? ' <a class="cn-minilink" href="' + esc(tp.source_url) + '" target="_blank" rel="noopener">' + esc(tp.source_title || 'source') + '</a>' : '')
      + ' <span class="cn-hint">only you see these</span></label>'
      + (hasTp ? '<button type="button" class="cn-linkbtn cn-tp-edit" data-tp-edit aria-expanded="false">Edit</button>' : '')
      + '<div data-tp-list>' + tpListHtml(c.id) + '</div>'
      + '<textarea class="cn-input cn-input--claude" id="' + esc(tpId) + '" data-note-box data-prep maxlength="4000"' + (hasTp ? ' hidden' : '') + ' placeholder="None yet. The Monday check-in run adds them from each client’s last Fathom call.">'
      + esc(tp ? tp.talking_points : '') + '</textarea></div>';
    h += '<div class="cn-fields">';
    FIELDS.forEach(function(f){
      var id = 'cn_' + c.id + '_' + f.key;
      h += '<div class="cn-field"><label class="cn-label" for="' + esc(id) + '">' + esc(f.label) + '</label>'
        + '<textarea class="cn-input" id="' + esc(id) + '" ' + (f.todo ? 'data-todo-box' : 'data-note-box') + ' data-field="' + f.key + '" maxlength="4000" placeholder="' + esc(f.placeholder) + '">' + esc(n[f.key]) + '</textarea>';
      if (prev && String(prev[f.key] || '').trim()) {
        // Objectives carry over only what wasn't ticked off.
        var carry = f.carry ? carryOver(prev[f.key]) : prev[f.key];
        h += '<p class="cn-prev">Last week: ' + esc(f.todo ? prevShown(prev[f.key]) : prev[f.key]) + (n[f.key].trim() || !String(carry || '').trim() ? '' : '<button type="button" data-copy="' + f.key + '">' + (f.carry ? 'Copy unfinished' : 'Copy') + '</button>') + '</p>';
      }
      h += '</div>';
    });
    h += '</div>';
    // Done with this client: closes their check-in for the week (same as
    // Archive) and jumps to the next open client.
    h += checked
      ? '<div class="cn-done-wrap">' + doneChip + '<span class="cn-hint">' + esc(c.name.split(' ')[0]) + ' sees this on their Check-ins tab.</span></div>'
      : '<div class="cn-done-wrap"><button type="button" class="cn-donebtn" data-checked-in title="Done with this check-in: fold it to one line and move to the next client">'
      + '<span aria-hidden="true">✓</span> Coach checked in</button>'
      + '<span class="cn-hint">Folds ' + esc(c.name.split(' ')[0]) + ' up, shows them you checked in, and opens the next client.</span></div>';
    if (onNotion[c.id] && bridgeCols && hasNote(n)) {
      var copied = n.notion_pushed_at && n.updated_at && new Date(n.notion_pushed_at) >= new Date(n.updated_at);
      h += '<p class="cn-hint cn-notion-state">' + (copied ? 'In their Notion Check In ✓' : 'Copies to their Notion Check In on the next sync') + '</p>';
    }
    h += '</section>';
    if (window.CheckinAssign) h += '<section class="cn-tasks" aria-label="' + esc(c.name) + '’s to-dos and assignments">'
      + window.CheckinAssign.work(c.id) + window.CheckinAssign.html(c.id) + '</section>';   // assign.js
    h += '</div></div>';
    return h + '</div>';
  }

  // Update a row's calendar line and checkboxes without touching its
  // textareas (so typing isn't interrupted when the calendar finishes loading).
  function refreshRowParts(c){
    var row = document.querySelector('.cn-row[data-client="' + c.id + '"]');
    if (!row || !row.querySelector('[data-calpart]')) return;
    row.querySelector('[data-calpart]').innerHTML = calHtml(c);
    row.querySelector('[data-checks]').innerHTML = checksHtml(c);
  }

  function setStatus(clientId, text, isError){
    var row = document.querySelector('.cn-row[data-client="' + clientId + '"]');
    var el = row && row.querySelector('[data-status]');
    if (!el) return;
    el.textContent = text;
    el.classList.toggle('is-error', !!isError);
  }

  // ─── events ─────────────────────────────────────────────────────────────
  function queueSave(clientId, delay){
    pending[clientId] = true;
    setStatus(clientId, 'Editing…');
    clearTimeout(timers[clientId]);
    timers[clientId] = setTimeout(function(){ delete timers[clientId]; save(clientId); }, delay == null ? 700 : delay);
  }

  function clientById(id){ return clients.filter(function(c){ return c.id === id; })[0]; }

  $('cnList').addEventListener('input', function(e){
    var tpa = e.target.closest('[data-prep]');
    if (tpa) {
      var pid = tpa.closest('[data-client]').getAttribute('data-client');
      (prep[pid] = prep[pid] || { talking_points:'' }).talking_points = tpa.value;
      setStatus(pid, 'Editing…');
      clearTimeout(prepTimers[pid]);
      prepTimers[pid] = setTimeout(function(){ delete prepTimers[pid]; savePrep(pid); }, 700);
      refreshTpList(pid);
      return;
    }
    var ta = e.target.closest('[data-field]'); if (!ta) return;
    var id = ta.closest('[data-client]').getAttribute('data-client');
    noteFor(id)[ta.getAttribute('data-field')] = ta.value;
    if (ta.getAttribute('data-field') === 'coach_objectives') { refreshTpList(id); refreshWork(id); }
    queueSave(id);
  });

  $('cnList').addEventListener('change', function(e){
    var mv = e.target.closest('[data-tp-move]');
    if (mv) { tpMove(mv.closest('[data-client]').getAttribute('data-client'), +mv.getAttribute('data-tp-move')); return; }
    var box = e.target.closest('[data-flag]'); if (!box) return;
    var id = box.closest('[data-client]').getAttribute('data-client');
    noteFor(id)[box.getAttribute('data-flag')] = box.checked;
    refreshRowParts(clientById(id));
    renderStats();
    queueSave(id, 0);
  });

  function refreshTime(id){
    var el = document.querySelector('.cn-row[data-client="' + id + '"] [data-time]');
    if (el) el.innerHTML = timeChipHtml(id);
    var inp = el && el.querySelector('[data-time-input]');
    if (inp) inp.focus();
  }
  function saveTimeFrom(el){
    var id = el.closest('[data-client]').getAttribute('data-client');
    var v = (el.closest('[data-time]').querySelector('[data-time-input]') || {}).value || '';
    var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(v);
    if (!m) { setStatus(id, 'Pick a date and time first', true); return; }
    setManualTime(id, new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).toISOString());
  }
  $('cnList').addEventListener('keydown', function(e){
    if (!e.target.closest('[data-time-input]')) return;
    if (e.key === 'Enter') { e.preventDefault(); saveTimeFrom(e.target); }
    else if (e.key === 'Escape') { var id = e.target.closest('[data-client]').getAttribute('data-client'); timeEditing = null; refreshTime(id); }
  });

  $('cnList').addEventListener('click', function(e){
    var te = e.target.closest('[data-time-edit]');
    if (te) {
      var tid = te.closest('[data-client]').getAttribute('data-client');
      var prevEdit = timeEditing;
      timeEditing = timeEditing === tid ? null : tid;
      if (prevEdit && prevEdit !== tid) refreshTime(prevEdit);
      refreshTime(tid);
      return;
    }
    if (e.target.closest('[data-time-save]')) { saveTimeFrom(e.target); return; }
    if (e.target.closest('[data-time-reset]')) { setManualTime(e.target.closest('[data-client]').getAttribute('data-client'), null); return; }
    if (e.target.closest('[data-time-cancel]')) {
      var cid = e.target.closest('[data-client]').getAttribute('data-client');
      timeEditing = null; refreshTime(cid); return;
    }
    var dt = e.target.closest('[data-day-toggle]');
    if (dt) { toggleDay(dt.closest('.cn-day')); return; }
    var rt = e.target.closest('[data-row-toggle]');
    if (rt) { var rr = rt.closest('.cn-row'); setRowFold(rr, !rr.classList.contains('is-folded')); syncFoldAll(); return; }
    var rv = e.target.closest('[data-review]');
    if (rv) { setSubReviewed(rv.closest('[data-client]').getAttribute('data-client'), rv.getAttribute('data-review') === '1', rv); return; }
    var cb = e.target.closest('[data-cancel]');
    if (cb) { setCancelled(cb.closest('[data-client]').getAttribute('data-client'), cb.getAttribute('data-cancel') === '1'); return; }
    var ci = e.target.closest('[data-checked-in]');
    if (ci) { coachCheckedIn(ci.closest('[data-client]').getAttribute('data-client')); return; }
    var ab = e.target.closest('[data-archive]');
    if (ab) { setArchived(ab.closest('[data-client]').getAttribute('data-client'), ab.getAttribute('data-archive') === '1'); return; }
    var tpe = e.target.closest('[data-tp-edit]');
    if (tpe) {
      var box = tpe.closest('.cn-claude'), tpta = box.querySelector('[data-prep]');
      var open = tpta.hidden;
      tpta.hidden = !open;
      box.querySelector('[data-tp-list]').hidden = open;
      tpe.textContent = open ? 'Done' : 'Edit';
      tpe.setAttribute('aria-expanded', String(open));
      if (open) { if (window.ccNoteBox && window.ccNoteBox.fit) window.ccNoteBox.fit(tpta); tpta.focus(); }
      return;
    }
    var reset = e.target.closest('[data-reset]');
    if (reset) {
      var rid = reset.closest('[data-client]').getAttribute('data-client');
      noteFor(rid).next_scheduled = null;
      refreshRowParts(clientById(rid));
      renderStats();
      queueSave(rid, 0);
      return;
    }
    var btn = e.target.closest('[data-copy]'); if (!btn) return;
    var row = btn.closest('[data-client]');
    var id = row.getAttribute('data-client');
    var key = btn.getAttribute('data-copy');
    var n = noteFor(id);
    var todo = FIELDS.some(function(f){ return f.key === key && f.todo; });
    var carries = FIELDS.some(function(f){ return f.key === key && f.carry; });
    n[key] = (prevNotes[id] && prevNotes[id][key]) || '';
    if (carries) n[key] = carryOver(n[key]);
    var ta = row.querySelector('[data-field="' + key + '"]');
    ta.value = n[key];
    if (window.ccNoteBox) window.ccNoteBox.fit(ta);
    if (window.ccTodoBox) window.ccTodoBox.sync(ta);
    refreshWork(id);
    btn.remove();
    if (todo && ta._ccTodo) ta._ccTodo.querySelector('.cc-todo-new').focus(); else ta.focus();
    queueSave(id);
  });

  $('cnSync').addEventListener('click', function(e){ if (e.target.closest('[data-sync]')) runSync(false); });

  $('cnCal').addEventListener('click', function(e){
    var b = e.target.closest('[data-cal]'); if (!b) return;
    if (b.getAttribute('data-cal') === 'connect') calConnect(); else calLoad();
  });

  // Mark / unmark their pre-call form(s) for the week shown as reviewed.
  // Same status the portal's Check-ins tab uses, so it shows there too.
  async function setSubReviewed(id, on, btn){
    if (!subs[id]) return;
    var wk = week, status = on ? 'Reviewed' : 'Submitted';
    if (btn) btn.disabled = true;
    var res = await sb.from('client_pre_call_submissions').update({ status: status })
      .eq('client_id', id).gte('submitted_at', parseKey(wk).toISOString()).lt('submitted_at', parseKey(shiftWeek(wk, 1)).toISOString());
    if (btn) btn.disabled = false;
    if (res.error) { setStatus(id, 'Couldn’t save: ' + res.error.message); return; }
    if (wk !== week || !subs[id]) return;
    subs[id].status = status;
    document.querySelectorAll('.cn-row[data-client="' + id + '"] [data-review]').forEach(function(b){
      var tmp = document.createElement('div'); tmp.innerHTML = reviewBtn(id); b.replaceWith(tmp.firstChild);
    });
    // Reviewed: fold the client down to their name line (click the name to reopen).
    if (on) {
      document.querySelectorAll('#cnList .cn-row[data-client="' + id + '"]:not(.is-archived)').forEach(function(r){ setRowFold(r, true); });
      syncFoldAll();
    }
    if ($('cnFilter').value === 'subunreviewed') renderList(); else renderStats();
  }

  // Archive / reopen one client's check-in for the week shown.
  function setArchived(id, on){
    var c = clientById(id); if (!c) return;
    var row = document.querySelector('.cn-row[data-client="' + id + '"]');
    if (archCols) {
      noteFor(id).archived_at = on ? new Date().toISOString() : null;
    } else {
      if (on) localArch[week + '|' + id] = true; else delete localArch[week + '|' + id];
      saveLocalArch();
    }
    redrawClosed(c, row, on);
    var f = $('cnFilter').value;
    if (f === 'open' || f === 'archived') renderList(); else { renderStats(); renderNav(); }
    if (archCols) queueSave(id, 0);
    else setStatus(id, on ? 'Archived (this browser only — run scripts/client_checkin_archive.sql to save it)' : '');
  }

  // "Coach checked in": archive this client's check-in, then open and scroll
  // to the next client below it that's still open this week.
  function coachCheckedIn(id){
    var order = Array.prototype.map.call(document.querySelectorAll('#cnList .cn-row[data-client]'), function(r){ return r.getAttribute('data-client'); });
    setArchived(id, true);
    var after = order.slice(order.indexOf(id) + 1).filter(function(x){ return !isArchived(x) && !isCancelled(x); });
    var next = after.find(function(x){ return document.querySelector('#cnList .cn-row[data-client="' + x + '"]'); });
    if (next) { navJump(next); return; }
    var row = document.querySelector('#cnList .cn-row[data-client="' + id + '"]');
    if (row) row.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  // Cancel / undo one client's check-in for the week shown (we didn't meet).
  function setCancelled(id, on){
    var c = clientById(id); if (!c) return;
    var row = document.querySelector('.cn-row[data-client="' + id + '"]');
    if (cancelCols) {
      noteFor(id).cancelled_at = on ? new Date().toISOString() : null;
    } else {
      if (on) localCancel[week + '|' + id] = true; else delete localCancel[week + '|' + id];
      saveLocalCancel();
    }
    redrawClosed(c, row, on);
    var f = $('cnFilter').value;
    if (f === 'open' || f === 'cancelled') renderList(); else { renderStats(); renderNav(); }
    if (cancelCols) queueSave(id, 0);
    else setStatus(id, on ? 'Cancelled (this browser only — run scripts/client_checkin_cancel.sql to save it)' : '');
  }

  // Swap a client's row for a fresh one after archiving / cancelling, and
  // update the day's name list.
  function redrawClosed(c, row, closing){
    if (row) {
      var tmp = document.createElement('div');
      tmp.innerHTML = rowHtml(c);
      var fresh = tmp.firstChild;
      row.replaceWith(fresh);
      if (!closing && window.ccNoteBox) fresh.querySelectorAll('[data-note-box]').forEach(function(ta){ window.ccNoteBox.fit(ta); });
      var sec = fresh.closest('.cn-day');
      var names = sec && sec.querySelector('.cn-day-names');
      if (names) names.textContent = Array.prototype.map.call(sec.querySelectorAll('.cn-row[data-client]'), function(r){
        var rid = r.getAttribute('data-client'), rc = clientById(rid);
        return (rc ? rc.name.split(' ')[0] : '') + closedMark(rid);
      }).join(', ');
    }
  }

  async function goWeek(wk){
    await flushAll();
    week = wk;
    loadWeek();
  }
  $('cnPrev').addEventListener('click', function(){ goWeek(shiftWeek(week, -1)); });
  $('cnNext').addEventListener('click', function(){ goWeek(shiftWeek(week, 1)); });
  $('cnToday').addEventListener('click', function(){ goWeek(thisWeek()); });
  $('cnSearch').addEventListener('input', renderList);
  $('cnFilter').addEventListener('change', renderList);
  $('cnShowInactive').addEventListener('change', renderList);
  // Fold every open client this week, or unfold them all if they're all folded.
  $('cnFoldAll').addEventListener('click', function(){
    var rows = Array.prototype.slice.call(document.querySelectorAll('#cnList .cn-row[data-client]:not(.is-archived):not(.is-checked)'));
    var fold = rows.some(function(r){ return !r.classList.contains('is-folded'); });
    rows.forEach(function(r){ setRowFold(r, fold); });
    syncFoldAll();
  });
  function syncFoldAll(){
    var rows = document.querySelectorAll('#cnList .cn-row[data-client]:not(.is-archived):not(.is-checked)');
    var anyOpen = Array.prototype.some.call(rows, function(r){ return !r.classList.contains('is-folded'); });
    $('cnFoldAll').textContent = rows.length && !anyOpen ? 'Unfold all' : 'Fold all';
  }

  window.addEventListener('beforeunload', function(e){
    if (!Object.keys(pending).length) return;
    flushAll();
    e.preventDefault();
    e.returnValue = '';
  });

  boot();
})();
