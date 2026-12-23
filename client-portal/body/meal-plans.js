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
//
// Targets: a plan follows the client's profile targets (client_nutrition_targets,
// saved from the macro calculator: scripts/client_nutrition_targets.sql) unless
// it sets its own. targets.linked: true = follow the profile, false = use the
// plan's own numbers; unset = follow the profile when the plan has no numbers.
// This file also draws the nutrition profile card at the top of the Body page,
// and exports a plan to print, PDF or PNG.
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
  var MEAL_NAMES = ['Breakfast','Lunch','Dinner','Snacks','Dessert','Pre-workout','Post-workout'];
  var MATRIX = '../../meal-prep-matrix/';
  // slotOf('Sweets') → 'Dessert' etc. (meal-prep-matrix/mpm-store.js, loaded before this file).
  function slotOf(n){ return window.MPMStore ? window.MPMStore.slotOf(n) : null; }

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
        M('Dessert', [F('Greek Yogurt Bowl',380,24,42,10)], [F('Halo Top (pint)',490,19,92,14)])
      ] },
    { goal:'cut', title:'Cut · oats & taco bowl', blurb:'Overnight oats, chicken taco bowl, beef & potatoes, protein snacks. About 1,850 kcal.',
      meals:[
        M('Breakfast', [F('Overnight Oats with Banana',404,27,59,8)], [F('Greek Yogurt + Granola',155,16,18,2)]),
        M('Lunch', [F('Chicken Taco Bowl',580,41,83,10)]),
        M('Dinner', [F('Ground Beef & Potatoes',566,44,48,21)]),
        M('Snacks', [F('David Protein Bar',150,28,13,2)], [F('Beef Jerky',90,14,9,1)]),
        M('Dessert', [F('Protein Shake',150,30,4,3)], [F('Protein Ice Cream',140,10,6,8)])
      ] },
    { goal:'maintain', title:'Maintenance · pancakes & rice bowls', blurb:'Protein pancakes, chicken & rice, beef & beans, a sweet. About 1,900 kcal.',
      meals:[
        M('Breakfast', [F('Protein pancakes + 1/2 banana + whey with almond milk',493,47,60,7)]),
        M('Lunch', [F('Puerto Rican rice + chicken with beans',677,53,44,17)]),
        M('Dinner', [F('Rice, ground beef and beans',580,58,61,9)]),
        M('Dessert', [F('Keto Pint chocolate caramel bar',150,3,12,14)])
      ] },
    { goal:'bulk', title:'Bulk · 2,850', blurb:'Oats + sourdough, a bowl, Boy Kibble, pre/post-workout snacks, a sweet. About 2,850 kcal.',
      meals:[
        M('Breakfast', [F('Overnight Oats',435,34,57,10), F('Sourdough Slice',145,8,24,2), F('Sourdough Slice',145,8,24,2)]),
        M('Lunch', [F('Mother Earth Bowl',540,48,55,14)], [F('Glow Bowl',575,46,48,22)]),
        M('Dinner', [F('Boy Kibble',520,40,45,15)]),
        M('Snacks', [F('Protein Shake',160,30,5,3)]),
        M('Pre-workout', [F('Peanut Butter + Rice Cakes',200,6,22,8)]),
        M('Post-workout', [F('Muscle Milk Mass Gainer, 2 scoops',325,16,54,4)]),
        M('Dessert', [F('Greek Yogurt Bowl',380,24,42,10)], [F('Halo Top (pint)',490,19,92,14)])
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

  var st = { paste:false, pasteText:'', cbPick:null, cbTab:null, clientId:null, isCoach:false, userId:null, plans:[], activeId:null, newOpen:false, newGoal:'cut', newStart:'blank', timers:{},
    profile:null, profileReady:false, clientName:'', exportOpen:false, recipes:[], foods:null, chats:{}, helpBusy:false };

  var MACROS = [
    { k:'kcal', label:'Calories', unit:'kcal', color:'#77d770' },
    { k:'p', label:'Protein', unit:'g', color:'#2a9df0' },
    { k:'c', label:'Carbs', unit:'g', color:'#ffbd59' },
    { k:'f', label:'Fat', unit:'g', color:'#f02348' }
  ];
  var PROFILE_GOAL = {
    lose:     { label:'Cutting',     color:'#2a9df0', plan:'cut' },
    maintain: { label:'Maintaining', color:'#77d770', plan:'maintain' },
    gain:     { label:'Bulking',     color:'#f58b1c', plan:'bulk' }
  };
  var ACTIVITY = { sedentary:'Sedentary', light:'Light', moderate:'Moderate', active:'Active', veryActive:'Very active' };
  var ICON = {
    share: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 10V2M5 5l3-3 3 3M3 9v4h10V9"/></svg>',
    copy:  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="5" width="9" height="9" rx="2"/><path d="M11 5V3a1 1 0 0 0-1-1H3a1 1 0 0 0-1 1v7a1 1 0 0 0 1 1h2"/></svg>',
    trash: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M3 4h10M6 4V2.5h4V4M4.5 4l.6 9.5h5.8l.6-9.5"/></svg>',
    book:  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><path d="M3 12V4.5a2 2 0 0 1 2-2h7.5V10H5a2 2 0 0 0-2 2 2 2 0 0 0 2 2h7.5"/></svg>',
    bookOn:'<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3 12V4.5a2 2 0 0 1 2-2h7.5V10H5a2 2 0 0 0-2 2z" fill="currentColor"/><path d="M3 12a2 2 0 0 0 2 2h7.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>'
  };

  // ─── Profile targets ───────────────────────────────────────────────
  function profileTargets(){
    var p = st.profile;
    return p && num(p.kcal) ? { kcal:p.kcal, p:num(p.protein), c:num(p.carbs), f:num(p.fat) } : null;
  }
  function hasOwnTargets(tg){ return ['kcal','p','c','f'].some(function(k){ return num(tg && tg[k]) != null; }); }
  function targetMode(plan){
    var tg = plan.targets || {};
    if (tg.linked === true) return 'profile';
    if (tg.linked === false) return 'custom';
    return hasOwnTargets(tg) ? 'custom' : 'profile';
  }
  function effTargets(plan){
    var pt = profileTargets();
    return targetMode(plan) === 'profile' && pt ? pt : (plan.targets || {});
  }
  function macroUrl(){ return '../../macro/' + (st.isCoach ? '?client=' + encodeURIComponent(st.clientId) : ''); }
  function savedOn(iso){ try { return new Date(iso).toLocaleDateString(undefined, { month:'short', day:'numeric', year:'numeric' }); } catch (e) { return ''; } }

  function $(id){ return document.getElementById(id); }
  function esc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){ return { '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]; }); }
  function clone(o){ return JSON.parse(JSON.stringify(o)); }
  function num(v){ return typeof v === 'number' && isFinite(v) ? v : null; }
  function round(n){ return Math.round(n * 10) / 10; }
  function fmt(n){ return Math.round(n).toLocaleString(); }
  function matrixUrl(plan, meal){
    var q = ['plan=' + encodeURIComponent(plan.id)];
    if (meal) q.push('meal=' + encodeURIComponent(meal));
    if (st.isCoach) q.push('client=' + encodeURIComponent(st.clientId));
    return MATRIX + '?' + q.join('&');
  }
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

  // ─── Cook Book (cookbook.js: window.CCCookbook) ────────────────────
  // "+ From my Cook Book" under a meal opens a picker of the client's Cook
  // Book; the book button in a food row saves that food to the Cook Book.
  function cookbook(){ var cb = window.CCCookbook; return cb && cb.ready() ? cb : null; }
  function cbSaveBtn(it, key){
    var cb = cookbook();
    if (!cb || !String(it.name || '').trim()) return '';
    var on = cb.has(it.name);
    return '<button type="button" class="mp-cb-save' + (on ? ' is-on' : '') + '" data-cb-save="' + key + '" title="' + (on ? 'In your Cook Book: open it' : 'Save to Cook Book') + '" aria-label="' + (on ? 'Open ' + esc(it.name) + ' in your Cook Book' : 'Save ' + esc(it.name) + ' to your Cook Book') + '">' + (on ? ICON.bookOn : ICON.book) + '</button>';
  }
  function cbPickHead(){ return '<div class="mp-cbpick-head"><b>Pick from your Cook Book</b><button type="button" class="mp-x" data-cb-pick-close aria-label="Close">×</button></div>'; }
  function cbPickerHtml(meal){
    var cb = cookbook();
    if (!cb) return cbPickHead() + '<p class="mp-cbpick-empty">Loading your Cook Book…</p>';
    var secs = cb.sections().filter(function(s){ return s.meals.length; });
    if (!secs.length) return cbPickHead() + '<p class="mp-cbpick-empty">Your Cook Book is empty. Add meals in the Cook Book tab, or save a food here with the book button in its row.</p>';
    if (!st.cbTab || !secs.some(function(s){ return s.id === st.cbTab; })) {
      var slot = slotOf(meal.name), want = String(meal.name || '').trim().toLowerCase();
      var match = secs.filter(function(s){ return s.name.trim().toLowerCase() === want || (slot && slotOf(s.name) === slot); })[0];
      st.cbTab = (match || secs[0]).id;
    }
    var sec = secs.filter(function(s){ return s.id === st.cbTab; })[0];
    var inPlan = {}, opt = st.cbPick ? idx(st.cbPick) : null, pl = active();
    if (opt && pl && pl.meals[opt[0]] && pl.meals[opt[0]].options[opt[1]]) pl.meals[opt[0]].options[opt[1]].items.forEach(function(it){ if (it.cb) inPlan[it.cb] = 1; });
    return cbPickHead()
      + '<div class="mp-cbtabs">' + secs.map(function(s){ return '<button type="button" class="' + (s.id === sec.id ? 'is-on' : '') + '" data-cb-tab="' + esc(s.id) + '">' + esc(s.name) + '<small>' + s.meals.length + '</small></button>'; }).join('') + '</div>'
      + sec.meals.map(function(m){
          var line = [num(m.kcal) != null ? fmt(m.kcal) + ' kcal' : '', ['p','c','f'].filter(function(k){ return num(m[k]) != null; }).map(function(k){ return round(m[k]) + k.toUpperCase(); }).join(' / ')].filter(Boolean).join(' · ');
          return '<div class="mp-cbrow"><button type="button" class="mp-link mp-cbname" data-cb-view="' + esc(m.id) + '" title="See the recipe">' + esc(m.name) + '</button><small>' + esc(line) + '</small>'
            + (inPlan[m.id] ? '<span class="mp-cbadded">Added ✓</span>' : '<button type="button" class="mp-mini" data-cb-add="' + esc(m.id) + '">Add</button>') + '</div>';
        }).join('');
  }
  function cbFind(id){
    var cb = cookbook(), hit = null;
    if (cb) cb.sections().forEach(function(s){ s.meals.forEach(function(m){ if (m.id === id) hit = m; }); });
    return hit;
  }
  function cbRefresh(){
    var plan = active();
    if (!plan) return;
    var box = document.querySelector('[data-cb-box]');
    if (box && st.cbPick) box.innerHTML = cbPickerHtml(plan.meals[idx(st.cbPick)[0]] || {});
    // Book buttons: only redraw them, so typing elsewhere isn't interrupted.
    document.querySelectorAll('#mpEditor .mp-food-wrap').forEach(function(w){
      var input = w.querySelector('.mp-food'), path = input && input.getAttribute('data-path');
      var m = path && path.match(/^meals\.(\d+)\.options\.(\d+)\.items\.(\d+)\.name$/);
      if (!m) return;
      var o = plan.meals[+m[1]] && plan.meals[+m[1]].options[+m[2]];
      var it = o && o.items[+m[3]];
      if (!it) return;
      var old = w.querySelector('.mp-cb-save'); if (old) old.remove();
      w.insertAdjacentHTML('beforeend', cbSaveBtn(it, m[1] + '.' + m[2] + '.' + m[3]));
    });
  }

  // ─── Rendering ─────────────────────────────────────────────────────
  function renderChips(){
    var h = st.plans.map(function(p){
      return '<button type="button" class="mp-chip' + (p.id === st.activeId && !st.newOpen ? ' is-active' : '') + '" data-plan="' + esc(p.id) + '">'
        + '<i class="mp-goal-dot g-' + esc(p.goal) + '"></i><span>' + esc(p.title || 'Meal plan') + '</span></button>';
    }).join('');
    h += '<button type="button" class="mp-chip mp-chip--add' + (st.newOpen && !st.paste ? ' is-active' : '') + '" data-new>+ New meal plan</button>'
      + '<button type="button" class="mp-chip mp-chip--add' + (st.newOpen && st.paste ? ' is-active' : '') + '" data-paste>Paste a plan</button>';
    $('mpPlans').innerHTML = h;
  }

  // ─── Body stats (from the portal's Profile tab) ────────────────────
  // get_client_profile: filled in by the onboarding form, edited on the
  // portal's Profile tab. The Nutrition card shows the ones behind the targets.
  function profileTabUrl(){ return '../' + (st.isCoach ? '?client=' + encodeURIComponent(st.clientId) : '') + '#profile'; }
  function bodyStats(){
    var b = st.body || {}, P = window.CCProfile;
    function n(v){ return v == null || v === '' || !isFinite(+v) ? null : +v; }
    return { current: n(b.current_weight) != null ? n(b.current_weight) : n(b.weight), start: n(b.weight), goal: n(b.goal_weight),
      height: n(b.height_in), age: P ? P.ageFrom(b.birthday) : null };
  }
  // ─── Nutrition profile card (top of the Nutrition tab) ─────────────
  function renderProfile(){
    var box = $('ntCard'); if (!box || !st.profileReady) return;
    var p = st.profile, who = st.isCoach ? 'their' : 'your', bs = bodyStats();
    var h = '<div class="nt-head"><div><p class="cp-kicker">Nutrition profile</p>'
      + '<h2 class="cp-card-title">' + (p ? 'Current targets' : 'Set ' + who + ' macros') + '</h2></div>'
      + '<div class="nt-actions"><a class="rt-btn' + (p ? '' : ' rt-btn--primary') + '" href="' + macroUrl() + '">' + (p ? 'Recalculate' : 'Calculate ' + (st.isCoach ? 'their' : 'my') + ' macros') + '</a></div></div>';
    if (!p) {
      var have = [];
      if (bs.current != null) have.push('<b>' + fmt(bs.current) + ' lb</b>');
      if (bs.height != null) have.push('<b>' + esc(window.CCProfile.heightText(bs.height)) + '</b>');
      if (bs.age != null) have.push('<b>' + bs.age + ' years old</b>');
      if (bs.goal != null) have.push('goal <b>' + fmt(bs.goal) + ' lb</b>');
      h += '<p class="nt-empty">No calorie or macro targets yet. '
        + (have.length
          ? 'The macro calculator is already filled in with ' + who + ' stats (' + have.join(', ') + '). Pick ' + who + ' activity level, check the numbers and press <b>Save to ' + (st.isCoach ? 'their' : 'my') + ' profile</b>.'
          : 'Add ' + who + ' height, birthday and weights on the <a href="' + profileTabUrl() + '" style="color:#071f35;font-weight:700;">Profile tab</a>, then work out ' + who + ' targets in the macro calculator and press <b>Save to ' + (st.isCoach ? 'their' : 'my') + ' profile</b>.')
        + ' They’ll show here, and meal plans will aim for them.</p>';
      box.innerHTML = h; box.hidden = false; return;
    }
    var s = p.stats || {}, g = PROFILE_GOAL[p.goal] || PROFILE_GOAL.maintain, metric = s.units === 'metric';
    var pace = num(s.weekly_lb) ? (p.goal === 'gain' ? '+' : '−') + (metric ? (s.weekly_lb * 0.4536).toFixed(2) + ' kg' : s.weekly_lb + ' lb') + ' a week' : '';
    var kc = num(p.kcal) || 0;
    function pct(g2, per){ return kc ? Math.round(g2 * per / kc * 100) : 0; }
    h += '<div class="nt-body"><div class="nt-cal">'
      + '<span class="nt-pill"><i style="background:' + g.color + '"></i>' + g.label + (pace ? ' · ' + esc(pace) : '') + '</span>'
      + '<div><div class="nt-kcal">' + fmt(kc) + '<small>kcal / day</small></div>'
      + (num(s.tdee) ? '<div class="nt-kcal-sub">Maintenance about ' + fmt(s.tdee) + ' kcal</div>' : '') + '</div>'
      + '<div class="nt-macros">'
      + [['Protein','protein','#2a9df0',4],['Carbs','carbs','#ffbd59',4],['Fat','fat','#f02348',9]].map(function(m){
          var v = num(p[m[1]]) || 0;
          return '<div class="nt-macro"><span><i style="background:' + m[2] + '"></i>' + m[0] + '</span><b>' + fmt(v) + '<small>g</small></b>'
            + '<span style="letter-spacing:0;text-transform:none;font-weight:700;">' + pct(v, m[3]) + '% of calories</span></div>';
        }).join('')
      + '</div></div>';
    function stat(label, val, unit){
      return '<div class="nt-stat"><dt>' + label + '</dt><dd' + (val == null || val === '' ? ' class="is-empty">—' : '>' + val + (unit ? ' <small>' + unit + '</small>' : '')) + '</dd></div>';
    }
    var w = num(s.weight_lb), hi = num(s.height_in);
    var weight = w ? (metric ? fmt(w * 0.4536) : fmt(w)) : null;
    var height = hi ? (metric ? fmt(hi * 2.54) : Math.floor(hi / 12) + '′ ' + Math.round(hi % 12) + '″') : null;
    var goalW = num(s.target_weight_lb) ? (metric ? fmt(s.target_weight_lb * 0.4536) : fmt(s.target_weight_lb)) : null;
    h += '<dl class="nt-stats" style="margin:0;">'
      + stat('Weight', weight, w ? (metric ? 'kg' : 'lb') : '')
      + stat('Height', height, hi && metric ? 'cm' : '')
      + stat('Age', num(s.age) ? fmt(s.age) : null, '')
      + stat('Sex', s.sex ? (s.sex === 'female' ? 'Female' : 'Male') : null, '')
      + stat('Body fat', num(s.body_fat) ? s.body_fat + '%' : null, '')
      + stat('Activity', ACTIVITY[s.activity] || null, '')
      + stat('BMR', num(s.bmr) ? fmt(s.bmr) : null, 'kcal')
      + (goalW ? stat('Goal weight', goalW, metric ? 'kg' : 'lb') : num(s.target_body_fat) ? stat('Goal body fat', s.target_body_fat + '%', '') : stat('Maintenance', num(s.tdee) ? fmt(s.tdee) : null, 'kcal'))
      + '</dl></div>'
      + '<p class="nt-foot">Saved from the ' + esc(p.source || 'macro calculator') + ' on ' + esc(savedOn(p.updated_at)) + '. Meal plans follow these targets unless a plan sets its own.'
      + (bs.current != null && w && Math.abs(bs.current - w) >= 3
        ? ' <b>' + (st.isCoach ? 'Their' : 'Your') + ' weight has changed since then (' + fmt(w) + ' → ' + fmt(bs.current) + ' lb).</b> <a href="' + macroUrl() + '" style="color:#071f35;font-weight:700;">Recalculate</a> to keep the targets on track.' : '')
      + '</p>';
    box.innerHTML = h; box.hidden = false;
  }

  // ─── New plan ──────────────────────────────────────────────────────
  function renderNew(){
    var box = $('mpNew');
    box.hidden = !st.newOpen;
    if (!st.newOpen) { box.innerHTML = ''; return; }
    if (st.paste) { renderPaste(box); return; }
    var h = '<div class="mp-new"><h3>What’s this plan for?</h3><div class="mp-new-goals">';
    Object.keys(GOALS).forEach(function(g){
      h += '<button type="button" class="mp-goal-btn' + (st.newGoal === g ? ' is-active' : '') + '" data-new-goal="' + g + '" aria-pressed="' + (st.newGoal === g) + '">'
        + '<b><i class="mp-goal-dot g-' + g + '"></i>' + GOALS[g].label + '</b><small>' + esc(GOALS[g].hint) + '</small></button>';
    });
    h += '</div><h3 style="margin-top:22px;">Start from</h3><div class="mp-starts" role="radiogroup" aria-label="Start from">';
    var opts = [{ id:'blank', title:'A blank day', blurb:'Breakfast, lunch, dinner and snacks, ready to fill in.', tag:'Empty' }]
      .concat(TEMPLATES.map(function(t, i){
        return { id:'t' + i, title:t.title, goal:t.goal, tag:'≈ ' + fmt(dayTotal(t).kcal) + ' kcal',
          blurb:t.blurb.replace(/\s*About [\d,]+ kcal\.$/, '') };
      }).filter(function(t){ return t.goal === st.newGoal; }));
    if (!opts.some(function(o){ return o.id === st.newStart; })) st.newStart = 'blank';
    opts.forEach(function(o){
      var on = st.newStart === o.id;
      h += '<label class="mp-start' + (on ? ' is-checked' : '') + '"><input type="radio" name="mpStart" value="' + o.id + '"' + (on ? ' checked' : '') + '>'
        + '<b>' + esc(o.title) + '</b><small>' + esc(o.blurb) + '</small><em>' + esc(o.tag) + '</em></label>';
    });
    var pt = profileTargets();
    h += '</div><p class="mp-new-note">' + (pt
        ? 'Targets: follows ' + (st.isCoach ? 'their' : 'your') + ' profile (' + fmt(pt.kcal) + ' kcal · ' + fmt(pt.p) + 'P / ' + fmt(pt.c) + 'C / ' + fmt(pt.f) + 'F). You can set different ones for this plan.'
        : 'No profile targets yet. <a href="' + macroUrl() + '" style="color:#071f35;font-weight:700;">Work them out in the macro calculator</a>, or type targets into the plan.')
      + '</p><div class="mp-new-actions"><button type="button" class="rt-btn rt-btn--primary" data-create>Create plan</button>'
      + (st.plans.length ? '<button type="button" class="rt-btn" data-cancel-new>Cancel</button>' : '') + '</div></div>';
    box.innerHTML = h;
  }

  // ─── Paste a plan (meal-paste.js reads the text) ───────────────────
  function renderPaste(box){
    box.innerHTML = '<div class="mp-new"><h3><label for="mpPaste">Paste a meal plan</label></h3>'
      + '<p class="mp-new-note" style="margin:0 0 12px;">From a text, a note, an email or a spreadsheet. Meal names, foods, calories and macros are picked out for you to check below.</p>'
      + '<textarea class="mp-notes mp-paste" id="mpPaste" spellcheck="false" placeholder="Breakfast&#10;Protein shake, 160 cal, 30P / 5C / 3F&#10;OR&#10;Greek yogurt bowl, 380 cal&#10;&#10;Lunch&#10;Chicken taco bowl, 580 cal, 41P / 83C / 10F">' + esc(st.pasteText) + '</textarea>'
      + '<div id="mpPasteOut" aria-live="polite"></div></div>';
    renderPasted();
  }
  function readPaste(){
    var res = window.CCMealPaste.parse(st.pasteText);
    // A food we know, typed with no numbers, gets them, as it does when typed by hand.
    res.filled = 0;
    res.plans.forEach(function(p){ p.meals.forEach(function(m){ m.options.forEach(function(o){ o.items.forEach(function(it){
      if (!window.CCMealPaste.isBlank(it)) return;
      var k = it.name.toLowerCase(), f = (st.foods || FOODS).filter(function(x){ return x.name.toLowerCase() === k; })[0];
      if (f && num(f.kcal) != null) { ['kcal','p','c','f'].forEach(function(n){ it[n] = num(f[n]); }); res.filled++; res.blank--; }
    }); }); }); });
    return res;
  }
  function renderPasted(){
    var box = $('mpPasteOut'), res = readPaste(), plan = active(), n = res.plans.length, h = '';
    if (n) {
      h = '<h3 style="margin-top:20px;">Here’s what it says</h3>' + res.plans.map(function(p){
        var tg = p.targets;
        return '<div class="mp-pv">' + (p.title || n > 1 ? '<p class="mp-pv-title">' + esc(p.title || 'Meal plan') + '</p>' : '')
          + '<p class="mp-pv-sum">Day total ' + macroLine(dayTotal(p)) + (tg ? '<br>Targets: ' + MACROS.filter(function(m){ return num(tg[m.k]) != null; }).map(function(m){ return fmt(tg[m.k]) + (m.k === 'kcal' ? ' kcal' : ' g ' + m.label.toLowerCase()); }).join(' · ') : '') + '</p>'
          + p.meals.map(function(m){
              return '<h4>' + esc(m.name) + '</h4>' + m.options.map(function(o, i){
                return (i ? '<p class="mp-pv-or">OR</p>' : '') + '<ul>' + o.items.map(function(it){
                  return '<li><span>' + esc(it.name) + '</span><small>' + (window.CCMealPaste.isBlank(it) ? 'No numbers' : fmt(itemKcal(it)) + ' kcal' + ['p','c','f'].filter(function(k){ return num(it[k]) != null; }).map(function(k){ return ' · ' + round(it[k]) + k.toUpperCase(); }).join('')) + '</small></li>';
                }).join('') + '</ul>';
              }).join('');
            }).join('') + (p.notes ? '<h4>Notes</h4><p class="mp-pv-notes">' + esc(p.notes) + '</p>' : '') + '</div>';
      }).join('')
        + '<p class="mp-new-note">' + (n > 1 ? 'Each day becomes its own plan. ' : '')
        + (res.filled ? res.filled + (res.filled === 1 ? ' food had' : ' foods had') + ' no numbers but matched one we know, so those were filled in. ' : '')
        + (res.blank ? res.blank + (res.blank === 1 ? ' food has' : ' foods have') + ' no calories or macros and won’t count toward the total until you add them. ' : '')
        + 'You can change anything after it’s added.' + (plan && n === 1 ? ' Adding to the open plan fills its empty meals; a meal that already has foods gets these as an “OR”.' : '') + '</p>';
    } else if (st.pasteText.trim()) h = '<p class="mp-new-note" role="alert">Couldn’t find any foods in that. Try a meal name on its own line, then one food per line.</p>';
    h += '<div class="mp-new-actions"><button type="button" class="rt-btn rt-btn--primary" data-paste-new' + (n ? '' : ' disabled') + '>' + (n > 1 ? 'Create ' + n + ' plans' : 'Create plan') + '</button>'
      + (plan && n < 2 ? '<button type="button" class="rt-btn" data-paste-add' + (n ? '' : ' disabled') + '>Add to “' + esc(plan.title || 'Meal plan') + '”</button>' : '')
      + '<button type="button" class="rt-btn" data-cancel-new>Cancel</button></div>';
    box.innerHTML = h;
  }
  async function createPasted(btn){
    var res = readPaste(), now = Date.now();
    if (!res.plans.length) return;
    var ok = await insertPlans(res.plans.map(function(p, i){
      var goal = p.goal || st.newGoal;
      return { title: p.title || GOALS[goal].label + ' plan', goal: goal,
        targets: p.targets ? Object.assign({ linked:false }, p.targets) : profileTargets() ? { linked:true } : {},
        meals: p.meals, notes: p.notes,
        created_at: new Date(now + i).toISOString() }; // keeps the days in order
    }), btn);
    if (ok) st.pasteText = '';
  }
  function addPasted(plan){
    var p = readPaste().plans[0];
    if (!p) return;
    p.meals.forEach(function(m){
      var key = function(x){ return slotOf(x.name) || String(x.name || '').trim().toLowerCase(); };
      var mine = plan.meals.filter(function(x){ return key(x) === key(m); })[0];
      if (mine) {
        var kept = mine.options.filter(function(o){ return o.items.some(function(it){ return String(it.name || '').trim() || !window.CCMealPaste.isBlank(it); }); });
        mine.options = kept.concat(m.options);
        return;
      }
      var order = MEAL_NAMES.indexOf(slotOf(m.name)), at = plan.meals.length;
      if (order >= 0) for (var i = 0; i < plan.meals.length; i++) if (MEAL_NAMES.indexOf(slotOf(plan.meals[i].name)) > order) { at = i; break; }
      plan.meals.splice(at, 0, m);
    });
    if (p.notes) plan.notes = [plan.notes, p.notes].filter(Boolean).join('\n');
    st.pasteText = ''; st.paste = st.newOpen = false; st.cbPick = null;
    render(); queueSave(plan);
  }

  function numInput(val, path, placeholder, label){
    return '<input class="mp-num" type="number" inputmode="decimal" step="any" min="0" data-path="' + path + '" value="' + (num(val) != null ? esc(val) : '') + '"'
      + (placeholder != null ? ' placeholder="' + esc(placeholder) + '"' : '') + ' aria-label="' + esc(label) + '">';
  }

  function leftText(m, total, target){
    if (!target) return '';
    var d = target - total;
    return Math.abs(d) < 0.5 ? 'On target' : d > 0 ? fmt(d) + ' left' : fmt(-d) + ' over';
  }

  function statHtml(m, total, target){
    var pct = target ? Math.min(100, total / target * 100) : 0;
    var over = target && total > target * 1.05;
    return '<div class="mp-stat' + (m.k === 'kcal' ? ' mp-stat--kcal' : '') + '"><div class="mp-stat-label"><i style="background:' + m.color + '"></i>' + m.label + '</div>'
      + '<div class="mp-stat-val" data-total="' + m.k + '">' + fmt(total) + '<small> ' + m.unit + '</small></div>'
      + '<div class="mp-bar"' + (target ? '' : ' hidden') + ' data-bar="' + m.k + '"><i class="' + (over ? 'is-over' : '') + '" style="--bar:' + m.color + ';width:' + pct + '%"></i></div>'
      + '<label class="mp-stat-target">Target ' + numInput(target, 'targets.' + m.k, '—', m.label + ' target')
      + '<span class="mp-stat-left' + (over ? ' is-over' : '') + '" data-left="' + m.k + '">' + leftText(m, total, target) + '</span></label></div>';
  }

  function srcNote(plan){
    var pt = profileTargets(), mode = targetMode(plan), who = st.isCoach ? 'their' : 'your';
    if (mode === 'profile' && pt) return 'Following ' + who + ' profile targets from the macro calculator (saved ' + esc(savedOn(st.profile.updated_at)) + '). Type a number to set different ones for this plan.';
    if (mode === 'profile') return 'No profile targets yet. <a href="' + macroUrl() + '">Work them out in the macro calculator</a> and this plan picks them up, or type targets here.';
    return 'Custom targets for this plan.' + (pt ? ' ' + who.charAt(0).toUpperCase() + who.slice(1) + ' profile says ' + fmt(pt.kcal) + ' kcal · ' + fmt(pt.p) + 'P / ' + fmt(pt.c) + 'C / ' + fmt(pt.f) + 'F.' : ' <a href="' + macroUrl() + '">Work out profile targets</a>.');
  }

  function renderEditor(){
    var plan = active(), box = $('mpEditor');
    if (!plan || st.newOpen) { box.innerHTML = ''; return; }
    var t = dayTotal(plan), tg = effTargets(plan), mode = targetMode(plan), pt = profileTargets();
    var h = '<div class="mp-top"><input class="mp-title" data-path="title" value="' + esc(plan.title) + '" aria-label="Plan name">'
      + '<div class="rt-seg" role="group" aria-label="Goal">';
    Object.keys(GOALS).forEach(function(g){
      h += '<button type="button" class="rt-seg-btn' + (plan.goal === g ? ' is-active' : '') + '" data-goal="' + g + '" aria-pressed="' + (plan.goal === g) + '">' + GOALS[g].label + '</button>';
    });
    h += '</div><div class="mp-tools">'
      + '<div class="mp-export"><button type="button" class="mp-mini" data-export aria-haspopup="true" aria-expanded="' + st.exportOpen + '">' + ICON.share + 'Print / Save</button>'
      + '<div class="mp-export-menu" id="mpExportMenu"' + (st.exportOpen ? '' : ' hidden') + '>'
      + '<button type="button" data-export-do="print"><b>Print</b><small>Or choose “Save as PDF” in the print window</small></button>'
      + '<button type="button" data-export-do="pdf"><b>Download PDF</b><small>A clean, printable copy of the plan</small></button>'
      + '<button type="button" data-export-do="png"><b>Save as image (PNG)</b><small>Easy to text or keep on your phone</small></button>'
      + '</div></div>'
      + '<button type="button" class="mp-mini" data-duplicate>' + ICON.copy + 'Duplicate</button>'
      + '<button type="button" class="mp-mini mp-mini--danger" data-delete>' + ICON.trash + 'Delete</button></div></div>'
      + '<p class="mp-busy" id="mpBusy" role="status" hidden></p>'
      + '<p class="mp-hint">' + esc(GOALS[plan.goal].hint) + '</p>';

    h += '<div class="mp-summary"><div class="mp-summary-head"><p class="mp-summary-kicker">Day total vs targets</p>'
      + '<div class="mp-src" role="group" aria-label="Targets from">'
      + '<button type="button" data-src="profile" class="' + (mode === 'profile' ? 'is-active' : '') + '"' + (pt ? '' : ' disabled title="No profile targets saved yet"') + '>Profile targets</button>'
      + '<button type="button" data-src="custom" class="' + (mode === 'custom' ? 'is-active' : '') + '">Custom for this plan</button></div></div>'
      + '<div class="mp-targets">' + MACROS.map(function(m){ return statHtml(m, t[m.k], num(tg[m.k])); }).join('') + '</div>'
      + '<p class="mp-summary-foot" id="mpSrcNote">' + srcNote(plan) + '</p></div>';

    h += '<div class="mp-meals">';
    (plan.meals || []).forEach(function(m, mi){
      var first = sum(m.options[0] ? m.options[0].items : []);
      h += '<div class="mp-meal"><div class="mp-meal-head">'
        + '<input class="mp-meal-name" data-path="meals.' + mi + '.name" value="' + esc(m.name) + '" aria-label="Meal name">'
        + '<span class="mp-meal-sum" data-meal-sum="' + mi + '">' + mealSumHtml(first) + '</span>'
        + '<button type="button" class="mp-x" data-del-meal="' + mi + '" title="Remove ' + esc(m.name || 'meal') + '" aria-label="Remove meal">×</button></div>';
      m.options.forEach(function(o, oi){
        if (oi > 0) h += '<div class="mp-or"><span>OR</span></div>';
        h += '<div class="mp-grid mp-grid-head"><span>Food</span><span>kcal</span><span class="c-p">Protein</span><span class="c-c">Carbs</span><span class="c-f">Fat</span><span></span></div>';
        o.items.forEach(function(it, ii){
          var base = 'meals.' + mi + '.options.' + oi + '.items.' + ii + '.';
          var calc = 4 * (num(it.p) || 0) + 4 * (num(it.c) || 0) + 9 * (num(it.f) || 0);
          h += '<div class="mp-grid">'
            + '<span class="mp-food-wrap"><input class="mp-food" list="mpFoods" data-path="' + base + 'name" value="' + esc(it.name) + '" placeholder="Food (type to search)" aria-label="Food">'
            + cbSaveBtn(it, mi + '.' + oi + '.' + ii) + '</span>'
            + numInput(it.kcal, base + 'kcal', calc ? Math.round(calc) : 'kcal', 'Calories')
            + numInput(it.p, base + 'p', 'g', 'Protein grams')
            + numInput(it.c, base + 'c', 'g', 'Carb grams')
            + numInput(it.f, base + 'f', 'g', 'Fat grams')
            + '<button type="button" class="mp-x" data-del-item="' + mi + '.' + oi + '.' + ii + '" aria-label="Remove food">×</button></div>';
        });
        var os = sum(o.items);
        h += '<div class="mp-opt-foot"><span>'
          + '<button type="button" class="mp-link" data-add-item="' + mi + '.' + oi + '">+ Add food</button>'
          + ' &nbsp; <button type="button" class="mp-link" data-cb-pick="' + mi + '.' + oi + '" aria-expanded="' + (st.cbPick === mi + '.' + oi) + '">+ From my Cook Book</button>'
          + (oi > 0 ? ' &nbsp; <button type="button" class="mp-link mp-link--muted" data-del-opt="' + mi + '.' + oi + '">Remove this option</button>' : '')
          + '</span><span class="mp-opt-sum" data-opt-sum="' + mi + '.' + oi + '">' + (m.options.length > 1 ? 'This option: ' : '') + macroLine(os) + '</span></div>'
          + (st.cbPick === mi + '.' + oi ? '<div class="mp-cbpick" data-cb-box="' + mi + '.' + oi + '">' + cbPickerHtml(m) + '</div>' : '');
      });
      h += '<div class="mp-opt-foot"><button type="button" class="mp-link mp-link--muted" data-add-opt="' + mi + '">+ Add an “OR” option</button>'
        + '<a class="mp-link" href="' + esc(matrixUrl(plan, m.name)) + '">Browse recipes for ' + esc(m.name || 'this meal') + ' →</a></div></div>';
    });
    h += '</div><div class="mp-add-meal"><span>Add a meal</span>';
    var have = (plan.meals || []).map(function(m){ return slotOf(m.name) || m.name; });
    MEAL_NAMES.forEach(function(n){ if (have.indexOf(n) < 0) h += '<button type="button" class="mp-mini" data-add-meal="' + esc(n) + '">' + esc(n) + '</button>'; });
    h += '<button type="button" class="mp-mini" data-add-meal="">Other…</button></div>';

    h += '<label class="mp-label" for="mpNotes">Notes</label>'
      + '<textarea class="mp-notes" id="mpNotes" data-path="notes" placeholder="Travel days, eating out, swaps, timing around workouts…">' + esc(plan.notes) + '</textarea>'
      + '<div class="mp-foot"><p>Totals count the first option of each meal; “OR” options are swaps. Leave kcal blank and it’s worked out from protein, carbs and fat.</p>'
      + '<p class="mp-save" id="mpSave" role="status"></p></div>';
    box.innerHTML = h;
  }

  function mealSumHtml(s){ return '<b>' + fmt(s.kcal) + ' kcal</b><small>' + fmt(s.p) + 'P · ' + fmt(s.c) + 'C · ' + fmt(s.f) + 'F</small>'; }

  function render(){ renderProfile(); renderChips(); renderNew(); renderEditor(); renderHelper(); }

  // Totals only — leaves inputs (and the cursor) alone while typing.
  function refreshTotals(){
    var plan = active(); if (!plan) return;
    var t = dayTotal(plan), tg = effTargets(plan), root = $('mpEditor');
    MACROS.forEach(function(m){
      var k = m.k, target = num(tg[k]), over = !!target && t[k] > target * 1.05;
      var el = root.querySelector('[data-total="' + k + '"]');
      if (el) el.innerHTML = fmt(t[k]) + '<small> ' + m.unit + '</small>';
      var bar = root.querySelector('[data-bar="' + k + '"]');
      if (bar) {
        bar.hidden = !target;
        var i = bar.querySelector('i');
        i.style.width = (target ? Math.min(100, t[k] / target * 100) : 0) + '%';
        i.classList.toggle('is-over', over);
      }
      var left = root.querySelector('[data-left="' + k + '"]');
      if (left) { left.textContent = leftText(m, t[k], target); left.classList.toggle('is-over', over); }
    });
    var mode = targetMode(plan);
    root.querySelectorAll('[data-src]').forEach(function(b){ b.classList.toggle('is-active', b.getAttribute('data-src') === mode); });
    var note = $('mpSrcNote'); if (note) note.innerHTML = srcNote(plan);
    (plan.meals || []).forEach(function(m, mi){
      var el = root.querySelector('[data-meal-sum="' + mi + '"]');
      if (el) el.innerHTML = mealSumHtml(sum(m.options[0] ? m.options[0].items : []));
      m.options.forEach(function(o, oi){
        var os = root.querySelector('[data-opt-sum="' + mi + '.' + oi + '"]');
        if (os) os.textContent = (m.options.length > 1 ? 'This option: ' : '') + macroLine(sum(o.items));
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
    if (e.target.id === 'mpPaste') {
      // 'change' fires as a button below is pressed: redrawing then would lose the press.
      if (st.pasteText !== e.target.value) { st.pasteText = e.target.value; renderPasted(); }
      return;
    }
    var el = e.target, path = el.getAttribute && el.getAttribute('data-path');
    var plan = active();
    if (!path || !plan) return;
    var val = el.type === 'number' ? (el.value === '' ? null : Math.max(0, round(parseFloat(el.value)))) : el.value;
    if (el.type === 'number' && val != null && !isFinite(val)) val = null;
    // Typing a target while the plan follows the profile: the plan gets its
    // own targets, starting from the profile's numbers.
    if (/^targets\./.test(path) && targetMode(plan) === 'profile') {
      plan.targets = Object.assign({}, profileTargets() || {}, { linked:false });
    } else if (/^targets\./.test(path)) {
      plan.targets = plan.targets || {}; plan.targets.linked = false;
    }
    setPath(plan, path, val);
    if (path === 'title') renderChips();
    // Picking a known food fills in its numbers (only the blank ones).
    var m = path.match(/^(meals\.\d+\.options\.\d+\.items\.\d+)\.name$/);
    if (m) {
      var food = (st.foods || FOODS).filter(function(f){ return f.name.toLowerCase() === String(val).trim().toLowerCase(); })[0];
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
    if (/\.name$/.test(path)) cbRefresh();
    queueSave(plan);
  }

  function idx(s){ return String(s).split('.').map(Number); }

  async function onClick(e){
    var b = e.target.closest('button'); if (!b) return;
    var plan = active();

    if (b.hasAttribute('data-plan')) { st.activeId = b.getAttribute('data-plan'); st.newOpen = false; render(); return; }
    if (b.hasAttribute('data-new')) { st.newOpen = true; st.paste = false; render(); return; }
    if (b.hasAttribute('data-paste')) { st.newOpen = st.paste = true; render(); $('mpPaste').focus(); return; }
    if (b.hasAttribute('data-cancel-new')) { st.paste = false; st.newOpen = !st.plans.length; render(); return; }
    if (b.hasAttribute('data-paste-new')) { await createPasted(b); return; }
    if (b.hasAttribute('data-paste-add')) { if (plan) addPasted(plan); return; }
    if (b.hasAttribute('data-new-goal')) { st.newGoal = b.getAttribute('data-new-goal'); renderNew(); return; }
    if (b.hasAttribute('data-create')) { await createPlan(b); return; }
    if (!plan) return;

    if (b.hasAttribute('data-export')) { st.exportOpen = !st.exportOpen; $('mpExportMenu').hidden = !st.exportOpen; b.setAttribute('aria-expanded', st.exportOpen); return; }
    if (b.hasAttribute('data-export-do')) { closeExport(); exportPlan(plan, b.getAttribute('data-export-do')); return; }
    if (b.hasAttribute('data-src')) {
      var src = b.getAttribute('data-src');
      plan.targets = plan.targets || {};
      if (src === 'profile') plan.targets.linked = true;
      else {
        if (!hasOwnTargets(plan.targets) && profileTargets()) Object.assign(plan.targets, profileTargets());
        plan.targets.linked = false;
      }
      renderEditor(); queueSave(plan); return;
    }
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

    // Cook Book picker and the book buttons.
    if (b.hasAttribute('data-cb-pick')) { var pk = b.getAttribute('data-cb-pick'); st.cbPick = st.cbPick === pk ? null : pk; renderEditor(); return; }
    if (b.hasAttribute('data-cb-pick-close')) { st.cbPick = null; renderEditor(); return; }
    if (b.hasAttribute('data-cb-tab')) { st.cbTab = b.getAttribute('data-cb-tab'); cbRefresh(); return; }
    if (b.hasAttribute('data-cb-view')) { if (window.CCCookbook) window.CCCookbook.open(b.getAttribute('data-cb-view')); return; }
    if (b.hasAttribute('data-cb-add')) {
      var cm = cbFind(b.getAttribute('data-cb-add')), at2 = idx(st.cbPick);
      if (!cm || !plan.meals[at2[0]]) return;
      var list = plan.meals[at2[0]].options[at2[1]].items;
      var food = { name:cm.name, kcal:num(cm.kcal), p:num(cm.p), c:num(cm.c), f:num(cm.f), cb:cm.id };
      var blank = list.findIndex(function(it){ return !String(it.name || '').trim() && ['kcal','p','c','f'].every(function(k){ return num(it[k]) == null; }); });
      if (blank >= 0) list[blank] = food; else list.push(food);
      renderEditor(); queueSave(plan); return;
    }
    if (b.hasAttribute('data-cb-save')) {
      var cs = idx(b.getAttribute('data-cb-save')), cmeal = plan.meals[cs[0]], row = cmeal && cmeal.options[cs[1]] && cmeal.options[cs[1]].items[cs[2]];
      var cbk = cookbook();
      if (!row || !cbk) return;
      if (cbk.has(row.name)) {
        var hit = null, want = String(row.name).trim().toLowerCase();
        cbk.sections().forEach(function(s){ s.meals.forEach(function(m){ if (m.name.trim().toLowerCase() === want) hit = m; }); });
        if (hit) cbk.open(hit.id);
        return;
      }
      var res = cbk.add({ name:row.name, kcal: num(row.kcal) != null ? row.kcal : (itemKcal(row) || null), p:row.p, c:row.c, f:row.f }, cmeal.name || 'My meals');
      if (res) { row.cb = res.meal.id; queueSave(plan); saveMsg('Saved “' + row.name + '” to your Cook Book under ' + res.section.name + '.'); }
      cbRefresh(); return;
    }

    var changed = true, focus = null;
    if (b.hasAttribute('data-add-meal')) {
      var name = b.getAttribute('data-add-meal');
      if (!name) { name = prompt('Name this meal', 'Meal'); if (name == null) return; name = name.trim() || 'Meal'; }
      // Usual order: before the first meal that comes later in the day.
      var order = MEAL_NAMES.indexOf(name), at = plan.meals.length;
      if (order >= 0) for (var oi2 = 0; oi2 < plan.meals.length; oi2++) {
        if (MEAL_NAMES.indexOf(slotOf(plan.meals[oi2].name)) > order) { at = oi2; break; }
      }
      plan.meals.splice(at, 0, { name:name, options:[{ items:[F('', null, null, null, null)] }] });
      focus = 'meals.' + at + '.options.0.items.0.name';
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
      // Follow the profile when there is one; otherwise a template's own targets.
      targets: profileTargets() ? { linked:true } : t && t.targets ? clone(t.targets) : {},
      meals: t ? clone(t.meals) : blankMeals(),
      notes: ''
    }, btn);
  }

  function insertPlan(row, btn){ return insertPlans([row], btn); }
  async function insertPlans(rows, btn){
    if (btn) btn.disabled = true;
    rows.forEach(function(row){ row.client_id = st.clientId; row.created_by = st.userId; });
    var r = await sb.from('client_meal_plans').insert(rows).select('*');
    if (btn) btn.disabled = false;
    if (r.error) { alert('Couldn’t create the plan: ' + r.error.message); return false; }
    var made = (r.data || []).map(normalize).sort(function(a, b){ return a.created_at < b.created_at ? -1 : 1; });
    if (!made.length) return false;
    st.plans = st.plans.concat(made);
    st.activeId = made[0].id; st.newOpen = st.paste = false;
    render();
    var title = $('mpEditor').querySelector('.mp-title'); if (title) { title.focus(); title.select(); }
    return true;
  }

  function normalize(p){
    p.targets = p.targets && typeof p.targets === 'object' ? p.targets : {};
    p.meals = (Array.isArray(p.meals) ? p.meals : []).map(function(m){
      var opts = (Array.isArray(m.options) ? m.options : []).map(function(o){ return { items: Array.isArray(o.items) && o.items.length ? o.items : [F('', null, null, null, null)] }; });
      var name = /^sweets?$/i.test(String(m.name || '').trim()) ? 'Dessert' : (m.name || '');
      return { name: name, options: opts.length ? opts : [{ items:[F('', null, null, null, null)] }] };
    });
    if (!GOALS[p.goal]) p.goal = 'cut';
    p.notes = p.notes || '';
    return p;
  }

  function gate(html){ $('mpGate').hidden = false; $('mpGate').innerHTML = html; $('mpPlans').hidden = true; }

  // ─── Print / PDF / PNG ─────────────────────────────────────────────
  // All three draw the same read-only "plan sheet" (.ps), off screen.
  function closeExport(){
    st.exportOpen = false;
    var m = $('mpExportMenu'); if (m) m.hidden = true;
    var b = document.querySelector('[data-export]'); if (b) b.setAttribute('aria-expanded', 'false');
  }
  document.addEventListener('click', function(e){ if (st.exportOpen && !e.target.closest('.mp-export')) closeExport(); });
  document.addEventListener('keydown', function(e){ if (e.key === 'Escape' && st.exportOpen) closeExport(); });

  function sheetHtml(plan){
    var t = dayTotal(plan), tg = effTargets(plan), g = GOALS[plan.goal];
    var dot = { cut:'#2a9df0', bulk:'#f58b1c', maintain:'#77d770' }[plan.goal];
    var date = new Date().toLocaleDateString(undefined, { month:'long', day:'numeric', year:'numeric' });
    var h = '<div class="ps"><div class="ps-head"><div>'
      + '<div class="ps-brand"><img src="../../Logo.png" alt="">Chasing Change · Meal plan</div>'
      + '<h1 class="ps-title">' + esc(plan.title || 'Meal plan') + '</h1>'
      + '<p class="ps-meta">' + (st.clientName ? 'For ' + esc(st.clientName) + ' · ' : '') + esc(date) + '</p></div>'
      + '<span class="ps-goal"><i style="background:' + dot + '"></i>' + esc(g.label) + '</span></div>';
    h += '<div class="ps-totals">' + MACROS.map(function(m){
      var target = num(tg[m.k]);
      return '<div class="ps-total"><span>' + m.label + '</span><b>' + fmt(t[m.k]) + '<small> ' + m.unit + '</small></b>'
        + '<em>' + (target ? 'Target ' + fmt(target) + (m.k === 'kcal' ? '' : ' g') : 'Day total') + '</em></div>';
    }).join('') + '</div>';
    (plan.meals || []).forEach(function(m){
      var first = sum(m.options[0] ? m.options[0].items : []);
      h += '<div class="ps-meal"><div class="ps-meal-head"><h3>' + esc(m.name || 'Meal') + '</h3><span>' + macroLine(first) + '</span></div>';
      m.options.forEach(function(o, oi){
        var items = o.items.filter(function(it){ return (it.name && it.name.trim()) || num(it.kcal) != null || num(it.p) != null; });
        if (oi > 0) h += '<p class="ps-or">— OR —</p>';
        if (!items.length) { h += '<table><tbody><tr><td style="color:rgba(7,31,53,.45);font-weight:600;">Nothing added yet</td></tr></tbody></table>'; return; }
        h += '<table><thead><tr><th>Food</th><th>kcal</th><th>Protein</th><th>Carbs</th><th>Fat</th></tr></thead><tbody>';
        items.forEach(function(it){
          h += '<tr><td>' + esc(it.name || '—') + '</td><td>' + fmt(itemKcal(it)) + '</td><td>' + fmt(num(it.p) || 0) + 'g</td><td>' + fmt(num(it.c) || 0) + 'g</td><td>' + fmt(num(it.f) || 0) + 'g</td></tr>';
        });
        if (items.length > 1) {
          var s = sum(items);
          h += '<tr class="ps-sum"><td>Total</td><td>' + fmt(s.kcal) + '</td><td>' + fmt(s.p) + 'g</td><td>' + fmt(s.c) + 'g</td><td>' + fmt(s.f) + 'g</td></tr>';
        }
        h += '</tbody></table>';
      });
      h += '</div>';
    });
    if (plan.notes && plan.notes.trim()) h += '<div class="ps-notes"><b>Notes</b>' + esc(plan.notes) + '</div>';
    h += '<div class="ps-foot"><span>Day totals count the first option of each meal. “OR” options are swaps.</span><span>Chasing Change</span></div></div>';
    return h;
  }

  function sheetHost(){
    var host = document.querySelector('.ps-host');
    if (!host) { host = document.createElement('div'); host.className = 'ps-host'; host.setAttribute('aria-hidden', 'true'); document.body.appendChild(host); }
    return host;
  }
  async function buildSheet(plan){
    var host = sheetHost();
    host.innerHTML = sheetHtml(plan);
    await Promise.all([].map.call(host.querySelectorAll('img'), function(img){
      return img.complete ? null : new Promise(function(res){ img.onload = img.onerror = res; });
    }));
    if (document.fonts && document.fonts.ready) { try { await document.fonts.ready; } catch (e) {} }
    return host.firstChild;
  }

  var scripts = {};
  function loadScript(src){
    if (!scripts[src]) scripts[src] = new Promise(function(res, rej){
      var s = document.createElement('script'); s.src = src; s.onload = res;
      s.onerror = function(){ delete scripts[src]; rej(new Error('Couldn’t load ' + src)); };
      document.head.appendChild(s);
    });
    return scripts[src];
  }
  var HTML2CANVAS = 'https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js';
  var JSPDF = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js';

  function slug(s){ return (String(s || 'meal-plan').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'meal-plan'); }

  async function deliver(blob, name, type){
    var file = typeof File === 'function' ? new File([blob], name, { type:type }) : null;
    // Phones: the share sheet (Save to Files / Photos, Messages…).
    if (file && navigator.canShare && navigator.canShare({ files:[file] }) && /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent)) {
      try { await navigator.share({ files:[file], title:name }); return; }
      catch (e) { if (e && e.name === 'AbortError') return; }
    }
    var url = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function(){ URL.revokeObjectURL(url); }, 4000);
  }

  function busy(msg, isError){
    var el = $('mpBusy'); if (!el) return;
    el.hidden = !msg; el.textContent = msg || '';
    el.style.color = isError ? '#c92a2a' : '';
  }

  async function exportPlan(plan, kind){
    if (kind === 'print') {
      await buildSheet(plan);
      document.body.classList.add('mp-printing');
      var done = function(){ document.body.classList.remove('mp-printing'); window.removeEventListener('afterprint', done); };
      window.addEventListener('afterprint', done);
      window.print();
      setTimeout(done, 1500); // some browsers never send afterprint
      return;
    }
    busy(kind === 'pdf' ? 'Making the PDF…' : 'Making the image…');
    try {
      await loadScript(HTML2CANVAS);
      if (kind === 'pdf') await loadScript(JSPDF);
      var sheet = await buildSheet(plan);
      var SCALE = 2;
      var canvas = await window.html2canvas(sheet, { scale:SCALE, backgroundColor:'#ffffff', useCORS:true, logging:false });
      var name = slug(plan.title);
      if (kind === 'png') {
        var png = await new Promise(function(res){ canvas.toBlob(res, 'image/png'); });
        await deliver(png, name + '.png', 'image/png');
      } else {
        await deliver(sheetPdf(sheet, canvas, SCALE), name + '.pdf', 'application/pdf');
      }
      busy('');
    } catch (e) {
      busy('Couldn’t make the file. Try Print and choose “Save as PDF” instead.', true);
    } finally {
      sheetHost().innerHTML = '';
    }
  }

  // US Letter, split into pages between meals rather than through them.
  function sheetPdf(sheet, canvas, scale){
    var jsPDF = window.jspdf.jsPDF;
    var pdf = new jsPDF({ unit:'pt', format:'letter' });
    var PW = 612, PH = 792, k = PW / sheet.offsetWidth;   // pt per CSS px
    var pagePx = PH / k, topPad = 36 / k;                  // later pages get a small top margin
    var H = sheet.offsetHeight, base = sheet.getBoundingClientRect().top;
    var cuts = [].map.call(sheet.querySelectorAll('.ps-meal, .ps-notes, .ps-foot'), function(el){ return el.getBoundingClientRect().top - base - 8; });
    var y = 0, page = 0;
    while (y < H - 1) {
      var room = pagePx - (page ? topPad : 0), end = y + room;
      if (end < H) {
        var fit = cuts.filter(function(c){ return c > y + 40 && c <= end; });
        if (fit.length) end = fit[fit.length - 1];
      } else end = H;
      var slice = document.createElement('canvas');
      slice.width = canvas.width; slice.height = Math.ceil((end - y) * scale);
      var ctx = slice.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, slice.width, slice.height);
      ctx.drawImage(canvas, 0, Math.floor(y * scale), canvas.width, slice.height, 0, 0, slice.width, slice.height);
      if (page) pdf.addPage();
      pdf.addImage(slice.toDataURL('image/jpeg', 0.92), 'JPEG', 0, page ? 36 : 0, PW, (end - y) * k);
      y = end; page++;
    }
    return pdf.output('blob');
  }

  async function loadProfile(){
    var got = await Promise.all([
      sb.from('client_nutrition_targets').select('*').eq('client_id', st.clientId).maybeSingle(),
      window.CCProfile ? window.CCProfile.load(sb, st.clientId).catch(function(){ return null; }) : null
    ]);
    var r = got[0];
    st.body = got[1];
    st.profile = r.error ? null : r.data;
    st.profileReady = !r.error || st.isCoach;
    if (r.error && st.isCoach) {
      var box = $('ntCard');
      box.innerHTML = '<p class="cp-kicker">Nutrition profile</p><p class="nt-empty">Run scripts/client_nutrition_targets.sql in Supabase to show this client’s calorie and macro targets here.</p>';
      box.hidden = false; st.profileReady = false;
    }
    var g = st.profile && PROFILE_GOAL[st.profile.goal];
    if (g) st.newGoal = g.plan;
  }
  async function loadName(){
    var r = await sb.from('profiles').select('preferred_name, full_name').eq('id', st.clientId).maybeSingle();
    if (r.data) st.clientName = r.data.preferred_name || r.data.full_name || '';
  }

  async function init(){
    fillFoods();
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

    var r = (await Promise.all([
      sb.from('client_meal_plans').select('*').eq('client_id', st.clientId).order('created_at'),
      loadProfile(), loadName()
    ]))[0];
    renderProfile();
    if (r.error) {
      gate(st.isCoach ? 'Run scripts/client_meal_plans.sql in Supabase to turn on meal plans.' : 'Meal plans aren’t switched on yet.');
      return;
    }
    st.plans = (r.data || []).map(normalize);
    var wantPlan = new URLSearchParams(location.search).get('plan');
    st.activeId = st.plans.some(function(p){ return p.id === wantPlan; }) ? wantPlan : st.plans.length ? st.plans[0].id : null;
    st.newOpen = !st.plans.length;
    render();

    var section = $('mpSection');
    section.addEventListener('input', onInput);
    section.addEventListener('change', function(e){
      if (e.target.getAttribute && e.target.name === 'mpStart') {
        st.newStart = e.target.value;
        document.querySelectorAll('.mp-start').forEach(function(l){ l.classList.toggle('is-checked', l.contains(e.target)); });
        return;
      }
      onInput(e);
    });
    section.addEventListener('click', onClick);
    renderHelper();
    loadRecipes();
  }

  // ─── Meal Prep Matrix recipes (autocomplete + the helper's catalog) ──
  // recipes.js + the coach's edits (mpm_recipes). Macros come along so a
  // picked recipe fills its row, even though the Matrix page hides them.
  function fillFoods(){
    var seen = {}, list = [];
    FOODS.concat(st.recipes.map(function(r){ return F(r.name, r.kcal, r.p, r.c, r.f); })).forEach(function(f){
      var k = f.name.toLowerCase(); if (seen[k]) return; seen[k] = 1; list.push(f);
    });
    st.foods = list;
    $('mpFoods').innerHTML = list.map(function(f){
      return '<option value="' + esc(f.name) + '">' + esc(num(f.kcal) == null ? '' : fmt(f.kcal) + ' kcal · ' + (f.p || 0) + 'P / ' + (f.c || 0) + 'C / ' + (f.f || 0) + 'F') + '</option>';
    }).join('');
  }
  async function loadRecipes(){
    if (!window.MPMStore) return;
    try { st.recipes = await window.MPMStore.loadRecipes(sb); } catch (e) { st.recipes = []; }
    fillFoods();
  }

  // ─── Shared with meal-helper.js (the chat under the plan) ──────────
  function renderHelper(){ var api = window.CCMealPlans; if (api && api.renderHelper) api.renderHelper(); }
  window.CCMealPlans = {
    st: st, sb: sb, F: F, esc: esc, num: num, fmt: fmt, clone: clone, idx: idx, slotOf: slotOf,
    active: active, effTargets: effTargets, dayTotal: dayTotal, matrixUrl: matrixUrl,
    renderEditor: renderEditor, queueSave: queueSave, renderHelper: null,
    rerender: function(){ render(); }, cookbookChanged: function(){ cbRefresh(); }
  };
  init();
})();
