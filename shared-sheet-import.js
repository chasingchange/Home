// Spreadsheet import helper: reads a CSV / TSV / Excel (.xlsx, .xls) file
// into rows, matches its header row to the fields a page wants, and shows a
// small "Import" card (choose file, add vs replace, download a template).
//
// Used by the Cook Book and the Master Grocery List on the client's Body page
// (client-portal/body/, client-portal/core-lists.js).
//
//   CCSheet.read(file, opts?)       → Promise<[[cell, …], …]>  (opts.links: keep Excel hyperlinks)
//   CCSheet.records(rows, fields)   → { records:[{key:value}], matched:[keys], header:[…] }
//       fields: [{ key, label, aliases:[…] }]; headers match by name, any case,
//       ignoring spaces and punctuation ("Meal Type" = "meal_type" = "MealType").
//   CCSheet.loadXlsx()              → Promise<XLSX> for a page that reads the workbook itself
//   CCSheet.csv(rows)               → CSV text
//   CCSheet.download(name, text)
//   CCSheet.panel(anchorBtn, opts)  → the Import card under a button:
//       opts: { title, hint, fields, template:{ name, rows }, modes?:bool,
//               onFile(file, mode) → Promise }   mode is 'add' or 'replace'
//       or, for a "Paste a list" card (client-portal/list-paste.js), in place of
//       the file: paste:{ placeholder, noun:[one, many], parse(text) → { records, matched },
//               line(record) → [name, details], onRecords(result, mode, say) → Promise }
//
// Excel files need SheetJS, loaded from cdnjs the first time one is picked.
(function () {
  if (window.CCSheet) return;

  var XLSX_SRC = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
  var xlsxLoading = null;
  function loadXlsx() {
    if (window.XLSX) return Promise.resolve(window.XLSX);
    if (xlsxLoading) return xlsxLoading;
    xlsxLoading = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = XLSX_SRC;
      s.onload = function () { window.XLSX ? resolve(window.XLSX) : reject(new Error('The Excel reader did not load.')); };
      s.onerror = function () { xlsxLoading = null; reject(new Error('Couldn’t load the Excel reader. Check your connection, or save the sheet as CSV and import that.')); };
      document.head.appendChild(s);
    });
    return xlsxLoading;
  }

  // CSV / TSV text → rows. Handles quoted cells ("a, b"), "" inside quotes,
  // line breaks inside quotes, CRLF and a leading BOM. The delimiter (comma,
  // semicolon or tab) is whichever appears most in the first line.
  function parseCsv(text) {
    text = String(text || '').replace(/^\uFEFF/, '');
    var firstLine = text.split(/\r?\n/)[0] || '';
    var counts = { ',': 0, ';': 0, '\t': 0 };
    var q = false;
    for (var i = 0; i < firstLine.length; i++) {
      var ch = firstLine[i];
      if (ch === '"') q = !q; else if (!q && counts[ch] != null) counts[ch]++;
    }
    var d = ',';
    if (counts['\t'] > counts[d]) d = '\t';
    if (counts[';'] > counts[d]) d = ';';

    var rows = [], row = [], cell = '', inQ = false;
    for (var j = 0; j < text.length; j++) {
      var c = text[j];
      if (inQ) {
        if (c === '"') { if (text[j + 1] === '"') { cell += '"'; j++; } else inQ = false; }
        else cell += c;
      } else if (c === '"') inQ = true;
      else if (c === d) { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[j + 1] === '\n') j++;
        row.push(cell); rows.push(row); row = []; cell = '';
      } else cell += c;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }

  function isExcel(file) { return /\.(xlsx|xlsm|xls|xlsb|ods)$/i.test(file.name || ''); }

  function readText(file) {
    if (file.text) return file.text();
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(r.result); };
      r.onerror = function () { reject(r.error); };
      r.readAsText(file);
    });
  }
  function readBuffer(file) {
    if (file.arrayBuffer) return file.arrayBuffer();
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(r.result); };
      r.onerror = function () { reject(r.error); };
      r.readAsArrayBuffer(file);
    });
  }

  function clean(rows) {
    return rows
      .map(function (r) { return (r || []).map(function (c) { return c == null ? '' : String(c).trim(); }); })
      .filter(function (r) { return r.some(function (c) { return c !== ''; }); });
  }

  // File → rows. Excel: the first sheet that has anything in it.
  // opts.links: an Excel cell that's a hyperlink with its own text comes
  // through as "Text (https://…)", so the page can keep both.
  async function read(file, opts) {
    if (!file) throw new Error('No file chosen.');
    if (isExcel(file)) {
      var X = await loadXlsx();
      var wb = X.read(await readBuffer(file), { type: 'array' });
      for (var i = 0; i < wb.SheetNames.length; i++) {
        var ws = wb.Sheets[wb.SheetNames[i]];
        if (opts && opts.links) Object.keys(ws).forEach(function (ref) {
          var cell = ws[ref];
          if (ref[0] === '!' || !cell || !cell.l || !cell.l.Target || !/^https?:/i.test(cell.l.Target)) return;
          var text = String(cell.w != null ? cell.w : cell.v != null ? cell.v : '').trim();
          if (text && text !== cell.l.Target) { cell.v = cell.w = text + ' (' + cell.l.Target + ')'; cell.t = 's'; }
          else { cell.v = cell.w = cell.l.Target; cell.t = 's'; }
        });
        var rows = clean(X.utils.sheet_to_json(ws, { header: 1, defval: '', raw: false, blankrows: false }));
        if (rows.length) return rows;
      }
      return [];
    }
    return clean(parseCsv(await readText(file)));
  }

  function norm(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ''); }

  // Which column holds each field. Exact names first, then a header that
  // contains a longer alias ("Recipe Name (optional)" → name).
  function matchHeader(header, fields) {
    var cols = header.map(norm), at = {}, used = {};
    fields.forEach(function (f) {
      var names = [f.key, f.label].concat(f.aliases || []).map(norm).filter(Boolean);
      for (var i = 0; i < cols.length; i++) if (!used[i] && names.indexOf(cols[i]) !== -1) { at[f.key] = i; used[i] = 1; return; }
    });
    fields.forEach(function (f) {
      if (at[f.key] != null) return;
      var names = [f.key, f.label].concat(f.aliases || []).map(norm).filter(function (n) { return n.length >= 4; });
      for (var i = 0; i < cols.length; i++) {
        if (used[i] || !cols[i]) continue;
        if (names.some(function (n) { return cols[i].indexOf(n) !== -1; })) { at[f.key] = i; used[i] = 1; return; }
      }
    });
    return at;
  }

  // The header is the first of the top 10 rows that names the most fields
  // (exports often start with a title line or two).
  function records(rows, fields) {
    var best = -1, bestAt = {}, bestN = 0;
    for (var i = 0; i < Math.min(rows.length, 10); i++) {
      var at = matchHeader(rows[i], fields), n = Object.keys(at).length;
      if (n > bestN) { best = i; bestAt = at; bestN = n; }
    }
    if (best === -1) return { records: [], matched: [], header: rows[0] || [] };
    var out = rows.slice(best + 1).map(function (r) {
      var o = {};
      Object.keys(bestAt).forEach(function (k) { o[k] = r[bestAt[k]] == null ? '' : String(r[bestAt[k]]).trim(); });
      return o;
    }).filter(function (o) { return Object.keys(o).some(function (k) { return o[k] !== ''; }); });
    return { records: out, matched: Object.keys(bestAt), header: rows[best] };
  }

  function csv(rows) {
    return rows.map(function (r) {
      return r.map(function (c) {
        c = c == null ? '' : String(c);
        return /[",\n\r]/.test(c) ? '"' + c.replace(/"/g, '""') + '"' : c;
      }).join(',');
    }).join('\r\n') + '\r\n';
  }

  function download(name, text) {
    var blob = new Blob(['\uFEFF' + text], { type: 'text/csv;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  }

  // Yes / no cells: "yes", "y", "true", "1", "x", "✓", "have", "checked".
  function truthy(v) { return /^(y|yes|true|1|x|✓|✔|☑|have|got|checked|done|in stock)$/i.test(String(v || '').trim()); }

  // A cell → one of a select's options (any case, "Snacks" → "Snack",
  // "Condiment" → "Condiment/Topping"); anything else is kept as typed.
  function option(v, options) {
    v = String(v || '').trim();
    if (!v) return '';
    var n = norm(v), ns = n.replace(/e?s$/, '');
    for (var i = 0; i < options.length; i++) if (norm(options[i]) === n) return options[i];
    for (var j = 0; j < options.length; j++) {
      var o = norm(options[j]).replace(/e?s$/, '');
      if (o === ns) return options[j];
    }
    for (var k = 0; k < options.length; k++) {
      var parts = options[k].split(/[\/&,]+/).map(function (p) { return norm(p).replace(/e?s$/, ''); });
      if (parts.indexOf(ns) !== -1) return options[k];
    }
    return v;
  }

  // ─── The Import card ────────────────────────────────────────────────────
  var css = ''
    + '.ccs-pop{position:absolute;z-index:10000;width:340px;max-width:calc(100vw - 16px);box-sizing:border-box;background:#fff;border:1px solid rgba(7,31,53,.14);border-radius:14px;box-shadow:0 18px 40px rgba(7,31,53,.18);font-family:"Muli","Mulish",system-ui,sans-serif;color:#071f35;padding:16px;}'
    + '.ccs-pop h3{margin:0 0 6px;font-family:"Raleway",sans-serif;font-size:16px;font-weight:800;}'
    + '.ccs-pop p{margin:0 0 10px;font-size:13px;line-height:1.45;color:rgba(7,31,53,.72);}'
    + '.ccs-pop .ccs-cols{font-size:12px;color:rgba(7,31,53,.6);}'
    + '.ccs-pop .ccs-cols b{color:#071f35;font-weight:700;}'
    + '.ccs-pop .ccs-modes{display:flex;flex-direction:column;gap:6px;margin:4px 0 12px;font-size:13px;text-align:left;}'
    + '.ccs-pop .ccs-modes label{display:flex !important;flex-direction:row;justify-content:flex-start;gap:8px;align-items:flex-start;cursor:pointer;width:auto;margin:0;padding:0;font-weight:400;text-align:left;}'
    + '.ccs-pop .ccs-modes input{flex:none;width:auto !important;height:auto;margin:2px 0 0;padding:0;}'
    + '.ccs-pop .ccs-modes span{flex:1;min-width:0;}'
    + '.ccs-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center;}'
    + '.ccs-btn{all:unset;cursor:pointer;display:inline-flex;align-items:center;font-size:13px;font-weight:800;padding:9px 14px;border-radius:999px;border:1px solid rgba(7,31,53,.16);background:#fff;color:#071f35;}'
    + '.ccs-btn--primary{background:#071f35;color:#fff;border-color:#071f35;}'
    + '.ccs-btn:focus-visible{outline:2px solid #2a9df0;outline-offset:2px;}'
    + '.ccs-btn[disabled]{opacity:.55;cursor:default;}'
    + '.ccs-link{all:unset;cursor:pointer;font-size:13px;font-weight:700;color:#1a6fa8;text-decoration:underline;text-underline-offset:2px;}'
    + '.ccs-pop--paste{width:440px;}'
    + '.ccs-pop textarea{display:block;width:100%;box-sizing:border-box;height:150px;margin:0 0 10px;padding:10px 12px;border:1px solid rgba(7,31,53,.18);border-radius:10px;background:#fff;color:#071f35;font:inherit;font-size:16px;line-height:1.45;resize:vertical;}'
    + '.ccs-pop textarea:focus{outline:none;border-color:#2a9df0;}'
    + '.ccs-prev{list-style:none;margin:0 0 12px;padding:0;max-height:180px;overflow-y:auto;font-size:13px;line-height:1.4;}'
    + '.ccs-prev li{padding:6px 2px;border-top:1px solid rgba(7,31,53,.08);overflow-wrap:anywhere;}'
    + '.ccs-prev small{display:block;font-size:12px;color:rgba(7,31,53,.6);}'
    + '.ccs-msg{margin:10px 0 0 !important;font-size:13px !important;}'
    + '.ccs-msg.is-error{color:#c0392b !important;}';
  function addCss() {
    if (document.getElementById('ccSheetCss')) return;
    var s = document.createElement('style'); s.id = 'ccSheetCss'; s.textContent = css;
    document.head.appendChild(s);
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  var closeOpen = null;
  function panel(anchor, opts) {
    if (closeOpen) { var was = closeOpen.anchor === anchor; closeOpen(); if (was) return; }
    addCss();
    var box = document.createElement('div');
    var paste = opts.paste || null;
    box.className = 'ccs-pop' + (paste ? ' ccs-pop--paste' : '');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', opts.title || 'Import');
    var cols = (opts.fields || []).filter(function (f) { return !f.hidden; });
    box.innerHTML = '<h3>' + esc(opts.title || 'Import from a spreadsheet') + '</h3>'
      + '<p>' + esc(opts.hint || 'Pick a CSV or Excel file. The first row should name the columns.') + '</p>'
      + (cols.length ? '<p class="ccs-cols">Columns: ' + cols.map(function (f) { return '<b>' + esc(f.label || f.key) + '</b>'; }).join(', ') + '</p>' : '')
      + (paste ? '<textarea spellcheck="false" aria-label="' + esc(opts.title || 'Paste a list') + '" placeholder="' + esc(paste.placeholder || '') + '"></textarea><ul class="ccs-prev" aria-live="polite" hidden></ul>' : '')
      + (opts.modes ? '<div class="ccs-modes" role="radiogroup">'
        + '<label><input type="radio" name="ccsMode" value="add" checked /><span>Add to what’s there' + (opts.addNote ? ' <small style="color:rgba(7,31,53,.55)">(' + esc(opts.addNote) + ')</small>' : '') + '</span></label>'
        + '<label><input type="radio" name="ccsMode" value="replace" /><span>Replace everything with ' + (paste ? 'this list' : 'the file') + '</span></label></div>' : '')
      + '<div class="ccs-row"><button type="button" class="ccs-btn ccs-btn--primary" data-ccs-pick' + (paste ? ' disabled>Add' : '>Choose file…') + '</button>'
      + (paste ? '<button type="button" class="ccs-link" data-ccs-cancel>Cancel</button>' : '')
      + (opts.template ? '<button type="button" class="ccs-link" data-ccs-template>Download a template</button>' : '')
      + '</div><p class="ccs-msg" role="status"></p>'
      + '<input type="file" accept=".csv,.tsv,.txt,.xlsx,.xls,.xlsm,.ods,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel" hidden />';
    document.body.appendChild(box);
    var input = box.querySelector('input[type=file]'), msg = box.querySelector('.ccs-msg'), pickBtn = box.querySelector('[data-ccs-pick]');
    function say(t, err) { msg.textContent = t || ''; msg.classList.toggle('is-error', !!err); }

    function place() {
      var r = anchor.getBoundingClientRect(), w = box.offsetWidth;
      var left = Math.min(r.left, window.innerWidth - w - 8);
      box.style.left = Math.max(8, left) + window.scrollX + 'px';
      box.style.top = r.bottom + 6 + window.scrollY + 'px';
    }
    // A half-typed paste isn't thrown away by a stray tap or the phone keyboard opening.
    function typed() { return paste && ta.value.trim(); }
    function onResize() { if (paste) place(); else close(); }
    function onDoc(e) { if (!typed() && !box.contains(e.target) && !anchor.contains(e.target)) close(); }
    function onKey(e) { if (e.key === 'Escape' && !(typed() && !confirm('Close without adding what you pasted?'))) { close(); anchor.focus(); } }
    function close() {
      document.removeEventListener('mousedown', onDoc, true);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
      box.remove();
      closeOpen = null;
    }
    close.anchor = anchor;
    closeOpen = close;

    var ta = box.querySelector('textarea'), prev = box.querySelector('.ccs-prev'), parsed = null;
    if (paste) {
      var noun = paste.noun || ['item', 'items'];
      ta.addEventListener('input', function () {
        parsed = paste.parse(ta.value);
        var n = parsed.records.length;
        prev.hidden = !n;
        prev.innerHTML = parsed.records.map(function (r) {
          var l = paste.line(r);
          return '<li>' + esc(l[0]) + (l[1] ? '<small>' + esc(l[1]) + '</small>' : '') + '</li>';
        }).join('');
        pickBtn.disabled = !n;
        pickBtn.textContent = n ? 'Add ' + n + ' ' + noun[n === 1 ? 0 : 1] : 'Add';
        say(ta.value.trim() && !n ? 'Couldn’t find any ' + noun[1] + ' in that. Try one per line.' : '');
      });
      box.querySelector('[data-ccs-cancel]').addEventListener('click', function () { close(); anchor.focus(); });
      pickBtn.addEventListener('click', async function () {
        if (!parsed || !parsed.records.length) return;
        var m = box.querySelector('input[name=ccsMode]:checked'), mode = m ? m.value : 'add';
        if (mode === 'replace' && !confirm('Replace everything with this list? What’s there now will be removed.')) return;
        pickBtn.disabled = ta.disabled = true;
        try { await paste.onRecords(parsed, mode, say); close(); return; } catch (e) { say(e.message || String(e), true); }
        pickBtn.disabled = ta.disabled = false;
      });
    } else pickBtn.addEventListener('click', function () { input.value = ''; input.click(); });
    var tpl = box.querySelector('[data-ccs-template]');
    if (tpl) tpl.addEventListener('click', function () { download(opts.template.name, csv(opts.template.rows)); });
    input.addEventListener('change', async function () {
      var file = input.files && input.files[0];
      if (!file) return;
      var modeEl = box.querySelector('input[name=ccsMode]:checked');
      var mode = modeEl ? modeEl.value : 'add';
      if (mode === 'replace' && !confirm('Replace everything with “' + file.name + '”? What’s there now will be removed.')) return;
      pickBtn.disabled = true; say('Reading ' + file.name + '…');
      try {
        var done = await opts.onFile(file, mode, say);
        if (done !== false) close();
      } catch (e) { say(e.message || String(e), true); }
      pickBtn.disabled = false;
    });
    document.addEventListener('mousedown', onDoc, true);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);
    place();
    (paste ? ta : pickBtn).focus();
    return close;
  }

  window.CCSheet = {
    read: read, loadXlsx: loadXlsx, parseCsv: parseCsv, records: records, csv: csv, download: download,
    truthy: truthy, option: option, panel: panel
  };
})();
