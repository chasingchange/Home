// Coach-only "Save for" picker for site tools (Race Planner, Macro Calculator).
// Lists the coach's clients so a plan or set of targets can be saved straight
// to a client's Body page without opening the tool from that client's portal.
//
//   CCClientPicker.mount(sb, {
//     el:       container element (shown once the list loads),
//     selected: client id to start on, or "" for the coach's own,
//     onChange: (id, name) => { ... }   // id "" = the coach's own
//   }) → Promise<{ name(id) }>
(function () {
  const PAST = ["Graduated", "Terminated"];
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  async function loadClients(sb) {
    const [profs, stat] = await Promise.all([
      sb.from("profiles").select("id, full_name, preferred_name, email, role"),
      sb.from("client_status").select("client_id, status"),
    ]);
    const statusBy = {};
    ((stat && stat.data) || []).forEach((r) => { statusBy[r.client_id] = r.status || ""; });
    return ((profs && profs.data) || [])
      .filter((p) => p.role !== "coach")
      .map((p) => ({ id: p.id, name: p.preferred_name || p.full_name || p.email || "Client", status: statusBy[p.id] || "" }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  window.CCClientPicker = {
    async mount(sb, opts) {
      const el = opts.el;
      const clients = await loadClients(sb).catch(() => []);
      const byId = {};
      clients.forEach((c) => { byId[c.id] = c; });
      const current = clients.filter((c) => !PAST.includes(c.status));
      const past = clients.filter((c) => PAST.includes(c.status));
      const opt = (c) => `<option value="${esc(c.id)}">${esc(c.name)}${c.status && c.status !== "Core Client" ? " · " + esc(c.status) : ""}</option>`;
      el.innerHTML =
        `<label class="cc-picker"><span class="cc-picker-label">Saving for</span>` +
        `<select class="cc-picker-select"><option value="">Me (my own)</option>` +
        (current.length ? `<optgroup label="Clients">${current.map(opt).join("")}</optgroup>` : "") +
        (past.length ? `<optgroup label="Past clients">${past.map(opt).join("")}</optgroup>` : "") +
        `</select></label>`;
      const sel = el.querySelector("select");
      if (opts.selected && !byId[opts.selected]) {
        // A client id from the URL that isn't in the list (e.g. RLS hid it): keep it selectable.
        sel.insertAdjacentHTML("beforeend", `<option value="${esc(opts.selected)}">This client</option>`);
      }
      sel.value = opts.selected || "";
      el.hidden = false;
      sel.addEventListener("change", () => {
        const id = sel.value;
        // Keep the URL in step so a refresh or a shared link lands on the same client.
        const u = new URL(location.href);
        if (id) u.searchParams.set("client", id); else u.searchParams.delete("client");
        history.replaceState(null, "", u);
        if (typeof opts.onChange === "function") opts.onChange(id, id ? (byId[id] ? byId[id].name : "this client") : "");
      });
      return { name: (id) => (byId[id] ? byId[id].name : "") };
    },
  };

  // Styles live here so each tool only needs the <script> and a container.
  const css = document.createElement("style");
  css.textContent =
    ".cc-picker{display:block;margin:0 0 14px;}" +
    ".cc-picker-label{display:block;margin:0 0 6px;font-size:11px;font-weight:800;letter-spacing:.14em;text-transform:uppercase;color:rgba(7,31,53,.5);}" +
    ".cc-picker-select{width:100%;box-sizing:border-box;height:46px;padding:0 14px;border-radius:14px;border:1px solid rgba(7,31,53,.16);background:#fff;color:#071f35;font:inherit;font-size:15px;font-weight:700;}" +
    "@media print{.cc-picker{display:none!important;}}";
  document.head.appendChild(css);
})();
