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
      n.characters = n.characters || [];
      if (n.words && !Array.isArray(n.words.log)) n.words.log = [];
      if (!n.updatedAt) n.updatedAt = 0;
    });
    const ids = new Set(data.novels.map((n) => n.id));
    const placed = new Set();
    data.series.forEach((s) => {
      s.characters = Array.isArray(s.characters) ? s.characters : [];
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

          <div class="mt-5 border-t border-black/10 pt-4">
            <div class="flex flex-wrap items-baseline justify-between gap-2">
              <p class="text-sm font-semibold">Characters</p>
              <p class="text-xs opacity-60">Type <kbd class="rounded bg-black/5 px-1 font-bold">/</kbd> in any note to drop in a name.</p>
            </div>
            <div data-np="cast" class="mt-2 flex flex-wrap gap-2"></div>
            <form data-np="castForm" class="mt-3 flex flex-wrap gap-2">
              <input name="name" type="text" required maxlength="100" placeholder="Character name" class="mm-input flex-1 min-w-[10rem]" aria-label="Character name" />
              <select name="scope" class="mm-input w-auto" aria-label="Add to"></select>
              <button type="submit" class="mm-btn mm-btn-primary">Add</button>
            </form>
          </div>

          ${
            otherTool
              ? `<div class="mt-5 border-t border-black/10 pt-4 text-sm">
                  <a href="${otherTool.url}" class="font-semibold underline underline-offset-2">Open this novel in ${esc(otherTool.name)} →</a>
                </div>`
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
        <div class="flex items-start gap-2 rounded-2xl ${inSeries ? "bg-white ring-1 ring-black/10" : "bg-cc-bg ring-1 ring-black/5"} p-4 hover:ring-cc-text/30 transition">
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
            <section class="rounded-2xl bg-cc-bg ring-1 ring-black/10 p-4">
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

      list.innerHTML =
        seriesHtml +
        (standalone.length && data.series.length ? `<p class="mt-2 text-xs font-bold uppercase tracking-wide opacity-60">Standalone novels</p>` : "") +
        standalone.map((n) => novelCard(n)).join("");
    }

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
    // Every character the open novel can use: its own, then its series'.
    function castOf(n) {
      const s = seriesOf(n.id);
      const own = n.characters.map((c) => ({ ...c, scope: "book" }));
      const shared = s ? s.characters.map((c) => ({ ...c, scope: "series" })) : [];
      const seen = new Set();
      return own.concat(shared).filter((c) => {
        const k = c.name.trim().toLowerCase();
        if (!k || seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    }

    function addCharacter(n, name, scope) {
      name = name.trim().slice(0, 100);
      if (!name) return null;
      const existing = castOf(n).find((c) => c.name.toLowerCase() === name.toLowerCase());
      if (existing) return existing;
      const s = seriesOf(n.id);
      const c = { id: uid(), name, role: "", notes: "" };
      (scope === "series" && s ? s.characters : n.characters).push(c);
      persist();
      renderCast();
      return c;
    }

    function renderCast() {
      const n = current();
      if (!n) return;
      const s = seriesOf(n.id);
      const cast = castOf(n);
      $("cast").innerHTML = cast.length
        ? cast
            .map(
              (c) => `<span class="inline-flex items-center gap-1 rounded-full bg-cc-bg ring-1 ring-black/10 pl-3 pr-1 py-1 text-sm font-semibold">
                ${esc(c.name)}${c.scope === "series" ? `<span class="text-[0.65rem] font-bold uppercase tracking-wide opacity-50">Series</span>` : ""}
                <button type="button" class="mm-icon-btn" data-cast-del="${c.scope}:${c.id}" aria-label="Remove ${esc(c.name)}">✕</button>
              </span>`
            )
            .join("")
        : `<p class="text-sm opacity-60">No characters yet.</p>`;
      const sel = castForm.elements.scope;
      sel.innerHTML = s
        ? `<option value="book">This book</option><option value="series">Whole series</option>`
        : `<option value="book">This book</option>`;
      sel.classList.toggle("hidden", !s);
    }

    castForm.addEventListener("submit", (e) => {
      e.preventDefault();
      const n = current();
      if (!n) return;
      addCharacter(n, castForm.elements.name.value, castForm.elements.scope.value);
      castForm.elements.name.value = "";
    });

    $("cast").addEventListener("click", (e) => {
      const b = e.target.closest("[data-cast-del]");
      const n = current();
      if (!b || !n) return;
      const [scope, id] = b.dataset.castDel.split(":");
      const s = seriesOf(n.id);
      const list = scope === "series" && s ? s.characters : n.characters;
      const c = list.find((x) => x.id === id);
      if (!c || !confirm(`Remove ${c.name}${scope === "series" ? " from the whole series" : ""}?`)) return;
      list.splice(list.indexOf(c), 1);
      persist();
      renderCast();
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
      const hits = cast.filter((c) => c.name.toLowerCase().includes(q));
      // A space after "/" with nothing matching means it was just a slash.
      if (!hits.length && /\s/.test(query)) return closeMenu();

      const items = hits.map((c) => ({ type: "pick", name: c.name, scope: c.scope }));
      const exact = cast.some((c) => c.name.toLowerCase() === q);
      if (q && !exact) {
        const s = seriesOf(n.id);
        items.push({ type: "add", name: query.trim(), scope: "book", label: s ? "to this book" : "as a character" });
        if (s) items.push({ type: "add", name: query.trim(), scope: "series", label: "to the series" });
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
            ? `<button type="button" role="option" data-slash-i="${i}" class="${cls}"><span class="font-semibold">${esc(it.name)}</span>${
                it.scope === "series" ? ` <span class="text-[0.65rem] font-bold uppercase tracking-wide opacity-50">Series</span>` : ""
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
      const c = it.type === "add" ? addCharacter(n, it.name, it.scope) : { name: it.name };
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
      panel.innerHTML = renderTool(n);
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

    return { panel, current, persist, render, esc, todayISO };
  }

  window.NovelProjects = { mount, esc, todayISO };
})();
