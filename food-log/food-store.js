// Saves a food log to a client's profile: client_food_logs
// (scripts/client_food_logs.sql). Used by The Food Log (/food-log/) and the
// Body page (Nutrition → Food Log), so both add to the same log the same way.
//
//   const store = CCFoodStore.create({ sb, clientId, userId, source });
//   await store.load()    → { data }                       (data null = nothing saved)
//   await store.add(res)  → { data, added, updated, same }  res = { days }
//   await store.clear()   → { data: null }
// Each returns { error, off } instead when it fails; off = the table isn't set up yet.
//
//   CCFoodStore.importFiles(files, { data(), add(res), say(text) })
//     → { text, ok, check, added }   reads the files and adds each one in turn
//
// add() always merges into what's saved right now, not what the page loaded
// earlier, and tries again if someone else saved in between. So a phone and a
// laptop, or a client and their coach, can't wipe each other's days.
(function () {
  if (window.CCFoodStore) return;
  const F = window.CCFoodLog;
  const has = (d) => !!(d && d.days && Object.keys(d.days).length);
  const fail = (e) => ({ error: e.message, off: /relation|does not exist|schema cache/i.test(e.message) });

  function create(o) {
    const table = () => o.sb.from("client_food_logs");
    const read = () => table().select("data, updated_at").eq("client_id", o.clientId).maybeSingle();

    // change(data) → { data, … }; data null means there's nothing to save.
    async function write(change) {
      for (let i = 0; i < 4; i++) {
        const { data: row, error } = await read();
        if (error) return fail(error);
        const out = change(row && row.data);
        if (!out.data) return out;
        const days = Object.keys(out.data.days).sort();
        const next = {
          data: out.data, days_logged: days.length, first_day: days[0] || null, last_day: days[days.length - 1] || null,
          source: o.source, updated_by: o.userId,
        };
        // Only over the copy just read; no row back means someone saved in between.
        const res = row
          ? await table().update(next).eq("client_id", o.clientId).eq("updated_at", row.updated_at).select("client_id")
          : await table().insert(Object.assign({ client_id: o.clientId }, next)).select("client_id");
        if (res.error && res.error.code !== "23505") return fail(res.error);
        if (!res.error && res.data && res.data.length) return out;
      }
      return { error: "it kept changing somewhere else. Try again in a moment." };
    }

    return {
      async load() {
        const { data: row, error } = await read();
        return error ? fail(error) : { data: row && has(row.data) ? row.data : null };
      },
      add: (res) => write((saved) => {
        const m = F.mergeDays(saved, res);
        return m.added || m.updated ? m : Object.assign(m, { data: null, keep: saved });
      }).then((out) => (out.keep ? Object.assign(out, { data: out.keep }) : out)),
      async clear() {
        const out = await write((saved) => (has(saved) ? { data: { v: 1, updated: new Date().toISOString(), days: {} } } : { data: null }));
        return out.error ? out : { data: null };
      },
    };
  }

  async function importFiles(files, o) {
    const notes = [];
    let bad = false, check = false, added = false;
    for (const f of files) {
      o.say("Reading " + f.name + "…");
      const res = await F.readFile(f, o.say);
      const tag = files.length > 1 ? f.name + ": " : "";
      if (res.error) { bad = true; notes.push(tag + F.importMessage(res)); continue; }
      const now = o.data();
      if (res.guessed && res.guessed !== "year" && now && Object.keys(res.days).some((d) => now.days[d])
        && !confirm(`“${f.name}” doesn’t say its exact dates. ${F.importMessage(res)}\n\nThat replaces days you already have. Add it anyway?`)) {
        bad = true; notes.push(f.name + " wasn’t added."); continue;
      }
      const out = await o.add(res);
      if (out.error) { bad = true; notes.push(tag + "Couldn’t save it: " + out.error); continue; }
      added = true;
      if ((res.off && res.off.length) || res.guessed || res.columns || res.ocr) check = true;
      notes.push(tag + F.importMessage(res, out));
    }
    return { text: notes.join(" "), ok: !bad, check, added };
  }

  window.CCFoodStore = { create, importFiles, has };
})();
