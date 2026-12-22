// Earlier versions: roll a saved food log or race plan back to an older copy.
// The copies are made by the database (scripts/client_food_logs.sql) each time
// a save changes one, so there's nothing to do when saving.
//
//   const v = CCVersions.mount(el, {
//     sb,
//     kind:      'food_log' | 'race_plan',
//     clientId:  () => id whose copies to show (null = hide),
//     userId:    () => who's signed in,
//     onRestore: (row) => { … }   // the row now saved
//   });
//   v.refresh();   // after a save, or when the client changes
//
// Hidden until there's an earlier version. Restoring saves the older copy as
// the current one; the database keeps the copy it replaces, so a restore can
// be undone the same way.
(function () {
  if (window.CCVersions) return;

  const TABLE = { food_log: "client_food_logs", race_plan: "client_race_plans" };
  const NOUN = { food_log: "food log", race_plan: "race plan" };
  const RACE = { "5k": "5K", "10k": "10K", half: "Half marathon", full: "Marathon" };
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const day = (d) => (d ? new Date(d + "T00:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "");
  const when = (iso) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });

  function describe(kind, s) {
    if (kind === "food_log") {
      return `${s.days} ${s.days === 1 ? "day" : "days"}` + (s.first ? ` · ${day(s.first)}${s.last !== s.first ? " – " + day(s.last) : ""}` : "");
    }
    return `${RACE[s.race] || s.race} · ${s.weeks} weeks` + (s.race_date ? ` · race day ${day(s.race_date)}` : ` · from ${day(s.start_date)}`)
      + (s.done ? ` · ${s.done} ${s.done === 1 ? "run" : "runs"} checked off` : "");
  }

  function mount(el, o) {
    let seq = 0, busy = false;
    el.classList.add("cc-versions");
    el.hidden = true;

    async function refresh(note) {
      const mine = ++seq, id = o.clientId();
      if (!o.sb || !id) { el.hidden = true; return; }
      const { data, error } = await o.sb.from("client_saved_versions").select("id, summary, saved_at")
        .eq("client_id", id).eq("kind", o.kind).order("id", { ascending: false }).limit(20);
      if (mine !== seq) return;
      const open = el.querySelector("details") && el.querySelector("details").open;
      el.hidden = !!error || !data || !data.length;
      if (el.hidden) { el.innerHTML = ""; return; }
      el.innerHTML = `<details${open ? " open" : ""}><summary>Earlier versions (${data.length})</summary>
        <p class="cc-versions-note">Each time a save changes the ${NOUN[o.kind]}, the old copy is kept here. The newest 20 stay.</p>
        <ul>${data.map((v) => `<li><span><b>Saved ${esc(when(v.saved_at))}</b>${esc(describe(o.kind, v.summary || {}))}</span>
          <button type="button" data-version="${v.id}">Restore</button></li>`).join("")}</ul></details>
        <p class="cc-versions-msg" role="status">${esc(note || "")}</p>`;
    }

    function say(text, bad) {
      const m = el.querySelector(".cc-versions-msg");
      if (m) { m.textContent = text; m.classList.toggle("is-error", !!bad); }
    }

    async function restore(vid) {
      const id = o.clientId();
      const { data: v, error } = await o.sb.from("client_saved_versions").select("snapshot, saved_at").eq("id", vid).eq("client_id", id).maybeSingle();
      if (error || !v) throw new Error(error ? error.message : "that version is gone");
      const row = Object.assign({}, v.snapshot, { client_id: id, source: "Restored version", updated_by: o.userId() });
      if (o.kind === "race_plan") {
        // Same plan dates: keep the runs checked off since then.
        const { data: now, error: e2 } = await o.sb.from("client_race_plans").select("start_date, plan").eq("client_id", id).maybeSingle();
        if (e2) throw new Error(e2.message);
        if (now && now.start_date === row.start_date && now.plan && now.plan.log) row.plan = Object.assign({}, row.plan, { log: now.plan.log });
      }
      const up = await o.sb.from(TABLE[o.kind]).upsert(row, { onConflict: "client_id" }).select().single();
      if (up.error) throw new Error(up.error.message);
      return { row: up.data, id: id, note: "Restored the version from " + when(v.saved_at) + "." };
    }

    el.addEventListener("click", async (e) => {
      const b = e.target.closest("[data-version]");
      if (!b || busy) return;
      if (!confirm(`Go back to this ${NOUN[o.kind]}? The one saved now is kept under Earlier versions, so you can switch back.`)) return;
      busy = true; b.disabled = true;
      say("Restoring…");
      try {
        const r = await restore(+b.getAttribute("data-version"));
        // The client may have been switched while this ran.
        if (o.clientId() === r.id) { o.onRestore(r.row); await refresh(r.note); }
      } catch (err) {
        b.disabled = false;
        say("Couldn’t restore it: " + err.message, true);
      }
      busy = false;
    });

    refresh();
    return { refresh: () => refresh() };
  }

  window.CCVersions = { mount, describe };

  const css = document.createElement("style");
  css.textContent =
    ".cc-versions{margin-top:16px;padding-top:14px;border-top:1px solid rgba(7,31,53,.1);font-size:14px;line-height:1.5;color:#071f35;}" +
    ".cc-versions[hidden]{display:none!important;}" +
    ".cc-versions summary{cursor:pointer;font-weight:800;padding:4px 0;}" +
    ".cc-versions summary:focus-visible,.cc-versions button:focus-visible{outline:2px solid #2a9df0;outline-offset:2px;}" +
    ".cc-versions-note{margin:6px 0 0;font-size:13px;color:rgba(7,31,53,.62);}" +
    ".cc-versions ul{list-style:none;margin:8px 0 0;padding:0;max-height:320px;overflow:auto;}" +
    ".cc-versions li{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 0;border-top:1px solid rgba(7,31,53,.07);}" +
    ".cc-versions li span{min-width:0;font-size:13px;color:rgba(7,31,53,.65);}" +
    ".cc-versions li b{display:block;font-size:14px;color:#071f35;}" +
    ".cc-versions button{all:unset;box-sizing:border-box;flex:none;cursor:pointer;height:36px;line-height:34px;padding:0 14px;border:1px solid rgba(7,31,53,.18);border-radius:18px;font-size:13px;font-weight:700;}" +
    ".cc-versions button:hover{border-color:#071f35;}.cc-versions button[disabled]{opacity:.5;cursor:default;}" +
    ".cc-versions-msg{margin:8px 0 0;font-size:13px;font-weight:700;color:#2b8a3e;}.cc-versions-msg:empty{display:none;}.cc-versions-msg.is-error{color:#c92a2a;}" +
    "@media print{.cc-versions{display:none!important;}}";
  document.head.appendChild(css);
})();
