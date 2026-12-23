// Cross-device sync for site tools. Requires the Supabase JS CDN script to be
// loaded first, and a `tool_saves` table (see scripts/tool_saves.sql).
//
// Never throws work away. Each tool keeps a small note in localStorage
// (ccToolSync:<tool>) of which account copy this device last matched and
// whether it has edits since. Edits built on that copy are sent up; if the
// account copy has moved on too, the person picks which version to keep.
(function () {
  // Falls back to the known project values if shared-supabase-config.js
  // wasn't loaded first, so this still works standalone.
  const SUPABASE_URL = window.CC_SUPABASE_URL || "https://datrgkjqwyfcbmtwwifm.supabase.co";
  const SUPABASE_ANON_KEY = window.CC_SUPABASE_KEY || "sb_publishable_HrGR9fNaldor1FvDa0sDWA_VM3EPTZ9";
  const RETRY_MS = 15000;

  function createClient() {
    if (!window.supabase || !window.supabase.createClient) return null;
    return window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  }

  const sb = createClient();

  function getSignInUrl() {
    const path = window.location.pathname;
    const depth = path.replace(/\/[^/]*$/, "").split("/").filter(Boolean).length;
    return `${"../".repeat(Math.max(depth, 1))}client-portal/`;
  }

  // Tools also save while they load. Only a save after the person has done
  // something counts as an edit of theirs.
  let touched = false;
  ["pointerdown", "keydown", "input", "change", "drop"].forEach((type) => {
    document.addEventListener(type, () => { touched = true; }, { capture: true, passive: true });
  });

  function readJson(key) {
    try { return JSON.parse(localStorage.getItem(key) || "null"); } catch { return null; }
  }
  function writeJson(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage full or blocked */ }
  }

  // Same content whatever order the keys come back in (jsonb reorders them).
  function stable(value) {
    return JSON.stringify(value, (_k, v) =>
      v && typeof v === "object" && !Array.isArray(v)
        ? Object.keys(v).sort().reduce((out, k) => { out[k] = v[k]; return out; }, {})
        : v);
  }

  function when(value) {
    const d = new Date(value || NaN);
    return Number.isNaN(d.getTime())
      ? ""
      : d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  }

  // One dialog per page, even when a page syncs two things at once.
  let openChoice = null;
  function chooseVersion(localAt, cloudAt) {
    if (openChoice) return openChoice;
    openChoice = new Promise((resolve) => {
      const box = document.createElement("dialog");
      box.id = "ccSyncChoice";
      box.setAttribute("aria-labelledby", "ccSyncChoiceTitle");
      box.style.cssText = "margin:auto;max-width:420px;width:calc(100% - 32px);border:0;border-radius:20px;padding:24px;background:#fff;color:#071f35;font-family:Muli,Mulish,system-ui,sans-serif;box-shadow:0 20px 60px rgba(7,31,53,.3)";
      const btn = "display:block;width:100%;margin-top:10px;padding:12px 16px;border-radius:12px;font:inherit;font-weight:700;cursor:pointer;";
      box.innerHTML = `
        <h2 id="ccSyncChoiceTitle" style="margin:0 0 8px;font-size:1.25rem;font-weight:800;">Which version do you want to keep?</h2>
        <p style="margin:0 0 8px;line-height:1.5;">The work on this device is different from the copy saved in your account.</p>
        <button type="button" data-keep="device" style="${btn}border:1px solid #071f35;background:#071f35;color:#fff;">Keep this device’s work</button>
        <button type="button" data-keep="account" style="${btn}border:1px solid rgba(7,31,53,.25);background:#fff;color:#071f35;">Use my account’s copy</button>`;
      const labels = { device: when(localAt), account: when(cloudAt) };
      box.querySelectorAll("[data-keep]").forEach((b) => {
        const at = labels[b.dataset.keep];
        if (at) {
          const small = document.createElement("span");
          small.style.cssText = "display:block;font-size:.8rem;font-weight:400;opacity:.8;";
          small.textContent = `Last changed ${at}`;
          b.appendChild(small);
        }
        b.addEventListener("click", () => {
          box.close();
          box.remove();
          openChoice = null;
          resolve(b.dataset.keep);
        });
      });
      box.addEventListener("cancel", (e) => e.preventDefault());
      document.body.appendChild(box);
      box.showModal();
    });
    return openChoice;
  }

  // toolKey: string identifying this save row.
  // options.getData(): () => JSON-serializable data to push, or null/undefined to skip.
  // options.setData(data): applies cloud data locally (e.g. write to localStorage + re-render).
  // options.statusEl: optional element to show sync status text in.
  // options.signInUrl: optional override for the "sign in" link target.
  window.ToolSync = window.ToolSync || {
    getClient() {
      return sb;
    },

    // Fires cb(user|null) once immediately, then again on every auth change.
    onUser(cb) {
      if (!sb || typeof cb !== "function") return;
      sb.auth.getSession().then(({ data: { session } }) => {
        cb(session && session.user ? session.user : null);
      });
      sb.auth.onAuthStateChange((_event, session) => {
        cb(session && session.user ? session.user : null);
      });
    },

    init(toolKey, options) {
      const { getData, setData, statusEl } = options || {};
      const signInUrl = (options && options.signInUrl) || getSignInUrl();
      const canPush = typeof getData === "function";
      const canPull = typeof setData === "function";
      const META_KEY = `ccToolSync:${toolKey}`;
      // ready: this device and the account have been compared, so saves can go up.
      const state = { user: null, ready: false, suspend: false, problem: "", timer: null, retry: null, edits: 0, busy: false, run: 0 };

      // { user, base: updated_at of the account copy we last matched, dirty, at }
      const meta = () => readJson(META_KEY) || {};
      const setMeta = (patch) => writeJson(META_KEY, { ...meta(), ...patch });

      function updateStatus() {
        if (!statusEl) return;
        if (!sb) {
          statusEl.textContent = "";
        } else if (!state.user) {
          statusEl.innerHTML = `Saved on this device only. <a href="${signInUrl}" class="underline font-semibold">Sign in</a> to sync across devices.`;
        } else if (state.problem) {
          statusEl.textContent = state.problem;
        } else if (!state.ready) {
          statusEl.textContent = "Checking your saved copy…";
        } else if (meta().dirty && canPush) {
          statusEl.textContent = "Saving…";
        } else {
          statusEl.textContent = `Signed in as ${state.user.email} — synced across your devices.`;
        }
      }

      function failed(text, again) {
        state.problem = text;
        updateStatus();
        clearTimeout(state.retry);
        state.retry = setTimeout(again, RETRY_MS);
      }

      function retryNow() {
        if (!state.user || !state.problem) return;
        if (state.ready) push(); else pull();
      }

      function matched(updatedAt) {
        setMeta({ user: state.user.id, base: updatedAt, dirty: false });
      }

      function applyCloud(row) {
        state.suspend = true;
        try {
          setData(row.data);
        } finally {
          state.suspend = false;
        }
        matched(row.updated_at);
      }

      // Compare this device with the account copy, then allow saves.
      async function pull() {
        if (!sb || !state.user) return;
        const uid = state.user.id;
        const run = ++state.run;
        const stale = () => run !== state.run || !state.user || state.user.id !== uid;
        state.ready = false;
        clearTimeout(state.retry);

        let res;
        try {
          res = await sb.from("tool_saves").select("data, updated_at").eq("user_id", uid).eq("tool_key", toolKey).maybeSingle();
        } catch (error) {
          res = { error };
        }
        if (stale()) return;
        if (res.error) {
          failed("Couldn’t reach your account. Your work is saved on this device and we’ll keep trying.", pull);
          return;
        }
        state.problem = "";

        const row = res.data && res.data.data ? res.data : null;
        const m = meta();
        const local = canPush ? getData() : null;
        let send = false;

        if (!row) {
          send = canPush;
        } else if (!m.dirty) {
          if (canPull) applyCloud(row);
          else setMeta({ user: uid, base: row.updated_at });
        } else if (!canPush) {
          // Read-only here, and another tool has unsent edits to this: leave them.
        } else if (local == null || stable(local) === stable(row.data)) {
          matched(row.updated_at);
        } else if (m.user === uid && m.base === row.updated_at) {
          send = true; // edits made on top of the copy the account still has
        } else if (!canPull) {
          send = !(Date.parse(row.updated_at) > Date.parse(m.at));
          if (!send) matched(row.updated_at);
        } else {
          const keep = await chooseVersion(m.at, row.updated_at);
          if (stale()) return;
          if (keep === "account") applyCloud(row);
          else send = true;
        }

        if (send) setMeta({ user: uid, base: row ? row.updated_at : null });
        state.ready = true;
        updateStatus();
        if (send) await push();
      }

      async function push() {
        clearTimeout(state.timer);
        clearTimeout(state.retry);
        if (!sb || !state.user || !state.ready || !canPush || state.busy) return;
        const payload = getData();
        if (payload == null) return;

        const uid = state.user.id;
        const edits = state.edits;
        const m = meta();
        const now = new Date().toISOString();
        state.busy = true;
        updateStatus();
        let res;
        try {
          const table = sb.from("tool_saves");
          const record = { user_id: uid, tool_key: toolKey, data: payload, updated_at: now };
          if (!canPull) {
            res = await table.upsert(record).select("updated_at");
          } else if (m.base) {
            // Only replaces the copy we started from, never a newer one.
            res = await table.update({ data: payload, updated_at: now })
              .eq("user_id", uid).eq("tool_key", toolKey).eq("updated_at", m.base).select("updated_at");
          } else {
            res = await table.insert(record).select("updated_at");
          }
        } catch (error) {
          res = { error };
        }
        state.busy = false;
        if (!state.user || state.user.id !== uid) return;

        const changedElsewhere = res.error ? res.error.code === "23505" : !(res.data && res.data.length);
        if (changedElsewhere) {
          setMeta({ dirty: true, at: m.at || now });
          await pull();
          return;
        }
        if (res.error) {
          setMeta({ dirty: true, at: m.at || now });
          failed("Couldn’t save to your account. Your work is saved on this device and we’ll keep trying.", push);
          return;
        }
        state.problem = "";
        const more = state.edits !== edits;
        setMeta({ user: uid, base: res.data[0].updated_at, dirty: more });
        updateStatus();
        if (more) await push();
      }

      function save() {
        if (state.suspend || !canPush) return;
        if (touched) {
          state.edits += 1;
          setMeta({ dirty: true, at: new Date().toISOString() });
        } else if (!state.ready) {
          return;
        }
        if (!sb || !state.user || !state.ready) return;
        updateStatus();
        clearTimeout(state.timer);
        state.timer = setTimeout(push, 600);
      }

      updateStatus();
      if (sb) {
        // Also fires once with the current session. Leave the callback before
        // using the client: Supabase holds its auth lock while it runs.
        sb.auth.onAuthStateChange((_event, session) => {
          setTimeout(() => {
            const user = session && session.user ? session.user : null;
            const same = (user && user.id) === (state.user && state.user.id);
            state.user = user;
            if (same) return;
            state.run += 1;
            state.ready = false;
            state.problem = "";
            clearTimeout(state.timer);
            clearTimeout(state.retry);
            updateStatus();
            if (user) pull();
          }, 0);
        });
        window.addEventListener("online", retryNow);
      }

      return { save };
    },
  };
})();
