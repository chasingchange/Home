// Strong Analysis Tool — shared by the public tool page (/strong-analysis/)
// and the client's Body page (client-portal/body/, Fitness → Strong).
// Exposes window.CCStrong:
//
//   CCStrong.parse(text, { unit:'auto'|'lb'|'kg' })
//       → { sessions:{ <exercise>: [session…] }, sets, skipped, unit, error? }
//     Reads a Strong export (also Hevy, or any set-log CSV with Date /
//     Exercise / Weight / Reps columns). One session per exercise per day.
//   CCStrong.merge(data, parsed, fileName) → new saved-data object
//     A newer export replaces the days it covers; other days are kept.
//   CCStrong.mount(el, { data, onImport, importLabel, emptyHtml }) → { setData(d) }
//     Draws the analysis (exercise picker, chart, PRs, sessions) into el.
//     onImport(file) is called when the person picks a CSV.
//
// Saved data (client_strong_logs.data, or localStorage on the public page):
//   { v:1, updated:'<iso>', files:[{ name, at, sets }],
//     sessions:{ "<Exercise>": [{ d:'YYYY-MM-DD', w:'<workout>', s:<sets>, r:<reps>,
//                                 v:<volume lb>, mw:<max weight lb>, br:<reps at max>, e:<est 1RM lb> }] } }
// Weights are always stored in lb; the kg view converts on display.
(function () {
  if (window.CCStrong) return;

  var KG = 2.20462;
  var MS_DAY = 86400000;

  // ─── CSV parsing ─────────────────────────────────────────────────────────
  function norm(h) { return String(h || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); }

  function findCol(headers, aliases) {
    var hs = headers.map(norm), as = aliases.map(norm);
    for (var a = 0; a < as.length; a++) { var i = hs.indexOf(as[a]); if (i !== -1) return i; }
    for (var j = 0; j < hs.length; j++) {
      for (var k = 0; k < as.length; k++) {
        if (as[k].length < 4) continue;
        if (hs[j].indexOf(as[k]) === 0) return j;
      }
    }
    return -1;
  }

  function splitRows(text, delim) {
    var rows = [], row = [], field = '', q = false;
    for (var i = 0; i < text.length; i++) {
      var c = text[i], n = text[i + 1];
      if (q) {
        if (c === '"' && n === '"') { field += '"'; i++; }
        else if (c === '"') q = false;
        else field += c;
      } else if (c === '"') q = true;
      else if (c === delim) { row.push(field); field = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && n === '\n') i++;
        row.push(field); field = '';
        if (row.length > 1 || row[0] !== '') rows.push(row);
        row = [];
      } else field += c;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return rows;
  }

  var MONTHS = { jan:1, feb:2, mar:3, apr:4, may:5, jun:6, jul:7, aug:8, sep:9, oct:10, nov:11, dec:12 };
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  // The workout's own calendar day, as written in the file (no time-zone shift).
  function dayOf(raw) {
    var s = String(raw || '').trim(), m;
    if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) return m[1] + '-' + pad(+m[2]) + '-' + pad(+m[3]);
    if ((m = s.match(/^(\d{1,2})\s+([A-Za-z]{3})[a-z]*\.?,?\s+(\d{4})/)) && MONTHS[m[2].toLowerCase()]) return m[3] + '-' + pad(MONTHS[m[2].toLowerCase()]) + '-' + pad(+m[1]);
    if ((m = s.match(/^([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/)) && MONTHS[m[1].toLowerCase()]) return m[3] + '-' + pad(MONTHS[m[1].toLowerCase()]) + '-' + pad(+m[2]);
    if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/))) return m[3] + '-' + pad(+m[1]) + '-' + pad(+m[2]);
    var d = new Date(s);
    if (isNaN(d.getTime())) return null;
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function num(raw, decimalComma) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s) return null;
    if (decimalComma) s = s.replace(/\./g, '').replace(',', '.');
    var v = parseFloat(s.replace(/[^0-9.\-]/g, ''));
    return isFinite(v) ? v : null;
  }

  function r1(n) { return Math.round(n * 10) / 10; }

  function parse(text, opts) {
    opts = opts || {};
    text = String(text || '').replace(/^﻿/, '');
    var first = text.split(/\r?\n/, 1)[0] || '';
    var delim = (first.split(';').length > first.split(',').length) ? ';' : ',';
    var rows = splitRows(text, delim);
    if (rows.length < 2) return { error: 'empty' };
    var h = rows[0];
    var di = findCol(h, ['date', 'start time', 'start_time', 'workout date']);
    var ei = findCol(h, ['exercise name', 'exercise_title', 'exercise', 'movement', 'lift']);
    var wi = findCol(h, ['workout name', 'workout_name', 'title', 'routine']);
    var wti = findCol(h, ['weight', 'weight kg', 'weight lbs', 'weight lb', 'weight_kg', 'weight_lbs']);
    var ri = findCol(h, ['reps', 'rep count', 'reps completed']);
    var si = findCol(h, ['set order', 'set type', 'set index']);
    if (di === -1 || ei === -1 || ri === -1) return { error: 'columns' };

    var unit = opts.unit === 'kg' || opts.unit === 'lb' ? opts.unit : null;
    if (!unit) {
      var wh = wti === -1 ? '' : norm(h[wti]);
      unit = /\bkg\b|kgs|kilo/.test(wh) ? 'kg' : 'lb';
    }
    var toLb = unit === 'kg' ? KG : 1;

    var groups = {}, order = [], skipped = 0, sets = 0;
    for (var i = 1; i < rows.length; i++) {
      var r = rows[i];
      if (!r || r.every(function (c) { return !c || !String(c).trim(); })) continue;
      var ex = String(r[ei] || '').trim();
      var day = dayOf(r[di]);
      var setTag = si === -1 ? '' : String(r[si] || '').trim().toLowerCase();
      if (/rest/.test(setTag)) continue; // Strong's rest-timer rows
      var reps = num(r[ri], delim === ';');
      if (!ex || !day || reps == null || reps <= 0) { skipped++; continue; }
      var wt = wti === -1 ? 0 : num(r[wti], delim === ';');
      if (wt == null) wt = 0; // bodyweight sets
      wt = wt * toLb;
      var key = ex + '|' + day;
      var g = groups[key];
      if (!g) { g = groups[key] = { ex: ex, d: day, w: '', sets: [] }; order.push(key); }
      var wn = wi === -1 ? '' : String(r[wi] || '').trim();
      if (!g.w && wn) g.w = wn;
      g.sets.push([wt, reps]);
      sets++;
    }
    if (!sets) return { error: 'norows', skipped: skipped };

    var sessions = {};
    order.forEach(function (k) {
      var g = groups[k];
      var vol = 0, reps = 0, mw = -1, br = 0, e = 0;
      g.sets.forEach(function (s) {
        vol += s[0] * s[1]; reps += s[1];
        if (s[0] > mw || (s[0] === mw && s[1] > br)) { mw = s[0]; br = s[1]; }
        // Epley, from the set that projects highest (capped at 12 reps, where it stops being useful).
        var est = s[0] * (1 + Math.min(s[1], 12) / 30);
        if (s[1] === 1) est = s[0];
        if (est > e) e = est;
      });
      (sessions[g.ex] = sessions[g.ex] || []).push({ d: g.d, w: g.w, s: g.sets.length, r: reps, v: r1(vol), mw: r1(mw), br: br, e: r1(e) });
    });
    Object.keys(sessions).forEach(function (ex) { sessions[ex].sort(function (a, b) { return a.d < b.d ? -1 : a.d > b.d ? 1 : 0; }); });
    return { sessions: sessions, sets: sets, skipped: skipped, unit: unit, exercises: Object.keys(sessions).length };
  }

  function merge(data, parsed, fileName) {
    var out = { v: 1, updated: new Date().toISOString(), files: ((data && data.files) || []).slice(-19), sessions: {} };
    var old = (data && data.sessions) || {};
    Object.keys(old).forEach(function (ex) { out.sessions[ex] = old[ex].slice(); });
    Object.keys(parsed.sessions).forEach(function (ex) {
      var byDay = {};
      (out.sessions[ex] || []).forEach(function (s) { byDay[s.d] = s; });
      parsed.sessions[ex].forEach(function (s) { byDay[s.d] = s; });
      out.sessions[ex] = Object.keys(byDay).sort().map(function (d) { return byDay[d]; });
    });
    out.files.push({ name: String(fileName || 'Strong export').slice(0, 120), at: out.updated, sets: parsed.sets });
    return out;
  }

  function stats(data) {
    var ses = (data && data.sessions) || {}, days = {}, sets = 0, vol = 0, n = 0;
    Object.keys(ses).forEach(function (ex) {
      ses[ex].forEach(function (s) { days[s.d] = 1; sets += s.s || 0; vol += s.v || 0; n++; });
    });
    var ds = Object.keys(days).sort();
    return { exercises: Object.keys(ses).length, workouts: ds.length, sets: sets, volume: vol, first: ds[0] || null, last: ds[ds.length - 1] || null, sessions: n };
  }

  // ─── Helpers for the view ───────────────────────────────────────────────
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
  }
  function t(d) { return Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)); }
  function iso(ms) { return new Date(ms).toISOString().slice(0, 10); }
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function fmtDay(d, year) { return MON[+d.slice(5, 7) - 1] + ' ' + (+d.slice(8, 10)) + (year === false ? '' : ', ' + d.slice(0, 4)); }
  function fmtNum(n, dp) {
    if (n == null || !isFinite(n)) return '—';
    return Number(n).toLocaleString(undefined, { maximumFractionDigits: dp == null ? 0 : dp, minimumFractionDigits: 0 });
  }
  function fmtBig(n) {
    if (n == null || !isFinite(n)) return '—';
    if (Math.abs(n) >= 1e6) return (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e4) return Math.round(n / 1e3) + 'k';
    return fmtNum(n, Math.abs(n) < 10 ? 1 : 0);
  }

  var GROUPS = [['session', 'Session'], ['week', 'Week'], ['month', 'Month'], ['quarter', 'Quarter'], ['year', 'Year']];
  function bucket(d, g) {
    var y = +d.slice(0, 4), m = +d.slice(5, 7) - 1;
    if (g === 'week') { var ms = t(d), dow = (new Date(ms).getUTCDay() + 6) % 7; return iso(ms - dow * MS_DAY); }
    if (g === 'month') return y + '-' + pad(m + 1) + '-01';
    if (g === 'quarter') return y + '-' + pad(Math.floor(m / 3) * 3 + 1) + '-01';
    if (g === 'year') return y + '-01-01';
    return d;
  }
  function bucketLabel(d, g) {
    if (g === 'month') return MON[+d.slice(5, 7) - 1] + ' ’' + d.slice(2, 4);
    if (g === 'quarter') return 'Q' + (Math.floor((+d.slice(5, 7) - 1) / 3) + 1) + ' ’' + d.slice(2, 4);
    if (g === 'year') return d.slice(0, 4);
    return MON[+d.slice(5, 7) - 1] + ' ' + (+d.slice(8, 10)) + ' ’' + d.slice(2, 4);
  }
  function bucketTitle(d, g) {
    if (g === 'session') return fmtDay(d);
    if (g === 'week') return 'Week of ' + fmtDay(d);
    if (g === 'month') return MON[+d.slice(5, 7) - 1] + ' ' + d.slice(0, 4);
    if (g === 'quarter') return 'Q' + (Math.floor((+d.slice(5, 7) - 1) / 3) + 1) + ' ' + d.slice(0, 4);
    return d.slice(0, 4);
  }
  // Volume, sets and reps add up; strength (1RM, max weight, top-set reps) takes the best.
  function group(list, g) {
    if (g === 'session') return list.map(function (s) { var o = {}; for (var k in s) o[k] = s[k]; o.n = 1; return o; });
    var map = {}, keys = [];
    list.forEach(function (s) {
      var k = bucket(s.d, g), b = map[k];
      if (!b) { map[k] = { d: k, s: s.s, r: s.r, v: s.v, mw: s.mw, br: s.br, e: s.e, n: 1 }; keys.push(k); return; }
      b.s += s.s; b.r += s.r; b.v = r1(b.v + s.v); b.n++;
      if (s.e > b.e) b.e = s.e;
      if (s.mw > b.mw || (s.mw === b.mw && s.br > b.br)) { b.mw = s.mw; b.br = s.br; }
    });
    return keys.sort().map(function (k) { return map[k]; });
  }

  function linreg(xs, ys) {
    var n = xs.length; if (n < 2) return null;
    var sx = 0, sy = 0, sxy = 0, sxx = 0;
    for (var i = 0; i < n; i++) { sx += xs[i]; sy += ys[i]; sxy += xs[i] * ys[i]; sxx += xs[i] * xs[i]; }
    var den = n * sxx - sx * sx; if (!den) return null;
    var slope = (n * sxy - sx * sy) / den;
    return { slope: slope, intercept: (sy - slope * sx) / n };
  }

  var METRICS = {
    e: { label: 'Est. 1RM', short: 'Est. 1RM', weight: true },
    mw: { label: 'Heaviest set', short: 'Heaviest', weight: true },
    br: { label: 'Top-set reps', short: 'Reps', weight: false }
  };
  var BARS = { v: 'Volume', s: 'Sets', r: 'Reps', off: 'Off' };
  var RANGES = [['3m', '3M'], ['6m', '6M'], ['1y', '1Y'], ['ytd', 'YTD'], ['all', 'All']];

  function prefs(key) {
    try { return JSON.parse(localStorage.getItem(key) || '{}') || {}; } catch (e) { return {}; }
  }

  // ─── The view ──────────────────────────────────────────────────────────
  function mount(el, opts) {
    opts = opts || {};
    var PKEY = 'ccStrong.view';
    var p = prefs(PKEY);
    var st = {
      data: opts.data || null,
      ex: p.ex || '', workout: p.workout || 'ALL', metric: METRICS[p.metric] ? p.metric : 'e',
      bars: BARS[p.bars] ? p.bars : 'v', group: p.group || 'session', range: p.range || 'all',
      trend: p.trend !== false, unit: p.unit === 'kg' ? 'kg' : 'lb', goals: p.goals || {}
    };
    function save() {
      try { localStorage.setItem(PKEY, JSON.stringify({ ex: st.ex, workout: st.workout, metric: st.metric, bars: st.bars, group: st.group, range: st.range, trend: st.trend, unit: st.unit, goals: st.goals })); } catch (e) {}
    }
    // What's drawn: bodyweight lifts (no weight logged) chart reps instead of weight.
    var cur = { m: st.metric, b: st.bars };
    var U = function () { return st.unit === 'kg' ? 1 / KG : 1; };
    var uLabel = function () { return st.unit; };
    var w = function (lb, dp) { return fmtNum(lb * U(), dp == null ? 0 : dp); };

    el.classList.add('sa-root');
    el.innerHTML = '';
    var fileInput = document.createElement('input');
    fileInput.type = 'file'; fileInput.accept = '.csv,text/csv'; fileInput.hidden = true;
    fileInput.addEventListener('change', function () {
      var f = fileInput.files && fileInput.files[0];
      fileInput.value = '';
      if (f && opts.onImport) opts.onImport(f);
    });
    el.appendChild(fileInput);
    var host = document.createElement('div');
    el.appendChild(host);

    function exerciseList() {
      var ses = (st.data && st.data.sessions) || {};
      return Object.keys(ses).map(function (ex) {
        var list = ses[ex], wk = {};
        list.forEach(function (s) { if (s.w) wk[s.w] = 1; });
        return { name: ex, n: list.length, last: list.length ? list[list.length - 1].d : '', workouts: wk };
      }).sort(function (a, b) { return b.n - a.n || a.name.localeCompare(b.name); });
    }

    function rangeBounds(list) {
      if (!list.length) return [0, Infinity];
      var lastMs = t(list[list.length - 1].d), y = +list[list.length - 1].d.slice(0, 4);
      var r = st.range;
      if (r === 'all') return [0, Infinity];
      if (/^y\d{4}$/.test(r)) { var yy = +r.slice(1); return [Date.UTC(yy, 0, 1), Date.UTC(yy, 11, 31)]; }
      if (r === 'ytd') return [Date.UTC(y, 0, 1), lastMs];
      var days = { '3m': 91, '6m': 182, '1y': 365 }[r] || 36500;
      return [lastMs - days * MS_DAY, lastMs];
    }

    function seg(name, items, val) {
      return '<div class="sa-seg" role="group" data-seg="' + name + '">' + items.map(function (it) {
        return '<button type="button" class="sa-seg-btn' + (String(it[0]) === String(val) ? ' is-active' : '') + '" data-v="' + esc(it[0]) + '">' + esc(it[1]) + '</button>';
      }).join('') + '</div>';
    }

    function render() {
      var exs = exerciseList();
      if (!exs.length) {
        host.innerHTML = '<div class="sa-card sa-empty">' + (opts.emptyHtml || '<h3 class="sa-h3">No workouts yet</h3><p class="sa-sub">Upload your Strong export to see every lift charted over time.</p>') +
          (opts.onImport ? '<p style="margin:18px 0 0;"><button type="button" class="sa-btn sa-btn--primary" data-act="import">' + esc(opts.importLabel || 'Upload Strong CSV') + '</button></p>' : '') + '</div>';
        return;
      }
      var workouts = {};
      exs.forEach(function (e) { Object.keys(e.workouts).forEach(function (k) { workouts[k] = 1; }); });
      var wList = Object.keys(workouts).sort();
      if (st.workout !== 'ALL' && !workouts[st.workout]) st.workout = 'ALL';
      var shown = exs.filter(function (e) { return st.workout === 'ALL' || e.workouts[st.workout]; });
      if (!shown.some(function (e) { return e.name === st.ex; })) st.ex = shown.length ? shown[0].name : '';
      var all = (st.data.sessions[st.ex] || []).filter(function (s) { return st.workout === 'ALL' || s.w === st.workout; });
      var noWeight = all.length && all.every(function (s) { return !s.mw; });
      cur.m = noWeight && METRICS[st.metric].weight ? 'br' : st.metric;
      cur.b = noWeight && st.bars === 'v' ? 'r' : st.bars;
      var years = {};
      all.forEach(function (s) { years[s.d.slice(0, 4)] = 1; });
      var yList = Object.keys(years).sort().reverse();
      if (/^y\d{4}$/.test(st.range) && !years[st.range.slice(1)]) st.range = 'all';
      var b = rangeBounds(all);
      var inRange = all.filter(function (s) { var m = t(s.d); return m >= b[0] && m <= b[1]; });
      var series = group(inRange, st.group);
      var M = METRICS[cur.m];
      var sum = stats(st.data);

      // PRs from every session, whatever range is picked, so a PR never reads wrong.
      var bestE = null, bestMw = null, bestV = null, bestR = null;
      all.forEach(function (s) {
        if (!bestE || s.e > bestE.e) bestE = s;
        if (!bestMw || s.mw > bestMw.mw || (s.mw === bestMw.mw && s.br > bestMw.br)) bestMw = s;
        if (!bestV || s.v > bestV.v) bestV = s;
        if (!bestR || s.br > bestR.br) bestR = s;
      });
      var latest = all[all.length - 1];
      var bw = bestMw && bestMw.mw === 0; // bodyweight movement
      var prs = [];
      if (latest && all.length > 1) {
        if (!bw && latest.e >= bestE.e && latest.e > 0) prs.push('Est. 1RM ' + w(latest.e) + ' ' + uLabel());
        if (!bw && latest.mw >= bestMw.mw && latest.mw > 0) prs.push('Heaviest set ' + w(latest.mw) + ' ' + uLabel() + ' × ' + latest.br);
        if (bw && latest.br >= bestR.br) prs.push('Top set ' + latest.br + ' reps');
        if (latest.v >= bestV.v && latest.v > 0) prs.push('Volume ' + w(latest.v) + ' ' + uLabel());
      }

      var first = inRange[0], last = inRange[inRange.length - 1];
      var change = first && last && first[cur.m] ? (last[cur.m] - first[cur.m]) / first[cur.m] * 100 : null;
      var spanDays = first && last ? (t(last.d) - t(first.d)) / MS_DAY : 0;

      // Trend + goal projection (from the points on the chart).
      var trend = null, proj = null;
      if (series.length >= 2) {
        var t0 = t(series[0].d);
        var xs = series.map(function (s) { return (t(s.d) - t0) / MS_DAY; });
        var reg = linreg(xs, series.map(function (s) { return s[cur.m]; }));
        if (reg) {
          trend = { vals: xs.map(function (x) { return reg.slope * x + reg.intercept; }), perWeek: reg.slope * 7 };
          var goalKey = st.ex + '|' + cur.m;
          var goal = st.goals[goalKey] != null && st.goals[goalKey] !== '' ? +st.goals[goalKey] / (M.weight ? U() : 1) : null;
          var lastX = xs[xs.length - 1], lastVal = series[series.length - 1][cur.m];
          if (goal != null && isFinite(goal)) {
            if (goal <= lastVal) proj = { kind: 'done' };
            else if (reg.slope <= 1e-6) proj = { kind: 'flat' };
            else {
              var gx = (goal - reg.intercept) / reg.slope, away = Math.max(0, gx - lastX);
              proj = away > 365 * 3 ? { kind: 'far' } : { kind: 'eta', date: iso(t0 + gx * MS_DAY), weeks: Math.max(1, Math.round(away / 7)) };
            }
            proj.goal = goal;
          }
        }
      }

      var goalVal = st.goals[st.ex + '|' + cur.m];
      var h = '';
      // Overview
      h += '<div class="sa-overview">' +
        tile('Workouts', fmtNum(sum.workouts), sum.first ? fmtDay(sum.first) + ' – ' + fmtDay(sum.last) : '') +
        tile('Sets logged', fmtNum(sum.sets), fmtNum(sum.exercises) + ' exercises') +
        tile('Total volume', fmtBig(sum.volume * U()) + ' ' + uLabel(), 'every set, every lift') +
        tile('Last workout', sum.last ? fmtDay(sum.last) : '—', sum.last ? ago(sum.last) : '') +
        '</div>';

      // Controls
      h += '<div class="sa-card">' +
        '<div class="sa-controls">' +
        '<label class="sa-field sa-field--wide"><span class="sa-label">Exercise</span><select class="sa-input" data-f="ex">' +
        shown.map(function (e) { return '<option value="' + esc(e.name) + '"' + (e.name === st.ex ? ' selected' : '') + '>' + esc(e.name) + ' · ' + e.n + '</option>'; }).join('') +
        '</select></label>' +
        (wList.length > 1 ? '<label class="sa-field"><span class="sa-label">Workout</span><select class="sa-input" data-f="workout"><option value="ALL">All workouts</option>' +
          wList.map(function (x) { return '<option value="' + esc(x) + '"' + (x === st.workout ? ' selected' : '') + '>' + esc(x) + '</option>'; }).join('') + '</select></label>' : '') +
        '<label class="sa-field sa-field--goal"><span class="sa-label">' + esc(M.short) + ' goal' + (M.weight ? ' (' + uLabel() + ')' : '') + '</span><input class="sa-input" data-f="goal" type="number" inputmode="decimal" min="0" placeholder="optional" value="' + esc(goalVal == null ? '' : goalVal) + '" /></label>' +
        '</div>' +
        '<div class="sa-toolbar">' +
        '<div><span class="sa-label">Line</span>' + seg('metric', [['e', 'Est. 1RM'], ['mw', 'Heaviest'], ['br', 'Reps']], cur.m) + '</div>' +
        '<div><span class="sa-label">Bars</span>' + seg('bars', [['v', 'Volume'], ['s', 'Sets'], ['r', 'Reps'], ['off', 'Off']], cur.b) + '</div>' +
        '<div><span class="sa-label">Group by</span>' + seg('group', GROUPS, st.group) + '</div>' +
        '<div><span class="sa-label">Units</span>' + seg('unit', [['lb', 'lb'], ['kg', 'kg']], st.unit) + '</div>' +
        '</div>' +
        '<div class="sa-toolbar">' +
        '<div><span class="sa-label">Range</span>' + seg('range', RANGES.concat(yList.length > 1 ? yList.map(function (y) { return ['y' + y, y]; }) : []), st.range) + '</div>' +
        '<label class="sa-check"><input type="checkbox" data-f="trend"' + (st.trend ? ' checked' : '') + ' /> Trend line</label>' +
        '</div>';

      // Chart
      h += '<div class="sa-chart" data-chart></div>';
      h += '<div class="sa-legend">' +
        '<span><i class="sa-key sa-key--line"></i>' + esc(M.label) + (M.weight ? ' (' + uLabel() + ')' : '') + '</span>' +
        (cur.b !== 'off' ? '<span><i class="sa-key sa-key--bar"></i>' + esc(BARS[cur.b]) + (cur.b === 'v' ? ' (' + uLabel() + ')' : '') + '</span>' : '') +
        (st.trend && trend ? '<span><i class="sa-key sa-key--trend"></i>Trend</span>' : '') +
        (goalVal ? '<span><i class="sa-key sa-key--goal"></i>Goal</span>' : '') +
        '</div>';

      if (proj) {
        var gtxt = M.weight ? w(proj.goal) + ' ' + uLabel() : fmtNum(proj.goal) + ' reps';
        var msg = proj.kind === 'done' ? 'You’re already at or past your ' + gtxt + ' goal. Time to set a new one.'
          : proj.kind === 'flat' ? 'At the current pace, ' + gtxt + ' isn’t on track yet — this lift is flat or trending down over the range picked.'
          : proj.kind === 'far' ? gtxt + ' is more than three years out at this pace.'
          : 'At this pace you’re on track for ' + gtxt + ' around <b>' + fmtDay(proj.date) + '</b> — about ' + proj.weeks + ' week' + (proj.weeks === 1 ? '' : 's') + ' away.';
        h += '<p class="sa-note' + (proj.kind === 'flat' || proj.kind === 'far' ? ' is-warn' : proj.kind === 'done' ? ' is-ok' : '') + '">' + msg + '</p>';
      }
      h += '</div>';

      // Lift summary
      h += '<div class="sa-grid">';
      h += '<div class="sa-card sa-hero">' +
        '<p class="sa-hero-kicker">' + esc(st.ex) + '</p>' +
        (prs.length ? '<p class="sa-hero-pr">New PR last session · ' + fmtDay(latest.d) + '</p><p class="sa-hero-pr-sub">' + esc(prs.join(' · ')) + '</p>' : '<p class="sa-hero-big">' + (bw ? bestR.br + ' reps' : w(bestE.e) + ' ' + uLabel()) + '</p><p class="sa-hero-pr-sub">' + (bw ? 'Best set' : 'All-time estimated 1RM') + ', ' + fmtDay(bw ? bestR.d : bestE.d) + '</p>') +
        '<dl class="sa-hero-stats">' +
        (bw ? '' : '<div><dt>Heaviest set</dt><dd>' + w(bestMw.mw) + ' × ' + bestMw.br + '</dd></div>') +
        (bw ? '' : '<div><dt>Best volume</dt><dd>' + fmtBig(bestV.v * U()) + '</dd></div>') +
        '<div><dt>Sessions</dt><dd>' + all.length + '</dd></div>' +
        '</dl></div>';
      h += '<div class="sa-card"><h3 class="sa-h3">In this range</h3><dl class="sa-kv">' +
        kv('Sessions', inRange.length) +
        kv('Change in ' + M.short.toLowerCase(), change == null ? '—' : '<span class="' + (change >= 0 ? 'sa-up' : 'sa-down') + '">' + (change >= 0 ? '+' : '') + change.toFixed(1) + '%</span>') +
        kv('Trend', trend && spanDays >= 14 ? (trend.perWeek >= 0 ? '+' : '') + (M.weight ? fmtNum(trend.perWeek * U(), 1) + ' ' + uLabel() : fmtNum(trend.perWeek, 1) + ' reps') + ' / week' : '—') +
        kv('Sets', fmtNum(inRange.reduce(function (a, s) { return a + s.s; }, 0))) +
        kv('Volume', fmtBig(inRange.reduce(function (a, s) { return a + s.v; }, 0) * U()) + ' ' + uLabel()) +
        kv('Training gap', gapText(inRange)) +
        '</dl></div>';
      h += '</div>';

      // Recent sessions
      var recent = inRange.slice(-12).reverse();
      h += '<div class="sa-card"><h3 class="sa-h3">Sessions</h3><p class="sa-sub">Most recent first' + (inRange.length > 12 ? ', last 12 of ' + inRange.length : '') + '.</p>' +
        '<div class="sa-table-wrap"><table class="sa-table"><thead><tr><th>Date</th><th>Workout</th><th>Sets</th><th>Top set</th><th>Est. 1RM</th><th>Volume</th></tr></thead><tbody>' +
        recent.map(function (s) {
          var pr = !bw && s === bestE;
          return '<tr' + (pr ? ' class="is-pr"' : '') + '><td>' + fmtDay(s.d) + (pr ? ' <span class="sa-badge">PR</span>' : '') + '</td><td>' + esc(s.w || '—') + '</td><td>' + s.s + '</td><td>' + (s.mw ? w(s.mw, 1) + ' × ' + s.br : s.br + ' reps') + '</td><td>' + (s.e ? w(s.e) : '—') + '</td><td>' + (s.v ? fmtNum(s.v * U()) : '—') + '</td></tr>';
        }).join('') +
        '</tbody></table></div></div>';

      // Top lifts
      var top = exs.filter(function (e) { return st.data.sessions[e.name].some(function (s) { return s.e > 0; }); }).slice(0, 8);
      if (top.length > 1) {
        h += '<div class="sa-card"><h3 class="sa-h3">Your most-trained lifts</h3><p class="sa-sub">Tap one to chart it.</p><div class="sa-lifts">' +
          top.map(function (e) {
            var list = st.data.sessions[e.name], be = 0;
            list.forEach(function (s) { if (s.e > be) be = s.e; });
            return '<button type="button" class="sa-lift' + (e.name === st.ex ? ' is-active' : '') + '" data-ex="' + esc(e.name) + '"><b>' + esc(e.name) + '</b><span>' + w(be) + ' ' + uLabel() + ' est. 1RM · ' + e.n + ' sessions · last ' + fmtDay(e.last, false) + '</span></button>';
          }).join('') + '</div></div>';
      }

      host.innerHTML = h;
      drawChart(host.querySelector('[data-chart]'), series, trend, goalVal);
    }

    function tile(label, value, sub) {
      return '<div class="sa-tile"><p class="sa-tile-label">' + esc(label) + '</p><p class="sa-tile-value">' + esc(value) + '</p><p class="sa-tile-sub">' + esc(sub) + '</p></div>';
    }
    function kv(k, v) { return '<div><dt>' + esc(k) + '</dt><dd>' + v + '</dd></div>'; }
    function ago(d) {
      var now = new Date(), today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
      var n = Math.round((today - t(d)) / MS_DAY);
      if (n <= 0) return 'today';
      if (n === 1) return 'yesterday';
      if (n < 60) return n + ' days ago';
      if (n < 730) return Math.round(n / 30.4) + ' months ago';
      return Math.round(n / 365) + ' years ago';
    }
    function gapText(list) {
      if (list.length < 2) return '—';
      var g = 0;
      for (var i = 1; i < list.length; i++) g = Math.max(g, (t(list[i].d) - t(list[i - 1].d)) / MS_DAY);
      return 'longest ' + Math.round(g) + ' days';
    }

    // ─── Chart (plain SVG) ────────────────────────────────────────────────
    var chartState = null;
    function drawChart(box, series, trend, goalRaw) {
      chartState = { box: box, series: series, trend: trend, goalRaw: goalRaw };
      if (!box) return;
      if (!series.length) { box.innerHTML = '<p class="sa-sub" style="padding:40px 0;text-align:center;">No sessions in this range.</p>'; return; }
      var W = Math.max(280, box.clientWidth || 600), H = W < 560 ? 240 : 300;
      var padL = 44, padR = cur.b !== 'off' ? 46 : 14, padT = 14, padB = 30;
      var iw = W - padL - padR, ih = H - padT - padB;
      var M = METRICS[cur.m], f = M.weight ? U() : 1;
      var line = series.map(function (s) { return s[cur.m] * f; });
      var goal = goalRaw != null && goalRaw !== '' && isFinite(+goalRaw) ? +goalRaw : null;
      var tv = st.trend && trend ? trend.vals.map(function (v) { return v * f; }) : null;
      var lo = Math.min.apply(null, line.concat(tv || [], goal != null ? [goal] : []));
      var hi = Math.max.apply(null, line.concat(tv || [], goal != null ? [goal] : []));
      if (hi === lo) { hi += 5; lo = Math.max(0, lo - 5); }
      var padY = (hi - lo) * 0.12; lo = Math.max(0, lo - padY); hi += padY;
      var ticks = niceTicks(lo, hi, 4); lo = ticks[0]; hi = ticks[ticks.length - 1];
      var barKey = cur.b, bars = barKey === 'off' ? null : series.map(function (s) { return barKey === 'v' ? s.v * U() : s[barKey]; });
      var bMax = bars ? Math.max.apply(null, bars) || 1 : 1;
      var bTicks = bars ? niceTicks(0, bMax, 4) : null; if (bTicks) bMax = bTicks[bTicks.length - 1];
      var n = series.length, step = iw / n;
      var X = function (i) { return padL + step * (i + 0.5); };
      var Y = function (v) { return padT + ih - (v - lo) / (hi - lo) * ih; };
      var YB = function (v) { return padT + ih - v / bMax * ih; };
      var s = '<svg class="sa-svg" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" role="img" aria-label="' + esc(st.ex + ' ' + M.label + ' over time') + '">';
      ticks.forEach(function (v) {
        s += '<line x1="' + padL + '" x2="' + (W - padR) + '" y1="' + Y(v) + '" y2="' + Y(v) + '" class="sa-grid-line"/>';
        s += '<text x="' + (padL - 8) + '" y="' + (Y(v) + 4) + '" text-anchor="end" class="sa-axis">' + fmtBig(v) + '</text>';
      });
      if (bTicks) bTicks.forEach(function (v) { s += '<text x="' + (W - padR + 8) + '" y="' + (YB(v) + 4) + '" class="sa-axis sa-axis--bar">' + fmtBig(v) + '</text>'; });
      if (bars) {
        var bw = Math.max(1.5, Math.min(26, step * 0.62));
        bars.forEach(function (v, i) { if (v > 0) s += '<rect x="' + (X(i) - bw / 2) + '" y="' + YB(v) + '" width="' + bw + '" height="' + (padT + ih - YB(v)) + '" rx="' + Math.min(4, bw / 3) + '" class="sa-bar"/>'; });
      }
      if (goal != null) s += '<line x1="' + padL + '" x2="' + (W - padR) + '" y1="' + Y(goal) + '" y2="' + Y(goal) + '" class="sa-goal-line"/>';
      if (tv) s += '<path d="' + tv.map(function (v, i) { return (i ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(v).toFixed(1); }).join('') + '" class="sa-trend"/>';
      s += '<path d="' + line.map(function (v, i) { return (i ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(v).toFixed(1); }).join('') + '" class="sa-line"/>';
      if (n <= 80) line.forEach(function (v, i) { s += '<circle cx="' + X(i) + '" cy="' + Y(v) + '" r="' + (n > 40 ? 2.5 : 3.5) + '" class="sa-dot"/>'; });
      var every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(iw / 78))));
      series.forEach(function (p, i) {
        if (i % every && i !== n - 1) return;
        if (i !== n - 1 && n - 1 - i < every * 0.6 && i % every === 0 && i !== 0) return;
        s += '<text x="' + X(i) + '" y="' + (H - 9) + '" text-anchor="middle" class="sa-axis">' + esc(bucketLabel(p.d, st.group)) + '</text>';
      });
      s += '<line class="sa-hover-line" x1="0" x2="0" y1="' + padT + '" y2="' + (padT + ih) + '" style="display:none"/>';
      s += '<rect x="' + padL + '" y="' + padT + '" width="' + iw + '" height="' + ih + '" fill="transparent" class="sa-hit"/>';
      s += '</svg><div class="sa-tip" hidden></div>';
      box.innerHTML = s;

      var svg = box.querySelector('svg'), tip = box.querySelector('.sa-tip'), hl = box.querySelector('.sa-hover-line');
      function at(e) {
        var r = svg.getBoundingClientRect();
        var x = (e.clientX - r.left) * (W / r.width);
        var i = Math.max(0, Math.min(n - 1, Math.floor((x - padL) / step)));
        var p = series[i];
        hl.style.display = ''; hl.setAttribute('x1', X(i)); hl.setAttribute('x2', X(i));
        tip.hidden = false;
        tip.innerHTML = '<b>' + esc(bucketTitle(p.d, st.group)) + '</b>' + (p.n > 1 ? '<small>' + p.n + ' sessions</small>' : (p.w ? '<small>' + esc(p.w) + '</small>' : '')) +
          '<span>' + esc(M.label) + ': <b>' + (M.weight ? w(p[cur.m], 1) + ' ' + uLabel() : p[cur.m]) + '</b></span>' +
          (p.mw ? '<span>Top set: ' + w(p.mw, 1) + ' × ' + p.br + '</span>' : '') +
          '<span>' + p.s + ' sets · ' + p.r + ' reps</span>' +
          (p.v ? '<span>Volume: ' + fmtNum(p.v * U()) + ' ' + uLabel() + '</span>' : '');
        var left = X(i) / W * r.width;
        var tw = tip.offsetWidth;
        tip.style.left = Math.max(0, Math.min(r.width - tw, left - tw / 2)) + 'px';
        tip.style.top = Math.max(0, (Y(line[i]) / H * r.height) - tip.offsetHeight - 14) + 'px';
      }
      function off() { tip.hidden = true; hl.style.display = 'none'; }
      svg.addEventListener('mousemove', at);
      svg.addEventListener('mouseleave', off);
      svg.addEventListener('touchstart', function (e) { if (e.touches[0]) at(e.touches[0]); }, { passive: true });
      svg.addEventListener('touchmove', function (e) { if (e.touches[0]) at(e.touches[0]); }, { passive: true });
    }

    function niceTicks(lo, hi, count) {
      var span = hi - lo || 1, raw = span / count, mag = Math.pow(10, Math.floor(Math.log10(raw)));
      var stepv = [1, 2, 2.5, 5, 10].map(function (m) { return m * mag; }).filter(function (v) { return v >= raw; })[0] || 10 * mag;
      var a = Math.floor(lo / stepv) * stepv, out = [];
      for (var v = a; v <= hi + stepv * 0.999; v += stepv) out.push(Math.round(v * 1000) / 1000);
      if (out.length < 2) out.push(a + stepv);
      return out;
    }

    // ─── Events ──────────────────────────────────────────────────────────
    host.addEventListener('click', function (e) {
      var b = e.target.closest('button');
      if (!b || !host.contains(b)) return;
      if (b.getAttribute('data-act') === 'import') { fileInput.click(); return; }
      if (b.hasAttribute('data-ex')) { st.ex = b.getAttribute('data-ex'); st.workout = 'ALL'; save(); render(); el.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
      var sg = b.closest('[data-seg]');
      if (sg) { st[sg.getAttribute('data-seg')] = b.getAttribute('data-v'); save(); render(); }
    });
    host.addEventListener('change', function (e) {
      var f = e.target.getAttribute('data-f');
      if (f === 'ex' || f === 'workout') { st[f] = e.target.value; save(); render(); }
      else if (f === 'trend') { st.trend = e.target.checked; save(); render(); }
    });
    var goalTimer = null;
    host.addEventListener('input', function (e) {
      if (e.target.getAttribute('data-f') !== 'goal') return;
      var v = e.target.value, k = st.ex + '|' + cur.m;
      if (v === '') delete st.goals[k]; else st.goals[k] = v;
      save();
      clearTimeout(goalTimer);
      goalTimer = setTimeout(function () {
        var pos = e.target.selectionStart;
        render();
        var inp = host.querySelector('[data-f="goal"]');
        if (inp) { inp.focus(); try { inp.setSelectionRange(pos, pos); } catch (er) {} }
      }, 500);
    });
    var rz = null, lastW = 0;
    window.addEventListener('resize', function () {
      clearTimeout(rz);
      rz = setTimeout(function () {
        if (!chartState || !chartState.box || !chartState.box.isConnected) return;
        var cw = chartState.box.clientWidth;
        if (!cw || cw === lastW) return;
        lastW = cw;
        drawChart(chartState.box, chartState.series, chartState.trend, chartState.goalRaw);
      }, 120);
    });

    render();
    return {
      setData: function (d) { st.data = d; render(); },
      pickFile: function () { fileInput.click(); }
    };
  }

  function importMessage(res) {
    if (res.error === 'columns') return 'That file doesn’t look like a Strong export — it needs Date, Exercise Name, Weight and Reps columns.';
    if (res.error === 'empty' || res.error === 'norows') return 'No sets found in that file.';
    return 'Imported ' + fmtNum(res.sets) + ' sets across ' + res.exercises + ' exercise' + (res.exercises === 1 ? '' : 's') + (res.unit === 'kg' ? ' (converted from kg)' : '') + (res.skipped ? ' · ' + res.skipped + ' row' + (res.skipped === 1 ? '' : 's') + ' skipped' : '') + '.';
  }

  window.CCStrong = { parse: parse, merge: merge, stats: stats, mount: mount, importMessage: importMessage, esc: esc };
})();
