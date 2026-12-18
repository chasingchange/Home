/* Body Scan Reader: turns the text of an InBody, BodySpec or other DEXA
   report into numbers. No DOM here, so it also runs under Node (see
   scripts/test-body-scan-parse.js).

   CCScanParse.parse(text) → {
     device:  'InBody' | 'BodySpec' | 'DEXA' | 'Body scan',
     date:    'YYYY-MM-DD' or '',
     sex:     'male' | 'female' | '',
     metrics: { weight, bodyFatPct, fatMass, … }   masses in kg
     regions: { rightArm: { fat, lean, bmc, total, fatPct }, … }  masses in kg
     found:   number of values read
   }

   How it reads: report text comes out of PDFs and OCR in a jumble, so it
   doesn't rely on layout. For each value it looks for a label ("Body Fat
   Mass", "PBF", "Lean Tissue"…) and takes the first number after it that
   makes sense for that value (a body-fat % of 240 is skipped). The number
   scales printed under InBody's bar graphs (55 70 85 100 …) are dropped.
   Region rows (Arms, Legs, Trunk, R Arm…) are read by their sums: fat +
   lean (+ bone) = total, whatever order the columns are in. */
(function (root) {
  'use strict';

  var LB = 2.20462;

  // key → how to find it. kind: mass (kg), pct, num. min/max: sane range
  // (masses in kg). not: text just before the label that rules it out.
  var METRICS = [
    { key: 'weight', label: 'Weight', kind: 'mass', min: 25, max: 320,
      re: /\b(?:body\s*)?weight\b(?!\s*(?:control|loss|gain|goal))|\btotal (?:body )?mass\b/i,
      not: /target|ideal|goal|standard|control|fat\s*$|lean\s*$/i },
    { key: 'bodyFatPct', label: 'Body fat', kind: 'pct', min: 2, max: 70,
      re: /percent body fat|\bPBF\b|body fat\s*(?:%|percent(?:age)?)|total body fat(?!\s*mass)|\bfat\s*%|%\s*fat\b|\bbody fat\b(?!\s*mass)/i,
      not: /visceral|android|gynoid|arm|leg|trunk|segment/i },
    { key: 'fatMass', label: 'Fat mass', kind: 'mass', min: 1, max: 200,
      re: /body fat mass|\bfat mass\b|fat tissue|\btotal fat\b(?!\s*%)/i,
      not: /visceral|vat|android|gynoid|arm|leg|trunk|index|segment/i },
    { key: 'leanMass', label: 'Lean mass', kind: 'mass', min: 15, max: 160,
      re: /lean body mass|\blean mass\b|lean tissue|\bLBM\b|lean\s*\+\s*bmc/i,
      not: /visceral|android|gynoid|arm|leg|trunk|index|segment|appendicular|dry\s*$/i },
    { key: 'fatFreeMass', label: 'Fat-free mass', kind: 'mass', min: 15, max: 170,
      re: /fat[\s-]*free mass(?!\s*index)|\bFFM\b(?!I)/i },
    { key: 'smm', label: 'Skeletal muscle', kind: 'mass', min: 8, max: 90,
      re: /skeletal muscle mass|\bSMM\b/i },
    { key: 'tbw', label: 'Body water', kind: 'mass', min: 10, max: 110,
      re: /total body water|\bTBW\b(?!\s*\/|\s*ratio)/i, not: /ecw|icw/i },
    { key: 'protein', label: 'Protein', kind: 'mass', min: 2, max: 35, re: /\bprotein\b/i },
    { key: 'minerals', label: 'Minerals', kind: 'mass', min: 0.8, max: 10, re: /\bminerals?\b(?!\s*(?:content|density))/i, not: /bone/i },
    { key: 'bmc', label: 'Bone mass', kind: 'mass', min: 0.8, max: 7,
      re: /bone mineral content|\bBMC\b|\bbone mass\b/i, not: /lean\s*\+?\s*$/i },
    { key: 'vatMass', label: 'Visceral fat', kind: 'mass', min: 0.01, max: 10,
      re: /visceral (?:adipose tissue|fat)(?: mass)?(?!\s*(?:level|area|volume))|\bVAT\b(?: mass)?(?!\s*(?:volume|area))/i },
    { key: 'visceralLevel', label: 'Visceral fat level', kind: 'num', min: 1, max: 30, re: /visceral fat level/i },
    { key: 'bmi', label: 'BMI', kind: 'num', min: 10, max: 70, re: /\bBMI\b|body mass index/i },
    { key: 'bmr', label: 'Metabolic rate', kind: 'num', min: 700, max: 4500,
      re: /basal metabolic rate|resting metabolic rate|\bBMR\b|\bRMR\b/i },
    { key: 'bmd', label: 'Bone density', kind: 'num', min: 0.4, max: 2.2,
      re: /bone mineral density|\bBMD\b|bone density/i },
    { key: 'tScore', label: 'T-score', kind: 'num', min: -6, max: 6, neg: true, re: /\bT[\s-]*score\b/i },
    { key: 'zScore', label: 'Z-score', kind: 'num', min: -6, max: 6, neg: true, re: /\bZ[\s-]*score\b/i },
    { key: 'agRatio', label: 'A/G ratio', kind: 'num', min: 0.3, max: 2.5, re: /\bA\s*\/\s*G\b(?: ratio)?|android\s*\/\s*gynoid(?: ratio)?/i },
    { key: 'almi', label: 'ALMI', kind: 'num', min: 3, max: 16, re: /\bALMI\b|appendicular lean mass index/i },
    { key: 'ffmi', label: 'FFMI', kind: 'num', min: 10, max: 35, re: /\bFFMI\b|fat[\s-]*free mass index/i },
    { key: 'ecwTbw', label: 'ECW/TBW', kind: 'num', min: 0.3, max: 0.45, re: /\bECW\s*\/\s*TBW\b/i },
    { key: 'inbodyScore', label: 'InBody score', kind: 'num', min: 20, max: 120, re: /inbody score/i }
  ];

  var REGIONS = [
    { key: 'rightArm', re: /^(?:right\s*arm|r\.?\s*arm|arm\s*\(?r(?:ight)?\)?)\b/i },
    { key: 'leftArm', re: /^(?:left\s*arm|l\.?\s*arm|arm\s*\(?l(?:eft)?\)?)\b/i },
    { key: 'rightLeg', re: /^(?:right\s*leg|r\.?\s*leg|leg\s*\(?r(?:ight)?\)?)\b/i },
    { key: 'leftLeg', re: /^(?:left\s*leg|l\.?\s*leg|leg\s*\(?l(?:eft)?\)?)\b/i },
    { key: 'arms', re: /^arms\b/i },
    { key: 'legs', re: /^legs\b/i },
    { key: 'trunk', re: /^trunk\b/i },
    { key: 'android', re: /^android\b(?!\s*\/)/i },
    { key: 'gynoid', re: /^gynoid\b/i },
    { key: 'total', re: /^(?:total|whole body)\b/i }
  ];

  var NUM_RE = /(-?)(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)/g;

  // Numbers in a piece of text: [{ v, at, neg }]
  function numbers(s) {
    var out = [], m;
    NUM_RE.lastIndex = 0;
    while ((m = NUM_RE.exec(s))) {
      var v = parseFloat(m[2].replace(/,/g, ''));
      var before = s.charAt(m.index - 1);
      // "-1.2" is negative only when the minus isn't joining two numbers ("120-140").
      var neg = m[1] === '-' && !/[\d.]/.test(s.charAt(m.index - 1));
      // "(85.1 ~ 104.1)" is a normal range, not a reading; "(1.8 lb)" is a reading.
      var rangeStart = before === '(' && /^[\d.,]+\s*(?:~|-|to\b)\s*\d/.test(s.slice(m.index));
      out.push({ v: neg ? -v : v, raw: v, at: m.index, neg: neg, inRange: rangeStart || before === '~' || /~\s*$/.test(s.slice(0, m.index)) });
    }
    return out;
  }

  // Drop runs of 4+ evenly spaced rising numbers (the scale under a bar graph).
  function dropScales(nums) {
    var drop = {};
    for (var i = 0; i + 3 < nums.length; i++) {
      var step = nums[i + 1].raw - nums[i].raw;
      if (step <= 0) continue;
      var j = i + 1;
      while (j + 1 < nums.length && Math.abs(nums[j + 1].raw - nums[j].raw - step) < 1e-6) j++;
      if (j - i >= 3) { for (var k = i; k <= j; k++) drop[k] = 1; i = j; }
    }
    return nums.filter(function (_, k) { return !drop[k]; });
  }

  function detectUnit(text) {
    var lb = (text.match(/\blbs?\b|\bpounds?\b/gi) || []).length;
    var kg = (text.match(/\bkgs?\b|\bkilograms?\b/gi) || []).length;
    return kg > lb ? 'kg' : 'lb';
  }

  function detectDevice(text) {
    if (/bodyspec/i.test(text)) return 'BodySpec';
    if (/inbody/i.test(text)) return 'InBody';
    if (/\bDE?XA\b|hologic|lunar|\biDXA\b|horizon|dual[\s-]energy/i.test(text)) return 'DEXA';
    if (/styku|evolt|tanita|seca/i.test(text)) return (text.match(/styku|evolt|tanita|seca/i)[0]).replace(/^./, function (c) { return c.toUpperCase(); });
    return 'Body scan';
  }

  var MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function mkDate(y, m, d) {
    y = +y; m = +m; d = +d;
    if (y < 100) y += 2000;
    if (m > 12 && d <= 12) { var t = m; m = d; d = t; }
    if (y < 1995 || y > new Date().getFullYear() + 1 || m < 1 || m > 12 || d < 1 || d > 31) return '';
    return y + '-' + pad(m) + '-' + pad(d);
  }
  function datesIn(line) {
    var out = [], m;
    var re1 = /\b(\d{4})[.\-\/](\d{1,2})[.\-\/](\d{1,2})\b/g;
    while ((m = re1.exec(line))) out.push(mkDate(m[1], m[2], m[3]));
    var re2 = /\b(\d{1,2})[.\-\/](\d{1,2})[.\-\/](\d{4}|\d{2})\b/g;
    while ((m = re2.exec(line))) out.push(mkDate(m[3], m[1], m[2]));
    var re3 = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/gi;
    while ((m = re3.exec(line))) out.push(mkDate(m[3], MONTHS[m[1].toLowerCase()], m[2]));
    var re4 = /\b(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?,?\s+(\d{4})\b/gi;
    while ((m = re4.exec(line))) out.push(mkDate(m[3], MONTHS[m[2].toLowerCase()], m[1]));
    return out.filter(Boolean);
  }
  function detectDate(lines) {
    var preferred = [], all = [], labelAbove = false;
    lines.forEach(function (l) {
      // A header row ("ID  Height  Age  Test Date / Time") with the values on the row below.
      var wasLabel = labelAbove;
      labelAbove = /test date|scan date|exam date/i.test(l) && !datesIn(l).length;
      if (/printed|report generated/i.test(l)) return;
      // Leave out a birth date on the same line as the scan date.
      l = l.replace(/(?:date of birth|birth\s*date|\bDOB\b|\bborn\b)\s*[:\-]?\s*(?:[a-z]{3,9}\.?\s+\d{1,2},?\s+\d{4}|\d{1,4}[.\-\/]\d{1,2}[.\-\/]\d{1,4}|\d{1,2}\s+[a-z]{3,9}\.?\s+\d{4})/gi, ' ');
      var ds = datesIn(l);
      all = all.concat(ds);
      if (wasLabel || /test date|scan date|date of scan|measured|exam date|acquired|scan:|date\s*[:/]|test\s*time/i.test(l)) preferred = preferred.concat(ds);
    });
    if (preferred.length) return preferred[0];
    return all.sort().pop() || '';
  }

  function detectSex(text) {
    var m = text.match(/\b(?:sex|gender)\s*[:\-]?\s*(male|female|m|f)\b/i);
    if (m) return /^f/i.test(m[1]) ? 'female' : 'male';
    return '';
  }

  // First sensible number after the label on this line (or the start of the next).
  function valueAfter(lines, i, end, def, unit) {
    var tries = [lines[i].slice(end, end + 90)];
    var next = lines[i + 1];
    if (next && /^\s*[-\d(]/.test(next)) tries.push(next.slice(0, 60));
    for (var t = 0; t < tries.length; t++) {
      var rest = tries[t];
      // Stop at the next label-ish word run so "Weight 70 Fat 20" reads 70 for weight.
      var nums = dropScales(numbers(rest));
      for (var k = 0; k < nums.length; k++) {
        var n = nums[k];
        if (n.inRange) continue;
        var v = def.neg ? n.v : n.raw;
        var after = rest.slice(n.at, n.at + 24);
        var unitHere = /^[\d.,]+\s*(kg|lbs?|g)\b/i.exec(after);
        if (def.kind === 'mass') {
          var u = unitHere ? unitHere[1].toLowerCase() : unit;
          if (u === 'g' || (v > 1000 && def.max < 1000)) v = v / 1000;
          else if (u.indexOf('lb') === 0) v = v / LB;
        }
        if (v >= def.min && v <= def.max) return v;
      }
    }
    return null;
  }

  // A region row's numbers → { fat, lean, bmc, total, fatPct } by their sums.
  function solveRegion(nums, unit) {
    var vals = nums.map(function (n) { return n.raw; });
    var grams = vals.some(function (v) { return v > 300; });
    var conv = function (v) { return grams ? v / 1000 : unit === 'lb' ? v / LB : v; };
    var n = vals.length, best = null;
    function err(sum, total) { var e = Math.abs(sum - total); return e <= Math.max(0.16, total * 0.006) ? e / total : -1; }
    function pctFor(fat, total, skip) {
      for (var p = 0; p < n; p++) {
        if (skip.indexOf(p) >= 0) continue;
        if (vals[p] > 0 && vals[p] < 80 && Math.abs(vals[p] - fat / total * 100) < 1.2) return p;
      }
      return -1;
    }
    function consider(c) {
      // A matching fat % column wins; then the closest sum.
      var score = (c.pct >= 0 ? 0 : 1) + c.e;
      if (!best || score < best.score) { c.score = score; best = c; }
    }
    var a, b, c, t, e, p;
    // fat + lean + bone = total
    for (a = 0; a < n; a++) for (b = 0; b < n; b++) for (c = 0; c < n; c++) for (t = 0; t < n; t++) {
      if (new Set([a, b, c, t]).size < 4 || vals[c] <= 0 || !(vals[c] < vals[a] && vals[c] < vals[b])) continue;
      if ((e = err(vals[a] + vals[b] + vals[c], vals[t])) < 0) continue;
      p = pctFor(vals[a], vals[t], [a, b, c, t]);
      if (p >= 0 || vals[a] < vals[b]) consider({ fat: a, lean: b, bmc: c, total: t, pct: p, e: e });
    }
    // fat + lean = total (only with a fat % to tell fat from lean)
    if (!best || best.pct < 0) for (a = 0; a < n; a++) for (b = 0; b < n; b++) for (t = 0; t < n; t++) {
      if (new Set([a, b, t]).size < 3 || vals[a] <= 0 || vals[b] <= 0) continue;
      if ((e = err(vals[a] + vals[b], vals[t])) < 0) continue;
      p = pctFor(vals[a], vals[t], [a, b, t]);
      if (p >= 0) consider({ fat: a, lean: b, total: t, pct: p, e: e });
    }
    if (!best) return null;
    var out = { fat: conv(vals[best.fat]), lean: conv(vals[best.lean]), total: conv(vals[best.total]) };
    if (best.bmc != null) out.bmc = conv(vals[best.bmc]);
    out.fatPct = best.pct >= 0 ? vals[best.pct] : out.fat / out.total * 100;
    return out;
  }

  // ─── Page layout → text ───────────────────────────────────────────────
  // items: [{ s, x, y, w, h }] — the pieces of text on one page (from pdf.js
  // or OCR words), x/y the top-left corner with y growing down the page.
  // Rebuilds the page line by line. A two-column page (an InBody sheet has
  // its "Segmental Fat", "Visceral Fat Level"… column down the right) is
  // read one column after the other, so the two columns' lines don't get
  // glued together.
  function rowsOf(items) {
    var rows = [];
    items.slice().sort(function (a, b) { return a.y - b.y; }).forEach(function (it) {
      var mid = it.y + it.h / 2, row = null;
      for (var r = rows.length - 1; r >= 0 && r >= rows.length - 4; r--) {
        if (Math.abs(rows[r].mid - mid) < Math.max(2, Math.min(rows[r].h, it.h) * 0.45)) { row = rows[r]; break; }
      }
      if (!row) rows.push(row = { mid: mid, h: it.h, items: [] });
      row.items.push(it);
    });
    return rows.map(function (r) {
      return r.items.sort(function (a, b) { return a.x - b.x; }).map(function (i) { return i.s; }).join(' ');
    });
  }
  function findGutter(items) {
    var n = items.length;
    if (n < 30) return null;
    var minX = Infinity, maxX = -Infinity;
    items.forEach(function (it) { minX = Math.min(minX, it.x); maxX = Math.max(maxX, it.x + it.w); });
    var W = maxX - minX, best = null, run = null;
    function close() {
      if (!run) return;
      var g = (run.a + run.b) / 2;
      var left = items.filter(function (it) { return it.x + it.w <= g; });
      var right = items.filter(function (it) { return it.x >= g; });
      // How many of the right side's lines sit level with a left-side line?
      // A table's columns line up row for row; two page columns mostly don't.
      var lines = 0, level = 0;
      rowsOfY(right).forEach(function (y) {
        lines++;
        if (left.some(function (it) { return Math.abs(it.y + it.h / 2 - y.mid) < Math.max(1, Math.min(y.h, it.h) * 0.2); })) level++;
      });
      var score = level / Math.max(1, lines);
      // The widest clear band wins; the narrow gaps between a scale's numbers don't count.
      if (lines >= 6 && score < 0.6 && run.b - run.a >= W * 0.012 && (!best || run.b - run.a > best.w)) best = { g: g, score: score, w: run.b - run.a };
      run = null;
    }
    for (var x = minX + W * 0.3; x <= minX + W * 0.8; x += W / 300) {
      var cross = 0, L = 0, R = 0;
      for (var i = 0; i < n; i++) {
        var it = items[i];
        if (it.x + it.w <= x) L++; else if (it.x >= x) R++; else cross++;
      }
      if (cross <= Math.max(1, n * 0.006) && L >= n * 0.15 && R >= n * 0.12) {
        if (run) run.b = x; else run = { a: x, b: x };
      } else close();
    }
    close();
    return best && best.g;
  }
  function rowsOfY(items) {
    var rows = [];
    items.slice().sort(function (a, b) { return a.y - b.y; }).forEach(function (it) {
      var mid = it.y + it.h / 2;
      var row = rows.filter(function (r) { return Math.abs(r.mid - mid) < Math.min(r.h, it.h) * 0.45; })[0];
      if (!row) rows.push({ mid: mid, h: it.h });
    });
    return rows;
  }
  function pageText(items) {
    items = (items || []).filter(function (it) { return it && it.s && String(it.s).trim(); });
    var g = findGutter(items);
    if (g == null) return rowsOf(items).join('\n');
    var left = items.filter(function (it) { return it.x + it.w / 2 < g; });
    var right = items.filter(function (it) { return it.x + it.w / 2 >= g; });
    return rowsOf(left).join('\n') + '\n' + rowsOf(right).join('\n');
  }

  // ─── InBody result sheet ──────────────────────────────────────────────
  // An InBody sheet (570, 270, 770…) has a fixed layout: a Body Composition
  // table whose totals are sums (ICW + ECW = TBW, + Dry Lean Mass = LBM,
  // + Body Fat Mass = Weight), bar graphs whose values come after a printed
  // scale, Segmental Lean rows (lb then % of ideal), Segmental Fat rows
  // ("(1.8 lb) 131.1%"), "Level 7" under Visceral Fat Level, and a history
  // strip of older results. The generic label reading trips over all of
  // that, so this reads each section on its own and overrides it.
  var IB_SECTIONS = [
    ['comp', /^body composition analysis\b/i],
    ['musclefat', /^muscle[\s-]*fat analysis\b/i],
    ['obesity', /^obesity analysis\b/i],
    ['seglean', /^segmental lean analysis\b/i],
    ['ecw', /^ECW\s*\/\s*\S?TBW\s*analy\s*sis\b/i],
    ['history', /^body composition history\b/i],
    ['control', /^body fat\s*-\s*lean body mass control\b|^(?:weight|fat|muscle) control\b/i],
    ['segfat', /^segmental fat analysis\b/i],
    ['research', /^research parameters\b|^additional data\b/i],
    ['visceral', /^visceral fat level\s*$|^visceral fat (?:level|area)\s*(?:low|\d)/i],
    ['interp', /^results interpretation\b/i]
  ];
  function ibSections(lines) {
    var at = [];
    lines.forEach(function (l, i) {
      IB_SECTIONS.forEach(function (s) {
        if (s[1].test(l) && !at.some(function (a) { return a.key === s[0]; })) at.push({ key: s[0], i: i, len: (l.match(s[1]) || [''])[0].length });
      });
    });
    // Everything after "Results Interpretation" is help text, not numbers.
    var interp = at.filter(function (a) { return a.key === 'interp'; })[0];
    at = at.filter(function (a) { return !interp || a.key === 'interp' || a.i < interp.i; });
    at.sort(function (a, b) { return a.i - b.i; });
    var out = {};
    at.forEach(function (a, k) {
      var end = k + 1 < at.length ? at[k + 1].i : lines.length;
      var first = lines[a.i].slice(a.len);
      // "(lb)", "(kg)", "(%)" — and OCR's misreads of them, "(Ib)", "(5)", "(b)" — aren't readings.
      out[a.key] = [first].concat(lines.slice(a.i + 1, end)).join(' \n ').replace(/\(\s*(?:[a-z%®©]{1,4}|\d|[a-z]\d|\d[a-z])\s*\)/gi, ' ');
    });
    return out;
  }
  // Numbers in a stretch of text, minus a bar graph's printed scale.
  function readings(s, table) {
    var nums = numbers(s).filter(function (n) { return !n.inRange; });
    if (table) return dropScales(nums);
    // A scale is a run of 4+ rising numbers (BMI's 10 15 18.5 22 25 30… isn't evenly spaced).
    var run = 1;
    while (run < nums.length && nums[run].raw > nums[run - 1].raw) run++;
    if (run >= 4) {
      // …but a reading past the scale's end can continue the rise: keep it if
      // the last step is out of line with the scale's steps.
      var keepLast = false;
      if (run === nums.length && run >= 5) {
        var steps = [];
        for (var k = 1; k < run - 1; k++) steps.push(nums[k].raw - nums[k - 1].raw);
        var big = Math.max.apply(null, steps), lastStep = nums[run - 1].raw - nums[run - 2].raw;
        var tail = s.slice(nums[run - 1].at);
        keepLast = !/^[\d.,]+\s*%/.test(tail) && (lastStep > big * 1.2 || lastStep < Math.min.apply(null, steps) * 0.5);
      }
      nums = keepLast ? nums.slice(run - 1) : nums.slice(run);
    }
    return dropScales(nums);
  }
  // Split a section at its labels: { key: text after that label up to the next label }.
  function chunks(text, labels) {
    var hits = [];
    labels.forEach(function (lb) {
      var re = new RegExp(lb[1].source, 'gi'), m;
      while ((m = re.exec(text))) {
        if (lb[2] && lb[2].test(text.slice(Math.max(0, m.index - 20), m.index))) continue;
        hits.push({ key: lb[0], at: m.index, end: m.index + m[0].length });
        break;
      }
    });
    hits.sort(function (a, b) { return a.at - b.at; });
    var out = {};
    hits.forEach(function (h, k) {
      // A label that shows up twice in a row (SMM, then "Skeletal Muscle Mass") keeps one chunk.
      var next = hits.slice(k + 1).filter(function (x) { return x.key !== h.key; })[0];
      if (out[h.key] == null) out[h.key] = text.slice(h.end, next ? next.at : text.length);
    });
    return out;
  }
  function firstIn(nums, min, max) {
    for (var k = 0; k < nums.length; k++) if (nums[k].raw >= min && nums[k].raw <= max) return nums[k].raw;
    return null;
  }
  // Readings out of range that fit once a lost decimal point is put back (721 → 72.1).
  function tenths(nums, min, max) {
    return nums.map(function (n) {
      if ((n.raw < min || n.raw > max) && n.raw === Math.round(n.raw) && n.raw / 10 >= min && n.raw / 10 <= max) {
        return { v: n.v / 10, raw: n.raw / 10, at: n.at, neg: n.neg, inRange: n.inRange };
      }
      return n;
    });
  }
  var IB_REGIONS = [
    ['rightArm', /right\s*arm|\bR\.?\s*arm/], ['leftArm', /left\s*arm|\bL\.?\s*arm/], ['trunk', /trunk/],
    ['rightLeg', /right\s*leg|\bR\.?\s*leg/], ['leftLeg', /left\s*leg|\bL\.?\s*leg/]
  ];
  function readInBody(lines, unit, res) {
    var S = ibSections(lines), m = res.metrics, got = {};
    var toKg = function (v) { return unit === 'kg' ? v : v / LB; };
    var set = function (key, v) { if (v != null && !isNaN(v)) { m[key] = v; got[key] = 1; } };
    // A region value the general reader guessed but this pass couldn't confirm is left out.
    var drop = function (k, f) { var r = res.regions[k]; if (!r) return; delete r[f]; delete r.fatPct; if (!Object.keys(r).length) delete res.regions[k]; };

    // Body Composition table (in the sheet's own unit until the end).
    var comp = S.comp ? chunks(S.comp, [
      ['icw', /intracellular water/], ['ecw', /extracellular water/], ['dlm', /dry lean mass/],
      ['bfm', /body\s*(?:\S{1,2}\s+)?fat\s*mass/], ['protein', /\bprotein\b/], ['minerals', /\bminerals?\b/],
      ['tbw', /total body water/], ['lbm', /lean body mass|fat[\s-]*free mass/], ['wt', /\bweight\b/]
    ]) : {};
    // OCR often drops a decimal point (72.1 → 721): a whole number of 100+ may be a tenth of that.
    var variants = function (v) { return v == null ? [null] : v >= 100 && v === Math.round(v) ? [v, v / 10] : [v]; };
    var cv = {}, all = [];
    if (S.comp) readings(S.comp, true).forEach(function (n) { all = all.concat(variants(n.raw)); });
    Object.keys(comp).forEach(function (k) { cv[k] = firstIn(readings(comp[k], true), 2, 7000); });
    // The totals sit between the rows, so they may land under any label: find them by their sums.
    // The printed total wins over the sum (each row is rounded, so they can be 0.2 apart).
    var close = function (v) { return all.filter(function (x) { return Math.abs(x - v) <= 0.45; }).sort(function (x, y) { return Math.abs(x - v) - Math.abs(y - v); })[0]; };
    var has = function (v) { return close(v) != null; };
    var pick = function (v) { var hit = close(v); return hit != null ? hit : v; };
    if (cv.icw != null && cv.ecw != null) {
      // Try each reading as printed and with a lost decimal; keep the set whose sums match the printed totals.
      var best = null;
      variants(cv.icw).forEach(function (icw) { variants(cv.ecw).forEach(function (ecw) {
        variants(cv.dlm).forEach(function (dlm) { variants(cv.bfm).forEach(function (bfm) {
          var tbw = icw + ecw, ratio = ecw / tbw, score = 0;
          if (ratio < 0.3 || ratio > 0.45) return;
          if (has(tbw)) score += 2;
          if (dlm != null) { if (has(tbw + dlm)) score += 2; if (dlm > tbw * 0.6 || dlm < tbw * 0.2) score -= 3; }
          if (dlm != null && bfm != null && has(tbw + dlm + bfm)) score += 2;
          if (bfm != null && dlm != null && (bfm > (tbw + dlm) * 1.6 || bfm < (tbw + dlm) * 0.02)) score -= 3;
          if (!best || score > best.score) best = { score: score, icw: icw, ecw: ecw, dlm: dlm, bfm: bfm };
        }); });
      }); });
      if (best) {
        cv.icw = best.icw; cv.ecw = best.ecw; cv.dlm = best.dlm; cv.bfm = best.bfm;
        cv.tbw = pick(cv.icw + cv.ecw);
        if (cv.dlm != null) {
          cv.lbm = pick(cv.tbw + cv.dlm);
          if (cv.bfm != null) cv.wt = pick(cv.lbm + cv.bfm);
        }
      }
      // A row label OCR couldn't read: rebuild it from the printed totals.
      if (cv.tbw && (cv.lbm == null || cv.wt == null)) {
        var bigger = all.filter(function (x) { return x > cv.tbw * 1.12 && x < cv.tbw * 3; }).sort(function (x, y) { return y - x; });
        if (cv.wt == null && bigger.length) cv.wt = bigger[0];
        if (cv.lbm == null) {
          var lbm = bigger.filter(function (x) { return x < cv.wt && x < cv.tbw * 1.7; });
          if (cv.bfm != null) lbm = lbm.filter(function (x) { return Math.abs(x + cv.bfm - cv.wt) <= 0.45; });
          if (lbm.length) cv.lbm = lbm[0];
        }
        if (cv.lbm != null && cv.wt != null && cv.bfm == null) cv.bfm = Math.round((cv.wt - cv.lbm) * 10) / 10;
      }
    } else if (cv.tbw && cv.protein && cv.minerals && cv.bfm) {
      var w = cv.tbw + cv.protein + cv.minerals + cv.bfm;
      if (has(w) || !cv.wt) cv.wt = pick(w);
      cv.lbm = cv.lbm || cv.tbw + cv.protein + cv.minerals;
    }
    if (cv.tbw) set('tbw', toKg(cv.tbw));
    if (cv.protein) set('protein', toKg(cv.protein));
    if (cv.minerals) set('minerals', toKg(cv.minerals));
    if (cv.bfm) set('fatMass', toKg(cv.bfm));
    if (cv.lbm) set('leanMass', toKg(cv.lbm));
    if (cv.wt) set('weight', toKg(cv.wt));

    // Muscle-Fat bars: Weight, SMM, Body Fat Mass.
    if (S.musclefat) {
      var mf = chunks(S.musclefat, [['wt', /\bweight\b/], ['smm', /\bSMM\b|skeletal muscle mass/], ['bfm', /body fat mass/]]);
      var smm = mf.smm != null ? firstIn(tenths(readings(mf.smm), 15, 200), 15, 200) : null;
      // Skeletal muscle is roughly a third to two thirds of the body weight.
      if (smm != null && got.weight && (toKg(smm) < m.weight * 0.2 || toKg(smm) > m.weight * 0.7)) smm = null;
      if (smm != null) set('smm', toKg(smm));
      var wt = mf.wt != null ? firstIn(tenths(readings(mf.wt), 40, 700).filter(function (n) {
        // Weight is well above the muscle and fat it holds.
        return (smm == null || n.raw > smm * 1.4) && (!got.fatMass || toKg(n.raw) > m.fatMass * 1.15);
      }), 40, 700) : null;
      if (wt != null && !got.weight) set('weight', toKg(wt));
      var bfm = mf.bfm != null ? firstIn(readings(mf.bfm), 1, 400) : null;
      if (bfm != null && !got.fatMass) set('fatMass', toKg(bfm));
    }
    // Obesity bars: BMI, PBF.
    if (S.obesity) {
      var ob = chunks(S.obesity, [['bmi', /\bBMI\b|body mass index/], ['pbf', /\bPBF\b|percent body fat/]]);
      var bmi = ob.bmi != null ? firstIn(tenths(readings(ob.bmi), 10, 70), 10, 70) : null;
      if (bmi != null) set('bmi', bmi);
      var pbf = ob.pbf != null ? firstIn(tenths(readings(ob.pbf), 2, 70), 2, 70) : null;
      if (pbf != null) set('bodyFatPct', pbf);
    }
    // Height on the sheet ("5ft 10.0in" or "178.0cm") ties weight and BMI together.
    var head = lines.slice(0, 12).join(' '), hIn = null, hm;
    if ((hm = /(\d)\s*ft\.?\s*(\d{1,2}(?:\.\d+)?)\s*in/i.exec(head))) hIn = +hm[1] * 12 + +hm[2];
    else if ((hm = /\b(1\d{2}(?:\.\d+)?|2[0-2]\d(?:\.\d+)?)\s*cm\b/i.exec(head))) hIn = +hm[1] / 2.54;
    if (hIn && (hIn < 48 || hIn > 90)) hIn = null;
    if (hIn) {
      var hM = hIn * 0.0254;
      if (got.weight) {
        var bmiCalc = m.weight / (hM * hM);
        if (!got.bmi || Math.abs(m.bmi - bmiCalc) > 1) set('bmi', Math.round(bmiCalc * 10) / 10);
      } else if (got.bmi) set('weight', m.bmi * hM * hM);
    }
    if (got.weight && got.fatMass) {
      var calc = m.fatMass / m.weight * 100;
      if (!got.bodyFatPct || Math.abs(calc - m.bodyFatPct) > 1) set('bodyFatPct', calc);
    }
    // Segmental Lean: each region's first reading is lb (or kg), then % of ideal.
    if (S.seglean) {
      var sl = chunks(S.seglean, IB_REGIONS);
      IB_REGIONS.forEach(function (r) {
        if (sl[r[0]] == null) { drop(r[0], 'lean'); return; }
        // Each part's share of the lean body mass keeps a misread (its % of ideal, a lost decimal) out.
        var share = r[0] === 'trunk' ? [0.3, 0.56] : /Leg/.test(r[0]) ? [0.08, 0.25] : [0.02, 0.09];
        var lim = cv.lbm ? [cv.lbm * share[0], cv.lbm * share[1]] : r[0] === 'trunk' ? [8, 150] : /Leg/.test(r[0]) ? [3, 70] : [0.5, 30];
        if (!cv.lbm && unit === 'kg') lim = [lim[0] / LB, lim[1] / LB];
        var txt = sl[r[0]];
        // The sheet prints these with decimals; a whole number here is OCR that lost the point.
        var v = firstIn(readings(txt).filter(function (n) { return /^\d+[.,]\d/.test(txt.slice(n.at)); }), lim[0], lim[1]);
        if (v == null) { drop(r[0], 'lean'); return; }
        res.regions[r[0]] = res.regions[r[0]] || {};
        res.regions[r[0]].lean = toKg(v);
        delete res.regions[r[0]].fatPct;
      });
    }
    // Segmental Fat: "(1.8 lb) 131.1%" → 1.8 is the fat; the % is against a norm, not a fat %.
    if (S.segfat) {
      var sf = chunks(S.segfat, IB_REGIONS);
      IB_REGIONS.forEach(function (r) {
        var t = sf[r[0]];
        if (t == null) { drop(r[0], 'fat'); return; }
        // "(1.8 lb)"; OCR may read it "(1.810)" or "(1.8 Ib)": the sheet prints one decimal.
        var mm = /\(\s*(\d+)[.,](\d)\d*\s*[a-z0-9]{0,3}\s*\)?/i.exec(t) || /\(\s*(\d+)\s*(?:lbs?|kg)\s*\)/i.exec(t) || /^\W*(\d+)[.,](\d+)\s*(?:lbs?|kg)\b/i.exec(t);
        var v = mm ? +(mm[1] + (mm[2] != null ? '.' + mm[2] : '')) : null;
        if (v == null) { drop(r[0], 'fat'); return; }
        res.regions[r[0]] = res.regions[r[0]] || {};
        res.regions[r[0]].fat = toKg(v);
        delete res.regions[r[0]].fatPct;
      });
    }
    // ECW/TBW from its own bar (the history strip below repeats older ones).
    if (S.ecw) {
      // OCR can lose the "0." (0.368 → 368).
      var ecw = firstIn(readings(S.ecw).map(function (n) {
        return n.raw >= 300 && n.raw <= 450 && n.raw === Math.round(n.raw) ? { raw: n.raw / 1000 } : n;
      }), 0.3, 0.45);
      if (ecw != null) set('ecwTbw', ecw);
      else if (S.history) delete m.ecwTbw; // what the general reader found was an older one from the history strip
    }
    // Visceral Fat Level: "Level 7" (the "Low 10 High" scale is not it).
    var vtxt = (S.visceral || '') + ' \n ' + (S.research || '');
    var lv = /(?:^|[^a-z])level\s*[:\-]?\s*(\d{1,2})(?!\d|\s*high)/i.exec(vtxt.replace(/visceral fat level/gi, ' '));
    if (lv && +lv[1] >= 1 && +lv[1] <= 30) set('visceralLevel', +lv[1]);
    else if (m.visceralLevel === 10 && /low\s*10\s*high/i.test(vtxt)) delete m.visceralLevel;
  }

  function parse(text) {
    text = String(text || '').replace(/\r/g, '').replace(/[\u2013\u2014]/g, '-').replace(/\u00a0/g, ' ');
    var lines = text.split('\n').map(function (l) { return l.replace(/\s+/g, ' ').trim(); }).filter(Boolean);
    var unit = detectUnit(text);
    var res = { device: detectDevice(text), date: detectDate(lines), sex: detectSex(text), unit: unit, metrics: {}, regions: {}, found: 0 };

    // Regions first: their rows would otherwise feed labels like "Total".
    var section = '';
    var regionLines = {};
    lines.forEach(function (l, i) {
      if (/segmental lean/i.test(l)) section = 'lean';
      else if (/segmental fat/i.test(l)) section = 'fat';
      else if (/^(?:body composition|muscle[\s-]*fat|obesity|bone density|history|progress)/i.test(l)) section = '';
      REGIONS.forEach(function (r) {
        var m = r.re.exec(l);
        if (!m) return;
        var have = res.regions[r.key];
        if (have && !(section && have[section] == null && have.total == null)) return;
        var nums = numbers(l.slice(m[0].length)).filter(function (x) { return !x.inRange; });
        if (!nums.length) return;
        var solved = nums.length >= 3 ? solveRegion(nums, unit) : null;
        if (solved && !have) { res.regions[r.key] = solved; regionLines[i] = 1; return; }
        if (section && r.key !== 'total' && r.key !== 'android' && r.key !== 'gynoid') {
          var v = nums[0].raw;
          var unitHere = /^[\d.,]+\s*(kg|lbs?)\b/i.exec(l.slice(m[0].length + nums[0].at));
          var u = unitHere ? unitHere[1].toLowerCase() : unit;
          v = u.indexOf('lb') === 0 ? v / LB : v;
          if (v > 0.05 && v < 70) { res.regions[r.key] = have || {}; res.regions[r.key][section] = v; regionLines[i] = 1; }
          return;
        }
        // Android / gynoid rows on a DEXA often only give the fat %.
        if (!have && (r.key === 'android' || r.key === 'gynoid') && nums[0].raw > 2 && nums[0].raw < 75) res.regions[r.key] = { fatPct: nums[0].raw };
      });
    });
    METRICS.forEach(function (def) {
      for (var i = 0; i < lines.length; i++) {
        if (regionLines[i]) continue;
        var l = lines[i], re = new RegExp(def.re.source, 'gi'), m;
        while ((m = re.exec(l))) {
          var before = l.slice(Math.max(0, m.index - 22), m.index);
          if (def.not && (def.not.test(before) || def.not.test(m[0]))) continue;
          var v = valueAfter(lines, i, m.index + m[0].length, def, unit);
          if (v != null) { res.metrics[def.key] = v; return; }
        }
      }
    });

    if (res.device === 'InBody') readInBody(lines, unit, res);

    // A DEXA "Total" row is the most reliable source for the main numbers.
    var tot = res.regions.total;
    if (tot && tot.total) {
      if (!res.metrics.weight || Math.abs(res.metrics.weight - tot.total) / tot.total < 0.08) res.metrics.weight = tot.total;
      res.metrics.fatMass = tot.fat;
      res.metrics.leanMass = tot.lean;
      if (tot.bmc) res.metrics.bmc = tot.bmc;
      res.metrics.bodyFatPct = tot.fatPct;
    }
    var m = res.metrics;
    if (m.weight && m.bodyFatPct && !m.fatMass) m.fatMass = m.weight * m.bodyFatPct / 100;
    if (m.weight && m.fatMass && !m.bodyFatPct) m.bodyFatPct = m.fatMass / m.weight * 100;
    if (!m.leanMass && m.fatFreeMass) m.leanMass = m.fatFreeMass - (m.bmc || m.minerals || 0) * (m.bmc ? 1 : 0);
    if (!m.agRatio && res.regions.android && res.regions.gynoid && res.regions.android.fatPct && res.regions.gynoid.fatPct) {
      m.agRatio = res.regions.android.fatPct / res.regions.gynoid.fatPct;
    }
    // A fat % that disagrees badly with fat ÷ weight was probably a misread.
    if (m.weight && m.fatMass && m.bodyFatPct && Math.abs(m.fatMass / m.weight * 100 - m.bodyFatPct) > 6) m.bodyFatPct = m.fatMass / m.weight * 100;

    res.found = Object.keys(res.metrics).length + Object.keys(res.regions).length;
    return res;
  }

  root.CCScanParse = { parse: parse, pageText: pageText, METRICS: METRICS, LB: LB, numbers: numbers, dropScales: dropScales };
})(typeof window !== 'undefined' ? window : globalThis);
