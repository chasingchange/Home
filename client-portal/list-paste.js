// "Paste a list": reads a list pasted as plain text (from Notes, a text, an
// email, a doc or a spreadsheet) into rows for the core lists (core-lists.js)
// and the Cook Book (body/cookbook.js). Rules only: nothing is sent anywhere.
// Needs CCSheet (shared-sheet-import.js).
//
//   CCListPaste.parse(text, spec) → { records:[{key:value}], matched:[keys] }
//     the same shape CCSheet.records gives for a file, values as text.
//   spec: { fields:[{ key, label, aliases, type, options }], title:key,
//     group?:   column a heading fills in ("Snacks:" → category for what's under it)
//     anyGroup?: true — a heading may be a new choice, not only a known one
//     items?:   true — commas can separate items ("eggs, milk, bread")
//     values?:  true — commas separate one item's details ("Sam, Friend, Austin")
//     done?:    check column a ticked box fills in ("[x] Eggs")
//     rest?:    column for details that fit no other column
//     numbers?: [keys] filled in order by numbers after the name ("Sam 8 7 9")
//     read?:    line → { name, values } — takes numbers off a line (Cook Book macros) }
//   Understands bullets, numbering, check boxes, headings, links,
//   "Column: value" lines under an item, and tables with a header row.
(function(root){
  var DASH = /\s+[-–—|]\s+|\t+|\s*\|\s*/;
  var URL = /^(?:https?:\/\/|www\.)\S+$/i;
  var MARK = /^\s*(?:(?:[-*+•·▪◦‣●○–—]\s+|[•▪◦‣●○]\s*)|\d{1,3}[.)]\s+)+/;
  var BOX = /^\s*(?:[-*+•]\s+)?(\[[ xX✓]?\]|[☐☑☒✅✔✓])\s*/;

  function norm(s){ return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ''); }
  function commas(s){   // not the ones in brackets or numbers
    var out = [], cur = '', depth = 0;
    for (var i = 0; i < s.length; i++) {
      var ch = s[i];
      if (/[(\[]/.test(ch)) depth++; else if (/[)\]]/.test(ch)) depth = Math.max(0, depth - 1);
      if (!depth && /[,;]/.test(ch) && !(/\d/.test(s[i - 1] || '') && /\d/.test(s[i + 1] || ''))) { out.push(cur); cur = ''; } else cur += ch;
    }
    return out.concat(cur).map(function(x){ return x.trim(); }).filter(Boolean);
  }

  function parse(text, spec){
    var S = root.CCSheet, fields = spec.fields, title = spec.title;
    text = String(text || '').replace(/[\u200b\ufeff]/g, '').replace(/\u00a0/g, ' ');
    var lines = text.split(/\r?\n/), full = lines.filter(function(l){ return l.trim(); });
    if (!full.length) return { records: [], matched: [] };
    function field(k){ return fields.filter(function(f){ return f.key === k; })[0]; }
    function named(s){ var n = norm(s); return n ? fields.filter(function(f){ return [f.key, f.label].concat(f.aliases || []).map(norm).indexOf(n) !== -1; })[0] : null; }
    // A known choice of a column ("snacks" → "Snack"), or ''.
    function choice(f, v){ var o = (f && f.options) || [], got = o.length ? S.option(v, o) : ''; return o.indexOf(got) !== -1 ? got : ''; }

    // A table with its header row: read like a file.
    var table = /\t/.test(full[0]) ? S.parseCsv(text)
      : (full[0].match(/\|/g) || []).length > 1 ? full.filter(function(l){ return /[^\s|:-]/.test(l); }).map(function(l){ return l.trim().replace(/^\||\|$/g, '').split('|'); })
      : /,/.test(full[0]) ? S.parseCsv(text) : null;
    if (table) {
      var hits = table.filter(function(r){ return r.some(function(c){ return c.trim(); }); })[0].map(named).filter(Boolean);
      if (hits.length > 1 && hits.some(function(f){ return f.key === title || f.type === 'url'; })) {
        var t = S.records(table, fields);
        if (t.records.length) return { records: t.records, matched: t.matched };
      }
    }

    var out = [], cur = null, group = '', unused = '', long = null, gap = true;
    function put(k, v){
      if (!cur || !v) return;
      var f = field(k), multi = f.type === 'tags' ? ', ' : f.type === 'long' ? '\n' : '';
      cur[k] = cur[k] && multi ? cur[k] + multi + v : v;
    }
    function start(name){
      cur = {}; cur[title] = name; long = null; unused = '';
      if (group) cur[spec.group] = group;
      out.push(cur);
    }
    // One detail beside a name: which column is it? false when none fits.
    function detail(p){
      p = p.replace(/^\((.*)\)$/, '$1').trim();
      if (!p) return true;
      var m = /^([^:]{1,40}):\s*(\S.*)$/.exec(p), f = m && named(m[1]);
      if (f && f.key !== title) { put(f.key, m[2]); return true; }
      if (URL.test(p)) { f = fields.filter(function(x){ return x.type === 'url'; })[0]; if (f) { put(f.key, p); return true; } }
      for (var i = 0; i < fields.length; i++) {
        var c = choice(fields[i], p);
        if (c) { if (fields[i].type === 'select') cur[fields[i].key] = c; else put(fields[i].key, c); return true; }
      }
      if (/^\$\s*\d/.test(p)) { f = fields.filter(function(x){ return x.type === 'money'; })[0]; if (f) { put(f.key, p); return true; } }
      if (/^\d{1,4}[-\/]\d{1,2}[-\/]\d{1,4}$/.test(p)) { f = fields.filter(function(x){ return x.type === 'date'; })[0]; if (f) { put(f.key, p); return true; } }
      return false;
    }
    function item(s, ticked){
      var values = null, nums = null;
      if (spec.read) { var r = spec.read(s); s = r.name; values = r.values; }
      if (!s) { if (values && cur) Object.keys(values).forEach(function(k){ cur[k] = values[k]; }); return; }
      if (spec.numbers) {
        var n = /^(.*?[^\d\s,:–—-])[\s,:|–—-]+((?:\d+(?:\.\d+)?(?:\/10)?[\s,|\/]*)+)$/.exec(s);
        if (n) { s = n[1]; nums = n[2].replace(/\/10\b/g, '').match(/\d+(?:\.\d+)?/g); }
      }
      var link = '', md = /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/.exec(s);
      if (md) { link = md[2]; s = s.replace(md[0], md[1]); }
      else { var u = /[(<]?((?:https?:\/\/|www\.)[^\s)>]+)[)>]?/i.exec(s); if (u) { link = u[1]; s = s.replace(u[0], ' ').replace(/[\s:–—-]+$/, '').trim(); } }
      var parts = s.split(DASH).map(function(x){ return x.trim(); }).filter(Boolean);
      if (spec.values) parts = [].concat.apply([], parts.map(commas));
      var name = parts.shift() || '', more = [];
      // "Chicken breast (weekly)": brackets that name a choice.
      var br = /^(.+?)\s*\(([^()]+)\)$/.exec(name);
      if (br && fields.some(function(f){ return choice(f, br[2]); })) { name = br[1]; parts.unshift(br[2]); }
      start(name);
      if (link) { var lf = fields.filter(function(f){ return f.type === 'url'; })[0]; if (lf) put(lf.key, link); else more.push(link); }
      parts.forEach(function(p){ if (!detail(p)) more.push(p); });
      if (more.length) { if (spec.rest) more.forEach(function(p){ put(spec.rest, p); }); else cur[title] = [name].concat(more).filter(Boolean).join(' - '); }
      if (values) Object.keys(values).forEach(function(k){ cur[k] = values[k]; });
      if (nums) nums.slice(0, spec.numbers.length).forEach(function(v, i){ cur[spec.numbers[i]] = v; });
      if (ticked && spec.done) cur[spec.done] = 'yes';
    }
    function add(s, ticked, inline){
      var list = spec.items ? commas(s) : [s];
      // "Greek yogurt, plain" on its own line is one item; "eggs, milk, bread" is three.
      if (list.length < 2 || !(inline || full.length === 1 || list.length > 2)) return item(s, ticked);
      list.forEach(function(p, i){
        p = p.replace(/^(?:and|&)\s+/i, '').replace(/\.$/, '');
        if (i && fields.some(function(f){ return f.type === 'select' && choice(f, p); })) detail(p); else if (p) item(p, ticked);
      });
    }

    lines.forEach(function(raw){
      if (!raw.trim()) { gap = true; return; }
      var s = raw.replace(/\*\*|__|`/g, ''), box = BOX.exec(s), ticked = !!box && !/^(\[ ?\]|☐)$/.test(box[1]);
      if (box) s = s.slice(box[0].length);
      var marked = !!box || MARK.test(s), hash = /^\s*#{1,6}\s+/.test(s);
      s = s.replace(/^\s*(?:#{1,6}|>)\s+/, '').replace(MARK, '').trim();
      if (!s) return;
      var after = gap; gap = false;

      var m = /^([^:]{1,40}):(?!\/\/)\s*(.*)$/.exec(s), f = named(m ? m[1] : s), val = m ? m[2].trim() : '';
      if (f && !m && f.type !== 'long') f = null;   // "Protein" alone is a food, "Ingredients" alone a heading
      if (f && f.key === title && val) { add(val, ticked, true); return; }
      if (f && f.key === spec.group && val && (!cur || after)) { group = choice(f, val) || val; unused = ''; cur = null; long = null; return; }
      if (f && f.key !== title && !(spec.read && /^(calories|protein|carbs|fat)$/.test(f.key))) {
        if (!cur && unused) { group = ''; start(unused); }   // the "heading" was the item's name
        if (cur) { put(f.key, val); long = f.type === 'long' ? { key: f.key, empty: !val } : null; return; }
      }
      // Lines under "Ingredients:" belong to it, until a gap.
      if (long && (!after || long.empty || marked) && !hash) { put(long.key, s); long.empty = false; return; }
      long = null;

      var gf = spec.group ? field(spec.group) : null, head = m ? m[1].trim() : s;
      var known = gf ? choice(gf, head) : '';
      if (known && (m || !marked)) { group = known; unused = ''; cur = null; if (val) add(val, ticked, true); return; }
      if ((hash || (m && !val)) && !(spec.read && !gf)) {
        if (gf && spec.anyGroup) { group = head; unused = head; cur = null; return; }
        start(head); return;
      }
      if (m && val && gf && spec.anyGroup && spec.items && commas(val).length > 1) { group = head; cur = null; add(val, ticked, true); return; }
      add(s, ticked);
    });

    var keys = fields.map(function(x){ return x.key; }).filter(function(k){ return out.some(function(r){ return r[k]; }); });
    return { matched: keys, records: out.map(function(r){ var o = {}; keys.forEach(function(k){ o[k] = r[k] || ''; }); return o; }) };
  }

  root.CCListPaste = { parse: parse };
})(typeof window !== 'undefined' ? window : globalThis);
