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
      not: /visceral|android|gynoid|arm|leg|trunk|index|segment|appendicular/i },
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
      out.push({ v: neg ? -v : v, raw: v, at: m.index, neg: neg, inRange: before === '(' || before === '~' || /~\s*$/.test(s.slice(0, m.index)) });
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
    var preferred = [], all = [];
    lines.forEach(function (l) {
      if (/printed|report generated/i.test(l)) return;
      // Leave out a birth date on the same line as the scan date.
      l = l.replace(/(?:date of birth|birth\s*date|\bDOB\b|\bborn\b)\s*[:\-]?\s*(?:[a-z]{3,9}\.?\s+\d{1,2},?\s+\d{4}|\d{1,4}[.\-\/]\d{1,2}[.\-\/]\d{1,4}|\d{1,2}\s+[a-z]{3,9}\.?\s+\d{4})/gi, ' ');
      var ds = datesIn(l);
      all = all.concat(ds);
      if (/test date|scan date|date of scan|measured|exam date|acquired|scan:|date\s*[:/]|test\s*time/i.test(l)) preferred = preferred.concat(ds);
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

  root.CCScanParse = { parse: parse, METRICS: METRICS, LB: LB, numbers: numbers, dropScales: dropScales };
})(typeof window !== 'undefined' ? window : globalThis);
