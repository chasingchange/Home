// Shared novel + series projects for the Art tools (The Moments Map, The Word Counter).
// Both tools read and write the same projects, so a novel started in one is there in the other,
// and each tool reopens the novel you last worked on.
//
// Usage:
//   const app = NovelProjects.mount({
//     root, statusEl, toolName, otherTool: { name, url },
//     renderTool(novel) -> html string for the tool panel,
//     summary(novel) -> short progress line for the project list,
//   });
//   app.panel        // the tool panel element (attach delegated events here)
//   app.current()    // the open novel
//   app.persist()    // save after changing the open novel
//   app.render()
(function () {
  const STORAGE_KEY = "chasing-change-moments-map"; // shared by both tools
  const SYNC_KEY = "moments-map";
  const LEGACY_SCRIPTOR_KEY = "chasing-change-scriptor-project";

  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const todayISO = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };


  // ---------- characters: colors, relations ----------
  // Soft bubble colors offered in the character editor.
  const PALETTE = ["#ffd6d6", "#ffe3c2", "#fff1b8", "#d9f2c4", "#c8efe3", "#cceaff", "#d6dcff", "#e8d6ff", "#ffd6ec", "#e9e2d6"];
  const STATUSES = ["Alive", "Deceased", "Missing", "Unknown", "Imprisoned", "Exiled"];
  // A relation { type, to } on a character means "<to> is my <type>".
  const RELATIONS = {
    parent: { label: "Parent", inverse: "child", family: true },
    child: { label: "Child", inverse: "parent", family: true },
    sibling: { label: "Sibling", inverse: "sibling", family: true },
    partner: { label: "Partner", inverse: "partner", family: true },
    friend: { label: "Friend", inverse: "friend" },
    rival: { label: "Rival", inverse: "rival" },
    mentor: { label: "Mentor", inverse: "student" },
    student: { label: "Student", inverse: "mentor" },
    other: { label: "Other", inverse: "other" },
  };

  function normalizeChar(c) {
    c = c && typeof c === "object" ? c : {};
    c.id = c.id || uid();
    c.name = String(c.name || "");
    c.familyName = String(c.familyName || "").trim();
    c.role = c.role || "";
    c.notes = c.notes || "";
    c.status = c.status || "";
    c.aliases = Array.isArray(c.aliases) ? c.aliases.filter(Boolean) : [];
    c.relations = Array.isArray(c.relations) ? c.relations.filter((r) => r && r.to && RELATIONS[r.type]) : [];
    c.events = Array.isArray(c.events) ? c.events.filter((e) => e && (e.when || e.what)) : [];
    return c;
  }

  // "Arya" + "Stark" -> "Arya Stark" (and "Arya Stark" + "Stark" stays as it is).
  function fullName(c) {
    const name = String(c.name || "").trim();
    const fam = String(c.familyName || "").trim();
    if (!fam || name.toLowerCase().split(/\s+/).includes(fam.toLowerCase())) return name;
    return `${name} ${fam}`;
  }

  const hashOf = (str) => [...String(str)].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7);
  const hexOk = (h) => /^#[0-9a-f]{6}$/i.test(h || "");
  // Keep every bubble soft: a dark pick is blended toward white so text on it stays readable.
  function bubbleColor(c) {
    const hex = hexOk(c.color) ? c.color : PALETTE[hashOf(c.name.toLowerCase()) % PALETTE.length];
    const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    const lum = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
    if (lum >= 0.72) return hex;
    const t = Math.min(0.8, (0.85 - lum) / (1 - lum));
    return "#" + rgb.map((v) => Math.round(v + (255 - v) * t).toString(16).padStart(2, "0")).join("");
  }

  function newNovel({ title, genre, logline }) {
    return {
      id: uid(),
      title,
      genre: genre || "",
      logline: logline || "",
      createdAt: todayISO(),
      updatedAt: Date.now(),
      moments: {}, // index -> { notes, done }
      ending: null, // birth | death | both
      endingNotes: "",
      timeline: [],
      characters: [],
      words: null, // { goal, current, mode, dueDate, dueMonth, startDate, startWords, log: [{date, total, added}] }
    };
  }

  // Bring any saved shape up to date, and fold in an old Scriptor System project once.
  function normalize(d) {
    const data = d && typeof d === "object" ? d : {};
    data.novels = Array.isArray(data.novels) ? data.novels.filter((n) => n && n.id) : [];
    data.series = Array.isArray(data.series) ? data.series.filter((s) => s && s.id) : [];
    data.novels.forEach((n) => {
      n.moments = n.moments || {};
      n.timeline = n.timeline || [];
      n.characters = (n.characters || []).map(normalizeChar);
      if (n.words && !Array.isArray(n.words.log)) n.words.log = [];
      if (!n.updatedAt) n.updatedAt = 0;
    });
    const ids = new Set(data.novels.map((n) => n.id));
    const placed = new Set();
    data.series.forEach((s) => {
      s.characters = (Array.isArray(s.characters) ? s.characters : []).map(normalizeChar);
      s.bookIds = (Array.isArray(s.bookIds) ? s.bookIds : []).filter((id) => ids.has(id) && !placed.has(id) && placed.add(id));
    });
    if (data.lastNovelId && !ids.has(data.lastNovelId)) data.lastNovelId = null;

    if (!data.migratedScriptor) {
      data.migratedScriptor = true;
      try {
        const old = JSON.parse(localStorage.getItem(LEGACY_SCRIPTOR_KEY) || "null");
        if (old && old.name && old.goal) {
          const n = newNovel({ title: old.name });
          n.words = {
            goal: Number(old.goal),
            current: Number(old.currentWords || 0),
            mode: "date",
            dueDate: old.dueDate || "",
            dueMonth: "",
            startDate: old.startDate || todayISO(),
            startWords: 0,
            log: [],
          };
          data.novels.push(n);
        }
      } catch {}
    }
    return data;
  }

  function mount(opts) {
    const { root, statusEl, toolName, otherTool, renderTool, summary } = opts;
    // opts.noteSources(novel) -> [{ label, text }]: the tool's notes, for character timelines.
    // The cast strip shows only when opts.showCast === true; it is off by default because
    // characters are managed in The Character Studio.
    const otherTools = [].concat(otherTool || []);

    let data = normalize(
      (() => {
        try {
          return JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
        } catch {
          return null;
        }
      })()
    );
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));

    // view: "library" | "project"; createMode: "novel" | "series"
    const state = { view: "library", novelId: null, editing: false, createMode: "novel", presetSeries: "" };

    root.innerHTML = `
      <main data-np="library" class="grid lg:grid-cols-[1fr_1.4fr] gap-5">
        <section class="rounded-3xl bg-cc-card ring-1 ring-black/10 shadow-soft p-5 sm:p-6 self-start">
          <div data-np="welcome"></div>
          <div class="flex gap-2" role="group" aria-label="What to start">
            <button type="button" data-create-mode="novel" class="mm-seg mm-btn mm-btn-ghost flex-1">New Novel</button>
            <button type="button" data-create-mode="series" class="mm-seg mm-btn mm-btn-ghost flex-1">New Series</button>
          </div>

          <form data-np="novelForm" class="mt-5 grid gap-4">
            <h2 class="text-2xl font-heading font-extrabold">Start a Novel</h2>
            <label class="grid gap-1">
              <span class="text-sm font-semibold">Title</span>
              <input name="title" type="text" required maxlength="120" placeholder="Working title" class="mm-input" />
            </label>
            <label class="grid gap-1">
              <span class="text-sm font-semibold">Series</span>
              <select name="series" class="mm-input"></select>
            </label>
            <label class="grid gap-1">
              <span class="text-sm font-semibold">Genre <span class="font-normal opacity-60">(optional)</span></span>
              <input name="genre" type="text" maxlength="80" placeholder="Literary, thriller, fantasy…" class="mm-input" />
            </label>
            <label class="grid gap-1">
              <span class="text-sm font-semibold">Logline <span class="font-normal opacity-60">(optional)</span></span>
              <textarea name="logline" maxlength="400" rows="3" placeholder="One or two sentences on what the story is about." class="mm-input"></textarea>
            </label>
            <button type="submit" class="mm-btn mm-btn-primary mt-1">Create Novel</button>
          </form>

          <form data-np="seriesForm" class="hidden mt-5 grid gap-4">
            <h2 class="text-2xl font-heading font-extrabold">Start a Series</h2>
            <p class="-mt-2 text-sm opacity-80">A series holds several books. Add novels to it once it's made.</p>
            <label class="grid gap-1">
              <span class="text-sm font-semibold">Series title</span>
              <input name="title" type="text" required maxlength="120" placeholder="The ___ Saga" class="mm-input" />
            </label>
            <label class="grid gap-1">
              <span class="text-sm font-semibold">About the series <span class="font-normal opacity-60">(optional)</span></span>
              <textarea name="description" maxlength="400" rows="3" placeholder="What ties the books together?" class="mm-input"></textarea>
            </label>
            <button type="submit" class="mm-btn mm-btn-primary mt-1">Create Series</button>
          </form>
        </section>

        <section class="rounded-3xl bg-cc-card ring-1 ring-black/10 shadow-soft p-5 sm:p-6 self-start">
          <h2 class="text-2xl font-heading font-extrabold">Your Projects</h2>
          <div data-np="list" class="mt-4 grid gap-3"></div>
        </section>
      </main>

      <main data-np="project" class="hidden">
        <button type="button" data-np-action="library" class="mm-icon-btn mb-3">← All projects</button>
        <section class="rounded-3xl bg-cc-card ring-1 ring-black/10 shadow-soft p-5 sm:p-6">
          <div class="flex flex-wrap items-start justify-between gap-3">
            <div class="min-w-0">
              <p data-np="projMeta" class="text-xs font-bold uppercase tracking-wide opacity-60"></p>
              <h2 data-np="projTitle" class="font-heading text-3xl sm:text-4xl font-extrabold break-words"></h2>
              <p data-np="projLogline" class="mt-2 text-sm opacity-80 max-w-2xl"></p>
            </div>
            <div class="flex flex-wrap gap-2">
              <button type="button" data-np-action="edit" class="mm-btn mm-btn-ghost">Edit</button>
              <button type="button" data-np-action="delete" class="mm-btn mm-btn-ghost">Delete</button>
            </div>
          </div>

          <form data-np="editForm" class="hidden mt-4 grid gap-3">
            <input name="title" type="text" required maxlength="120" class="mm-input" aria-label="Title" />
            <select name="series" class="mm-input" aria-label="Series"></select>
            <input name="genre" type="text" maxlength="80" placeholder="Genre" class="mm-input" aria-label="Genre" />
            <textarea name="logline" maxlength="400" rows="3" placeholder="Logline" class="mm-input" aria-label="Logline"></textarea>
            <div class="flex gap-2">
              <button type="submit" class="mm-btn mm-btn-dark">Save</button>
              <button type="button" data-np-action="cancelEdit" class="mm-btn mm-btn-ghost">Cancel</button>
            </div>
          </form>

          <div class="mt-5 border-t border-black/10 pt-4 ${opts.showCast === true ? "" : "hidden"}">
            <div class="flex flex-wrap items-baseline justify-between gap-2">
              <p class="text-sm font-semibold">Characters <a href="../characters/" class="ml-2 text-xs font-semibold underline underline-offset-2 opacity-70">Open The Character Studio →</a></p>
              <p class="text-xs opacity-60">Type <kbd class="rounded bg-black/5 px-1 font-bold">/</kbd> in any note to drop in a name. Hover a name for their card; click one to edit.</p>
            </div>
            <div data-np="cast" class="mt-2 flex flex-wrap gap-2"></div>
            <form data-np="castForm" class="mt-3 flex flex-wrap gap-2">
              <input name="name" type="text" required maxlength="100" placeholder="Character name" class="mm-input flex-1 min-w-[10rem]" aria-label="Character name" />
              <button type="submit" class="mm-btn mm-btn-primary">Add</button>
            </form>
          </div>

          ${
            otherTools.length
              ? `<div class="mt-5 border-t border-black/10 pt-4 flex flex-wrap gap-x-5 gap-y-1 text-sm">${otherTools
                  .map((t) => `<a href="${t.url}" class="font-semibold underline underline-offset-2">Open this novel in ${esc(t.name)} →</a>`)
                  .join("")}</div>`
              : ""
          }
        </section>
        <div data-np="panel" class="mt-5"></div>
      </main>`;

    const $ = (name) => root.querySelector(`[data-np="${name}"]`);
    const libraryEl = $("library");
    const projectEl = $("project");
    const novelForm = $("novelForm");
    const seriesForm = $("seriesForm");
    const editForm = $("editForm");
    const panel = $("panel");
    const castForm = $("castForm");

    const toolSync = window.ToolSync
      ? window.ToolSync.init(SYNC_KEY, {
          statusEl,
          getData: () => data,
          setData: (incoming) => {
            if (!incoming || !Array.isArray(incoming.novels)) return;
            data = normalize(incoming);
            localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
            if (state.view === "project" && !current()) state.view = "library";
            // Cloud data can arrive after we showed the "start a novel" prompt: reopen the last novel.
            if (state.view === "library" && state.autoLanding) return resume();
            render();
          },
        })
      : null;

    const current = () => data.novels.find((n) => n.id === state.novelId) || null;
    const seriesOf = (novelId) => data.series.find((s) => s.bookIds.includes(novelId)) || null;

    function persist() {
      const n = current();
      if (n) {
        n.updatedAt = Date.now();
        data.lastNovelId = n.id;
      }
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
      if (toolSync) toolSync.save();
    }

    function lastNovel() {
      if (!data.novels.length) return null;
      return (
        data.novels.find((n) => n.id === data.lastNovelId) ||
        data.novels.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0]
      );
    }

    // Open the last novel worked on, or prompt to start one.
    function resume() {
      const n = lastNovel();
      if (n) return openNovel(n.id, { scroll: false });
      state.view = "library";
      state.autoLanding = true;
      state.createMode = "novel";
      render();
    }

    function openNovel(id, { scroll = true } = {}) {
      state.view = "project";
      state.novelId = id;
      state.editing = false;
      state.autoLanding = false;
      if (data.lastNovelId !== id) {
        data.lastNovelId = id;
        localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
        if (toolSync) toolSync.save();
      }
      render();
      if (scroll) window.scrollTo({ top: 0, behavior: "smooth" });
    }

    function placeInSeries(novelId, seriesId) {
      data.series.forEach((s) => (s.bookIds = s.bookIds.filter((id) => id !== novelId)));
      const s = data.series.find((x) => x.id === seriesId);
      if (s) s.bookIds.push(novelId);
    }

    function seriesOptions(selected) {
      return [`<option value="">Standalone novel</option>`]
        .concat(data.series.map((s) => `<option value="${s.id}" ${s.id === selected ? "selected" : ""}>${esc(s.title)}</option>`))
        .join("");
    }

    // ---------- library ----------
    function novelCard(n, { inSeries, index, count } = {}) {
      const line = summary ? summary(n) : "";
      const move = inSeries
        ? `<div class="flex shrink-0">
            <button type="button" class="mm-icon-btn" data-book-move="${inSeries.id}:${index}:-1" ${index === 0 ? "disabled" : ""} aria-label="Move book earlier">↑</button>
            <button type="button" class="mm-icon-btn" data-book-move="${inSeries.id}:${index}:1" ${index === count - 1 ? "disabled" : ""} aria-label="Move book later">↓</button>
          </div>`
        : "";
      return `
        <div draggable="true" data-drag-novel="${n.id}" title="Drag into a series, or out of one" class="mm-draggable flex items-start gap-2 rounded-2xl ${inSeries ? "bg-white ring-1 ring-black/10" : "bg-cc-bg ring-1 ring-black/5"} p-4 hover:ring-cc-text/30 transition">
          <button type="button" data-open="${n.id}" class="text-left flex-1 min-w-0">
            ${inSeries ? `<p class="text-xs font-bold uppercase tracking-wide opacity-50">Book ${index + 1}</p>` : ""}
            <p class="font-heading ${inSeries ? "text-lg" : "text-xl"} font-extrabold break-words">${esc(n.title)}</p>
            ${n.genre ? `<p class="text-xs font-bold uppercase tracking-wide opacity-60 mt-0.5">${esc(n.genre)}</p>` : ""}
            ${line ? `<p class="mt-2 text-sm opacity-80">${line}</p>` : ""}
            ${n.id === data.lastNovelId ? `<p class="mt-1 text-xs font-semibold opacity-60">Last worked on</p>` : ""}
          </button>
          ${move}
        </div>`;
    }

    function renderLibrary() {
      const welcome = $("welcome");
      welcome.innerHTML = data.novels.length
        ? ""
        : `<div class="mb-5 rounded-2xl bg-cc-text text-white p-4">
             <p class="font-heading text-xl font-extrabold">Start your first novel</p>
             <p class="mt-1 text-sm opacity-80">${esc(toolName)} works on a novel. Create one below${data.series.length ? ", or add one to your series" : ""} to begin. Writing a series? Start the series first, then add books to it.</p>
           </div>`;

      root.querySelectorAll("[data-create-mode]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.createMode === state.createMode)));
      novelForm.classList.toggle("hidden", state.createMode !== "novel");
      seriesForm.classList.toggle("hidden", state.createMode !== "series");
      const sel = novelForm.querySelector('select[name="series"]');
      sel.innerHTML = seriesOptions(state.presetSeries);
      sel.closest("label").classList.toggle("hidden", !data.series.length);

      const list = $("list");
      const inSeries = new Set(data.series.flatMap((s) => s.bookIds));
      const standalone = data.novels.filter((n) => !inSeries.has(n.id));
      if (!data.novels.length && !data.series.length) {
        list.innerHTML = `<div class="rounded-2xl border border-dashed border-black/20 bg-black/[0.02] p-4 text-sm">No projects yet. Start a novel or a series.</div>`;
        return;
      }

      const seriesHtml = data.series
        .map((s) => {
          const books = s.bookIds.map((id) => data.novels.find((n) => n.id === id)).filter(Boolean);
          return `
            <section data-drop-series="${s.id}" class="mm-drop rounded-2xl bg-cc-bg ring-1 ring-black/10 p-4">
              <div class="flex items-start justify-between gap-2">
                <div class="min-w-0">
                  <p class="text-xs font-bold uppercase tracking-wide opacity-60">Series · ${books.length} book${books.length === 1 ? "" : "s"}</p>
                  <p class="font-heading text-xl font-extrabold break-words">${esc(s.title)}</p>
                  ${s.description ? `<p class="mt-1 text-sm opacity-75">${esc(s.description)}</p>` : ""}
                </div>
                <div class="flex shrink-0">
                  <button type="button" class="mm-icon-btn" data-series-rename="${s.id}">Rename</button>
                  <button type="button" class="mm-icon-btn" data-series-del="${s.id}" aria-label="Delete series">✕</button>
                </div>
              </div>
              <div class="mt-3 grid gap-2 border-l-2 border-black/10 pl-3">
                ${books.map((n, i) => novelCard(n, { inSeries: s, index: i, count: books.length })).join("") || `<p class="text-sm opacity-60">No books yet.</p>`}
                <button type="button" data-series-add="${s.id}" class="mm-btn mm-btn-ghost justify-self-start">+ Add a book</button>
              </div>
            </section>`;
        })
        .join("");

      list.innerHTML = data.series.length
        ? seriesHtml +
          `<div data-drop-series="" class="mm-drop mt-2 grid gap-3 rounded-2xl">
             <p class="${standalone.length ? "" : "mm-drop-hint "}text-xs font-bold uppercase tracking-wide opacity-60">Standalone novels</p>
             ${standalone.map((n) => novelCard(n)).join("")}
             <p class="mm-drop-hint rounded-2xl border border-dashed border-black/20 p-3 text-center text-xs font-semibold opacity-60">${
               standalone.length ? "Drag a book here to take it out of its series" : "Drag a book here to make it standalone"
             }</p>
           </div>`
        : standalone.map((n) => novelCard(n)).join("");
    }

    // ---------- drag a book into, out of, or around a series ----------
    const drag = { id: null };
    const listEl = $("list");
    const clearDrop = () => listEl.querySelectorAll(".mm-drop-over").forEach((x) => x.classList.remove("mm-drop-over"));
    listEl.addEventListener("dragstart", (e) => {
      const card = e.target.closest("[data-drag-novel]");
      if (!card) return;
      drag.id = card.dataset.dragNovel;
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", drag.id);
      requestAnimationFrame(() => card.classList.add("mm-dragging"));
      listEl.classList.add("mm-is-dragging");
    });
    listEl.addEventListener("dragend", () => {
      drag.id = null;
      clearDrop();
      listEl.classList.remove("mm-is-dragging");
      listEl.querySelectorAll(".mm-dragging").forEach((x) => x.classList.remove("mm-dragging"));
    });
    listEl.addEventListener("dragover", (e) => {
      const zone = drag.id && e.target.closest("[data-drop-series]");
      if (!zone) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      if (!zone.classList.contains("mm-drop-over")) {
        clearDrop();
        zone.classList.add("mm-drop-over");
      }
    });
    listEl.addEventListener("dragleave", (e) => {
      const zone = e.target.closest("[data-drop-series]");
      if (zone && !zone.contains(e.relatedTarget)) zone.classList.remove("mm-drop-over");
    });
    listEl.addEventListener("drop", (e) => {
      const zone = drag.id && e.target.closest("[data-drop-series]");
      if (!zone) return;
      e.preventDefault();
      const id = drag.id;
      const sid = zone.dataset.dropSeries;
      // Dropped on another book in the series: go just before it (after it, on its lower half).
      const over = e.target.closest("[data-drag-novel]");
      data.series.forEach((s) => (s.bookIds = s.bookIds.filter((x) => x !== id)));
      const s = data.series.find((x) => x.id === sid);
      if (s) {
        let at = s.bookIds.length;
        if (over && over.dataset.dragNovel !== id && s.bookIds.includes(over.dataset.dragNovel)) {
          const r = over.getBoundingClientRect();
          at = s.bookIds.indexOf(over.dataset.dragNovel) + (e.clientY > r.top + r.height / 2 ? 1 : 0);
        }
        s.bookIds.splice(at, 0, id);
      }
      drag.id = null;
      persist();
      render();
    });

    root.addEventListener("click", (e) => {
      const t = e.target.closest("button");
      if (!t || !root.contains(t) || panel.contains(t)) return;

      if (t.dataset.createMode) {
        state.createMode = t.dataset.createMode;
        render();
      } else if (t.dataset.open) {
        openNovel(t.dataset.open);
      } else if (t.dataset.bookMove) {
        const [sid, i, dir] = t.dataset.bookMove.split(":");
        const s = data.series.find((x) => x.id === sid);
        const a = Number(i);
        const b = a + Number(dir);
        if (!s || b < 0 || b >= s.bookIds.length) return;
        [s.bookIds[a], s.bookIds[b]] = [s.bookIds[b], s.bookIds[a]];
        persist();
        render();
      } else if (t.dataset.seriesAdd) {
        state.createMode = "novel";
        state.presetSeries = t.dataset.seriesAdd;
        render();
        novelForm.scrollIntoView({ behavior: "smooth", block: "center" });
        novelForm.querySelector('input[name="title"]').focus({ preventScroll: true });
      } else if (t.dataset.seriesRename) {
        const s = data.series.find((x) => x.id === t.dataset.seriesRename);
        const name = s && prompt("Rename series", s.title);
        if (!name || !name.trim()) return;
        s.title = name.trim().slice(0, 120);
        persist();
        render();
      } else if (t.dataset.seriesDel) {
        const s = data.series.find((x) => x.id === t.dataset.seriesDel);
        if (!s || !confirm(`Delete the series "${s.title}"? Its books are kept as standalone novels.`)) return;
        data.series = data.series.filter((x) => x.id !== s.id);
        persist();
        render();
      } else if (t.dataset.npAction === "library") {
        state.view = "library";
        state.autoLanding = false;
        render();
      } else if (t.dataset.npAction === "edit") {
        state.editing = true;
        render();
      } else if (t.dataset.npAction === "cancelEdit") {
        state.editing = false;
        render();
      } else if (t.dataset.npAction === "delete") {
        const n = current();
        if (!n || !confirm(`Delete "${n.title}" and everything in it? This can't be undone.`)) return;
        data.novels = data.novels.filter((x) => x.id !== n.id);
        data.series.forEach((s) => (s.bookIds = s.bookIds.filter((id) => id !== n.id)));
        if (data.lastNovelId === n.id) data.lastNovelId = null;
        state.novelId = null;
        persist();
        state.view = "library";
        render();
      }
    });

    novelForm.addEventListener("submit", (e) => {
      e.preventDefault();
      const fd = new FormData(novelForm);
      const title = String(fd.get("title") || "").trim();
      if (!title) return;
      const n = newNovel({ title, genre: String(fd.get("genre") || "").trim(), logline: String(fd.get("logline") || "").trim() });
      data.novels.unshift(n);
      placeInSeries(n.id, String(fd.get("series") || ""));
      novelForm.reset();
      state.presetSeries = "";
      state.novelId = n.id;
      persist();
      openNovel(n.id);
    });

    novelForm.querySelector('select[name="series"]').addEventListener("change", (e) => (state.presetSeries = e.target.value));

    seriesForm.addEventListener("submit", (e) => {
      e.preventDefault();
      const fd = new FormData(seriesForm);
      const title = String(fd.get("title") || "").trim();
      if (!title) return;
      const s = { id: uid(), title, description: String(fd.get("description") || "").trim(), createdAt: todayISO(), bookIds: [], characters: [] };
      data.series.push(s);
      persist();
      seriesForm.reset();
      // Next step is usually adding the first book.
      state.createMode = "novel";
      state.presetSeries = s.id;
      render();
      novelForm.querySelector('input[name="title"]').focus();
    });

    editForm.addEventListener("submit", (e) => {
      e.preventDefault();
      const n = current();
      const fd = new FormData(editForm);
      const title = String(fd.get("title") || "").trim();
      if (!n || !title) return;
      n.title = title;
      n.genre = String(fd.get("genre") || "").trim();
      n.logline = String(fd.get("logline") || "").trim();
      const sid = String(fd.get("series") || "");
      if ((seriesOf(n.id)?.id || "") !== sid) placeInSeries(n.id, sid);
      state.editing = false;
      persist();
      render();
    });


    // ---------- characters (book + series) ----------
    // The books of the open novel's series (or just the novel), in order.
    const booksOf = (n) => {
      const s = seriesOf(n.id);
      return s ? s.bookIds.map((id) => data.novels.find((x) => x.id === id)).filter(Boolean) : [n];
    };

    // Where each character lives: the series list, or the book that first had them.
    // Books in the same series share one cast, so every book's characters show in every book.
    function holders(n) {
      const s = seriesOf(n.id);
      const out = [{ list: n.characters, scope: "book", book: n }];
      if (s) {
        out.push({ list: s.characters, scope: "series", book: null });
        booksOf(n).forEach((b) => b !== n && out.push({ list: b.characters, scope: "book", book: b }));
      }
      return out;
    }

    function castOf(n) {
      const s = seriesOf(n.id);
      const seen = new Set();
      const out = [];
      holders(n).forEach(({ list, scope, book }) =>
        list.forEach((c) => {
          const k = fullName(c).toLowerCase();
          if (!k || seen.has(k)) return;
          seen.add(k);
          const from = s && book ? `Book ${s.bookIds.indexOf(book.id) + 1}` : "";
          out.push({ ...c, scope: s ? "series" : "book", from });
        })
      );
      return out;
    }

    // In a series, new characters belong to the whole series.
    function addCharacter(n, name, _scope, extra = {}) {
      name = name.trim().slice(0, 100);
      if (!name) return null;
      const familyName = String(extra.familyName || "").trim().slice(0, 80);
      const key = fullName({ name, familyName }).toLowerCase();
      const existing = castOf(n).find((c) => fullName(c).toLowerCase() === key);
      if (existing) return existing;
      const s = seriesOf(n.id);
      const used = new Set(castOf(n).map((x) => x.color));
      const color = PALETTE.find((p) => !used.has(p)) || PALETTE[hashOf(name.toLowerCase()) % PALETTE.length];
      const c = normalizeChar({ id: uid(), name, familyName, color });
      (s ? s.characters : n.characters).push(c);
      persist();
      renderCast();
      refreshHighlights();
      return c;
    }

    function renderCast() {
      const n = current();
      if (!n) return;
      const cast = castOf(n);
      $("cast").innerHTML = cast.length
        ? cast
            .map(
              (c) => `<span class="inline-flex items-center gap-1 rounded-full ring-1 ring-black/10 pl-1 pr-1 py-1 text-sm font-semibold" style="background:${bubbleColor(c)}">
                <button type="button" class="rounded-full px-2 hover:bg-black/5" data-char-edit="${c.id}" data-char-hover="${c.id}" title="Edit ${esc(fullName(c))}">${esc(fullName(c))}${
                  c.status ? ` <span class="text-[0.65rem] font-bold uppercase tracking-wide opacity-60">· ${esc(c.status)}</span>` : ""
                }${c.from ? ` <span class="text-[0.65rem] font-bold uppercase tracking-wide opacity-50">${esc(c.from)}</span>` : ""}</button>
                <button type="button" class="mm-icon-btn" data-cast-del="${c.scope}:${c.id}" aria-label="Remove ${esc(c.name)}">✕</button>
              </span>`
            )
            .join("")
        : `<p class="text-sm opacity-60">No characters yet.</p>`;
    }

    castForm.addEventListener("submit", (e) => {
      e.preventDefault();
      const n = current();
      if (!n) return;
      addCharacter(n, castForm.elements.name.value);
      castForm.elements.name.value = "";
    });

    $("cast").addEventListener("click", (e) => {
      const edit = e.target.closest("[data-char-edit]");
      if (edit) return openEditor(edit.dataset.charEdit);
      const b = e.target.closest("[data-cast-del]");
      const n = current();
      if (!b || !n) return;
      const [scope, id] = b.dataset.castDel.split(":");
      const f = findChar(id);
      if (!f || !confirm(`Remove ${fullName(f.c)}${scope === "series" ? " from the whole series" : ""}?`)) return;
      removeChar(f);
      persist();
      renderCast();
      refreshHighlights();
    });

    // ---------- "/" character picker in tool notes ----------
    const menu = document.createElement("div");
    menu.style.display = "none";
    menu.className = "fixed z-50 w-60 max-h-64 overflow-auto rounded-2xl bg-white ring-1 ring-black/15 shadow-soft p-1 text-sm";
    menu.setAttribute("role", "listbox");
    document.body.appendChild(menu);
    const slash = { ta: null, start: -1, items: [], active: 0 };

    function closeMenu() {
      menu.style.display = "none";
      slash.ta = null;
    }

    // Where the caret sits inside a textarea, via a hidden mirror element.
    function caretPoint(ta, pos) {
      const cs = getComputedStyle(ta);
      const div = document.createElement("div");
      ["boxSizing", "width", "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth", "paddingTop", "paddingRight",
        "paddingBottom", "paddingLeft", "fontStyle", "fontWeight", "fontSize", "lineHeight", "fontFamily", "letterSpacing", "wordSpacing", "tabSize"]
        .forEach((k) => (div.style[k] = cs[k]));
      Object.assign(div.style, { position: "absolute", visibility: "hidden", whiteSpace: "pre-wrap", overflowWrap: "break-word", top: "0", left: "-9999px" });
      div.textContent = ta.value.slice(0, pos);
      const span = document.createElement("span");
      span.textContent = "​";
      div.appendChild(span);
      document.body.appendChild(div);
      const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4;
      const pt = { top: span.offsetTop - ta.scrollTop + lh, left: span.offsetLeft };
      div.remove();
      const r = ta.getBoundingClientRect();
      return { top: r.top + pt.top + 4, left: Math.min(r.left + pt.left, window.innerWidth - 250) };
    }

    function updateMenu(ta) {
      const n = current();
      const pos = ta.selectionStart;
      if (!n || pos !== ta.selectionEnd) return closeMenu();
      const before = ta.value.slice(0, pos);
      const m = before.match(/(^|\s)\/([^\/\n]{0,40})$/);
      if (!m) return closeMenu();
      const query = m[2];
      const q = query.trim().toLowerCase();
      const cast = castOf(n);
      const hits = cast.filter((c) => fullName(c).toLowerCase().includes(q) || c.aliases.some((a) => a.toLowerCase().includes(q)));
      // A space after "/" with nothing matching means it was just a slash.
      if (!hits.length && /\s/.test(query)) return closeMenu();

      // Drop in the first name, or the full name when two characters share a first name.
      const items = hits.map((c) => ({
        type: "pick",
        name: fullName(c),
        insert: cast.filter((o) => o.name.toLowerCase() === c.name.toLowerCase()).length > 1 ? fullName(c) : c.name,
        color: c.color,
        from: c.from,
      }));
      const exact = cast.some((c) => c.name.toLowerCase() === q || fullName(c).toLowerCase() === q);
      if (q && !exact) {
        const s = seriesOf(n.id);
        items.push({ type: "add", name: query.trim(), label: s ? "to the series" : "as a character" });
      }
      if (!items.length) {
        items.push({ type: "hint" });
      }

      slash.ta = ta;
      slash.start = pos - query.length - 1;
      slash.items = items;
      slash.active = Math.min(slash.active, items.length - 1);
      menu.innerHTML = items
        .map((it, i) => {
          if (it.type === "hint")
            return `<p class="px-3 py-2 opacity-60">No characters yet. Keep typing a name to add one.</p>`;
          const cls = `w-full text-left rounded-xl px-3 py-2 ${i === slash.active ? "bg-cc-outline" : "hover:bg-black/5"}`;
          return it.type === "pick"
            ? `<button type="button" role="option" data-slash-i="${i}" class="${cls}"><span class="font-semibold rounded-md px-1.5 py-0.5" style="background:${bubbleColor(it)}">${esc(it.name)}</span>${
                it.from ? ` <span class="text-[0.65rem] font-bold uppercase tracking-wide opacity-50">${esc(it.from)}</span>` : ""
              }</button>`
            : `<button type="button" role="option" data-slash-i="${i}" class="${cls}">+ Add <span class="font-semibold">“${esc(it.name)}”</span> ${it.label}</button>`;
        })
        .join("");
      const pt = caretPoint(ta, slash.start);
      menu.style.top = `${pt.top}px`;
      menu.style.left = `${Math.max(8, pt.left)}px`;
      menu.style.display = "block";
    }

    function choose(i) {
      const it = slash.items[i];
      const ta = slash.ta;
      const n = current();
      if (!it || it.type === "hint" || !ta || !n) return;
      const c = it.type === "add" ? addCharacter(n, it.name) : { name: it.insert };
      if (!c) return;
      const end = ta.selectionStart;
      const insert = c.name + " ";
      ta.value = ta.value.slice(0, slash.start) + insert + ta.value.slice(end);
      const caret = slash.start + insert.length;
      ta.setSelectionRange(caret, caret);
      closeMenu();
      ta.focus();
      // Let the tool save the note as if it were typed.
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    }

    panel.addEventListener("input", (e) => {
      if (e.target.tagName !== "TEXTAREA") return;
      if (e.inputType && e.inputType.startsWith("insert") && e.data === "/") slash.active = 0;
      updateMenu(e.target);
    });
    panel.addEventListener("keydown", (e) => {
      if (!slash.ta || e.target !== slash.ta || menu.style.display === "none") return;
      const count = slash.items.length;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        slash.active = (slash.active + (e.key === "ArrowDown" ? 1 : count - 1)) % count;
        updateMenu(slash.ta);
      } else if (e.key === "Enter" || e.key === "Tab") {
        if (slash.items[slash.active]?.type === "hint") return closeMenu();
        e.preventDefault();
        choose(slash.active);
      } else if (e.key === "Escape") {
        e.preventDefault();
        closeMenu();
      }
    });
    panel.addEventListener("click", (e) => {
      if (e.target.tagName === "TEXTAREA") updateMenu(e.target);
    });
    panel.addEventListener("focusout", () => setTimeout(() => {
      if (!menu.contains(document.activeElement)) closeMenu();
    }, 0));
    menu.addEventListener("mousedown", (e) => e.preventDefault()); // keep the textarea focused
    menu.addEventListener("click", (e) => {
      const b = e.target.closest("[data-slash-i]");
      if (b) choose(Number(b.dataset.slashI));
    });
    window.addEventListener("scroll", closeMenu, { passive: true });
    window.addEventListener("resize", closeMenu);

    // ---------- character lookup, ties, mentions ----------
    function findChar(id) {
      const n = current();
      if (!n) return null;
      const s = seriesOf(n.id);
      for (const h of holders(n)) {
        const c = h.list.find((x) => x.id === id);
        if (c) return { c, list: h.list, scope: s ? "series" : "book", book: h.book };
      }
      return null;
    }

    // Remove a character, and any ties other characters had to them.
    function removeChar(f) {
      f.list.splice(f.list.indexOf(f.c), 1);
      data.novels
        .flatMap((b) => b.characters)
        .concat(data.series.flatMap((x) => x.characters))
        .forEach((o) => (o.relations = (o.relations || []).filter((r) => r.to !== f.c.id)));
    }

    // Every tie a character has: the ones set on them, plus the mirror of ones others set on them.
    function relationsOf(c, cast) {
      const ids = new Set(cast.map((x) => x.id));
      const seen = new Set();
      const out = [];
      const add = (type, to, mirrored) => {
        const k = `${type}:${to}`;
        if (to === c.id || !ids.has(to) || seen.has(k)) return;
        seen.add(k);
        out.push({ type, to, mirrored });
      };
      (c.relations || []).forEach((r) => add(r.type, r.to, false));
      cast.forEach((o) => (o.relations || []).forEach((r) => r.to === c.id && add(RELATIONS[r.type].inverse, o.id, true)));
      return out;
    }

    // One regex for every name and alias in the cast, longest first, whole words only.
    function nameMatcher(cast) {
      const terms = new Map();
      cast.forEach((c) =>
        [fullName(c), c.name, ...(c.aliases || [])].forEach((t) => {
          t = String(t || "").trim();
          if (t && !terms.has(t.toLowerCase())) terms.set(t.toLowerCase(), c);
        })
      );
      if (!terms.size) return null;
      const alt = [...terms.keys()]
        .sort((a, b) => b.length - a.length)
        .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join("|");
      return { re: new RegExp(`(?<![\\p{L}\\p{N}_])(${alt})(?![\\p{L}\\p{N}_])`, "giu"), terms };
    }

    function markup(text, m) {
      if (!m) return esc(text);
      let out = "";
      let last = 0;
      for (const hit of text.matchAll(m.re)) {
        const c = m.terms.get(hit[0].toLowerCase());
        out += `${esc(text.slice(last, hit.index))}<mark class="mm-hl" data-char-hover="${c.id}" style="--hl:${bubbleColor(c)}">${esc(hit[0])}</mark>`;
        last = hit.index + hit[0].length;
      }
      return out + esc(text.slice(last));
    }

    // Where a character shows up in the tool's notes, in story order (every book of the series for a series character).
    function mentionsOf(c, scope) {
      const n = current();
      if (!n || !opts.noteSources) return [];
      const s = seriesOf(n.id);
      const books = booksOf(n);
      const m = nameMatcher([c]);
      if (!m) return [];
      const out = [];
      books.forEach((b) =>
        opts.noteSources(b).forEach(({ label, text }) => {
          if (!text) return;
          m.re.lastIndex = 0;
          const hit = m.re.exec(text);
          if (!hit) return;
          const a = Math.max(0, hit.index - 50);
          const z = Math.min(text.length, hit.index + hit[0].length + 80);
          const snippet = `${a ? "…" : ""}${text.slice(a, z).replace(/\s+/g, " ").trim()}${z < text.length ? "…" : ""}`;
          out.push({ book: books.length > 1 ? `Book ${s.bookIds.indexOf(b.id) + 1} · ${b.title}` : "", label, snippet, m });
        })
      );
      return out;
    }

    // ---------- name bubbles inside the tool's notes ----------
    // Text in a textarea can't be styled, so each note gets a matching layer behind it that draws the bubbles.
    let matcher = null;
    const ro = window.ResizeObserver ? new ResizeObserver((entries) => entries.forEach((e) => highlight(e.target))) : null;

    function highlight(ta) {
      let bd = ta._mmBackdrop;
      if (!bd) {
        const wrap = document.createElement("div");
        wrap.className = "mm-hl-wrap";
        ta.parentNode.insertBefore(wrap, ta);
        bd = document.createElement("div");
        bd.className = "mm-hl-backdrop";
        bd.setAttribute("aria-hidden", "true");
        wrap.append(bd, ta);
        ta.classList.add("mm-hl-ta");
        ta._mmBackdrop = bd;
        ta.addEventListener("scroll", () => (bd.scrollTop = ta.scrollTop));
      }
      if (!ta.isConnected || !ta.offsetWidth) return;
      const cs = getComputedStyle(ta);
      ["fontFamily", "fontSize", "fontWeight", "fontStyle", "lineHeight", "letterSpacing", "wordSpacing", "tabSize", "textIndent",
        "textTransform", "paddingTop", "paddingBottom", "paddingLeft", "borderTopWidth", "borderRightWidth", "borderBottomWidth",
        "borderLeftWidth", "borderRadius"].forEach((k) => (bd.style[k] = cs[k]));
      const scrollbar = Math.max(0, ta.offsetWidth - ta.clientWidth - (parseFloat(cs.borderLeftWidth) || 0) - (parseFloat(cs.borderRightWidth) || 0));
      bd.style.paddingRight = `${(parseFloat(cs.paddingRight) || 0) + scrollbar}px`;
      Object.assign(bd.style, {
        top: `${ta.offsetTop}px`,
        left: `${ta.offsetLeft}px`,
        width: `${ta.offsetWidth}px`,
        height: `${ta.offsetHeight}px`,
      });
      bd.innerHTML = markup(ta.value, matcher) + (ta.value.endsWith("\n") ? " " : "");
      bd.scrollTop = ta.scrollTop;
    }

    function refreshHighlights() {
      const n = current();
      matcher = n ? nameMatcher(castOf(n)) : null;
      if (ro) ro.disconnect();
      panel.querySelectorAll("textarea").forEach((ta) => {
        highlight(ta);
        if (ro) ro.observe(ta);
      });
    }

    panel.addEventListener("input", (e) => {
      if (e.target._mmBackdrop) highlight(e.target);
    });

    // ---------- hover card: overview, family tree, timeline ----------
    const card = document.createElement("div");
    card.className = "fixed z-50 w-80 max-w-[calc(100vw-16px)] rounded-2xl bg-white ring-1 ring-black/15 shadow-soft text-sm text-cc-text overflow-hidden";
    Object.assign(card.style, { display: "none", position: "fixed", zIndex: "60" });
    document.body.appendChild(card);
    const hover = { id: null, tab: "overview", timer: 0, anchor: null };

    const bubble = (c, extra = "") =>
      `<button type="button" data-card-go="${c.id}" class="rounded-full px-2.5 py-1 text-xs font-bold ring-1 ring-black/10 hover:ring-black/30 ${extra}" style="background:${bubbleColor(c)}">${esc(fullName(c))}</button>`;
    const tiny = (t) => `<p class="text-[0.65rem] font-bold uppercase tracking-wide opacity-50">${t}</p>`;

    function overviewHtml(c, cast, scope) {
      const ties = relationsOf(c, cast).length;
      const seen = mentionsOf(c, scope).length;
      return `
        ${c.aliases.length ? `<div class="mb-3">${tiny("Also called")}<p class="font-semibold">${c.aliases.map(esc).join(", ")}</p></div>` : ""}
        ${tiny("Notes")}
        <p class="mt-0.5 whitespace-pre-wrap ${c.notes ? "" : "opacity-60"}">${c.notes ? esc(c.notes) : "No notes yet."}</p>
        <div class="mt-3 grid grid-cols-3 gap-2 text-center">
          ${[[ties, ties === 1 ? "tie" : "ties"], [c.events.length, c.events.length === 1 ? "event" : "events"], [seen, seen === 1 ? "mention" : "mentions"]]
            .map(([v, l]) => `<div class="rounded-xl bg-cc-bg py-2"><p class="font-heading text-lg font-extrabold leading-none">${v}</p><p class="text-[0.7rem] opacity-60">${l}</p></div>`)
            .join("")}
        </div>`;
    }

    function familyHtml(c, cast) {
      const rels = relationsOf(c, cast);
      if (!rels.length) return `<p class="opacity-60">No family or ties yet. Add them with Edit.</p>`;
      const byId = new Map(cast.map((x) => [x.id, x]));
      const of = (t) => rels.filter((r) => r.type === t).map((r) => byId.get(r.to));
      const [parents, siblings, partners, children] = ["parent", "sibling", "partner", "child"].map(of);
      const line = `<div class="mx-auto h-4 w-px bg-black/25"></div>`;
      const row = (label, list) =>
        list.length ? `<div class="grid justify-items-center gap-1">${tiny(label)}<div class="flex flex-wrap justify-center gap-1.5">${list.map((x) => bubble(x)).join("")}</div></div>` : "";
      const midLabel = [siblings.length ? "Siblings" : "", partners.length ? "Partner" : ""].filter(Boolean).join(" · ");
      const middle = `
        <div class="grid justify-items-center gap-1">
          ${midLabel ? tiny(midLabel) : ""}
          <div class="flex flex-wrap items-center justify-center gap-1.5">
            ${siblings.map((x) => bubble(x)).join("")}
            ${bubble(c, "ring-2 ring-cc-text")}
            ${partners.length ? `<span class="opacity-40" aria-hidden="true">♥</span>${partners.map((x) => bubble(x)).join("")}` : ""}
          </div>
        </div>`;
      const tree = [row("Parents", parents), middle, row("Children", children)].filter(Boolean).join(line);
      const others = rels.filter((r) => !RELATIONS[r.type].family);
      return `
        <div class="rounded-xl bg-cc-bg p-3">${tree}</div>
        ${
          others.length
            ? `<div class="mt-3">${tiny("Other ties")}<div class="mt-1 grid gap-1.5">${others
                .map((r) => `<div class="flex items-center gap-2"><span class="w-16 text-xs font-semibold opacity-70">${RELATIONS[r.type].label}</span>${bubble(byId.get(r.to))}</div>`)
                .join("")}</div></div>`
            : ""
        }`;
    }

    function timelineHtml(c, scope) {
      const dot = `<span class="absolute -left-[7px] top-1 h-3 w-3 rounded-full ring-2 ring-white" style="background:${bubbleColor(c)};box-shadow:0 0 0 1px rgba(0,0,0,.2)"></span>`;
      const list = (items) => `<ol class="ml-1.5 mt-2 grid gap-3 border-l-2 border-black/10">${items.join("")}</ol>`;
      const events = c.events.map(
        (e) => `<li class="relative pl-4">${dot}${e.when ? tiny(esc(e.when)) : ""}<p>${esc(e.what)}</p></li>`
      );
      const seen = mentionsOf(c, scope).map(
        (x) => `<li class="relative pl-4">${dot}${tiny(esc([x.book, x.label].filter(Boolean).join(" · ")))}<p class="opacity-80">${markup(x.snippet, x.m)}</p></li>`
      );
      if (!events.length && !seen.length) return `<p class="opacity-60">Nothing yet. Add events with Edit, or mention ${esc(c.name)} in your notes.</p>`;
      return `
        ${events.length ? `<p class="text-xs font-bold">Their story</p>${list(events)}` : ""}
        ${seen.length ? `<p class="text-xs font-bold ${events.length ? "mt-4" : ""}">On the page</p>${list(seen)}` : ""}`;
    }

    function cardHtml() {
      const n = current();
      const f = n && findChar(hover.id);
      if (!f) return "";
      const { c, scope } = f;
      const cast = castOf(n);
      const body = hover.tab === "family" ? familyHtml(c, cast) : hover.tab === "timeline" ? timelineHtml(c, scope) : overviewHtml(c, cast, scope);
      return `
        <div class="px-4 pt-4 pb-3" style="background:${bubbleColor(c)}">
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0">
              <p class="font-heading text-lg font-extrabold leading-tight break-words">${esc(fullName(c))}</p>
              <p class="text-xs font-semibold opacity-70">${[c.role, c.familyName ? `${c.familyName} family` : "", scope === "series" ? "Whole series" : ""].filter(Boolean).map(esc).join(" · ")}</p>
            </div>
            ${c.status ? `<span class="shrink-0 rounded-full bg-white/80 px-2 py-0.5 text-[0.7rem] font-bold uppercase tracking-wide">${esc(c.status)}</span>` : ""}
          </div>
        </div>
        <div class="flex items-center gap-1 border-b border-black/10 px-2" role="tablist">
          ${[["overview", "Overview"], ["family", "Family"], ["timeline", "Timeline"]]
            .map(([k, l]) => `<button type="button" role="tab" aria-selected="${hover.tab === k}" data-card-tab="${k}" class="mm-tab">${l}</button>`)
            .join("")}
          <button type="button" data-card-edit="${c.id}" class="mm-icon-btn ml-auto">Edit</button>
        </div>
        <div class="max-h-72 overflow-auto p-4">${body}</div>`;
    }

    function placeCard() {
      const r = hover.anchor;
      if (!r) return;
      const cw = card.offsetWidth;
      const ch = card.offsetHeight;
      let top = r.bottom + 6;
      if (top + ch > window.innerHeight - 8) top = Math.max(8, r.top - ch - 6);
      card.style.top = `${top}px`;
      card.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - cw - 8))}px`;
    }

    function drawCard() {
      const html = cardHtml();
      if (!html) return hideCard(true);
      card.innerHTML = html;
      card.style.display = "block";
      placeCard();
    }

    function showCard(id, el) {
      clearTimeout(hover.timer);
      if (hover.id === id && card.style.display !== "none") return;
      hover.id = id;
      hover.anchor = el.getBoundingClientRect();
      drawCard();
    }

    function hideCard(now) {
      clearTimeout(hover.timer);
      const go = () => {
        card.style.display = "none";
        hover.id = null;
      };
      if (now) go();
      else hover.timer = setTimeout(go, 250);
    }

    card.addEventListener("mouseenter", () => clearTimeout(hover.timer));
    card.addEventListener("mouseleave", () => hideCard());
    card.addEventListener("click", (e) => {
      const t = e.target.closest("button");
      if (!t) return;
      if (t.dataset.cardTab) {
        hover.tab = t.dataset.cardTab;
        drawCard();
      } else if (t.dataset.cardGo) {
        hover.id = t.dataset.cardGo;
        drawCard();
      } else if (t.dataset.cardEdit) {
        openEditor(t.dataset.cardEdit);
      }
    });

    // Cast chips (and any other element marked with data-char-hover) open the card on hover.
    root.addEventListener("mouseover", (e) => {
      const el = e.target.closest("[data-char-hover]");
      if (el) showCard(el.dataset.charHover, el);
    });
    root.addEventListener("mouseout", (e) => {
      const el = e.target.closest("[data-char-hover]");
      if (el && !el.contains(e.relatedTarget)) hideCard();
    });

    // Names inside a note sit under the textarea, so look beneath the pointer for a bubble.
    let hoverFrame = 0;
    panel.addEventListener("mousemove", (e) => {
      const ta = e.target;
      if (!ta._mmBackdrop || hoverFrame) return;
      const { clientX: x, clientY: y } = e;
      hoverFrame = requestAnimationFrame(() => {
        hoverFrame = 0;
        const mark = document.elementsFromPoint(x, y).find((el) => el.classList && el.classList.contains("mm-hl"));
        if (mark) showCard(mark.dataset.charHover, mark);
        else if (hover.id) hideCard();
      });
    });
    panel.addEventListener("mouseout", (e) => {
      if (e.target._mmBackdrop && hover.id) hideCard();
    });
    panel.addEventListener("keydown", () => hover.id && hideCard(true));
    window.addEventListener("scroll", () => hover.id && hideCard(true), { passive: true });

    // ---------- character editor ----------
    const dlg = document.createElement("dialog");
    dlg.className = "mm-dialog w-[min(38rem,calc(100vw-24px))] max-h-[90vh] rounded-3xl p-0 text-cc-text shadow-soft";
    document.body.appendChild(dlg);
    dlg.addEventListener("click", (e) => e.target === dlg && dlg.close());

    function openEditor(id) {
      if (!editInto(dlg, id, { onDone: () => dlg.close() })) return;
      dlg.showModal();
      dlg.querySelector('[name="name"]').focus();
    }

    // Draw the character form into host (the pop-up, or a page). onDone({ saved | deleted | cancelled }).
    function editInto(host, id, { onDone = () => {}, inline = false } = {}) {
      const n = current();
      const f = n && findChar(id);
      if (!f) return false;
      hideCard(true);
      closeMenu();
      const { c, scope } = f;
      const families = [...new Set(castOf(n).map((x) => x.familyName).filter(Boolean))].sort((x, y) => x.localeCompare(y));
      const others = castOf(n).filter((x) => x.id !== c.id);
      const color = bubbleColor(c);
      const mirrored = relationsOf(c, castOf(n)).filter((r) => r.mirrored && !c.relations.some((x) => x.to === r.to));

      const relRow = (r = { type: "parent", to: "" }) => `
        <div class="flex flex-wrap items-center gap-2" data-rel-row>
          <select name="relTo" class="mm-input flex-1 min-w-[8rem]" aria-label="Character">${others
            .map((o) => `<option value="${o.id}" ${o.id === r.to ? "selected" : ""}>${esc(fullName(o))}</option>`)
            .join("")}</select>
          <span class="text-sm opacity-70">is their</span>
          <select name="relType" class="mm-input w-auto" aria-label="Relation">${Object.entries(RELATIONS)
            .map(([k, v]) => `<option value="${k}" ${k === r.type ? "selected" : ""}>${v.label.toLowerCase()}</option>`)
            .join("")}</select>
          <button type="button" class="mm-icon-btn" data-row-del aria-label="Remove tie">✕</button>
        </div>`;
      const eventRow = (ev = { when: "", what: "" }) => `
        <div class="flex flex-wrap items-center gap-2" data-ev-row>
          <input name="evWhen" maxlength="60" value="${esc(ev.when)}" placeholder="When (Book 1, age 12…)" class="mm-input w-40 flex-none" aria-label="When" />
          <input name="evWhat" maxlength="200" value="${esc(ev.what)}" placeholder="What happens" class="mm-input flex-1 min-w-[10rem]" aria-label="What happens" />
          <button type="button" class="mm-icon-btn" data-row-del aria-label="Remove event">✕</button>
        </div>`;

      const where = scope === "series" ? `Whole series${f.book ? ` · first in ${f.book.title}` : ""}` : "This book";
      host.innerHTML = `
        <form ${inline ? "" : 'method="dialog"'} class="grid gap-4 ${inline ? "" : "p-5 sm:p-6"}">
          <div class="flex items-center justify-between gap-3">
            <h2 class="font-heading text-2xl font-extrabold">${inline ? "Character" : "Edit character"}</h2>
            <span data-preview class="rounded-full px-3 py-1 text-sm font-bold ring-1 ring-black/10" style="background:${color}">${esc(fullName(c))}</span>
          </div>
          <p class="-mt-3 text-xs font-semibold uppercase tracking-wide opacity-50">${esc(where)}</p>

          <div class="grid sm:grid-cols-2 gap-3">
            <label class="grid gap-1"><span class="text-sm font-semibold">First name</span>
              <input name="name" required maxlength="100" value="${esc(c.name)}" class="mm-input" /></label>
            <label class="grid gap-1"><span class="text-sm font-semibold">Family name <span class="font-normal opacity-60">(surname, house, clan)</span></span>
              <input name="familyName" maxlength="80" value="${esc(c.familyName)}" list="mm-family-list-${c.id}" placeholder="Stark, Okafor, House Vey…" class="mm-input" />
              <datalist id="mm-family-list-${c.id}">${families.map((x) => `<option value="${esc(x)}"></option>`).join("")}</datalist></label>
            <label class="grid gap-1"><span class="text-sm font-semibold">Also called <span class="font-normal opacity-60">(comma separated)</span></span>
              <input name="aliases" maxlength="200" value="${esc(c.aliases.join(", "))}" placeholder="Nicknames, titles" class="mm-input" /></label>
            <label class="grid gap-1"><span class="text-sm font-semibold">Role</span>
              <input name="role" maxlength="80" value="${esc(c.role)}" placeholder="Protagonist, antagonist, mentor…" class="mm-input" /></label>
            <label class="grid gap-1"><span class="text-sm font-semibold">Status</span>
              <input name="status" maxlength="40" value="${esc(c.status)}" list="mm-status-list" placeholder="Alive, deceased…" class="mm-input" />
              <datalist id="mm-status-list">${STATUSES.map((x) => `<option value="${x}"></option>`).join("")}</datalist></label>
          </div>

          <div class="grid gap-2">
            <span class="text-sm font-semibold">Bubble color</span>
            <div class="flex flex-wrap items-center gap-2">
              ${PALETTE.map((p) => `<button type="button" data-swatch="${p}" class="mm-swatch" style="background:${p}" aria-label="Color ${p}" aria-pressed="${p === color}"></button>`).join("")}
              <label class="flex items-center gap-1 text-xs font-semibold opacity-80">Custom
                <input type="color" name="custom" value="${hexOk(c.color) ? c.color : color}" class="h-8 w-10 cursor-pointer rounded border border-black/15 bg-white" /></label>
            </div>
            <input type="hidden" name="color" value="${hexOk(c.color) ? c.color : color}" />
          </div>

          <label class="grid gap-1"><span class="text-sm font-semibold">Notes</span>
            <textarea name="notes" rows="3" maxlength="2000" placeholder="Backstory, wants, wounds, quirks…" class="mm-input">${esc(c.notes)}</textarea></label>

          <div class="grid gap-2">
            <span class="text-sm font-semibold">Family &amp; ties</span>
            ${
              others.length
                ? `<div data-rels class="grid gap-2">${c.relations.map(relRow).join("")}</div>
                   <button type="button" data-add-rel class="mm-btn mm-btn-ghost justify-self-start">+ Add a tie</button>`
                : `<p class="text-sm opacity-60">Add more characters to link them as family, friends or rivals.</p>`
            }
            ${
              mirrored.length
                ? `<p class="text-xs opacity-60">Also linked from others: ${mirrored
                    .map((r) => `${esc(fullName(others.find((o) => o.id === r.to) || {}))} (${RELATIONS[r.type].label.toLowerCase()})`)
                    .join(", ")}</p>`
                : ""
            }
          </div>

          <div class="grid gap-2">
            <span class="text-sm font-semibold">Timeline</span>
            <div data-evs class="grid gap-2">${c.events.map(eventRow).join("")}</div>
            <button type="button" data-add-ev class="mm-btn mm-btn-ghost justify-self-start">+ Add an event</button>
          </div>

          <div class="flex flex-wrap items-center gap-2 border-t border-black/10 pt-4">
            <button type="button" data-ed-del class="mm-btn mm-btn-ghost">Delete</button>
            <span class="flex-1"></span>
            <button type="button" data-ed-cancel class="mm-btn mm-btn-ghost">Cancel</button>
            <button type="submit" class="mm-btn mm-btn-dark">Save</button>
          </div>
        </form>`;

      const form = host.querySelector("form");
      const preview = form.querySelector("[data-preview]");
      const showName = () => (preview.textContent = fullName({ name: form.elements.name.value || c.name, familyName: form.elements.familyName.value }));
      const setColor = (hex) => {
        form.elements.color.value = hex;
        preview.style.background = bubbleColor({ name: c.name, color: hex });
        form.querySelectorAll("[data-swatch]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.swatch === hex)));
      };
      form.elements.custom.addEventListener("input", (e) => setColor(e.target.value));
      form.elements.name.addEventListener("input", showName);
      form.elements.familyName.addEventListener("input", showName);

      form.addEventListener("click", (e) => {
        const b = e.target.closest("button");
        if (!b) return;
        if (b.dataset.swatch) setColor(b.dataset.swatch);
        else if (b.hasAttribute("data-row-del")) b.parentElement.remove();
        else if (b.hasAttribute("data-add-rel")) form.querySelector("[data-rels]").insertAdjacentHTML("beforeend", relRow());
        else if (b.hasAttribute("data-add-ev")) {
          form.querySelector("[data-evs]").insertAdjacentHTML("beforeend", eventRow());
          form.querySelector("[data-evs] [data-ev-row]:last-child input").focus();
        } else if (b.hasAttribute("data-ed-cancel")) onDone({ cancelled: true });
        else if (b.hasAttribute("data-ed-del")) {
          if (!confirm(`Remove ${fullName(c)}${scope === "series" ? " from the whole series" : ""}?`)) return;
          removeChar(f);
          persist();
          renderCast();
          refreshHighlights();
          onDone({ deleted: true });
        }
      });

      form.addEventListener("submit", (e) => {
        e.preventDefault();
        const name = form.elements.name.value.trim().slice(0, 100);
        const familyName = form.elements.familyName.value.trim().slice(0, 80);
        if (!name) return;
        const full = fullName({ name, familyName });
        if (others.some((o) => fullName(o).toLowerCase() === full.toLowerCase())) {
          alert(`There's already a character called ${full}.`);
          return;
        }
        c.name = name;
        c.familyName = familyName;
        c.aliases = form.elements.aliases.value.split(",").map((x) => x.trim()).filter(Boolean).slice(0, 12);
        c.role = form.elements.role.value.trim();
        c.status = form.elements.status.value.trim();
        c.notes = form.elements.notes.value.trim();
        c.color = hexOk(form.elements.color.value) ? form.elements.color.value : c.color;
        const seenTies = new Set();
        c.relations = [...form.querySelectorAll("[data-rel-row]")]
          .map((row) => ({ to: row.querySelector('[name="relTo"]').value, type: row.querySelector('[name="relType"]').value }))
          .filter((r) => r.to && RELATIONS[r.type] && !seenTies.has(r.to + r.type) && seenTies.add(r.to + r.type));
        c.events = [...form.querySelectorAll("[data-ev-row]")]
          .map((row) => ({ when: row.querySelector('[name="evWhen"]').value.trim(), what: row.querySelector('[name="evWhat"]').value.trim() }))
          .filter((x) => x.when || x.what);
        persist();
        renderCast();
        refreshHighlights();
        onDone({ saved: true });
      });
      return true;
    }

    // ---------- project ----------
    function renderProject() {
      const n = current();
      if (!n) {
        state.view = "library";
        return render();
      }
      const s = seriesOf(n.id);
      const meta = [s ? `${s.title} · Book ${s.bookIds.indexOf(n.id) + 1}` : "", n.genre].filter(Boolean).join(" · ");
      $("projMeta").textContent = meta;
      $("projTitle").textContent = n.title;
      $("projLogline").textContent = n.logline || "";

      editForm.classList.toggle("hidden", !state.editing);
      if (state.editing && !editForm.contains(document.activeElement)) {
        editForm.elements.title.value = n.title;
        editForm.elements.series.innerHTML = seriesOptions(s ? s.id : "");
        editForm.elements.series.classList.toggle("hidden", !data.series.length);
        editForm.elements.genre.value = n.genre || "";
        editForm.elements.logline.value = n.logline || "";
      }
      renderCast();
      closeMenu();
      hideCard(true);
      panel.innerHTML = renderTool(n);
      refreshHighlights();
    }

    function render() {
      const isLibrary = state.view === "library";
      libraryEl.classList.toggle("hidden", !isLibrary);
      projectEl.classList.toggle("hidden", isLibrary);
      if (isLibrary) renderLibrary();
      else renderProject();
      if (opts.afterRender) opts.afterRender();
    }

    resume();

    return {
      panel, current, persist, render, esc, todayISO,
      // characters, for The Character Studio
      castOf: () => (current() ? castOf(current()) : []),
      findChar, addCharacter: (name, extra) => current() && addCharacter(current(), name, null, extra),
      removeChar, relationsOf, mentionsOf, openEditor, editInto, seriesOf, showCard, hideCard,
      bubbleColor, fullName, RELATIONS,
    };
  }

  window.NovelProjects = { mount, esc, todayISO, fullName, bubbleColor, RELATIONS };
})();
