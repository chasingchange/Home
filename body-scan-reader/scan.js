/* Body Scan Reader view: reads a PDF, image or link, hands the text to
   CCScanParse (scan-parse.js) and draws the results. Used on the tool page
   (/body-scan-reader/) and on the client's Body page (Review tab).

   var view = CCBodyScan.mount(el, {
     data,          // { v:1, scans:[…], unit:'lb'|'kg', sex:'male'|'female'|'' }
     onChange(d),   // called with the new data after every change: save it
     intro,         // true: show "Where to find your report"
   });
   view.setData(d) · view.data() · view.note(html, kind) (the note under "Your scans")

   A scan: { id, date:'YYYY-MM-DD', device, source, addedAt,
             metrics:{ weight, bodyFatPct, … }, regions:{ rightArm:{ lean, fat, fatPct, … } } }
   Masses are stored in kg; `unit` only sets how they're shown. */
(function () {
  'use strict';
  var P = window.CCScanParse, LB = P.LB;
  var PDFJS = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/';
  var TESS = 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';

  var DEF = {};
  P.METRICS.forEach(function (m) { DEF[m.key] = m; });
  // Change in this direction is good news (1 up, -1 down, 0 neither).
  var GOOD = { weight: 0, bodyFatPct: -1, fatMass: -1, leanMass: 1, fatFreeMass: 1, smm: 1, tbw: 0, protein: 1, minerals: 1, bmc: 1,
    vatMass: -1, visceralLevel: -1, bmi: 0, bmr: 1, bmd: 1, tScore: 1, zScore: 1, agRatio: -1, almi: 1, ffmi: 1, ecwTbw: -1, inbodyScore: 1 };
  var REGION_LABEL = { rightArm: 'Right arm', leftArm: 'Left arm', trunk: 'Trunk', rightLeg: 'Right leg', leftLeg: 'Left leg',
    arms: 'Arms', legs: 'Legs', android: 'Android (belly)', gynoid: 'Gynoid (hips)', total: 'Total' };
  var EDIT_REGIONS = ['rightArm', 'leftArm', 'trunk', 'rightLeg', 'leftLeg', 'arms', 'legs', 'android', 'gynoid'];

  // ─── Formatting ───────────────────────────────────────────────────────
  function blank() { return { v: 1, scans: [], unit: 'lb', sex: '' }; }
  function normal(d) {
    d = d && typeof d === 'object' ? d : {};
    return { v: 1, scans: Array.isArray(d.scans) ? d.scans : [], unit: d.unit === 'kg' ? 'kg' : 'lb', sex: d.sex === 'male' || d.sex === 'female' ? d.sex : '' };
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function mount(root, opts) {
  opts = opts || {};
  var $ = function (q) { return root.querySelector(q); };
  var state = normal(opts.data);
  var latest = function () { var l = sorted(); return l.length ? l[l.length - 1].id : null; };
  var ui = { sel: null, trend: 'bodyFatPct', map: 'lean', editOpen: false, raw: '' };
  function save() { if (opts.onChange) opts.onChange(JSON.parse(JSON.stringify(state))); }
  function sorted() { return state.scans.slice().sort(function (a, b) { return (a.date || '').localeCompare(b.date || '') || a.addedAt - b.addedAt; }); }
  function current() { return state.scans.filter(function (s) { return s.id === ui.sel; })[0] || null; }
  function previous(scan) { var list = sorted(), i = list.indexOf(scan); return i > 0 ? list[i - 1] : null; }
  ui.sel = latest();

  function massOut(kg) { return state.unit === 'lb' ? kg * LB : kg; }
  function massIn(v) { return state.unit === 'lb' ? v / LB : v; }
  var DECIMALS = { bmd: 3, ecwTbw: 3, agRatio: 2, vatMass: 2, bmr: 0, visceralLevel: 0, inbodyScore: 0 };
  function decimals(key) { return DECIMALS[key] != null ? DECIMALS[key] : 1; }
  function unitOf(key) {
    var d = DEF[key]; if (!d) return '';
    if (d.kind === 'mass') return state.unit;
    if (d.kind === 'pct') return '%';
    return { bmr: 'kcal', bmd: 'g/cm²', almi: 'kg/m²', ffmi: 'kg/m²', bmi: '' }[key] || '';
  }
  function shown(key, v) { if (v == null || isNaN(v)) return null; return DEF[key] && DEF[key].kind === 'mass' ? massOut(v) : v; }
  function fmt(key, v, withUnit) {
    var s = shown(key, v); if (s == null) return '—';
    var str = s.toLocaleString(undefined, { minimumFractionDigits: decimals(key), maximumFractionDigits: decimals(key) });
    var u = unitOf(key);
    return withUnit === false || !u ? str : u === '%' ? str + '%' : str + ' ' + u;
  }
  function fmtMass(kg) { return kg == null ? '—' : massOut(kg).toFixed(1) + ' ' + state.unit; }
  function niceDate(iso) {
    if (!iso) return 'No date';
    var d = new Date(iso + 'T12:00:00');
    return isNaN(d) ? iso : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  }

  // ─── Reading files ────────────────────────────────────────────────────
  function loadScript(src, ready) {
    return new Promise(function (res, rej) {
      if (ready()) return res();
      var s = document.createElement('script');
      s.src = src; s.onload = function () { ready() ? res() : rej(new Error('reader missing')); };
      s.onerror = function () { rej(new Error('Couldn’t load the reader. Check your connection and try again.')); };
      document.head.appendChild(s);
    });
  }
  function pdfLib() {
    return loadScript(PDFJS + 'pdf.min.js', function () { return !!window.pdfjsLib; }).then(function () {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.js';
      return window.pdfjsLib;
    });
  }
  // OCR an image (a canvas or a file). Small pictures are blown up first:
  // Tesseract misses decimal points in small print. Words come back with
  // their positions, so the page is rebuilt column by column like a PDF.
  function ocr(image, label) {
    return loadScript(TESS, function () { return !!window.Tesseract; }).then(function () {
      return toCanvas(image);
    }).then(function (canvas) {
      return window.Tesseract.recognize(canvas, 'eng', {
        logger: function (m) { if (m.status === 'recognizing text') msg((label || 'Reading the image') + '… ' + Math.round(m.progress * 100) + '%'); }
      });
    }).then(function (r) {
      var words = (r.data.words || []).map(function (w) {
        return { s: w.text, x: w.bbox.x0, y: w.bbox.y0, w: w.bbox.x1 - w.bbox.x0, h: w.bbox.y1 - w.bbox.y0 };
      });
      return words.length ? P.pageText(words) : (r.data.text || '');
    });
  }
  function toCanvas(image) {
    var load = image instanceof HTMLCanvasElement ? Promise.resolve(image) : new Promise(function (ok, fail) {
      var url = URL.createObjectURL(image), img = new Image();
      img.onload = function () { URL.revokeObjectURL(url); ok(img); };
      img.onerror = function () { URL.revokeObjectURL(url); fail(new Error('Couldn’t open that image.')); };
      img.src = url;
    });
    return load.then(function (img) {
      var w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
      var k = Math.min(3, Math.max(1, 3000 / Math.max(w, 1)));
      if (k <= 1.05 && img instanceof HTMLCanvasElement) return img;
      var c = document.createElement('canvas');
      c.width = Math.round(w * k); c.height = Math.round(h * k);
      var g = c.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
      g.imageSmoothingQuality = 'high';
      g.drawImage(img, 0, 0, c.width, c.height);
      return c;
    });
  }
  // A PDF's text, rebuilt line by line from where each piece sits on the page.
  function pdfText(buf) {
    return pdfLib().then(function (lib) { return lib.getDocument({ data: buf }).promise; }).then(function (doc) {
      var pages = [], chain = Promise.resolve();
      for (var n = 1; n <= Math.min(doc.numPages, 12); n++) (function (n) {
        chain = chain.then(function () { return doc.getPage(n); }).then(function (page) {
          return page.getTextContent().then(function (tc) {
            // Each piece of text with its box (y from the top), so two-column
            // sheets like InBody's are read one column at a time.
            var vp = page.getViewport({ scale: 1 });
            var items = tc.items.map(function (it) {
              var h = Math.abs(it.transform[3]) || Math.abs(it.height) || 8;
              return { s: it.str, x: it.transform[4], y: vp.height - it.transform[5] - h, w: it.width, h: h };
            });
            pages.push({ page: page, text: P.pageText(items) });
          });
        });
      })(n);
      return chain.then(function () {
        var text = pages.map(function (p) { return p.text; }).join('\n');
        if (text.replace(/\s/g, '').length > 80) return text;
        // A scanned PDF has no text: read the page pictures instead.
        var out = [], c2 = Promise.resolve();
        pages.slice(0, 4).forEach(function (p, i) {
          c2 = c2.then(function () {
            var vp = p.page.getViewport({ scale: 3 });
            var c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
            return p.page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise.then(function () {
              return ocr(c, 'Reading page ' + (i + 1));
            }).then(function (t) { out.push(t); });
          });
        });
        return c2.then(function () { return out.join('\n'); });
      });
    });
  }
  function htmlText(html) {
    var doc = new DOMParser().parseFromString(html, 'text/html');
    doc.querySelectorAll('script,style,noscript').forEach(function (n) { n.remove(); });
    doc.querySelectorAll('br,p,div,tr,li,h1,h2,h3,h4,td,th').forEach(function (n) { n.insertAdjacentText(/^(TD|TH)$/.test(n.tagName) ? 'beforeend' : 'afterend', /^(TD|TH)$/.test(n.tagName) ? ' ' : '\n'); });
    return doc.body ? doc.body.textContent : '';
  }
  function readBlob(blob, name) {
    var type = (blob.type || '').toLowerCase();
    name = name || '';
    if (type === 'application/pdf' || /\.pdf$/i.test(name)) { msg('Reading the PDF…'); return blob.arrayBuffer().then(pdfText); }
    if (/^image\//.test(type) || /\.(png|jpe?g|webp|gif|bmp)$/i.test(name)) { msg('Reading the image…'); return ocr(blob); }
    if (/html/.test(type)) return blob.text().then(htmlText);
    if (/^text\//.test(type) || /\.(txt|csv)$/i.test(name)) return blob.text();
    return Promise.reject(new Error('That file type isn’t supported. Upload a PDF, PNG or JPG.'));
  }
  // Share links that point at a viewer page → the file itself.
  function directUrl(u) {
    var m = u.match(/drive\.google\.com\/(?:file\/d\/|open\?id=)([\w-]+)/);
    if (m) return 'https://drive.google.com/uc?export=download&id=' + m[1];
    if (/dropbox\.com\//.test(u)) return u.replace(/[?&]dl=0/, '').replace(/\?$/, '') + (u.indexOf('?') > -1 ? '&' : '?') + 'raw=1';
    return u;
  }
  function readLink(url) {
    msg('Opening the link…');
    return fetch(directUrl(url)).then(function (r) {
      if (!r.ok) throw new Error('That link answered with an error (' + r.status + '). Check it opens in your browser.');
      return r.blob();
    }, function () {
      throw new Error('That site won’t let other sites read its files (most scan portals need you signed in). Download the PDF or take a screenshot, then drop it in above.');
    }).then(function (b) {
      var name = url.split('?')[0].split('/').pop();
      return readBlob(b, name);
    });
  }

  function addFromText(text, source) {
    ui.raw = text;
    var r = P.parse(text);
    if (!r.found) {
      msg('Couldn’t find any body-scan numbers in that ' + (source.kind || 'file') + '. If it’s a photo, try a sharper, straight-on one — or enter the numbers by hand.', 'error');
      return;
    }
    var scan = { id: 's' + Date.now().toString(36), date: r.date || new Date().toISOString().slice(0, 10), device: r.device, source: source.name || '', metrics: r.metrics, regions: r.regions, addedAt: Date.now() };
    if (r.sex && !state.sex) state.sex = r.sex;
    state.scans.push(scan);
    ui.sel = scan.id; ui.editOpen = true;
    save(); render();
    msg('Found ' + r.found + ' values from your ' + esc(r.device) + ' scan' + (r.date ? ' on ' + niceDate(r.date) : '') + '. Check them under “Check the numbers” and fix anything that’s off.', 'ok');
    var v = $('#bsView'); if (v) v.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function handle(promise, source) {
    $('#bsBusy').hidden = false;
    promise.then(function (text) { addFromText(text || '', source); })
      .catch(function (e) { msg(esc(e.message || 'Couldn’t read that.'), 'error'); })
      .then(function () { $('#bsBusy').hidden = true; });
  }
  function msg(html, kind) {
    var el = $('#bsMsg'); if (!el) return;
    el.innerHTML = html;
    el.className = 'bs-msg' + (kind ? ' is-' + kind : '');
  }

  // ─── Charts ───────────────────────────────────────────────────────────
  function tiles(scan) {
    var prev = previous(scan), m = scan.metrics;
    var keys = ['weight', 'bodyFatPct', m.leanMass != null ? 'leanMass' : 'smm', 'fatMass',
      m.vatMass != null ? 'vatMass' : 'visceralLevel', m.bmd != null ? 'bmd' : m.smm != null && m.leanMass != null ? 'smm' : 'bmr']
      .filter(function (k, i, a) { return m[k] != null && a.indexOf(k) === i; });
    if (keys.length < 4) ['bmi', 'bmr', 'tbw', 'ffmi'].forEach(function (k) { if (m[k] != null && keys.indexOf(k) < 0 && keys.length < 6) keys.push(k); });
    if (!keys.length) return '';
    return '<div class="bs-tiles">' + keys.map(function (k) {
      var sub = '';
      if (prev && prev.metrics[k] != null) {
        var d = shown(k, m[k]) - shown(k, prev.metrics[k]);
        var good = GOOD[k] ? (d * GOOD[k] > 0 ? 'bs-up' : d * GOOD[k] < 0 ? 'bs-down' : '') : '';
        sub = '<span class="' + good + '">' + (d > 0 ? '+' : d < 0 ? '−' : '±') + Math.abs(d).toFixed(decimals(k)) + (unitOf(k) === '%' ? ' pts' : unitOf(k) ? ' ' + unitOf(k) : '') + '</span> since ' + niceDate(prev.date);
      }
      return '<div class="bs-tile"><p class="bs-tile-label">' + esc(DEF[k].label) + '</p><p class="bs-tile-value">' + fmt(k, m[k]) + '</p>' + (sub ? '<p class="bs-tile-sub">' + sub + '</p>' : '') + '</div>';
    }).join('') + '</div>';
  }

  function bar(parts, total) {
    var sum = parts.reduce(function (a, p) { return a + p.v; }, 0);
    total = Math.max(total || 0, sum);
    if (!total) return '';
    return '<div class="bs-bar">' + parts.map(function (p) {
      var w = p.v / total * 100;
      return '<span style="width:' + w.toFixed(2) + '%;background:' + p.color + '" title="' + esc(p.label + ': ' + fmtMass(p.v)) + '">' + (w > 9 ? Math.round(w) + '%' : '') + '</span>';
    }).join('') + '</div><div class="bs-legend">' + parts.map(function (p) {
      return '<span><i style="background:' + p.color + '"></i>' + esc(p.label) + ' <b>' + fmtMass(p.v) + '</b> · ' + (p.v / total * 100).toFixed(1) + '%</span>';
    }).join('') + '</div>';
  }
  function composition(scan) {
    var m = scan.metrics, out = '';
    var W = m.weight;
    if (m.fatMass != null && (m.leanMass != null || W)) {
      var parts = [{ label: 'Fat', v: m.fatMass, color: '#f02348' }];
      if (m.leanMass != null) parts.push({ label: 'Lean', v: m.leanMass, color: '#2a9df0' });
      if (m.bmc != null) parts.push({ label: 'Bone', v: m.bmc, color: '#ffbd59' });
      var rest = W ? W - parts.reduce(function (a, p) { return a + p.v; }, 0) : 0;
      if (m.leanMass == null && W) parts.push({ label: 'Everything else (muscle, water, bone, organs)', v: Math.max(0, rest), color: '#2a9df0' });
      else if (rest > W * 0.02) parts.push({ label: 'Other', v: rest, color: 'rgba(7,31,53,.18)' });
      out += '<h4 class="bs-h4">What you weigh is made of</h4>' + bar(parts, W);
    }
    if (m.tbw != null && m.protein != null && m.minerals != null && m.fatMass != null) {
      out += '<h4 class="bs-h4">InBody breakdown</h4>' + bar([
        { label: 'Water', v: m.tbw, color: '#7cc6f5' }, { label: 'Protein', v: m.protein, color: '#77d770' },
        { label: 'Minerals', v: m.minerals, color: '#ffbd59' }, { label: 'Fat', v: m.fatMass, color: '#f02348' }], W);
    }
    return out ? '<section class="bs-card"><h3 class="bs-h3">Composition</h3>' + out + '</section>' : '';
  }

  var RANGES = {
    male: { min: 0, max: 40, bands: [[2, 'Essential', '#aa70d7'], [6, 'Athletic', '#2a9df0'], [14, 'Fit', '#77d770'], [18, 'Average', '#ffbd59'], [25, 'High', '#f02348']] },
    female: { min: 5, max: 50, bands: [[10, 'Essential', '#aa70d7'], [14, 'Athletic', '#2a9df0'], [21, 'Fit', '#77d770'], [25, 'Average', '#ffbd59'], [32, 'High', '#f02348']] }
  };
  function fatGauge(scan) {
    var pct = scan.metrics.bodyFatPct;
    if (pct == null) return '';
    var head = '<section class="bs-card"><h3 class="bs-h3">Body fat ' + pct.toFixed(1) + '%</h3>';
    if (!state.sex) return head + '<p class="bs-sub">Pick <b>Male</b> or <b>Female</b> on the right to see where this sits.</p></section>';
    var R = RANGES[state.sex], span = R.max - R.min;
    var pos = function (v) { return Math.max(0, Math.min(100, (v - R.min) / span * 100)); };
    var band = R.bands.filter(function (b) { return pct >= b[0]; }).pop() || R.bands[0];
    var segs = R.bands.map(function (b, i) {
      var from = i === 0 ? R.min : b[0], to = R.bands[i + 1] ? R.bands[i + 1][0] : R.max;
      return '<span style="left:' + pos(from) + '%;width:' + (pos(to) - pos(from)) + '%;background:' + b[2] + '"><em>' + b[1] + '</em></span>';
    }).join('');
    return head + '<p class="bs-sub">That’s in the <b>' + band[1].toLowerCase() + '</b> range for ' + (state.sex === 'male' ? 'men' : 'women') + ' (American Council on Exercise ranges).</p>'
      + '<div class="bs-gauge">' + segs + '<i class="bs-gauge-mark" style="left:' + pos(pct) + '%"><b>' + pct.toFixed(1) + '%</b></i></div>'
      + '<div class="bs-gauge-ticks">' + R.bands.map(function (b) { return '<span style="left:' + pos(b[0]) + '%">' + b[0] + '%</span>'; }).join('') + '</div></section>';
  }

  function regionVal(r, mode) {
    if (!r) return null;
    if (mode === 'fatPct') return r.fatPct != null ? r.fatPct : r.fat != null && r.lean != null ? r.fat / (r.fat + r.lean + (r.bmc || 0)) * 100 : null;
    return r[mode] != null ? r[mode] : null;
  }
  function bodyMap(scan) {
    var R = scan.regions || {};
    var limb = { rightArm: R.rightArm || null, leftArm: R.leftArm || null, rightLeg: R.rightLeg || null, leftLeg: R.leftLeg || null, trunk: R.trunk || null };
    var shared = {};
    if (!limb.rightArm && !limb.leftArm && R.arms) { limb.rightArm = limb.leftArm = R.arms; shared.arm = 1; }
    if (!limb.rightLeg && !limb.leftLeg && R.legs) { limb.rightLeg = limb.leftLeg = R.legs; shared.leg = 1; }
    var modes = [['lean', 'Lean'], ['fat', 'Fat'], ['fatPct', 'Fat %']].filter(function (md) {
      return Object.keys(limb).some(function (k) { return regionVal(limb[k], md[0]) != null; });
    });
    if (!modes.length) return '';
    if (!modes.some(function (md) { return md[0] === ui.map; })) ui.map = modes[0][0];
    var mode = ui.map;
    var val = function (k) { return regionVal(limb[k], mode); };
    var label = function (k) { var v = val(k); return v == null ? '—' : mode === 'fatPct' ? v.toFixed(1) + '%' : fmtMass(v); };
    var color = mode === 'lean' ? '42,157,240' : '240,35,72';
    function fill(k, group) {
      var v = val(k); if (v == null) return 'rgba(7,31,53,.07)';
      var max = Math.max.apply(null, group.map(val).filter(function (x) { return x != null; }));
      var a = mode === 'fatPct' ? 0.2 + Math.min(1, v / 45) * 0.7 : 0.3 + (max ? v / max : 1) * 0.6;
      return 'rgba(' + color + ',' + a.toFixed(2) + ')';
    }
    var arms = ['rightArm', 'leftArm'], legs = ['rightLeg', 'leftLeg'];
    var svg = '<svg class="bs-body" viewBox="0 0 320 400" role="img" aria-label="Body map">'
      + '<circle cx="160" cy="40" r="25" fill="rgba(7,31,53,.1)"/>'
      + '<rect x="118" y="74" width="84" height="140" rx="22" fill="' + fill('trunk', ['trunk']) + '"/>'
      + '<rect x="80" y="80" width="32" height="128" rx="15" fill="' + fill('rightArm', arms) + '"/>'
      + '<rect x="208" y="80" width="32" height="128" rx="15" fill="' + fill('leftArm', arms) + '"/>'
      + '<rect x="122" y="220" width="36" height="160" rx="17" fill="' + fill('rightLeg', legs) + '"/>'
      + '<rect x="162" y="220" width="36" height="160" rx="17" fill="' + fill('leftLeg', legs) + '"/>'
      + '<text class="bs-body-val" x="160" y="146" text-anchor="middle">' + esc(label('trunk')) + '</text>'
      + '<text class="bs-body-cap" x="160" y="164" text-anchor="middle">Trunk</text>'
      + (shared.arm
        ? '<text class="bs-body-val" x="44" y="140" text-anchor="middle">' + esc(label('rightArm')) + '</text><text class="bs-body-cap" x="44" y="158" text-anchor="middle">Both arms</text>'
        : '<text class="bs-body-val" x="44" y="140" text-anchor="middle">' + esc(label('rightArm')) + '</text><text class="bs-body-cap" x="44" y="158" text-anchor="middle">Right arm</text>'
          + '<text class="bs-body-val" x="276" y="140" text-anchor="middle">' + esc(label('leftArm')) + '</text><text class="bs-body-cap" x="276" y="158" text-anchor="middle">Left arm</text>')
      + (shared.leg
        ? '<text class="bs-body-val" x="70" y="300" text-anchor="middle">' + esc(label('rightLeg')) + '</text><text class="bs-body-cap" x="70" y="318" text-anchor="middle">Both legs</text>'
        : '<text class="bs-body-val" x="70" y="300" text-anchor="middle">' + esc(label('rightLeg')) + '</text><text class="bs-body-cap" x="70" y="318" text-anchor="middle">Right leg</text>'
          + '<text class="bs-body-val" x="250" y="300" text-anchor="middle">' + esc(label('leftLeg')) + '</text><text class="bs-body-cap" x="250" y="318" text-anchor="middle">Left leg</text>')
      + '</svg>';
    // Left/right balance
    var notes = [];
    [['rightArm', 'leftArm', 'arm'], ['rightLeg', 'leftLeg', 'leg']].forEach(function (p) {
      if (shared[p[2]]) return;
      var a = regionVal(limb[p[0]], 'lean'), b = regionVal(limb[p[1]], 'lean');
      if (a == null || b == null || !a || !b) return;
      var diff = Math.abs(a - b) / Math.max(a, b) * 100;
      if (diff < 3) notes.push('Your ' + p[2] + 's are balanced (within ' + diff.toFixed(1) + '%).');
      else notes.push('Your ' + (a > b ? 'right' : 'left') + ' ' + p[2] + ' has ' + diff.toFixed(1) + '% more lean mass than your ' + (a > b ? 'left' : 'right') + '.');
    });
    var extra = '';
    if (R.android && R.gynoid && regionVal(R.android, 'fatPct') != null && regionVal(R.gynoid, 'fatPct') != null) {
      extra = '<p class="bs-sub">Belly (android) fat ' + regionVal(R.android, 'fatPct').toFixed(1) + '% · hips (gynoid) fat ' + regionVal(R.gynoid, 'fatPct').toFixed(1) + '%.</p>';
    }
    return '<section class="bs-card" id="bsMap"><div class="bs-card-head"><h3 class="bs-h3">Body map</h3>'
      + (modes.length > 1 ? '<div class="bs-seg" id="bsMapSeg">' + modes.map(function (md) { return '<button type="button" data-map="' + md[0] + '" class="bs-seg-btn' + (md[0] === mode ? ' is-active' : '') + '">' + md[1] + '</button>'; }).join('') + '</div>' : '')
      + '</div><p class="bs-sub">As if you’re facing the screen: your right side is on the left.</p>' + svg
      + (notes.length ? '<ul class="bs-notes">' + notes.map(function (n) { return '<li>' + esc(n) + '</li>'; }).join('') + '</ul>' : '') + extra + '</section>';
  }

  function trend() {
    var list = sorted();
    if (list.length < 2) return '';
    var keys = P.METRICS.map(function (m) { return m.key; }).filter(function (k) {
      return list.filter(function (s) { return s.metrics[k] != null; }).length >= 2;
    });
    if (!keys.length) return '';
    if (keys.indexOf(ui.trend) < 0) ui.trend = keys.indexOf('weight') >= 0 ? 'weight' : keys[0];
    var k = ui.trend;
    var pts = list.filter(function (s) { return s.metrics[k] != null && s.date; }).map(function (s) {
      return { t: new Date(s.date + 'T12:00:00').getTime(), v: shown(k, s.metrics[k]), s: s };
    });
    var W = 720, H = 260, L = 54, Rr = 20, T = 20, B = 36;
    var t0 = pts[0].t, t1 = pts[pts.length - 1].t; if (t1 === t0) t1 = t0 + 864e5;
    var vs = pts.map(function (p) { return p.v; });
    var lo = Math.min.apply(null, vs), hi = Math.max.apply(null, vs), padV = (hi - lo) * 0.25 || Math.abs(hi) * 0.05 || 1;
    lo -= padV; hi += padV;
    var x = function (t) { return L + (t - t0) / (t1 - t0) * (W - L - Rr); };
    var y = function (v) { return T + (1 - (v - lo) / (hi - lo)) * (H - T - B); };
    var grid = '';
    for (var g = 0; g <= 4; g++) {
      var gv = lo + (hi - lo) * g / 4;
      grid += '<line class="bs-grid" x1="' + L + '" x2="' + (W - Rr) + '" y1="' + y(gv) + '" y2="' + y(gv) + '"/><text class="bs-axis" x="' + (L - 8) + '" y="' + (y(gv) + 4) + '" text-anchor="end">' + gv.toFixed(decimals(k) > 1 ? 2 : 1) + '</text>';
    }
    var path = pts.map(function (p, i) { return (i ? 'L' : 'M') + x(p.t).toFixed(1) + ',' + y(p.v).toFixed(1); }).join('');
    var dots = pts.map(function (p) {
      return '<circle class="bs-dot' + (p.s.id === ui.sel ? ' is-sel' : '') + '" cx="' + x(p.t) + '" cy="' + y(p.v) + '" r="5" data-scan="' + p.s.id + '"><title>' + esc(niceDate(p.s.date) + ' · ' + fmt(k, p.s.metrics[k])) + '</title></circle>'
        + '<text class="bs-pt" x="' + x(p.t) + '" y="' + (y(p.v) - 11) + '" text-anchor="middle">' + fmt(k, p.s.metrics[k], false) + '</text>'
        + '<text class="bs-axis" x="' + x(p.t) + '" y="' + (H - 12) + '" text-anchor="middle">' + esc(niceDate(p.s.date).replace(/, \d{4}$/, '')) + '</text>';
    }).join('');
    var first = pts[0], last = pts[pts.length - 1], d = last.v - first.v;
    var good = GOOD[k] ? (d * GOOD[k] > 0 ? 'bs-up' : d * GOOD[k] < 0 ? 'bs-down' : '') : '';
    return '<section class="bs-card" id="bsTrend"><div class="bs-card-head"><h3 class="bs-h3">Over time</h3>'
      + '<select class="bs-select" id="bsTrendKey" aria-label="Value to chart">' + keys.map(function (kk) { return '<option value="' + kk + '"' + (kk === k ? ' selected' : '') + '>' + esc(DEF[kk].label) + '</option>'; }).join('') + '</select></div>'
      + '<p class="bs-sub">' + esc(DEF[k].label) + ' went from <b>' + fmt(k, first.s.metrics[k]) + '</b> to <b>' + fmt(k, last.s.metrics[k]) + '</b> (<span class="' + good + '">' + (d >= 0 ? '+' : '−') + Math.abs(d).toFixed(decimals(k)) + (unitOf(k) === '%' ? ' pts' : unitOf(k) ? ' ' + unitOf(k) : '') + '</span>) over ' + pts.length + ' scans.</p>'
      + '<svg class="bs-chart" viewBox="0 0 ' + W + ' ' + H + '">' + grid + '<path class="bs-line" d="' + path + '"/>' + dots + '</svg></section>';
  }

  function otherValues(scan) {
    var used = { weight: 1, bodyFatPct: 1 };
    var keys = P.METRICS.map(function (m) { return m.key; }).filter(function (k) { return scan.metrics[k] != null && !used[k]; });
    if (!keys.length) return '';
    var prev = previous(scan);
    return '<section class="bs-card"><h3 class="bs-h3">Every value</h3><div class="bs-table-wrap"><table class="bs-table"><thead><tr><th>Value</th><th>This scan</th>' + (prev ? '<th>' + esc(niceDate(prev.date)) + '</th><th>Change</th>' : '') + '</tr></thead><tbody>'
      + ['weight', 'bodyFatPct'].concat(keys).filter(function (k) { return scan.metrics[k] != null; }).map(function (k) {
        var row = '<tr><td>' + esc(DEF[k].label) + '</td><td><b>' + fmt(k, scan.metrics[k]) + '</b></td>';
        if (prev) {
          var pv = prev.metrics[k];
          var d = pv != null ? shown(k, scan.metrics[k]) - shown(k, pv) : null;
          var good = d != null && GOOD[k] ? (d * GOOD[k] > 0 ? 'bs-up' : d * GOOD[k] < 0 ? 'bs-down' : '') : '';
          row += '<td>' + fmt(k, pv) + '</td><td class="' + good + '">' + (d == null ? '—' : (d >= 0 ? '+' : '−') + Math.abs(d).toFixed(decimals(k))) + '</td>';
        }
        return row + '</tr>';
      }).join('') + '</tbody></table></div></section>';
  }

  function editor(scan) {
    var m = scan.metrics, R = scan.regions || {};
    var inp = function (k) {
      var v = shown(k, m[k]);
      return '<label class="bs-field"><span>' + esc(DEF[k].label) + (unitOf(k) ? ' <small>' + esc(unitOf(k)) + '</small>' : '') + '</span><input type="number" step="any" data-metric="' + k + '" value="' + (v == null ? '' : +v.toFixed(decimals(k) + 1)) + '" /></label>';
    };
    var regs = EDIT_REGIONS.filter(function (k) { return R[k] || ['rightArm', 'leftArm', 'trunk', 'rightLeg', 'leftLeg'].indexOf(k) >= 0; });
    var rv = function (k, f) { var v = R[k] && R[k][f]; return v == null ? '' : f === 'fatPct' ? +v.toFixed(1) : +massOut(v).toFixed(2); };
    return '<details class="bs-card bs-edit" id="bsEdit"' + (ui.editOpen ? ' open' : '') + '><summary><h3 class="bs-h3">Check the numbers</h3><span class="bs-sub">Reading reports isn’t perfect. Fix or fill in anything here.</span></summary>'
      + '<div class="bs-edit-top"><label class="bs-field"><span>Scan date</span><input type="date" id="bsEdDate" value="' + esc(scan.date || '') + '" /></label>'
      + '<label class="bs-field"><span>Scan type</span><input type="text" id="bsEdDevice" value="' + esc(scan.device || '') + '" /></label></div>'
      + '<div class="bs-edit-grid">' + P.METRICS.map(function (d) { return inp(d.key); }).join('') + '</div>'
      + '<h4 class="bs-h4">By body part <small>(' + esc(state.unit) + ')</small></h4><div class="bs-table-wrap"><table class="bs-table bs-table--edit"><thead><tr><th>Region</th><th>Lean</th><th>Fat</th><th>Fat %</th></tr></thead><tbody>'
      + regs.map(function (k) { return '<tr><td>' + esc(REGION_LABEL[k]) + '</td>' + ['lean', 'fat', 'fatPct'].map(function (f) { return '<td><input type="number" step="any" data-region="' + k + '" data-field="' + f + '" value="' + rv(k, f) + '" /></td>'; }).join('') + '</tr>'; }).join('')
      + '</tbody></table></div><div class="bs-edit-actions"><button type="button" class="bs-btn bs-btn--primary" id="bsEdSave">Save changes</button><span class="bs-saved" id="bsEdSaved"></span></div>'
      + (ui.raw && scan.addedAt > Date.now() - 36e5 ? '<details class="bs-raw"><summary>See the text we read</summary><pre>' + esc(ui.raw.slice(0, 20000)) + '</pre></details>' : '')
      + '</details>';
  }

  function scanList() {
    var list = sorted();
    $('#bsScans').innerHTML = list.length ? list.slice().reverse().map(function (s) {
      return '<div class="bs-scan' + (s.id === ui.sel ? ' is-active' : '') + '"><button type="button" class="bs-scan-pick" data-scan="' + s.id + '"><b>' + esc(niceDate(s.date)) + '</b><span>' + esc(s.device || 'Body scan') + (s.metrics.bodyFatPct != null ? ' · ' + s.metrics.bodyFatPct.toFixed(1) + '% fat' : '') + '</span></button>'
        + '<button type="button" class="bs-scan-del" data-del="' + s.id + '" aria-label="Remove this scan" title="Remove">×</button></div>';
    }).join('') : '<p class="bs-side-note">No scans yet. Add one, and your next scan shows the change.</p>';
  }

  function render() {
    scanList();
    $('#bsUnit').querySelectorAll('button').forEach(function (b) { b.classList.toggle('is-active', b.dataset.unit === state.unit); });
    $('#bsSex').querySelectorAll('button').forEach(function (b) { b.classList.toggle('is-active', b.dataset.sex === state.sex); });
    var scan = current(), view = $('#bsView');
    if (!scan) {
      view.innerHTML = '<section class="bs-card bs-empty"><h3 class="bs-h3">Your results show up here</h3><p class="bs-sub">Upload an InBody, BodySpec or other DEXA report above to see it laid out: body fat, lean and fat mass, a body map and your change over time.</p></section>';
      return;
    }
    view.innerHTML = '<div class="bs-result-head"><div><p class="bs-kicker">' + esc(scan.device || 'Body scan') + '</p><h2 class="bs-h2">' + esc(niceDate(scan.date)) + '</h2></div>'
      + (scan.source ? '<p class="bs-source">From ' + esc(scan.source) + '</p>' : '') + '</div>'
      + tiles(scan)
      + '<div class="bs-two">' + composition(scan) + fatGauge(scan) + '</div>'
      + '<div class="bs-two">' + bodyMap(scan) + trend() + '</div>'
      + otherValues(scan)
      + editor(scan);
  }

  // ─── Events ───────────────────────────────────────────────────────────
  function readEditor(scan) {
    var view = $('#bsView');
    var d = $('#bsEdDate').value; if (d) scan.date = d;
    scan.device = $('#bsEdDevice').value.trim() || scan.device;
    view.querySelectorAll('input[data-metric]').forEach(function (i) {
      var k = i.dataset.metric, v = i.value === '' ? null : parseFloat(i.value);
      if (v == null || isNaN(v)) delete scan.metrics[k];
      else scan.metrics[k] = DEF[k].kind === 'mass' ? massIn(v) : v;
    });
    scan.regions = scan.regions || {};
    view.querySelectorAll('input[data-region]').forEach(function (i) {
      var k = i.dataset.region, f = i.dataset.field, v = i.value === '' ? null : parseFloat(i.value);
      var r = scan.regions[k] || {};
      if (v == null || isNaN(v)) delete r[f]; else r[f] = f === 'fatPct' ? v : massIn(v);
      if (Object.keys(r).length) scan.regions[k] = r; else delete scan.regions[k];
    });
  }

  function init() {
    root.classList.add('bs-root');
    root.innerHTML = '<div class="bs-shell"><section class="bs-card">'
      + '<h2 class="bs-card-title">Add a scan</h2><p class="bs-card-sub">A PDF works best. A screenshot or photo of the report works too.</p>'
      + '<label class="bs-drop" id="bsDrop"><b>Drop your report here</b><small>PDF, PNG or JPG · or paste a screenshot</small><span class="bs-drop-btn">Choose file</span>'
      + '<input type="file" id="bsFile" accept=".pdf,application/pdf,image/*" hidden /></label>'
      + '<form class="bs-link" id="bsLinkForm"><input type="url" id="bsLink" placeholder="Or paste a link to the PDF or image" aria-label="Link to your scan report" /><button type="submit" class="bs-btn">Read link</button></form>'
      + '<p class="bs-msg" id="bsMsg" role="status"></p><p class="bs-busy" id="bsBusy" hidden><span></span>Working on it…</p>'
      + '<button type="button" class="bs-text-btn" id="bsManual">No file? Enter the numbers by hand</button>'
      + (opts.intro ? '<h3 class="bs-card-title" style="font-size:17px;margin-top:26px;">Where to find your report</h3><ol class="bs-steps">'
        + '<li><span><b>InBody</b>: ask the gym for the PDF, or in the <b>InBody app</b> open a result and tap share / export.</span></li>'
        + '<li><span><b>BodySpec</b>: sign in at bodyspec.com, open your scan and tap <b>Download PDF</b>.</span></li>'
        + '<li><span><b>Other DEXA</b>: the clinic’s results PDF, or a clear photo of the printout.</span></li></ol>' : '')
      + '</section><aside class="bs-aside"><section class="bs-card"><div id="bsAsideTop"></div>'
      + '<p class="bs-side-kicker">Show in</p><div class="bs-seg" id="bsUnit"><button type="button" class="bs-seg-btn" data-unit="lb">Pounds</button><button type="button" class="bs-seg-btn" data-unit="kg">Kilograms</button></div>'
      + '<p class="bs-side-kicker" style="margin-top:18px;">Body fat ranges for</p><div class="bs-seg" id="bsSex"><button type="button" class="bs-seg-btn" data-sex="male">Male</button><button type="button" class="bs-seg-btn" data-sex="female">Female</button></div>'
      + '</section><section class="bs-card"><p class="bs-side-kicker">Your scans</p><div class="bs-scans" id="bsScans"></div><p class="bs-side-note" id="bsNote"></p></section></aside></div>'
      + '<div class="bs-view" id="bsView"></div>';
    var drop = $('#bsDrop'), file = $('#bsFile');
    file.addEventListener('change', function (e) { var f = e.target.files && e.target.files[0]; e.target.value = ''; if (f) handle(readBlob(f, f.name), { name: f.name, kind: 'file' }); });
    ['dragenter', 'dragover'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add('is-over'); }); });
    ['dragleave', 'drop'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove('is-over'); }); });
    drop.addEventListener('drop', function (e) { var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]; if (f) handle(readBlob(f, f.name), { name: f.name, kind: 'file' }); });
    // Paste a screenshot straight in.
    document.addEventListener('paste', function (e) {
      if (/^(INPUT|TEXTAREA)$/.test((document.activeElement || {}).tagName || '')) return;
      var items = (e.clipboardData && e.clipboardData.items) || [];
      for (var i = 0; i < items.length; i++) if (/^image\//.test(items[i].type)) { var f = items[i].getAsFile(); handle(readBlob(f, 'screenshot.png'), { name: 'a pasted screenshot', kind: 'image' }); return; }
    });
    $('#bsLinkForm').addEventListener('submit', function (e) {
      e.preventDefault();
      var u = $('#bsLink').value.trim();
      if (!/^https?:\/\//i.test(u)) { msg('Paste a full link starting with https://', 'error'); return; }
      handle(readLink(u), { name: u.replace(/^https?:\/\//, '').slice(0, 60), kind: 'link' });
    });
    $('#bsManual').addEventListener('click', function () {
      var scan = { id: 's' + Date.now().toString(36), date: new Date().toISOString().slice(0, 10), device: 'Body scan', source: '', metrics: {}, regions: {}, addedAt: Date.now() };
      state.scans.push(scan); ui.sel = scan.id; ui.editOpen = true; ui.raw = ''; save(); render();
      msg('Fill in what your report shows under “Check the numbers”, then save.', 'ok');
      var ed = $('#bsEdit'); if (ed) ed.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    $('#bsUnit').addEventListener('click', function (e) { var b = e.target.closest('button'); if (!b) return; state.unit = b.dataset.unit; save(); render(); });
    $('#bsSex').addEventListener('click', function (e) { var b = e.target.closest('button'); if (!b) return; state.sex = state.sex === b.dataset.sex ? '' : b.dataset.sex; save(); render(); });
    $('#bsScans').addEventListener('click', function (e) {
      var pick = e.target.closest('[data-scan]'), del = e.target.closest('[data-del]');
      if (del) {
        if (!confirm('Remove this scan?')) return;
        state.scans = state.scans.filter(function (s) { return s.id !== del.dataset.del; });
        if (ui.sel === del.dataset.del) ui.sel = latest();
        save(); render(); return;
      }
      if (pick) { ui.sel = pick.dataset.scan; ui.editOpen = false; render(); }
    });
    var view = $('#bsView');
    view.addEventListener('click', function (e) {
      var mb = e.target.closest('[data-map]'); if (mb) { ui.map = mb.dataset.map; render(); return; }
      var dot = e.target.closest('circle[data-scan]'); if (dot) { ui.sel = dot.getAttribute('data-scan'); render(); return; }
      if (e.target.closest('#bsEdSave')) {
        var scan = current(); if (!scan) return;
        readEditor(scan); ui.editOpen = true; save(); render();
        var s = $('#bsEdSaved'); if (s) { s.textContent = 'Saved'; setTimeout(function () { s.textContent = ''; }, 2000); }
      }
    });
    view.addEventListener('change', function (e) { if (e.target.id === 'bsTrendKey') { ui.trend = e.target.value; render(); } });
    view.addEventListener('toggle', function (e) { if (e.target.id === 'bsEdit') ui.editOpen = e.target.open; }, true);
    render();
  }
  init();
  return {
    setData: function (d) { state = normal(d); if (!current()) ui.sel = latest(); render(); },
    data: function () { return JSON.parse(JSON.stringify(state)); },
    note: function (html, kind) { var el = $('#bsNote'); el.innerHTML = html || ''; el.className = 'bs-side-note' + (kind ? ' is-' + kind : ''); },
    el: function (q) { return $(q); }
  };
  }

  window.CCBodyScan = { mount: mount, blank: blank, normal: normal };
})();
