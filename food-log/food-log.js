// Food Log Reader (/food-log/). Reads a food-diary CSV and charts it.
// Exposes window.CCFoodLog:
//
//   CCFoodLog.parse(text) → { days, entries, skipped, source, error? }
//     Reads MyFitnessPal, Cronometer (servings or daily summary) and Lose It!
//     exports, or any CSV with a date and calories (or macros) column.
//   CCFoodLog.merge(data, parsed) → new saved-data object
//     A newer export replaces the days it covers; other days are kept.
//   CCFoodLog.mount(el) → { set({ data, targets, sample }) }
//
// Saved data (this browser only, for now):
//   { v:1, updated:'<iso>', days:{ 'YYYY-MM-DD': [{ m:<meal>, f:<food>,
//     k:<kcal>, p:<protein g>, c:<carbs g>, t:<fat g>, b:<fiber g> }] } }
// A nutrient the file doesn't have is null, never 0.
(function (root) {
  if (root.CCFoodLog) return;

  var MS_DAY = 86400000;
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function pad(n) { return (n < 10 ? '0' : '') + n; }

  // ─── CSV parsing ─────────────────────────────────────────────────────────
  function norm(h) { return String(h || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); }
  // Whole-name matches only, so "Saturated Fat" is never read as "Fat".
  function findCol(headers, aliases) {
    for (var a = 0; a < aliases.length; a++) {
      var i = headers.indexOf(aliases[a]);
      if (i !== -1) return i;
    }
    return -1;
  }
  function splitRows(text, delim) {
    var rows = [], row = [], field = '', q = false;
    function endRow() {
      row.push(field); field = '';
      if (row.some(function (x) { return x.trim() !== ''; })) rows.push(row);
      row = [];
    }
    for (var i = 0; i < text.length; i++) {
      var c = text[i];
      if (q) {
        if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
        else if (c === '"') q = false;
        else field += c;
      } else if (c === '"') q = true;
      else if (c === delim) { row.push(field); field = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; endRow(); }
      else field += c;
    }
    if (field !== '' || row.length) endRow();
    return rows;
  }
  function num(raw, decimalComma) {
    var s = String(raw == null ? '' : raw).trim();
    if (decimalComma && s.indexOf(',') !== -1) s = s.replace(/\./g, '').replace(',', '.');
    var v = parseFloat(s.replace(/[^0-9.\-]/g, ''));
    return isFinite(v) ? v : null;
  }
  function ymd(y, m, d) {
    var dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
    return y + '-' + pad(m) + '-' + pad(d);
  }
  var SLASH = /^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4}|\d{2})\b/;
  // The day as written in the file, with no time-zone shift.
  function dayOf(raw, dayFirst) {
    var s = String(raw || '').trim(), m;
    if ((m = s.match(/^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})/))) return ymd(+m[1], +m[2], +m[3]);
    if ((m = s.match(SLASH))) {
      var y = +m[3] < 100 ? 2000 + +m[3] : +m[3];
      return dayFirst ? ymd(y, +m[2], +m[1]) : ymd(y, +m[1], +m[2]);
    }
    if (!/\d{4}/.test(s) || !/[a-z]{3}/i.test(s)) return null;
    var d = new Date(s);
    return isNaN(d.getTime()) ? null : ymd(d.getFullYear(), d.getMonth() + 1, d.getDate());
  }

  var COLS = {
    date: ['date', 'day', 'log date', 'entry date'],
    meal: ['meal', 'group', 'type', 'meal type', 'meal name'],
    food: ['food name', 'food', 'name', 'item', 'description', 'food item'],
    k: ['calories', 'energy kcal', 'calories kcal', 'kcal', 'cals', 'energy', 'cal'],
    kj: ['energy kj', 'kj', 'kilojoules'],
    p: ['protein g', 'protein', 'proteins', 'proteins g'],
    c: ['carbohydrates g', 'carbs g', 'carbohydrates', 'carbs', 'total carbs g', 'total carbs', 'net carbs g', 'net carbs'],
    t: ['fat g', 'fat', 'total fat g', 'total fat', 'fats', 'fats g'],
    b: ['fiber g', 'fiber', 'fibre g', 'fibre', 'dietary fiber g', 'dietary fiber'],
    deleted: ['deleted']
  };

  function parse(text) {
    text = String(text || '').replace(/^\uFEFF/, '');
    var first = text.split(/\r?\n/, 1)[0] || '';
    var delim = [',', ';', '\t'].sort(function (a, b) { return first.split(b).length - first.split(a).length; })[0];
    var rows = splitRows(text, delim);
    if (rows.length < 2) return { error: 'empty' };
    var h = rows[0].map(norm), ix = {};
    Object.keys(COLS).forEach(function (key) { ix[key] = findCol(h, COLS[key]); });
    if (ix.date === -1 || (ix.k === -1 && ix.kj === -1 && ix.p === -1 && ix.c === -1 && ix.t === -1)) return { error: 'columns' };

    // 13/02/2026 can only be day-first; one such date settles the whole file.
    var body = rows.slice(1);
    var dayFirst = body.some(function (r) { var m = String(r[ix.date] || '').trim().match(SLASH); return m && +m[1] > 12; });
    var dc = delim === ';';
    var days = {}, entries = 0, skipped = 0;
    body.forEach(function (r) {
      function get(key) { return ix[key] === -1 ? null : num(r[ix[key]], dc); }
      function str(key) { return ix[key] === -1 ? '' : String(r[ix[key]] || '').trim(); }
      if (/^(true|yes|1)$/i.test(str('deleted')) || /^exercise$/i.test(str('meal'))) return;
      var d = dayOf(str('date'), dayFirst);
      if (!d) { skipped++; return; }
      var e = { m: str('meal'), f: str('food'), k: get('k'), p: get('p'), c: get('c'), t: get('t'), b: get('b') };
      if (e.k == null && ix.kj !== -1 && get('kj') != null) e.k = get('kj') / 4.184;
      if (e.k == null && (e.p != null || e.c != null || e.t != null)) e.k = (e.p || 0) * 4 + (e.c || 0) * 4 + (e.t || 0) * 9;
      // Apps write an all-zero row for days nobody logged.
      if (!e.k && !e.p && !e.c && !e.t) return;
      ['k', 'p', 'c', 't', 'b'].forEach(function (n) { if (e[n] != null) e[n] = Math.round(e[n] * 10) / 10; });
      (days[d] = days[d] || []).push(e);
      entries++;
    });
    if (!entries) return { error: 'norows' };
    return { days: days, entries: entries, skipped: skipped };
  }

  function importMessage(res) {
    if (res.error === 'empty') return 'That file looks empty.';
    if (res.error === 'columns') return 'Couldn’t find a date column and a calories or macros column. Check it’s the food or nutrition export, saved as CSV.';
    if (res.error) return 'No food entries found in that file.';
    var n = Object.keys(res.days).length;
    return 'Added ' + n + (n === 1 ? ' day' : ' days') + ' (' + res.entries.toLocaleString() + (res.entries === 1 ? ' entry' : ' entries') + ').'
      + (res.skipped ? ' ' + res.skipped + ' rows had no readable date and were left out.' : '');
  }

  function merge(data, parsed) {
    return { v: 1, updated: new Date().toISOString(), days: Object.assign({}, data && data.days, parsed.days) };
  }

  // ─── Numbers ─────────────────────────────────────────────────────────────
  var METRICS = {
    k: { label: 'Calories', unit: 'kcal', color: '#071f35' },
    p: { label: 'Protein', unit: 'g', color: '#1a7fd0' },
    c: { label: 'Carbs', unit: 'g', color: '#c98200' },
    t: { label: 'Fat', unit: 'g', color: '#d6336c' },
    b: { label: 'Fiber', unit: 'g', color: '#2b8a3e' }
  };
  var KEYS = ['k', 'p', 'c', 't', 'b'];
  var toMs = function (d) { return Date.parse(d + 'T00:00:00Z'); };
  var toDay = function (ms) { return new Date(ms).toISOString().slice(0, 10); };
  function fmtDay(d, o) {
    return new Date(toMs(d)).toLocaleDateString(undefined, Object.assign({ timeZone: 'UTC' }, o || { month: 'short', day: 'numeric' }));
  }
  function n0(v) { return Math.round(v).toLocaleString(); }
  function val(v, key) { return v == null ? '–' : n0(v) + (key === 'k' ? '' : ' g'); }

  // Sum of one nutrient; null when no entry has it.
  function sum(list, key) {
    var s = null;
    list.forEach(function (e) { if (e[key] != null) s = (s || 0) + e[key]; });
    return s;
  }
  function mean(arr) {
    var a = arr.filter(function (v) { return v != null; });
    return a.length ? a.reduce(function (x, y) { return x + y; }, 0) / a.length : null;
  }

  // rangeDays: 7, 30, 90… or 0 for everything. Ranges end on the last logged day.
  function analyze(data, rangeDays) {
    var all = Object.keys(data.days).sort();
    var last = all[all.length - 1];
    var start = rangeDays ? toDay(toMs(last) - (rangeDays - 1) * MS_DAY) : all[0];
    var logged = all.filter(function (d) { return d >= start; });
    var totals = logged.map(function (d) {
      var o = { d: d, n: data.days[d].length };
      KEYS.forEach(function (key) { o[key] = sum(data.days[d], key); });
      return o;
    });
    var avg = {};
    KEYS.forEach(function (key) { avg[key] = mean(totals.map(function (x) { return x[key]; })); });

    var meals = {}, foods = {};
    logged.forEach(function (d) {
      data.days[d].forEach(function (e) {
        if (e.m) meals[e.m] = (meals[e.m] || 0) + (e.k || 0);
        if (e.f) {
          var fk = e.f.toLowerCase(), f = foods[fk] = foods[fk] || { name: e.f, n: 0, k: 0, p: null };
          f.n++; f.k += e.k || 0;
          if (e.p != null) f.p = (f.p || 0) + e.p;
        }
      });
    });
    var weekday = [1, 2, 3, 4, 5, 6, 0].map(function (w) {
      var list = totals.filter(function (x) { return new Date(toMs(x.d)).getUTCDay() === w; });
      var o = { label: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][w], n: list.length };
      KEYS.forEach(function (key) { o[key] = mean(list.map(function (x) { return x[key]; })); });
      return o;
    });
    return {
      start: start, end: last, span: Math.round((toMs(last) - toMs(start)) / MS_DAY) + 1,
      totals: totals, avg: avg, weekday: weekday,
      meals: Object.keys(meals).map(function (m) { return { label: m, v: meals[m] / logged.length }; }).sort(function (a, b) { return b.v - a.v; }),
      foods: Object.keys(foods).map(function (f) { return foods[f]; }).sort(function (a, b) { return b.k - a.k; })
    };
  }

  // One bar per day, or per week / month (averaged) when days won't fit.
  function buckets(a, key, maxBars) {
    var mode = a.span <= maxBars ? 'day' : a.span / 7 <= maxBars ? 'week' : 'month';
    var out = [], byId = {};
    function idOf(d) {
      if (mode === 'day') return d;
      if (mode === 'month') return d.slice(0, 7) + '-01';
      return toDay(toMs(d) - ((new Date(toMs(d)).getUTCDay() + 6) % 7) * MS_DAY);
    }
    for (var ms = toMs(a.start); ms <= toMs(a.end); ms += MS_DAY) {
      var id = idOf(toDay(ms));
      if (!byId[id]) out.push(byId[id] = { d: id, vals: [] });
    }
    a.totals.forEach(function (x) { if (x[key] != null) byId[idOf(x.d)].vals.push(x[key]); });
    out.forEach(function (b) { b.v = mean(b.vals); b.n = b.vals.length; });
    return { mode: mode, bars: out };
  }

  // ─── Drawing ─────────────────────────────────────────────────────────────
  function niceMax(v) {
    var step = Math.pow(10, Math.floor(Math.log10(v || 1)));
    var s = [0.25, 0.5, 1, 2, 2.5, 5].map(function (m) { return m * step; }).filter(function (x) { return v / x <= 4; })[0] || step * 5;
    return { max: Math.ceil(v / s) * s || s, step: s };
  }
  function barPath(x, y, w, h) {
    var r = Math.min(4, w / 2, h);
    return 'M' + x + ',' + (y + h) + 'V' + (y + r) + 'Q' + x + ',' + y + ' ' + (x + r) + ',' + y
      + 'H' + (x + w - r) + 'Q' + (x + w) + ',' + y + ' ' + (x + w) + ',' + (y + r) + 'V' + (y + h) + 'Z';
  }
  // bars: [{ x label ('' for none), v, tip }]
  function columnChart(W, H, bars, o) {
    var L = 46, R = 8, T = 22, B = 26, pw = W - L - R, ph = H - T - B;
    var top = Math.max.apply(null, bars.map(function (b) { return b.v || 0; }).concat(o.target || 0));
    var sc = niceMax(top), y = function (v) { return T + ph - v / sc.max * ph; };
    var slot = pw / bars.length, bw = Math.max(1.5, Math.min(24, slot - 2));
    var s = '<svg width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + esc(o.aria) + '">';
    for (var g = 0; g <= sc.max + 1e-9; g += sc.step) {
      s += '<line class="fd-grid" x1="' + L + '" x2="' + (W - R) + '" y1="' + y(g) + '" y2="' + y(g) + '"/>'
        + '<text class="fd-ax" text-anchor="end" x="' + (L - 8) + '" y="' + (y(g) + 4) + '">' + (sc.step % 1 ? g.toFixed(1) : n0(g)) + '</text>';
    }
    bars.forEach(function (b, i) {
      var cx = L + slot * (i + 0.5);
      s += '<g class="fd-hit" tabindex="0" data-tip="' + esc(b.tip) + '"><rect class="fd-slot" x="' + (cx - slot / 2) + '" y="' + T + '" width="' + slot + '" height="' + ph + '"/>'
        + (b.v ? '<path fill="' + o.color + '" d="' + barPath(cx - bw / 2, y(b.v), bw, T + ph - y(b.v)) + '"/>' : '') + '</g>';
      if (b.x) s += '<text class="fd-ax" text-anchor="' + (cx < L + 18 ? 'start' : cx > W - R - 18 ? 'end' : 'middle') + '" x="' + (cx < L + 18 ? L : cx > W - R - 18 ? W - R : cx) + '" y="' + (H - 7) + '">' + esc(b.x) + '</text>';
    });
    if (o.target) {
      s += '<line class="fd-target" x1="' + L + '" x2="' + (W - R) + '" y1="' + y(o.target) + '" y2="' + y(o.target) + '"/>'
        + '<text class="fd-target-l" text-anchor="end" x="' + (W - R) + '" y="10">- - Target ' + n0(o.target) + '</text>';
    }
    return s + '</svg>';
  }

  function mount(el) {
    var st = { data: null, targets: {}, sample: false, range: 30, metric: 'k' };
    var tip = document.createElement('div');
    tip.className = 'fd-tip'; tip.hidden = true;
    document.body.appendChild(tip);

    function card(title, sub, body, cls) {
      return '<section class="fl-card fd-card ' + (cls || '') + '"><h3 class="fd-h3">' + title + '</h3>'
        + (sub ? '<p class="fd-sub">' + sub + '</p>' : '') + body + '</section>';
    }
    function tile(a, key) {
      var v = a.avg[key], t = st.targets[key], M = METRICS[key], note = 'No target set';
      if (v == null) return '';
      if (t) {
        var diff = Math.round(v) - t;
        note = (diff === 0 ? 'On target' : n0(Math.abs(diff)) + (key === 'k' ? '' : ' g') + (diff > 0 ? ' over' : ' under')) + ' · target ' + n0(t);
      }
      return '<div class="fd-tile"><span class="fd-tile-l"><i style="background:' + M.color + '"></i>' + M.label + '</span><b>' + n0(v) + '<small>' + M.unit + '</small></b>'
        + (key === 'b' ? '' : '<span class="fd-tile-n">' + note + '</span>') + '</div>';
    }

    function render() {
      tip.hidden = true;
      if (!st.data || !Object.keys(st.data.days).length) {
        el.innerHTML = '<section class="fl-card fd-empty"><h3 class="fd-h3">Your charts show up here</h3><p class="fd-sub">Upload a food log above, or try the sample data to see how it looks.</p></section>';
        return;
      }
      var a = analyze(st.data, st.range);
      if (a.avg[st.metric] == null) st.metric = 'k';
      var M = METRICS[st.metric];
      var html = '<div class="fd-filters" id="fdFilters"><div class="fd-seg" role="group" aria-label="Date range">'
        + [[7, '7 days'], [30, '30 days'], [90, '90 days'], [0, 'All']].map(function (r) {
          return '<button type="button" data-range="' + r[0] + '" aria-pressed="' + (st.range === r[0]) + '">' + r[1] + '</button>';
        }).join('') + '</div><div class="fd-seg" role="group" aria-label="What to chart">'
        + KEYS.filter(function (key) { return a.avg[key] != null; }).map(function (key) {
          return '<button type="button" data-metric="' + key + '" aria-pressed="' + (st.metric === key) + '">' + METRICS[key].label + '</button>';
        }).join('') + '</div></div>'
        + '<p class="fd-range">' + (st.sample ? '<b class="fd-sample">Sample data</b> ' : '')
        + fmtDay(a.start, { month: 'short', day: 'numeric', year: 'numeric' }) + ' – ' + fmtDay(a.end, { month: 'short', day: 'numeric', year: 'numeric' })
        + ' · ' + a.totals.length + ' of ' + a.span + ' days logged. Averages only count logged days.</p>'
        + '<div class="fd-tiles" id="fdTiles">' + KEYS.map(function (key) { return tile(a, key); }).join('') + '</div>'
        + '<div class="fd-grid2">' + card('<span id="fdMainT"></span>', '', '<div class="fd-chart" id="fdMain"></div>', 'fd-wide');

      var mk = [['p', 4], ['c', 4], ['t', 9]].map(function (x) { return { key: x[0], v: (a.avg[x[0]] || 0) * x[1] }; });
      var mt = mk.reduce(function (s, x) { return s + x.v; }, 0);
      if (mt && mk.every(function (x) { return a.avg[x.key] != null; })) {
        html += card('Where your calories come from', 'Share of calories from each macro.',
          '<div class="fd-split">' + mk.map(function (x) { return '<span style="flex:' + x.v + ' 0 0;background:' + METRICS[x.key].color + '"></span>'; }).join('') + '</div>'
          + '<div class="fd-legend">' + mk.map(function (x) {
            return '<div><span><i style="background:' + METRICS[x.key].color + '"></i>' + METRICS[x.key].label + '</span><b>' + Math.round(x.v / mt * 100) + '%</b></div>';
          }).join('') + '</div>', 'fd-macros');
      }
      html += card('By day of the week', M.label + ', average for each day.', '<div class="fd-chart" id="fdWeek"></div>');
      if (a.meals.length > 1) {
        var mx = a.meals[0].v || 1;
        html += card('By meal', 'Average calories per logged day.', '<div class="fd-meals">' + a.meals.slice(0, 8).map(function (m) {
          return '<div><span>' + esc(m.label) + '</span><em><i style="width:' + Math.max(0, m.v / mx * 100) + '%"></i></em><b>' + n0(m.v) + '</b></div>';
        }).join('') + '</div>');
      }
      if (a.foods.length) {
        html += card('Top foods', 'The foods that add up to the most calories.', '<div class="fd-scroll"><table id="fdFoods"><thead><tr><th>Food</th><th>Times</th><th>Calories</th><th>Protein</th></tr></thead><tbody>'
          + a.foods.slice(0, 10).map(function (f) { return '<tr><td>' + esc(f.name) + '</td><td>' + f.n + '</td><td>' + n0(f.k) + '</td><td>' + val(f.p, 'p') + '</td></tr>'; }).join('') + '</tbody></table></div>');
      }
      html += '</div><details class="fl-card fd-days" id="fdDays"><summary>Every day as a table</summary><div class="fd-scroll"><table><thead><tr><th>Day</th>'
        + KEYS.map(function (key) { return '<th>' + METRICS[key].label + '</th>'; }).join('') + '</tr></thead><tbody>'
        + a.totals.slice().reverse().map(function (x) {
          return '<tr><td>' + fmtDay(x.d, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) + '</td>' + KEYS.map(function (key) { return '<td>' + val(x[key], key) + '</td>'; }).join('') + '</tr>';
        }).join('') + '</tbody></table></div></details>';
      var wasOpen = el.querySelector('#fdDays') && el.querySelector('#fdDays').open;
      el.innerHTML = html;
      if (wasOpen) el.querySelector('#fdDays').open = true;
      draw(a, M);
    }

    function draw(a, M) {
      var box = el.querySelector('#fdMain'), W = box.clientWidth;
      var b = buckets(a, st.metric, Math.floor((W - 54) / 6));
      el.querySelector('#fdMainT').textContent = M.label + (b.mode === 'day' ? ' per day' : ', daily average by ' + b.mode);
      var every = Math.ceil(b.bars.length / Math.max(2, Math.floor(W / 90)));
      box.innerHTML = columnChart(W, 260, b.bars.map(function (x, i) {
        var when = b.mode === 'day' ? fmtDay(x.d, { weekday: 'short', month: 'short', day: 'numeric' })
          : b.mode === 'week' ? 'Week of ' + fmtDay(x.d, { month: 'short', day: 'numeric', year: 'numeric' }) : fmtDay(x.d, { month: 'long', year: 'numeric' });
        return {
          x: i % every ? '' : b.mode === 'month' ? fmtDay(x.d, { month: 'short', year: '2-digit' }) : fmtDay(x.d), v: x.v,
          tip: x.v == null ? 'Not logged|' + when : n0(x.v) + ' ' + M.unit + '|' + when + (b.mode === 'day' ? '' : ' · ' + x.n + ' logged')
        };
      }), { color: M.color, target: st.targets[st.metric], aria: M.label + ' over time. The same numbers are in the table below.' });
      var wk = el.querySelector('#fdWeek');
      wk.innerHTML = columnChart(wk.clientWidth, 210, a.weekday.map(function (x) {
        return { x: x.label, v: x[st.metric], tip: x[st.metric] == null ? 'Not logged|' + x.label : n0(x[st.metric]) + ' ' + M.unit + '|' + x.label + ' · ' + x.n + ' logged' };
      }), { color: M.color, target: st.targets[st.metric], aria: M.label + ' by day of the week' });
    }

    el.addEventListener('click', function (e) {
      var b = e.target.closest('[data-range],[data-metric]');
      if (!b) return;
      var attr = b.hasAttribute('data-range') ? 'data-range' : 'data-metric', v = b.getAttribute(attr);
      if (attr === 'data-range') st.range = +v; else st.metric = v;
      render();
      var again = el.querySelector('[' + attr + '="' + v + '"]');
      if (again) again.focus({ preventScroll: true });
    });
    function showTip(e) {
      var g = e.target.closest && e.target.closest('.fd-hit');
      if (!g) { tip.hidden = true; return; }
      var parts = g.getAttribute('data-tip').split('|');
      tip.textContent = '';
      var s = document.createElement('b'); s.textContent = parts[0];
      tip.appendChild(s); tip.appendChild(document.createTextNode(parts[1]));
      tip.hidden = false;
      var r = g.getBoundingClientRect(), w = tip.offsetWidth;
      tip.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2)) + 'px';
      tip.style.top = Math.max(8, r.top - tip.offsetHeight + 12) + 'px';
    }
    el.addEventListener('pointerover', showTip);
    el.addEventListener('focusin', showTip);
    el.addEventListener('pointerleave', function () { tip.hidden = true; });
    el.addEventListener('focusout', function () { tip.hidden = true; });
    window.addEventListener('scroll', function () { tip.hidden = true; }, { passive: true });
    var lastW = window.innerWidth, timer;
    window.addEventListener('resize', function () {
      if (window.innerWidth === lastW) return;
      lastW = window.innerWidth; clearTimeout(timer); timer = setTimeout(render, 150);
    });
    return { set: function (o) { Object.assign(st, o); render(); } };
  }

  // ─── Sample ──────────────────────────────────────────────────────────────
  // Six made-up weeks, always shown with a "Sample data" label, never saved.
  function sample() {
    var F = {
      Breakfast: [['Greek yogurt & berries', 280, 26, 32, 5, 5], ['Eggs & sourdough', 430, 25, 34, 21, 3], ['Protein oats', 390, 32, 48, 8, 7]],
      Lunch: [['Chicken burrito bowl', 680, 48, 72, 20, 12], ['Turkey sandwich', 520, 34, 54, 17, 6], ['Salmon salad', 540, 38, 22, 33, 7]],
      Dinner: [['Steak, potatoes & greens', 720, 52, 55, 30, 8], ['Pasta & meatballs', 810, 41, 92, 29, 7], ['Chicken stir fry & rice', 650, 46, 74, 16, 6]],
      Snacks: [['Protein shake', 180, 30, 8, 3, 1], ['Apple & peanut butter', 270, 7, 31, 15, 6]]
    };
    var seed = 7, rnd = function () { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    var days = {}, today = Math.floor(Date.now() / MS_DAY) * MS_DAY;
    for (var i = 41; i >= 0; i--) {
      if (i && rnd() < 0.1) continue;
      var d = toDay(today - i * MS_DAY), wd = new Date(today - i * MS_DAY).getUTCDay();
      var list = days[d] = [];
      Object.keys(F).forEach(function (m) {
        var f = F[m][Math.floor(rnd() * F[m].length)], x = 0.85 + rnd() * 0.35, q = function (n) { return Math.round(n * x); };
        list.push({ m: m, f: f[0], k: q(f[1]), p: q(f[2]), c: q(f[3]), t: q(f[4]), b: q(f[5]) });
      });
      if (wd === 6 || wd === 5) list.push({ m: 'Snacks', f: 'Pizza & drinks', k: 640, p: 20, c: 70, t: 24, b: 3 });
    }
    return { v: 1, days: days };
  }

  root.CCFoodLog = { parse: parse, merge: merge, importMessage: importMessage, analyze: analyze, mount: mount, sample: sample, esc: esc };
})(typeof window !== 'undefined' ? window : globalThis);
