// Saving Meal Prep Matrix recipes into a client's portal:
//   • their Cook Book (client_cookbooks.sections, via cookbook-store.js)
//   • one of their meal plans (client_meal_plans.meals, scripts/client_meal_plans.sql)
// Also loads the recipe list (recipes.js + howto.js + the coach's edits in
// mpm_recipes, scripts/mpm_recipes.sql). Used by meal-prep-matrix/index.html
// and the Body page's meal plans. Both tables let a client write their
// own rows and the coach write anyone's, so this runs with the signed-in
// user's own Supabase session.
(function(){
  // Meal slots in a meal plan, in the order they're shown.
  var SLOTS = ['Breakfast', 'Lunch', 'Dinner', 'Snacks', 'Dessert', 'Pre-workout', 'Post-workout'];
  // Matrix category → default slot.
  var FROM_MEAL = { breakfast:'Breakfast', lunch:'Lunch', dinner:'Dinner', snack:'Snacks', dessert:'Dessert' };

  // "sweets", "Snack", "pre workout" … → the slot it means (or null).
  function slotOf(name){
    var s = String(name || '').toLowerCase().replace(/[^a-z]/g, '');
    if (!s) return null;
    if (s === 'breakfast') return 'Breakfast';
    if (s === 'lunch') return 'Lunch';
    if (s === 'dinner') return 'Dinner';
    if (s === 'snack' || s === 'snacks') return 'Snacks';
    if (s === 'dessert' || s === 'desserts' || s === 'sweet' || s === 'sweets') return 'Dessert';
    if (s === 'preworkout' || s === 'pre') return 'Pre-workout';
    if (s === 'postworkout' || s === 'post') return 'Post-workout';
    return null;
  }

  // Every slot a combined or numbered name covers: "Snacks & Sweets" → Snacks and
  // Dessert, "Snack 2" → Snacks. Names with other words in them ("Travel
  // Breakfast") are the client's own and match nothing.
  var FILLER = /^(and|or|option|options|morning|afternoon|evening|night|late|early|mid)$/;
  function slotsIn(name){
    var one = slotOf(name);
    if (one) return [one];
    var words = String(name || '').toLowerCase().replace(/\b(pre|post)[\s-]*workout\b/g, '$1workout').split(/[^a-z]+/)
      .filter(function(w){ return w && !FILLER.test(w); });
    var slots = words.map(slotOf);
    return slots.every(Boolean) ? slots : [];
  }
  // The meal or Cook Book section a slot belongs in: the same name, then the
  // same slot, then a combined one. null if there isn't one.
  function findSlot(list, slot){
    var want = String(slot || '').trim().toLowerCase(), target = slotOf(slot);
    function first(test){ return (list || []).filter(function(x){ return x && test(String(x.name || '')); })[0]; }
    return first(function(n){ return n.trim().toLowerCase() === want; })
      || (target && (first(function(n){ return slotOf(n) === target; }) || first(function(n){ return slotsIn(n).indexOf(target) >= 0; })))
      || null;
  }

  function blankItem(it){ return !it || (!String(it.name || '').trim() && ['kcal','p','c','f'].every(function(k){ return it[k] == null || it[k] === ''; })); }

  // Portion: ½ × Taco Bowl, 1½ × Taco Bowl …
  var FRACTION = { 0.5:'½', 1.5:'1½', 2:'2', 0.75:'¾', 0.25:'¼', 3:'3' };
  function portionItem(recipe, portion){
    portion = +portion || 1;
    function sc(v){ return v == null ? null : Math.round(v * portion * 10) / 10; }
    return {
      name: (portion === 1 ? '' : (FRACTION[portion] || portion) + ' × ') + recipe.name,
      kcal: sc(recipe.kcal), p: sc(recipe.p), c: sc(recipe.c), f: sc(recipe.f)
    };
  }

  // Adds a food to the first option of the plan's slot, making the slot if
  // the plan doesn't have it yet. Returns the new meals array.
  function addToMeals(meals, slot, item){
    meals = Array.isArray(meals) ? JSON.parse(JSON.stringify(meals)) : [];
    var target = slotOf(slot) || slot;
    var meal = findSlot(meals, slot);
    if (!meal) {
      meal = { name: slot, options: [{ items: [] }] };
      // Keep the usual order: put it before the first slot that comes later.
      var order = SLOTS.indexOf(target), at = meals.length;
      if (order >= 0) {
        for (var i = 0; i < meals.length; i++) {
          var o = SLOTS.indexOf(slotOf(meals[i] && meals[i].name));
          if (o > order) { at = i; break; }
        }
      }
      meals.splice(at, 0, meal);
    }
    if (!Array.isArray(meal.options) || !meal.options.length) meal.options = [{ items: [] }];
    var items = meal.options[0].items = Array.isArray(meal.options[0].items) ? meal.options[0].items : [];
    // Replace the empty row a new plan starts with.
    var blank = items.findIndex ? items.findIndex(blankItem) : -1;
    if (blank >= 0) items[blank] = item; else items.push(item);
    return meals;
  }

  async function listPlans(sb, clientId){
    var r = await sb.from('client_meal_plans').select('id,title,goal,meals,updated_at').eq('client_id', clientId).order('created_at');
    if (r.error) throw r.error;
    return r.data || [];
  }

  // entries: [{ slot, item }…]
  function addEntries(meals, entries){
    return entries.reduce(function(all, e){ return addToMeals(all, e.slot, e.item); }, meals);
  }
  // Reads the plan fresh so an edit made elsewhere isn't overwritten.
  async function addToPlan(sb, planId, entries){
    var r = await sb.from('client_meal_plans').select('id,meals').eq('id', planId).single();
    if (r.error) throw r.error;
    var meals = addEntries(r.data.meals, entries);
    var u = await sb.from('client_meal_plans').update({ meals: meals }).eq('id', planId);
    if (u.error) throw u.error;
    return meals;
  }

  async function newPlan(sb, clientId, userId, title, entries){
    var r = await sb.from('client_meal_plans').insert({
      client_id: clientId, created_by: userId, title: title || 'My meal plan', goal: 'maintain',
      targets: { linked: true }, notes: '',
      meals: addEntries(['Breakfast', 'Lunch', 'Dinner', 'Snacks'].map(function(n){ return { name: n, options: [{ items: [] }] }; }), entries)
    }).select('id,title,meals').single();
    if (r.error) throw r.error;
    return r.data;
  }

  // ── Cook Book ──
  // The recipe goes under the matching section heading (Breakfast, Lunch …),
  // which is made if the Cook Book doesn't have one.
  // "520 kcal · 45g P / 40g C / 18g F" (per serving), or '' if none are set.
  function macroLine(r){
    function v(x){ return x == null || x === '' || !isFinite(+x) ? null : Math.round(+x * 10) / 10; }
    var bits = [];
    if (v(r.kcal) != null) bits.push(v(r.kcal) + ' kcal');
    var g = [['p','P'],['c','C'],['f','F']].filter(function(x){ return v(r[x[0]]) != null; }).map(function(x){ return v(r[x[0]]) + 'g ' + x[1]; });
    if (g.length) bits.push(g.join(' / '));
    return bits.join(' · ');
  }
  function text(rt){ return (rt || []).map(function(s){ return s.text || ''; }).join('').trim(); }
  function recipeBlocks(recipe, howto){
    var out = [{ t:'h3', rt:[{ text: recipe.name, b: true }] }];
    var tags = [recipe.label, recipe.vegan ? 'Vegan' : '', recipe.df && !recipe.vegan ? 'Dairy-free' : ''].filter(Boolean).join(' · ');
    if (tags) out.push({ t:'p', rt:[{ text: tags + ' · from the Meal Prep Matrix', i: true }] });
    var ml = macroLine(recipe);
    if (ml) out.push({ t:'p', rt:[{ text: 'Per serving: ', b: true }, { text: ml }] });
    (howto || []).forEach(function(sec){
      out.push({ t:'p', rt:[{ text: sec.h, b: true }] });
      var list = sec.ol || sec.ul || [];
      if (list.length) out.push({ t: sec.ol ? 'ol' : 'ul', items: list.map(function(x){ return { rt:[{ text: x }] }; }) });
    });
    if (!howto || !howto.length) out.push({ t:'p', rt:[{ text: 'Grab-and-go: nothing to cook.' }] });
    return out;
  }

  // Several at once (the Matrix's "Your picks"). → { added, already } counts
  function addAllToCookbook(sb, clientId, recipes){
    return window.CBStore.addMeals(sb, clientId, recipes.map(function(r){ return { meal: cookbookMeal(r), section: FROM_MEAL[r.meal] || 'My meals' }; }), builtins());
  }
  function cookbookMeal(r){ return { name: r.name, kcal: r.kcal, p: r.p, c: r.c, f: r.f, mpm: r.key || null }; }

  async function addToCookbook(sb, clientId, recipe, howto, sectionName){
    // Cook Books are cards now (cookbook-store.js): the meal links to this recipe.
    if (window.CBStore) {
      return window.CBStore.addMeal(sb, clientId, cookbookMeal(recipe),
        sectionName || FROM_MEAL[recipe.meal] || 'My meals', builtins());
    }
    var r = await sb.from('client_cookbooks').select('client_id,title,blocks').eq('client_id', clientId).maybeSingle();
    if (r.error) throw r.error;
    var blocks = r.data && Array.isArray(r.data.blocks) ? r.data.blocks.slice() : [];
    var name = recipe.name.toLowerCase();
    if (blocks.some(function(b){ return /^h[123]$/.test(b.t) && text(b.rt).toLowerCase() === name; })) return { already: true };

    var section = sectionName || FROM_MEAL[recipe.meal] || 'Recipes';
    var want = slotOf(section) || section;
    var at = -1;
    for (var i = 0; i < blocks.length; i++) {
      var b = blocks[i];
      if ((b.t === 'h1' || b.t === 'h2') && (slotOf(text(b.rt)) || text(b.rt)) === want) { at = i; break; }
    }
    var add = recipeBlocks(recipe, howto);
    if (at < 0) {
      blocks = blocks.concat([{ t:'h2', rt:[{ text: section }] }], add);
    } else {
      // End of that section: the next heading of the same or higher level.
      var level = blocks[at].t, end = blocks.length;
      for (var j = at + 1; j < blocks.length; j++) {
        if (blocks[j].t === 'h1' || (level === 'h2' && blocks[j].t === 'h2')) { end = j; break; }
      }
      // Drop a starter section's empty bullet so the recipe isn't under a blank line.
      if (end === at + 2 && blocks[at + 1].t === 'ul' && (blocks[at + 1].items || []).every(function(it){ return !text(it.rt); })) {
        blocks.splice(at + 1, 1); end--;
      }
      blocks.splice.apply(blocks, [end, 0].concat(add));
    }
    var u = await sb.from('client_cookbooks').upsert({
      client_id: clientId, title: (r.data && r.data.title) || 'Cook Book', blocks: blocks
    }, { onConflict: 'client_id' });
    if (u.error) throw u.error;
    return { added: true, section: section };
  }

  // ── Recipes: the built-in list plus the coach's edits (mpm_recipes) ──
  // A recipe: { id, key, meal, name, label, vegan, df, kcal, p, c, f, howto, custom, edited, hidden }
  // id keeps picks stable ("lunch:3" for built-ins, the key for added ones).
  var MEAL_KEYS = ['breakfast', 'lunch', 'dinner', 'snack', 'dessert'];
  function clone(v){ return v == null ? v : JSON.parse(JSON.stringify(v)); }
  function n(v){ return v === '' || v == null || !isFinite(+v) ? null : +v; }

  function builtins(){
    var out = [], src = window.MPM_RECIPES || {}, how = window.MPM_HOWTO || {};
    MEAL_KEYS.forEach(function(meal){
      (src[meal] || []).forEach(function(r, i){
        var tags = (r[5] || '').split(' ');
        out.push({
          id: meal + ':' + i, key: 'builtin:' + meal + ':' + r[0], meal: meal, name: r[0],
          kcal: r[1], p: r[2], c: r[3], f: r[4], label: tags[0] || '',
          vegan: tags.indexOf('v') > 0, df: tags.indexOf('d') > 0,
          howto: clone(how[r[0]] || null), custom: false, edited: false, hidden: false
        });
      });
    });
    return out;
  }

  function applyRow(r, row){
    var d = row.data || {};
    if (MEAL_KEYS.indexOf(row.meal) >= 0) r.meal = row.meal;
    if (d.name) r.name = String(d.name);
    if (d.label != null) r.label = String(d.label);
    if (d.vegan != null) r.vegan = !!d.vegan;
    if (d.df != null) r.df = !!d.df;
    ['kcal', 'p', 'c', 'f'].forEach(function(k){ if (k in d) r[k] = n(d[k]); });
    if ('howto' in d) r.howto = Array.isArray(d.howto) && d.howto.length ? d.howto : null;
    r.hidden = !!row.hidden;
    r.edited = true;
    return r;
  }

  // Every recipe, the coach's edits applied. Hidden ones are left out unless
  // opts.includeHidden (the coach sees them, marked). Works without the table.
  async function loadRecipes(sb, opts){
    opts = opts || {};
    var list = builtins(), rows = [];
    if (sb) {
      try {
        var r = await sb.from('mpm_recipes').select('key,meal,data,hidden,updated_at');
        if (!r.error) rows = r.data || [];
      } catch (e) {}
    }
    var byKey = {};
    list.forEach(function(x){ byKey[x.key] = x; });
    rows.forEach(function(row){
      if (byKey[row.key]) applyRow(byKey[row.key], row);
      else if (/^custom:/.test(row.key)) {
        var c = applyRow({ id: row.key, key: row.key, meal: 'lunch', name: 'New recipe', label: '', vegan: false, df: false,
          kcal: null, p: null, c: null, f: null, howto: null, custom: true }, row);
        list.push(c); byKey[c.key] = c;
      }
    });
    return opts.includeHidden ? list : list.filter(function(x){ return !x.hidden; });
  }

  function recipeData(r){
    return { name: r.name, label: r.label || '', vegan: !!r.vegan, df: !!r.df,
      kcal: n(r.kcal), p: n(r.p), c: n(r.c), f: n(r.f), howto: r.howto && r.howto.length ? r.howto : null };
  }
  // Coach only (RLS): save a recipe's edits, or a new one (no key yet).
  async function saveRecipe(sb, userId, r){
    var key = r.key || 'custom:' + (window.crypto && crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
    var u = await sb.from('mpm_recipes').upsert({ key: key, meal: r.meal, data: recipeData(r), hidden: !!r.hidden, updated_by: userId }, { onConflict: 'key' });
    if (u.error) throw u.error;
    return key;
  }
  async function setHidden(sb, userId, r, hidden){
    r.hidden = !!hidden;
    return saveRecipe(sb, userId, r);
  }
  // Built-in: back to the original. Added recipe: deleted.
  async function resetRecipe(sb, key){
    var d = await sb.from('mpm_recipes').delete().eq('key', key);
    if (d.error) throw d.error;
  }

  window.MPMStore = {
    macroLine: macroLine, SLOTS: SLOTS, FROM_MEAL: FROM_MEAL, MEAL_KEYS: MEAL_KEYS, slotOf: slotOf, slotsIn: slotsIn, findSlot: findSlot, portionItem: portionItem, addToMeals: addToMeals,
    listPlans: listPlans, addToPlan: addToPlan, newPlan: newPlan, addToCookbook: addToCookbook, addAllToCookbook: addAllToCookbook,
    builtins: builtins, loadRecipes: loadRecipes, saveRecipe: saveRecipe, setHidden: setHidden, resetRecipe: resetRecipe
  };
})();
