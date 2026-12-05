// Meal helper on the Body page's Meal Plans tab: a chat under the open plan.
// It suggests Meal Prep Matrix recipes, scales portions ("make it half"),
// swaps and removes foods, cuts carbs and helps hit protein. It runs on
// simple rules right here in the browser: no AI, nothing sent anywhere.
// Changes come back as cards with Apply; when the person confirms ("yep,
// add that") or asks for a change outright, it lands straight away, with Undo.
// Loads after meal-plans.js, which shares its state as window.CCMealPlans.
(function(){
  var P = window.CCMealPlans;
  if (!P) return;
  var st = P.st, sb = P.sb, F = P.F, esc = P.esc, num = P.num, fmt = P.fmt, clone = P.clone, idx = P.idx;
  var active = P.active, effTargets = P.effTargets, dayTotal = P.dayTotal, matrixUrl = P.matrixUrl, slotOf = P.slotOf;
  function renderEditor(){ P.renderEditor(); }
  function queueSave(plan){ P.queueSave(plan); }
  function $(id){ return document.getElementById(id); }

  var HELP_PROMPTS = [
    'High-protein vegan lunch ideas',
    'How can I cut carbs out of this plan?',
    'Add a pre-workout snack',
    'Help me hit my protein target'
  ];
  function chat(plan){ return st.chats[plan.id] = st.chats[plan.id] || []; }
  function itemLine(it){
    var bits = [];
    if (num(it.kcal) != null) bits.push(fmt(it.kcal) + ' kcal');
    if ([it.p, it.c, it.f].some(function(v){ return num(v) != null; })) bits.push(fmt(it.p || 0) + 'P / ' + fmt(it.c || 0) + 'C / ' + fmt(it.f || 0) + 'F');
    return bits.join(' · ');
  }
  function actionText(a){
    var opt = a.option > 0 ? ' (OR option ' + (a.option + 1) + ')' : '';
    if (a.op === 'add') return 'Add <b>' + esc(a.item.name) + '</b> to ' + esc(a.meal) + opt;
    if (a.op === 'remove') return 'Remove <b>' + esc(a.target || 'a food') + '</b> from ' + esc(a.meal) + opt;
    return 'Swap <b>' + esc(a.target || 'a food') + '</b> for <b>' + esc(a.item.name) + '</b> in ' + esc(a.meal) + opt;
  }
  function paragraphs(t){ return esc(t).split(/\n{2,}/).map(function(par){ return '<p>' + par.replace(/\n/g, '<br>') + '</p>'; }).join(''); }
  function renderHelper(){
    var box = $('mpHelper'); if (!box) return;
    var plan = active();
    if (!plan || st.newOpen) { box.hidden = true; return; }
    box.hidden = false;
    var log = chat(plan);
    var h = '<div class="mh-head"><div><p class="cp-kicker">Meal helper</p><h3 class="mh-title">Ask for help with this plan</h3>'
      + '<p class="mh-sub">Ideas from the Meal Prep Matrix, swaps, portions, cutting carbs. Say “add that” and it updates the plan.</p></div>'
      + '<a class="mp-mini" href="' + esc(matrixUrl(plan)) + '">Browse all recipes</a></div>';
    h += '<div class="mh-log" id="mpHelpLog" aria-live="polite">';
    if (!log.length) h += '<p class="mh-empty">Try one of these, or ask anything about ' + (st.isCoach ? 'this plan' : 'your plan') + '.</p>';
    log.forEach(function(m, mi){
      if (m.role === 'user') { h += '<div class="mh-msg mh-msg--me"><p>' + esc(m.text) + '</p></div>'; return; }
      h += '<div class="mh-msg mh-msg--bot">' + (m.error ? '<p class="mh-err">' + esc(m.text) + '</p>' : paragraphs(m.text));
      if (m.actions && m.actions.length) {
        h += '<div class="mh-actions">';
        m.actions.forEach(function(a, ai){
          h += '<div class="mh-action' + (a.done ? ' is-done' : '') + '"><div><span>' + actionText(a) + '</span>'
            + (a.item && itemLine(a.item) ? '<small>' + esc(itemLine(a.item)) + '</small>' : '')
            + (a.why ? '<small>' + esc(a.why) + '</small>' : '') + '</div>'
            + (a.done ? '<em>Done</em>' : '<button type="button" class="mp-mini" data-help-apply="' + mi + '.' + ai + '">Apply</button>') + '</div>';
        });
        var left = m.actions.filter(function(a){ return !a.done; }).length;
        h += '<div class="mh-action-foot">';
        if (left > 1) h += '<button type="button" class="mp-mini" data-help-apply-all="' + mi + '">Apply all ' + left + '</button>';
        if (m.undo) h += '<button type="button" class="mp-link mp-link--muted" data-help-undo="' + mi + '">Undo</button>';
        if (m.note) h += '<span class="mh-note">' + esc(m.note) + '</span>';
        h += '</div></div>';
      }
      h += '</div>';
    });
    h += '</div>';
    h += '<div class="mh-prompts">' + HELP_PROMPTS.map(function(p){ return '<button type="button" class="mh-chip" data-help-prompt="' + esc(p) + '"' + '>' + esc(p) + '</button>'; }).join('') + '</div>';
    h += '<form class="mh-form" autocomplete="off"><textarea id="mpHelpInput" rows="2" placeholder="e.g. I need a high-protein vegan option for lunch" aria-label="Ask the meal helper"' + '></textarea>'
      + '<button type="submit" class="rt-btn rt-btn--primary"' + '>Send</button></form>';
    box.innerHTML = h;
    var lg = $('mpHelpLog'); if (lg) lg.scrollTop = lg.scrollHeight;
  }

  // ─── The helper's brain: plain rules, run in the browser ───────────
  // No AI and nothing sent anywhere. It reads the message for what it
  // can do (ideas, add, swap, remove, portions, cutting carbs, protein)
  // and answers with { reply, apply, actions } in the same shape the
  // cards and Apply buttons use.
  var SLOT_CAT = { 'Breakfast':'breakfast', 'Lunch':'lunch', 'Dinner':'dinner', 'Snacks':'snack', 'Dessert':'dessert', 'Pre-workout':'snack', 'Post-workout':'snack' };
  var CAT_SLOT = { breakfast:'Breakfast', lunch:'Lunch', dinner:'Dinner', snack:'Snacks', dessert:'Dessert' };
  var ORD = ['first', 'second', 'third', 'fourth', 'fifth'];

  function low(s){ return String(s || '').toLowerCase(); }
  function words(s){ return low(s).replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(function(w){ return w.length > 2 && STOP.indexOf(w) < 0; }); }
  var STOP = ['the','and','for','with','add','some','from','into','out','that','this','plan','meal','meals','make','please','can','you','want','need','like','give','ideas','idea','option','options','food','foods','swap','replace','remove','take','instead','portion','half','double','more','less','high','low','protein','carb','carbs','vegan','dairy','free','snack','snacks','lunch','dinner','breakfast','dessert','pre','post','workout','something','would','could','what','how','its','it’s','about','any','get','rid','delete','drop','put','also','one','two','three'];
  function r1(v){ return v == null ? null : Math.round(v * 10) / 10; }
  function bareName(n){ return String(n || '').replace(/^\s*[0-9½¼¾.]+\s*×\s*/, '').trim(); }
  function portionOf(n){
    var m = String(n || '').match(/^\s*([0-9½¼¾.]+)\s*×/); if (!m) return 1;
    var t = m[1], map = { '½':0.5, '¼':0.25, '¾':0.75, '1½':1.5, '2½':2.5 };
    return map[t] != null ? map[t] : (parseFloat(t) || 1);
  }
  var FRACT = { 0.25:'¼', 0.5:'½', 0.75:'¾', 1.5:'1½', 2.5:'2½' };
  function portionLabel(x){ x = Math.round(x * 100) / 100; return FRACT[x] || String(x); }
  var SIZE = { 0.25:'quarter', 0.5:'half', 2:'double', 3:'triple' };
  function size(x){ x = Math.round(x * 100) / 100; return (SIZE[x] || portionLabel(x)) + ' portion'; }
  function aSize(x){ return 'a ' + size(x); }
  // A food at a portion: "½ × Chicken Taco Bowl", macros scaled.
  function scaled(it, factor){
    var now = portionOf(it.name), next = Math.round(now * factor * 100) / 100, base = bareName(it.name);
    function sc(v){ return num(v) == null ? null : r1(num(v) * factor); }
    return { name: next === 1 ? base : portionLabel(next) + ' × ' + base, kcal: sc(it.kcal), p: sc(it.p), c: sc(it.c), f: sc(it.f) };
  }
  function asItem(r){ return { name: r.name, kcal: num(r.kcal), p: num(r.p), c: num(r.c), f: num(r.f) }; }
  function macroWhy(it){ var b = []; if (num(it.p) != null) b.push(fmt(it.p) + 'g protein'); if (num(it.c) != null) b.push(fmt(it.c) + 'g carbs'); return b.join(', '); }

  function recipes(){ return (st.recipes || []).filter(function(r){ return r && r.name && !r.hidden; }); }
  function slotFromText(t){
    if (/pre[\s-]?(workout|gym|lift|training)/.test(t)) return 'Pre-workout';
    if (/post[\s-]?(workout|gym|lift|training)/.test(t)) return 'Post-workout';
    if (/breakfast|morning/.test(t)) return 'Breakfast';
    if (/lunch/.test(t)) return 'Lunch';
    if (/dinner|supper/.test(t)) return 'Dinner';
    if (/dessert|treat/.test(t)) return 'Dessert';
    if (/snack/.test(t)) return 'Snacks';
    return null;
  }
  function factorFromText(t){
    if (/\b(half|½|halve)\b|50 ?%/.test(t)) return 0.5;
    if (/\bquarter\b|¼/.test(t)) return 0.25;
    if (/three[\s-]quarters?|¾/.test(t)) return 0.75;
    if (/one and a half|1\.5|1½|time and a half/.test(t)) return 1.5;
    if (/\b(double|twice|2x|2 ?×)\b/.test(t)) return 2;
    if (/\b(triple|3x)\b/.test(t)) return 3;
    return null;
  }
  // Foods in the plan the message names: [{ meal, option, index, item }].
  function foodsNamed(plan, t){
    var hits = [];
    (plan.meals || []).forEach(function(m){
      m.options.forEach(function(o, oi){
        var real = 0;
        o.items.forEach(function(it){
          if (blankRow(it)) return;
          var n = low(bareName(it.name)), ws = words(n), score = 0;
          if (n && t.indexOf(n) >= 0) score = 100 + n.length;
          else if (ws.length) { var got = ws.filter(function(w){ return t.indexOf(w) >= 0; }).length; if (got) score = got * 10 + (got === ws.length ? 5 : 0); }
          if (score) hits.push({ meal: m.name, option: oi, index: real, item: it, score: score });
          real++;
        });
      });
    });
    hits.sort(function(a, b){ return b.score - a.score; });
    return hits.length ? hits.filter(function(h){ return h.score === hits[0].score; }) : [];
  }
  // A recipe or common food the text names (for "add X" / "swap for X").
  function findFood(t){
    var list = recipes().map(function(r){ return { item: asItem(r), cat: r.meal }; })
      .concat((st.foods || []).map(function(f){ return { item: { name: f.name, kcal: num(f.kcal), p: num(f.p), c: num(f.c), f: num(f.f) }, cat: null }; }));
    var best = null, bestScore = 0;
    list.forEach(function(x){
      var n = low(x.item.name.replace(/\s*\([^)]*\)/g, '')), ws = words(n), score = 0;
      if (n && t.indexOf(n) >= 0) score = 100 + n.length;
      else if (ws.length) { var got = ws.filter(function(w){ return t.indexOf(w) >= 0; }).length; if (got === ws.length || got >= 2) score = got * 10 + (got === ws.length ? 5 : 0); }
      if (score > bestScore) { best = x; bestScore = score; }
    });
    return best;
  }
  function filtersFrom(t){
    var cuisines = {};
    recipes().forEach(function(r){ if (r.label) cuisines[low(r.label)] = r.label; });
    var cuisine = null;
    Object.keys(cuisines).forEach(function(k){ if (t.indexOf(k) >= 0) cuisine = k; });
    return {
      vegan: /\bvegan|plant[\s-]based\b/.test(t), df: /dairy[\s-]?free|no dairy|lactose/.test(t),
      protein: /protein/.test(t), lowCarb: /low[\s-]?carb|less carbs?|fewer carbs|keto/.test(t),
      light: /low[\s-]?cal|light|under \d+|lighter/.test(t), cuisine: cuisine
    };
  }
  function ideas(plan, slot, f, inPlan, n){
    var cat = slot ? SLOT_CAT[slot] : null;
    var list = recipes().filter(function(r){
      if (cat && r.meal !== cat) return false;
      if (f.vegan && !r.vegan) return false;
      if (f.df && !(r.df || r.vegan)) return false;
      if (f.cuisine && low(r.label) !== f.cuisine) return false;
      if (f.lowCarb && !(num(r.c) != null && num(r.c) <= 25)) return false;
      if (inPlan[low(r.name)]) return false;
      return true;
    });
    list.sort(function(a, b){
      if (f.protein) return (num(b.p) || 0) / Math.max(num(b.kcal) || 1, 1) - (num(a.p) || 0) / Math.max(num(a.kcal) || 1, 1);
      if (f.lowCarb) return (num(a.c) || 99) - (num(b.c) || 99);
      if (f.light) return (num(a.kcal) || 9999) - (num(b.kcal) || 9999);
      return (num(b.p) || 0) - (num(a.p) || 0);
    });
    return list.slice(0, n || 3);
  }
  function planNames(plan){
    var have = {};
    (plan.meals || []).forEach(function(m){ m.options.forEach(function(o){ o.items.forEach(function(it){ if (it.name) have[low(bareName(it.name))] = 1; }); }); });
    return have;
  }
  function lastPending(log){
    for (var i = log.length - 1; i >= 0; i--) {
      var m = log[i];
      if (m.role === 'assistant' && m.actions && m.actions.length) return { mi: i, msg: m, open: m.actions.filter(function(a){ return !a.done; }) };
    }
    return null;
  }
  function pickNth(t){
    for (var i = 0; i < ORD.length; i++) if (new RegExp('\\b' + ORD[i] + '\\b').test(t)) return i;
    var m = t.match(/(?:#|number |option |no\.? ?)(\d)\b/) || t.match(/^\s*(\d)\s*$/);
    if (m) return +m[1] - 1;
    if (/\blast one\b/.test(t)) return -1;
    return null;
  }
  function filterLabel(f, slot){
    var b = [];
    if (f.vegan) b.push('vegan'); else if (f.df) b.push('dairy-free');
    if (f.protein) b.push('high-protein'); if (f.lowCarb) b.push('low-carb'); if (f.light) b.push('lighter');
    if (f.cuisine) b.push(f.cuisine.charAt(0).toUpperCase() + f.cuisine.slice(1));
    return (b.length ? b.join(', ') + ' ' : '') + (slot ? low(slot) : '') + ' ideas';
  }
  function proposeIdeas(plan, slot, f, intro){
    var got = ideas(plan, slot, f, planNames(plan), 3);
    if (!got.length) {
      var loose = ideas(plan, slot, { protein: f.protein }, planNames(plan), 3);
      if (!loose.length) return { reply: 'I couldn’t find a recipe in the Meal Prep Matrix that fits that. Try “Browse all recipes” above, or tell me the food and I’ll add it.', actions: [] };
      got = loose; intro = 'Nothing in the Meal Prep Matrix matches all of that, so here are the closest ' + (slot ? low(slot) + ' ' : '') + 'options:';
    }
    var meal = slot || CAT_SLOT[got[0].meal] || 'Snacks';
    return {
      reply: (intro || 'Here are some ' + filterLabel(f, slot) + ' from the Meal Prep Matrix:') + '\n\nApply the one you like, or say “add the second one”.',
      actions: got.map(function(r){ return { op: 'add', meal: slot || CAT_SLOT[r.meal] || meal, option: 0, item: asItem(r), why: [r.vegan ? 'vegan' : (r.df ? 'dairy-free' : ''), r.label, macroWhy(r)].filter(Boolean).join(' · ') }; })
    };
  }

  function localHelper(plan, text, log){
    var t = low(text).replace(/[’']/g, '');
    var pend = lastPending(log.slice(0, -1));
    var factor = factorFromText(t), slot = slotFromText(t), f = filtersFrom(t);

    // 1. "yes" / "add that" / "the second one" → apply what was proposed.
    var nth = pickNth(t);
    var confirm = /^(yes|yep|yeah|ya|yup|sure|ok|okay|please|do it|go ahead|sounds good|perfect|great|lets do|that one|add (that|it|them|those|both|all)|apply)/.test(t.trim()) || /\b(all of them|all three|both of them|do (all|both|them|those)|apply (all|them|those))\b/.test(t) || (nth != null && pend && /\b(add|do|apply|take|want|go with|use|pick)\b|one/.test(t));
    if (confirm && pend && pend.open.length) {
      var chosen = nth != null ? [pend.open[nth < 0 ? pend.open.length - 1 : nth]].filter(Boolean) : (/\b(all|both|them|those|everything)\b/.test(t) || pend.open.length === 1 ? pend.open : [pend.open[0]]);
      if (!chosen.length) return { reply: 'I only suggested ' + pend.open.length + ' – which one would you like?', actions: [] };
      var acts = chosen.map(function(a){
        var c = clone(a); c.done = false;
        if (factor && c.item) { c.item = scaled(c.item, factor); c.why = (c.why ? c.why + ' · ' : '') + size(factor); }
        return c;
      });
      return { reply: acts.length === 1 ? 'Done – I’ve updated the plan.' : 'Done – I’ve made those ' + acts.length + ' changes.', apply: true, actions: acts };
    }

    // 2. Portions: "make my lunch half", "double the egg muffins", "make it half".
    if (factor && !/\b(add|ideas?|suggest)\b/.test(t)) {
      var named = foodsNamed(plan, t);
      if (named.length) {
        return { reply: 'Done – ' + (named.length === 1 ? 'that’s now ' + aSize(factor) + '.' : 'each of those is now ' + aSize(factor) + '.'), apply: true,
          actions: named.map(function(h){ return { op: 'replace', meal: h.meal, option: h.option, index: h.index, target: h.item.name, item: scaled(h.item, factor), why: size(factor) }; }) };
      }
      var meal = slot ? findMeal(plan, slot) : null;
      if (meal) {
        var opt = meal.options[0], acts2 = [], ri = 0;
        opt.items.forEach(function(it){ if (blankRow(it)) return; acts2.push({ op: 'replace', meal: meal.name, option: 0, index: ri++, target: it.name, item: scaled(it, factor), why: size(factor) }); });
        if (acts2.length) return { reply: 'Done – ' + 'everything in ' + meal.name + ' is now ' + aSize(factor) + '.', apply: true, actions: acts2 };
      }
      if (/\b(it|that|this|them|those)\b/.test(t)) {
        if (pend && pend.open.length) {
          return { reply: 'Here it is as ' + aSize(factor) + '. Apply it, or say “add that”.',
            actions: pend.open.map(function(a){ var c = clone(a); c.done = false; if (c.item) { c.item = scaled(c.item, factor); c.why = size(factor); } return c; }) };
        }
        var lastDone = null;
        for (var i = log.length - 2; i >= 0 && !lastDone; i--) (log[i].actions || []).forEach(function(a){ if (a.done && a.item && !lastDone) lastDone = a; });
        if (lastDone) return { reply: 'Done – that’s now ' + aSize(factor) + '.', apply: true,
          actions: [{ op: 'replace', meal: lastDone.meal, option: lastDone.option, target: lastDone.item.name, item: scaled(lastDone.item, factor), why: size(factor) }] };
      }
      return { reply: 'Which food or meal should I change the portion of? For example “make the overnight oats half” or “double my lunch”.', actions: [] };
    }

    // 3. Remove: "take the rice cakes out".
    if (/\b(remove|take (out|off)|delete|drop|get rid of|no more|cut out)\b/.test(t) && !/\bcarbs?\b/.test(t)) {
      var gone = foodsNamed(plan, t);
      if (gone.length) return { reply: 'Done – removed ' + gone.map(function(h){ return h.item.name; }).join(' and ') + '.', apply: true,
        actions: gone.map(function(h){ return { op: 'remove', meal: h.meal, option: h.option, index: h.index, target: h.item.name, item: null, why: '' }; }) };
      return { reply: 'I couldn’t find that food in this plan. Use its name as it shows in the plan, like “remove the protein shake”.', actions: [] };
    }

    // 4. Swap: "swap the oats for egg muffins", "replace X with Y".
    var sw = t.match(/(?:swap|replace|switch|change|sub(?:stitute)?)\s+(?:out\s+)?(.+?)\s+(?:for|with|to)\s+(.+)/);
    if (sw) {
      var from = foodsNamed(plan, sw[1]), to = findFood(sw[2]);
      if (!from.length) return { reply: 'I couldn’t find “' + sw[1].trim() + '” in this plan. Use its name as it shows in the plan.', actions: [] };
      var h = from[0];
      if (to) return { reply: 'Done – swapped ' + h.item.name + ' for ' + to.item.name + '.', apply: true,
        actions: [{ op: 'replace', meal: h.meal, option: h.option, index: h.index, target: h.item.name, item: clone(to.item), why: macroWhy(to.item) }] };
      var alt = ideas(plan, slotOf(h.meal) || h.meal, filtersFrom(sw[2]), planNames(plan), 3);
      if (!alt.length) return { reply: 'I don’t know “' + sw[2].trim() + '” yet. Type it straight into the plan with its macros, or pick a recipe from the Meal Prep Matrix.', actions: [] };
      return { reply: 'I don’t have “' + sw[2].trim() + '”, but these could replace ' + h.item.name + ':\n\nApply one, or say “the first one”.',
        actions: alt.map(function(r){ return { op: 'replace', meal: h.meal, option: h.option, index: h.index, target: h.item.name, item: asItem(r), why: macroWhy(r) }; }) };
    }
    if (/\b(swap|replace|alternative|instead of)\b/.test(t)) {
      var s2 = foodsNamed(plan, t);
      if (s2.length) {
        var h2 = s2[0], alt2 = ideas(plan, slotOf(h2.meal) || null, f, planNames(plan), 3);
        if (alt2.length) return { reply: 'A few swaps for ' + h2.item.name + ':\n\nApply one, or say “the second one”.',
          actions: alt2.map(function(r){ return { op: 'replace', meal: h2.meal, option: h2.option, index: h2.index, target: h2.item.name, item: asItem(r), why: macroWhy(r) }; }) };
      }
    }

    // 5. Cut carbs.
    if (/\b(cut|lower|reduce|less|fewer|drop)\b.*\bcarbs?\b|\blow[\s-]?carb\b.*\bplan\b|\bcarbs? (down|lower)\b/.test(t) && !slot) {
      var have = planNames(plan), swaps = [];
      (plan.meals || []).forEach(function(m){
        var o = m.options[0]; if (!o) return; var ri2 = 0;
        o.items.forEach(function(it){
          if (blankRow(it)) return;
          var idx2 = ri2++, c = num(it.c);
          if (c == null || c < 25) return;
          var cat = SLOT_CAT[slotOf(m.name)] || null;
          var better = recipes().filter(function(r){ return (!cat || r.meal === cat) && num(r.c) != null && num(r.c) <= c - 15 && (num(r.p) || 0) >= (num(it.p) || 0) * 0.8 && !have[low(r.name)]; })
            .sort(function(a, b){ return num(a.c) - num(b.c); })[0];
          if (better) { have[low(better.name)] = 1; swaps.push({ op: 'replace', meal: m.name, option: 0, index: idx2, target: it.name, item: asItem(better), why: '−' + fmt(c - num(better.c)) + 'g carbs', save: c - num(better.c) }); }
          else swaps.push({ op: 'replace', meal: m.name, option: 0, index: idx2, target: it.name, item: scaled(it, 0.5), why: '½ portion, −' + fmt(r1(c / 2)) + 'g carbs', save: c / 2 });
        });
      });
      swaps.sort(function(a, b){ return b.save - a.save; });
      swaps = swaps.slice(0, 3).map(function(a){ delete a.save; return a; });
      if (!swaps.length) return { reply: 'This plan is already fairly low in carbs – nothing in it has more than 25g. Smaller portions of the starchiest food would be the next step.', actions: [] };
      return { reply: 'The biggest carb savings in this plan:\n\nApply the ones you want, or say “do all of them”.', actions: swaps };
    }

    // 6. Protein target.
    if (/\b(hit|reach|meet|get|more|increase|boost|up)\b.*\bprotein\b/.test(t) && !slot && !/\bideas?\b/.test(t)) {
      var tg = effTargets(plan) || {}, tot = dayTotal(plan) || {}, gap = num(tg.p) != null ? r1(num(tg.p) - (num(tot.p) || 0)) : null;
      if (gap != null && gap <= 0) return { reply: 'You’re already at your protein target (' + fmt(tot.p) + 'g of ' + fmt(tg.p) + 'g).', actions: [] };
      var room = num(tg.kcal) != null ? num(tg.kcal) - (num(tot.kcal) || 0) : null;
      var picks = ideas(plan, null, { protein: true }, planNames(plan), 12).filter(function(r){ return room == null || room < 150 || (num(r.kcal) || 0) <= room + 100; }).slice(0, 3);
      if (!picks.length) return { reply: 'I couldn’t find a high-protein recipe that fits. A protein shake (30g protein, 160 kcal) is the easiest add.', actions: [] };
      return { reply: (gap != null ? 'You’re ' + fmt(gap) + 'g short of your ' + fmt(tg.p) + 'g protein target. ' : '') + 'These add the most protein for their calories:\n\nApply one, or say “add the first one”.',
        actions: picks.map(function(r){ return { op: 'add', meal: CAT_SLOT[r.meal] || 'Snacks', option: 0, item: asItem(r), why: macroWhy(r) }; }) };
    }

    // 7. "Add egg muffins to breakfast".
    if (/\b(add|put|include|throw in)\b/.test(t)) {
      var stripped = t.replace(/\b(add|put|include|throw in|to|my|in|into|the|for|a|an|some)\b/g, ' ');
      var food = findFood(stripped);
      if (food && !/\b(ideas?|something|options?|suggest)\b/.test(t)) {
        var it2 = factor ? scaled(food.item, factor) : clone(food.item);
        var to2 = slot || CAT_SLOT[food.cat] || 'Snacks';
        return { reply: 'Done – added ' + it2.name + ' to ' + to2 + '.', apply: true, actions: [{ op: 'add', meal: to2, option: 0, item: it2, why: macroWhy(it2) }] };
      }
    }

    // 8. Ideas: "high-protein vegan lunch", "add a pre-workout snack", "something sweet".
    var wantsSweet = /\bsweet\b/.test(t) && !f.cuisine, wantsSavory = /\bsavou?ry\b/.test(t) && !f.cuisine;
    if (wantsSweet) f.cuisine = 'sweet'; if (wantsSavory) f.cuisine = 'savory';
    if (slot || f.vegan || f.df || f.protein || f.lowCarb || f.light || f.cuisine || /\b(ideas?|suggest|options?|something|recommend|what should|eat)\b/.test(t)) {
      return proposeIdeas(plan, slot, f);
    }

    // 9. Anything else.
    return { reply: 'I’m a simple helper (no AI), so I work best with requests like:\n\n• “High-protein vegan lunch ideas” or “something sweet for dessert”\n• “Add egg muffins to breakfast”\n• “Swap the oats for the tofu scramble” or “remove the protein shake”\n• “Make my lunch half” or “double the chicken”\n• “Cut carbs out of this plan” or “help me hit my protein target”\n\nWhen I suggest something, say “add that” or “the second one”.', actions: [] };
  }

  function askHelper(text){
    var plan = active(); if (!plan) return;
    var log = chat(plan);
    log.push({ role: 'user', text: text });
    var data;
    try { data = localHelper(plan, text, log); }
    catch (e) { data = { reply: 'Sorry, I couldn’t work that one out. Try rephrasing it.', actions: [] }; }
    var reply = { role: 'assistant', text: data.reply || '', actions: (data.actions || []).map(cleanAction).filter(Boolean) };
    log.push(reply);
    if (data.apply && reply.actions.length) applyActions(plan, log.length - 1, reply.actions.map(function(_, i){ return i; }));
    renderHelper();
    var i = $('mpHelpInput'); if (i) i.focus();
  }

  function cleanAction(a){
    if (!a || ['add', 'replace', 'remove'].indexOf(a.op) < 0 || !a.meal) return null;
    var item = a.item && a.item.name ? { name: String(a.item.name).slice(0, 160), kcal: num(a.item.kcal), p: num(a.item.p), c: num(a.item.c), f: num(a.item.f) } : null;
    if (a.op !== 'remove' && !item) return null;
    return { op: a.op, meal: String(a.meal), option: Math.max(0, parseInt(a.option, 10) || 0), index: a.index == null ? null : parseInt(a.index, 10),
      target: a.target ? String(a.target) : null, item: item, why: a.why ? String(a.why) : '' };
  }

  function findMeal(plan, name){
    var want = slotOf(name) || String(name).trim().toLowerCase();
    for (var i = 0; i < plan.meals.length; i++) {
      var m = plan.meals[i];
      if ((slotOf(m.name) || String(m.name).trim().toLowerCase()) === want) return m;
    }
    return null;
  }
  function blankRow(it){ return !String(it.name || '').trim() && ['kcal','p','c','f'].every(function(k){ return num(it[k]) == null; }); }
  // The food a remove/swap means: by name first (positions go stale once
  // another change lands), then by its position among the real foods.
  function findItem(items, a){
    if (a.target) {
      var t = a.target.trim().toLowerCase();
      for (var i = 0; i < items.length; i++) if (String(items[i].name || '').trim().toLowerCase() === t) return i;
    }
    var real = items.map(function(it, i){ return blankRow(it) ? -1 : i; }).filter(function(i){ return i >= 0; });
    return a.index != null && real[a.index] != null ? real[a.index] : -1;
  }
  function applyOne(plan, a){
    var meal = findMeal(plan, a.meal);
    if (a.op === 'add') {
      if (!meal) {
        var name = slotOf(a.meal) || a.meal;
        plan.meals = window.MPMStore ? window.MPMStore.addToMeals(plan.meals, name, clone(a.item)) : plan.meals.concat([{ name: name, options: [{ items: [clone(a.item)] }] }]);
        return true;
      }
      while (meal.options.length <= a.option) meal.options.push({ items: [] });
      var items = meal.options[a.option].items, blank = items.findIndex(blankRow);
      if (blank >= 0) items[blank] = clone(a.item); else items.push(clone(a.item));
      return true;
    }
    if (!meal || !meal.options[a.option]) return false;
    var its = meal.options[a.option].items, at = findItem(its, a);
    if (at < 0) return false;
    if (a.op === 'remove') { its.splice(at, 1); if (!its.length) its.push(F('', null, null, null, null)); }
    else its[at] = clone(a.item);
    return true;
  }
  function applyActions(plan, mi, which){
    var msg = chat(plan)[mi]; if (!msg) return;
    var before = clone(plan.meals), missed = 0, did = [];
    // Swaps and removals first (they name foods already in the plan), then adds.
    which.slice().sort(function(x, y){ return (msg.actions[x].op === 'add') - (msg.actions[y].op === 'add'); }).forEach(function(ai){
      var a = msg.actions[ai]; if (!a || a.done) return;
      if (applyOne(plan, a)) { a.done = true; did.push(ai); } else missed++;
    });
    msg.note = missed ? (missed === 1 ? 'One change couldn’t be made: that food isn’t in the plan any more.' : missed + ' changes couldn’t be made: those foods aren’t in the plan any more.') : '';
    if (!did.length) return;
    msg.undo = { meals: before, done: did };
    renderEditor(); queueSave(plan);
  }
  function onHelperClick(e){
    var b = e.target.closest('button'); if (!b) return;
    var plan = active(); if (!plan) return;
    if (b.hasAttribute('data-help-prompt')) { askHelper(b.getAttribute('data-help-prompt')); return; }
    if (b.hasAttribute('data-help-apply')) {
      var x = idx(b.getAttribute('data-help-apply'));
      applyActions(plan, x[0], [x[1]]); renderHelper(); return;
    }
    if (b.hasAttribute('data-help-apply-all')) {
      var mi = +b.getAttribute('data-help-apply-all'), msg = chat(plan)[mi];
      applyActions(plan, mi, msg.actions.map(function(_, i){ return i; })); renderHelper(); return;
    }
    if (b.hasAttribute('data-help-undo')) {
      var um = chat(plan)[+b.getAttribute('data-help-undo')];
      if (!um || !um.undo) return;
      plan.meals = um.undo.meals;
      um.undo.done.forEach(function(ai){ if (um.actions[ai]) um.actions[ai].done = false; });
      um.undo = null; um.note = '';
      renderEditor(); queueSave(plan); renderHelper();
    }
  }

  P.renderHelper = renderHelper;
  var box = $('mpHelper');
  if (box) {
    box.addEventListener('click', onHelperClick);
    box.addEventListener('submit', function(e){ e.preventDefault(); var i = $('mpHelpInput'); if (i && i.value.trim()) askHelper(i.value.trim()); });
    box.addEventListener('keydown', function(e){
      if (e.target.id === 'mpHelpInput' && e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (e.target.value.trim()) askHelper(e.target.value.trim()); }
    });
  }
  renderHelper();
})();
