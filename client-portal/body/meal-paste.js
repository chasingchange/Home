// "Paste a plan" on the Meal Plans tab (meal-plans.js): reads a pasted meal plan
// from a text, a note, an email or a spreadsheet. Rules only: nothing is sent anywhere.
//
//   CCMealPaste.parse(text) → { plans:[{ title, goal, targets, meals, notes }], foods, blank }
//     A plan is one day of eating, shaped as meal-plans.js saves it; text split
//     into days ("Monday", "Day 2", "Rest day") gives one plan per day.
//     title, goal and targets are null when the text doesn't say.
//   CCMealPaste.read(line) → { name, v:{ kcal, p, c, f }, any } for one food or meal
//     foods: how many were read. blank: how many of those have no numbers.
//
// Numbers beside foods are read by CCFoodLog.pairs (food-log/food-log.js).
(function(root){
  var KEYS = { k:'kcal', p:'p', c:'c', t:'f' };
  var MEAL = /^((?:(?:early|mid|late)[ -]?)?(?:morning|afternoon|evening|night|bedtime) (?:snack|meal)s?|mid[ -]?(?:morning|afternoon)|breakfast|brunch|lunch|dinner|supper|snacks?|desserts?|sweets?|pre[ -]?workout|post[ -]?workout|intra[ -]?workout|meal(?= ?#?\d))(?: (?:meal|snack))?(?: ?#?(\d{1,2})(?![\d.,]| ?(?:k?cal|g\b|oz|x\b|cups?|scoops?|eggs?|[a-z]{3})))?(?=\s*(?:$|[:(\[@|,–—-]|\d|~|option\b|at\b))/i;
  var WD = '(?:mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:days?)?';
  var DAY = new RegExp('^(?:' + WD + '(?:\\s*(?:[-–—&,/+]|and|to|thru|through)\\s*' + WD + ')*|day ?#?\\d{1,2}|week(?:day|end)s?|(?:training|rest|workout|lifting|lift|off|high|low|refeed|cardio|run)[ -]?(?:carb |calorie )?days?)(?:\\s*[:(–—-].{0,40})?:?$', 'i');
  var TOTAL = /^(?:(daily|day|days|day’s|day's|grand)\s+)?(?:meal |sub ?-?)?totals?\b/i;
  var TARGETS = /^(?:my |your |the |new )?(?:daily |day |calorie |macro |nutrition )*(?:targets?|goals?|macros|intake|calories|kcals?)\b/i;
  var NOTES = /^(?:notes?|tips?|instructions?|directions?|reminders?|guidelines?)\s*(?::|$)/i;

  // Words that hold a nutrient's name without giving its amount ("protein
  // powder", "low fat") get a look-alike letter, so they stay with the food.
  var HIDE = [[/\b(prote)(ins?)(?=\s+(?:powder|shakes?|bars?|pancakes?|waffles?|oats|oatmeal|ice cream|yogurt|pudding|coffee|chips?|cookies?|cereal|balls?|bites?|muffins?|smoothies?|pasta|bread|bagels?|wraps?|drinks?|milk|water|scoops?|blend|isolate|bowls?|box|pack|snacks?)\b)/ig, 'е'],
    [/\b((?:low|full|reduced|non|high|zero|less|extra|\d+%)[ -]?)(fat|carbs?|calories?|cal|protein|sugar|sodium)\b/ig, ''],
    [/\b()(fat|carb|calorie|sugar)(?=[ -]?(?:free|less|balance)\b)/ig, '']];
  var SWAP = { a:'а', e:'е', o:'о', c:'с', A:'А', E:'Е', O:'О', C:'С' }; // Cyrillic twins
  function hide(s){
    HIDE.forEach(function(h){ s = s.replace(h[0], function(m){ return m.replace(/[aeocAEOC]/g, function(x){ return SWAP[x]; }); }); });
    return s;
  }
  function show(s){ return s.replace(/[аеосАЕОС]/g, function(x){ return Object.keys(SWAP).filter(function(k){ return SWAP[k] === x; })[0]; }); }

  // "Chicken bowl – 540 kcal, 42P / 60C / 15F" → { name, v:{kcal,p,c,f}, any }
  function read(line){
    var s = hide(line)
      .replace(/(?:~|≈|\b(?:about|approx\.?|approximately|around|roughly)\s)\s*(?=\d)/ig, ' ')
      // "400–450 cal": the middle
      .replace(/(\d[\d,]*(?:\.\d+)?)\s*(?:[-–—]|to)\s*(\d[\d,]*(?:\.\d+)?)(?=\s*(?:k?cals?\b|calories\b|g?\s*(?:of\s+)?(?:protein|carb|fat)|g?\s*[PCF]\b))/ig, function(m, a, b){
        a = +a.replace(/,/g, ''); b = +b.replace(/,/g, ''); return b > a ? String(Math.round((a + b) / 2)) : m; })
      .replace(/(\d ?g) of (?=protein|carb|fat)/ig, '$1 ')
      // "540 kcal / 42g P": a divider, not "eaten / goal"
      .replace(/(k?cals?|calories|g|[PCF]|protein|carbs?|fats?)\s*\/\s*(?=(?:\d[\d.,]*\s*(?:g\b|[PCF]\b|protein|carb|fat)|[PCF]\b|protein|carb|fat))/ig, '$1, ');
    var r = root.CCFoodLog.pairs(s), v = {}, any = false;
    Object.keys(KEYS).forEach(function(k){ if (r.v[k] != null) { v[KEYS[k]] = Math.round(r.v[k] * 10) / 10; any = true; } });
    var name = any ? r.name : s;
    name = show(name).replace(/\s+/g, ' ').replace(/\(\s*\)|\[\s*\]/g, '').replace(/\s+([,)])/g, '$1').replace(/^[\s:;,|–—-]+|[\s:;,|=~(–—-]+$/g, '').trim();
    return { name: name, v: v, any: any };
  }
  function food(name, v){
    v = v || {};
    function n(k){ return v[k] == null ? null : v[k]; }
    return { name: name.slice(0, 200), kcal: n('kcal'), p: n('p'), c: n('c'), f: n('f') };
  }
  function isBlank(it){ return it.kcal == null && it.p == null && it.c == null && it.f == null; }
  function cap(s){ return s.charAt(0).toUpperCase() + s.slice(1); }

  // Commas and plus signs between foods, not the ones inside brackets or numbers.
  function split(s){
    var out = [], cur = '', depth = 0;
    for (var i = 0; i < s.length; i++) {
      var ch = s[i];
      if (/[(\[]/.test(ch)) depth++; else if (/[)\]]/.test(ch)) depth = Math.max(0, depth - 1);
      if (!depth && ((/[,;]/.test(ch) && !/^\d/.test(s.slice(i + 1))) || (ch === '+' && /\s/.test(s[i - 1] || '')))) { out.push(cur); cur = ''; }
      else cur += ch;
    }
    return out.concat(cur).map(function(x){ return x.trim().replace(/^(?:and|with|&)\s+/i, ''); }).filter(Boolean);
  }

  // Rows from a spreadsheet or a table: cells split by tabs or "|".
  function cells(line){
    if (line.indexOf('\t') >= 0) return line.split('\t').map(function(c){ return c.trim(); });
    if ((line.match(/\|/g) || []).length >= 2) return line.trim().replace(/^\||\|$/g, '').split('|').map(function(c){ return c.trim(); });
    return null;
  }
  var HEAD = { meal:/^meals?$|^meal (name|type)$|^time of day$/, name:/^(foods?|items?|name|food item|ingredients?|description|meal idea|recipe)$/, amt:/^(amounts?|qty|quantity|serving( size)?s?|portions?( size)?|weight)$/,
    kcal:/^(k?cals?|calories|energy)( kcal)?$/, p:/^(p|pro|proteins?)( g| grams)?$/, c:/^(c|carbs?|carbohydrates|net carbs)( g| grams)?$/, f:/^(f|fats?)( g| grams)?$/ };
  function header(cs){
    var ix = {}, hits = 0;
    cs.forEach(function(c, i){
      var n = clean(c).toLowerCase().replace(/[^a-z]+/g, ' ').trim();
      Object.keys(HEAD).forEach(function(k){ if (ix[k] == null && HEAD[k].test(n)) { ix[k] = i; if (k !== 'meal' && k !== 'amt') hits++; } });
    });
    if (hits < 2) return null;
    if (ix.name == null) { // "Breakfast | Calories | Protein": the first column holds the foods
      if (ix.meal != null) { ix.name = ix.meal; delete ix.meal; }
      else if ([ix.kcal, ix.p, ix.c, ix.f].indexOf(0) < 0) ix.name = 0;
      else return null;
    }
    return ix;
  }
  // Formatting marks, bullets, check boxes and list numbers off the front.
  function clean(line){
    return line.replace(/[\u200b\ufeff]/g, '').replace(/\u00a0/g, ' ').replace(/\*\*|__|`/g, '')
      .replace(/^\s*(?:#{1,6}\s+|>\s*)/, '').replace(/^\s*(?:[-*•·▪◦‣●○–—+]\s+|[•▪◦‣●○]\s*)+/, '').replace(/^\s*(?:\[[ x]?\]|[☐☑✅✔])\s*/i, '')
      .replace(/^\s*\d{1,2}[.)]\s+/, '').replace(/^[^\w(¼½¾~≈"'“‘]+(?=[a-z\d])/i, '').replace(/^\*|\*$/g, '').trim();
  }

  function parse(text){
    var lines = String(text || '').split(/\r?\n/), shared = plan(null), plans = [], cur = shared, meal = null, table = null, inNotes = false;
    var anyMeal = lines.some(function(l){ var cs = cells(l); return cs ? cs.some(function(c){ return MEAL.test(clean(c)); }) : MEAL.test(clean(l)); });

    function plan(title){ return { title: title, targets: null, meals: [], notes: [] }; }
    function here(){ if (cur === shared && !plans.length) { cur = plan(null); plans.push(cur); } return cur; }
    function startMeal(name){ meal = { name: name, options: [{ items: [] }], total: null }; here().meals.push(meal); }
    function option(){ var o = meal.options[meal.options.length - 1]; return o; }
    function nextOption(){ if (option().items.length) meal.options.push({ items: [] }); }
    function aim(v){ cur.targets = Object.assign(cur.targets || {}, v); }
    // One line of food, once headings are off it.
    function add(line){
      var alts = line.split(/\s+(?:OR|\/\/)\s+/);
      alts.forEach(function(part, i){
        if (i) nextOption();
        var r = read(part), items = option().items;
        if (!r.name) {
          if (!r.any) return;
          var blanks = items.filter(isBlank);
          if (blanks.length === 1 && blanks[0] === items[items.length - 1]) Object.assign(blanks[0], food(blanks[0].name, r.v));
          else if (!items.length || blanks.length > 1) option().total = r.v;
          return;
        }
        if (r.any) { items.push(food(r.name, r.v)); return; }
        if (r.name.length > 110) { cur.notes.push(r.name); return; }
        split(r.name).forEach(function(n){ items.push(food(cap(n))); });
      });
    }
    function heading(line){
      var m = line.match(MEAL);
      if (!m) return false;
      var name = m[1].trim(), rest = line.slice(m[0].length);
      name = /^meal$/i.test(name) ? 'Meal ' + m[2] : cap(name.toLowerCase()) + (m[2] ? ' ' + m[2] : '');
      name = name.replace(/^(Pre|Post|Intra)[ -]?workout/, '$1-workout');
      // A time after the name goes: plans have no place for one.
      rest = rest.replace(/^[\s:,(@–—-]*(?:at\s+)?(?:\d{1,2}(?::\d{2})?\s*[ap]\.?m\b\.?|\d{1,2}:\d{2})(?:\s*(?:-|–|—|to)\s*\d{1,2}(?::\d{2})?\s*(?:[ap]\.?m\b\.?)?)?\)?/i, '');
      var opt = rest.match(/^[\s:(–—-]*(?:option|choice|alternative)\s*#?(\w{1,2})\b\)?/i);
      if (opt) rest = rest.slice(opt[0].length);
      var same = opt && cur.meals.filter(function(x){ return x.name === name; })[0];
      if (same) { meal = same; nextOption(); } else startMeal(name);
      rest = rest.replace(/^[\s:|–—-]+/, '').replace(/^\(([^()]*)\)\s*[:–—-]?\s*/, '$1 ').trim();
      if (rest) add(rest);
      return true;
    }

    lines.forEach(function(raw){
      var cs = cells(raw);
      if (cs) {
        if (!cs.some(function(c){ return /[^\s:-]/.test(c); })) return; // |---|---|
        var h = header(cs);
        if (h) {
          table = h; inNotes = false;
          var first = clean(cs[h.name]);
          if (MEAL.test(first)) heading(first);
          return;
        }
        if (table) {
          var get = function(k){ return table[k] == null ? '' : clean(cs[table[k]] || ''); };
          var name = get('name'), mealCell = get('meal'), v = {};
          ['kcal','p','c','f'].forEach(function(k){ var x = parseFloat(get(k).replace(/,/g, '')); if (isFinite(x)) v[k] = Math.round(x * 10) / 10; });
          var got = Object.keys(v).length > 0;
          if (DAY.test(mealCell || name) && !got) { cur = plan((mealCell || name).replace(/:$/, '')); plans.push(cur); meal = null; return; }
          if (TOTAL.test(name) || TOTAL.test(mealCell)) return;
          if (mealCell && !(meal && meal.cell === mealCell)) { if (!heading(mealCell)) startMeal(mealCell); meal.cell = mealCell; }
          if (name && MEAL.test(name) && !mealCell) { heading(name); if (got) option().total = v; return; }
          if (!name) return;
          if (/^or$/i.test(name)) { if (meal) nextOption(); return; }
          if (!meal) startMeal('Meal');
          option().items.push(food((get('amt') && isNaN(get('amt')) ? name + ' (' + get('amt') + ')' : get('amt') ? get('amt') + ' × ' + name : name), v));
          return;
        }
        raw = cs.filter(Boolean).join(' ');
      }
      var line = clean(raw);
      if (!line) return;
      table = null;
      if (DAY.test(line)) { cur = plan(line.replace(/:$/, '')); plans.push(cur); meal = null; inNotes = false; return; }
      if (NOTES.test(line)) { inNotes = true; line = line.replace(NOTES, '').trim(); if (line) cur.notes.push(line); return; }
      if (heading(line)) { inNotes = false; return; }
      if (inNotes) { cur.notes.push(line); return; }

      var tot = line.match(TOTAL);
      if (tot) {
        var t = read(line.slice(tot[0].length));
        if (t.any && meal && !tot[1]) (cur.totals = cur.totals || []).push({ o: option(), v: t.v });
        else if (t.any && !meal) aim(t.v);
        return;
      }
      if (TARGETS.test(line)) {
        var tg = read(line.replace(/^(?:my |your |the |new )?(?:daily |day |calorie |macro |nutrition )*(?:targets?|goals?|macros|intake)\b/i, '')), only = Object.keys(tg.v).length;
        if (tg.any && (!meal || /target|goal|daily/i.test(line)) ) { aim(tg.v); return; }
        if (!tg.any && !meal && !only && line.length < 30) return;
      }
      if (!meal) {
        var r = read(line);
        if (r.any && r.name.replace(/\b(?:a|per|each|daily|day|total|target|goal|aim|for|at|of|plan|diet|meal|cut(?:ting)?|bulk(?:ing)?|maintenance|and|the|with)\b|[^a-z]/ig, '') === '') {
          aim(r.v);
          if (!cur.title && r.name) cur.title = line.slice(0, 80);
          return;
        }
        if (anyMeal || (!r.any && !cur.title && /\b(?:plan|day|prep|diet|cut|bulk|menu)\b/i.test(line) && line.length < 80)) {
          if (!cur.title && line.length <= 80 && !cur.notes.length && !r.any) cur.title = line.replace(/:$/, ''); else cur.notes.push(line);
          return;
        }
        startMeal('Meal');
      }
      if (/^(?:-+\s*)?or(?:\s*-+)?:?$/i.test(line) || /^(?:alternatives?|swaps?|substitut\w*):?$/i.test(line)) { nextOption(); return; }
      var om = line.match(/^(?:or[\s:,]+|(?:option|choice|alternative|swap)\s*#?(?:\d{1,2}|[a-d])?\s*(?:[:.)–—-]\s*|$))/i);
      if (om) { nextOption(); line = line.slice(om[0].length).trim(); if (!line) return; }
      add(line);
    });

    var foods = 0, blank = 0;
    plans = plans.filter(function(p){
      // One plain "Total" under several meals is the day's, not the last meal's.
      if (p.totals && (p.totals.length > 1 || p.meals.length === 1)) p.totals.forEach(function(t){ t.o.total = t.o.total || t.v; });
      p.meals = p.meals.map(function(m){
        return { name: m.name, options: m.options.map(function(o){
          var items = o.items;
          // Numbers for the whole meal only: keep its foods together on one row.
          if (o.total && items.every(isBlank)) items = [food(items.map(function(i){ return i.name; }).join(' + ') || m.name, o.total)];
          return { items: items };
        }).filter(function(o){ return o.items.length; }) };
      }).filter(function(m){ return m.options.length; });
      p.meals.forEach(function(m){ m.options.forEach(function(o){ o.items.forEach(function(i){ foods++; if (isBlank(i)) blank++; }); }); });
      return p.meals.length;
    });
    var many = plans.length > 1;
    return { foods: foods, blank: blank, plans: plans.map(function(p){
      var own = p.title, top = shared.title, title = own && top ? top + ' · ' + own : own || top;
      var say = [title, many ? '' : text.slice(0, 300)].join(' ');
      return {
        title: title ? title.slice(0, 120) : null,
        goal: /\bbulk|\bsurplus\b|\b(?:muscle|lean|weight) gain/i.test(say) ? 'bulk' : /\bcut(?:ting)?\b|fat loss|weight loss|\bdeficit\b/i.test(say) ? 'cut' : /\bmaint(?:ain|enance)/i.test(say) ? 'maintain' : null,
        targets: p.targets || shared.targets, meals: p.meals, notes: shared.notes.concat(p.notes).join('\n')
      };
    }) };
  }

  root.CCMealPaste = { parse: parse, isBlank: isBlank, read: function(line){ return read(String(line || '')); } };
})(typeof window !== 'undefined' ? window : globalThis);
