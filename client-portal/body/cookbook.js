// Cook Book tab on the Body page (client-portal/body/index.html).
// The client's go-to meals, in sections they name themselves (Breakfast,
// Travel Day, Emergency Meal…). Each meal is a card with its macros per
// serving and, optionally, a recipe: from the Meal Prep Matrix, or their own.
// Cards go into a meal plan from here, and meal plans pick from here
// (meal-plans.js). Data: client_cookbooks.sections, read and saved through
// CBStore (../../meal-prep-matrix/cookbook-store.js). Both the client and the
// coach edit it; every change saves itself.
(function(){
  var SUPABASE_URL = window.CC_SUPABASE_URL || 'https://datrgkjqwyfcbmtwwifm.supabase.co';
  var SUPABASE_KEY = window.CC_SUPABASE_KEY || 'sb_publishable_HrGR9fNaldor1FvDa0sDWA_VM3EPTZ9';
  var COACH_EMAIL  = 'tywadebusiness@gmail.com';
  var BUCKET = 'client-uploads';
  var sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
  var Store = window.CBStore, MPM = window.MPMStore;
  var DOTS = ['#ffbd59', '#77d770', '#2a9df0', '#aa70d7', '#f02348', '#f58b1c'];
  var MAC = [ { k:'kcal', short:'kcal', long:'Calories', unit:'' }, { k:'p', short:'Prot', long:'Protein', unit:'g' },
              { k:'c', short:'Carb', long:'Carbs', unit:'g' }, { k:'f', short:'Fat', long:'Fat', unit:'g' } ];

  var st = {
    userId:null, clientId:null, isCoach:false, ready:false,
    title:'Cook Book', sections:[], converted:false, exists:false, oldBlocks:[],
    recipes:[], byKey:{}, urls:{},
    tab:'', open:null,      // open: { mode:'view'|'edit'|'add', id, draft, planOpen }
    saving:false, timer:null
  };

  function $(id){ return document.getElementById(id); }
  function esc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){ return { '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]; }); }
  function safeUrl(u){ return /^https?:\/\//i.test(String(u || '')) ? String(u) : ''; }
  function num(v){ return v === '' || v == null || !isFinite(+v) ? null : Math.round(+v * 10) / 10; }
  function fmt(v){ v = num(v); return v == null ? '–' : String(v); }
  function status(msg, isError){ var el = $('cbStatus'); el.textContent = msg || ''; el.classList.toggle('is-error', !!isError); }
  function allMeals(){ var out = []; st.sections.forEach(function(s){ s.meals.forEach(function(m){ out.push({ meal:m, section:s }); }); }); return out; }
  function find(id){ return allMeals().filter(function(x){ return x.meal.id === id; })[0] || null; }
  function sectionById(id){ return st.sections.filter(function(s){ return s.id === id; })[0] || null; }
  function matrixRecipe(m){ return m && m.mpm ? st.byKey[m.mpm] || null : null; }

  // ── Rich text (recipes and notes, block format of scripts/notion_client_import.sql) ──
  function spans(rt){
    return (rt || []).map(function(sp){
      var h = esc(sp.text).replace(/\n/g, '<br>');
      if (sp.b) h = '<strong>' + h + '</strong>';
      if (sp.i) h = '<em>' + h + '</em>';
      var href = safeUrl(sp.href);
      return href ? '<a href="' + esc(href) + '" target="_blank" rel="noopener">' + h + '</a>' : h;
    }).join('');
  }
  function render(blocks){
    return (blocks || []).map(function(b){
      switch (b.t) {
        case 'h1': case 'h2': case 'h3': return '<h5>' + spans(b.rt) + '</h5>';
        case 'p': return '<p>' + spans(b.rt) + '</p>';
        case 'quote': case 'callout': return '<blockquote>' + spans(b.rt) + render(b.children) + '</blockquote>';
        case 'divider': return '<hr>';
        case 'toggle': return '<details><summary>' + spans(b.rt) + '</summary>' + render(b.children) + '</details>';
        case 'ul': case 'ol': case 'todo': {
          var tag = b.t === 'ol' ? 'ol' : 'ul';
          return '<' + tag + '>' + (b.items || []).map(function(it){ return '<li>' + spans(it.rt) + render(it.children) + '</li>'; }).join('') + '</' + tag + '>';
        }
        case 'table': {
          var rows = b.rows || [];
          var head = b.header && rows.length ? '<thead><tr>' + rows[0].map(function(c){ return '<th>' + spans(c) + '</th>'; }).join('') + '</tr></thead>' : '';
          var body = (b.header ? rows.slice(1) : rows).map(function(r){ return '<tr>' + r.map(function(c){ return '<td>' + spans(c) + '</td>'; }).join('') + '</tr>'; }).join('');
          return '<div class="cb-table-wrap"><table>' + head + '<tbody>' + body + '</tbody></table></div>';
        }
        case 'image': {
          var src = b.path ? st.urls[b.path] : safeUrl(b.url);
          return src ? '<figure><img src="' + esc(src) + '" alt="' + esc((b.caption || []).map(function(c){ return c.text; }).join('') || 'Cook Book photo') + '" loading="lazy"></figure>' : '';
        }
        case 'file': {
          var href = b.path ? st.urls[b.path] : '';
          return href ? '<p><a href="' + esc(href) + '" target="_blank" rel="noopener">' + esc(b.name || 'File') + ' ↗</a></p>' : '';
        }
        default: return '';
      }
    }).join('');
  }
  function collectPaths(blocks, out){
    (blocks || []).forEach(function(b){
      if ((b.t === 'image' || b.t === 'file') && b.path) out.push(b.path);
      if (b.children) collectPaths(b.children, out);
      (b.items || []).forEach(function(it){ if (it.children) collectPaths(it.children, out); });
    });
    return out;
  }
  async function signUrls(){
    var paths = [];
    st.sections.forEach(function(s){ collectPaths(s.notes, paths); s.meals.forEach(function(m){ collectPaths(m.recipe, paths); }); });
    paths = paths.filter(function(p){ return !st.urls[p]; });
    if (!paths.length) return;
    var signed = await sb.storage.from(BUCKET).createSignedUrls(paths, 60 * 60);
    (signed.data || []).forEach(function(s){ if (s.signedUrl) st.urls[s.path] = s.signedUrl; });
  }

  // The Matrix's how-to (howto.js) loads the first time a Matrix recipe is opened.
  var howtoLoading = null;
  function loadHowto(){
    if (window.MPM_HOWTO) return Promise.resolve();
    if (!howtoLoading) howtoLoading = new Promise(function(res){
      var s = document.createElement('script'); s.src = '../../meal-prep-matrix/howto.js?v=20261217a'; s.onload = s.onerror = function(){ res(); }; document.head.appendChild(s);
    });
    return howtoLoading.then(function(){
      // Built-in recipes loaded before howto.js have no how-to yet.
      st.recipes.forEach(function(r){ if (!r.howto && !r.custom && window.MPM_HOWTO && window.MPM_HOWTO[r.name] && !r.edited) r.howto = window.MPM_HOWTO[r.name]; });
    });
  }

  // ── Saving: every change, a moment after the last one ──
  function changed(){
    st.converted = false; st.exists = true;
    clearTimeout(st.timer);
    status('Saving…');
    st.timer = setTimeout(saveNow, 400);
  }
  async function saveNow(){
    clearTimeout(st.timer); st.timer = null;
    st.saving = true;
    var ok = true;
    try {
      await Store.save(sb, st.clientId, st.title, st.sections);
      status('Saved.');
      setTimeout(function(){ if ($('cbStatus').textContent === 'Saved.') status(''); }, 2000);
    } catch (e) {
      ok = false;
      status(/sections/.test(e.message || '') ? 'Couldn’t save: run scripts/client_cookbook_sections.sql in Supabase.'
        : /row-level security|permission/i.test(e.message || '') ? 'Couldn’t save: editing the Cook Book needs scripts/notion_client_import.sql re-run in Supabase.'
        : 'Couldn’t save: ' + e.message, true);
    }
    st.saving = false;
    if (window.CCMealPlans && window.CCMealPlans.cookbookChanged) window.CCMealPlans.cookbookChanged();
    return ok;
  }
  window.addEventListener('beforeunload', function(e){ if (st.timer) { saveNow(); e.preventDefault(); e.returnValue = ''; } });

  // ── Drawing ──
  function macroTiles(m, cls){
    return '<div class="' + cls + '">' + MAC.map(function(x){
      var v = num(m[x.k]);
      return '<div' + (v == null ? ' class="is-na"' : '') + '><b>' + (v == null ? '–' : fmt(v) + x.unit) + '</b><small>' + (cls === 'cb-mac' ? x.short : x.long) + '</small></div>';
    }).join('') + '</div>';
  }
  function srcLabel(m){
    if (m.mpm) return '<span class="cb-src is-mpm">Meal Prep Matrix recipe</span>';
    if (m.recipe && m.recipe.length) return '<span class="cb-src is-own">My own · recipe added</span>';
    return '<span class="cb-src">My own · no recipe</span>';
  }
  function cardHtml(m){
    var hasRecipe = !!(m.mpm || (m.recipe && m.recipe.length));
    return '<div class="cb-card" data-open="' + esc(m.id) + '" role="button" tabindex="0" aria-label="Open ' + esc(m.name) + '">'
      + '<div class="cb-card-name">' + esc(m.name || 'Untitled meal') + '</div>' + srcLabel(m)
      + macroTiles(m, 'cb-mac')
      + '<div class="cb-card-foot"><span>' + (hasRecipe ? 'Recipe →' : 'Add a recipe') + '</span>'
      + '<button type="button" class="cb-plan-btn" data-to-plan="' + esc(m.id) + '">+ Meal plan</button></div></div>';
  }
  function paint(){
    var box = $('cbBody');
    $('cbTitle').textContent = st.title;
    var total = allMeals().length;
    if (st.tab && !sectionById(st.tab)) st.tab = '';

    var h = '<div class="cb-tabs" role="tablist" aria-label="Sections">'
      + '<button type="button" class="cb-tab' + (!st.tab ? ' is-on' : '') + '" data-tab="">All<small>' + total + '</small></button>'
      + st.sections.map(function(s){
          return '<button type="button" class="cb-tab' + (st.tab === s.id ? ' is-on' : '') + '" data-tab="' + esc(s.id) + '">' + esc(s.name) + '<small>' + s.meals.length + '</small></button>';
        }).join('')
      + '<button type="button" class="cb-tab cb-tab--add" data-new-section>+ New section</button></div>';

    if (!st.sections.length) {
      h += '<div class="cb-empty-state"><p>' + (st.isCoach
        ? 'No Cook Book yet. Add their go-to meals, import it from their Notion dashboard, or pull recipes from the Meal Prep Matrix.'
        : 'No Cook Book yet. Add the meals you make most: breakfasts, lunches, a travel-day order, an emergency meal… Type your own, paste a list, import a CSV or Excel file, or pick from the Meal Prep Matrix.') + '</p>'
        + '<div class="cb-starters">' + ['Breakfast', 'Lunch', 'Dinner', 'Snacks', 'Travel Day', 'Emergency Meal'].map(function(n){
            return '<button type="button" class="mp-mini" data-starter="' + esc(n) + '">+ ' + esc(n) + '</button>';
          }).join('') + '</div></div>';
    }

    st.sections.forEach(function(s, si){
      if (st.tab && st.tab !== s.id) return;
      h += '<section class="cb-sec" data-sec="' + esc(s.id) + '"><div class="cb-sec-h">'
        + '<span class="cb-dot" style="background:' + DOTS[si % DOTS.length] + '"></span>'
        + '<h4>' + esc(s.name) + '</h4><span class="cb-count">' + s.meals.length + ' option' + (s.meals.length === 1 ? '' : 's') + '</span>'
        + '<span class="cb-sec-tools">'
        + (!(s.notes && s.notes.length) ? '<button type="button" class="mp-link mp-link--muted" data-edit-notes="' + esc(s.id) + '">+ Notes</button>' : '')
        + '<button type="button" class="mp-link mp-link--muted" data-rename="' + esc(s.id) + '">Rename</button>'
        + (si > 0 ? '<button type="button" class="cb-icon" data-move-sec="' + esc(s.id) + '" data-dir="-1" aria-label="Move ' + esc(s.name) + ' up" title="Move up">↑</button>' : '')
        + (si < st.sections.length - 1 ? '<button type="button" class="cb-icon" data-move-sec="' + esc(s.id) + '" data-dir="1" aria-label="Move ' + esc(s.name) + ' down" title="Move down">↓</button>' : '')
        + '<button type="button" class="cb-icon cb-icon--danger" data-del-sec="' + esc(s.id) + '" aria-label="Delete ' + esc(s.name) + '" title="Delete section">×</button>'
        + '</span></div>';
      if (s.notes && s.notes.length) {
        h += '<div class="cb-notes"><div class="cb-rich">' + render(s.notes) + '</div>'
          + '<button type="button" class="mp-link mp-link--muted" data-edit-notes="' + esc(s.id) + '">Edit notes</button></div>';
      }
      h += '<div class="cb-grid">' + s.meals.map(cardHtml).join('')
        + '<button type="button" class="cb-card cb-card--new" data-add-in="' + esc(s.id) + '"><span>+</span>Add to ' + esc(s.name) + '</button></div></section>';
    });
    if (st.sections.length && !st.tab) {
      h += '<button type="button" class="cb-newsec" data-new-section>+ New section<em>Breakfast, Pre-workout, Travel Day, Emergency Meal, Date Night… anything you want.</em></button>';
    }
    if (st.converted && st.oldBlocks.length) {
      h += '<p class="cb-hint">Your Cook Book was moved into cards from your old page. Anything that wasn’t a meal is kept as notes under its section.</p>';
    }
    box.innerHTML = h;
    $('cbImport').hidden = !(st.isCoach && !st.sections.length);
    $('cbSheet').hidden = $('cbPaste').hidden = false;
    $('cbAdd').hidden = false;
  }

  // ── The pop-up: a meal (view), or the add / edit form ──
  function openSheet(o){ st.open = o; drawSheet(); $('cbModal').hidden = false; document.body.style.overflow = 'hidden'; }
  function closeSheet(){
    if (st.open && (st.open.mode === 'edit' || st.open.mode === 'add') && st.open.dirty && !confirm('Close without saving?')) return;
    st.open = null; $('cbModal').hidden = true; document.body.style.overflow = ''; $('cbSheetBody').innerHTML = '';
  }

  function recipeHtml(m){
    var r = matrixRecipe(m);
    if (r) {
      var h = r.howto;
      if (!h && !window.MPM_HOWTO) return '<p class="cb-muted">Loading the recipe…</p>';
      if (!h) return '<p class="cb-nocook">Grab-and-go: nothing to cook.</p>';
      var ing = h.filter(function(s){ return s.ul && /1\s*serving/i.test(s.h); })[0] || h.filter(function(s){ return s.ul; })[0];
      var other = h.filter(function(s){ return s.ul && !/serving/i.test(s.h) && s !== ing; });
      var steps = h.filter(function(s){ return s.ol; });
      return '<div class="cb-recipe"><div><h5>Ingredients' + (ing && /1\s*serving/i.test(ing.h) ? ' · 1 serving' : '') + '</h5>'
        + (ing ? '<ul>' + ing.ul.map(function(x){ return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>' : '')
        + other.map(function(s){ return '<h5>' + esc(s.h) + '</h5><ul>' + s.ul.map(function(x){ return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>'; }).join('')
        + '</div><div>' + (steps.length ? '<h5>How to make it</h5>' : '') + steps.map(function(s){ return '<ol>' + s.ol.map(function(x){ return '<li>' + esc(x) + '</li>'; }).join('') + '</ol>'; }).join('') + '</div></div>';
    }
    if (m.mpm) return '<p class="cb-muted">This recipe isn’t in the Meal Prep Matrix any more.</p>';
    if (m.recipe && m.recipe.length) return '<div class="cb-rich cb-own-recipe">' + render(m.recipe) + '</div>';
    return '<div class="cb-norecipe"><p>No recipe yet. That’s fine: the name and macros are enough to plan with.</p><button type="button" class="mp-link" data-edit-recipe>+ Add a recipe</button></div>';
  }

  function viewHtml(x){
    var m = x.meal, s = x.section;
    return '<p class="cp-kicker">' + esc(s.name) + (m.mpm ? ' · from the Meal Prep Matrix' : '') + '</p>'
      + '<h3 class="cb-sheet-title" id="cbSheetTitle">' + esc(m.name || 'Untitled meal') + '</h3>'
      + macroTiles(m, 'cb-bigmac')
      + '<p class="cb-muted">Per serving.</p>'
      + recipeHtml(m)
      + (st.open.planOpen ? planFormHtml(m, s) : '')
      + '<div class="cb-sheet-actions">'
      + '<button type="button" class="rt-btn" data-edit>Edit</button>'
      + '<label class="cb-move"><span>Section</span><select data-move-meal>' + st.sections.map(function(o){ return '<option value="' + esc(o.id) + '"' + (o.id === s.id ? ' selected' : '') + '>' + esc(o.name) + '</option>'; }).join('') + '</select></label>'
      + '<button type="button" class="rt-btn rt-btn--danger" data-del-meal>Delete</button>'
      + '<button type="button" class="rt-btn rt-btn--primary" data-plan-open>+ Add to meal plan</button>'
      + '</div><p class="rt-status" id="cbSheetStatus" role="status"></p>';
  }

  // Add to a meal plan: the plans on this page (meal-plans.js), so the plan
  // editor shows the change at once and doesn't save over it.
  function plans(){ var mp = window.CCMealPlans; return mp && mp.st ? mp.st.plans || [] : []; }
  function planFormHtml(m, s){
    var list = plans(), o = st.open;
    if (!list.length) return '<div class="cb-planform"><p class="cb-muted">No meal plans yet. Make one in Meal plans, then add this to it.</p></div>';
    if (!o.planId || !list.some(function(p){ return p.id === o.planId; })) {
      var active = window.CCMealPlans.st.activeId;
      o.planId = list.some(function(p){ return p.id === active; }) ? active : list[0].id;
    }
    var plan = list.filter(function(p){ return p.id === o.planId; })[0];
    var slots = (plan.meals || []).map(function(x){ return x.name; }).filter(Boolean);
    var guess = MPM.slotsIn(s.name)[0] || null;
    MPM.SLOTS.forEach(function(n){ if (!MPM.findSlot(plan.meals, n) && (n === guess || ['Breakfast','Lunch','Dinner','Snacks'].indexOf(n) >= 0)) slots.push(n); });
    if (!o.slot || slots.indexOf(o.slot) < 0) o.slot = (MPM.findSlot(slots.map(function(n){ return { name:n }; }), guess || s.name) || { name:slots[0] }).name;
    return '<div class="cb-planform"><label class="cb-lbl" for="cbPlanPick">Meal plan</label>'
      + '<select id="cbPlanPick" class="cb-input">' + list.map(function(p){ return '<option value="' + esc(p.id) + '"' + (p.id === o.planId ? ' selected' : '') + '>' + esc(p.title || 'Meal plan') + '</option>'; }).join('') + '</select>'
      + '<span class="cb-lbl">Meal</span><div class="cb-pills">' + slots.map(function(n){
          return '<button type="button" class="cb-pill' + (n === o.slot ? ' is-on' : '') + '" data-slot="' + esc(n) + '">' + esc(n) + '</button>';
        }).join('') + '</div>'
      + '<button type="button" class="rt-btn rt-btn--primary cb-planform-go" data-plan-add>Add to ' + esc(o.slot) + '</button></div>';
  }
  function addToPlan(m){
    var mp = window.CCMealPlans, o = st.open;
    var plan = plans().filter(function(p){ return p.id === o.planId; })[0];
    if (!plan) return;
    plan.meals = MPM.addToMeals(plan.meals, o.slot, { name:m.name, kcal:num(m.kcal), p:num(m.p), c:num(m.c), f:num(m.f), cb:m.id });
    // addToMeals copies; meal-plans.js normalizes its rows, so keep its shape.
    mp.st.activeId = plan.id;
    mp.queueSave(plan);
    if (mp.rerender) mp.rerender(); else mp.renderEditor();
    o.planOpen = false;
    drawSheet();
    var el = $('cbSheetStatus');
    if (el) el.innerHTML = 'Added to ' + esc(o.slot) + ' in “' + esc(plan.title || 'Meal plan') + '”. <a href="#nutrition/mealplans" data-goto-plans>Open meal plans</a>';
  }

  // Add / edit form. draft: { name, kcal, p, c, f, mpm, recipeText, sectionId, newSection }
  function suggestions(q){
    q = String(q || '').trim().toLowerCase();
    if (q.length < 2) return [];
    var words = q.split(/\s+/);
    return st.recipes.filter(function(r){ var n = r.name.toLowerCase(); return words.every(function(w){ return n.indexOf(w) >= 0; }); })
      .sort(function(a, b){ return (a.name.toLowerCase().indexOf(q) === 0 ? -1 : 0) - (b.name.toLowerCase().indexOf(q) === 0 ? -1 : 0) || a.name.localeCompare(b.name); })
      .slice(0, 6);
  }
  function suggestHtml(d){
    var list = d.mpm ? [] : suggestions(d.name);
    if (!list.length || d.hideSuggest) return '';
    return '<div class="cb-suggest" role="listbox">' + list.map(function(r){
      return '<button type="button" data-pick="' + esc(r.key) + '"><span>' + esc(r.name) + ' <em class="cb-tag">Matrix</em></span><small>' + esc(Store.macroLine(r) || 'no macros') + '</small></button>';
    }).join('') + '<button type="button" data-pick=""><span>Use “' + esc(d.name.trim()) + '” as my own meal</span><small>type the macros</small></button></div>';
  }
  function formHtml(){
    var o = st.open, d = o.draft, r = d.mpm ? st.byKey[d.mpm] : null;
    var h = '<p class="cp-kicker">' + (o.mode === 'add' ? 'Cook Book' : esc((sectionById(d.sectionId) || {}).name || 'Cook Book')) + '</p>'
      + '<h3 class="cb-sheet-title" id="cbSheetTitle">' + (o.mode === 'add' ? 'Add a meal' : 'Edit meal') + '</h3>'
      + '<label class="cb-lbl" for="cbName">Meal</label>'
      + '<input class="cb-input" id="cbName" data-d="name" value="' + esc(d.name) + '" placeholder="Overnight oats, Chipotle bowl, protein shake + banana…" autocomplete="off" maxlength="140">'
      + '<div id="cbSuggest">' + suggestHtml(d) + '</div>'
      + (r ? '<p class="cb-linked">Linked to the Matrix recipe <b>' + esc(r.name) + '</b>. <button type="button" class="mp-link mp-link--muted" data-unlink>Unlink</button></p>'
           : '<p class="cb-muted">Type a name. Pick a Matrix recipe to fill the macros and recipe for you, or keep typing to add your own.</p>')
      + '<span class="cb-lbl">Macros per serving</span><div class="cb-macin">'
      + MAC.map(function(x){ return '<label><span>' + x.long + (x.unit ? ' g' : '') + '</span><input type="number" min="0" step="any" inputmode="decimal" class="cb-input" data-d="' + x.k + '" value="' + (d[x.k] == null ? '' : esc(d[x.k])) + '"></label>'; }).join('')
      + '</div><span class="cb-lbl">Section</span><div class="cb-pills">'
      + st.sections.map(function(s){ return '<button type="button" class="cb-pill' + (d.sectionId === s.id ? ' is-on' : '') + '" data-pick-sec="' + esc(s.id) + '">' + esc(s.name) + '</button>'; }).join('')
      + '<button type="button" class="cb-pill' + (d.sectionId === 'new' ? ' is-on' : '') + '" data-pick-sec="new">+ New</button></div>'
      + (d.sectionId === 'new' ? '<input class="cb-input cb-newsec-in" data-d="newSection" value="' + esc(d.newSection || '') + '" placeholder="Section name: Travel Day, Emergency Meal…" maxlength="60">' : '');
    if (r) {
      h += '<span class="cb-lbl">Recipe</span><p class="cb-muted">From the Meal Prep Matrix. <button type="button" class="mp-link" data-own-recipe>Use my own recipe instead</button></p>';
    } else {
      h += '<label class="cb-lbl" for="cbRecipe">Recipe <small>(optional)</small></label>'
        + '<textarea class="cb-input cb-ta" id="cbRecipe" data-d="recipeText" rows="7" placeholder="Ingredients and steps, a link, anything. One per line; start a line with - for a bullet or 1. for a step. Leave blank if you don’t need one.">' + esc(d.recipeText || '') + '</textarea>'
        + (d.kept && d.kept.length ? '<p class="cb-muted">' + d.kept.length + ' photo' + (d.kept.length === 1 ? '' : 's') + ' from the old page stay with this recipe.</p>' : '');
    }
    h += '<div class="cb-sheet-actions"><button type="button" class="rt-btn" data-cancel>Cancel</button>'
      + '<button type="button" class="rt-btn rt-btn--primary" data-save-meal>' + (o.mode === 'add' ? 'Add to Cook Book' : 'Save') + '</button></div>'
      + '<p class="rt-status" id="cbSheetStatus" role="status"></p>';
    return h;
  }

  function notesHtml(){
    var s = sectionById(st.open.id);
    return '<p class="cp-kicker">' + esc(s.name) + '</p><h3 class="cb-sheet-title" id="cbSheetTitle">Section notes</h3>'
      + '<p class="cb-muted">Tips, swaps, restaurant orders, anything that goes with this section.</p>'
      + '<textarea class="cb-input cb-ta" id="cbNotes" rows="10">' + esc(st.open.text) + '</textarea>'
      + (st.open.kept.length ? '<p class="cb-muted">' + st.open.kept.length + ' photo' + (st.open.kept.length === 1 ? '' : 's') + ' stay with these notes.</p>' : '')
      + '<div class="cb-sheet-actions"><button type="button" class="rt-btn" data-cancel>Cancel</button><button type="button" class="rt-btn rt-btn--primary" data-save-notes>Save notes</button></div>';
  }

  function drawSheet(){
    var o = st.open; if (!o) return;
    var box = $('cbSheetBody');
    if (o.mode === 'view') {
      var x = find(o.id); if (!x) { closeSheet(); return; }
      box.innerHTML = viewHtml(x);
      if (x.meal.mpm && !window.MPM_HOWTO) loadHowto().then(function(){ if (st.open && st.open.id === o.id && st.open.mode === 'view') drawSheet(); });
    } else if (o.mode === 'notes') box.innerHTML = notesHtml();
    else box.innerHTML = formHtml();
  }

  function startAdd(sectionId, name){
    var sid = sectionId || (st.tab && sectionById(st.tab) ? st.tab : st.sections.length ? st.sections[0].id : 'new');
    openSheet({ mode:'add', draft:{ name:name || '', kcal:null, p:null, c:null, f:null, mpm:null, recipeText:'', kept:[], sectionId:sid, newSection: sid === 'new' && !st.sections.length ? 'Breakfast' : '' } });
    var el = $('cbName'); if (el) el.focus();
  }
  function startEdit(id){
    var x = find(id); if (!x) return;
    var m = x.meal;
    openSheet({ mode:'edit', id:id, draft:{ name:m.name, kcal:m.kcal, p:m.p, c:m.c, f:m.f, mpm:m.mpm,
      recipeText:Store.blocksToText(m.recipe), kept:Store.keptBlocks(m.recipe), sectionId:x.section.id, newSection:'', hideSuggest:true } });
  }
  function pickRecipe(key){
    var d = st.open.draft, r = st.byKey[key];
    d.hideSuggest = true;
    if (r) { d.mpm = r.key; d.name = r.name; ['kcal','p','c','f'].forEach(function(k){ d[k] = num(r[k]); }); d.recipeText = ''; }
    st.open.dirty = true;
    drawSheet();
  }
  function saveDraft(){
    var o = st.open, d = o.draft;
    var name = String(d.name || '').trim();
    if (!name) { $('cbSheetStatus').textContent = 'Give the meal a name.'; $('cbSheetStatus').classList.add('is-error'); $('cbName').focus(); return; }
    var sec;
    if (d.sectionId === 'new') {
      var sn = String(d.newSection || '').trim();
      if (!sn) { $('cbSheetStatus').textContent = 'Name the new section.'; $('cbSheetStatus').classList.add('is-error'); return; }
      sec = Store.findSection(st.sections, sn);
      if (!sec) { sec = { id:Store.newId(), name:sn, meals:[], notes:[] }; st.sections.push(sec); }
    } else sec = sectionById(d.sectionId) || st.sections[0];
    var recipe = d.mpm ? [] : Store.textToBlocks(d.recipeText).concat(d.kept || []);
    var fields = { name:name, kcal:num(d.kcal), p:num(d.p), c:num(d.c), f:num(d.f), mpm:d.mpm || null, recipe:recipe };
    var id;
    if (o.mode === 'edit') {
      var x = find(o.id); if (!x) return;
      Object.assign(x.meal, fields);
      if (x.section !== sec) { x.section.meals.splice(x.section.meals.indexOf(x.meal), 1); sec.meals.push(x.meal); }
      id = x.meal.id;
    } else {
      id = Store.newId();
      sec.meals.push(Object.assign({ id:id }, fields));
    }
    changed(); signUrls().then(paint); paint();
    st.open = { mode:'view', id:id }; drawSheet();
  }

  // ── Events ──
  function onBodyClick(e){
    var t = e.target;
    var b = t.closest('button, [data-open]'); if (!b) return;
    if (b.hasAttribute('data-to-plan')) { e.stopPropagation(); openSheet({ mode:'view', id:b.getAttribute('data-to-plan'), planOpen:true }); return; }
    if (b.hasAttribute('data-open')) { openSheet({ mode:'view', id:b.getAttribute('data-open') }); return; }
    if (b.hasAttribute('data-tab')) { st.tab = b.getAttribute('data-tab'); paint(); return; }
    if (b.hasAttribute('data-add-in')) { startAdd(b.getAttribute('data-add-in')); return; }
    if (b.hasAttribute('data-starter')) {
      var name = b.getAttribute('data-starter');
      var s = { id:Store.newId(), name:name, meals:[], notes:[] };
      st.sections.push(s); changed(); paint(); startAdd(s.id); return;
    }
    if (b.hasAttribute('data-new-section')) {
      var n = prompt('Name the new section (Breakfast, Travel Day, Emergency Meal…)');
      if (n == null || !n.trim()) return;
      var ns = Store.findSection(st.sections, n.trim()) || { id:Store.newId(), name:n.trim().slice(0, 60), meals:[], notes:[] };
      if (st.sections.indexOf(ns) < 0) { st.sections.push(ns); changed(); }
      st.tab = ''; paint();
      var el = document.querySelector('[data-sec="' + ns.id + '"]'); if (el) el.scrollIntoView({ behavior:'smooth', block:'start' });
      return;
    }
    if (b.hasAttribute('data-rename')) {
      var rs = sectionById(b.getAttribute('data-rename'));
      var nn = prompt('Rename section', rs.name);
      if (nn == null || !nn.trim()) return;
      rs.name = nn.trim().slice(0, 60); changed(); paint(); return;
    }
    if (b.hasAttribute('data-move-sec')) {
      var i = st.sections.indexOf(sectionById(b.getAttribute('data-move-sec'))), j = i + +b.getAttribute('data-dir');
      if (i < 0 || j < 0 || j >= st.sections.length) return;
      var tmp = st.sections[i]; st.sections[i] = st.sections[j]; st.sections[j] = tmp;
      changed(); paint(); return;
    }
    if (b.hasAttribute('data-del-sec')) {
      var ds = sectionById(b.getAttribute('data-del-sec'));
      if ((ds.meals.length || ds.notes.length) && !confirm('Delete “' + ds.name + '” and its ' + ds.meals.length + ' meal' + (ds.meals.length === 1 ? '' : 's') + '? This can’t be undone.')) return;
      st.sections.splice(st.sections.indexOf(ds), 1); changed(); paint(); return;
    }
    if (b.hasAttribute('data-edit-notes')) {
      var es = sectionById(b.getAttribute('data-edit-notes'));
      openSheet({ mode:'notes', id:es.id, text:Store.blocksToText(es.notes), kept:Store.keptBlocks(es.notes) });
      var ta = $('cbNotes'); if (ta) ta.focus();
    }
  }
  function onBodyKey(e){
    if ((e.key === 'Enter' || e.key === ' ') && e.target.hasAttribute && e.target.hasAttribute('data-open')) { e.preventDefault(); openSheet({ mode:'view', id:e.target.getAttribute('data-open') }); }
  }

  function onSheetClick(e){
    var t = e.target, o = st.open; if (!o) return;
    if (t.closest('[data-goto-plans]')) { e.preventDefault(); closeSheet(); if (window.CCBodyNav) window.CCBodyNav('nutrition/mealplans'); return; }
    var b = t.closest('button'); if (!b) return;
    if (b.hasAttribute('data-cancel')) { if (o.mode === 'edit') { st.open = { mode:'view', id:o.id }; drawSheet(); } else closeSheet(); return; }
    if (o.mode === 'view') {
      var x = find(o.id); if (!x) return;
      if (b.hasAttribute('data-edit') || b.hasAttribute('data-edit-recipe')) { startEdit(o.id); if (b.hasAttribute('data-edit-recipe')) { var r = $('cbRecipe'); if (r) r.focus(); } return; }
      if (b.hasAttribute('data-del-meal')) {
        if (!confirm('Delete “' + x.meal.name + '” from your Cook Book?')) return;
        x.section.meals.splice(x.section.meals.indexOf(x.meal), 1); changed(); paint(); st.open = null; closeSheet(); return;
      }
      if (b.hasAttribute('data-plan-open')) { o.planOpen = !o.planOpen; drawSheet(); return; }
      if (b.hasAttribute('data-slot')) { o.slot = b.getAttribute('data-slot'); drawSheet(); return; }
      if (b.hasAttribute('data-plan-add')) { addToPlan(x.meal); return; }
      return;
    }
    if (o.mode === 'notes') {
      if (b.hasAttribute('data-save-notes')) {
        var s = sectionById(o.id);
        s.notes = Store.textToBlocks($('cbNotes').value).concat(o.kept || []);
        changed(); paint(); st.open = null; closeSheet();
      }
      return;
    }
    var d = o.draft;
    if (b.hasAttribute('data-pick')) { var k = b.getAttribute('data-pick'); if (k) pickRecipe(k); else { d.hideSuggest = true; drawSheet(); var m = document.querySelector('#cbSheetBody [data-d="kcal"]'); if (m) m.focus(); } return; }
    if (b.hasAttribute('data-unlink')) { d.mpm = null; d.hideSuggest = true; o.dirty = true; drawSheet(); return; }
    if (b.hasAttribute('data-own-recipe')) {
      var rr = st.byKey[d.mpm];
      d.recipeText = rr && rr.howto ? Store.blocksToText(rr.howto.filter(function(sec){ return !/7\s*serving/i.test(sec.h); }).reduce(function(acc, sec){
        acc.push({ t:'p', rt:[{ text:sec.h }] });
        acc.push(sec.ol ? { t:'ol', items:sec.ol.map(function(v){ return { rt:[{ text:v }] }; }) } : { t:'ul', items:(sec.ul || []).map(function(v){ return { rt:[{ text:v }] }; }) });
        return acc;
      }, [])) : '';
      d.mpm = null; o.dirty = true; drawSheet(); var ta2 = $('cbRecipe'); if (ta2) ta2.focus(); return;
    }
    if (b.hasAttribute('data-pick-sec')) { d.sectionId = b.getAttribute('data-pick-sec'); o.dirty = true; drawSheet(); if (d.sectionId === 'new') { var ni = document.querySelector('.cb-newsec-in'); if (ni) ni.focus(); } return; }
    if (b.hasAttribute('data-save-meal')) { saveDraft(); return; }
  }
  function onSheetInput(e){
    var o = st.open; if (!o) return;
    var el = e.target, k = el.getAttribute && el.getAttribute('data-d');
    if (o.mode === 'view' && el.id === 'cbPlanPick') { o.planId = el.value; o.slot = ''; drawSheet(); return; }
    if (o.mode === 'view' && el.hasAttribute('data-move-meal')) {
      var x = find(o.id), to = sectionById(el.value);
      if (x && to && to !== x.section) { x.section.meals.splice(x.section.meals.indexOf(x.meal), 1); to.meals.push(x.meal); changed(); paint(); drawSheet(); }
      return;
    }
    if (!k || !o.draft) return;
    o.dirty = true;
    o.draft[k] = el.type === 'number' ? (el.value === '' ? null : num(el.value)) : el.value;
    if (k === 'name') {
      // Typing a different name unlinks a Matrix pick; suggestions follow the typing.
      if (o.draft.mpm && st.byKey[o.draft.mpm] && st.byKey[o.draft.mpm].name !== el.value) o.draft.mpm = null;
      o.draft.hideSuggest = false;
      $('cbSuggest').innerHTML = suggestHtml(o.draft);
    }
  }

  // ── Imports: Notion (coach), and a spreadsheet (client or coach) ──
  async function call(body){
    var r = await sb.functions.invoke('notion-client-import', { body: body });
    if (r.error) {
      var msg = r.error.message;
      if (r.error.context && r.error.context.status === 404) msg = 'The notion-client-import function is not deployed yet.';
      try { var j = await r.error.context.json(); if (j && j.error) msg = j.error; } catch (e) { /* not json */ }
      throw new Error(msg);
    }
    if (r.data && r.data.error) throw new Error(r.data.error);
    return r.data || {};
  }
  async function importNow(){
    var btn = $('cbImport');
    btn.disabled = true;
    status('Finding the Cook Book in Notion…');
    try {
      var l = await call({ action:'link', client_id:st.clientId });
      if (!l.link.cookbook) throw new Error((l.notes || []).join(' ') || 'No Cook Book found on their Notion dashboard.');
      status('Copying ' + l.link.cookbook.title + '…');
      var d = await call({ action:'cookbook', client_id:st.clientId, link:l.link });
      // A fresh import replaces the page: read it into cards again.
      await sb.from('client_cookbooks').update({ sections:null }).eq('client_id', st.clientId);
      await load();
      status('Imported.' + ((d.notes || []).length ? ' ' + d.notes.join(' ') : ''));
    } catch (e) {
      status(e.message, true);
    } finally {
      btn.disabled = false;
    }
  }

  var SHEET_FIELDS = [
    { key:'category', label:'Category', aliases:['Meal type','Meal time','Section','Course','Type','Group','When'] },
    { key:'name', label:'Meal', aliases:['Name','Recipe','Recipe name','Meal name','Dish','Title','Food','Item'] },
    { key:'calories', label:'Calories', aliases:['kcal','Cals','Cal','Energy'] },
    { key:'protein', label:'Protein', aliases:['Protein (g)','P','Pro'] },
    { key:'carbs', label:'Carbs', aliases:['Carbohydrates','Carbs (g)','C','Carb'] },
    { key:'fat', label:'Fat', aliases:['Fats','Fat (g)','F'] },
    { key:'ingredients', label:'Ingredients', aliases:['Ingredient list','What you need','Groceries'] },
    { key:'steps', label:'Instructions', aliases:['Steps','Directions','Method','How to make','Recipe steps','Preparation'] },
    { key:'notes', label:'Notes', aliases:['Note','Tips','Comments'] },
    { key:'link', label:'Link', aliases:['URL','Recipe link','Source','Website'] }
  ];
  var SHEET_TEMPLATE = [
    ['Category','Meal','Calories','Protein','Carbs','Fat','Ingredients','Instructions','Notes','Link'],
    ['Breakfast','Overnight Oats','365','34','43','7','1/2 cup oats; 1 scoop protein powder; 1/2 cup Greek yogurt; 1/2 cup almond milk','Mix everything in a jar. Refrigerate overnight.','Top with berries',''],
    ['Lunch','Chicken Rice Bowl','520','45','55','12','6 oz chicken breast; 1 cup rice; 1 cup broccoli; teriyaki sauce','Cook the rice. Grill the chicken. Steam the broccoli. Assemble.','Meal prep 4 at once',''],
    ['Travel Day','Chipotle bowl','620','62','28','28','','','Double chicken, no rice','']
  ];
  function sheetList(v){ return String(v).split(/\r?\n|;\s*/).map(function(s){ return s.replace(/^\s*(?:[-*•]|\d{1,2}[.)])\s*/, '').trim(); }).filter(Boolean); }
  function sheetNum(v){ var m = String(v || '').match(/[\d.]+/); return m ? num(m[0]) : null; }
  function sheetMeal(r){
    var recipe = [];
    if (r.ingredients) { var ing = sheetList(r.ingredients); recipe.push({ t:'p', rt:[{ text:'Ingredients', b:true }] }); recipe.push({ t:'ul', items:ing.map(function(s){ return { rt:[{ text:s }] }; }) }); }
    if (r.steps) {
      var steps = sheetList(r.steps);
      recipe.push({ t:'p', rt:[{ text:'Steps', b:true }] });
      recipe.push(steps.length > 1 ? { t:'ol', items:steps.map(function(s){ return { rt:[{ text:s }] }; }) } : { t:'p', rt:[{ text:steps[0] || r.steps }] });
    }
    if (r.notes) recipe.push({ t:'p', rt:[{ text:'Notes: ', i:true }, { text:r.notes }] });
    var href = safeUrl(/^www\./i.test(r.link || '') ? 'https://' + r.link : r.link);
    if (href) recipe.push({ t:'p', rt:[{ text:'Recipe link', href:href }] });
    var m = { id:Store.newId(), name:String(r.name).trim(), kcal:sheetNum(r.calories), p:sheetNum(r.protein), c:sheetNum(r.carbs), f:sheetNum(r.fat), mpm:null, recipe:recipe };
    var match = st.recipes.filter(function(x){ return x.name.toLowerCase() === m.name.toLowerCase(); })[0];
    if (match && !recipe.length) { m.mpm = match.key; ['kcal','p','c','f'].forEach(function(k){ if (m[k] == null) m[k] = num(match[k]); }); }
    return m;
  }
  // Pasted text → the same rows a file gives (list-paste.js; macros by meal-paste.js).
  function parsePaste(text){
    var secs = ['Breakfast', 'Lunch', 'Dinner', 'Snack', 'Dessert', 'Pre-workout', 'Post-workout', 'Travel Day', 'Emergency Meal', 'Date Night'];
    var own = st.sections.map(function(s){ return s.name; });
    return window.CCListPaste.parse(text, {
      title:'name', group:'category', anyGroup:true,
      fields: SHEET_FIELDS.map(function(f){
        return Object.assign({ type: /^(ingredients|steps|notes)$/.test(f.key) ? 'long' : f.key === 'link' ? 'url' : f.key === 'category' ? 'select' : 'text' }, f, f.key === 'category' ? { options: own.concat(secs) } : null);
      }),
      read: function(line){
        var r = window.CCMealPaste.read(line), v = {};
        [['kcal','calories'],['p','protein'],['c','carbs'],['f','fat']].forEach(function(k){ if (r.v[k[0]] != null) v[k[1]] = String(r.v[k[0]]); });
        return { name: r.any && /^(?:macros?|per serving|nutrition|total)?$/i.test(r.name) ? '' : r.name, values: v };
      }
    });
  }
  function pasteLine(r){
    return [r.name, [r.category, r.calories && r.calories + ' kcal', r.protein && r.protein + 'P', r.carbs && r.carbs + 'C', r.fat && r.fat + 'F',
      r.ingredients && sheetList(r.ingredients).length + ' ingredients', r.steps && 'Instructions', r.notes && 'Notes', r.link && 'Link'].filter(Boolean).join(' · ')];
  }
  async function importSheet(file, mode, say){
    return importMeals(window.CCSheet.records(await window.CCSheet.read(file), SHEET_FIELDS), file.name, mode, say);
  }
  async function importMeals(res, source, mode, say){
    if (res.matched.indexOf('name') === -1) throw new Error('Couldn’t find a “Meal” column. Name the first row’s columns like the template.');
    var rows = res.records.filter(function(r){ return r.name; });
    if (!rows.length) throw new Error('No meals in ' + source + '.');
    var before = JSON.parse(JSON.stringify(st.sections));
    if (mode === 'replace') st.sections = [];
    rows.forEach(function(r){
      var cat = String(r.category || '').trim() || 'My meals';
      var sec = Store.findSection(st.sections, cat);
      if (!sec) { sec = { id:Store.newId(), name:cat, meals:[], notes:[] }; st.sections.push(sec); }
      sec.meals.push(sheetMeal(r));
    });
    say('Saving ' + rows.length + ' meal' + (rows.length === 1 ? '' : 's') + '…');
    st.converted = false;
    if (!await saveNow()) {   // the reason is in the status line; put the Cook Book back
      st.sections = before; paint();
      throw new Error('That didn’t save, so nothing was changed. Try again in a bit.');
    }
    paint();
    status((mode === 'replace' ? 'Replaced the Cook Book with ' : 'Added ') + rows.length + ' meal' + (rows.length === 1 ? '' : 's') + ' from ' + source + '.');
  }

  // ── Loading ──
  async function loadRecipes(){
    try { st.recipes = await MPM.loadRecipes(sb); } catch (e) { st.recipes = MPM.builtins(); }
    st.byKey = {}; st.recipes.forEach(function(r){ st.byKey[r.key] = r; });
  }
  async function load(){
    try {
      var cb = await Store.load(sb, st.clientId, st.recipes);
      st.title = cb.title; st.sections = cb.sections; st.converted = cb.converted; st.exists = cb.exists;
      st.oldBlocks = cb.row && Array.isArray(cb.row.blocks) ? cb.row.blocks : [];
    } catch (e) {
      $('cbSection').hidden = false;
      $('cbBody').innerHTML = '<p class="cb-empty">' + (st.isCoach ? 'Run scripts/notion_client_import.sql and scripts/client_cookbook_sections.sql in Supabase to turn on Cook Books.' : 'No Cook Book yet. Your coach will add your go-to meals here.') + '</p>';
      return;
    }
    $('cbSection').hidden = false;
    st.ready = true;
    paint();
    signUrls().then(function(){ paint(); });
    if (window.CCMealPlans && window.CCMealPlans.cookbookChanged) window.CCMealPlans.cookbookChanged();
  }

  function rename(){
    var n = prompt('Name your Cook Book', st.title);
    if (n == null || !n.trim()) return;
    st.title = n.trim().slice(0, 120); changed(); paint();
  }

  // ── For meal-plans.js: pick from the Cook Book, save to it, open a card ──
  window.CCCookbook = {
    ready: function(){ return st.ready; },
    sections: function(){ return st.sections; },
    open: function(id){ if (find(id)) openSheet({ mode:'view', id:id }); },
    has: function(name){ name = String(name || '').trim().toLowerCase(); return allMeals().some(function(x){ return x.meal.name.trim().toLowerCase() === name; }); },
    add: function(item, sectionName){
      if (!st.ready) return null;
      var sec = Store.findSection(st.sections, sectionName);
      if (!sec) { sec = { id:Store.newId(), name:sectionName || 'My meals', meals:[], notes:[] }; st.sections.push(sec); }
      var match = st.recipes.filter(function(x){ return x.name.toLowerCase() === String(item.name).trim().toLowerCase(); })[0];
      var m = { id:Store.newId(), name:String(item.name).trim(), kcal:num(item.kcal), p:num(item.p), c:num(item.c), f:num(item.f), mpm: match ? match.key : null, recipe:[] };
      sec.meals.push(m); changed(); paint();
      return { meal:m, section:sec };
    }
  };

  (async function(){
    var { data } = await sb.auth.getSession();
    var user = data && data.session && data.session.user;
    if (!user) return;
    st.userId = user.id;
    var { data: profile } = await sb.from('profiles').select('role').eq('id', user.id).maybeSingle();
    st.isCoach = (profile && profile.role === 'coach') || user.email === COACH_EMAIL;
    var param = new URLSearchParams(location.search).get('client');
    if (st.isCoach && !param) return;
    st.clientId = st.isCoach ? param : user.id;

    // The pop-up opens from Meal plans too, so it lives outside the tab.
    document.body.appendChild($('cbModal'));
    $('cbBody').addEventListener('click', onBodyClick);
    $('cbBody').addEventListener('keydown', onBodyKey);
    $('cbAdd').addEventListener('click', function(){ startAdd(); });
    $('cbRename').addEventListener('click', rename);
    $('cbImport').addEventListener('click', importNow);
    $('cbSheet').addEventListener('click', function(){
      if (!window.CCSheet) { status('The spreadsheet reader didn’t load. Refresh the page.', true); return; }
      window.CCSheet.panel($('cbSheet'), {
        title:'Import a Cook Book',
        hint:'One row per meal, with a row of column names on top. Only Meal is required. Category (Breakfast, Travel Day…) becomes a section; ingredients and steps can be split with ; or new lines.',
        fields:SHEET_FIELDS, modes: allMeals().length > 0, addNote:'meals go under the matching section',
        template:{ name:'cookbook-template.csv', rows:SHEET_TEMPLATE }, onFile:importSheet
      });
    });
    $('cbPaste').addEventListener('click', function(){
      if (!window.CCSheet || !window.CCListPaste) { status('The paste reader didn’t load. Refresh the page.', true); return; }
      window.CCSheet.panel($('cbPaste'), {
        title:'Paste into your Cook Book',
        hint:'Paste meals or whole recipes from anywhere. Headings like “Breakfast” become sections, and calories, macros, ingredients and steps are picked out for you.',
        modes: allMeals().length > 0, addNote:'meals go under the matching section',
        paste:{
          placeholder:'Breakfast\nOvernight oats, 365 cal, 34P / 43C / 7F\nIngredients:\n- 1/2 cup oats\n- 1 scoop protein powder\nSteps:\n1. Mix in a jar\n2. Chill overnight',
          noun:['meal','meals'], parse:parsePaste, line:pasteLine,
          onRecords:function(res, mode, say){ return importMeals(res, 'your list', mode, say); }
        }
      });
    });
    $('cbClose').addEventListener('click', closeSheet);
    $('cbModal').addEventListener('click', function(e){ if (e.target === $('cbModal')) closeSheet(); });
    document.addEventListener('keydown', function(e){ if (e.key === 'Escape' && !$('cbModal').hidden) closeSheet(); });
    $('cbSheetBody').addEventListener('click', onSheetClick);
    $('cbSheetBody').addEventListener('input', onSheetInput);
    $('cbSheetBody').addEventListener('change', function(e){ if (e.target.tagName === 'SELECT') onSheetInput(e); });
    $('cbSheetBody').addEventListener('keydown', function(e){
      if (e.key === 'Enter' && e.target.id === 'cbName') { e.preventDefault(); var first = document.querySelector('#cbSuggest [data-pick]'); if (first && st.open.draft && !st.open.draft.hideSuggest) first.click(); }
    });

    await loadRecipes();
    await load();
  })();
})();
