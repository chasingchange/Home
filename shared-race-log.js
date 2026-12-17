// Race plan logging, shared by the client portal's Body page (Fitness → Cardio)
// and the race planner's "Sync calendar" button.
//
// CCRaceLog.create(plan) takes a plan saved by the race planner (client_race_plans.plan)
// and returns its helpers. derive(log) applies plan.log (runs checked off, moved, skipped,
// made up or edited) and returns every run as it now stands: { items, byKey, eased, raceOff }.
// Each item's pos is its day in the plan (days since start_date), after moves.
(function(){
  function create(plan){
    var n = plan.weeks.length;
    var unit = plan.unit === 'km' ? 'km' : 'mi';
    // Plans saved by older versions of the planner carry coaching asides; show just the run.
    var ASIDES = [' Walk breaks are fine — time on feet is the point.', ' Your second-longest run of the week.', ' Stay fresh.', ' Nothing that leaves your legs sore.', ' conversational'];
    // Older plans wrote workouts as "2 × 8 min, 3 min jog" with timed warm-ups; say it plainly:
    // "2 rounds of 8 min, 3 min jog in between", warm up and cool down one easy mile (1.5 km).
    var EASY_MILE = unit === 'km' ? '1.5 km' : '1 mile';
    function plainSteps(t){
      return t
        .replace(/Warm up (?:10–15|15) min\./g, 'Warm up ' + EASY_MILE + ' easy.')
        .replace(/Cool down(?: 10 min)?\.(?=\s|$)/g, 'Cool down ' + EASY_MILE + ' easy.')
        .replace(/(\d+(?:–\d+)?) × (\d+)s strides/g, '$1 strides of $2 seconds')
        .replace(/(\d+(?:–\d+)?) × /g, '$1 rounds of ')
        .replace(/, (\d+\s?(?:min|s|m) jog|walk down|full recovery)(?: between)?(?=[.]|$)/g, ', $1 in between');
    }
    function cleanDesc(t){
      var out = String(t || '');
      if (out === 'Rest, walk, or mobility.' || /^No run today\./.test(out)) return 'No run today.';
      ASIDES.forEach(function(a){ out = out.split(a).join(''); });
      out = plainSteps(out);
      return out.replace(/ race day\. Start a touch slower than ([^,]+), settle in, finish strong\./, function(m, g){ return ' race day' + (g === 'goal effort' ? '' : ' · goal pace ' + g); });
    }

    // ─── Logging runs: done, moved, skipped ───
    // plan.log, keyed by a run's day in the plan as saved (days since start_date):
    //   { done:true }            checked off
    //   { to:<day> }             moved to another day of the same week (swaps with a run already there)
    //   { skip:true, makeup:<day>|null }  skipped; a key run is made up on <day> that week when there's room
    //   { dist:<number> }        edited: the client ran (or will run) this distance instead of the planned one.
    //                            The planned distance still shows beside it. A long run cut short makes the next
    //                            long runs build back from what was run; a run cut to under half counts as missed.
    //                            A long run edited longer lifts the long runs after it to match (see derive).
    // and 'm<day>' → { done | skip } for the make-up run itself. A long run that's skipped and not made
    // up eases the next long runs back up (no more than STEP longer than the last one run).
    var RUN = { long:1, medium:1, easy:1, tempo:1, speed:1, hills:1, race:1 };
    var HARD = { long:1, medium:1, tempo:1, speed:1, hills:1, race:1 };
    var MAKEUP = { long:1, medium:1, tempo:1, speed:1, hills:1 };
    var STEP = unit === 'km' ? 2.5 : 1.5;
    var LIGHTER = 0.8;
    var CUT = 0.5;
    function fmtExact(x){ return (Math.round(x * 100) / 100) + ' ' + unit; }
    function cutShort(x){ return !!x.edited && x.plannedDist != null && x.dist < x.plannedDist * CUT; }
    var EFFORT = { long:'Easy effort', medium:'Easy effort', easy:'Easy effort', tempo:'Comfortably hard', speed:'Hard, controlled', hills:'Fast, relaxed', race:'Race effort' };
    var RACE_DIST = { '5K':[3.1, 5], '10K':[6.2, 10], 'Half':[13.1, 21.1], 'Marathon':[26.2, 42.2] };
    function paceSec(s){
      var m = /^(\d+):(\d\d)(?:–(\d+):(\d\d))?/.exec(s || '');
      if (!m) return null;
      var a = +m[1] * 60 + +m[2], b = m[3] ? +m[3] * 60 + +m[4] : a;
      return (a + b) / 2;
    }
    // How long the whole run should take: distance × estimated pace (a range when the pace is one).
    // Worked out here, not saved, so an edited distance changes it too. Blank with effort cues only.
    function paceRange(s){
      var m = /^(\d+):(\d\d)(?:–(\d+):(\d\d))?\/(mi|km)/.exec(s || '');
      if (!m) return null;
      var a = +m[1] * 60 + +m[2];
      return [a, m[3] ? +m[3] * 60 + +m[4] : a];
    }
    function fmtDur(sec){ var m = Math.round(sec / 60); return m < 60 ? String(m) : Math.floor(m / 60) + ':' + (m % 60 < 10 ? '0' : '') + (m % 60); }
    function durUnit(sec){ return Math.round(sec / 60) < 60 ? ' min' : ' hr'; }
    function timeOf(x){
      var pr = paceRange(x.pace);
      if (!pr || x.dist == null || !(x.dist > 0)) return '';
      var a = x.dist * pr[0], b = x.dist * pr[1], pre = x.approx ? '~' : '';
      if (Math.round(a / 60) === Math.round(b / 60)) return pre + fmtDur(a) + durUnit(a);
      return pre + (durUnit(a) === durUnit(b) ? fmtDur(a) : fmtDur(a) + durUnit(a)) + '–' + fmtDur(b) + durUnit(b);
    }
    // A run's columns: distance, estimated pace, and the workout itself. Plans saved by the
    // current planner carry them; older ones only have one line of text, so pull them out of that.
    function cols(d, desc){
      var out = { dist:null, distLabel:'', approx:false, pace:'', note:'' };
      if (d.distLabel !== undefined || d.pace !== undefined) {
        out.dist = d.dist == null ? null : +d.dist; out.distLabel = d.distLabel || ''; out.approx = !!d.approx;
        out.pace = d.pace || ''; out.note = plainSteps(d.note || '');
      } else if (d.type !== 'rest' && d.type !== 'strength') {
        var t = desc;
        var pm = /\s?·\s?(?:estimated|goal) pace (\d[\d:]*(?:–\d[\d:]*)?\/(?:mi|km))/.exec(t) || /\s?\((\d[\d:]*–\d[\d:]*\/(?:mi|km))\)/.exec(t);
        if (pm) { out.pace = pm[1]; t = t.replace(pm[0], ''); }
        var dm = /^(~)?(\d+(?:\.\d+)?)\s?(mi|km)\b,?\s?/.exec(t);
        if (dm) { out.dist = +dm[2]; out.approx = !!dm[1]; out.distLabel = (dm[1] || '') + dm[2] + ' ' + dm[3]; t = t.slice(dm[0].length); }
        else {
          var mm = /^(?:Easy )?(\d+)(?:–(\d+))? min\s?/.exec(t);
          if (mm && d.type === 'easy') {
            var mins = mm[2] ? (+mm[1] + +mm[2]) / 2 : +mm[1], ps = paceSec(out.pace);
            if (ps) { out.dist = Math.max(1, unit === 'km' ? Math.round(mins * 60 / ps) : Math.round(mins * 60 / ps * 2) / 2); out.distLabel = fmtD(out.dist); }
            else out.distLabel = mm[0].trim();
            t = t.slice(mm[0].length);
          }
        }
        if (d.type === 'race' && out.dist == null && RACE_DIST[plan.raceLabel]) {
          out.dist = RACE_DIST[plan.raceLabel][unit === 'km' ? 1 : 0]; out.distLabel = out.dist + ' ' + unit;
        }
        t = t.replace(/^\s*[·,]\s*/, '').trim();
        out.note = t ? t.charAt(0).toUpperCase() + t.slice(1) : '';
      } else out.note = desc;
      if (!out.pace && RUN[d.type]) out.pace = EFFORT[d.type] || '';
      return out;
    }
    function parseDist(s){ var m = /^(\d+(?:\.\d+)?)\s?(mi|km)\b/.exec(s || ''); return m ? parseFloat(m[1]) : null; }
    function fmtD(x){ return (unit === 'km' ? Math.round(x) : Math.round(x * 2) / 2) + ' ' + unit; }

    function derive(log){
      log = log || {};
      var items = [], byKey = {};
      plan.weeks.forEach(function(w, wi){ (w.days || []).forEach(function(d){
        if (d.type === 'rest') return;
        var o = wi * 7 + d.day;
        var it = { key:String(o), o0:o, wi:wi, pos:o, type:d.type, label:d.label, color:d.color, desc:cleanDesc(d.desc), run:!!RUN[d.type] };
        var c = cols(d, it.desc); for (var f in c) it[f] = c[f];
        items.push(it); byKey[it.key] = it;
      }); });
      var raceIt = items.filter(function(x){ return x.type === 'race'; })[0];
      var raceOff = raceIt ? raceIt.pos : n * 7;
      // moves, in plan order; moving onto another run swaps the two
      Object.keys(log).filter(function(k){ return /^\d+$/.test(k) && log[k] && log[k].to != null; })
        .sort(function(a, b){ return a - b; }).forEach(function(k){
          var it = byKey[k], t = +log[k].to;
          if (!it || !it.run || it.type === 'race' || Math.floor(t / 7) !== it.wi || t === it.pos || t >= raceOff) return;
          var other = items.filter(function(x){ return x.run && x !== it && x.pos === t; })[0];
          if (other && other.type === 'race') return;
          if (other) { other.pos = it.pos; other.swapped = true; }
          it.pos = t; it.moved = true;
        });
      // statuses and make-ups
      items.slice().forEach(function(it){
        var e = log[it.key] || {};
        if (!it.run) return;
        if (e.skip) {
          it.status = 'skip';
          if (e.makeup != null) {
            var m = log['m' + it.key] || {};
            var mk = { key:'m' + it.key, o0:it.o0, wi:it.wi, pos:+e.makeup, type:it.type, label:it.label, color:it.color, desc:it.desc, dist:it.dist, distLabel:it.distLabel, approx:it.approx, pace:it.pace, note:it.note, run:true, makeup:true, of:it, status: m.skip ? 'skip' : m.done ? 'done' : '' };
            it.madeUp = mk; items.push(mk);
          }
        } else if (e.done) it.status = 'done';
      });
      items.forEach(function(mk){
        if (!mk.makeup) return;
        items.forEach(function(x){ if (x.run && !x.makeup && x.type === 'easy' && x.pos === mk.pos && x.status !== 'skip') { x.replaced = mk; } });
      });
      // edited distances: keep the planned one alongside so it still shows
      items.forEach(function(x){
        var e = log[x.key];
        if (!x.run || x.type === 'race' || x.status === 'skip' || !e || e.dist == null || !(+e.dist > 0)) return;
        x.planned = x.distLabel || ''; x.plannedDist = x.dist;
        x.dist = +e.dist; x.distLabel = fmtExact(+e.dist); x.edited = true;
      });
      // A week with two or more missed runs (skipped and not made up) makes the next week lighter:
      // its easy, medium-long and long runs drop by LIGHTER so you ease back in.
      // A run edited down to under half its planned distance counts as missed too.
      var missedIn = function(wi){
        return items.filter(function(x){
          if (x.wi !== wi || !x.run || x.type === 'race') return false;
          if (x.makeup) return x.status !== 'skip' && cutShort(x);
          if (x.status === 'skip') return !x.madeUp || x.madeUp.status === 'skip';
          return cutShort(x);
        }).length;
      };
      var lighter = [];
      for (var wi = 0; wi < n - 1; wi++) {
        var mN = missedIn(wi);
        if (mN >= 2 && !plan.weeks[wi + 1].isRace) lighter[wi + 1] = mN;
      }
      var setTo = function(x, to, why){
        x.was = x.distLabel; x.why = why; x.dist = to; x.distLabel = fmtD(to);
        x.desc = x.desc.replace(/^~?\d+(?:\.\d+)?\s?(mi|km)\b/, x.distLabel);
      };
      var bump = function(x, to, why){
        if (!x || x.edited || x.dist == null || to <= x.dist + 0.01) return;
        setTo(x, to, why);
      };
      var ease = function(x, to, why){
        if (!x || x.edited || x.dist == null || to >= x.dist - 0.01) return;
        x.was = x.distLabel; x.why = why; x.dist = to; x.distLabel = fmtD(to);
        x.desc = x.desc.replace(/^~?\d+(?:\.\d+)?\s?(mi|km)\b/, x.distLabel);
      };
      items.forEach(function(x){
        if (!lighter[x.wi] || x.makeup || (x.type !== 'easy' && x.type !== 'medium')) return;
        var to = unit === 'km' ? Math.round(x.dist * LIGHTER) : Math.round(x.dist * LIGHTER * 2) / 2;
        ease(x, Math.max(1, to), lighter[x.wi] + ' runs missed or cut short in week ' + x.wi);
      });
      // long runs after a missed one (or after a lighter week) build back up gradually
      // A long run cut short (edited below the plan) works the same way, building back from what was run
    // (or the last full long run, if longer: cutting a run short is never treated harder than skipping it).
      // A long run edited LONGER than planned works the other way: the long runs after it build on what
      // was run instead of dropping back. Later long runs planned shorter than it go up to match (never past
      // the plan's longest long run), and that week's medium-long run goes up with it. Easier weeks and the
      // taper stay as planned: they're the recovery.
      var peak = 0;
      plan.weeks.forEach(function(w){ var b = w.isRace ? null : parseDist(w.long); if (b != null && b > peak) peak = b; });
      var floor = null, floorWhy = '';
      var eased = [], prev = null, cap = false, capWhy = '';
      plan.weeks.forEach(function(w, wi){
        var base = w.isRace ? null : parseDist(w.long);
        if (base == null) return;
        var lr = items.filter(function(x){ return x.wi === wi && x.type === 'long' && !x.makeup; })[0];
        var eff = cap && prev != null ? Math.min(base, prev + STEP) : base;
        var why = capWhy || 'building back after a missed long run';
        if (lighter[wi]) {
          var lt = unit === 'km' ? Math.round(base * LIGHTER) : Math.round(base * LIGHTER * 2) / 2;
          if (lt < eff) { eff = lt; why = 'lighter week after ' + lighter[wi] + ' runs missed or cut short'; cap = true; capWhy = 'building back after a lighter week'; }
        }
        if (eff < base - 0.01) {
          eased[wi] = { from:base, to:eff };
          [lr, lr && lr.madeUp].forEach(function(x){ ease(x, eff, why); });
        } else {
          cap = false;
          var up = floor != null && !w.isCut && w.phase !== 'taper' ? Math.min(floor, peak) : null;
          if (up != null && up > base + 0.01) {
            eff = up;
            eased[wi] = { from:base, to:eff };
            [lr, lr && lr.madeUp].forEach(function(x){ bump(x, eff, floorWhy); });
            items.forEach(function(x){
              if (x.wi !== wi || x.type !== 'medium' || x.dist == null) return;
              var m = unit === 'km' ? Math.round(x.dist * eff / base) : Math.round(x.dist * eff / base * 2) / 2;
              bump(x, m, floorWhy);
            });
          }
        }
        var missed = lr && lr.status === 'skip' && (!lr.madeUp || lr.madeUp.status === 'skip');
        var ran = lr && lr.status === 'skip' ? lr.madeUp : lr;
        if (missed) { cap = true; capWhy = 'building back after a missed long run'; floor = null; }
        else if (ran && ran.edited && ran.dist < eff - 0.01) { prev = Math.max(ran.dist, prev == null ? 0 : prev); cap = true; capWhy = 'building back after a shorter long run'; floor = null; }
        else if (ran && ran.edited && ran.dist > eff + 0.01) {
          prev = ran.dist;
          if (floor == null || ran.dist > floor) { floor = ran.dist; floorWhy = 'building on your longer long run (' + fmtExact(ran.dist) + ') in week ' + (wi + 1); }
        }
        else prev = eff;
      });
      return { items:items, byKey:byKey, eased:eased, raceOff:raceOff };
    }

    // The best day this week (from todayOff on) to make up a skipped key run: never the day
    // before or after another hard run; an empty day first, then in place of an easy run.
    // d is derive(log) as it stands before the skip. Returns a plan day, or null.
    function findMakeup(d, it, todayOff){
      var w = plan.weeks[it.wi];
      if (!MAKEUP[it.type] || !w || w.isRace) return null;
      var live = d.items.filter(function(x){ return x.run && x !== it && x.status !== 'skip' && !x.replaced; });
      var at = function(o){ return live.filter(function(x){ return x.pos === o; }); };
      var hardAt = function(o){ return at(o).some(function(x){ return HARD[x.type]; }); };
      var best = null;
      for (var c = Math.max(it.wi * 7, todayOff); c <= it.wi * 7 + 6 && c < d.raceOff - 1; c++) {
        if (c === it.pos) continue;
        var here = at(c), score;
        if (!here.length) score = 0;
        else if (here.length === 1 && here[0].type === 'easy' && !here[0].makeup) score = 1;
        else continue;
        if (hardAt(c - 1) || hardAt(c + 1)) continue;
        var dist = Math.abs(c - it.pos);
        if (!best || score < best.score || (score === best.score && dist < best.dist)) best = { c:c, score:score, dist:dist };
      }
      return best ? best.c : null;
    }

    return {
      unit:unit, n:n, RUN:RUN, HARD:HARD, MAKEUP:MAKEUP, CUT:CUT, findMakeup:findMakeup,
      cleanDesc:cleanDesc, cols:cols, paceSec:paceSec, paceRange:paceRange, timeOf:timeOf,
      fmtExact:fmtExact, fmtD:fmtD, parseDist:parseDist, cutShort:cutShort, derive:derive
    };
  }
  window.CCRaceLog = { create:create };
})();
