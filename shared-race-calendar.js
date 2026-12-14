// Race plan ↔ Google Calendar, for the Body page's Fitness → Cardio tab.
// Lets a client (or their coach) sync their saved race plan to Google Calendar,
// clear duplicates, and erase runs, without opening the race planner.
//
// It reads and writes events exactly the way the race planner's Google
// Calendar card does (race-planner/index.html): every run it writes is tagged
// ccRacePlan=1 with ccKey / ccAt / ccPlan, so both pages work on the same
// events. Keep the two in step when changing how runs are written.
//
// Usage:
//   var cal = CCRaceCalendar.create({
//     sb, clientId, isCoach, name,              // from CoreLists.session()
//     source: () => ({ plan, start, log }),     // the saved plan as it stands now
//     status: (html, kind) => {},               // kind: "ok" | "error" | undefined
//     busy:   (on) => {},
//   });
//   cal.sync(); cal.erase();
(function () {
  var GOOGLE_CLIENT_ID = "976458437286-ufpguk5m0aoa3ob8ghjhf1bvqih747h0.apps.googleusercontent.com"; // keep in step with CALENDAR_CONFIG in client-portal/portal.js
  var GOOGLE_SCOPE = "https://www.googleapis.com/auth/calendar.events email";
  var GCAL = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
  // Google's event colours: 10 basil, 3 grape, 7 peacock, 5 banana, 11 tomato, 6 tangerine, 8 graphite.
  var GCAL_COLOR = { long: "10", medium: "3", easy: "7", tempo: "5", speed: "11", hills: "6", race: "8" };
  var RACE_NAME = { "5K": "5K", "10K": "10K", Half: "Half marathon", Marathon: "Marathon" };
  var DAY_MS = 86400000;
  var DOW = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  var RUNNY = /\b(runs?|running|jog|jogging|long run|easy run|recovery run|tempo|intervals?|fartlek|strides|hill repeats|track workout|race day|5k|10k|half[\s-]?marathon|marathon)\b|\b\d+(\.\d+)?\s?(mi|miles?|km)\b/i;
  var NOT_RUNNY = /\b(run[\s-]?through|run (the )?(meeting|numbers|errands?)|errands?|dry run|runway)\b/i;

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  var pad = function (n) { return String(n).padStart(2, "0"); };
  var ymd = function (d) { return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); };
  var fmtAt = function (x) { return ymd(x) + "T" + pad(x.getHours()) + ":" + pad(x.getMinutes()) + ":00"; };
  var todayStart = function () { var t = new Date(); t.setHours(0, 0, 0, 0); return t; };
  var evAt = function (ev) { return (ev.start && (ev.start.date || (ev.start.dateTime || "").slice(0, 16))) || ""; };
  var evEnd = function (ev) { return (ev.end && (ev.end.date || (ev.end.dateTime || "").slice(0, 16))) || ""; };
  var evProp = function (ev, k) { return (ev.extendedProperties && ev.extendedProperties.private && ev.extendedProperties.private[k]) || ""; };
  var isPlanEv = function (ev) { return evProp(ev, "ccRacePlan") === "1"; };
  var tzOf = function (tz) { return tz || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; };
  var byStart = function (a, b) { return evAt(a).localeCompare(evAt(b)); };
  var plural = function (n, one, many) { return n + " " + (n === 1 ? one : many || one + "s"); };

  // ─── "Are you sure?" pop-up (same look as the race planner's) ───
  var CSS = ""
    + ".rcal-modal{position:fixed;inset:0;z-index:1000;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(7,31,53,.55);}"
    + ".rcal-modal[hidden]{display:none;}"
    + ".rcal-box{width:100%;max-width:480px;max-height:calc(100vh - 40px);display:flex;flex-direction:column;background:#fff;border-radius:22px;box-shadow:0 24px 60px rgba(7,31,53,.35);overflow:hidden;}"
    + ".rcal-head{padding:22px 24px 0;}"
    + ".rcal-title{margin:0;font-family:Raleway,sans-serif;font-size:20px;font-weight:800;color:#071f35;}"
    + ".rcal-text{margin:10px 0 0;font-size:14px;line-height:1.6;color:rgba(7,31,53,.7);}"
    + ".rcal-list{margin:14px 24px 0;overflow-y:auto;border:1px solid rgba(7,31,53,.1);border-radius:14px;}"
    + ".rcal-list:empty{display:none;}"
    + ".rcal-group{padding:10px 14px 4px;font-size:11.5px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:rgba(7,31,53,.45);}"
    + ".rcal-row{display:flex;gap:10px;align-items:flex-start;padding:8px 14px;font-size:13.5px;line-height:1.4;color:#071f35;cursor:pointer;}"
    + ".rcal-row + .rcal-group{border-top:1px solid rgba(7,31,53,.08);margin-top:4px;}"
    + ".rcal-row input{flex:0 0 auto;width:16px;height:16px;margin:2px 0 0;accent-color:#c92a2a;}"
    + ".rcal-row span{flex:1 1 auto;min-width:0;}"
    + ".rcal-row small{display:block;color:rgba(7,31,53,.5);}"
    + ".rcal-actions{padding:18px 24px 22px;display:grid;gap:10px;}"
    + ".rcal-btn{all:unset;box-sizing:border-box;cursor:pointer;display:flex;align-items:center;justify-content:center;min-height:44px;padding:8px 18px;border-radius:22px;font-size:14px;font-weight:700;text-align:center;border:1px solid #071f35;background:#071f35;color:#fff;}"
    + ".rcal-btn--ghost{background:#fff;color:#071f35;border-color:rgba(7,31,53,.2);}"
    + ".rcal-btn--danger{background:#c92a2a;border-color:#c92a2a;}"
    + ".rcal-btn[disabled]{opacity:.45;cursor:default;}";
  var modal = null;
  function ensureModal() {
    if (modal) return modal;
    var style = document.createElement("style");
    style.textContent = CSS;
    document.head.appendChild(style);
    modal = document.createElement("div");
    modal.className = "rcal-modal";
    modal.hidden = true;
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.innerHTML = '<div class="rcal-box"><div class="rcal-head"><h2 class="rcal-title"></h2><p class="rcal-text"></p></div><div class="rcal-list"></div><div class="rcal-actions"></div></div>';
    document.body.appendChild(modal);
    return modal;
  }
  // ask({ title, text, groups:[{ label, items:[{ id, title, sub }] }], buttons:[{ value, label, kind, counts }] })
  // resolves with { value, ids } (ids = the boxes left ticked), or { value:null } on cancel.
  function ask(opts) {
    var m = ensureModal();
    var list = m.querySelector(".rcal-list"), acts = m.querySelector(".rcal-actions");
    m.querySelector(".rcal-title").textContent = opts.title;
    m.querySelector(".rcal-text").innerHTML = opts.text || "";
    list.innerHTML = (opts.groups || []).filter(function (g) { return g.items.length; }).map(function (g) {
      return '<div class="rcal-group">' + esc(g.label) + "</div>" + g.items.map(function (it) {
        return '<label class="rcal-row"><input type="checkbox" value="' + esc(it.id) + '" checked /><span>' + esc(it.title) + (it.sub ? "<small>" + esc(it.sub) + "</small>" : "") + "</span></label>";
      }).join("");
    }).join("");
    var btns = (opts.buttons || []).concat([{ value: null, label: "Cancel", kind: "ghost" }]);
    acts.innerHTML = btns.map(function (b, i) { return '<button type="button" class="rcal-btn' + (b.kind ? " rcal-btn--" + b.kind : "") + '" data-i="' + i + '"></button>'; }).join("");
    var ticked = function () { return Array.prototype.map.call(list.querySelectorAll("input:checked"), function (x) { return x.value; }); };
    var paint = function () {
      var n = ticked().length;
      btns.forEach(function (b, i) {
        var el = acts.querySelector('[data-i="' + i + '"]');
        el.textContent = typeof b.label === "function" ? b.label(n) : b.label;
        el.disabled = !!b.counts && !n;
      });
    };
    paint();
    list.onchange = paint;
    m.hidden = false;
    var prevFocus = document.activeElement;
    acts.querySelector("button").focus();
    return new Promise(function (resolve) {
      var onKey = function (e) { if (e.key === "Escape") close(null); };
      function close(value) {
        m.hidden = true; acts.onclick = null; m.onclick = null;
        document.removeEventListener("keydown", onKey);
        if (prevFocus && prevFocus.focus) prevFocus.focus();
        resolve(value == null ? { value: null, ids: [] } : { value: value, ids: ticked() });
      }
      document.addEventListener("keydown", onKey);
      acts.onclick = function (e) { var b = e.target.closest("button[data-i]"); if (b && !b.disabled) close(btns[+b.dataset.i].value); };
      m.onclick = function (e) { if (e.target === m) close(null); };
    });
  }
  function whenOf(ev) {
    var d = ev.start && (ev.start.dateTime ? new Date(ev.start.dateTime) : ev.start.date ? new Date(ev.start.date + "T00:00:00") : null);
    if (!d) return "";
    return d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })
      + (ev.start.dateTime ? " · " + d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : " · all day");
  }
  var evRow = function (ev) { return { id: ev.id, title: ev.summary || "(no title)", sub: whenOf(ev) }; };

  function create(o) {
    var token = null, tokenExp = 0, email = "", popupClient = null;
    var first = ((o.name || "").split(" ")[0]) || "this client";
    var whose = o.isCoach ? esc(first) + "’s" : "your";
    var status = o.status || function () {};
    var busy = o.busy || function () {};

    function popupToken() {
      return new Promise(function (resolve, reject) {
        if (!window.google || !google.accounts || !google.accounts.oauth2) { reject(new Error("Google sign-in is still loading — try again in a second.")); return; }
        if (!popupClient) popupClient = google.accounts.oauth2.initTokenClient({ client_id: GOOGLE_CLIENT_ID, scope: GOOGLE_SCOPE, callback: function () {} });
        popupClient.callback = function (resp) {
          if (resp && resp.access_token) { tokenExp = Date.now() + (Number(resp.expires_in) || 3600) * 1000; resolve(resp.access_token); }
          else reject(new Error((resp && (resp.error_description || resp.error)) || "Google didn’t give access."));
        };
        popupClient.error_callback = function (err) { reject(new Error((err && err.message) || "Google sign-in was closed.")); };
        popupClient.requestAccessToken({ prompt: "" });
      });
    }
    // The portal's saved Google connection first (google-calendar-token); a client
    // with none signs in to Google in a popup instead.
    async function getToken() {
      if (token && tokenExp - Date.now() > 60000) return token;
      token = null; email = "";
      try {
        var r = await o.sb.functions.invoke("google-calendar-token", { body: o.isCoach ? { action: "token", client_id: o.clientId } : { action: "token" } });
        var d = r && r.data;
        if (d && d.access_token) {
          token = d.access_token; email = d.email || "";
          tokenExp = Date.now() + (Number(d.expires_in) || 3600) * 1000;
          return token;
        }
      } catch (e) { /* not deployed / offline: fall through */ }
      if (o.isCoach) throw new Error(esc(first) + " hasn’t connected Google Calendar yet. Once they connect it in the Calendar tab of their client portal, you can sync their runs from here.");
      token = await popupToken();
      return token;
    }

    async function gfetch(url, opts, tries) {
      opts = opts || {}; tries = tries || 0;
      var res = await fetch(url, Object.assign({}, opts, { headers: Object.assign({ Authorization: "Bearer " + token, "Content-Type": "application/json" }, opts.headers || {}) }));
      if ((res.status === 403 || res.status === 429 || res.status >= 500) && tries < 4) {
        await new Promise(function (r) { setTimeout(r, 600 * Math.pow(2, tries) + Math.random() * 300); });
        return gfetch(url, opts, tries + 1);
      }
      if (res.status === 401) { token = null; throw new Error("Google Calendar needs you to sign in again — tap the button once more."); }
      if (!res.ok && !(opts.method === "DELETE" && (res.status === 404 || res.status === 410))) {
        var msg = "";
        try { var b = await res.json(); msg = (b && b.error && b.error.message) || ""; } catch (e) {}
        throw new Error("Google Calendar said no (" + res.status + ")" + (msg ? ": " + esc(msg) : "."));
      }
      return res;
    }

    // Every event from today on (a year out), plus the calendar's time zone.
    async function list(extra) {
      var out = [], tz = "", page = "";
      var until = new Date(todayStart().getTime() + 400 * DAY_MS);
      do {
        var url = GCAL + "?timeMin=" + encodeURIComponent(todayStart().toISOString()) + "&timeMax=" + encodeURIComponent(until.toISOString())
          + "&singleEvents=true&maxResults=250&showDeleted=false" + (extra || "") + (page ? "&pageToken=" + encodeURIComponent(page) : "");
        var data = await (await gfetch(url)).json();
        tz = tz || data.timeZone || "";
        (data.items || []).forEach(function (ev) { if (ev.status !== "cancelled") out.push(ev); });
        page = data.nextPageToken || "";
      } while (page);
      return { events: out, tz: tz };
    }
    var planEvents = function () { return list("&privateExtendedProperty=" + encodeURIComponent("ccRacePlan=1")); };
    // Upcoming events not from the race plan that look like runs: the likely duplicates.
    // Only ones the calendar's owner made, so they can be deleted.
    async function otherRuns() {
      var r = await list("");
      return r.events.filter(function (ev) {
        return !isPlanEv(ev) && (!ev.organizer || ev.organizer.self) && RUNNY.test(ev.summary || "") && !NOT_RUNNY.test(ev.summary || "");
      });
    }
    // A few at a time: Google rate-limits bursts.
    async function inBatches(items, fn, label) {
      for (var i = 0; i < items.length; i += 4) {
        await Promise.all(items.slice(i, i + 4).map(fn));
        if (label) status(label + "… " + Math.min(items.length, i + 4) + "/" + items.length);
      }
    }
    var del = function (ids, label) { return inBatches(ids, function (id) { return gfetch(GCAL + "/" + encodeURIComponent(id), { method: "DELETE" }); }, label); };

    // Start time for new runs: the time the race planner was set to on this device,
    // else the time the plan's runs already sit at on the calendar, else 6:00 AM.
    function startTime(have) {
      try {
        var saved = JSON.parse(localStorage.getItem("ccRacePlanner") || "null");
        if (!o.isCoach && saved && typeof saved.calTime === "string") return saved.calTime;
      } catch (e) {}
      var counts = {};
      have.forEach(function (ev) { var p = evProp(ev, "ccPlan") || evProp(ev, "ccAt"); var t = p.length > 10 ? p.slice(11, 16) : ""; counts[t] = (counts[t] || 0) + 1; });
      var best = null;
      Object.keys(counts).forEach(function (t) { if (best === null || counts[t] > counts[best]) best = t; });
      return best !== null ? best : "06:00";
    }

    // One run → one calendar event (same shape as the race planner's runEvent).
    function runEvent(r, at, tzName) {
      var portal = location.origin + "/client-portal/body/#fitness/cardio";
      var title = r.type === "race"
        ? "Race day · " + (RACE_NAME[r.raceLabel] || r.raceLabel)
        : r.label + (r.distLabel ? " · " + r.distLabel : "") + (r.makeup ? " (make-up)" : "");
      var kind = r.type === "long" ? "Long run" : r.type === "easy" || r.type === "medium" ? "Easy run" : r.type === "race" ? "Race" : "Workout";
      var typeLine = r.type === "medium" ? "Easy run (medium-long)" : kind === "Workout" ? "Workout — " + r.label : kind;
      var numericPace = /\d/.test(r.pace || "");
      var desc = [
        "Run type: " + typeLine,
        r.distLabel ? "Distance: " + r.distLabel : "",
        r.pace ? (numericPace ? (r.type === "race" ? "Goal pace" : "Pace") : "Effort") + ": " + r.pace : "",
        r.time ? "Est. time: " + r.time : "",
        r.extra ? "\n" + r.extra : "",
        r.note && r.type !== "race" ? "\n" + r.note : "",
        "\nWeek " + (r.wi + 1) + " of " + r.total + " · " + (r.phase === "race" ? "race week" : r.phase) + (r.isCut ? " (easier week)" : ""),
        "Your " + r.raceLabel + " plan from Chasing Change: " + portal,
      ].filter(Boolean).join("\n");
      var ev = {
        summary: title, description: desc, colorId: GCAL_COLOR[r.type] || "7", transparency: "opaque",
        extendedProperties: { private: { ccRacePlan: "1", ccRunType: r.type, ccRunKind: kind, ccKey: r.key, ccAt: at, ccPlan: at } },
      };
      if (at.length > 10) {
        var st = new Date(at + ":00");
        ev.start = { dateTime: fmtAt(st), timeZone: tzName };
        ev.end = { dateTime: fmtAt(new Date(st.getTime() + (r.mins || 45) * 60000)), timeZone: tzName };
      } else {
        var next = new Date(at + "T00:00:00"); next.setDate(next.getDate() + 1);
        ev.start = { date: at }; ev.end = { date: ymd(next) };
        ev.transparency = "transparent";
      }
      return ev;
    }
    // The saved plan, with every skip, move, make-up and edit, as events (today on).
    function wanted(src, tz, time) {
      var RL = window.CCRaceLog.create(src.plan);
      var D = RL.derive(src.log && typeof src.log === "object" && !Array.isArray(src.log) ? src.log : {});
      var start = new Date(src.start + "T00:00:00");
      var today = todayStart();
      var total = src.plan.weeks.length;
      var perUnit = RL.unit === "km" ? 375 : 600; // ~10:00/mi when there's only an effort cue
      var out = [];
      D.items.forEach(function (x) {
        if (!x.run || x.status === "skip" || x.replaced) return;
        var date = new Date(start); date.setDate(date.getDate() + x.pos);
        if (date < today) return;
        var w = src.plan.weeks[x.wi] || {};
        var pr = RL.paceRange(x.pace);
        var mins = x.dist > 0 ? Math.max(20, Math.ceil((x.dist * (pr ? pr[1] : perUnit)) / 60 / 5) * 5) : 45;
        var extra = [
          x.makeup ? "Make-up for the " + String(x.label).toLowerCase() + " skipped " + DOW[x.of.pos % 7] + "." : "",
          x.moved || x.swapped ? "Moved from " + DOW[x.o0 % 7] + "." : "",
          x.edited && x.planned ? "Planned " + x.planned + "." : "",
          x.was && x.why ? "Was " + x.was + " — " + x.why + "." : "",
        ].filter(Boolean).join(" ");
        var day = ymd(date);
        out.push(runEvent({
          key: x.key, type: x.type, label: x.label, distLabel: x.distLabel, pace: x.pace, time: RL.timeOf(x), note: x.note,
          mins: mins, wi: x.wi, total: total, phase: w.phase, isCut: w.isCut, raceLabel: src.plan.raceLabel, makeup: !!x.makeup, extra: extra,
        }, time ? day + "T" + time : day, tzOf(tz)));
      });
      return out;
    }
    // Keep a run where the runner put it in Google Calendar, at the run's new length.
    function keepPlace(want, ev, tzName) {
      var at = evAt(ev);
      var out = Object.assign({}, want, { extendedProperties: { private: Object.assign({}, want.extendedProperties.private, { ccAt: at }) } });
      if (ev.start.dateTime) {
        var st = new Date(at + ":00");
        var mins = want.start.dateTime ? (new Date(want.end.dateTime) - new Date(want.start.dateTime)) / 60000 : 45;
        var tzn = ev.start.timeZone || tzName;
        out.start = { dateTime: fmtAt(st), timeZone: tzn };
        out.end = { dateTime: fmtAt(new Date(st.getTime() + mins * 60000)), timeZone: tzn };
        out.transparency = "opaque";
      } else {
        var next = new Date(at + "T00:00:00"); next.setDate(next.getDate() + 1);
        out.start = { date: at }; out.end = { date: ymd(next) }; out.transparency = "transparent";
      }
      return out;
    }
    var sameEv = function (a, b) {
      return a.summary === b.summary && (a.description || "") === (b.description || "") && (a.colorId || "") === (b.colorId || "")
        && evAt(a) === evAt(b) && evEnd(a) === evEnd(b)
        && evProp(a, "ccAt") === evProp(b, "ccAt") && evProp(a, "ccPlan") === evProp(b, "ccPlan") && evProp(a, "ccKey") === evProp(b, "ccKey");
    };
    // PATCH keeps the runner's own reminders, notes and guests; clear the other kind of start/end when it flips all-day ↔ timed.
    var patchBody = function (ev) {
      return Object.assign({}, ev, {
        start: ev.start.date ? { date: ev.start.date, dateTime: null, timeZone: null } : Object.assign({}, ev.start, { date: null }),
        end: ev.end.date ? { date: ev.end.date, dateTime: null, timeZone: null } : Object.assign({}, ev.end, { date: null }),
      });
    };
    var fail = function (e) { status(e && e.message ? e.message : "Couldn’t reach Google Calendar — try again.", "error"); };

    // ─── Sync: match the calendar to the saved plan ───
    // Adds runs that are missing, moves and corrects the ones that changed, takes
    // skipped runs off and clears duplicates. A run moved by hand in Google
    // Calendar stays where it was put, unless the plan itself moved it since.
    async function sync() {
      busy(true);
      try {
        var src = o.source();
        if (!src || !src.plan || !src.plan.weeks || !src.start) { status("No saved race plan to sync.", "error"); return; }
        status("Connecting to Google Calendar…");
        await getToken();
        status("Reading the calendar…");
        var r = await planEvents(), have = r.events, tz = r.tz;
        var want = wanted(src, tz, startTime(have));
        var tzName = tzOf(tz);
        var byKey = {};
        have.slice().sort(byStart).forEach(function (ev) { var k = evProp(ev, "ccKey"); (byKey[k] = byKey[k] || []).push(ev); });
        var dels = [], patches = [], adds = [];
        var dupes = 0, kept = 0, dropped = 0, keptMoved = 0, refreshed = 0;
        want.forEach(function (w) {
          var k = evProp(w, "ccKey");
          var lst = byKey[k] || [];
          delete byKey[k];
          if (!lst.length) { adds.push(w); return; }
          var ev = lst[0];
          lst.slice(1).forEach(function (d) { dels.push(d.id); dupes++; });
          var planWas = evProp(ev, "ccPlan") || evProp(ev, "ccAt");
          var userMoved = !!planWas && evAt(ev) !== planWas;
          var planMoved = !!planWas && planWas !== evProp(w, "ccPlan");
          var next = userMoved && !planMoved ? keepPlace(w, ev, tzName) : w;
          if (userMoved && !planMoved) keptMoved++;
          if (sameEv(next, ev)) { kept++; return; }
          patches.push({ id: ev.id, body: next });
        });
        // Plan events with no run behind them any more: skipped, replaced by a make-up, or from an older plan.
        Object.keys(byKey).forEach(function (k) { byKey[k].forEach(function (ev) { dels.push(ev.id); if (k) dropped++; else refreshed++; }); });

        // Other runs (not from the plan) that would double up: ask before touching them.
        var others = (await otherRuns()).sort(byStart);
        var erased = 0;
        if (others.length) {
          var a = await ask({
            title: "Erase other runs too?",
            text: "Found <b>" + others.length + "</b> upcoming event" + (others.length === 1 ? " that looks like a run but isn’t" : "s that look like runs but aren’t") + " part of this plan. Erase them so nothing’s doubled up? Untick any you want to keep. <b>Erased events can’t be brought back.</b>",
            groups: [{ label: "Other runs on the calendar", items: others.map(evRow) }],
            buttons: [
              { value: "erase", label: function (n) { return n ? "Yes, erase " + n + " and sync" : "Tick a run to erase"; }, kind: "danger", counts: true },
              { value: "keep", label: "Keep them, just sync", kind: "ghost" },
            ],
          });
          if (!a.value) { status("Sync cancelled — nothing changed on the calendar."); return; }
          if (a.value === "erase") { dels.push.apply(dels, a.ids); erased = a.ids.length; }
        }

        if (dels.length) await del(dels, "Removing runs");
        if (patches.length) await inBatches(patches, function (p) { return gfetch(GCAL + "/" + encodeURIComponent(p.id), { method: "PATCH", body: JSON.stringify(patchBody(p.body)) }); }, "Updating runs");
        if (adds.length) await inBatches(adds, function (ev) { return gfetch(GCAL, { method: "POST", body: JSON.stringify(ev) }); }, "Adding runs");

        var bits = [];
        if (patches.length) bits.push(patches.length + " updated");
        if (adds.length) bits.push(adds.length + " added");
        if (refreshed) bits.push(refreshed + " older entr" + (refreshed === 1 ? "y" : "ies") + " replaced");
        if (dropped) bits.push(plural(dropped, "skipped or removed run") + " taken off");
        if (dupes) bits.push(plural(dupes, "duplicate") + " cleared");
        if (erased) bits.push(plural(erased, "other run") + " erased");
        var where = whose + " Google Calendar" + (email ? " (" + esc(email) + ")" : "");
        status(bits.length
          ? "Synced " + where + ": " + bits.join(", ") + "." + (keptMoved ? " " + plural(keptMoved, "run") + " moved in Google Calendar stayed where " + (keptMoved === 1 ? "it was" : "they were") + " put." : "")
          : where.charAt(0).toUpperCase() + where.slice(1) + " already matches the plan — " + plural(kept, "upcoming run") + ", nothing to change.", "ok");
      } catch (e) { fail(e); } finally { busy(false); }
    }

    // ─── Erase runs (with an are-you-sure pop-up) ───
    async function erase() {
      busy(true);
      try {
        status("Connecting to Google Calendar…");
        await getToken();
        status("Looking for runs on the calendar…");
        var mine = (await planEvents()).events.sort(byStart);
        var others = (await otherRuns()).sort(byStart);
        if (!mine.length && !others.length) { status("No upcoming runs on " + whose + " Google Calendar — nothing to erase."); return; }
        var a = await ask({
          title: "Erase runs from the calendar?",
          text: "This deletes the ticked runs from " + whose + " Google Calendar" + (email ? " (" + esc(email) + ")" : "") + ", today onward. Past runs stay. <b>This can’t be undone.</b> Untick anything you want to keep.",
          groups: [
            { label: "From the race plan (" + mine.length + ")", items: mine.map(evRow) },
            { label: "Other events that look like runs (" + others.length + ")", items: others.map(evRow) },
          ],
          buttons: [{ value: "erase", label: function (n) { return n ? "Yes, erase " + plural(n, "run") : "Tick a run to erase"; }, kind: "danger", counts: true }],
        });
        if (!a.value) { status("Nothing was erased."); return; }
        await del(a.ids, "Erasing runs");
        status("Erased " + plural(a.ids.length, "run") + " from Google Calendar. Past runs were left in place. Tap Sync calendar to put the plan back.", "ok");
      } catch (e) { fail(e); } finally { busy(false); }
    }

    return { sync: sync, erase: erase };
  }

  window.CCRaceCalendar = { create: create };
})();
