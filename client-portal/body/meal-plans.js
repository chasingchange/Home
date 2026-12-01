// Meal Plans tab on the Body page (client-portal/body/index.html).
// Plans live in client_meal_plans (scripts/client_meal_plans.sql): any number
// per client, each for a cut, a bulk or maintenance. The client edits their
// own; the coach edits any client's (open the page with ?client=<id>).
// Every change saves itself a moment after typing stops.
//
// A plan: { title, goal, targets:{kcal,p,c,f}, meals:[{ name, options:[{ items:[food…] }] }], notes }
// A food: { name, kcal, p, c, f } — numbers may be null. When kcal is blank
// it's worked out from the macros (4/4/9). Day totals use each meal's first
// option; the others are "OR" swaps.
(function(){
  var SUPABASE_URL = window.CC_SUPABASE_URL || 'https://datrgkjqwyfcbmtwwifm.supabase.co';
  var SUPABASE_KEY = window.CC_SUPABASE_KEY || 'sb_publishable_HrGR9fNaldor1FvDa0sDWA_VM3EPTZ9';
  var COACH_EMAIL  = 'tywadebusiness@gmail.com';
  var sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

  var GOALS = {
    cut:      { label:'Cut',         hint:'Eat under maintenance to lose fat. Keep protein high so you hold on to muscle.' },
    bulk:     { label:'Bulk',        hint:'Eat over maintenance to build muscle. Most of the extra comes from carbs around training.' },
    maintain: { label:'Maintenance', hint:'Eat at maintenance: hold your weight while you build habits or recover.' }
  };
  var MEAL_NAMES = ['Breakfast','Lunch','Dinner','Snacks','Sweets','Pre-workout','Post-workout'];

  function F(name, kcal, p, c, f){ return { name:name, kcal:kcal, p:p, c:c, f:f }; }
  function M(name){ return { name:name, options:[].slice.call(arguments, 1).map(function(items){ return { items:items }; }) }; }

  // Foods offered as you type a name; picking one fills in its macros.
  var FOODS = [
    F('Chicken breast (100g)', 165, 31, 0, 3.6), F('Turkey breast (100g)', 135, 29, 0, 1.3),
    F('Ground turkey 93/7 (100g)', 150, 22, 0, 6.4), F('Ground chicken 93/7 (100g)', 145, 20, 0, 6.5),
    F('Lean ground beef 93/7 (100g)', 160, 22, 0, 6), F('Sirloin, trimmed (100g)', 180, 26, 0, 4.6),
    F('Tilapia (100g)', 96, 26, 0, 1.2), F('Cod (100g)', 82, 18, 0, 0.7),
    F('Protein Shake', 160, 30, 5, 3), F('Banana', 105, 1, 27, 0), F('Sourdough Slice', 145, 8, 24, 2),
    F('Overnight Oats', 435, 34, 57, 10), F('Greek Yogurt Bowl', 380, 24, 42, 10), F('Halo Top (pint)', 490, 19, 92, 14),
    F('Mediterranean Pasta Bowl', 540, 42, 60, 15), F('Boy Kibble', 520, 40, 45, 15),
    F('Mother Earth Bowl', 540, 48, 55, 14), F('Glow Bowl', 575, 46, 48, 22),
    F('Peanut Butter + Rice Cakes (2 cakes + 1 tbsp PB)', 200, 6, 22, 8),
    F('Muscle Milk Mass Gainer (2 scoops)', 325, 16, 54, 4),
    F('Chicken Taco Bowl', 580, 41, 83, 10), F('Ground Beef & Potatoes', 566, 44, 48, 21),
    F('David Protein Bar', 150, 28, 13, 2), F('Beef Jerky', 90, 14, 9, 1), F('Protein Ice Cream', 140, 10, 6, 8),
    F('Think! Protein Bar', 240, 20, 24, 8), F('Cottage cheese 2% (1/2 cup)', 80, 14, 3, 3),
    F('Greek yogurt 0% vanilla (3/4 cup)', 130, 14, 17, 0), F('Granola', 130, 3, 18, 6),
    F('Olive oil (1 tbsp)', 120, 0, 0, 14), F('Broccoli (1 cup)', 31, 3, 6, 0), F('Egg', 70, 6, 0, 5)
  ];

  // Starting points, from the Meal Plan Examples page in Notion.
  var TEMPLATES = [
    { goal:'cut', title:'Cut · shake breakfast', blurb:'Shake + banana (or fast), pasta bowl, Boy Kibble, a sweet. About 1,700 kcal.',
      meals:[
        M('Breakfast', [F('Protein Shake',160,30,5,3), F('Banana',105,1,27,0)], [F('Fast',0,0,0,0)]),
        M('Lunch', [F('Mediterranean Pasta Bowl',540,42,60,15)]),
        M('Dinner', [F('Boy Kibble',520,40,45,15)]),
        M('Sweets', [F('Greek Yogurt Bowl',380,24,42,10)], [F('Halo Top (pint)',490,19,92,14)])
      ] },
    { goal:'cut', title:'Cut · oats & taco bowl', blurb:'Overnight oats, chicken taco bowl, beef & potatoes, protein snacks. About 1,850 kcal.',
      meals:[
        M('Breakfast', [F('Overnight Oats with Banana',404,27,59,8)], [F('Greek Yogurt + Granola',155,16,18,2)]),
        M('Lunch', [F('Chicken Taco Bowl',580,41,83,10)]),
        M('Dinner', [F('Ground Beef & Potatoes',566,44,48,21)]),
        M('Snacks', [F('David Protein Bar',150,28,13,2)], [F('Beef Jerky',90,14,9,1)]),
        M('Sweets', [F('Protein Shake',150,30,4,3)], [F('Protein Ice Cream',140,10,6,8)])
      ] },
    { goal:'maintain', title:'Maintenance · pancakes & rice bowls', blurb:'Protein pancakes, chicken & rice, beef & beans, a sweet. About 1,900 kcal.',
      meals:[
        M('Breakfast', [F('Protein pancakes + 1/2 banana + whey with almond milk',493,47,60,7)]),
        M('Lunch', [F('Puerto Rican rice + chicken with beans',677,53,44,17)]),
        M('Dinner', [F('Rice, ground beef and beans',580,58,61,9)]),
        M('Sweets', [F('Keto Pint chocolate caramel bar',150,3,12,14)])
      ] },
    { goal:'bulk', title:'Bulk · 2,850', blurb:'Oats + sourdough, a bowl, Boy Kibble, pre/post-workout snacks, a sweet. About 2,850 kcal.',
      meals:[
        M('Breakfast', [F('Overnight Oats',435,34,57,10), F('Sourdough Slice',145,8,24,2), F('Sourdough Slice',145,8,24,2)]),
        M('Lunch', [F('Mother Earth Bowl',540,48,55,14)], [F('Glow Bowl',575,46,48,22)]),
        M('Dinner', [F('Boy Kibble',520,40,45,15)]),
        M('Snacks', [F('Protein Shake',160,30,5,3), F('Peanut Butter + Rice Cakes (pre-workout)',200,6,22,8), F('Muscle Milk Mass Gainer, 2 scoops (post-workout)',325,16,54,4)]),
        M('Sweets', [F('Greek Yogurt Bowl',380,24,42,10)], [F('Halo Top (pint)',490,19,92,14)])
      ] },
    { goal:'bulk', title:'Bulk · 2,400 itemized', blurb:'Every ingredient weighed out, with targets set. About 2,400 kcal.',
      targets:{ kcal:2400, p:144, c:276, f:80 },
      meals:[
        M('Breakfast', [F('Sourdough slice',170,7,32,2), F('Cottage cheese 2% (1/2 cup)',80,14,3,3), F('Greek yogurt 0% vanilla (3/4 cup)',130,14,17,0), F('Frozen triple berry (1/4 cup)',20,0,5,0), F('Granola',130,3,18,6), F('Chocolate protein shake (1 bottle)',190,30,12,4)]),
        M('Lunch', [F('Chicken machaca (1 1/4 cup)',245,42,9,2), F('Flour tortillas (2)',200,6,34,6), F('Cottage cheese 2% (3/4 cup)',120,21,5,4)]),
        M('Dinner', [F('Beef pasta bowl',603,33,78,16), F('Broccoli (1 cup)',31,3,6,0), F('Olive oil (1 tbsp)',120,0,0,14)]),
        M('Snacks', [F('Chex Mix (1/2 cup)',130,2,22,4), F('Clif Mini peanut butter bar',110,5,17,3), F('Hummus (4 tbsp)',120,4,8,8), F('Bell pepper (1/2 medium)',19,1,4,0)])
      ] }
  ];

  var st = { clientId:null, isCoach:false, userId:null, plans:[], activeId:null, newOpen:false, newGoal:'cut', newStart:'blank', timers:{} };

  function $(id){ return document.getElementById(id); }
  function esc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){ return { '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]; }); }
  function clone(o){ return JSON.parse(JSON.stringify(o)); }
  function num(v){ return typeof v === 'number' && isFinite(v) ? v : null; }
  function round(n){ return Math.round(n * 10) / 10; }
  function fmt(n){ return Math.round(n).toLocaleString(); }
  function active(){ return st.plans.filter(function(p){ return p.id === st.activeId; })[0] || null; }

  // ─── Math ──────────────────────────────────────────────────────────
  function itemKcal(it){
    var k = num(it.kcal);
    if (k != null) return k;
    return 4 * (num(it.p) || 0) + 4 * (num(it.c) || 0) + 9 * (num(it.f) || 0);
  }
  function sum(items){
    var t = { kcal:0, p:0, c:0, f:0 };
    (items || []).forEach(function(it){ t.kcal += itemKcal(it); t.p += num(it.p) || 0; t.c += num(it.c) || 0; t.f += num(it.f) || 0; });
    return t;
  }
  function dayTotal(plan){
    var t = { kcal:0, p:0, c:0, f:0 };
    (plan.meals || []).forEach(function(m){
      var s = sum(m.options && m.options[0] ? m.options[0].items : []);
      t.kcal += s.kcal; t.p += s.p; t.c += s.c; t.f += s.f;
    });
    return t;
  }
  function macroLine(t){ return fmt(t.kcal) + ' kcal · ' + fmt(t.p) + 'P / ' + fmt(t.c) + 'C / ' + fmt(t.f) + 'F'; }

  // ─── Rendering ─────────────────────────────────────────────────────
  function renderChips(){
    var h = st.plans.map(function(p){
      return '<button type="button" class="mp-chip' + (p.id === st.activeId && !st.newOpen ? ' is-active' : '') + '" data-plan="' + esc(p.id) + '">'
        + '<i class="mp-goal-dot g-' + esc(p.goal) + '"></i><span>' + esc(p.title || 'Meal plan') + '</span></button>';
    }).join('');
    h += '<button type="button" class="mp-chip mp-chip--add' + (st.newOpen ? ' is-active' : '') + '" data-new>+ New meal plan</button>';
    $('mpPlans').innerHTML = h;
  }

  function renderNew(){
    var box = $('mpNew');
    box.hidden = !st.newOpen;
    if (!st.newOpen) { box.innerHTML = ''; return; }
    var h = '<div class="mp-new"><h3>What’s this plan for?</h3><div class="mp-new-goals">';
    Object.keys(GOALS).forEach(function(g){
      h += '<button type="button" class="mp-goal-btn' + (st.newGoal === g ? ' is-active' : '') + '" data-new-goal="' + g + '">'
        + '<b><i class="mp-goal-dot g-' + g + '"></i>' + GOALS[g].label + '</b><small>' + esc(GOALS[g].hint) + '</small></button>';
    });
    h += '</div><h3 style="margin-top:18px;">Start from</h3><div class="mp-starts">';
    var opts = [{ id:'blank', title:'A blank day', blurb:'Breakfast, lunch, dinner and snacks, ready to fill in.' }]
      .concat(TEMPLATES.map(function(t, i){ return { id:'t' + i, title:t.title, blurb:t.blurb, goal:t.goal }; })
        .filter(function(t){ return t.goal === st.newGoal; }));
    if (!opts.some(function(o){ return o.id === st.newStart; })) st.newStart = 'blank';
    opts.forEach(function(o){
      h += '<label class="mp-start"><input type="radio" name="mpStart" value="' + o.id + '"' + (st.newStart === o.id ? ' checked' : '') + '>'
        + '<span><b>' + esc(o.title) + '</b><small>' + esc(o.blurb) + '</small></span></label>';
    });
    h += '</div><div class="mp-new-actions"><button type="button" class="rt-btn rt-btn--primary" data-create>Create plan</button>'
      + (st.plans.length ? '<button type="button" class="rt-btn" data-cancel-new>Cancel</button>' : '') + '</div></div>';
    box.innerHTML = h;
  }

  function numInput(val, path, placeholder, label){
    return '<input class="mp-num" type="number" inputmode="decimal" step="any" min="0" data-path="' + path + '" value="' + (num(val) != null ? esc(val) : '') + '"'
      + (placeholder != null ? ' placeholder="' + esc(placeholder) + '"' : '') + ' aria-label="' + esc(label) + '">';
  }

  function statHtml(key, label, unit, total, target){
    var pct = target ? Math.min(100, total / target * 100) : 0;
    var over = target && total > target * 1.05;
    return '<div class="mp-stat"><div class="mp-stat-label">' + label + '</div>'
      + '<div class="mp-stat-val" data-total="' + key + '">' + fmt(total) + (unit ? '<small> ' + unit + '</small>' : '') + '</div>'
      + '<div class="mp-bar"' + (target ? '' : ' hidden') + ' data-bar="' + key + '"><i class="' + (over ? 'is-over' : '') + '" style="width:' + pct + '%"></i></div>'
      + '<label class="mp-stat-target">Target ' + numInput(target, 'targets.' + key, '—', label + ' target') + '</label></div>';
  }

  function renderEditor(){
    var plan = active(), box = $('mpEditor');
    if (!plan || st.newOpen) { box.innerHTML = ''; return; }
    var t = dayTotal(plan), tg = plan.targets || {};
    var h = '<div class="mp-top"><input class="mp-title" data-path="title" value="' + esc(plan.title) + '" aria-label="Plan name">'
      + '<div class="rt-seg" role="tablist" aria-label="Goal">';
    Object.keys(GOALS).forEach(function(g){
      h += '<button type="button" class="rt-seg-btn' + (plan.goal === g ? ' is-active' : '') + '" data-goal="' + g + '">' + GOALS[g].label + '</button>';
    });
    h += '</div><div class="mp-tools"><button type="button" class="mp-mini" data-duplicate>Duplicate</button>'
      + '<button type="button" class="mp-mini mp-mini--danger" data-delete>Delete</button></div></div>'
      + '<p class="mp-hint">' + esc(GOALS[plan.goal].hint) + ' Need targets? <a href="/macro/" target="_blank" rel="noopener">Work them out with the macro calculator</a>.</p>';

    h += '<div class="mp-targets">'
      + statHtml('kcal', 'Calories', 'kcal', t.kcal, num(tg.kcal))
      + statHtml('p', 'Protein', 'g', t.p, num(tg.p))
      + statHtml('c', 'Carbs', 'g', t.c, num(tg.c))
      + statHtml('f', 'Fat', 'g', t.f, num(tg.f))
      + '</div>';

    h += '<div class="mp-meals">';
    (plan.meals || []).forEach(function(m, mi){
      var first = sum(m.options[0] ? m.options[0].items : []);
      h += '<div class="mp-meal"><div class="mp-meal-head">'
        + '<input class="mp-meal-name" data-path="meals.' + mi + '.name" value="' + esc(m.name) + '" aria-label="Meal name">'
        + '<span class="mp-meal-sum" data-meal-sum="' + mi + '">' + fmt(first.kcal) + ' kcal</span>'
        + '<button type="button" class="mp-x" data-del-meal="' + mi + '" title="Remove ' + esc(m.name || 'meal') + '" aria-label="Remove meal">×</button></div>';
      m.options.forEach(function(o, oi){
        if (oi > 0) h += '<div class="mp-or">OR</div>';
        h += '<div class="mp-grid mp-grid-head"><span>Food</span><span>kcal</span><span>P</span><span>C</span><span>F</span><span></span></div>';
        o.items.forEach(function(it, ii){
          var base = 'meals.' + mi + '.options.' + oi + '.items.' + ii + '.';
          var calc = 4 * (num(it.p) || 0) + 4 * (num(it.c) || 0) + 9 * (num(it.f) || 0);
          h += '<div class="mp-grid">'
            + '<input class="mp-food" list="mpFoods" data-path="' + base + 'name" value="' + esc(it.name) + '" placeholder="Food" aria-label="Food">'
            + numInput(it.kcal, base + 'kcal', calc ? Math.round(calc) : 'kcal', 'Calories')
            + numInput(it.p, base + 'p', 'P', 'Protein grams')
            + numInput(it.c, base + 'c', 'C', 'Carb grams')
            + numInput(it.f, base + 'f', 'F', 'Fat grams')
            + '<button type="button" class="mp-x" data-del-item="' + mi + '.' + oi + '.' + ii + '" aria-label="Remove food">×</button></div>';
        });
        var os = sum(o.items);
        h += '<div class="mp-opt-foot"><span>'
          + '<button type="button" class="mp-link" data-add-item="' + mi + '.' + oi + '">+ Add food</button>'
          + (oi > 0 ? ' &nbsp; <button type="button" class="mp-link mp-link--muted" data-del-opt="' + mi + '.' + oi + '">Remove this option</button>' : '')
          + '</span><span class="mp-opt-sum" data-opt-sum="' + mi + '.' + oi + '">' + macroLine(os) + '</span></div>';
      });
      h += '<div class="mp-opt-foot"><button type="button" class="mp-link mp-link--muted" data-add-opt="' + mi + '">+ Add an “OR” option</button></div></div>';
    });
    h += '</div><div class="mp-add-meal"><span>Add a meal:</span>';
    MEAL_NAMES.forEach(function(n){ h += '<button type="button" class="mp-mini" data-add-meal="' + esc(n) + '">' + esc(n) + '</button>'; });
    h += '<button type="button" class="mp-mini" data-add-meal="">Other…</button></div>';

    h += '<label class="mp-label" for="mpNotes">Notes</label>'
      + '<textarea class="mp-notes" id="mpNotes" data-path="notes" placeholder="Travel days, eating out, swaps, timing around workouts…">' + esc(plan.notes) + '</textarea>'
      + '<p class="mp-hint" style="font-size:13px;">Totals count the first option of each meal. “OR” options are swaps. Leave kcal blank and it’s worked out from P/C/F.</p>'
      + '<p class="mp-save" id="mpSave" role="status"></p>';
    box.innerHTML = h;
  }

  function render(){ renderChips(); renderNew(); renderEditor(); }

  // Totals only — leaves inputs (and the cursor) alone while typing.
  function refreshTotals(){
    var plan = active(); if (!plan) return;
    var t = dayTotal(plan), tg = plan.targets || {}, root = $('mpEditor');
    ['kcal','p','c','f'].forEach(function(k){
      var el = root.querySelector('[data-total="' + k + '"]');
      if (el) el.innerHTML = fmt(t[k]) + '<small> ' + (k === 'kcal' ? 'kcal' : 'g') + '</small>';
      var bar = root.querySelector('[data-bar="' + k + '"]'), target = num(tg[k]);
      if (bar) {
        bar.hidden = !target;
        var i = bar.querySelector('i');
        i.style.width = (target ? Math.min(100, t[k] / target * 100) : 0) + '%';
        i.classList.toggle('is-over', !!target && t[k] > target * 1.05);
      }
    });
    (plan.meals || []).forEach(function(m, mi){
      var el = root.querySelector('[data-meal-sum="' + mi + '"]');
      if (el) el.textContent = fmt(sum(m.options[0] ? m.options[0].items : []).kcal) + ' kcal';
      m.options.forEach(function(o, oi){
        var os = root.querySelector('[data-opt-sum="' + mi + '.' + oi + '"]');
        if (os) os.textContent = macroLine(sum(o.items));
      });
    });
  }

  // ─── Editing ───────────────────────────────────────────────────────
  function setPath(obj, path, val){
    var keys = path.split('.'), o = obj;
    for (var i = 0; i < keys.length - 1; i++) {
      if (o[keys[i]] == null || typeof o[keys[i]] !== 'object') o[keys[i]] = {};
      o = o[keys[i]];
    }
    o[keys[keys.length - 1]] = val;
  }
  function saveMsg(msg, isError){ var el = $('mpSave'); if (el) { el.textContent = msg || ''; el.classList.toggle('is-error', !!isError); } }

  function queueSave(plan){
    clearTimeout(st.timers[plan.id]);
    saveMsg('Saving…');
    st.timers[plan.id] = setTimeout(function(){ save(plan); }, 700);
  }
  async function save(plan){
    delete st.timers[plan.id];
    var r = await sb.from('client_meal_plans').update({
      title: plan.title || 'Meal plan', goal: plan.goal, targets: plan.targets || {}, meals: plan.meals || [], notes: plan.notes || ''
    }).eq('id', plan.id);
    if (plan.id === st.activeId) saveMsg(r.error ? 'Couldn’t save: ' + r.error.message : 'Saved.', !!r.error);
  }
  // Leaving the page with a save still waiting: send it now.
  window.addEventListener('pagehide', function(){
    Object.keys(st.timers).forEach(function(id){
      clearTimeout(st.timers[id]);
      var p = st.plans.filter(function(x){ return x.id === id; })[0];
      if (p) save(p);
    });
  });

  function onInput(e){
    var el = e.target, path = el.getAttribute && el.getAttribute('data-path');
    var plan = active();
    if (!path || !plan) return;
    var val = el.type === 'number' ? (el.value === '' ? null : Math.max(0, round(parseFloat(el.value)))) : el.value;
    if (el.type === 'number' && val != null && !isFinite(val)) val = null;
    setPath(plan, path, val);
    if (path === 'title') renderChips();
    // Picking a known food fills in its numbers (only the blank ones).
    var m = path.match(/^(meals\.\d+\.options\.\d+\.items\.\d+)\.name$/);
    if (m) {
      var food = FOODS.filter(function(f){ return f.name.toLowerCase() === String(val).trim().toLowerCase(); })[0];
      if (food) {
        var keys = m[1].split('.'), it = plan.meals[+keys[1]].options[+keys[3]].items[+keys[5]];
        if (['kcal','p','c','f'].every(function(k){ return num(it[k]) == null; })) {
          ['kcal','p','c','f'].forEach(function(k){ it[k] = food[k]; });
          renderEditor();
          var again = $('mpEditor').querySelector('[data-path="' + path + '"]');
          if (again) { again.focus(); var n = again.value.length; try { again.setSelectionRange(n, n); } catch (err) {} }
        }
      }
    }
    // Typing macros changes the kcal placeholder for that row.
    var mm = path.match(/^(meals\.\d+\.options\.\d+\.items\.\d+)\.(p|c|f)$/);
    if (mm) {
      var k2 = mm[1].split('.'), row = plan.meals[+k2[1]].options[+k2[3]].items[+k2[5]];
      var kc = $('mpEditor').querySelector('[data-path="' + mm[1] + '.kcal"]');
      var calc = 4 * (num(row.p) || 0) + 4 * (num(row.c) || 0) + 9 * (num(row.f) || 0);
      if (kc) kc.placeholder = calc ? Math.round(calc) : 'kcal';
    }
    refreshTotals();
    queueSave(plan);
  }

  function idx(s){ return String(s).split('.').map(Number); }

  async function onClick(e){
    var b = e.target.closest('button'); if (!b) return;
    var plan = active();

    if (b.hasAttribute('data-plan')) { st.activeId = b.getAttribute('data-plan'); st.newOpen = false; render(); return; }
    if (b.hasAttribute('data-new')) { st.newOpen = true; render(); return; }
    if (b.hasAttribute('data-cancel-new')) { st.newOpen = false; render(); return; }
    if (b.hasAttribute('data-new-goal')) { st.newGoal = b.getAttribute('data-new-goal'); renderNew(); return; }
    if (b.hasAttribute('data-create')) { await createPlan(b); return; }
    if (!plan) return;

    if (b.hasAttribute('data-goal')) { plan.goal = b.getAttribute('data-goal'); render(); queueSave(plan); return; }
    if (b.hasAttribute('data-duplicate')) { await insertPlan({ title: plan.title + ' (copy)', goal: plan.goal, targets: clone(plan.targets || {}), meals: clone(plan.meals || []), notes: plan.notes || '' }, b); return; }
    if (b.hasAttribute('data-delete')) {
      if (!confirm('Delete “' + (plan.title || 'Meal plan') + '”? This can’t be undone.')) return;
      clearTimeout(st.timers[plan.id]); delete st.timers[plan.id];
      var r = await sb.from('client_meal_plans').delete().eq('id', plan.id);
      if (r.error) { saveMsg('Couldn’t delete: ' + r.error.message, true); return; }
      st.plans = st.plans.filter(function(p){ return p.id !== plan.id; });
      st.activeId = st.plans.length ? st.plans[st.plans.length - 1].id : null;
      st.newOpen = !st.plans.length;
      render(); return;
    }

    var changed = true, focus = null;
    if (b.hasAttribute('data-add-meal')) {
      var name = b.getAttribute('data-add-meal');
      if (!name) { name = prompt('Name this meal', 'Meal'); if (name == null) return; name = name.trim() || 'Meal'; }
      plan.meals.push({ name:name, options:[{ items:[F('', null, null, null, null)] }] });
      focus = 'meals.' + (plan.meals.length - 1) + '.options.0.items.0.name';
    } else if (b.hasAttribute('data-del-meal')) {
      var mi = +b.getAttribute('data-del-meal');
      var meal = plan.meals[mi];
      var hasFood = meal.options.some(function(o){ return o.items.some(function(it){ return it.name || num(it.kcal) != null; }); });
      if (hasFood && !confirm('Remove ' + (meal.name || 'this meal') + ' and its foods?')) return;
      plan.meals.splice(mi, 1);
    } else if (b.hasAttribute('data-add-item')) {
      var a = idx(b.getAttribute('data-add-item'));
      var items = plan.meals[a[0]].options[a[1]].items;
      items.push(F('', null, null, null, null));
      focus = 'meals.' + a[0] + '.options.' + a[1] + '.items.' + (items.length - 1) + '.name';
    } else if (b.hasAttribute('data-del-item')) {
      var d = idx(b.getAttribute('data-del-item'));
      var its = plan.meals[d[0]].options[d[1]].items;
      its.splice(d[2], 1);
      if (!its.length) its.push(F('', null, null, null, null));
    } else if (b.hasAttribute('data-add-opt')) {
      var ao = +b.getAttribute('data-add-opt');
      plan.meals[ao].options.push({ items:[F('', null, null, null, null)] });
      focus = 'meals.' + ao + '.options.' + (plan.meals[ao].options.length - 1) + '.items.0.name';
    } else if (b.hasAttribute('data-del-opt')) {
      var dO = idx(b.getAttribute('data-del-opt'));
      plan.meals[dO[0]].options.splice(dO[1], 1);
    } else changed = false;

    if (changed) {
      renderEditor();
      if (focus) { var f = $('mpEditor').querySelector('[data-path="' + focus + '"]'); if (f) f.focus(); }
      queueSave(plan);
    }
  }

  function blankMeals(){
    return ['Breakfast','Lunch','Dinner','Snacks'].map(function(n){ return { name:n, options:[{ items:[F('', null, null, null, null)] }] }; });
  }

  async function createPlan(btn){
    var start = (document.querySelector('input[name="mpStart"]:checked') || {}).value || 'blank';
    var goal = st.newGoal, t = start === 'blank' ? null : TEMPLATES[+start.slice(1)];
    var count = st.plans.filter(function(p){ return p.goal === goal; }).length;
    await insertPlan({
      title: t ? t.title : GOALS[goal].label + ' plan' + (count ? ' ' + (count + 1) : ''),
      goal: goal,
      targets: t && t.targets ? clone(t.targets) : {},
      meals: t ? clone(t.meals) : blankMeals(),
      notes: ''
    }, btn);
  }

  async function insertPlan(row, btn){
    if (btn) btn.disabled = true;
    row.client_id = st.clientId;
    row.created_by = st.userId;
    var r = await sb.from('client_meal_plans').insert(row).select('*').single();
    if (btn) btn.disabled = false;
    if (r.error) { alert('Couldn’t create the plan: ' + r.error.message); return; }
    st.plans.push(normalize(r.data));
    st.activeId = r.data.id; st.newOpen = false;
    render();
    var title = $('mpEditor').querySelector('.mp-title'); if (title) { title.focus(); title.select(); }
  }

  function normalize(p){
    p.targets = p.targets && typeof p.targets === 'object' ? p.targets : {};
    p.meals = (Array.isArray(p.meals) ? p.meals : []).map(function(m){
      var opts = (Array.isArray(m.options) ? m.options : []).map(function(o){ return { items: Array.isArray(o.items) && o.items.length ? o.items : [F('', null, null, null, null)] }; });
      return { name: m.name || '', options: opts.length ? opts : [{ items:[F('', null, null, null, null)] }] };
    });
    if (!GOALS[p.goal]) p.goal = 'cut';
    p.notes = p.notes || '';
    return p;
  }

  function gate(html){ $('mpGate').hidden = false; $('mpGate').innerHTML = html; $('mpPlans').hidden = true; }

  async function init(){
    $('mpFoods').innerHTML = FOODS.map(function(f){ return '<option value="' + esc(f.name) + '">' + esc(fmt(f.kcal) + ' kcal · ' + f.p + 'P / ' + f.c + 'C / ' + f.f + 'F') + '</option>'; }).join('');
    var { data } = await sb.auth.getSession();
    var user = data && data.session && data.session.user;
    if (!user) { gate('<a href="../" style="color:#071f35;font-weight:800;">Sign in to the client portal</a> to see your meal plans.'); return; }
    st.userId = user.id;
    var { data: profile } = await sb.from('profiles').select('role').eq('id', user.id).maybeSingle();
    st.isCoach = (profile && profile.role === 'coach') || user.email === COACH_EMAIL;
    var param = new URLSearchParams(location.search).get('client');
    if (st.isCoach && !param) { gate('Open a client’s Body page from their portal to see their meal plans.'); return; }
    st.clientId = st.isCoach ? param : user.id;
    if (st.isCoach) $('mpSub').textContent = 'This client’s meal plans. You and they can both edit them. Make one for a cut, a bulk or maintenance.';

    var r = await sb.from('client_meal_plans').select('*').eq('client_id', st.clientId).order('created_at');
    if (r.error) {
      gate(st.isCoach ? 'Run scripts/client_meal_plans.sql in Supabase to turn on meal plans.' : 'Meal plans aren’t switched on yet.');
      return;
    }
    st.plans = (r.data || []).map(normalize);
    st.activeId = st.plans.length ? st.plans[0].id : null;
    st.newOpen = !st.plans.length;
    render();

    var section = $('mpSection');
    section.addEventListener('input', onInput);
    section.addEventListener('change', function(e){
      if (e.target.getAttribute && e.target.name === 'mpStart') { st.newStart = e.target.value; return; }
      onInput(e);
    });
    section.addEventListener('click', onClick);
  }
  init();
})();
