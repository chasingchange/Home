// A client's Cook Book, as sections of meal cards
// (client_cookbooks.sections, scripts/client_cookbook_sections.sql).
//
//   sections: [{ id, name, meals: [meal…], notes: [block…] }]
//   meal:     { id, name, kcal, p, c, f, mpm, recipe: [block…] }
//
// Sections are named by the client (Breakfast, Travel Day, Emergency Meal…).
// A meal's macros are per serving; any may be null. mpm is the Meal Prep
// Matrix recipe's key when the meal came from the Matrix (its how-to is shown
// from there), else null. recipe and notes use the block format of
// client_cookbooks.blocks (scripts/notion_client_import.sql).
//
// Cook Books made before sections existed only have blocks (imported from
// Notion, a spreadsheet, or typed as a page). Until the first save they're
// read through fromBlocks(), which turns headings into sections and meal
// lines like "Overnight Oats | 365kcal | 34g P / 43g C / 7g F" into cards.
// Anything it can't read as a meal stays as the section's notes, and the
// old blocks column is never changed, so nothing is lost.
//
// Used by the Body page's Cook Book and meal plans (client-portal/body/)
// and the Meal Prep Matrix's "Add to Cook Book". Loads after mpm-store.js.
(function(){
  var SLOT_WORDS = /^(breakfast|lunch|dinner|snacks?|desserts?|sweets?|pre[- ]?workout|post[- ]?workout|brunch|supper)$/i;

  function newId(){ return (window.crypto && crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2)).slice(0, 12); }
  function n(v){ return v === '' || v == null || !isFinite(+v) ? null : Math.round(+v * 10) / 10; }
  function text(rt){ return (rt || []).map(function(s){ return s.text || ''; }).join(''); }
  function clone(v){ return v == null ? v : JSON.parse(JSON.stringify(v)); }

  // "Overnight Oats | 365kcal | 34g P / 43g C / 7g F", "Turkey Egg Bites | 230Kcals /28P / 4C / 10F",
  // "Estimated macros: 430 calories | 62 g protein | 15 g carbs | 13 g fat", "~650 cal, 45g protein"…
  var RX = {
    kcal: /(\d+(?:\.\d+)?)\s*(?:k?cal(?:orie)?s?|kcals?|kacls?)\b/i,
    p: /(\d+(?:\.\d+)?)\s*g?\s*(?:p|pro|prot|protein)\b/i,
    c: /(\d+(?:\.\d+)?)\s*g?\s*(?:c|carbs?|carbohydrates?)\b/i,
    f: /(\d+(?:\.\d+)?)\s*g?\s*(?:f|fats?)\b/i
  };
  function parseMacros(s){
    s = String(s || '');
    var out = { kcal:null, p:null, c:null, f:null, at:-1 }, hits = 0;
    Object.keys(RX).forEach(function(k){
      var m = RX[k].exec(s);
      if (!m) return;
      out[k] = n(m[1]); hits++;
      if (out.at < 0 || m.index < out.at) out.at = m.index;
    });
    // One stray "5g C" in a name isn't macros: need calories, or two of P/C/F.
    if (out.kcal == null && hits < 2) return null;
    return out;
  }
  function hasMacros(m){ return ['kcal','p','c','f'].some(function(k){ return m[k] != null; }); }

  // A line of text → a meal: its name and any macros in it.
  function cleanName(s){
    s = String(s || '').replace(/\s+/g, ' ').trim()
      .replace(/^(?:[-•*–]\s*|\d{1,2}[.)]\s+)/, '').replace(/^text:\s*/i, '').trim();
    // "Breakfast: Greek Yogurt Bowl" under a Breakfast section → "Greek Yogurt Bowl".
    var pre = s.match(/^([A-Za-z -]{3,14}):\s+(.+)$/);
    if (pre && SLOT_WORDS.test(pre[1].trim())) s = pre[2];
    return s;
  }
  function mealFromLine(line){
    var mac = parseMacros(line);
    var name = line;
    if (mac && mac.at > 0) {
      name = line.slice(0, mac.at).replace(/[\s|—–~:,(/-]+$/, '').replace(/\b(?:estimated\s+)?macros?$/i, '').replace(/[\s|—–~:,(/-]+$/, '');
      if (!name.trim()) name = line;
    }
    name = cleanName(name);
    var meal = { id:newId(), name:name, kcal:null, p:null, c:null, f:null, mpm:null, recipe:[] };
    if (mac) ['kcal','p','c','f'].forEach(function(k){ meal[k] = mac[k]; });
    return meal;
  }

  // "BREAKFAST - 3 OPTIONS" → "Breakfast", "Snacks:" → "Snacks".
  function sectionName(s){
    s = String(s || '').replace(/\s+/g, ' ').trim().replace(/[:.]+$/, '').replace(/\s*[-–—]\s*\d+\s+options?$/i, '').trim();
    if (s && s === s.toUpperCase() && /[A-Z]/.test(s)) s = s.toLowerCase().replace(/\b[a-z]/g, function(c){ return c.toUpperCase(); });
    return s || 'Meals';
  }

  // Matrix recipes by lower-case name, so a converted "Overnight Oats" links to the Matrix.
  function recipeIndex(recipes){
    var by = {};
    (recipes || []).forEach(function(r){ by[r.name.toLowerCase()] = r; });
    return by;
  }
  function linkMatrix(meal, byName){
    var r = byName[meal.name.toLowerCase()];
    if (!r) return;
    meal.mpm = r.key;
    ['kcal','p','c','f'].forEach(function(k){ if (meal[k] == null) meal[k] = n(r[k]); });
    // Its how-to comes from the Matrix: drop the copy an older "Add to Cook Book" made.
    if (meal.recipe.some(function(b){ return /from the Meal Prep Matrix/i.test(text(b.rt)); })) meal.recipe = [];
  }

  function fromBlocks(blocks, recipes){
    var byName = recipeIndex(recipes);
    var sections = [], sec = null, meal = null; // meal: the one an h3 heading opened (its recipe follows)
    function section(name){ sec = { id:newId(), name:sectionName(name), meals:[], notes:[] }; sections.push(sec); meal = null; return sec; }
    function cur(){ return sec || section('My meals'); }
    function addMeal(m, open){ cur().meals.push(m); meal = open ? m : null; return m; }
    function note(b){ if (meal) meal.recipe.push(b); else cur().notes.push(b); }
    // A short line that names what follows: "Breakfast", "Portable Snacks", "Snacks:".
    function isSectionText(s, next){
      s = String(s || '').trim();
      if (!s || s.length > 40 || /\n/.test(s) || parseMacros(s) || /[.!?]$/.test(s) && !/!$/.test(s)) return false;
      if (SLOT_WORDS.test(s.replace(/[:.!]+$/, '').trim())) return true;
      if (/:$/.test(s) && s.split(/\s+/).length > 2) return false;
      // Prose ("These can be eaten:") inside a section that has no meals yet stays a note.
      if (sec && !sec.meals.length) return false;
      if (!next) return false;
      return next.t === 'ul' || next.t === 'ol' || (next.t === 'p' && !!parseMacros(text(next.rt)));
    }
    function isMealLine(t){ return !!parseMacros(t) && !/^\d+\s*grams?\s+of\b/i.test(t) && /[a-z]{2}/i.test(mealFromLine(t).name); }

    (blocks || []).forEach(function(b, i){
      var t = text(b.rt).trim(), next = blocks[i + 1];
      if (b.t === 'h1' || b.t === 'h2') { if (t) section(t); return; }
      if (b.t === 'divider') return;
      if (b.t === 'h3') {
        if (!t) return;
        if (SLOT_WORDS.test(t.replace(/[:.!]+$/, '').trim())) { section(t); return; }
        addMeal(mealFromLine(t), true);
        return;
      }
      if (b.t === 'p') {
        if (!t) return;
        if (!meal && isSectionText(t, next)) { section(t); return; }
        // "TRAVEL DEFAULTS LIST\nRestaurant Defaults" before a list: first line names the section.
        var first = t.split('\n')[0].trim();
        if (!meal && /\n/.test(t) && next && (next.t === 'ul' || next.t === 'ol') && first.length <= 40 && !parseMacros(first)) {
          section(first);
          var rest = t.split('\n').slice(1).join('\n').trim();
          if (rest) sec.notes.push({ t:'p', rt:[{ text:rest }] });
          return;
        }
        var mac = parseMacros(t);
        // "Estimated macros: …" / "Text: ~250 cal …" under a meal heading → that meal's macros.
        if (mac && meal && !hasMacros(meal)) { ['kcal','p','c','f'].forEach(function(k){ meal[k] = mac[k]; }); return; }
        if (mac && /^per serving/i.test(t) && meal) return;
        if (mac && t.length < 160 && isMealLine(t)) { addMeal(mealFromLine(t), false); return; }
        note(b); return;
      }
      if ((b.t === 'ul' || b.t === 'ol' || b.t === 'todo') && !meal) {
        var items = b.items || [];
        var withMacros = items.filter(function(it){ return parseMacros(text(it.rt)); }).length;
        // A numbered list of plain steps is notes, not meals; so is a list that
        // follows a line of prose ("These can be eaten:") with no macros in it.
        if (b.t === 'ol' && withMacros * 2 < items.length) { note(b); return; }
        var prev = blocks[i - 1];
        if (!withMacros && prev && prev.t === 'p' && /:\s*$/.test(text(prev.rt)) && text(prev.rt).trim().split(/\s+/).length > 2
          && !items.some(function(it){ return byName[cleanName(text(it.rt)).toLowerCase()]; })) { note(b); return; }
        items.forEach(function(it){
          var line = text(it.rt).trim();
          if (!line && !it.children) return;
          var m = mealFromLine(line || 'Meal');
          if (it.children) m.recipe = clone(it.children);
          addMeal(m, false);
        });
        meal = null;
        return;
      }
      note(b);
    });
    sections.forEach(function(s){ s.meals.forEach(function(m){ linkMatrix(m, byName); }); });
    return sections.filter(function(s){ return s.meals.length || s.notes.length; });
  }

  // ── Recipe text ⇄ blocks (the recipe and notes boxes are plain text) ──
  // "- x" / "• x" → bullets, "1. x" → numbered, other lines → paragraphs.
  function blocksToText(blocks){
    var out = [];
    (blocks || []).forEach(function(b){
      if (b.t === 'ul' || b.t === 'todo') (b.items || []).forEach(function(it){ out.push('• ' + text(it.rt)); if (it.children) out.push(blocksToText(it.children)); });
      else if (b.t === 'ol') (b.items || []).forEach(function(it, i){ out.push((i + 1) + '. ' + text(it.rt)); if (it.children) out.push(blocksToText(it.children)); });
      else if (b.t === 'table') (b.rows || []).forEach(function(r){ out.push(r.map(text).join(' | ')); });
      else if (b.t === 'divider') out.push('');
      else if (b.rt) { out.push(text(b.rt)); if (b.children) out.push(blocksToText(b.children)); }
    });
    return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  }
  function textToBlocks(s){
    var out = [], list = null;
    String(s || '').split(/\r?\n/).forEach(function(line){
      var bm = line.match(/^\s*[-•*]\s+(.*)$/), om = line.match(/^\s*\d{1,2}[.)]\s+(.*)$/);
      var kind = bm ? 'ul' : om ? 'ol' : null;
      if (kind) {
        if (!list || list.t !== kind) { list = { t:kind, items:[] }; out.push(list); }
        list.items.push({ rt:[{ text:(bm || om)[1].trim() }] });
        return;
      }
      list = null;
      if (line.trim()) out.push({ t:'p', rt:[{ text:line.trim() }] });
    });
    return out;
  }
  // Things a text box can't hold (photos, files) are kept beside it.
  function keptBlocks(blocks){ return (blocks || []).filter(function(b){ return b.t === 'image' || b.t === 'file'; }); }

  // ── Loading and saving ──
  function normalize(sections){
    return (Array.isArray(sections) ? sections : []).map(function(s){
      return {
        id: s.id || newId(), name: String(s.name || 'Meals'), notes: Array.isArray(s.notes) ? s.notes : [],
        meals: (Array.isArray(s.meals) ? s.meals : []).map(function(m){
          return { id: m.id || newId(), name: String(m.name || ''), kcal:n(m.kcal), p:n(m.p), c:n(m.c), f:n(m.f),
            mpm: m.mpm || null, recipe: Array.isArray(m.recipe) ? m.recipe : [] };
        })
      };
    });
  }

  // → { exists, title, sections, converted } ; converted = read from the old blocks, not saved yet.
  async function load(sb, clientId, recipes){
    var r = await sb.from('client_cookbooks').select('*').eq('client_id', clientId).maybeSingle();
    if (r.error) throw r.error;
    var row = r.data;
    if (!row) return { exists:false, title:'Cook Book', sections:[], converted:false, row:null };
    if (Array.isArray(row.sections)) return { exists:true, title:row.title || 'Cook Book', sections:normalize(row.sections), converted:false, row:row };
    return { exists:true, title:row.title || 'Cook Book', sections:fromBlocks(row.blocks || [], recipes), converted:true, row:row };
  }
  async function save(sb, clientId, title, sections){
    var u = await sb.from('client_cookbooks').upsert({ client_id:clientId, title:title || 'Cook Book', sections:sections }, { onConflict:'client_id' });
    if (u.error) throw u.error;
  }

  function findSection(sections, name){
    var want = String(name || '').trim().toLowerCase();
    var slot = window.MPMStore ? window.MPMStore.slotOf(name) : null;
    return sections.filter(function(s){
      var k = s.name.trim().toLowerCase();
      return k === want || (slot && window.MPMStore.slotOf(s.name) === slot);
    })[0] || null;
  }

  // Adds meals (from a meal plan or the Matrix), each under its section, made
  // if missing: list = [{ meal, section }…]. Meals already in the Cook Book are
  // skipped. Reads the Cook Book fresh so an edit made elsewhere is kept.
  // → { added, already, section } (counts; section = where the last one went)
  async function addMeals(sb, clientId, list, recipes){
    var cb = await load(sb, clientId, recipes);
    var sections = cb.sections, out = { added:0, already:0, section:null };
    list.forEach(function(x){
      var meal = x.meal, name = String(meal.name || 'Meal'), key = name.trim().toLowerCase();
      if (sections.some(function(s){ return s.meals.some(function(m){ return m.name.trim().toLowerCase() === key; }); })) { out.already++; return; }
      var sec = window.MPMStore ? window.MPMStore.findSlot(sections, x.section) : findSection(sections, x.section);
      if (!sec) { sec = { id:newId(), name:x.section || 'My meals', meals:[], notes:[] }; sections.push(sec); }
      sec.meals.push({ id:newId(), name:name, kcal:n(meal.kcal), p:n(meal.p), c:n(meal.c), f:n(meal.f),
        mpm: meal.mpm || null, recipe: Array.isArray(meal.recipe) ? meal.recipe : [] });
      out.added++; out.section = sec.name;
    });
    if (out.added) await save(sb, clientId, cb.title, sections);
    return out;
  }
  // One meal. → { already } or { added, section }
  async function addMeal(sb, clientId, meal, sectionName, recipes){
    var r = await addMeals(sb, clientId, [{ meal:meal, section:sectionName }], recipes);
    return r.added ? { added:true, section:r.section } : { already:true };
  }

  function macroLine(m){
    var bits = [];
    if (n(m.kcal) != null) bits.push(n(m.kcal) + ' kcal');
    var g = [['p','P'],['c','C'],['f','F']].filter(function(x){ return n(m[x[0]]) != null; }).map(function(x){ return n(m[x[0]]) + x[1]; });
    if (g.length) bits.push(g.join(' / '));
    return bits.join(' · ');
  }

  window.CBStore = {
    newId:newId, parseMacros:parseMacros, mealFromLine:mealFromLine, fromBlocks:fromBlocks,
    blocksToText:blocksToText, textToBlocks:textToBlocks, keptBlocks:keptBlocks,
    normalize:normalize, load:load, save:save, addMeal:addMeal, addMeals:addMeals, findSection:findSection, macroLine:macroLine
  };
})();
