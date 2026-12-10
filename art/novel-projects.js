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
      const s = { id: uid(), title, description: String(fd.get("description") || "").trim(), createdAt: todayISO(), bookIds: [] };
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
