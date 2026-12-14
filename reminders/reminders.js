// Reminders (/reminders): private to-dos, reminders and time blocks.
//
// Every item is one row in public.personal_reminders (scripts/
// personal_reminders.sql), only ever visible to the person who made it.
// An item is one of three kinds:
//   to-do    → no time (an optional date makes it show under Today/Upcoming)
//   reminder → a time; goes on Google Calendar as a short event that pops up
//   block    → a start and end; goes on Google Calendar as a time block
// The day view on the right lays blocks and reminders out beside the day's
// Google Calendar events. Drag a to-do onto it to turn it into a block.
//
// Google Calendar uses the client portal's connection: the
// google-calendar-token Edge Function keeps the refresh token server-side
// (client_google_tokens, keyed by your profile id). Every event this page
// makes carries extendedProperties.private.ccReminder = <item id>, so edits
// update the same event and "Sync now" can clear strays and duplicates.
//
// ?demo=1 (or "Look around" on the sign-in card) runs on sample data kept
// in this browser, with made-up calendar events and no Google connection.
(function(){
  'use strict';

  var COACH_EMAIL = 'tywadebusiness@gmail.com';
  var GOOGLE_CLIENT_ID = '976458437286-ufpguk5m0aoa3ob8ghjhf1bvqih747h0.apps.googleusercontent.com'; // keep in step with CALENDAR_CONFIG in ../client-portal/portal.js
  var GOOGLE_SCOPE = 'https://www.googleapis.com/auth/calendar.events email';
  var GCAL = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';
  var TZ = (Intl.DateTimeFormat().resolvedOptions().timeZone) || 'UTC';
  var LISTS_KEY = 'ccReminders.lists.v1';
  var DEMO_KEY = 'ccReminders.demo.v1';
  var GTOKEN_KEY = 'ccReminders.gtoken';
  var PALETTE = ['#2a9df0', '#7c5cfa', '#2bb673', '#f5a524', '#f02348', '#14b8c4', '#e05aa8', '#8a6d3b'];
  var DEFAULT_LISTS = ['Personal', 'Business', 'Errands'];
  var SNAP = 15;               // minutes
  var REMINDER_MIN = 15;       // a reminder's event length on Google Calendar
  var DEMO = /[?&]demo=1\b/.test(location.search);

  var $ = function(id){ return document.getElementById(id); };
  function esc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){ return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]; }); }
  function uuid(){ return (crypto && crypto.randomUUID) ? crypto.randomUUID() : 'id-' + Date.now() + '-' + Math.random().toString(16).slice(2); }
  var ICON = {
    check: '<svg class="i" viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
    cal: '<svg class="i" viewBox="0 0 24 24"><rect x="3.5" y="5" width="17" height="15" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>',
    sun: '<svg class="i" viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
    tray: '<svg class="i" viewBox="0 0 24 24"><path d="M4 13l2.5-7h11L20 13v6H4z"/><path d="M4 13h5l1 2h4l1-2h5"/></svg>',
    flag: '<svg class="i" viewBox="0 0 24 24"><path d="M5 21V4M5 4h11l-2 4 2 4H5"/></svg>',
    list: '<svg class="i" viewBox="0 0 24 24"><path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/></svg>',
    done: '<svg class="i" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.7 2.7L16 9.8"/></svg>',
    bell: '<svg class="i" viewBox="0 0 24 24"><path d="M6 16V11a6 6 0 0112 0v5l1.5 2h-15zM10 20.5a2 2 0 004 0"/></svg>',
    block: '<svg class="i" viewBox="0 0 24 24"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="M4 10h16"/></svg>',
    repeat: '<svg class="i" viewBox="0 0 24 24"><path d="M17 2l3 3-3 3"/><path d="M4 11V9a4 4 0 014-4h12M7 22l-3-3 3-3"/><path d="M20 13v2a4 4 0 01-4 4H4"/></svg>',
    clock: '<svg class="i" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
    gcal: '<svg class="i" viewBox="0 0 24 24"><rect x="3.5" y="5" width="17" height="15" rx="3"/><path d="M3.5 10h17M9 14.5l2 2 4-4"/></svg>',
    hash: '<svg class="i" viewBox="0 0 24 24"><path d="M5 9h14M5 15h14M10 4L8 20M16 4l-2 16"/></svg>',
    note: '<svg class="i" viewBox="0 0 24 24"><path d="M5 4h14v16H5zM9 9h6M9 13h6"/></svg>'
  };

  // ─── dates ──────────────────────────────────────────────────────────────
  function pad(n){ return (n < 10 ? '0' : '') + n; }
  function keyOf(d){ return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function fromKey(k){ var p = k.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function addDays(k, n){ var d = fromKey(k); d.setDate(d.getDate() + n); return keyOf(d); }
  function todayKey(){ return keyOf(new Date()); }
  function atMinutes(k, mins){ var d = fromKey(k); d.setMinutes(mins); return d; }
  function minsOf(d){ return d.getHours() * 60 + d.getMinutes(); }
  function hhmm(mins){ return pad(Math.floor(mins / 60) % 24) + ':' + pad(mins % 60); }
  function parseHHMM(s){ if (!s) return null; var p = s.split(':'); return (+p[0]) * 60 + (+p[1] || 0); }
  function fmtTime(d){
    var h = d.getHours(), m = d.getMinutes(), ap = h < 12 ? 'am' : 'pm';
    h = h % 12 || 12;
    return h + (m ? ':' + pad(m) : '') + ap;
  }
  function fmtRange(s, e){
    var a = fmtTime(s), b = fmtTime(e);
    if (a.slice(-2) === b.slice(-2)) a = a.slice(0, -2);
    return a + '–' + b;
  }
  var DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  function fmtDayLong(k){ var d = fromKey(k); return DAYS[d.getDay()] + ', ' + MONTHS[d.getMonth()] + ' ' + d.getDate(); }
  function fmtDayShort(k){
    var t = todayKey();
    if (k === t) return 'Today';
    if (k === addDays(t, 1)) return 'Tomorrow';
    if (k === addDays(t, -1)) return 'Yesterday';
    var d = fromKey(k), diff = (d - fromKey(t)) / 864e5;
    if (diff > 0 && diff < 7) return DAYS[d.getDay()];
    return DAYS[d.getDay()].slice(0, 3) + ' ' + MONTHS[d.getMonth()].slice(0, 3) + ' ' + d.getDate();
  }
  function durLabel(mins){
    if (mins < 60) return mins + 'm';
    var h = Math.floor(mins / 60), m = mins % 60;
    return h + 'h' + (m ? ' ' + m + 'm' : '');
  }

  // ─── item helpers ───────────────────────────────────────────────────────
  var items = [];
  function byId(id){ for (var i = 0; i < items.length; i++) if (items[i].id === id) return items[i]; return null; }
  function dayOf(it){ return it.starts_at ? keyOf(new Date(it.starts_at)) : (it.due_date || null); }
  function isTimed(it){ return it.kind !== 'todo' && !!it.starts_at; }
  function endOf(it){
    if (it.kind === 'block' && it.ends_at) return new Date(it.ends_at);
    return new Date(new Date(it.starts_at).getTime() + REMINDER_MIN * 60000);
  }
  function sortItems(a, b){
    var da = dayOf(a) || '9999', db = dayOf(b) || '9999';
    if (da !== db) return da < db ? -1 : 1;
    var ta = isTimed(a) ? new Date(a.starts_at).getTime() : Infinity;
    var tb = isTimed(b) ? new Date(b.starts_at).getTime() : Infinity;
    if (ta !== tb) return ta - tb;
    return (a.position || 0) - (b.position || 0);
  }

  // Repeats: ticking off moves the item to its next date that isn't past.
  function advance(k, rep){
    var d = fromKey(k);
    if (rep === 'daily') d.setDate(d.getDate() + 1);
    else if (rep === 'weekdays') { do { d.setDate(d.getDate() + 1); } while (d.getDay() === 0 || d.getDay() === 6); }
    else if (rep === 'weekly') d.setDate(d.getDate() + 7);
    else if (rep === 'monthly') { var day = d.getDate(); d.setDate(1); d.setMonth(d.getMonth() + 1); d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate())); }
    return keyOf(d);
  }
  function nextOccurrence(it){
    var from = dayOf(it) || todayKey(), t = todayKey();
    var next = advance(from, it.repeat);
    while (next < t) next = advance(next, it.repeat);
    return next;
  }
  function moveToDay(it, k){
    var patch = {};
    if (it.starts_at) {
      var s = new Date(it.starts_at), shift = fromKey(k) - fromKey(keyOf(s));
      patch.starts_at = new Date(s.getTime() + shift).toISOString();
      if (it.ends_at) patch.ends_at = new Date(new Date(it.ends_at).getTime() + shift).toISOString();
    } else patch.due_date = k;
    return patch;
  }

  // ─── lists ──────────────────────────────────────────────────────────────
  function savedLists(){
    try { var v = JSON.parse(localStorage.getItem(LISTS_KEY)); if (Array.isArray(v) && v.length) return v; } catch (e) {}
    return DEFAULT_LISTS.slice();
  }
  function allLists(){
    var out = savedLists();
    items.forEach(function(it){ if (it.list && out.indexOf(it.list) < 0) out.push(it.list); });
    return out;
  }
  function addList(name){
    var l = savedLists();
    if (l.indexOf(name) < 0) { l.push(name); localStorage.setItem(LISTS_KEY, JSON.stringify(l)); }
  }
  function listColor(name){
    var l = allLists(), i = l.indexOf(name);
    if (i < 0) { i = 0; for (var j = 0; j < name.length; j++) i += name.charCodeAt(j); }
    return PALETTE[i % PALETTE.length];
  }
  function matchList(raw){
    var l = allLists(), low = raw.toLowerCase();
    for (var i = 0; i < l.length; i++) if (l[i].toLowerCase() === low) return l[i];
    return raw.charAt(0).toUpperCase() + raw.slice(1);
  }

  // ─── storage ────────────────────────────────────────────────────────────
  var sb = window.supabase && window.CC_SUPABASE_URL ? window.supabase.createClient(window.CC_SUPABASE_URL, window.CC_SUPABASE_KEY) : null;

  var supaStore = {
    list: async function(){
      var r = await sb.from('personal_reminders').select('*').order('position');
      if (r.error) throw r.error;
      return r.data || [];
    },
    insert: async function(row){
      var r = await sb.from('personal_reminders').insert(row).select().single();
      if (r.error) throw r.error;
      return r.data;
    },
    update: async function(id, patch){
      patch.updated_at = new Date().toISOString();
      var r = await sb.from('personal_reminders').update(patch).eq('id', id).select().single();
      if (r.error) throw r.error;
      return r.data;
    },
    remove: async function(id){
      var r = await sb.from('personal_reminders').delete().eq('id', id);
      if (r.error) throw r.error;
    }
  };

  var demoStore = {
    read: function(){ try { return JSON.parse(localStorage.getItem(DEMO_KEY)) || null; } catch (e) { return null; } },
    write: function(rows){ localStorage.setItem(DEMO_KEY, JSON.stringify(rows)); },
    list: async function(){
      var rows = demoStore.read();
      if (!rows) { rows = demoSeed(); demoStore.write(rows); }
      return rows;
    },
    insert: async function(row){
      var rows = demoStore.read() || [];
      var full = Object.assign(blankRow(), row, { id: row.id || uuid(), created_at: new Date().toISOString(), updated_at: new Date().toISOString() });
      rows.push(full); demoStore.write(rows); return full;
    },
    update: async function(id, patch){
      var rows = demoStore.read() || [], out = null;
      rows.forEach(function(r){ if (r.id === id) { Object.assign(r, patch, { updated_at: new Date().toISOString() }); out = r; } });
      demoStore.write(rows); return out;
    },
    remove: async function(id){ demoStore.write((demoStore.read() || []).filter(function(r){ return r.id !== id; })); }
  };
  var store = DEMO ? demoStore : supaStore;

  function blankRow(){
    return { title: '', notes: '', list: 'Personal', kind: 'todo', due_date: null, starts_at: null, ends_at: null,
      repeat: '', flagged: false, done: false, done_at: null, position: Date.now(), gcal_event_id: null };
  }

  function demoSeed(){
    var t = todayKey();
    function at(k, h, m){ return atMinutes(k, h * 60 + (m || 0)).toISOString(); }
    var rows = [
      { title: 'Write client programs', kind: 'block', list: 'Business', starts_at: at(t, 9), ends_at: at(t, 10, 30), notes: 'Sarah, Mike and Jordan. Week 3 progressions.' },
      { title: 'Call Mike about his race plan', kind: 'reminder', list: 'Business', starts_at: at(t, 15) },
      { title: 'Gym: legs', kind: 'block', list: 'Personal', starts_at: at(t, 17, 30), ends_at: at(t, 18, 45), repeat: 'weekly' },
      { title: 'Pick up dry cleaning', list: 'Errands', due_date: t },
      { title: 'Book flights for the race', list: 'Personal', due_date: addDays(t, -1), flagged: true },
      { title: 'Draft the newsletter', list: 'Business', flagged: true, notes: 'Theme: why time blocks beat to-do lists.' },
      { title: 'Renew passport', list: 'Personal' },
      { title: 'Order new resistance bands', list: 'Business' },
      { title: 'Grocery run', list: 'Errands', due_date: addDays(t, 1) },
      { title: 'Check-in prep', kind: 'block', list: 'Business', starts_at: at(addDays(t, 1), 8), ends_at: at(addDays(t, 1), 9), repeat: 'weekdays' },
      { title: 'Pay the credit card', kind: 'reminder', list: 'Personal', starts_at: at(addDays(t, 3), 9), flagged: true, repeat: 'monthly' },
      { title: 'Quarterly planning', kind: 'block', list: 'Business', starts_at: at(addDays(t, 5), 13), ends_at: at(addDays(t, 5), 15) },
      { title: 'Send invoices', list: 'Business', done: true, done_at: new Date().toISOString() }
    ];
    return rows.map(function(r, i){
      return Object.assign(blankRow(), r, { id: uuid(), position: i, created_at: new Date().toISOString(), updated_at: new Date().toISOString() });
    });
  }
  function demoGoogleEvents(k){
    if (k !== todayKey()) return k === addDays(todayKey(), 1) ? [{ title: 'Dentist', start: atMinutes(k, 10 * 60), end: atMinutes(k, 11 * 60) }] : [];
    return [
      { title: 'Client call: Sarah', start: atMinutes(k, 11 * 60), end: atMinutes(k, 11 * 60 + 45) },
      { title: 'Lunch with Jordan', start: atMinutes(k, 12 * 60 + 30), end: atMinutes(k, 13 * 60 + 30) },
      { title: 'Team check-in', start: atMinutes(k, 16 * 60), end: atMinutes(k, 16 * 60 + 30) }
    ];
  }

  // ─── quick-add parser ───────────────────────────────────────────────────
  // "Write programs tomorrow 2-3:30pm #business !" → a block tomorrow,
  // 2:00–3:30pm, in Business, flagged. A time alone makes a reminder; a date
  // alone makes a to-do on that day; nothing makes a plain to-do.
  var WD = { sun: 0, mon: 1, tue: 2, tues: 2, wed: 3, thu: 4, thur: 4, thurs: 4, fri: 5, sat: 6 };
  var MON = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11 };
  function to24(h, m, ap, guess){
    h = +h; m = +(m || 0);
    if (ap) { ap = ap.charAt(0); if (ap === 'p' && h < 12) h += 12; if (ap === 'a' && h === 12) h = 0; }
    else if (guess && h >= 1 && h <= 6) h += 12;
    if (h > 23 || m > 59) return null;
    return h * 60 + m;
  }
  function weekdayKey(wd){
    var t = fromKey(todayKey()), diff = (wd - t.getDay() + 7) % 7;
    return addDays(todayKey(), diff === 0 ? 7 : diff);
  }
  function parseQuick(text){
    var s = ' ' + text + ' ';
    var out = { title: '', list: null, flagged: false, repeat: '', date: null, start: null, end: null, dur: null };
    function take(re, fn){ s = s.replace(re, function(){ var r = fn.apply(null, arguments); return r === false ? arguments[0] : ' '; }); }

    take(/\s#([\w-]+)/, function(_, l){ out.list = matchList(l); });
    take(/\s!(?=\s)/, function(){ out.flagged = true; });
    take(/\s(every\s+day|daily)(?=\s)/i, function(){ out.repeat = 'daily'; });
    take(/\s(every\s+weekday|weekdays)(?=\s)/i, function(){ out.repeat = 'weekdays'; });
    take(/\severy\s+(sun|mon|tues?|wed|thu(?:rs?)?|fri|sat)[a-z]*(?=\s)/i, function(_, d){ out.repeat = 'weekly'; out.date = weekdayKey(WD[d.toLowerCase()]); });
    take(/\s(every\s+week|weekly)(?=\s)/i, function(){ out.repeat = 'weekly'; });
    take(/\s(every\s+month|monthly)(?=\s)/i, function(){ out.repeat = 'monthly'; });
    take(/\sfor\s+(\d+(?:\.\d+)?)\s*(h|hrs?|hours?|m|mins?|minutes?)(?=\s)/i, function(_, n, u){ out.dur = Math.round(+n * (u.charAt(0).toLowerCase() === 'h' ? 60 : 1)); });
    // time ranges: 2-3:30pm, 2pm to 4pm, from 9 to 10:30
    take(/\s(from\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?\s*(?:-|–|to|until|till)\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?(?=\s)/i,
      function(all, from, h1, m1, ap1, h2, m2, ap2){
        if (!ap1 && !ap2 && !m1 && !m2 && !from) return false;
        var end = to24(h2, m2, ap2, !ap2), start;
        if (end == null) return false;
        if (ap1) start = to24(h1, m1, ap1);
        else if (ap2) { start = to24(h1, m1, ap2); if (start != null && start > end) start -= 12 * 60; }
        else start = to24(h1, m1, null, true);
        if (start == null || start < 0) return false;
        out.start = start; out.end = end;
      });
    if (out.start == null) {
      take(/\s(?:at\s+)?(noon|midnight)(?=\s)/i, function(_, w){ out.start = w.toLowerCase() === 'noon' ? 720 : 0; });
      take(/\s(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)(?=\s)/i, function(_, h, m, ap){ var v = to24(h, m, ap); if (v == null) return false; out.start = v; });
      if (out.start == null) take(/\sat\s+(\d{1,2})(?::(\d{2}))?(?=\s)/i, function(_, h, m){ var v = to24(h, m, null, true); if (v == null) return false; out.start = v; });
      if (out.start == null) take(/\s(\d{1,2}):(\d{2})(?=\s)/, function(_, h, m){ var v = to24(h, m, null, true); if (v == null) return false; out.start = v; });
    }
    take(/\s(today|tonight)(?=\s)/i, function(_, w){ out.date = todayKey(); if (w.toLowerCase() === 'tonight' && out.start == null) out.start = 20 * 60; });
    take(/\s(tomorrow|tmrw|tmr)(?=\s)/i, function(){ out.date = addDays(todayKey(), 1); });
    take(/\snext\s+week(?=\s)/i, function(){ out.date = addDays(todayKey(), 7); });
    take(/\sin\s+(\d+)\s+days?(?=\s)/i, function(_, n){ out.date = addDays(todayKey(), +n); });
    take(/\s(?:on\s+|next\s+)?(sun|mon|tues?|wed|thu(?:rs?)?|fri|sat)(?:day|nesday|rsday|urday|sday)?(?=\s)/i, function(_, d){ out.date = weekdayKey(WD[d.toLowerCase()]); });
    take(/\s(?:on\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?=\s)/i, function(_, mo, d){
      var t = fromKey(todayKey()), dt = new Date(t.getFullYear(), MON[mo.toLowerCase()], +d);
      if (dt < t) dt.setFullYear(dt.getFullYear() + 1);
      out.date = keyOf(dt);
    });
    take(/\s(?:on\s+)?(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?(?=\s)/, function(_, mo, d, y){
      var t = fromKey(todayKey()), yr = y ? (+y < 100 ? 2000 + +y : +y) : t.getFullYear();
      var dt = new Date(yr, +mo - 1, +d);
      if (isNaN(dt)) return false;
      if (!y && dt < t) dt.setFullYear(dt.getFullYear() + 1);
      out.date = keyOf(dt);
    });
    if (out.start != null && out.end == null && out.dur) out.end = out.start + out.dur;
    if (out.end != null && out.end <= out.start) out.end += 24 * 60;
    out.title = s.replace(/\s+/g, ' ').trim().replace(/\s+(at|on|from|by|for)$/i, '').trim() || text.trim();
    out.kind = out.start != null ? (out.end != null ? 'block' : 'reminder') : 'todo';
    if ((out.kind !== 'todo' || out.repeat) && !out.date) out.date = listDay();
    return out;
  }
  function parsedToRow(p){
    var row = { title: p.title, kind: p.kind, flagged: p.flagged, repeat: p.repeat };
    if (p.list) row.list = p.list;
    if (p.kind === 'todo') row.due_date = p.date;
    else {
      row.starts_at = atMinutes(p.date, p.start).toISOString();
      if (p.kind === 'block') row.ends_at = atMinutes(p.date, p.end).toISOString();
    }
    return row;
  }

  // ─── Google Calendar ────────────────────────────────────────────────────
  var g = { connected: false, email: '', token: null, exp: 0, ready: false, dayCache: {} };

  async function gServer(body){
    var r = await sb.functions.invoke('google-calendar-token', { body: body });
    if (r.error) throw r.error;
    return r.data || {};
  }
  async function gAccess(force){
    if (!force && g.token && Date.now() < g.exp - 60000) return g.token;
    var d = await gServer({ action: 'token' });
    if (!d.access_token) { g.connected = false; g.token = null; throw new Error(d.error || 'not_linked'); }
    g.token = d.access_token; g.exp = Date.now() + (Number(d.expires_in) || 3600) * 1000;
    if (d.email) g.email = d.email;
    g.connected = true;
    try { sessionStorage.setItem(GTOKEN_KEY, JSON.stringify({ t: g.token, e: g.exp, m: g.email })); } catch (e) {}
    return g.token;
  }
  async function gFetch(url, opts, retried){
    var token = await gAccess();
    var res = await fetch(url, Object.assign({}, opts, { headers: Object.assign({ Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, (opts && opts.headers) || {}) }));
    if (res.status === 401 && !retried) { g.token = null; return gFetch(url, opts, true); }
    return res;
  }
  function gRequestCode(){
    return new Promise(function(resolve, reject){
      if (!window.google || !google.accounts || !google.accounts.oauth2) { reject(new Error('Google sign-in is still loading. Try again in a moment.')); return; }
      google.accounts.oauth2.initCodeClient({
        client_id: GOOGLE_CLIENT_ID, scope: GOOGLE_SCOPE, ux_mode: 'popup',
        callback: function(r){ r && r.code ? resolve(r.code) : reject(new Error((r && (r.error_description || r.error)) || 'No code returned.')); },
        error_callback: function(e){ reject(new Error((e && e.message) || 'Google sign-in was closed.')); }
      }).requestCode();
    });
  }
  async function gConnect(){
    try {
      var code = await gRequestCode();
      setGStatus('Connecting…');
      var d = await gServer({ action: 'exchange', code: code });
      if (!d.access_token) throw new Error(d.error === 'calendar_scope_missing' ? 'Tick the calendar box on Google’s screen, then try again.' : (d.error || 'Could not connect.'));
      g.token = d.access_token; g.exp = Date.now() + (Number(d.expires_in) || 3600) * 1000; g.email = d.email || ''; g.connected = true;
      renderGoogle();
      toast('Google Calendar connected');
      await gSyncAll(true);
    } catch (e) { renderGoogle(); toast(e.message || String(e)); }
  }
  async function gDisconnect(){
    if (!confirm('Disconnect Google Calendar? Events already on your calendar stay there. This also disconnects the client portal’s calendar for your account.')) return;
    try { await gServer({ action: 'disconnect' }); } catch (e) {}
    g.connected = false; g.token = null; g.email = ''; g.dayCache = {};
    try { sessionStorage.removeItem(GTOKEN_KEY); } catch (e) {}
    renderGoogle(); renderDay();
  }
  async function gResume(){
    try {
      var c = JSON.parse(sessionStorage.getItem(GTOKEN_KEY) || 'null');
      if (c && c.e > Date.now() + 60000) { g.token = c.t; g.exp = c.e; g.email = c.m || ''; g.connected = true; }
    } catch (e) {}
    try { await gAccess(); } catch (e) { g.connected = false; }
    g.ready = true;
    renderGoogle(); renderDay(); refreshDayEvents();
  }

  function gEventBody(it){
    var s = new Date(it.starts_at), e = endOf(it);
    var desc = (it.notes ? it.notes + '\n\n' : '') + 'From Reminders · ' + it.list + (it.repeat ? ' · repeats ' + repeatLabel(it.repeat).toLowerCase() : '');
    return {
      summary: (it.done ? '✓ ' : '') + (it.kind === 'reminder' ? '🔔 ' : '') + it.title,
      description: desc,
      start: { dateTime: s.toISOString(), timeZone: TZ },
      end: { dateTime: e.toISOString(), timeZone: TZ },
      transparency: it.kind === 'reminder' ? 'transparent' : 'opaque',
      colorId: it.kind === 'block' ? '9' : '5',
      reminders: { useDefault: false, overrides: it.done ? [] : [{ method: 'popup', minutes: it.kind === 'reminder' ? 0 : 5 }] },
      extendedProperties: { private: { ccReminder: it.id } }
    };
  }
  // Put one item's calendar event in step with the item.
  async function gPush(it){
    if (DEMO || !g.connected || !it) return;
    try {
      if (!isTimed(it)) {
        if (it.gcal_event_id) { await gDeleteEvent(it.gcal_event_id); await patchLocal(it.id, { gcal_event_id: null }); }
        return;
      }
      var body = JSON.stringify(gEventBody(it)), res;
      if (it.gcal_event_id) {
        res = await gFetch(GCAL + '/' + encodeURIComponent(it.gcal_event_id), { method: 'PATCH', body: body });
        if (res.status === 404 || res.status === 410) res = null;
        else if (res.ok) { var ev0 = await res.json(); if (ev0.status === 'cancelled') res = null; }
      }
      if (!it.gcal_event_id || !res) {
        res = await gFetch(GCAL, { method: 'POST', body: body });
        if (!res.ok) throw new Error('Google said ' + res.status);
        var ev = await res.json();
        await patchLocal(it.id, { gcal_event_id: ev.id });
      } else if (!res.ok) throw new Error('Google said ' + res.status);
    } catch (e) {
      console.warn('Calendar update failed', e);
      toast('Couldn’t update Google Calendar. Tap “Sync now” to retry.');
    }
  }
  async function gDeleteEvent(id){
    if (DEMO || !g.connected || !id) return;
    try { var r = await gFetch(GCAL + '/' + encodeURIComponent(id), { method: 'DELETE' }); if (!r.ok && r.status !== 404 && r.status !== 410) throw new Error(r.status); }
    catch (e) { console.warn('Calendar delete failed', e); }
  }
  // Every timed item onto the calendar; events this page made that no
  // longer match an item (deleted elsewhere, duplicates) come off.
  async function gSyncAll(quiet){
    if (DEMO || !g.connected) return;
    var btn = $('rmGSync'); btn.disabled = true; btn.textContent = 'Syncing…';
    try {
      var from = new Date(Date.now() - 60 * 864e5).toISOString(), to = new Date(Date.now() + 400 * 864e5).toISOString();
      // (privateExtendedProperty filters need a value, so read every event and pick ours out.)
      var url = GCAL + '?singleEvents=true&maxResults=2500&timeMin=' + encodeURIComponent(from) + '&timeMax=' + encodeURIComponent(to);
      var ours = [], pageToken = '';
      do {
        var res = await gFetch(url + (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : ''));
        if (!res.ok) throw new Error('Google said ' + res.status);
        var data = await res.json();
        (data.items || []).forEach(function(ev){ var p = ev.extendedProperties && ev.extendedProperties.private; if (p && p.ccReminder) ours.push(ev); });
        pageToken = data.nextPageToken || '';
      } while (pageToken);
      var removed = 0;
      for (var i = 0; i < ours.length; i++) {
        var it = byId(ours[i].extendedProperties.private.ccReminder);
        if (!it || !isTimed(it) || it.gcal_event_id !== ours[i].id) { await gDeleteEvent(ours[i].id); removed++; }
      }
      var timed = items.filter(function(it){ return isTimed(it) || it.gcal_event_id; });
      for (var j = 0; j < timed.length; j++) await gPush(byId(timed[j].id));
      g.dayCache = {};
      refreshDayEvents();
      if (!quiet) toast('Calendar synced' + (removed ? ' · cleared ' + removed + ' stray event' + (removed === 1 ? '' : 's') : ''));
    } catch (e) { toast('Sync failed: ' + (e.message || e)); }
    btn.disabled = false; btn.textContent = 'Sync now';
  }
  // The day's other Google events, for the day view.
  async function refreshDayEvents(){
    var k = dayKey;
    if (DEMO) { g.dayCache[k] = { timed: demoGoogleEvents(k), allDay: k === todayKey() ? ['Mike’s birthday'] : [] }; renderDay(); return; }
    if (!g.connected) return;
    try {
      var s = fromKey(k), e = fromKey(addDays(k, 1));
      var res = await gFetch(GCAL + '?singleEvents=true&orderBy=startTime&maxResults=250&timeMin=' + encodeURIComponent(s.toISOString()) + '&timeMax=' + encodeURIComponent(e.toISOString()));
      if (!res.ok) throw new Error(res.status);
      var data = await res.json(), timed = [], allDay = [];
      (data.items || []).forEach(function(ev){
        if (ev.status === 'cancelled') return;
        var p = ev.extendedProperties && ev.extendedProperties.private;
        if (p && p.ccReminder) return;
        if (ev.start && ev.start.date) { allDay.push(ev.summary || '(No title)'); return; }
        timed.push({ title: ev.summary || '(No title)', start: new Date(ev.start.dateTime), end: new Date(ev.end.dateTime) });
      });
      g.dayCache[k] = { timed: timed, allDay: allDay };
      if (k === dayKey) renderDay();
    } catch (e) { console.warn('Could not read calendar', e); }
  }

  // ─── saving ─────────────────────────────────────────────────────────────
  async function patchLocal(id, patch){
    var it = byId(id); if (!it) return null;
    Object.assign(it, patch);
    try { var row = await store.update(id, Object.assign({}, patch)); if (row) Object.assign(it, row); }
    catch (e) { toast('Couldn’t save: ' + (e.message || e)); }
    return it;
  }
  async function saveItem(id, patch){
    var it = await patchLocal(id, patch);
    renderAll();
    if (it) await gPush(it);
    return it;
  }
  async function createItem(row){
    var full = Object.assign(blankRow(), row, { position: Date.now() });
    if (!full.list) full.list = 'Personal';
    try {
      var saved = await store.insert(full);
      items.push(saved);
      renderAll();
      await gPush(saved);
      return saved;
    } catch (e) { toast('Couldn’t add: ' + (e.message || e)); return null; }
  }
  async function deleteItem(id){
    var it = byId(id); if (!it) return;
    var copy = Object.assign({}, it);
    items = items.filter(function(x){ return x.id !== id; });
    renderAll();
    try { await store.remove(id); } catch (e) { toast('Couldn’t delete: ' + (e.message || e)); items.push(copy); renderAll(); return; }
    await gDeleteEvent(copy.gcal_event_id);
    toast('Deleted “' + copy.title + '”', async function(){
      var row = Object.assign({}, copy); delete row.created_at; delete row.updated_at; row.gcal_event_id = null;
      try { var saved = await store.insert(row); items.push(saved); renderAll(); await gPush(saved); } catch (e) { toast('Couldn’t restore it.'); }
    });
  }
  async function toggleDone(id){
    var it = byId(id); if (!it) return;
    if (!it.done && it.repeat) {
      var before = { starts_at: it.starts_at, ends_at: it.ends_at, due_date: it.due_date };
      var next = nextOccurrence(it), patch = moveToDay(it, next);
      await saveItem(id, patch);
      toast('Done · next: ' + fmtDayShort(next) + (it.starts_at ? ' ' + fmtTime(new Date(it.starts_at)) : ''), function(){ saveItem(id, before); });
      return;
    }
    var nowDone = !it.done;
    await saveItem(id, { done: nowDone, done_at: nowDone ? new Date().toISOString() : null });
    if (nowDone) toast('Completed “' + it.title + '”', function(){ saveItem(id, { done: false, done_at: null }); });
  }

  // ─── state & rendering ──────────────────────────────────────────────────
  var view = { type: 'smart', key: 'today' };
  var dayKey = todayKey();
  // The Today list follows the day shown on the calendar: arrow to another
  // day and the list becomes that day's list. New things typed there land on it.
  function listDay(){ return view.type === 'smart' && view.key === 'today' ? dayKey : todayKey(); }

  var SMART = [
    { key: 'today', label: 'Today', color: '#2a9df0', icon: ICON.sun },
    { key: 'upcoming', label: 'Upcoming', color: '#f02348', icon: ICON.cal },
    { key: 'anytime', label: 'Anytime', color: '#5b6b7d', icon: ICON.tray },
    { key: 'flagged', label: 'Flagged', color: '#f5a524', icon: ICON.flag },
    { key: 'all', label: 'All', color: '#071f35', icon: ICON.list },
    { key: 'done', label: 'Done', color: '#2bb673', icon: ICON.done }
  ];
  function inSmart(key, it){
    var t = todayKey(), d = dayOf(it);
    if (key === 'done') return it.done;
    if (it.done) return false;
    if (key === 'today') return !!d && d <= t;
    if (key === 'upcoming') return !!d && d > t;
    if (key === 'anytime') return !d;
    if (key === 'flagged') return it.flagged;
    return true;
  }

  function renderSidebar(){
    $('rmSmart').innerHTML = SMART.map(function(s){
      var n = items.filter(function(it){ return inSmart(s.key, it); }).length;
      var active = view.type === 'smart' && view.key === s.key;
      return '<button type="button" class="rm-smart-btn' + (active ? ' is-active' : '') + '" data-smart="' + s.key + '">'
        + '<span class="rm-smart-top"><span class="rm-smart-dot" style="background:' + s.color + '">' + s.icon + '</span>'
        + '<span class="rm-smart-count">' + (s.key === 'done' ? '' : n) + '</span></span>'
        + '<span class="rm-smart-label">' + s.label + '</span></button>';
    }).join('');
    $('rmLists').innerHTML = allLists().map(function(l){
      var n = items.filter(function(it){ return !it.done && it.list === l; }).length;
      var active = view.type === 'list' && view.key === l;
      return '<button type="button" class="rm-list-btn' + (active ? ' is-active' : '') + '" data-list="' + esc(l) + '">'
        + '<span class="rm-list-dot" style="background:' + listColor(l) + '"></span><span class="rm-list-name">' + esc(l) + '</span>'
        + '<span class="rm-list-count">' + (n || '') + '</span></button>';
    }).join('') + '<button type="button" class="rm-add-list" id="rmAddList">+ Add list</button>';
  }

  function repeatLabel(r){ return { daily: 'Every day', weekdays: 'Weekdays', weekly: 'Every week', monthly: 'Every month' }[r] || ''; }

  function itemRow(it, opts){
    opts = opts || {};
    var c = listColor(it.list), meta = [], t = todayKey(), d = dayOf(it);
    if (isTimed(it)) {
      var s = new Date(it.starts_at);
      var when = it.kind === 'block' ? fmtRange(s, endOf(it)) : fmtTime(s);
      if (d !== opts.groupDay) when = fmtDayShort(d) + ' · ' + when;
      meta.push('<span class="' + (it.kind === 'block' ? 'is-block' : 'is-rem') + (!it.done && endOf(it) < new Date() && it.kind === 'reminder' ? ' is-late' : '') + '">' + (it.kind === 'block' ? ICON.block : ICON.bell) + esc(when) + (it.kind === 'block' ? ' · ' + durLabel(Math.round((endOf(it) - s) / 60000)) : '') + '</span>');
    } else if (d && d !== opts.groupDay) {
      meta.push('<span class="' + (!it.done && d < t ? 'is-late' : '') + '">' + ICON.cal + esc(fmtDayShort(d)) + '</span>');
    }
    if (it.repeat) meta.push('<span>' + ICON.repeat + esc(repeatLabel(it.repeat)) + '</span>');
    if (!opts.hideList) meta.push('<span><span class="rm-list-dot" style="background:' + c + ';width:8px;height:8px"></span>' + esc(it.list) + '</span>');
    if (it.gcal_event_id && g.connected) meta.push('<span title="On Google Calendar">' + ICON.gcal + '</span>');
    if (it.flagged) meta.push('<span class="rm-flag">' + ICON.flag + '</span>');
    var actions = '';
    if (!it.done && it.kind === 'todo') actions += '<button type="button" class="rm-icon-btn" data-schedule="' + it.id + '" title="Block time for this" aria-label="Block time for ' + esc(it.title) + '">' + ICON.clock + '</button>';
    return '<div class="rm-item' + (it.done ? ' is-done' : '') + '" data-id="' + it.id + '"' + (!it.done ? ' draggable="true"' : '') + ' style="--c:' + c + '">'
      + '<button type="button" class="rm-check" data-check="' + it.id + '" aria-label="' + (it.done ? 'Mark not done: ' : 'Complete: ') + esc(it.title) + '">' + ICON.check + '</button>'
      + '<div class="rm-item-body" data-open="' + it.id + '">'
      + '<div class="rm-item-title">' + esc(it.title) + '</div>'
      + (it.notes ? '<div class="rm-item-notes">' + esc(it.notes) + '</div>' : '')
      + (meta.length ? '<div class="rm-meta">' + meta.join('') + '</div>' : '')
      + '</div><div class="rm-item-actions">' + actions + '</div></div>';
  }
  function group(title, list, opts){
    opts = opts || {};
    if (!list.length && !opts.keepEmpty) return '';
    return '<section class="rm-group"><div class="rm-group-head"><h2 class="rm-group-title' + (opts.overdue ? ' is-overdue' : '') + '">' + esc(title) + '</h2>'
      + (opts.sub ? '<span class="rm-group-sub">' + esc(opts.sub) + '</span>' : '')
      + (opts.day ? '<button type="button" class="rm-group-link" data-showday="' + opts.day + '">See day</button>' : '')
      + '</div><div class="rm-items">' + list.map(function(it){ return itemRow(it, opts); }).join('') + '</div></section>';
  }
  function emptyState(title, body){ return '<div class="rm-empty"><b>' + esc(title) + '</b>' + esc(body) + '</div>'; }

  function renderMain(){
    var t = todayKey(), html = '', title = '', sub = '';
    var open = items.filter(function(it){ return !it.done; }).sort(sortItems);
    if (view.type === 'list') {
      title = view.key;
      var mine = open.filter(function(it){ return it.list === view.key; });
      sub = mine.length + ' open';
      var dated = mine.filter(function(it){ return dayOf(it); }), undated = mine.filter(function(it){ return !dayOf(it); });
      html = group('Scheduled', dated, { hideList: true }) + group('Anytime', undated, { hideList: true });
      var doneHere = items.filter(function(it){ return it.done && it.list === view.key; }).length;
      if (!mine.length) html = emptyState('Nothing in ' + view.key, ' Add something above.');
      if (doneHere) html += '<p class="rm-hint" style="margin:16px 4px">' + doneHere + ' completed · see Done</p>';
    } else if (view.key === 'today') {
      var k = dayKey, isToday = k === t;
      title = isToday ? 'Today' : fmtDayShort(k); sub = fmtDayLong(k);
      var overdue = isToday ? open.filter(function(it){ var d = dayOf(it); return d && d < t; }) : [];
      var today = open.filter(function(it){ return dayOf(it) === k; });
      var timed = today.filter(isTimed), loose = today.filter(function(it){ return !isTimed(it); });
      var doneToday = items.filter(function(it){ return it.done && (it.done_at && keyOf(new Date(it.done_at)) === k || (!isToday && dayOf(it) === k)); });
      html = group('Overdue', overdue, { overdue: true })
        + group('Schedule', timed, { groupDay: k })
        + group('To-dos', loose, { groupDay: k, sub: loose.length ? 'drag onto the day to block time' : '' });
      if (!overdue.length && !today.length) html = emptyState(isToday ? 'All clear for today' : 'Nothing on ' + fmtDayShort(k), isToday ? ' Add something above, or pull a to-do from Anytime.' : ' Add something above and it lands on this day.');
      html += group(isToday ? 'Done today' : 'Done', doneToday, { groupDay: k });
    } else if (view.key === 'upcoming') {
      title = 'Upcoming';
      var up = open.filter(function(it){ var d = dayOf(it); return d && d > t; });
      sub = up.length + ' coming up';
      var byDay = {};
      up.forEach(function(it){ (byDay[dayOf(it)] = byDay[dayOf(it)] || []).push(it); });
      Object.keys(byDay).sort().forEach(function(k){ html += group(fmtDayShort(k), byDay[k], { groupDay: k, sub: fmtDayShort(k).indexOf(' ') < 0 ? MONTHS[fromKey(k).getMonth()].slice(0, 3) + ' ' + fromKey(k).getDate() : '', day: k }); });
      if (!up.length) html = emptyState('Nothing coming up', ' Give something a date and it shows here.');
    } else if (view.key === 'anytime') {
      title = 'Anytime'; var any = open.filter(function(it){ return !dayOf(it); });
      sub = 'No date yet · drag onto the day, or tap the clock to block time';
      var lists = {};
      any.forEach(function(it){ (lists[it.list] = lists[it.list] || []).push(it); });
      allLists().forEach(function(l){ if (lists[l]) html += group(l, lists[l], { hideList: true }); });
      if (!any.length) html = emptyState('Nothing without a date', '');
    } else if (view.key === 'flagged') {
      title = 'Flagged'; var fl = open.filter(function(it){ return it.flagged; });
      sub = fl.length + ' flagged';
      html = fl.length ? group('', fl) : emptyState('Nothing flagged', ' Add ! when you type one, or tick “Flag it”.');
    } else if (view.key === 'all') {
      title = 'All'; sub = open.length + ' open';
      allLists().forEach(function(l){ html += group(l, open.filter(function(it){ return it.list === l; }), { hideList: true }); });
      if (!open.length) html = emptyState('Nothing here yet', ' Add something above.');
    } else if (view.key === 'done') {
      title = 'Done';
      var dn = items.filter(function(it){ return it.done; }).sort(function(a, b){ return (b.done_at || '').localeCompare(a.done_at || ''); }).slice(0, 200);
      sub = dn.length + ' completed';
      html = dn.length ? group('', dn) : emptyState('Nothing completed yet', '');
    }
    $('rmListNav').hidden = !(view.type === 'smart' && view.key === 'today');
    $('rmListToday').hidden = dayKey === t;
    $('rmViewTitle').textContent = title;
    $('rmViewSub').textContent = sub;
    $('rmScroll').innerHTML = html;
  }

  // Day view layout: blocks, reminders and Google events side by side when
  // they overlap.
  var HOUR_PX = 56;
  function renderDay(){
    var k = dayKey, t = todayKey();
    $('rmDayTitle').textContent = fmtDayShort(k);
    $('rmDaySub').textContent = fmtDayLong(k);
    $('rmDayToday').hidden = k === t;
    var cache = g.dayCache[k] || { timed: [], allDay: [] };
    $('rmAllDay').innerHTML = cache.allDay.map(function(s){ return '<span>' + esc(s) + '</span>'; }).join('');

    var evs = [];
    items.forEach(function(it){
      if (!isTimed(it) || dayOf(it) !== k) return;
      var s = new Date(it.starts_at), e = endOf(it);
      var sm = minsOf(s), em = keyOf(e) !== k ? 24 * 60 : minsOf(e);
      evs.push({ it: it, s: sm, e: Math.max(em, sm + (it.kind === 'reminder' ? 26 : 15)) });
    });
    cache.timed.forEach(function(ge){
      var sm = keyOf(ge.start) < k ? 0 : minsOf(ge.start), em = keyOf(ge.end) > k ? 24 * 60 : minsOf(ge.end);
      evs.push({ g: ge, s: sm, e: Math.max(em, sm + 15) });
    });
    evs.sort(function(a, b){ return a.s - b.s || b.e - a.e; });
    // cluster overlapping events, then give each a column
    var clusters = [], cur = null;
    evs.forEach(function(ev){
      if (!cur || ev.s >= cur.end) { cur = { list: [], end: 0, cols: [] }; clusters.push(cur); }
      var col = 0; while (cur.cols[col] != null && cur.cols[col] > ev.s) col++;
      cur.cols[col] = ev.e; ev.col = col; cur.list.push(ev); cur.end = Math.max(cur.end, ev.e);
    });
    clusters.forEach(function(c){ c.list.forEach(function(ev){ ev.ncol = c.cols.length; }); });

    var html = '';
    for (var h = 0; h < 24; h++) html += '<div class="rm-tl-hour"><span class="rm-tl-label">' + (h === 0 ? '' : (h % 12 || 12) + (h < 12 ? 'am' : 'pm')) + '</span></div>';
    evs.forEach(function(ev){
      var top = ev.s / 60 * HOUR_PX, height = Math.max(22, (ev.e - ev.s) / 60 * HOUR_PX - 2);
      var w = 100 / ev.ncol, pos = 'top:' + top + 'px;height:' + height + 'px;left:calc(' + (ev.col * w) + '% + 2px);width:calc(' + w + '% - 4px);';
      if (ev.g) {
        html += '<div class="rm-ev rm-ev--g" style="' + pos + '" title="' + esc(ev.g.title) + ' (Google Calendar)"><div class="rm-ev-title">' + esc(ev.g.title) + '</div>'
          + (height > 34 ? '<div class="rm-ev-time">' + esc(fmtRange(ev.g.start, ev.g.end)) + '</div>' : '') + '</div>';
        return;
      }
      var it = ev.it, c = listColor(it.list), s = new Date(it.starts_at);
      if (it.kind === 'reminder') {
        html += '<div class="rm-ev rm-ev--rem" tabindex="0" data-ev="' + it.id + '" style="' + pos + '--c:' + c + '">' + ICON.bell
          + '<span class="rm-ev-title">' + esc(fmtTime(s)) + ' · ' + esc(it.title) + '</span></div>';
      } else {
        html += '<div class="rm-ev rm-ev--block' + (it.done ? ' is-done' : '') + '" tabindex="0" data-ev="' + it.id + '" style="' + pos + '--c:' + c + '">'
          + '<div class="rm-ev-title">' + esc(it.title) + '</div>'
          + (height > 34 ? '<div class="rm-ev-time">' + esc(fmtRange(s, endOf(it))) + '</div>' : '')
          + '<div class="rm-ev-resize" data-resize></div></div>';
      }
    });
    if (k === t) html += '<div class="rm-tl-now" style="top:' + (minsOf(new Date()) / 60 * HOUR_PX) + 'px"></div>';
    $('rmTl').innerHTML = html;
    var tip = $('rmDayTip');
    tip.hidden = !!localStorage.getItem('ccReminders.tipSeen');
    if (matchMedia('(hover: none)').matches) tip.textContent = 'Tap an empty spot to add a time block. Drag a block to move it. To block time for a to-do, tap its clock button.';
  }
  function scrollDayToNow(){
    var sc = $('rmTlScroll'), k = dayKey;
    var first = items.filter(function(it){ return isTimed(it) && dayOf(it) === k; }).map(function(it){ return minsOf(new Date(it.starts_at)); });
    var m = k === todayKey() ? minsOf(new Date()) - 90 : (first.length ? Math.min.apply(null, first) - 60 : 7 * 60);
    sc.scrollTop = Math.max(0, m / 60 * HOUR_PX);
  }

  function renderGoogle(){
    var dot = $('rmGDot'), st = $('rmGStatus');
    if (DEMO) {
      dot.classList.add('is-on');
      st.textContent = 'Preview: grey blocks in the day view stand in for your calendar.';
      $('rmGConnect').hidden = true; $('rmGSync').hidden = true; $('rmGDisconnect').hidden = true;
      return;
    }
    dot.classList.toggle('is-on', g.connected);
    st.textContent = g.connected ? 'Connected' + (g.email ? ' · ' + g.email : '') + '. Reminders and time blocks go on your calendar.'
      : (g.ready ? 'Not connected. Reminders and time blocks stay on this page only.' : 'Checking…');
    $('rmGConnect').hidden = g.connected;
    $('rmGSync').hidden = !g.connected;
    $('rmGDisconnect').hidden = !g.connected;
  }
  function setGStatus(s){ $('rmGStatus').textContent = s; }

  function renderAll(){ renderSidebar(); renderMain(); renderDay(); }

  // ─── toast ──────────────────────────────────────────────────────────────
  var toastTimer = null, toastUndo = null;
  function toast(msg, undo){
    $('rmToastMsg').textContent = msg;
    toastUndo = undo || null;
    $('rmToastUndo').hidden = !undo;
    $('rmToast').hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function(){ $('rmToast').hidden = true; toastUndo = null; }, undo ? 6000 : 3500);
  }
  $('rmToastUndo').addEventListener('click', function(){ var u = toastUndo; $('rmToast').hidden = true; toastUndo = null; if (u) u(); });

  // ─── quick add ──────────────────────────────────────────────────────────
  function chipsFor(p){
    var chips = [];
    if (p.kind === 'block') chips.push('<span class="rm-chip rm-chip--block">' + ICON.block + 'Time block · ' + esc(fmtDayShort(p.date)) + ' ' + esc(fmtRange(atMinutes(p.date, p.start), atMinutes(p.date, p.end))) + '</span>');
    else if (p.kind === 'reminder') chips.push('<span class="rm-chip rm-chip--rem">' + ICON.bell + 'Reminder · ' + esc(fmtDayShort(p.date)) + ' ' + esc(fmtTime(atMinutes(p.date, p.start))) + '</span>');
    else if (p.date) chips.push('<span class="rm-chip">' + ICON.cal + esc(fmtDayShort(p.date)) + '</span>');
    if (p.repeat) chips.push('<span class="rm-chip">' + ICON.repeat + esc(repeatLabel(p.repeat)) + '</span>');
    if (p.list) chips.push('<span class="rm-chip">' + ICON.hash + esc(p.list) + '</span>');
    if (p.flagged) chips.push('<span class="rm-chip rm-chip--rem">' + ICON.flag + 'Flagged</span>');
    return chips.join('');
  }
  var HINT = $('rmChips').innerHTML;
  $('rmQuickInput').addEventListener('input', function(){
    var v = this.value.trim();
    if (!v) { $('rmChips').innerHTML = HINT; return; }
    var p = parseQuick(v), c = chipsFor(p);
    $('rmChips').innerHTML = c || '<span class="rm-hint">To-do' + (view.type === 'list' ? ' in ' + esc(view.key) : '') + '</span>';
  });
  $('rmQuick').addEventListener('submit', async function(e){
    e.preventDefault();
    var input = $('rmQuickInput'), v = input.value.trim();
    if (!v) return;
    var p = parseQuick(v), row = parsedToRow(p);
    if (!row.list) row.list = view.type === 'list' ? view.key : 'Personal';
    if (view.type === 'smart' && view.key === 'today' && row.kind === 'todo' && !row.due_date) row.due_date = listDay();
    if (view.type === 'smart' && view.key === 'flagged') row.flagged = true;
    input.value = ''; $('rmChips').innerHTML = HINT;
    var saved = await createItem(row);
    if (saved && isTimed(saved) && dayOf(saved) !== dayKey) showDay(dayOf(saved));
    if (saved) toast('Added' + (isTimed(saved) ? ' · ' + fmtDayShort(dayOf(saved)) + ' ' + fmtTime(new Date(saved.starts_at)) : ''));
    input.focus();
  });

  // ─── editor ─────────────────────────────────────────────────────────────
  var ed = { id: null, kind: 'todo', draft: null };
  var KIND_HELP = {
    todo: 'No set time. Add a date to see it under Today or Upcoming.',
    reminder: 'Pops up at this time.',
    block: 'Holds time on your calendar.'
  };
  function edSetKind(kind){
    ed.kind = kind;
    Array.prototype.forEach.call($('rmEdKind').children, function(b){ b.setAttribute('aria-pressed', String(b.getAttribute('data-kind') === kind)); });
    $('rmEdKindHelp').textContent = KIND_HELP[kind];
    $('rmEdStartWrap').hidden = kind === 'todo';
    $('rmEdEndWrap').hidden = kind !== 'block';
    $('rmEdDurWrap').hidden = kind !== 'block';
    $('rmEdStartLabel').textContent = kind === 'block' ? 'Start' : 'Time';
    $('rmEdWhen').style.gridTemplateColumns = kind === 'todo' ? '1fr' : (kind === 'reminder' ? '1.3fr 1fr' : '');
    if (kind !== 'todo') {
      if (!$('rmEdDate').value) $('rmEdDate').value = dayKey;
      if (!$('rmEdStart').value) { var m = Math.ceil((minsOf(new Date()) + 1) / 30) * 30; $('rmEdStart').value = hhmm(Math.min(m, 23 * 60)); }
      if (kind === 'block' && !$('rmEdEnd').value) $('rmEdEnd').value = hhmm(Math.min(parseHHMM($('rmEdStart').value) + 60, 23 * 60 + 55));
    }
    edRenderDurs(); edCalNote();
  }
  function edDuration(){
    var s = parseHHMM($('rmEdStart').value), e = parseHHMM($('rmEdEnd').value);
    if (s == null || e == null) return null;
    return e > s ? e - s : e + 1440 - s;
  }
  function edRenderDurs(){
    var cur = edDuration();
    $('rmEdDurs').innerHTML = [15, 30, 45, 60, 90, 120, 180].map(function(m){
      return '<button type="button" data-dur="' + m + '" aria-pressed="' + (cur === m) + '">' + durLabel(m) + '</button>';
    }).join('');
  }
  function edCalNote(){
    var n = $('rmEdCalNote');
    if (ed.kind === 'todo') { n.hidden = true; return; }
    n.hidden = false;
    n.innerHTML = ICON.gcal + (DEMO ? 'In the real thing this goes on your Google Calendar.'
      : g.connected ? 'Goes on your Google Calendar' + (g.email ? ' (' + esc(g.email) + ')' : '') + '.'
      : 'Connect Google Calendar (bottom left) to put this on your calendar.');
  }
  function edFillLists(sel){
    var lists = allLists();
    if (sel && lists.indexOf(sel) < 0) lists.push(sel);
    $('rmEdList').innerHTML = lists.map(function(l){ return '<option' + (l === sel ? ' selected' : '') + '>' + esc(l) + '</option>'; }).join('') + '<option value="__new">New list…</option>';
  }
  function openEditor(it, preset){
    ed.id = it ? it.id : null;
    var src = it || Object.assign(blankRow(), preset || {});
    $('rmEdHeading').textContent = it ? 'Edit' : 'New';
    $('rmEdTitle').value = src.title || '';
    $('rmEdNotes').value = src.notes || '';
    $('rmEdRepeat').value = src.repeat || '';
    $('rmEdFlag').checked = !!src.flagged;
    edFillLists(src.list || (view.type === 'list' ? view.key : 'Personal'));
    var d = dayOf(src);
    $('rmEdDate').value = d || '';
    $('rmEdStart').value = src.starts_at ? hhmm(minsOf(new Date(src.starts_at))) : '';
    $('rmEdEnd').value = src.kind === 'block' && src.ends_at ? hhmm(minsOf(new Date(src.ends_at))) : '';
    $('rmEdDelete').hidden = !it;
    edSetKind(src.kind || 'todo');
    $('rmEditor').hidden = false;
    setTimeout(function(){ $('rmEdTitle').focus(); }, 30);
  }
  function closeEditor(){ $('rmEditor').hidden = true; ed.id = null; }

  $('rmEdKind').addEventListener('click', function(e){ var b = e.target.closest('[data-kind]'); if (b) edSetKind(b.getAttribute('data-kind')); });
  $('rmEdDurs').addEventListener('click', function(e){
    var b = e.target.closest('[data-dur]'); if (!b) return;
    var s = parseHHMM($('rmEdStart').value); if (s == null) return;
    $('rmEdEnd').value = hhmm((s + +b.getAttribute('data-dur')) % 1440);
    edRenderDurs();
  });
  var lastDur = 60;
  $('rmEdStart').addEventListener('focus', function(){ lastDur = edDuration() || 60; });
  $('rmEdStart').addEventListener('change', function(){
    if (ed.kind === 'block') { var s = parseHHMM(this.value); if (s != null) $('rmEdEnd').value = hhmm((s + lastDur) % 1440); }
    edRenderDurs();
  });
  $('rmEdEnd').addEventListener('change', edRenderDurs);
  $('rmEdList').addEventListener('change', function(){
    if (this.value !== '__new') return;
    var name = (prompt('Name the new list') || '').trim();
    if (name) { addList(name); edFillLists(name); renderSidebar(); }
    else edFillLists(allLists()[0]);
  });
  $('rmEditor').addEventListener('click', function(e){ if (e.target === this || e.target.closest('[data-close]')) closeEditor(); });
  document.addEventListener('keydown', function(e){ if (e.key === 'Escape' && !$('rmEditor').hidden) closeEditor(); });
  $('rmEdDelete').addEventListener('click', function(){ var id = ed.id; closeEditor(); if (id) deleteItem(id); });
  $('rmEdForm').addEventListener('submit', async function(e){
    e.preventDefault();
    var title = $('rmEdTitle').value.trim(); if (!title) return;
    var kind = ed.kind, date = $('rmEdDate').value || null;
    var patch = { title: title, notes: $('rmEdNotes').value.trim(), list: $('rmEdList').value === '__new' ? 'Personal' : $('rmEdList').value,
      repeat: $('rmEdRepeat').value, flagged: $('rmEdFlag').checked, kind: kind, due_date: null, starts_at: null, ends_at: null };
    if (kind === 'todo') patch.due_date = date || (patch.repeat ? todayKey() : null);
    else {
      date = date || todayKey();
      var s = parseHHMM($('rmEdStart').value); if (s == null) { $('rmEdStart').focus(); return; }
      patch.starts_at = atMinutes(date, s).toISOString();
      if (kind === 'block') {
        var en = parseHHMM($('rmEdEnd').value); if (en == null) en = s + 60;
        if (en <= s) en += 1440;
        patch.ends_at = atMinutes(date, en).toISOString();
      }
    }
    var id = ed.id;
    closeEditor();
    var saved = id ? await saveItem(id, patch) : await createItem(patch);
    if (saved && isTimed(saved) && dayOf(saved) !== dayKey) showDay(dayOf(saved));
  });

  // ─── list interactions ──────────────────────────────────────────────────
  document.addEventListener('click', function(e){
    var t = e.target, b;
    if ((b = t.closest('[data-smart]'))) {
      view = { type: 'smart', key: b.getAttribute('data-smart') };
      if (view.key === 'today' && dayKey !== todayKey()) { dayKey = todayKey(); scrollDayToNow(); refreshDayEvents(); }
      setPane('list'); renderAll(); return;
    }
    if ((b = t.closest('[data-list]'))) { view = { type: 'list', key: b.getAttribute('data-list') }; setPane('list'); renderAll(); return; }
    if (t.closest('#rmAddList')) {
      var name = (prompt('Name the new list') || '').trim();
      if (name) { addList(name); view = { type: 'list', key: name }; renderAll(); $('rmQuickInput').focus(); }
      return;
    }
    if ((b = t.closest('[data-check]'))) {
      var id = b.getAttribute('data-check'), it = byId(id);
      if (it && !it.done) { b.classList.add('is-ticking'); setTimeout(function(){ toggleDone(id); }, 320); }
      else toggleDone(id);
      return;
    }
    if ((b = t.closest('[data-schedule]'))) {
      var it2 = byId(b.getAttribute('data-schedule'));
      if (it2) { openEditor(it2); $('rmEdDate').value = dayOf(it2) || dayKey; edSetKind('block'); }
      return;
    }
    if ((b = t.closest('[data-open]'))) { openEditor(byId(b.getAttribute('data-open'))); return; }
    if ((b = t.closest('[data-showday]'))) { showDay(b.getAttribute('data-showday')); setPane('day'); return; }
  });

  function showDay(k){ dayKey = k; renderDay(); scrollDayToNow(); refreshDayEvents(); if (listDay() === k) renderMain(); }
  $('rmListPrev').addEventListener('click', function(){ showDay(addDays(dayKey, -1)); });
  $('rmListNext').addEventListener('click', function(){ showDay(addDays(dayKey, 1)); });
  $('rmListToday').addEventListener('click', function(){ showDay(todayKey()); });
  $('rmDayPrev').addEventListener('click', function(){ showDay(addDays(dayKey, -1)); });
  $('rmDayNext').addEventListener('click', function(){ showDay(addDays(dayKey, 1)); });
  $('rmDayToday').addEventListener('click', function(){ showDay(todayKey()); });

  function setPane(p){
    $('rmApp').setAttribute('data-pane', p);
    Array.prototype.forEach.call(document.querySelectorAll('.rm-mobile-bar button'), function(b){ b.setAttribute('aria-pressed', String(b.getAttribute('data-pane') === p)); });
    if (p === 'day') scrollDayToNow();
  }
  document.querySelector('.rm-mobile-bar').addEventListener('click', function(e){ var b = e.target.closest('[data-pane]'); if (b) setPane(b.getAttribute('data-pane')); });

  // ─── day view: drag a to-do in, move and resize blocks ──────────────────
  var tl = $('rmTl');
  function minsAt(clientY){
    var r = tl.getBoundingClientRect();
    var m = (clientY - r.top) / HOUR_PX * 60;
    return Math.max(0, Math.min(24 * 60 - SNAP, Math.round(m / SNAP) * SNAP));
  }
  function seenTip(){ localStorage.setItem('ccReminders.tipSeen', '1'); $('rmDayTip').hidden = true; }

  var dragId = null, dropEl = null;
  document.addEventListener('dragstart', function(e){
    var row = e.target.closest && e.target.closest('.rm-item[data-id]');
    if (!row) return;
    dragId = row.getAttribute('data-id');
    row.classList.add('is-dragging');
    e.dataTransfer.effectAllowed = 'move';
    try { e.dataTransfer.setData('text/plain', dragId); } catch (x) {}
  });
  document.addEventListener('dragend', function(e){
    var row = e.target.closest && e.target.closest('.rm-item'); if (row) row.classList.remove('is-dragging');
    dragId = null; if (dropEl) { dropEl.remove(); dropEl = null; }
  });
  function dragLength(it){ return it.kind === 'block' && it.ends_at ? Math.round((endOf(it) - new Date(it.starts_at)) / 60000) : (it.kind === 'reminder' ? 26 : 60); }
  $('rmTlScroll').addEventListener('dragover', function(e){
    if (!dragId) return;
    e.preventDefault();
    var it = byId(dragId); if (!it) return;
    var m = minsAt(e.clientY), len = dragLength(it);
    if (!dropEl) { dropEl = document.createElement('div'); dropEl.className = 'rm-tl-drop'; tl.appendChild(dropEl); }
    dropEl.style.top = (m / 60 * HOUR_PX) + 'px';
    dropEl.style.height = Math.max(24, len / 60 * HOUR_PX) + 'px';
    dropEl.textContent = (it.kind === 'reminder' ? 'Remind at ' + fmtTime(atMinutes(dayKey, m)) : fmtRange(atMinutes(dayKey, m), atMinutes(dayKey, m + len)));
  });
  $('rmTlScroll').addEventListener('dragleave', function(e){ if (dropEl && !this.contains(e.relatedTarget)) { dropEl.remove(); dropEl = null; } });
  $('rmTlScroll').addEventListener('drop', function(e){
    if (!dragId) return;
    e.preventDefault();
    var it = byId(dragId), m = minsAt(e.clientY);
    if (dropEl) { dropEl.remove(); dropEl = null; }
    if (!it) return;
    var len = dragLength(it), patch = { starts_at: atMinutes(dayKey, m).toISOString(), due_date: null };
    if (it.kind === 'reminder') patch.ends_at = null;
    else { patch.kind = 'block'; patch.ends_at = atMinutes(dayKey, m + len).toISOString(); }
    seenTip();
    saveItem(it.id, patch);
    toast((it.kind === 'reminder' ? 'Reminder moved to ' + fmtTime(atMinutes(dayKey, m)) : 'Blocked ' + fmtRange(atMinutes(dayKey, m), atMinutes(dayKey, m + len))) + ' · ' + fmtDayShort(dayKey));
  });

  // Pointer drag on the timeline: move or resize a block, move a reminder,
  // or tap an empty spot to start a new block there.
  var ptr = null;
  tl.addEventListener('pointerdown', function(e){
    if (e.button !== 0) return;
    var el = e.target.closest('.rm-ev[data-ev]');
    if (!el) { ptr = { empty: true, y: e.clientY }; return; }
    var it = byId(el.getAttribute('data-ev')); if (!it) return;
    ptr = { el: el, it: it, y: e.clientY, moved: false, resize: !!e.target.closest('[data-resize]'),
      s: minsOf(new Date(it.starts_at)), len: Math.round((endOf(it) - new Date(it.starts_at)) / 60000) };
    el.setPointerCapture(e.pointerId);
  });
  tl.addEventListener('pointermove', function(e){
    if (!ptr || ptr.empty) return;
    var dy = e.clientY - ptr.y;
    if (!ptr.moved && Math.abs(dy) < 5) return;
    ptr.moved = true; ptr.el.classList.add('is-moving');
    var dm = Math.round(dy / HOUR_PX * 60 / SNAP) * SNAP;
    if (ptr.resize) {
      ptr.nlen = Math.max(SNAP, ptr.len + dm);
      ptr.el.style.height = (ptr.nlen / 60 * HOUR_PX - 2) + 'px';
      var tm = ptr.el.querySelector('.rm-ev-time'); if (tm) tm.textContent = fmtRange(atMinutes(dayKey, ptr.s), atMinutes(dayKey, ptr.s + ptr.nlen));
    } else {
      ptr.ns = Math.max(0, Math.min(24 * 60 - SNAP, ptr.s + dm));
      ptr.el.style.top = (ptr.ns / 60 * HOUR_PX) + 'px';
      var tm2 = ptr.el.querySelector('.rm-ev-time'); if (tm2) tm2.textContent = fmtRange(atMinutes(dayKey, ptr.ns), atMinutes(dayKey, ptr.ns + ptr.len));
    }
  });
  tl.addEventListener('pointerup', function(e){
    var p = ptr; ptr = null;
    if (!p) return;
    if (p.empty) {
      if (Math.abs(e.clientY - p.y) > 5) return;
      var m = Math.floor(((e.clientY - tl.getBoundingClientRect().top) / HOUR_PX * 60) / 30) * 30;
      seenTip();
      openEditor(null, { kind: 'block', starts_at: atMinutes(dayKey, m).toISOString(), ends_at: atMinutes(dayKey, m + 60).toISOString(), list: view.type === 'list' ? view.key : 'Personal' });
      return;
    }
    if (!p.moved) { openEditor(p.it); return; }
    seenTip();
    var patch;
    if (p.resize) patch = { ends_at: atMinutes(dayKey, p.s + (p.nlen || p.len)).toISOString() };
    else {
      var ns = p.ns == null ? p.s : p.ns;
      patch = { starts_at: atMinutes(dayKey, ns).toISOString() };
      if (p.it.kind === 'block') patch.ends_at = atMinutes(dayKey, ns + p.len).toISOString();
    }
    saveItem(p.it.id, patch);
  });
  tl.addEventListener('pointercancel', function(){ ptr = null; renderDay(); });
  tl.addEventListener('keydown', function(e){
    var el = e.target.closest('.rm-ev[data-ev]');
    if (el && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openEditor(byId(el.getAttribute('data-ev'))); }
  });

  // ─── Google buttons ─────────────────────────────────────────────────────
  $('rmGConnect').addEventListener('click', gConnect);
  $('rmGSync').addEventListener('click', function(){ gSyncAll(false); });
  $('rmGDisconnect').addEventListener('click', gDisconnect);

  // Keep the now line moving and pick up changes from your other devices.
  setInterval(function(){ if (dayKey === todayKey()) renderDay(); }, 60000);
  document.addEventListener('visibilitychange', async function(){
    if (document.visibilityState !== 'visible' || DEMO) return;
    try { items = await store.list(); renderAll(); refreshDayEvents(); } catch (e) {}
  });

  // ─── boot ───────────────────────────────────────────────────────────────
  function gate(title, body, hideSignIn){
    $('rmLoading').hidden = true;
    $('rmGateTitle').textContent = title;
    $('rmGateBody').textContent = body;
    $('rmGateSignIn').hidden = !!hideSignIn;
    $('rmGate').hidden = false;
  }
  async function boot(){
    if (!DEMO) {
      if (!sb) return gate('Couldn’t load', 'The page couldn’t reach the database. Check your connection and reload.', true);
      var s = (await sb.auth.getSession()).data.session;
      if (!s) return gate('Sign in to continue', 'Reminders is private. Sign in through the client portal, then come back here.');
      var prof = (await sb.from('profiles').select('role').eq('id', s.user.id).maybeSingle()).data;
      if (!((prof && prof.role === 'coach') || s.user.email === COACH_EMAIL)) return gate('Not available', 'This page is a private tool.', true);
    }
    try { items = await store.list(); }
    catch (e) {
      return gate('One setup step left', 'Run scripts/personal_reminders.sql in the Supabase SQL editor, then reload. (' + (e.message || e) + ')', true);
    }
    $('rmLoading').hidden = true;
    $('rmApp').hidden = false;
    $('rmDemoNote').hidden = !DEMO;
    renderGoogle();
    renderAll();
    scrollDayToNow();
    if (DEMO) refreshDayEvents(); else gResume();
    if (matchMedia('(min-width: 881px)').matches) $('rmQuickInput').focus();
  }
  boot();
})();
