// Meal helper on the Body page's Meal Plans tab: a chat under the open plan.
// It suggests Meal Prep Matrix recipes, scales portions ("make it half"),
// swaps foods and cuts carbs, through the meal-helper edge function
// (supabase/functions/meal-helper). Changes come back as cards with Apply;
// when the person confirms ("yep, add that") or asks for a change outright,
// the function sends apply:true and the change lands straight away, with Undo.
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
    if (st.helpBusy) h += '<div class="mh-msg mh-msg--bot"><p class="mh-dots">Thinking…</p></div>';
    h += '</div>';
    h += '<div class="mh-prompts">' + HELP_PROMPTS.map(function(p){ return '<button type="button" class="mh-chip" data-help-prompt="' + esc(p) + '"' + (st.helpBusy ? ' disabled' : '') + '>' + esc(p) + '</button>'; }).join('') + '</div>';
    h += '<form class="mh-form" autocomplete="off"><textarea id="mpHelpInput" rows="2" placeholder="e.g. I need a high-protein vegan option for lunch" aria-label="Ask the meal helper"' + (st.helpBusy ? ' disabled' : '') + '></textarea>'
      + '<button type="submit" class="rt-btn rt-btn--primary"' + (st.helpBusy ? ' disabled' : '') + '>Send</button></form>';
    box.innerHTML = h;
    var lg = $('mpHelpLog'); if (lg) lg.scrollTop = lg.scrollHeight;
  }

  // What the helper sees: the plan, and the recipe catalog.
  function planForHelper(plan){
    return {
      title: plan.title, goal: plan.goal, targets: effTargets(plan), totals: dayTotal(plan),
      meals: (plan.meals || []).map(function(m){
        return { name: m.name, options: m.options.map(function(o){
          return o.items.filter(function(it){ return !blankRow(it); }).map(function(it){
            return { name: it.name, kcal: num(it.kcal), p: num(it.p), c: num(it.c), f: num(it.f) };
          });
        }) };
      })
    };
  }
  function catalog(){
    return (st.recipes || []).map(function(r){
      return [r.name, r.meal, r.label || '', (r.vegan ? 'vegan ' : '') + (r.df || r.vegan ? 'dairy-free' : ''), r.kcal, r.p, r.c, r.f];
    });
  }
  // The conversation as text, with what was proposed and done, so a reply
  // like "yep, add that" or "make it half" knows what "that" is.
  function historyFor(log){
    return log.filter(function(m){ return !m.error; }).slice(-16).map(function(m){
      if (m.role === 'user') return { role: 'user', content: m.text };
      var t = m.text || '(no reply)';
      if (m.actions && m.actions.length) t += '\n\n[Changes I proposed: ' + m.actions.map(function(a){
        return (a.done ? 'APPLIED ' : 'NOT YET APPLIED ') + a.op + ' ' + JSON.stringify({ meal: a.meal, option: a.option, target: a.target, item: a.item });
      }).join('; ') + ']';
      return { role: 'assistant', content: t };
    });
  }

  async function askHelper(text){
    var plan = active(); if (!plan || st.helpBusy) return;
    var log = chat(plan);
    log.push({ role: 'user', text: text });
    st.helpBusy = true; renderHelper();
    try {
      var r = await sb.functions.invoke('meal-helper', { body: { plan: planForHelper(plan), catalog: catalog(), messages: historyFor(log) } });
      var data = r.data;
      if (r.error && !data) {
        var detail = '';
        try { detail = r.error.context && (await r.error.context.json()).error; } catch (e2) {}
        throw new Error(detail || r.error.message || 'the helper isn’t available right now.');
      }
      if (!data || !data.ok) throw new Error((data && data.error) || 'the helper isn’t available right now.');
      var reply = { role: 'assistant', text: data.reply || '', actions: (data.actions || []).map(cleanAction).filter(Boolean) };
      log.push(reply);
      if (data.apply && reply.actions.length) applyActions(plan, log.length - 1, reply.actions.map(function(_, i){ return i; }));
    } catch (e) {
      log.push({ role: 'assistant', error: true, text: 'Couldn’t reach the helper: ' + (e.message || e) });
    }
    st.helpBusy = false; renderHelper();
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
