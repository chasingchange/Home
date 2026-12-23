// The Food Log (/food-log/). Reads a food diary (PDF, CSV or Excel) and charts it.
// Exposes window.CCFoodLog:
//
//   CCFoodLog.parse(text) → { days, entries, skipped, source, error? }
//     Reads MyFitnessPal, Cronometer (servings or daily summary) and Lose It!
//     exports, or any CSV with a date and calories (or macros) column.
//   CCFoodLog.parseSheets(sheets) → the same shape, plus { overlap: days found on two tabs }
//     sheets: [[[cell, …], …]] — each Excel tab's rows, numbers and dates left raw.
//   CCFoodLog.parsePdf(pages) → the same shape, plus { off: days that don't add up }
//     pages: [[{ s, x, y, w, h }]] — each page's pieces of text, y growing down.
//     Reads a printed diary: a date heading, then a table of foods.
//   CCFoodLog.readFile(file) → Promise of either result, by file type
//   CCFoodLog.mergeDays(data, parsed) → { data, added, updated, same }
//     A newer export replaces the days it covers; other days are kept. A day
//     that only has a total never wipes out the foods behind that same total.
//   CCFoodLog.merge(data, parsed) → just the new data
//   CCFoodLog.mount(el) → { set({ data, targets, sample }) }
//
// Saved data (client_food_logs.data when signed in, see food-store.js; else this browser):
//   { v:1, updated:'<iso>', days:{ 'YYYY-MM-DD': [{ m:<meal>, f:<food>,
//     k:<kcal>, p:<protein g>, c:<carbs g>, t:<fat g>, b:<fiber g>,
//     h:'HH:MM' (24-hour time eaten), a:<amount, as text> }] } }
// h and a are there only when the file has them.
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
    if (typeof raw === 'number') return isFinite(raw) ? raw : null;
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
    // Excel keeps a date as days since 1899-12-30 (this range is 1954–2119).
    if (typeof raw === 'number') return raw >= 20000 && raw < 80000 ? new Date((Math.floor(raw) - 25569) * MS_DAY).toISOString().slice(0, 10) : null;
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

  // ─── Times ───────────────────────────────────────────────────────────────
  var CLOCK = '(\\d{1,2}):(\\d{2})(?::\\d{2}(?:\\.\\d+)?)?(?:\\s*([ap])\\.?m\\b\\.?)?|(\\d{1,2})\\s*([ap])\\.?m\\b\\.?';
  var CLOCK_ONLY = new RegExp('^(?:' + CLOCK + ')$', 'i');
  var CLOCK_EDGE = new RegExp('^[(\\[@]?\\s*(?:' + CLOCK + ')(?![\\d:])[)\\]]?|(?:^|[\\s(\\[@])(?:' + CLOCK + ')[)\\]]?:?$', 'i');
  var CLOCK_IN = new RegExp('[(\\[@]?\\s*\\b(?:(\\d{1,2}):(\\d{2})(?::\\d{2})?\\s*([ap])\\.?m\\b\\.?|(\\d{1,2})\\s*([ap])\\.?m\\b\\.?)[)\\]]?', 'i');
  // Match groups (hour, minute, a/p, bare hour, a/p) → 'HH:MM' or null. With no
  // am/pm, "Dinner 6:30" means the evening.
  function hhmm(g, meal) {
    var h = +(g[0] || g[3]), m = +(g[1] || 0), ap = (g[2] || g[4] || '').toLowerCase();
    if (m > 59 || h > 23 || (ap && (h < 1 || h > 12))) return null;
    if (ap) h = h % 12 + (ap === 'p' ? 12 : 0);
    else if ((/dinner|supper|evening/i.test(meal) && h >= 3 && h < 12) || (/lunch|afternoon/i.test(meal) && h >= 1 && h < 7)) h += 12;
    return pad(h) + ':' + pad(m);
  }
  // A time cell: "8:30 AM", "08:30", or Excel's fraction of a day.
  function timeOf(raw, meal) {
    if (typeof raw === 'number') {
      var min = Math.round((raw - Math.floor(raw)) * 1440) % 1440;
      return raw >= 0 ? hhmm([Math.floor(min / 60), min % 60, '', '', ''].map(String), meal) : null;
    }
    var m = String(raw || '').trim().match(CLOCK_ONLY);
    return m && hhmm(m.slice(1), meal);
  }
  // The time inside a date cell ("2026-12-01 08:15"). Midnight means none was
  // kept, and a time zone means it isn't the clock time where it was eaten.
  function timeInDate(raw, meal) {
    var t = null, m;
    if (typeof raw === 'number') t = timeOf(raw, '');
    else if ((m = String(raw || '').trim().match(/\d[T,]?\s*(\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:\s*[ap]\.?m\.?)?)$/i))) t = timeOf(m[1], '');
    return t && t !== '00:00' ? timeOf(t, meal) : null;
  }
  // A time written with other words → { h, rest }, or null.
  function takeTime(text, re, meal) {
    var m = text.match(re);
    if (!m) return null;
    var g = m.slice(1);
    if (g.length > 5 && g.slice(0, 5).every(function (x) { return x == null; })) g = g.slice(5);
    var h = hhmm(g, meal || text);
    return h && { h: h, rest: (text.slice(0, m.index) + ' ' + text.slice(m.index + m[0].length)).replace(/\s+/g, ' ').replace(/^[\s:,|–-]+|[\s,|@–-]+$/g, '') };
  }
  function amountOf(raw, unit, header) {
    var s = String(raw == null ? '' : raw).trim();
    if (!s) return '';
    s = s.replace(/\d+\.\d+/g, function (x) { return String(+(+x).toFixed(2)); });
    unit = String(unit || '').trim();
    if (unit) s += ' ' + unit;
    else if (/^[\d.]+$/.test(s)) s += /serving/i.test(header) ? (+s === 1 ? ' serving' : ' servings') : '';
    return s.slice(0, 60);
  }

  var COLS = {
    date: ['date', 'day', 'log date', 'entry date', 'activity date'],
    meal: ['meal', 'group', 'type', 'meal type', 'meal name', 'meal exercise'],
    food: ['food name', 'food', 'name', 'item', 'description', 'food item', 'item as logged'],
    k: ['calories', 'energy kcal', 'calories kcal', 'kcal', 'cals', 'energy', 'cal', 'food kcal', 'food calories', 'calories consumed', 'food calories consumed', 'calories eaten', 'total calories', 'total kcal'],
    kj: ['energy kj', 'kj', 'kilojoules'],
    p: ['protein g', 'protein', 'proteins', 'proteins g'],
    c: ['carbohydrates g', 'carbs g', 'carbohydrates', 'carbs', 'total carbs g', 'total carbs', 'net carbs g', 'net carbs'],
    t: ['fat g', 'fat', 'total fat g', 'total fat', 'fats', 'fats g'],
    b: ['fiber g', 'fiber', 'fibre g', 'fibre', 'dietary fiber g', 'dietary fiber'],
    time: ['time', 'time eaten', 'time logged', 'time of day', 'meal time', 'logged time', 'eaten at', 'logged at'],
    amt: ['amount', 'quantity', 'qty', 'serving size', 'servings', 'serving', 'portion', 'portion size', 'amount duration'],
    unit: ['units', 'unit'],
    deleted: ['deleted']
  };

  function addEntry(days, d, e, kj) {
    if (e.k == null && kj != null) e.k = kj / 4.184;
    if (e.k == null && (e.p != null || e.c != null || e.t != null)) e.k = (e.p || 0) * 4 + (e.c || 0) * 4 + (e.t || 0) * 9;
    // Apps write an all-zero row for days nobody logged.
    if (!e.k && !e.p && !e.c && !e.t) return false;
    ['k', 'p', 'c', 't', 'b'].forEach(function (n) { if (e[n] != null) e[n] = Math.round(e[n] * 10) / 10; });
    (days[d] = days[d] || []).push(e);
    return true;
  }

  function parse(text) {
    text = String(text || '').replace(/^\uFEFF/, '');
    var first = text.split(/\r?\n/, 1)[0] || '';
    var delim = [',', ';', '\t'].sort(function (a, b) { return first.split(b).length - first.split(a).length; })[0];
    return parseRows(splitRows(text, delim), delim === ';', false);
  }

  // Header cells → column numbers, or null without a date and a nutrient.
  function headerCols(row) {
    var h = row.map(norm), ix = {};
    Object.keys(COLS).forEach(function (key) { ix[key] = findCol(h, COLS[key]); });
    // "Date logged", "Date/Time", "Diary date"…
    if (ix.date === -1) ix.date = h.findIndex(function (x) { return /^date\b|\bdate$/.test(x) && x.length < 25; });
    return ix.date === -1 || (ix.k === -1 && ix.kj === -1 && ix.p === -1 && ix.c === -1 && ix.t === -1) ? null : ix;
  }
  // Exactly "Total", so the yogurt brand "Total 0%" still counts as a food.
  var SUMROW = /^((daily|day|grand|weekly|week|meal) )?((sub ?)?totals?|averages?|goals?|targets?|remaining)$/;

  // sheet: an Excel tab, often made by hand. The date or meal may be written
  // once (or merged) above several foods, and total rows may sit among them.
  function parseRows(rows, dc, sheet) {
    if (rows.length < 2) return { error: 'empty' };
    var ix = null, top = 0;
    for (; top < Math.min(rows.length, 20) && !ix; top++) ix = headerCols(rows[top]);
    if (!ix) {
      // The likeliest header row, so the message can say what was found.
      var saw = [];
      rows.slice(0, 20).forEach(function (row) {
        var names = row.filter(function (c) { return typeof c === 'string' && /[a-z]{2}/i.test(c) && c.trim().length < 40; });
        if (names.length > saw.length) saw = names;
      });
      return { error: 'columns', saw: saw.slice(0, 8).map(function (c) { return c.trim(); }) };
    }

    // 13/02/2026 can only be day-first; one such date settles the whole file.
    var body = rows.slice(top);
    var dayFirst = body.some(function (r) { var m = String(r[ix.date] || '').trim().match(SLASH); return m && +m[1] > 12; });
    var days = {}, entries = 0, skipped = 0, lastDay = null, lastMeal = '', lastTime = null;
    // The same time on every date is an export stamp, not when people ate.
    var stamps = {};
    if (ix.time === -1) body.forEach(function (r) { var t = timeInDate(r[ix.date], ''); if (t) stamps[t] = 1; });
    var datesHaveTimes = Object.keys(stamps).length > 1;
    body.forEach(function (r) {
      function get(key) { return ix[key] === -1 ? null : num(r[ix[key]], dc); }
      function str(key) { return ix[key] === -1 ? '' : String(r[ix[key]] || '').trim(); }
      if (/^(true|yes|1)$/i.test(str('deleted')) || /^exercises?$/i.test(str('meal'))) return;
      var d = dayOf(r[ix.date], dayFirst), meal = str('meal');
      if (sheet) {
        if ([str('date'), meal, str('food')].some(function (x) { return SUMROW.test(norm(x)); })) return;
        if (!d && /\b(totals?|averages?)$/i.test(str('date'))) return; // "Dec 1–7 total"
        if (!d && !str('date')) d = lastDay;
        if (d !== lastDay) lastMeal = '';
        if (d !== lastDay || meal) lastTime = null;
        lastDay = d;
        meal = lastMeal = meal || lastMeal;
        if (['k', 'kj', 'p', 'c', 't'].every(function (key) { return get(key) == null; })) {
          if (ix.time !== -1 && r[ix.time] !== '') lastTime = timeOf(r[ix.time], meal) || lastTime;
          return;
        }
      }
      if (!d) { skipped++; return; }
      var e = { m: meal, f: str('food'), k: get('k'), p: get('p'), c: get('c'), t: get('t'), b: get('b') };
      var h = ix.time !== -1 ? (r[ix.time] === '' || r[ix.time] == null ? null : timeOf(r[ix.time], meal)) : datesHaveTimes ? timeInDate(r[ix.date], meal) : null;
      if (sheet) h = lastTime = h || lastTime;
      if (h) e.h = h;
      var a = ix.amt === -1 ? '' : amountOf(r[ix.amt], ix.unit === -1 ? '' : r[ix.unit], rows[top - 1][ix.amt]);
      if (a) e.a = a;
      if (addEntry(days, d, e, get('kj'))) entries++;
    });
    if (!entries) return { error: 'norows' };
    return { days: days, entries: entries, skipped: skipped };
  }

  // ─── Excel workbooks ─────────────────────────────────────────────────────
  // Every tab with a food table is read (one per week or month is common).
  // A day on two tabs, such as a food list and a daily summary, is counted
  // once, from the tab with more rows for it.
  function parseSheets(sheets) {
    var days = {}, skipped = 0, overlap = {}, errors = [], read = 0, saw = [];
    sheets.forEach(function (rows) {
      var res = parseRows(rows, false, true);
      if (res.error) { errors.push(res.error); if (res.saw && res.saw.length > saw.length) saw = res.saw; return; }
      read++; skipped += res.skipped;
      Object.keys(res.days).forEach(function (d) {
        if (days[d]) overlap[d] = true;
        if (!days[d] || res.days[d].length > days[d].length) days[d] = res.days[d];
      });
    });
    if (!read) return { error: ['norows', 'columns'].filter(function (e) { return errors.indexOf(e) !== -1; })[0] || 'empty', saw: saw };
    var entries = Object.keys(days).reduce(function (n, d) { return n + days[d].length; }, 0);
    return { days: days, entries: entries, skipped: skipped, overlap: Object.keys(overlap).sort() };
  }
  var EXCEL = /\.(xlsx|xlsm|xlsb|xls)$/i;
  // SheetJS comes through shared-sheet-import.js, which loads it on first use.
  function readExcel(file) {
    return root.CCSheet.loadXlsx().then(function (X) {
      return file.arrayBuffer().then(function (buf) {
        var wb = X.read(buf, { type: 'array' });
        var shift = wb.Workbook && wb.Workbook.WBProps && wb.Workbook.WBProps.date1904 ? 1462 : 0; // old Mac workbooks count from 1904
        return parseSheets(wb.SheetNames.map(function (name) {
          var rows = X.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: '', raw: true, blankrows: false });
          if (!shift) return rows;
          var ix = null;
          return rows.map(function (r) {
            if (!ix) { ix = headerCols(r); return r; }
            if (typeof r[ix.date] === 'number') r[ix.date] += shift;
            return r;
          });
        }));
      }).catch(function (e) { return { error: /password/i.test(e && e.message) ? 'xllocked' : 'xlbad' }; });
    }, function () { return { error: 'xllib' }; });
  }

  // ─── PDF diaries ─────────────────────────────────────────────────────────
  // Pieces of text → rows of cells. Words sit closer together than columns.
  function pdfRows(items) {
    var rows = [];
    items.filter(function (it) { return String(it.s).trim(); }).sort(function (a, b) { return (a.y + a.h / 2) - (b.y + b.h / 2); }).forEach(function (it) {
      var mid = it.y + it.h / 2, row = rows[rows.length - 1];
      if (!row || Math.abs(row.mid - mid) > Math.min(row.h, it.h) * 0.45) rows.push(row = { mid: mid, h: it.h, items: [] });
      row.items.push(it);
    });
    return rows.map(function (row) {
      var cells = [];
      row.items.sort(function (a, b) { return a.x - b.x; }).forEach(function (it) {
        var c = cells[cells.length - 1], gap = c ? it.x - c.x2 : 0;
        if (c && gap < it.h * 0.7) { c.s += (gap > it.h * 0.12 && !/\s$/.test(c.s) ? ' ' : '') + it.s; c.x2 = Math.max(c.x2, it.x + it.w); }
        else cells.push({ s: it.s, x: it.x, x2: it.x + it.w });
      });
      cells.forEach(function (c) { c.s = c.s.replace(/\s+/g, ' ').trim(); });
      return { mid: row.mid, h: row.h, cells: cells, text: cells.map(function (c) { return c.s; }).join(' ') };
    });
  }
  // The date, when a row is a date heading and nothing else. The time stamp a
  // browser prints on each page, and "From … To …" ranges, are not headings.
  function headingDate(text) {
    var s = text.replace(/^(food diary|diary|daily report|report)?\s*(for|date)?\s*:?\s*/i, '')
      .replace(/^(mon|tues?|wed(nes)?|thu(rs)?|fri|sat(ur)?|sun)(day)?\.?,?\s+/i, '').trim();
    return /^([a-z]{3,9}\.? \d{1,2}(st|nd|rd|th)?,? \d{4}|\d{1,2} [a-z]{3,9}\.?,? \d{4}|\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[\/.]\d{1,2}[\/.](\d{4}|\d{2}))$/i.test(s)
      ? s.replace(/(\d)(st|nd|rd|th)\b/i, '$1') : null;
  }
  var NUMCELL = /^(-?[\d,.]+ ?(g|mg|mcg|iu|kcal|cal|kj|%)?|-+|–|—)$/i;
  var MEAL = /^(breakfast|lunch|dinner|supper|snacks?|brunch|morning snack|afternoon snack|evening snack|pre.?workout|post.?workout|meal ?\d+|uncategorized)s?:?$/i;
  var WRAP = 1.45; // lines of one wrapped name sit closer than this × the text height
  var TOTAL = /^(daily )?(sub)?totals?\b|^(your )?daily goal|^goal|^remaining|^net\b/i;

  // Header cells → columns, or null when the row isn't a food table's header.
  function pdfHeader(row) {
    var cols = [], hits = 0, hasDate = false;
    if (/^exercises?\b/i.test(row.text)) return 'exercise';
    if (row.cells.some(function (c) { return /^\d/.test(c.s); })) return null;
    row.cells.forEach(function (c, i) {
      var n = norm(c.s), key = null;
      ['k', 'kj', 'p', 'c', 't', 'b'].forEach(function (k) { if (!key && COLS[k].indexOf(n) !== -1) key = k; });
      if (key) hits++;
      if (!i && COLS.date.indexOf(n) !== -1) hasDate = true;
      if (key || cols.length) cols.push({ key: key, x: c.x, x2: c.x2 }); // later unknown columns (sodium…) still claim their numbers
    });
    return hits >= 2 || (hits && /^(foods?|food name|item|description)\b/i.test(row.text)) ? { cols: cols, hasDate: hasDate } : null;
  }

  // The neat-table reader first; when the PDF isn't laid out that way, the
  // looser date finder, then the line-by-line reader.
  // ref: the file's own day, used when the PDF names no year or no date.
  function parsePdf(pages, ref) {
    var pageRows = pages.map(pdfRows);
    if (!pageRows.some(function (r) { return r.length; })) return { error: 'scan' };
    var res = readTables(pageRows);
    if (!res.error) return res;
    var dating = findDates(pageRows, ref || new Date().toISOString().slice(0, 10));
    if (res.error === 'pdfdate') {
      res = readTables(dating.pages, dating);
      if (!res.error) { res.guessed = dating.guessed; return res; }
    }
    var list = readMealList(dating);
    return list.error ? readLines(dating) : list;
  }

  // Lose It! daily logs: "Breakfast … 398", then a row per food ending in its
  // calories, then "Exercises" the same way, which isn't food. Used only when
  // the foods add up to the calories printed beside their meals.
  function readMealList(dating) {
    var day = dating.start, cur = null, meals = [];
    dating.pages.forEach(function (rows) {
      rows.forEach(function (row) {
        if (row.day) { day = row.day; cur = null; }
        var n = row.cells.length;
        if (n < 2) return;
        var name = row.cells[0].s, m = row.cells[n - 1].s.match(/^(\d[\d,]*)( ?k?cals?)?$/i);
        if (!m) return;
        if (n === 2 && /^exercises?$/i.test(name)) { cur = null; return; }
        if (n === 2 && MEAL.test(name)) { meals.push(cur = { d: day, m: name.replace(/:$/, ''), k: num(m[1]), sum: 0, foods: [] }); return; }
        if (!cur || !/[a-z]/i.test(name)) return;
        var k = num(m[1]);
        cur.sum += k;
        cur.foods.push({ f: name.replace(/^[\s,]+/, ''), k: k });
      });
    });
    function near(x) { return Math.abs(x.sum - x.k) <= Math.max(5, x.k * 0.02); }
    var filled = meals.filter(function (x) { return x.d && x.foods.length; });
    if (!filled.length || filled.filter(near).length < filled.length * 0.8) return { error: 'list' };
    var days = {}, entries = 0, off = {};
    meals.forEach(function (x) {
      if (!x.d) return;
      if (x.foods.length && !near(x)) off[x.d] = true;
      (x.foods.length ? x.foods : [{ f: '', k: x.k }]).forEach(function (e) {
        if (addEntry(days, x.d, { m: x.m, f: e.f, k: e.k, p: null, c: null, t: null, b: null })) entries++;
      });
    });
    if (!entries) return { error: 'list' };
    return { days: days, entries: entries, skipped: 0, off: Object.keys(off).sort(), guessed: dating.guessed };
  }

  function readTables(pageRows, dating) {
    var dayFirst = pageRows.some(function (rows) {
      return rows.some(function (r) { var m = (headingDate(r.text) || (r.cells[0] || { s: '' }).s).match(SLASH); return m && +m[1] > 12; });
    });
    var days = {}, entries = 0, table = null, sawTable = false, day = dating ? dating.start : null, meal = '', mealH = null, off = {}, mealK = 0, dayK = {};
    pageRows.forEach(function (rows) {
      var above = null, last = null; // a name line waiting for its numbers; the last food, for a name that wraps
      rows.forEach(function (row) {
        var hd = dating ? row.day : headingDate(row.text);
        if (hd) { day = dating ? hd : dayOf(hd, dayFirst); meal = ''; mealH = null; mealK = 0; above = last = null; if (!dating) return; }
        if (!row.cells.length) return;
        var head = pdfHeader(row);
        if (head) { table = head === 'exercise' ? null : head; sawTable = sawTable || !!table; above = last = null; return; }
        if (!table) return;

        var left = table.cols[0].x, name = [], v = {}, got = false, h = null, tt;
        row.cells.forEach(function (c) {
          if (CLOCK_ONLY.test(c.s) && (tt = timeOf(c.s, meal))) { h = tt; return; }
          if (!NUMCELL.test(c.s) || c.x2 < left - row.h) { name.push(c.s); return; }
          var best = null, bd = Infinity;
          table.cols.forEach(function (col) {
            var d = Math.min(Math.abs(col.x - c.x), Math.abs(col.x2 - c.x2), Math.abs(col.x + col.x2 - c.x - c.x2) / 2);
            if (d < bd) { bd = d; best = col; }
          });
          got = true;
          if (best.key) v[best.key] = num(c.s);
        });
        name = name.join(' ');
        if (!got) {
          if (!name) { if (h) mealH = h; return; }
          tt = takeTime(name, CLOCK_EDGE);
          if (tt && MEAL.test(tt.rest)) { name = tt.rest; h = tt.h; }
          if (MEAL.test(name)) { meal = name.replace(/:$/, ''); mealH = h && timeOf(h, meal); mealK = 0; above = last = null; }
          else if (last && row.mid - last.mid < row.h * WRAP) { last.e.f += ' ' + name; last.mid = row.mid; }
          else if (above && row.mid - above.mid < row.h * WRAP) { above.s += ' ' + name; above.mid = row.mid; }
          else above = { s: name, mid: row.mid, h: h };
          return;
        }
        if (TOTAL.test(name)) {
          // The report's own total tells us whether the rows were read right.
          if (/total/i.test(name) && day && v.k != null) {
            var near = function (x) { return Math.abs(x - v.k) <= Math.max(5, v.k * 0.02); };
            if (!near(dayK[day] || 0) && !near(mealK)) off[day] = true;
          }
          above = last = null;
          return;
        }
        if (table.hasDate) {
          day = dayOf(row.cells[0].s, dayFirst) || (/^\d/.test(row.cells[0].s) ? day : null);
          name = '';
        } else if (above && row.mid - above.mid < row.h * WRAP) { name = (above.s + ' ' + name).trim(); h = h || above.h; }
        else if (!name) return; // numbers with no food: an unlabelled subtotal
        above = null;
        if (!day) return;
        var e = { m: meal, f: name, k: v.k, p: v.p, c: v.c, t: v.t, b: v.b };
        KEYS.forEach(function (n) { if (e[n] == null) e[n] = null; });
        if (h || mealH) e.h = h || mealH;
        if (addEntry(days, day, e, v.kj)) {
          entries++; mealK += e.k; dayK[day] = (dayK[day] || 0) + e.k;
          last = { e: e, mid: row.mid };
        }
      });
    });
    if (!sawTable) return { error: 'pdftable' };
    if (!entries) return { error: 'pdfdate' };
    return { days: days, entries: entries, skipped: 0, off: Object.keys(off).sort() };
  }

  // ─── PDFs with no neat table ─────────────────────────────────────────────
  var MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  var WEEK = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  var MON = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';
  var WDAY = '(sun|mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?)(?:day)?';
  var PRE = '(?:\\b' + WDAY + '\\.?,?\\s+)?';
  // Each: pattern, then its match → [year or null, month, day].
  var DATES = [
    [new RegExp(PRE + '\\b' + MON + '\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b', 'ig'), function (m) { return [+m[4], mon(m[2]), +m[3]]; }],
    [new RegExp(PRE + '\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+' + MON + ',?\\s+(\\d{4})\\b', 'ig'), function (m) { return [+m[4], mon(m[3]), +m[2]]; }],
    [/\b(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})\b/g, function (m) { return [+m[1], +m[2], +m[3]]; }],
    [new RegExp(PRE + '\\b(\\d{1,2})[\\/.\\-](\\d{1,2})[\\/.\\-](\\d{4}|\\d{2})\\b', 'ig'), function (m, df) {
      var y = +m[4] < 100 ? 2000 + +m[4] : +m[4];
      return df ? [y, +m[3], +m[2]] : [y, +m[2], +m[3]];
    }]
  ];
  var SHORT = [ // no year; only trusted at the start of a line
    [new RegExp('^' + PRE + MON + '\\s+(\\d{1,2})(?:st|nd|rd|th)?(?![\\d.])', 'i'), function (m) { return [null, mon(m[2]), +m[3]]; }],
    [new RegExp('^' + PRE + '(\\d{1,2})(?:st|nd|rd|th)?\\s+' + MON + '(?![a-z])', 'i'), function (m) { return [null, mon(m[3]), +m[2]]; }],
    [new RegExp('^' + PRE + '(\\d{1,2})\\/(\\d{1,2})(?![\\/\\d])(?=\\s*(?:$|[:\\-–]))', 'i'), function (m, df) { return df ? [null, +m[3], +m[2]] : [null, +m[2], +m[3]]; }]
  ];
  function mon(x) { return MONTHS.indexOf(x.slice(0, 3).toLowerCase()) + 1; }
  function addDays(d, n) { return new Date(Date.parse(d + 'T00:00:00Z') + n * MS_DAY).toISOString().slice(0, 10); }
  function fullDates(text, dayFirst) {
    var out = [];
    DATES.forEach(function (p) {
      p[0].lastIndex = 0;
      for (var m; (m = p[0].exec(text));) {
        var v = p[1](m, dayFirst), d = ymd(v[0], v[1], v[2]);
        if (d && v[0] >= 1990 && v[0] < 2100) { out.push({ d: d, s: m[0] }); text = text.replace(m[0], ' '); p[0].lastIndex = 0; }
      }
    });
    return out;
  }
  // The row without its date, cells included.
  function without(row, s, day) {
    var cells = row.cells.map(function (c) { return Object.assign({}, c, { s: c.s.replace(s, '').replace(/^[\s:,–-]+/, '').trim() }); })
      .filter(function (c) { return c.s; });
    var text = row.text.replace(s, '').replace(/^[\s:,–-]+/, '').trim();
    if (/^((food|daily|nutrition|meal|my)\s*)*(diary|log|journal|report|summary|date|day|entry|entries|for|of|\s|:)*$/i.test(text)) { text = ''; cells = []; }
    return Object.assign({}, row, { cells: cells, text: text, day: day });
  }
  // Marks the rows that start a new day. Tries, in order: full dates, dates
  // with no year, weekday names, "Day 1"; else everything is the file's day.
  // guessed says which of those had to be worked out from the file's own day.
  function findDates(pages, ref) {
    var all = [].concat.apply([], pages), stampDay = null;
    var dayFirst = all.some(function (r) { return /(^|\s)(1[3-9]|2\d|3[01])[\/.\-](0?[1-9]|1[0-2])([\/.\-]\d{2,4})?(?![\d\/])/.test(r.text) && !/(^|\s)\d{1,2}\/(1[3-9]|2\d|3[01])\b/.test(r.text); });
    function run(find) {
      var n = 0, out = pages.map(function (rows) {
        return rows.map(function (row, i) { var x = find(row, i === 0 || i === rows.length - 1); if (x && x.day) n++; return x || row; });
      });
      return n ? out : null;
    }
    function done(pagesOut, guessed) {
      var ds = {};
      pagesOut.forEach(function (rows) { rows.forEach(function (r) { if (r.day) ds[r.day] = 1; }); });
      ds = Object.keys(ds);
      return { pages: pagesOut, start: ds.length === 1 ? ds[0] : ds.length ? null : ref, guessed: guessed };
    }
    var out = run(function (row, edge) {
      var f = fullDates(row.text, dayFirst);
      if (!f.length) return null;
      var stamp = /printed|generated|exported|created|https?:|page \d+ (of|\/)/i.test(row.text) || (edge && /\d{1,2}:\d{2}/.test(row.text) && !pairs(row.text).any);
      if (stamp) { stampDay = f[0].d; return Object.assign({}, row, { cells: [], text: '' }); }
      if (f.length > 1) return Object.assign({}, row, { cells: [], text: '' }); // "From … to …"
      return without(row, f[0].s, f[0].d);
    });
    if (out) return done(out, null);
    if (stampDay) ref = stampDay;
    out = run(function (row) {
      for (var i = 0; i < SHORT.length; i++) {
        var m = row.text.match(SHORT[i][0]);
        if (!m) continue;
        var v = SHORT[i][1](m, dayFirst), y = +ref.slice(0, 4), d = ymd(y, v[1], v[2]);
        if (!d || d > addDays(ref, 7)) d = ymd(y - 1, v[1], v[2]) || d;
        if (d) return without(row, m[0], d);
      }
      return null;
    });
    if (out) return done(out, 'year');
    // Weekdays and "Day 3": count back so the last one is the latest it can be.
    var heads = [], wd = new RegExp('^' + WDAY + '\\s*(?:$|[:\\-–])', 'i');
    all.forEach(function (r) { var m = r.text.match(wd); if (m) heads.push({ r: r, s: m[0], w: WEEK.indexOf(m[1].slice(0, 3).toLowerCase()) }); });
    if (heads.length) {
      var at = ref;
      for (var i = heads.length - 1; i >= 0; i--) {
        if (i < heads.length - 1 && heads[i].w === heads[i + 1].w) { heads[i].d = heads[i + 1].d; continue; }
        if (i < heads.length - 1) at = addDays(at, -1);
        while (new Date(at + 'T00:00:00Z').getUTCDay() !== heads[i].w) at = addDays(at, -1);
        heads[i].d = at;
      }
      return done(run(function (row) { var h = heads.filter(function (x) { return x.r === row; })[0]; return h && without(row, h.s, h.d); }), 'weekday');
    }
    var dn = /^day\s*#?(\d{1,3})\b/i, max = 0;
    all.forEach(function (r) { var m = r.text.match(dn); if (m) max = Math.max(max, +m[1]); });
    out = max && run(function (row) { var m = row.text.match(dn); return m && without(row, m[0], addDays(ref, +m[1] - max)); });
    if (out) return done(out, 'number');
    return { pages: pages, start: ref, guessed: 'none' };
  }

  // Nutrient names next to numbers, either way round: "Protein: 30 g",
  // "30g protein", "320 cal", "P 30 C 40 F 10". 'x' is a nutrient we don't
  // chart; it still claims its number, so "Sat fat 2g" is never fat.
  var LABELS = [
    ['x', /^(calories from fat|(saturated|sat\.?|trans|poly\w*|mono\w*)[ -]?(unsaturated )?fats?|(added |total )?sugars?|sodium|salt|cholesterol|potassium|calcium|iron|vitamin \w+)(?![a-z])/i],
    ['k', /^(total |energy )?(calories|calorie|kcals?|cals?|energy)(?![a-z])\.?/i],
    ['kj', /^(kj|kilojoules)(?![a-z])/i],
    ['p', /^(total )?(proteins?|prot|pro)(?![a-z])\.?/i],
    ['c', /^(total |net )?(carbohydrates?|carbs?|cho)(?![a-z])\.?/i],
    ['t', /^(total )?fats?(?![a-z])/i],
    ['b', /^(dietary )?(fiber|fibre)(?![a-z])/i]
  ];
  var LETTER = { P: 'p', C: 'c', F: 't' };
  function tokens(text) {
    var out = [], i = 0, m;
    while (i < text.length) {
      var s = text.slice(i), prev = i ? text[i - 1] : ' ', wordStart = !/[a-z]/i.test(prev);
      if ((m = s.match(/^[\s:=\-–—|,;()\[\]•·~*]+/))) { if (/[:=]/.test(m[0]) && out.length) out[out.length - 1].colon = true; i += m[0].length; continue; }
      var t = null;
      if (wordStart && !/\d/.test(prev) && (m = s.match(/^(\d[\d,]*(?:\.\d+)?|\.\d+)(?:\s?(g|gr|grams?)(?![a-z]))?/i))) {
        var after = s.slice(m[0].length);
        // Portions, percentages, fractions and words like "2x" aren't nutrients.
        if (!m[2] && /^\s?(%|oz|ounces?|mg|mcg|ml|l\b|lbs?|kg|cups?|tbsp|tsp|slices?|pieces?|x\b|\/)/i.test(after)) {
          var u = after.match(/^\s?(%|[a-z]+|\/\s?\d+)?/i); m = [m[0] + u[0]]; t = { x: 1 };
        } else t = { n: num(m[1]), g: !!m[2] };
      }
      if (!t && wordStart || (!t && /\d/.test(prev))) {
        for (var j = 0; j < LABELS.length && !t; j++) if ((m = s.match(LABELS[j][1]))) t = { l: LABELS[j][0] };
        if (!t && (m = s.match(/^[PCF](?=\s*[:=]?\s*\d|\s*(?:$|[\s,;|\/)]))/))) t = { l: LETTER[m[0]], letter: true };
      }
      if (!t) { m = s.match(/^[a-z'’]+|^[^\s]/i) || [s[0]]; t = { x: 1 }; }
      t.a = i; t.z = i + m[0].length; out.push(t); i = t.z;
    }
    return out;
  }
  // Text → { v: {k,p,c,t,b,kj}, name: what's left, any, labels, nums }
  function pairs(text) {
    text = text.replace(/\b\d{1,2}:\d{2}(:\d{2})?\s*([ap]\.?m\b\.?)?/ig, ' ')
      // "1,850 / 2,000 cal" is eaten / goal
      .replace(/(\d[\d,.]*\s*(?:g|kcal|cal))\s*(?:\/|\bof\b)\s*\d[\d,.]*\s*(?:g|kcal|cal)(?![a-z])/ig, '$1 ')
      .replace(/(\d[\d,]+(?:\.\d+)?)\s*(?:\/|\bof\b)\s*\d[\d,.]*(?=\s*(g|kcal|cal|carb|prot|fat|p\b|c\b|f\b|$))/ig, '$1 ');
    var tk = tokens(text), v = {}, used = [], segs = [], seg = null;
    tk.forEach(function (t, i) {
      t.i = i;
      if (t.x) { seg = null; return; }
      var last = seg && seg[seg.length - 1];
      // "Calories 320 kcal": the unit repeats the label
      if (last && t.l === 'k' && last.n != null && seg.length > 1 && seg[seg.length - 2].l === 'k') { used.push(t); return; }
      if (!last || (last.l && t.l) || (last.n != null && t.n != null)) segs.push(seg = []);
      seg.push(t);
    });
    segs.forEach(function (g) {
      if (g.length % 2) g = g.slice(1); // "2 Protein 30": the 2 belongs to the food
      var many = g.length > 2, next = g.length && tk[g[g.length - 1].i + 1];
      for (var i = 0; i + 1 < g.length; i += 2) {
        var L = g[i].l ? g[i] : g[i + 1], N = g[i].l ? g[i + 1] : g[i], first = L === g[i];
        var sure = L.l === 'k' || L.l === 'kj' || N.g || many || (first && (L.colon || !next || !next.x)) || (L.letter && L.a === N.z);
        if (!sure || (L.letter && !many && !N.g && !L.colon && L.a !== N.z && N.a !== L.z)) continue;
        used.push(L, N);
        if (L.l !== 'x' && v[L.l] == null) v[L.l] = N.n;
      }
    });
    var name = text.split('');
    used.forEach(function (t) { for (var i = t.a; i < t.z; i++) name[i] = '\u0001'; });
    name = name.join('').replace(/\u0001+/g, ' ').replace(/[(\[][\s,;:|\/+-]*[)\]]/g, ' ').replace(/\s+/g, ' ')
      .replace(/(\s*[|,;:=@•·–—-]\s*)+$/, '').replace(/^[\s|,;:=•·–—*.-]+/, '').replace(/(\s*[,;|]\s*){2,}/g, ', ').trim();
    if (!/[a-z0-9]/i.test(name)) name = '';
    return { v: v, name: name, any: Object.keys(v).length > 0,
      labels: tk.length && tk.every(function (t) { return t.l; }) ? tk : null, nums: tk.length && tk.every(function (t) { return t.n != null; }) ? tk : null };
  }

  var MEALPRE = /^(breakfast|lunch|dinner|supper|snacks?|brunch|(?:morning|afternoon|evening) snack|pre.?workout|post.?workout|meal ?\d+)\s*[:–-]\s*(.+)$/i;
  var SUMNAME = /^(my |your )?((daily|day|days|day's|grand|meal|breakfast|lunch|dinner|snacks?) )*((sub)?totals?|summary|consumed|eaten|intake|food)( (for|of|the|day|daily|today|eaten|consumed|intake|nutrition|calories|macros))*$/i;
  var NOTFOOD = /^(my |your |daily |calorie |macro )*(goals?|targets?|remaining|left|budget|exercise|burned|net|averages?|avg|bmr|tdee|steps|weight|water)\b(?! \w+ \w+)/i;

  // Numbers in columns with no headings. Calories are about 4 × protein +
  // 4 × carbs + 9 × fat, which finds the calorie and fat columns. Protein and
  // carbs weigh the same, so those two follow the usual printed orders.
  function guessColumns(rows) {
    var by = {};
    rows.forEach(function (r) { (by[r.nums.length] = by[r.nums.length] || []).push(r); });
    var best = null;
    Object.keys(by).forEach(function (n) {
      var list = by[n]; n = +n;
      if (n < 4 || n > 12 || list.length < 3) return;
      for (var k = 0; k < n; k++) for (var t = 0; t < n; t++) for (var a = 0; a < n; a++) for (var b = a + 1; b < n; b++) {
        if (k === t || a === k || b === k || a === t || b === t) continue;
        var errs = list.map(function (r) { var x = r.nums; return Math.abs(x[k] - 4 * x[a] - 4 * x[b] - 9 * x[t]) / Math.max(x[k], 40); }).sort(function (x, y) { return x - y; });
        var e = errs[Math.floor(errs.length * 0.7)], big = list.filter(function (r) { return r.nums[k] >= 30; }).length;
        if (e > 0.15 || big < list.length * 0.6) continue;
        var spread = Math.max(k, t, a, b) - Math.min(k, t, a, b);
        if (!best || list.length > best.list.length || (list.length === best.list.length && e + spread * 0.005 < best.e))
          best = { e: e + spread * 0.005, list: list, ix: t > b ? { k: k, p: a, c: b, t: t } : { k: k, c: a, p: b, t: t } };
      }
    });
    return best;
  }

  function readLines(dating) {
    var items = [], day = dating.start, meal = '', mealH = null, words = 0, mentions = false, sampleLines = [], plain = [];
    var valueFirst = null;
    dating.pages.forEach(function (rows) {
      var ps = rows.map(function (row) { return pairs(row.text); });
      // A row of names beside a row of numbers ("Calories  Protein" / "1,850  120").
      ps.forEach(function (p, i) {
        if (!p.labels) return;
        var up = ps[i - 1], dn = ps[i + 1], n = p.labels.length;
        if (valueFirst == null) valueFirst = !!(up && up.nums && up.nums.length === n);
        var q = valueFirst ? up : dn;
        if (!q || !q.nums || q.nums.length !== n || q.taken) return;
        q.taken = true;
        p.labels.forEach(function (l, j) { if (l.l !== 'x' && p.v[l.l] == null) p.v[l.l] = q.nums[j].n; });
        p.any = Object.keys(p.v).length > 0; p.name = '';
      });
      items.push({ page: true });
      rows.forEach(function (row, i) {
        var p = ps[i];
        if (row.day) { day = row.day; meal = ''; mealH = null; items.push({ day: day }); }
        if (!row.text || p.taken) return;
        words++;
        if (sampleLines.length < 3 && /[a-z]{3}/i.test(row.text)) sampleLines.push(row.text.slice(0, 60));
        if (/calor|kcal/i.test(row.text)) mentions = true;
        var tm = takeTime(row.text, CLOCK_IN) || takeTime(row.text, CLOCK_EDGE), h = tm && tm.h;
        var name = p.any ? p.name : tm ? tm.rest : row.text.trim(), m;
        if (tm && !name && !p.any) { mealH = timeOf(h, meal); return; } // a time on its own heads the foods under it
        if ((m = name.match(MEALPRE))) { meal = m[1]; mealH = h; name = m[2]; items.push({ meal: true }); }
        var isMeal = MEAL.test(name);
        if (isMeal) { meal = name.replace(/:$/, ''); mealH = h; }
        h = h ? timeOf(h, meal) : null;
        // For the no-headings reader: a name, then its trailing numbers.
        var tail = [], cells = row.cells.slice(), c;
        while ((c = cells[cells.length - 1]) && NUMCELL.test(c.s) && !/%|m?cg|iu/i.test(c.s)) { tail.unshift(num(c.s) || 0); cells.pop(); }
        if (!tail.length && (m = name.match(/^(.*[a-z)].*?)[\s:=–.-]+(\d{2,4})$/i))) { tail = [+m[2]]; cells = [{ s: m[1] }]; }
        var label = cells.map(function (x) { return x.s; }).join(' ').replace(/[\s:–.-]+$/, '');
        if (tail.length && /[a-z]{2}/i.test(label) && !SUMNAME.test(label) && !TOTAL.test(label) && !NOTFOOD.test(label) && !MEAL.test(label)) plain.push({ d: day, m: meal, f: label.replace(MEALPRE, '$2'), h: h || mealH, nums: tail });
        items.push({ d: day, m: meal, name: name, v: p.any ? p.v : null, isMeal: isMeal, h: h, mh: mealH, row: row });
      });
    });

    // Lines → foods, meal subtotals and day totals.
    var foods = [], subs = [], totals = [], cur = null, pend = '', pendH = null;
    function fits(e, v) { return Object.keys(v).every(function (k) { return e.v[k] == null; }); }
    items.forEach(function (it) {
      if (it.page) { pend = ''; return; }
      if (it.day || it.meal) { cur = null; pend = ''; return; }
      if (it.isMeal) {
        pend = ''; cur = null;
        if (it.v) subs.push(cur = { d: it.d, m: it.m, f: '', h: it.h, v: it.v });
        return;
      }
      if (!it.v) {
        cur = null;
        if (SUMNAME.test(it.name) || NOTFOOD.test(it.name)) { cur = { d: it.d, v: {} }; if (SUMNAME.test(it.name)) totals.push(cur); pend = ''; }
        else { pend = it.name; pendH = it.h; }
        return;
      }
      if (NOTFOOD.test(it.name)) { cur = { v: {} }; pend = ''; return; }
      if (SUMNAME.test(it.name)) { totals.push(cur = { d: it.d, v: it.v }); pend = ''; return; }
      var name = it.name;
      if (!name && cur && !pend && fits(cur, it.v)) { Object.assign(cur.v, it.v); return; }
      if (pend && (!name || /^\d/.test(name) || !/[a-z]{3}/i.test(name))) name = pend + (name ? ', ' + name : '');
      cur = { d: it.d, m: it.m, f: name, h: it.h || (pend && pendH) || it.mh, v: it.v };
      pend = '';
      if (!name && !foods.some(function (e) { return e.d === it.d; })) totals.push(cur);
      else foods.push(cur);
    });
    function kcal(e) { var v = e.v; return v.k != null ? v.k : v.kj != null ? v.kj / 4.184 : (v.p || 0) * 4 + (v.c || 0) * 4 + (v.t || 0) * 9; }
    // An unnamed line that equals everything above it is a total.
    foods = foods.filter(function (e, i) {
      if (e.f) return true;
      var before = foods.slice(0, i).filter(function (x) { return x.d === e.d; });
      var sumOf = function (l) { return l.reduce(function (n, x) { return n + kcal(x); }, 0); };
      return ![before, before.filter(function (x) { return x.m === e.m; })].some(function (l) { return l.length > 1 && Math.abs(sumOf(l) - kcal(e)) <= Math.max(5, kcal(e) * 0.02); });
    });

    var columns = false, guess = guessColumns(plain);
    if (guess && guess.list.length > foods.length) {
      columns = true;
      foods = guess.list.map(function (r) { var v = {}; Object.keys(guess.ix).forEach(function (k) { v[k] = r.nums[guess.ix[k]]; }); return { d: r.d, m: r.m, f: r.f, h: r.h, v: v }; });
    } else if (mentions && !foods.length) {
      // "Oatmeal … 300" in a log that talks about calories
      var one = plain.filter(function (r) { return r.nums.length === 1 && r.nums[0] >= 5 && r.nums[0] <= 3000; });
      if (one.length > 1) { columns = true; foods = one.map(function (r) { return { d: r.d, m: r.m, f: r.f, h: r.h, v: { k: r.nums[0] } }; }); }
    }

    var days = {}, entries = 0, skipped = 0, off = {};
    function add(e) {
      var o = { m: e.m || '', f: e.f || '' };
      KEYS.forEach(function (k) { o[k] = e.v[k] == null ? null : e.v[k]; });
      if (e.h) o.h = e.h;
      if (kcal(e) > 15000) return;
      if (!e.d) { skipped++; return; }
      if (addEntry(days, e.d, o, e.v.kj)) entries++;
    }
    foods.forEach(add);
    // Subtotals count only where no foods were read under them.
    subs.forEach(function (e) { if (!foods.some(function (x) { return x.d === e.d && x.m === e.m; })) add(e); });
    totals.forEach(function (e) {
      if (!e.d || !Object.keys(e.v).length) return;
      if (!days[e.d]) { add(e); return; }
      var got = days[e.d].reduce(function (n, x) { return n + x.k; }, 0);
      if (days[e.d].some(function (x) { return x.f || x.m; }) && Math.abs(got - kcal(e)) > Math.max(5, kcal(e) * 0.02)) off[e.d] = true;
    });
    if (!entries) {
      var seen = {};
      dating.pages.forEach(function (rows) { rows.forEach(function (r) { if (r.day) seen[r.day] = 1; }); });
      return skipped ? { error: 'pdfdate' } : { error: 'nonumbers', lines: words, dates: Object.keys(seen).length, sample: sampleLines };
    }
    return { days: days, entries: entries, skipped: skipped, off: Object.keys(off).sort(), loose: true, columns: columns, guessed: dating.guessed };
  }

  var TESS = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js', tessLoading = null;
  function tessLib() {
    if (root.Tesseract) return Promise.resolve(root.Tesseract);
    return tessLoading = tessLoading || new Promise(function (ok, fail) {
      var s = document.createElement('script');
      s.src = TESS;
      s.onload = function () { ok(root.Tesseract); };
      s.onerror = function () { tessLoading = null; fail(new Error('ocr')); };
      document.head.appendChild(s);
    });
  }
  // A page that's only a picture → its words, placed like PDF text.
  function ocrPage(page) {
    return tessLib().then(function (T) {
      var size = page.getViewport({ scale: 1 }), scale = Math.min(4, 2000 / size.width), vp = page.getViewport({ scale: scale });
      var c = document.createElement('canvas');
      c.width = vp.width; c.height = vp.height;
      return page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise.then(function () { return T.recognize(c, 'eng'); }).then(function (res) {
        var out = [];
        (res.data.lines || []).forEach(function (l) {
          var h = (l.bbox.y1 - l.bbox.y0) / scale, y = l.bbox.y0 / scale;
          l.words.forEach(function (w) { out.push({ s: w.text, x: w.bbox.x0 / scale, y: y, w: (w.bbox.x1 - w.bbox.x0) / scale, h: h }); });
        });
        return out;
      });
    }).catch(function () { throw new Error('ocr'); });
  }

  var PDFJS = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/', pdfLoading = null;
  function pdfLib() {
    if (root.pdfjsLib) return Promise.resolve(root.pdfjsLib);
    return pdfLoading = pdfLoading || new Promise(function (ok, fail) {
      var s = document.createElement('script');
      s.src = PDFJS + 'pdf.min.js';
      s.onload = function () { root.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.js'; ok(root.pdfjsLib); };
      s.onerror = function () { pdfLoading = null; fail(new Error('load')); };
      document.head.appendChild(s);
    });
  }
  // say(text): progress, for the slow job of reading pictures.
  function readPdf(file, say) {
    return pdfLib().then(function (lib) {
      return file.arrayBuffer().then(function (buf) { return lib.getDocument({ data: buf }).promise; }).then(function (doc) {
        var pages = [], ocr = false, chain = Promise.resolve();
        for (var n = 1; n <= doc.numPages; n++) (function (n) {
          chain = chain.then(function () { return doc.getPage(n); }).then(function (page) {
            return page.getTextContent().then(function (tc) {
              var H = page.getViewport({ scale: 1 }).height;
              var items = tc.items.map(function (it) {
                var h = Math.abs(it.transform[3]) || it.height || 8;
                return { s: it.str, x: it.transform[4], y: H - it.transform[5] - h, w: it.width, h: h };
              });
              if (items.some(function (it) { return it.s.trim(); })) { pages.push(items); return; }
              if (say) say('Page ' + n + ' of ' + doc.numPages + ' is a picture. Reading the words in it…');
              return ocrPage(page).then(function (words) { ocr = ocr || words.length > 0; pages.push(words); });
            });
          });
        })(n);
        return chain.then(function () { doc.destroy();
          var mod = new Date(file.lastModified || Date.now()), named = fullDates(String(file.name).replace(/_/g, ' '), false);
          var res = parsePdf(pages, named.length ? named[named.length - 1].d : ymd(mod.getFullYear(), mod.getMonth() + 1, mod.getDate()));
          if (ocr) res.ocr = true;
          return res;
        });
      });
    }).catch(function (e) {
      return { error: e && e.message === 'load' ? 'pdflib' : e && e.message === 'ocr' ? 'ocr' : e && e.name === 'PasswordException' ? 'pdflocked' : 'pdfbad' };
    });
  }
  function readFile(file, say) {
    if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') return readPdf(file, say);
    if (EXCEL.test(file.name)) return readExcel(file);
    return file.text().then(parse, function () { return { error: 'columns' }; });
  }

  var ERRORS = {
    scan: 'Couldn’t find any words in that PDF, even reading it as a picture. A sharper copy may work.',
    ocr: 'That PDF is a picture, and the picture reader didn’t load. Check your connection and try again.',
    pdfdate: 'Found foods in that PDF, but couldn’t tell which day they belong to.',
    pdflib: 'Couldn’t load the PDF reader. Check your connection and try again.',
    pdflocked: 'That PDF has a password. Save a copy without one and try again.',
    pdfbad: 'Couldn’t open that PDF.',
    xllib: 'Couldn’t load the Excel reader. Check your connection and try again, or save the sheet as CSV.',
    xllocked: 'That Excel file has a password. Save a copy without one and try again.',
    xlbad: 'Couldn’t open that Excel file. Try saving it again as .xlsx or CSV.'
  };
  var GUESSED = {
    year: 'The dates had no year, so they were set to {days}.',
    weekday: 'It only named weekdays, so they were set to the latest matching dates: {days}.',
    number: 'It only numbered the days, so they were set to {days}.',
    none: 'It had no date, so it was all put on {days}.'
  };
  // m: what mergeDays did with it, to say what was new and what was replaced.
  function importMessage(res, m) {
    if (ERRORS[res.error]) return ERRORS[res.error];
    if (res.error === 'nonumbers') return 'Read that PDF (' + res.lines + (res.lines === 1 ? ' line' : ' lines') + (res.dates ? ', ' + res.dates + (res.dates === 1 ? ' date' : ' dates') : '') + '), but it has no calories or macros to chart.'
      + (res.sample.length ? ' It says things like “' + res.sample.join('”, “') + '”.' : '');
    if (res.error === 'empty') return 'That file looks empty.';
    if (res.error === 'columns') return 'Couldn’t find a date column and a calories or macros column. Check it’s the food or nutrition export, with the column names above the numbers.'
      + (res.saw && res.saw.length > 1 ? ' The columns it found: ' + res.saw.join(', ') + '.' : '');
    if (res.error) return 'No food entries found in that file.';
    var n = Object.keys(res.days).length;
    var parts = m ? [m.added && m.added + ' new', m.updated && m.updated + ' updated', m.same && m.same + ' already saved'].filter(Boolean).join(', ') : '';
    return (m && !m.added && !m.updated ? 'Nothing new: read ' : 'Added ') + n + (n === 1 ? ' day' : ' days') + ' (' + res.entries.toLocaleString() + (res.entries === 1 ? ' entry' : ' entries') + ')'
      + (parts && (m.updated || m.same) ? ': ' + parts : '') + '.'
      + (res.skipped ? ' ' + res.skipped + ' rows had no readable date and were left out.' : '')
      + (res.overlap && res.overlap.length ? ' ' + res.overlap.length + (res.overlap.length === 1 ? ' day was' : ' days were') + ' on more than one tab, so only the most detailed tab was counted.' : '')
      + (res.off && res.off.length ? ' Check ' + res.off.slice(0, 5).map(function (d) { return fmtDay(d); }).join(', ') + (res.off.length > 5 ? ' and ' + (res.off.length - 5) + ' more' : '')
        + ': the foods don’t add up to the total printed in the PDF.' : '')
      + (res.guessed ? ' ' + GUESSED[res.guessed].replace('{days}', Object.keys(res.days).sort().filter(function (d, i, a) { return !i || i === a.length - 1; }).map(function (d) { return fmtDay(d); }).join(' to ')) : '')
      + (res.columns ? ' The numbers had no labels, so what each one means was worked out. Check a day against your PDF.'
        : res.ocr ? ' It was read from a picture, so check a day against your PDF.'
          : res.loose ? ' There was no standard table, so it was read line by line. Give the numbers a quick look.' : '');
  }

  // Entries as plain text, so key order (the database changes it) doesn't matter.
  function dayKey(list) {
    return list.map(function (e) { return JSON.stringify([e.m, e.f].concat(KEYS.map(function (k) { return e[k] == null ? null : e[k]; }))); }).join();
  }
  function onlyTotals(list) { return !list.some(function (e) { return e.f; }); }
  // The new day is a bare total that agrees with the foods already saved.
  function lessDetail(old, now) {
    return onlyTotals(now) && !onlyTotals(old) && KEYS.every(function (k) {
      var a = sum(old, k), b = sum(now, k);
      return b == null || (a != null && Math.abs(a - b) <= Math.max(5, a * 0.02));
    });
  }
  // The same foods again: times and amounts are filled in, never lost.
  function fillIn(old, now) {
    var changed = false, out = old.map(function (e, i) {
      var o = Object.assign({}, e);
      ['h', 'a'].forEach(function (x) { if (now[i][x] && now[i][x] !== e[x]) { o[x] = now[i][x]; changed = true; } });
      return o;
    });
    return changed ? out : null;
  }
  function mergeDays(data, parsed) {
    var days = Object.assign({}, data && data.days), n = { added: 0, updated: 0, same: 0 };
    Object.keys(parsed.days).forEach(function (d) {
      var old = days[d], now = parsed.days[d];
      if (old && dayKey(old) === dayKey(now)) {
        var more = fillIn(old, now);
        if (more) { days[d] = more; n.updated++; } else n.same++;
        return;
      }
      if (old && lessDetail(old, now)) { n.same++; return; }
      n[old ? 'updated' : 'added']++;
      days[d] = now;
    });
    return { data: { v: 1, updated: new Date().toISOString(), days: days }, added: n.added, updated: n.updated, same: n.same };
  }
  function merge(data, parsed) { return mergeDays(data, parsed).data; }

  // ─── Numbers ─────────────────────────────────────────────────────────────
  var METRICS = {
    k: { label: 'Calories', unit: 'kcal', color: '#071f35' },
    p: { label: 'Protein', unit: 'g', color: '#1a7fd0' },
    c: { label: 'Carbs', unit: 'g', color: '#c98200' },
    t: { label: 'Fat', unit: 'g', color: '#d6336c' },
    b: { label: 'Fiber', unit: 'g', color: '#2b8a3e' }
  };
  var KEYS = ['k', 'p', 'c', 't', 'b'];
  var FULL = { Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday', Sun: 'Sunday' };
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
          var fk = e.f.toLowerCase(), f = foods[fk] = foods[fk] || { name: e.f, n: 0, k: null, p: null, c: null, t: null, b: null, has: {} };
          f.n++;
          KEYS.forEach(function (key) { if (e[key] != null) { f[key] = (f[key] || 0) + e[key]; f.has[key] = (f.has[key] || 0) + 1; } });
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

  // Minutes into the day; a snack before 4 AM belongs to the night before.
  function mins(h) { var x = h.split(':'), m = +x[0] * 60 + +x[1]; return m < 240 ? m + 1440 : m; }
  function fmtTime(m) {
    m = Math.round(m) % 1440;
    return new Date(m * 60000).toLocaleTimeString(undefined, { timeZone: 'UTC', hour: 'numeric', minute: '2-digit' });
  }
  function mealRank(m) {
    var i = [/^(pre.?workout|breakfast)/i, /^(morning|brunch)/i, /^lunch/i, /^afternoon/i, /^(dinner|supper)/i, /^evening/i, /^snack/i].findIndex(function (re) { return re.test(m); });
    return i < 0 ? 9 : i;
  }
  // One day's foods by meal → [{ label, from, to (minutes or null), k, p, c, t, b, foods }]
  // Foods with a time but no meal are grouped by that time.
  function dayMeals(entries) {
    var by = {}, out = [];
    entries.forEach(function (e) {
      var id = e.m ? 'm' + e.m.toLowerCase() : 'h' + (e.h || '');
      if (!by[id]) out.push(by[id] = { label: e.m || '', foods: [] });
      by[id].foods.push(e);
    });
    out.forEach(function (g, i) {
      var t = g.foods.filter(function (e) { return e.h; }).map(function (e) { return mins(e.h); });
      g.i = i;
      g.from = t.length ? Math.min.apply(null, t) : null;
      g.to = t.length ? Math.max.apply(null, t) : null;
      KEYS.forEach(function (key) { g[key] = sum(g.foods, key); });
      g.foods = g.foods.map(function (e, j) { return { e: e, j: j }; }).sort(function (x, y) {
        return (x.e.h ? mins(x.e.h) : 9999) - (y.e.h ? mins(y.e.h) : 9999) || x.j - y.j;
      }).map(function (x) { return x.e; });
    });
    var timed = out.every(function (g) { return g.from != null; });
    return out.sort(function (x, y) { return (timed ? x.from - y.from : mealRank(x.label) - mealRank(y.label)) || x.i - y.i; });
  }
  // When each meal usually happens, over the dates in a (analyze's result), or
  // null when nothing has a time. first/last: the day's first and last food.
  function mealTimes(data, a) {
    var meals = {}, first = [], last = [];
    a.totals.forEach(function (x) {
      var all = [], seen = {};
      data.days[x.d].forEach(function (e) {
        if (!e.h) return;
        var t = mins(e.h);
        all.push(t);
        if (!e.m || seen[e.m + t]) return;
        seen[e.m + t] = 1;
        var m = meals[e.m] = meals[e.m] || { label: e.m, t: [], days: {} };
        m.t.push(t); m.days[x.d] = 1;
      });
      if (all.length) { first.push(Math.min.apply(null, all)); last.push(Math.max.apply(null, all)); }
    });
    if (!first.length) return null;
    return {
      days: first.length, first: median(first), last: median(last),
      meals: Object.keys(meals).map(function (k) {
        var m = meals[k];
        return { label: m.label, usual: median(m.t), from: Math.min.apply(null, m.t), to: Math.max.apply(null, m.t), n: Object.keys(m.days).length };
      }).sort(function (x, y) { return x.usual - y.usual; })
    };
  }

  // The foods with the most of one nutrient each time they're logged (each: an
  // average, counting only entries that say), or logged the most times (key 'n').
  // v is the total over these dates. Ties go to the food logged more often.
  function topFoods(a, key, n) {
    return a.foods.filter(function (f) { return f[key] > 0; }).map(function (f) {
      var each = {};
      KEYS.forEach(function (x) { each[x] = f[x] == null ? null : f[x] / f.has[x]; });
      return { name: f.name, n: f.n, v: f[key], k: f.k, each: each };
    }).sort(function (x, y) {
      return (key === 'n' ? 0 : y.each[key] - x.each[key]) || y.n - x.n || (y.each.k || 0) - (x.each.k || 0);
    }).slice(0, n);
  }

  // Where overeating might happen: compares the high-calorie days with the rest.
  // A high day is over the calorie target by more than 10%, or, without a target
  // (or when nearly every day is on one side of it), 15% over a usual day.
  // Days under half a usual day look half logged, so they're left out.
  var MIN_DAYS = 7, MIN_SIDE = 3;
  function list(names) {
    return names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
  }
  function median(arr) {
    var a = arr.slice().sort(function (x, y) { return x - y; }), m = a.length >> 1;
    return a.length ? (a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2) : 0;
  }
  function patterns(data, a, target) {
    var withK = a.totals.filter(function (x) { return x.k > 0; });
    var usual = median(withK.map(function (x) { return x.k; }));
    var days = withK.filter(function (x) { return x.k >= usual / 2; });
    var out = { usual: usual, target: target || 0, partial: withK.length - days.length, days: days.length, high: [], rest: [], notes: [], meals: [], culprits: [], top: [] };
    if (days.length < MIN_DAYS) return out;

    var split = function (line) {
      out.line = line;
      out.high = days.filter(function (x) { return x.k > line; });
      out.rest = days.filter(function (x) { return x.k <= line; });
      return out.high.length >= MIN_SIDE && out.rest.length >= MIN_SIDE;
    };
    out.basis = 'target';
    var ok = target > 0 && split(target * 1.1);
    if (!ok) { out.basis = 'usual'; ok = split(usual * 1.15); }
    var avgOf = function (l, key) { return mean(l.map(function (x) { return x[key]; })); };
    var note = function (id, title, text) { out.notes.push({ id: id, title: title, text: text }); };

    if (target > 0) {
      var over = days.filter(function (x) { return x.k > target * 1.1; });
      if (over.length) note('over', over.length + ' of ' + days.length + ' days went well over your target',
        'Those days averaged ' + n0(avgOf(over, 'k') - target) + ' calories above your ' + n0(target) + ' target.');
    }

    // Days of the week that run high.
    var wk = a.weekday.map(function (w, i) {
      var l = days.filter(function (x) { return (new Date(toMs(x.d)).getUTCDay() + 6) % 7 === i; });
      return { label: FULL[w.label], n: l.length, k: avgOf(l, 'k'), l: l };
    }).filter(function (w) { return w.n; });
    var mid = median(wk.map(function (w) { return w.k; }));
    var hot = wk.filter(function (w) { return w.n >= 2 && w.k >= mid * 1.12; });
    if (hot.length && hot.length <= 3 && wk.length >= 5) {
      var isHot = function (x) { return hot.some(function (w) { return w.l.indexOf(x) >= 0; }); };
      var more = avgOf(days.filter(isHot), 'k') - avgOf(days.filter(function (x) { return !isHot(x); }), 'k');
      note('week', list(hot.map(function (w) { return w.label + 's'; })) + ' run high',
        'About ' + n0(more) + ' more calories than the rest of your week' + (hot.length > 1 ? ', each day.' : '.')
        + (hot.length > 1 ? ' That adds up to around ' + n0(more * hot.length) + ' extra a week.' : ''));
    }

    if (ok) {
      var H = out.high.length, R = out.rest.length, gap = avgOf(out.high, 'k') - avgOf(out.rest, 'k');
      out.gap = gap;
      var meals = {}, foods = {}, tagged = 0, entries = 0;
      [[out.high, 'h'], [out.rest, 'r']].forEach(function (g) {
        g[0].forEach(function (x) {
          var seen = {};
          data.days[x.d].forEach(function (e) {
            entries++;
            if (e.m) {
              tagged++;
              var m = meals[e.m] = meals[e.m] || { label: e.m, h: 0, r: 0 };
              m[g[1]] += (e.k || 0) / g[0].length;
            }
            if (e.f) {
              var id = e.f.toLowerCase(), f = foods[id] = foods[id] || { name: e.f, h: 0, r: 0, hk: 0, rk: 0, n: 0, k: 0 };
              if (!seen[id]) { seen[id] = 1; f[g[1]]++; }
              f[g[1] + 'k'] += e.k || 0; f.n++; f.k += e.k || 0;
            }
          });
        });
      });

      // The meal that grows the most on high days.
      if (tagged >= entries * 0.8) {
        out.meals = Object.keys(meals).map(function (m) { var x = meals[m]; x.more = x.h - x.r; return x; })
          .sort(function (x, y) { return y.more - x.more; });
        if (out.meals.length < 2) out.meals = [];
        var big = out.meals[0];
        if (big && big.more >= gap * 0.35) note('meal', big.label + (/s$/i.test(big.label) ? ' are' : ' is') + ' where most of the extra comes in',
          n0(big.h) + ' calories on high days, ' + n0(big.r) + ' on other days.');
      }

      // Foods that show up more on high days, by the calories they add to one.
      out.culprits = Object.keys(foods).map(function (id) {
        var f = foods[id];
        return { name: f.name, h: f.h, r: f.r, each: f.k / f.n, more: f.hk / H - f.rk / R };
      }).filter(function (f) { return f.h >= 2 && f.h / H >= 2 * f.r / R && f.more >= Math.max(25, gap * 0.05); })
        .sort(function (x, y) { return y.more - x.more; }).slice(0, 6);
      var c = out.culprits[0];
      if (c) note('food', c.name + ' shows up most on high days',
        'On ' + c.h + ' of ' + H + ' high days, and ' + (c.r ? c.r + ' of ' + R : 'none') + ' of the others. About ' + n0(c.each) + ' calories each time.');

      // Which macro the extra calories are made of.
      var mac = [['p', 4], ['c', 4], ['t', 9]].map(function (m) {
        var h = avgOf(out.high, m[0]), r = avgOf(out.rest, m[0]);
        return h == null || r == null ? null : { key: m[0], g: h - r, k: (h - r) * m[1] };
      });
      if (mac.every(Boolean)) {
        var up = mac.reduce(function (s, m) { return s + Math.max(0, m.k); }, 0);
        mac.sort(function (x, y) { return y.k - x.k; });
        if (up && mac[0].k / up >= 0.45) note('macro', 'The extra is mostly ' + METRICS[mac[0].key].label.toLowerCase(),
          'High days have about ' + n0(mac[0].g) + ' g more ' + METRICS[mac[0].key].label.toLowerCase() + ', which is ' + Math.round(mac[0].k / up * 100) + '% of the extra calories.');
      }

      out.top = out.high.slice().sort(function (x, y) { return y.k - x.k; }).slice(0, 5).map(function (x) {
        return { d: x.d, k: x.k, over: x.k - (out.basis === 'target' ? target : usual),
          foods: data.days[x.d].filter(function (e) { return e.f && e.k; }).sort(function (p, q) { return q.k - p.k; }).slice(0, 3) };
      });
    }

    // Eating very little one day, then a lot the next.
    var byDay = {}, base = target || usual;
    days.forEach(function (x) { byDay[x.d] = x; });
    var after = days.filter(function (x) { return x.k < base * 0.8; }).map(function (x) { return byDay[toDay(toMs(x.d) + MS_DAY)]; }).filter(Boolean);
    var others = days.filter(function (x) { return after.indexOf(x) < 0; });
    if (after.length >= 3 && others.length >= 3 && avgOf(after, 'k') >= avgOf(others, 'k') * 1.1) note('rebound', 'Light days are often followed by big ones',
      'The day after eating well under ' + (target ? 'target' : 'your usual') + ' averages ' + n0(avgOf(after, 'k')) + ' calories, against ' + n0(avgOf(others, 'k')) + ' on other days. Eating a bit more on light days may help.');

    // Lots of calories, not much protein: easy to overeat.
    var dense = a.foods.filter(function (f) { return f.n >= 3 && f.p != null && f.k / f.n >= usual * 0.1 && f.p * 4 < f.k * 0.12; }).slice(0, 3);
    if (dense.length) note('dense', 'Big on calories, light on protein',
      list(dense.map(function (f) { return f.name + ' (' + n0(f.k / f.n) + ')'; })) + '. Easy to go over on, so the portion is worth a look.');

    // Gaps can hide the biggest days.
    var have = {}, missing = [];
    a.totals.forEach(function (x) { have[x.d] = 1; });
    for (var ms = toMs(a.start); ms <= toMs(a.end); ms += MS_DAY) if (!have[toDay(ms)]) missing.push(new Date(ms).getUTCDay());
    var we = missing.filter(function (w) { return w === 0 || w === 6; }).length;
    if (we >= 3 && we >= missing.length / 2) note('gaps', we + ' of your ' + missing.length + ' unlogged days are weekends',
      'Big days often go unlogged, so weekends may run higher than these charts show.');
    return out;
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
  // bars: [{ x label ('' for none), v, tip, day (opens that day when picked) }]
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
      s += '<g class="fd-hit" tabindex="0" data-tip="' + esc(b.tip) + '"' + (b.day ? ' data-day="' + b.day + '" role="button" aria-label="See what was eaten ' + fmtDay(b.day) + '"' : '') + '><rect class="fd-slot" x="' + (cx - slot / 2) + '" y="' + T + '" width="' + slot + '" height="' + ph + '"/>'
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
    var st = { data: null, targets: {}, sample: false, range: 30, metric: 'k', food: 'k', day: null };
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

    function dayCard(a) {
      var ds = a.totals.map(function (x) { return x.d; }), i = ds.indexOf(st.day);
      if (i < 0) { i = ds.length - 1; st.day = ds[i]; }
      var x = a.totals[i], list = st.data.days[st.day], macros = function (o) {
        return [['p', 'P'], ['c', 'C'], ['t', 'F']].filter(function (m) { return o[m[0]] != null; }).map(function (m) { return m[1] + ' ' + n0(o[m[0]]) + ' g'; }).join(' · ');
      };
      var nav = function (to, sign, label) {
        return '<button type="button" class="fd-step" id="fd' + label + '" data-go="' + (ds[to] || '') + '" aria-label="' + label + ' logged day"' + (ds[to] ? '' : ' disabled') + '>' + sign + '</button>';
      };
      var html = '<div class="fd-daynav">' + nav(i - 1, '‹', 'Previous') + '<select id="fdDaySel" aria-label="Day">' + ds.slice().reverse().map(function (d) {
        return '<option value="' + d + '"' + (d === st.day ? ' selected' : '') + '>' + fmtDay(d, { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' }) + '</option>';
      }).join('') + '</select>' + nav(i + 1, '›', 'Next') + '<p><b>' + val(x.k, 'k') + ' calories</b><small>' + macros(x) + '</small></p></div>';
      html += '<div class="fd-eaten">' + dayMeals(list).map(function (g) {
        var when = g.from == null ? '' : fmtTime(g.from) + (g.to !== g.from ? ' – ' + fmtTime(g.to) : '');
        return '<section><header><h4>' + esc(g.label || when || (onlyTotals(g.foods) ? 'Whole day' : 'Foods')) + (g.label && when ? '<time>' + when + '</time>' : '') + '</h4><b>' + val(g.k, 'k') + '</b></header><ul>'
          + g.foods.map(function (e) {
            var sub = [e.a, g.to !== g.from && e.h && fmtTime(mins(e.h))].filter(Boolean).join(' · ');
            return '<li><span>' + (e.f ? esc(e.f) : '<i>Only a total was logged</i>') + (sub ? '<small>' + esc(sub) + '</small>' : '') + '</span><b>' + val(e.k, 'k') + '<small>' + macros(e) + '</small></b></li>';
          }).join('') + '</ul></section>';
      }).join('') + '</div>';
      if (!list.some(function (e) { return e.h; })) html += '<p class="fd-foot" id="fdNoTimes">No meal times saved for this day. They show here when the file you upload has them. If yours does, upload it again to fill them in.</p>';
      return card('What you ate', 'Every food, meal by meal. Pick a day here or in the chart above.', html, 'fd-wide fd-dayview');
    }
    function timesCard(a) {
      var t = mealTimes(st.data, a);
      if (!t) return '';
      var hrs = Math.round((t.last - t.first) / 30) / 2;
      var lo = Math.floor(Math.min.apply(null, t.meals.map(function (m) { return m.from; }).concat(t.first)) / 60) * 60;
      var hi = Math.ceil(Math.max.apply(null, t.meals.map(function (m) { return m.to; }).concat(t.last)) / 60) * 60, w = hi - lo || 60;
      var pc = function (v) { return (v - lo) / w * 100; };
      return card('Meal times', 'Your first food is usually around ' + fmtTime(t.first) + ' and your last around ' + fmtTime(t.last) + (hrs > 0 ? ', about ' + hrs + (hrs === 1 ? ' hour' : ' hours') + ' apart' : '')
        + '. From ' + t.days + (t.days === 1 ? ' day' : ' days') + ' with times.',
        t.meals.length ? '<div class="fd-times">' + t.meals.map(function (m) {
          return '<div><p><span>' + esc(m.label) + '</span><b>' + fmtTime(m.usual) + '</b></p><em aria-hidden="true"><i style="left:' + pc(m.from) + '%;width:' + (m.to - m.from) / w * 100 + '%"></i><u style="left:' + pc(m.usual) + '%"></u></em><small>'
            + (m.from === m.to ? 'Always ' + fmtTime(m.from) : 'Between ' + fmtTime(m.from) + ' and ' + fmtTime(m.to)) + ' · ' + m.n + (m.n === 1 ? ' day' : ' days') + '</small></div>';
        }).join('') + '</div>' : '', 'fd-wide fd-timescard');
    }

    // Where overeating might happen: the findings, then what they're based on.
    function insights(a) {
      if (a.avg.k == null) return '';
      var p = patterns(st.data, a, st.targets.k), split = p.high.length >= MIN_SIDE && p.rest.length >= MIN_SIDE;
      var sub = p.days < MIN_DAYS ? 'This needs at least ' + MIN_DAYS + ' full days of calories. Pick a longer range or log a few more days.'
        : !split ? (p.high.length ? 'Only ' + p.high.length + (p.high.length === 1 ? ' day stands' : ' days stand') + ' out as high here, too few to compare with the rest.' : 'No days stand out as high here. Your calories are steady.')
          : 'Compares your ' + p.high.length + ' high days with the other ' + p.rest.length + '. A high day is over ' + n0(p.line) + ' calories, '
            + (p.basis === 'target' ? '10% above your target.' : '15% above your usual day.');
      if (p.partial) sub += ' ' + p.partial + (p.partial === 1 ? ' day looks' : ' days look') + ' only partly logged, so ' + (p.partial === 1 ? 'it’s' : 'they’re') + ' left out.';
      var html = card('Where overeating might happen', sub, p.notes.length ? '<ul class="fd-notes">' + p.notes.map(function (n) {
        return '<li><b>' + esc(n.title) + '</b><span>' + esc(n.text) + '</span></li>';
      }).join('') + '</ul><p class="fd-foot">These are patterns in what was logged, not proof of a cause.</p>' : '', 'fd-wide fd-over');
      if (!split) return html;
      if (p.culprits.length) {
        html += card('Likely culprits', 'Foods you have more often on high days.', '<div class="fd-scroll"><table id="fdCulprits"><thead><tr><th>Food</th><th>High days</th><th>Other days</th><th>Calories each</th></tr></thead><tbody>'
          + p.culprits.map(function (f) {
            return '<tr><td>' + esc(f.name) + '</td><td>' + f.h + ' of ' + p.high.length + '</td><td>' + f.r + ' of ' + p.rest.length + '</td><td>' + n0(f.each) + '</td></tr>';
          }).join('') + '</tbody></table></div>');
      }
      if (p.meals.length) {
        var shown = p.meals.slice(0, 6), mx = Math.max.apply(null, shown.map(function (m) { return Math.max(m.h, m.r); })) || 1;
        html += card('Which meals grow', 'Average calories, biggest jump first.', '<div class="fd-key"><span><i></i>High days</span><span><i class="is-rest"></i>Other days</span></div><div class="fd-vs" id="fdVs">'
          + shown.map(function (m) {
            var d = Math.round(m.more);
            return '<div><p><span>' + esc(m.label) + '</span><b>' + (d > 0 ? '+' : d < 0 ? '−' : '') + n0(Math.abs(d)) + '</b></p>'
              + [['', m.h], ['is-rest', m.r]].map(function (r) { return '<em><i class="' + r[0] + '" style="width:' + r[1] / mx * 82 + '%"></i><small>' + n0(r[1]) + '</small></em>'; }).join('') + '</div>';
          }).join('') + '</div>');
      }
      return html + card('Your highest days', 'And the biggest foods on each.', '<ul class="fd-top" id="fdTop">' + p.top.map(function (x) {
        return '<li><span><button type="button" class="fd-daylink" data-day="' + x.d + '">' + fmtDay(x.d, { weekday: 'short', month: 'short', day: 'numeric' }) + '</button><small>' + esc(x.foods.map(function (f) { return f.f + ' (' + n0(f.k) + ')'; }).join(', ')) + '</small></span><b>' + n0(x.k)
          + '<small>' + n0(x.over) + ' over ' + (p.basis === 'target' ? 'target' : 'usual') + '</small></b></li>';
      }).join('') + '</ul>');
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
        + '<div class="fd-grid2">' + card('<span id="fdMainT"></span>', '', '<div class="fd-chart" id="fdMain"></div>', 'fd-wide') + dayCard(a) + timesCard(a) + insights(a);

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
        var tops = ['k', 'p', 'c', 't'].filter(function (key) { return a.avg[key] != null; });
        if (st.food !== 'n' && tops.indexOf(st.food) < 0) st.food = tops[0];
        var byN = st.food === 'n', F = byN ? 'Times logged' : METRICS[st.food].label, tot = byN ? 'k' : st.food;
        var totL = 'Total ' + METRICS[tot].label.toLowerCase(), blank = !byN && a.foods.some(function (f) { return f[st.food] == null; });
        html += card('Top foods', (byN ? 'The foods logged most often' : 'The foods with the most ' + F.toLowerCase() + ' each time they’re logged') + ', most to least. '
          + (blank ? 'Foods logged without ' + F.toLowerCase() + ' numbers aren’t ranked. ' : '') + 'Calories and macros are the average for one time.',
          '<div class="fd-seg fd-foodseg" role="group" aria-label="Rank foods by">' + tops.concat('n').map(function (key) {
            return '<button type="button" data-food="' + key + '" aria-pressed="' + (st.food === key) + '">' + (key === 'n' ? 'Times logged' : METRICS[key].label) + '</button>';
          }).join('') + '</div><div class="fd-scroll"><table class="fd-foods" id="fdFoods"><thead><tr><th>Food</th><th' + (byN ? ' class="is-on"' : '') + '>Times logged</th>'
          + tops.map(function (key) { return '<th' + (key === st.food ? ' class="is-on"' : '') + '>' + METRICS[key].label + '</th>'; }).join('') + '<th>' + totL + '</th></tr></thead><tbody>'
          + topFoods(a, st.food, 15).map(function (f) {
            return '<tr><td>' + esc(f.name) + '</td><td data-l="Logged"' + (byN ? ' class="is-on"' : '') + '>' + f.n + '×</td>'
              + tops.map(function (key) { return '<td data-l="' + METRICS[key].label + '"' + (key === st.food ? ' class="is-on"' : '') + '>' + val(f.each[key], key) + '</td>'; }).join('')
              + '<td data-l="' + totL + '">' + val(byN ? f.k : f.v, tot) + '</td></tr>';
          }).join('') + '</tbody></table></div>', 'fd-wide');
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
          day: b.mode === 'day' && x.v != null ? x.d : null,
          tip: x.v == null ? 'Not logged|' + when : n0(x.v) + ' ' + M.unit + '|' + when + (b.mode === 'day' ? '' : ' · ' + x.n + ' logged')
        };
      }), { color: M.color, target: st.targets[st.metric], aria: M.label + ' over time. The same numbers are in the table below.' });
      var wk = el.querySelector('#fdWeek');
      wk.innerHTML = columnChart(wk.clientWidth, 210, a.weekday.map(function (x) {
        return { x: x.label, v: x[st.metric], tip: x[st.metric] == null ? 'Not logged|' + x.label : n0(x[st.metric]) + ' ' + M.unit + '|' + x.label + ' · ' + x.n + ' logged' };
      }), { color: M.color, target: st.targets[st.metric], aria: M.label + ' by day of the week' });
    }

    function openDay(d) {
      st.day = d; render();
      el.querySelector('.fd-dayview').scrollIntoView({ behavior: 'smooth', block: 'center' });
      el.querySelector('#fdDaySel').focus({ preventScroll: true });
    }
    el.addEventListener('change', function (e) {
      if (e.target.id !== 'fdDaySel') return;
      st.day = e.target.value; render();
      el.querySelector('#fdDaySel').focus({ preventScroll: true });
    });
    el.addEventListener('keydown', function (e) {
      var g = (e.key === 'Enter' || e.key === ' ') && e.target.closest('g[data-day]');
      if (g) { e.preventDefault(); openDay(g.getAttribute('data-day')); }
    });
    el.addEventListener('click', function (e) {
      var go = e.target.closest('[data-go]'), day = e.target.closest('[data-day]');
      if (day) { openDay(day.getAttribute('data-day')); return; }
      if (go) {
        st.day = go.getAttribute('data-go'); render();
        var same = el.querySelector('#' + go.id);
        (same.disabled ? el.querySelector('#fdDaySel') : same).focus({ preventScroll: true });
        return;
      }
      var b = e.target.closest('[data-range],[data-metric],[data-food]');
      if (!b) return;
      var attr = ['data-range', 'data-metric', 'data-food'].filter(function (x) { return b.hasAttribute(x); })[0], v = b.getAttribute(attr);
      if (attr === 'data-range') st.range = +v; else if (attr === 'data-food') st.food = v; else st.metric = v;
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
    var AT = { Breakfast: 450, Lunch: 735, Dinner: 1110, Snacks: 930 };
    var clock = function (m) { return pad(Math.floor(m / 60)) + ':' + pad(m % 60); };
    var seed = 7, rnd = function () { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    var days = {}, today = Math.floor(Date.now() / MS_DAY) * MS_DAY;
    for (var i = 41; i >= 0; i--) {
      if (i && rnd() < 0.1) continue;
      var d = toDay(today - i * MS_DAY), wd = new Date(today - i * MS_DAY).getUTCDay();
      var list = days[d] = [];
      Object.keys(F).forEach(function (m) {
        var f = F[m][Math.floor(rnd() * F[m].length)], x = 0.85 + rnd() * 0.35, q = function (n) { return Math.round(n * x); };
        list.push({ m: m, f: f[0], k: q(f[1]), p: q(f[2]), c: q(f[3]), t: q(f[4]), b: q(f[5]), a: Math.round(x * 100) / 100 + ' serving' + (Math.round(x * 100) === 100 ? '' : 's'), h: clock(AT[m] + Math.floor(rnd() * 15) * 5) });
      });
      if (wd === 6 || wd === 5) list.push({ m: 'Snacks', f: 'Pizza & drinks', k: 640, p: 20, c: 70, t: 24, b: 3, a: '2 slices, 1 drink', h: '21:15' });
    }
    return { v: 1, days: days };
  }

  root.CCFoodLog = { parse: parse, parseSheets: parseSheets, parsePdf: parsePdf, readFile: readFile, merge: merge, mergeDays: mergeDays, importMessage: importMessage, analyze: analyze, patterns: patterns, topFoods: topFoods, dayMeals: dayMeals, mealTimes: mealTimes, pairs: pairs, mount: mount, sample: sample, esc: esc };
})(typeof window !== 'undefined' ? window : globalThis);
