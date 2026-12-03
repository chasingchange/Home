// Ports one client's Notion dashboard into the client portal. The coach runs
// it from that client's portal ("Import from Notion", client-portal/
// notion-import.js); the Notion token stays here. Coach only.
//
// The import runs in steps, one call each, so no call runs long:
//
//   link      Finds the client in Notion and remembers it on client_dashboard:
//             their CRM page ("Current Clients", matched by email, then name),
//             their Notion person (the "Client" property on the shared
//             Homework / Goals databases), the Chasing Change Dashboard and
//             the Cook Book on it, and their Onboarding Audit.
//             Also fills program dates (CRM "Chasing Change Dates") and
//             cardio goal / preferred cardio (Onboarding Audit) when empty.
//   homework  Notion "Assigned Homework" rows for that person →
//             client_assignments. A row that links a Master Assignment page
//             is an ASSIGNMENT (linked to assignment_library by its Notion
//             page, with the library's instructions); a plain-text row is a
//             TO-DO (kind 'todo'). Status and due date carry over.
//   goals     Notion "Client Goals" rows for that person → client_goals.
//             Sub-items become the goal's milestones; Core, Status and Quest
//             carry over; "by <date>" in the goal sets its target date. The
//             Onboarding Audit "Goal" comes in as The Quest.
//   uploads   Homework the client uploaded on past pre-call forms (already
//             imported by notion-checkins) is attached to the assignment it
//             belongs to, matched on file name / first line + due date.
//   cookbook  The Cook Book page (or database) → client_cookbooks, shown on
//             the client's Body page. Images are copied into client-uploads.
//   crm       Their row in the CRM ("Current Clients"): Chasing Change Dates
//             → program start / end (the portal works out the week and route
//             from them), Client Status → client_status, and email, time
//             zone, address, cores, weight / goal, renewal, testimonial and
//             case study → client_crm (coach only). Dates and status already
//             set in the portal are kept unless overwrite is on.
//   crm_set   The coach changed Testimonial, Case Study or Renewal on the
//             site: write it to their CRM row in Notion and to client_crm,
//             so the next "crm" import keeps it.
//   onboarding Their Onboarding Audit (the "Chasing Change Audit" form) →
//             their portal onboarding form, marked done, so they aren't asked
//             to fill it in again. A form they already filled in on the
//             portal is kept unless overwrite is on.
//   lists     The Master Grocery List, Circle of Influence, Companion Chart,
//             Home Sweet Home and Prospecting Peace databases on their
//             dashboard → client_list_items (scripts/client_core_lists.sql),
//             shown on the Body page (Grocery List) and the Life page.
//   cover     The cover photo on their Notion dashboard (or, failing that,
//             their CRM page) → the banner on their portal dashboard. The
//             image is copied into the vision-boards bucket. A banner already
//             set in the portal is kept unless overwrite is on.
//
// Every step is safe to re-run: rows are keyed on their Notion page id. By
// default a re-run leaves status / milestones the coach or client already
// changed on the site alone; pass overwrite: true to take Notion's again.
//
// Actions (POST JSON, signed-in coach required):
//   { action: "status" }                                → { configured }
//   { action: "crm_list" }                              → { clients: [{ page_id, name, email, status, portal_id, … }] }
//   { action: "create", crm_page_id, email? }           → { client_id, name, email, created } (no email sent)
//   { action: "link", client_id }                       → { link, notes }
//   { action: "homework"|"goals"|"uploads"|"cookbook"|"lists"|"cover"|"crm"|"onboarding", client_id, overwrite? }
//                                                       → { created, updated, unchanged, notes, … }
//   { action: "crm_set", client_id, field: "testimonial"|"case_study"|"renewal", value }
//                                                       → { ok, notion }
// App-level failures come back as 200 { error: "..." }.
//
// Needs scripts/notion_client_import.sql (and scripts/client_crm.sql for "crm"). Secrets: NOTION_TOKEN (shared with
// notion-assignments / notion-checkins; share the CRM, Assigned Homework,
// Client Goals and Onboarding Audit databases and the client dashboards with
// the integration). Optional overrides: NOTION_CRM_DATABASE_ID,
// NOTION_HOMEWORK_DATABASE_ID, NOTION_GOALS_DATABASE_ID.
//
// Deploy:  supabase functions deploy notion-client-import

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const NOTION_VERSION = "2022-06-28";
const UPLOAD_BUCKET = "client-uploads";
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const DEFAULT_DBS = {
  crm: "287a17b3a0bb802a9e87cbb7463477c5",      // CRM → Current Clients
  homework: "32ea17b3a0bb8083bba8d90d3099768b", // Assigned Homework
  goals: "29aa17b3a0bb80b8ab63da55b135a60e",    // Client Goals
  audit: "2dea17b3a0bb80258d18cf403ddbeee2",    // Onboarding Audit (the "Chasing Change Audit" form)
};
const CORES = ["body", "mind", "art", "soul", "career", "life"];
const CORE_BY_LETTER: Record<string, string> = { B: "body", M: "mind", A: "art", S: "soul", C: "career", L: "life" };

// deno-lint-ignore no-explicit-any
type Json = any;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
}

function normalizeId(raw: unknown): string {
  const m = String(raw ?? "").trim().replace(/-/g, "").match(/[0-9a-f]{32}/i);
  return m ? m[0].toLowerCase() : "";
}

function notionUrl(id: string): string {
  return id ? "https://www.notion.so/" + normalizeId(id) : "";
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function notion(path: string, init: { method?: string; body?: unknown } = {}): Promise<Json> {
  const token = Deno.env.get("NOTION_TOKEN") ?? "";
  for (let attempt = 0; attempt < 4; attempt++) {
    const res = await fetch("https://api.notion.com/v1" + path, {
      method: init.method ?? "GET",
      headers: { Authorization: "Bearer " + token, "Notion-Version": NOTION_VERSION, "Content-Type": "application/json" },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    if (res.status === 429) {
      const wait = Number(res.headers.get("retry-after") ?? "1");
      await sleep(Math.min(10, Math.max(1, wait)) * 1000);
      continue;
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(data?.message || `Notion request failed (${res.status})`);
      (err as Json).status = res.status;
      throw err;
    }
    return data;
  }
  throw new Error("Notion is rate-limiting requests — try again in a minute.");
}

// Every row of a database query (Notion pages through 100 at a time).
async function queryAll(dbId: string, body: Json, max = 1000): Promise<Json[]> {
  const out: Json[] = [];
  let cursor: string | undefined;
  do {
    const data = await notion(`/databases/${dbId}/query`, {
      method: "POST",
      body: { page_size: 100, ...body, ...(cursor ? { start_cursor: cursor } : {}) },
    });
    out.push(...(data.results ?? []));
    cursor = data.has_more ? data.next_cursor : undefined;
  } while (cursor && out.length < max);
  return out;
}

async function children(blockId: string, max = 500): Promise<Json[]> {
  const out: Json[] = [];
  let cursor: string | undefined;
  do {
    const data = await notion(`/blocks/${blockId}/children?page_size=100${cursor ? "&start_cursor=" + cursor : ""}`);
    out.push(...(data.results ?? []));
    cursor = data.has_more ? data.next_cursor : undefined;
  } while (cursor && out.length < max);
  return out;
}

function dbError(e: unknown, name: string): string {
  const status = (e as Json)?.status;
  if (status === 404) return `Notion can't see the "${name}" database. In Notion, open it → ••• → Connections and add your integration.`;
  if (status === 401) return "NOTION_TOKEN was rejected by Notion. Check the integration secret.";
  return (e as Error).message;
}

// ─── property readers ────────────────────────────────────────────────────

function richText(rt: Json[] | undefined): string {
  return (rt ?? []).map((t: Json) => t.plain_text ?? "").join("");
}

function prop(props: Json, ...names: string[]): Json | null {
  for (const n of names) if (props?.[n]) return props[n];
  const wanted = names.map((n) => n.trim().toLowerCase());
  for (const [key, value] of Object.entries(props ?? {})) {
    if (wanted.includes(key.trim().toLowerCase())) return value;
  }
  return null;
}

function titleProp(props: Json): Json | null {
  return Object.values(props ?? {}).find((p: Json) => p?.type === "title") ?? null;
}

function text(p: Json): string {
  if (!p) return "";
  switch (p.type) {
    case "title": return richText(p.title).trim();
    case "rich_text": return richText(p.rich_text).trim();
    case "select": return p.select?.name ?? "";
    case "status": return p.status?.name ?? "";
    case "multi_select": return (p.multi_select ?? []).map((o: Json) => o.name).join(", ");
    case "number": return p.number == null ? "" : String(p.number);
    case "url": return p.url ?? "";
    case "email": return p.email ?? "";
    case "phone_number": return p.phone_number ?? "";
    case "checkbox": return p.checkbox ? "Yes" : "";
    case "date": return p.date?.start ?? "";
    case "formula": {
      const f = p.formula ?? {};
      return f.type === "string" ? (f.string ?? "") : f.type === "number" ? (f.number == null ? "" : String(f.number))
        : f.type === "date" ? (f.date?.start ?? "") : f.type === "boolean" ? (f.boolean ? "Yes" : "") : "";
    }
    case "rollup": {
      const r = p.rollup ?? {};
      if (r.type === "number") return r.number == null ? "" : String(r.number);
      if (r.type === "date") return r.date?.start ?? "";
      if (r.type === "array") {
        const seen: string[] = [];
        for (const item of r.array ?? []) {
          for (const v of text(item).split(", ")) if (v && !seen.includes(v)) seen.push(v);
        }
        return seen.join(", ");
      }
      return "";
    }
    default: return "";
  }
}

function people(p: Json): Json[] {
  return p?.type === "people" ? (p.people ?? []) : [];
}

function relationIds(p: Json): string[] {
  return p?.type === "relation" ? (p.relation ?? []).map((r: Json) => normalizeId(r.id)).filter(Boolean) : [];
}

// ─── names ───────────────────────────────────────────────────────────────

function norm(s: string): string {
  return String(s ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .toLowerCase().replace(/[^a-z0-9' -]+/g, " ").replace(/\s+/g, " ").trim();
}

type Who = { id: string; full: string; preferred: string; email: string };

function nameMatches(who: Who, raw: string): boolean {
  const n = norm(raw);
  if (!n) return false;
  if (n === norm(who.full) || (who.preferred && n === norm(who.preferred))) return true;
  const a = norm(who.full).split(" "), b = n.split(" ");
  return a.length > 1 && b.length > 1 && a[0] === b[0] && a[a.length - 1] === b[b.length - 1];
}

function personMatches(who: Who, u: Json): boolean {
  const email = String(u?.person?.email ?? "").toLowerCase();
  if (email && who.email && email === who.email.toLowerCase()) return true;
  return nameMatches(who, u?.name ?? "");
}

// ─── dates ───────────────────────────────────────────────────────────────

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

function ymd(y: number, m: number, d: number): string {
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function lastDay(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

// "by January 1, 2027" / "by July 2027" / "by the end of 2026" / "by e.o.y. 2026" → a date.
function deadlineFrom(title: string): string | null {
  const s = String(title ?? "").toLowerCase();
  const re = /\bby\s+(?:the\s+)?(?:end\s+of\s+|e\.?o\.?y\.?\s*)?(?:([a-z]{3,9})\.?\s+(?:(\d{1,2})(?:st|nd|rd|th)?,?\s+)?)?(20\d{2})\b/g;
  let m: RegExpExecArray | null, best: string | null = null;
  while ((m = re.exec(s))) {
    const y = Number(m[3]);
    const mon = m[1] ? MONTHS[m[1].slice(0, m[1] === "sept" ? 4 : 3)] : 0;
    if (m[1] && !mon) continue;
    const date = !mon ? ymd(y, 12, 31) : m[2] ? ymd(y, mon, Math.min(Number(m[2]), lastDay(y, mon))) : ymd(y, mon, lastDay(y, mon));
    if (!best || date > best) best = date;
  }
  return best;
}

// ─── storage ─────────────────────────────────────────────────────────────

// deno-lint-ignore no-explicit-any
let admin: any = null;

function safeName(name: string): string {
  return String(name || "file").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 120) || "file";
}

function fileNameFromUrl(url: string): string {
  try {
    return decodeURIComponent(new URL(url).pathname.split("/").pop() || "") || "file";
  } catch {
    return "file";
  }
}

// Copies a Notion-hosted file (links expire after an hour) into the bucket.
async function copyFile(url: string, path: string): Promise<{ path: string; size: number } | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.length > MAX_FILE_BYTES) return null;
    const type = (res.headers.get("content-type") ?? "application/octet-stream").split(";")[0].trim();
    const up = await admin.storage.from(UPLOAD_BUCKET).upload(path, buf, { contentType: type, upsert: true });
    return up.error ? null : { path, size: buf.length };
  } catch {
    return null;
  }
}

// ─── link ────────────────────────────────────────────────────────────────

type Link = {
  crm_page_id: string; crm_url: string;
  notion_user_id: string; notion_user_name: string;
  dashboard_id: string; dashboard_url: string;
  cookbook: { type: "page" | "database"; id: string; url: string; title: string } | null;
  audit_id: string; audit_url: string;
};

async function findCrmPage(dbs: Json, who: Who): Promise<Json | null> {
  const first = norm(who.full).split(" ")[0] || norm(who.preferred);
  const tries: Json[] = [];
  if (who.email) tries.push({ property: "Email", email: { equals: who.email } }, { property: "Email", rich_text: { equals: who.email } });
  if (first) tries.push({ property: "Name", title: { contains: first } });
  for (const filter of tries) {
    let rows: Json[];
    try {
      rows = await queryAll(dbs.crm, { filter }, 200);
    } catch (e) {
      if ((e as Json)?.status === 400) continue; // property is another type — try the next filter
      throw e;
    }
    const hit = rows.find((r) => {
      const props = r.properties ?? {};
      const email = text(prop(props, "Email")).toLowerCase();
      return (who.email && email === who.email.toLowerCase()) || nameMatches(who, text(titleProp(props)));
    });
    if (hit) return hit;
  }
  return null;
}

// The client's Notion person: scan the shared Homework (then Goals) database
// for a row whose Client is them. Rows are newest first, so it's quick.
async function findNotionUser(dbs: Json, who: Who): Promise<Json | null> {
  for (const db of [dbs.homework, dbs.goals]) {
    let cursor: string | undefined, seen = 0;
    do {
      const data = await notion(`/databases/${db}/query`, {
        method: "POST",
        body: {
          page_size: 100,
          filter: { property: "Client", people: { is_not_empty: true } },
          sorts: [{ timestamp: "created_time", direction: "descending" }],
          ...(cursor ? { start_cursor: cursor } : {}),
        },
      });
      for (const row of data.results ?? []) {
        const u = people(prop(row.properties, "Client")).find((p: Json) => personMatches(who, p));
        if (u) return u;
      }
      seen += (data.results ?? []).length;
      cursor = data.has_more ? data.next_cursor : undefined;
    } while (cursor && seen < 3000);
  }
  return null;
}

function blockTitle(b: Json): string {
  if (b.type === "child_page") return b.child_page?.title ?? "";
  if (b.type === "child_database") return b.child_database?.title ?? "";
  return "";
}

// Breadth-first through a page's blocks (callouts, columns, toggles, untitled
// sub-pages) for a child page / database whose title matches.
async function findChild(rootId: string, re: RegExp, maxDepth = 3, budget = { calls: 40 }): Promise<Json | null> {
  let level = [rootId];
  for (let depth = 0; depth <= maxDepth && level.length; depth++) {
    const next: string[] = [];
    for (const id of level) {
      if (budget.calls-- <= 0) return null;
      let kids: Json[];
      try { kids = await children(id, 300); } catch { continue; }
      for (const b of kids) {
        const t = blockTitle(b);
        if ((b.type === "child_page" || b.type === "child_database") && re.test(t)) return b;
      }
      for (const b of kids) {
        if (b.type === "child_database") continue;
        if (b.has_children || b.type === "child_page") next.push(b.id);
      }
    }
    level = next;
  }
  return null;
}

async function doLink(dbs: Json, who: Who): Promise<{ link: Link; notes: string[] }> {
  const notes: string[] = [];
  const link: Link = {
    crm_page_id: "", crm_url: "", notion_user_id: "", notion_user_name: "",
    dashboard_id: "", dashboard_url: "", cookbook: null, audit_id: "", audit_url: "",
  };

  let crm: Json | null = null;
  try {
    // A client added with "create" (or linked before) is pinned to their CRM
    // page, so a name / email change in either place doesn't lose them.
    const { data: pin } = await admin.from("client_dashboard").select("notion_page_id").eq("client_id", who.id).maybeSingle();
    const pinned = normalizeId(pin?.notion_page_id);
    if (pinned) {
      try {
        const page = await notion(`/pages/${pinned}`);
        if (!page.archived && !page.in_trash) crm = page;
      } catch { /* deleted / unshared — fall back to matching */ }
    }
    if (!crm) crm = await findCrmPage(dbs, who);
  } catch (e) {
    throw new Error(dbError(e, "Current Clients"));
  }
  if (crm) {
    link.crm_page_id = normalizeId(crm.id);
    link.crm_url = crm.url ?? notionUrl(crm.id);
    link.audit_id = relationIds(prop(crm.properties, "Client | Audit", "Client Audit", "Audit"))[0] ?? "";
    link.audit_url = notionUrl(link.audit_id);
  } else {
    notes.push(`No "Current Clients" page in Notion matches ${who.full || who.email}.`);
  }

  try {
    const u = await findNotionUser(dbs, who);
    if (u) { link.notion_user_id = u.id; link.notion_user_name = u.name ?? ""; }
    else notes.push(`${who.full || "This client"} isn't set as the Client on any Notion homework or goal, so those can't be imported.`);
  } catch (e) {
    throw new Error(dbError(e, "Assigned Homework"));
  }

  if (link.crm_page_id) {
    const dash = await findChild(link.crm_page_id, /dashboard/i, 1);
    const root = dash ? dash.id : link.crm_page_id;
    if (dash) { link.dashboard_id = normalizeId(dash.id); link.dashboard_url = notionUrl(dash.id); }
    const cook = await findChild(root, /cook\s*-?\s*book|recipes?/i, 3);
    if (cook) {
      link.cookbook = {
        type: cook.type === "child_database" ? "database" : "page",
        id: normalizeId(cook.id), url: notionUrl(cook.id), title: blockTitle(cook) || "Cook Book",
      };
    } else {
      notes.push("No Cook Book found on the client's Notion dashboard.");
    }
  }
  return { link, notes };
}

// Saves the link and fills program dates / cardio from Notion when empty.
async function saveLink(clientId: string, link: Link, notes: string[]) {
  // select("*") so columns from optional migrations (program dates:
  // scripts/client_program_dates.sql) are only filled in when they exist.
  const { data: cur, error } = await admin.from("client_dashboard")
    .select("*").eq("client_id", clientId).maybeSingle();
  if (error) throw new Error(error.message);
  const { data: anyRow } = cur ? { data: cur } : await admin.from("client_dashboard").select("*").limit(1).maybeSingle();
  const has = (col: string) => !anyRow || col in anyRow;

  const patch: Json = { client_id: clientId, notion_page_id: link.crm_page_id, notion_user_id: link.notion_user_id };

  if (link.crm_page_id) {
    try {
      const page = await notion(`/pages/${link.crm_page_id}`);
      const d = prop(page.properties, "Chasing Change Dates")?.date;
      if (!has("onboard_date")) {
        if (d?.start) notes.push("Program dates skipped: run scripts/client_program_dates.sql to bring them over.");
      } else {
        if (d?.start && !cur?.onboard_date) { patch.onboard_date = String(d.start).slice(0, 10); notes.push("Program start date set from Notion."); }
        if (d?.end && !cur?.offboard_date) { patch.offboard_date = String(d.end).slice(0, 10); notes.push("Program end date set from Notion."); }
      }
    } catch { /* dates are a bonus */ }
  }
  if (link.audit_id) {
    try {
      const audit = await notion(`/pages/${link.audit_id}`);
      const goal = text(prop(audit.properties, "Cardio Goal"));
      const kind = text(prop(audit.properties, "Cardio(s)", "Cardio"));
      if (goal && has("cardio_goal") && !cur?.cardio_goal) patch.cardio_goal = goal.slice(0, 500);
      if (kind && has("preferred_cardio") && !cur?.preferred_cardio) patch.preferred_cardio = kind.slice(0, 200);
    } catch { /* cardio is a bonus */ }
  }

  const { error: upErr } = await admin.from("client_dashboard").upsert(patch, { onConflict: "client_id" });
  if (upErr) {
    if (/notion_page_id|notion_user_id/.test(upErr.message)) throw new Error("Run scripts/notion_client_import.sql in Supabase first.");
    throw new Error(upErr.message);
  }
}

async function loadLink(clientId: string, dbs: Json, who: Who): Promise<Link> {
  const { link, notes } = await doLink(dbs, who);
  if (notes.length && !link.notion_user_id && !link.crm_page_id) throw new Error(notes.join(" "));
  return link;
}

// ─── onboarding ──────────────────────────────────────────────────────────
// Their Notion Onboarding Audit (the "Chasing Change Audit" form) → their
// portal onboarding form (client_program_forms, form_key 'onboarding'), so
// clients onboarded in Notion don't have to fill it in again. Keys match
// ONBOARDING_FORM in client-portal/portal.js. Found through the CRM page's
// "Client | Audit" relation, or by Client Name in the audit database.

// [answer key, Notion property, kind]
const AUDIT_FIELDS: [string, string, "text" | "multi"][] = [
  ["emergency_contact", "Contact", "text"],
  ["ship_address", "Address", "text"],
  ["cores", "Core", "multi"],
  ["health", "Health", "text"],
  ["goal", "Goal", "text"],
  ["current_weight", "Current Weight", "text"],
  ["goal_weight", "Goal Weight", "text"],
  ["nutrition", "Nutrition", "text"],
  ["gym_type", "Gym Type", "multi"],
  ["equipment", "Equipment", "multi"],
  ["gym_days", "Gym Days", "multi"],
  ["cardio_days", "Cardio Days", "multi"],
  ["preferred_cardio", "Cardio(s)", "text"],
  ["cardio_goal", "Cardio Goal", "text"],
  ["skill_to_master", "What is one skill you have always wanted to learn/master?", "text"],
  ["passions", "Passions", "text"],
  ["art_goal", "What is your long term art goal?", "text"],
  ["religion", "Religion", "text"],
  ["employment", "Employment", "text"],
  ["pay", "Pay", "text"],
  ["problems", "Problems", "text"],
  ["life_systems", "Life Systems", "multi"],
  ["ideal_life", "Ideal Life", "text"],
  ["afraid_to_do", "What is one thing you’re afraid to do but always wanted to do?", "text"],
  ["additional_notes", "Additional Notes", "text"],
  ["stress_gauge", "Stress Gauge", "multi"],
  ["decision_fatigue", "Decision Fatigue", "multi"],
  ["timeline", "Timeline", "text"],
  ["job_search", "Job Search", "text"],
];
// Notion option spellings → the portal's.
const AUDIT_OPTION_FIX: Record<string, string> = {
  "Commerical or Local Gym": "Commercial or Local Gym",
  "Feeling Unfufilled / Not Challenged": "Feeling Unfulfilled / Not Challenged",
};

async function findAudit(dbs: Json, who: Who): Promise<Json | null> {
  const first = norm(who.full).split(" ")[0] || norm(who.preferred);
  if (!first) return null;
  const rows = await queryAll(dbs.audit, {
    filter: { property: "Client Name", title: { contains: first } },
    sorts: [{ timestamp: "created_time", direction: "descending" }],
  }, 100);
  return rows.find((r) => nameMatches(who, text(titleProp(r.properties)))) ?? null;
}

async function doOnboarding(dbs: Json, clientId: string, link: Link, who: Who, overwrite: boolean) {
  const out: Json = { created: 0, updated: 0, unchanged: 0, notes: [] as string[], audit_url: "" };
  let page: Json | null = null;
  try {
    page = link.audit_id ? await notion(`/pages/${link.audit_id}`) : await findAudit(dbs, who);
  } catch (e) {
    throw new Error(dbError(e, "Onboarding Audit"));
  }
  if (!page) {
    out.notes.push("No Onboarding Audit in Notion for this client — mark them as already onboarded on Client Info if they don't need to fill in the form.");
    return out;
  }
  out.audit_url = page.url ?? notionUrl(page.id);

  const props = page.properties ?? {};
  const answers: Json = {};
  for (const [key, name, kind] of AUDIT_FIELDS) {
    const p = prop(props, name);
    if (!p) continue;
    if (kind === "multi") {
      const vals = (p.multi_select ?? []).map((o: Json) => AUDIT_OPTION_FIX[o.name] ?? o.name).filter(Boolean);
      if (vals.length) answers[key] = vals;
    } else {
      const v = text(p);
      if (v) answers[key] = v;
    }
  }
  // Uploaded split: Notion file links expire, so note the files and where they are.
  const files = (prop(props, "Current Split")?.files ?? []).map((f: Json) => f.name).filter(Boolean);
  if (files.length) answers.current_split = `Uploaded in Notion: ${files.join(", ")} (${out.audit_url})`;

  const { data: rows, error } = await admin.from("client_program_forms")
    .select("id, answers, status, source").eq("client_id", clientId).eq("form_key", "onboarding").limit(1);
  if (error) throw new Error(/source|client_program_forms/.test(error.message) ? "Run scripts/client_onboarding_form.sql in Supabase first." : error.message);
  const cur = (rows ?? [])[0];
  const row = {
    answers, status: "reviewed", source: "notion",
    submitted_at: page.created_time ?? new Date().toISOString(), updated_at: new Date().toISOString(),
  };
  if (!cur) {
    const { error: e } = await admin.from("client_program_forms").insert({ client_id: clientId, form_key: "onboarding", program_start: null, ...row });
    if (e) throw new Error(/form_key|source/.test(e.message) ? "Run scripts/client_onboarding_form.sql in Supabase first." : e.message);
    out.created++;
    return out;
  }
  // Keep a form they filled in on the portal unless overwrite is on.
  const filledHere = cur.source === "portal" && (cur.status === "submitted" || cur.status === "reviewed");
  if (filledHere && !overwrite) {
    out.unchanged++;
    out.notes.push("They already filled in the onboarding form on the portal — kept theirs.");
    return out;
  }
  if (cur.source === "notion" && JSON.stringify(cur.answers ?? {}) === JSON.stringify(answers) && !overwrite) {
    out.unchanged++;
    return out;
  }
  const { error: e } = await admin.from("client_program_forms").update(row).eq("id", cur.id);
  if (e) throw new Error(e.message);
  out.updated++;
  return out;
}

// ─── homework ────────────────────────────────────────────────────────────

const HW_STATUS: Record<string, string> = {
  "not started": "assigned", "assigned": "assigned", "reminded": "assigned", "check in": "assigned",
  "cip": "in_progress", "review": "review", "overdue": "overdue",
  "habit": "complete", "non-negotiable": "complete", "done": "complete",
};

const HW_SECTIONS: [string, string][] = [
  ["relevance", "Relevance"], ["outcome", "Outcome"], ["instructions", "To Do"],
  ["implementation", "Implementation"], ["alternative", "Alternative"], ["examples", "Examples"],
];

// Same as clientText() in assignment-library/library.js.
function libraryText(r: Json): string {
  const has = HW_SECTIONS.some(([k]) => k !== "instructions" && String(r[k] ?? "").trim());
  if (!has) return String(r.instructions ?? "").trim();
  return HW_SECTIONS.filter(([k]) => String(r[k] ?? "").trim())
    .map(([k, label]) => label.toUpperCase() + "\n" + String(r[k]).trim()).join("\n\n");
}

// "B.6 | Progressive Overload" → { code: "B.6", title: "Progressive Overload", core: "body" }
function splitCode(raw: string): { code: string; title: string; core: string } {
  const s = String(raw ?? "").trim();
  const m = s.match(/^\[?\s*([A-Z]{1,3})\s*\.?\s*(\d{0,2})\.?\s*\]?\s*[|·:\-–—]\s*(.+)$/);
  if (!m) return { code: "", title: s, core: "" };
  const letters = m[1].toUpperCase();
  const core = letters === "ALL" ? "" : letters === "CJ" ? "career" : (CORE_BY_LETTER[letters[0]] ?? "");
  return { code: letters + (m[2] ? "." + m[2] : ""), title: m[3].trim(), core };
}

async function doHomework(dbs: Json, clientId: string, link: Link, overwrite: boolean) {
  const out: Json = { created: 0, updated: 0, unchanged: 0, assignments: 0, todos: 0, notes: [] as string[] };
  if (!link.notion_user_id) { out.notes.push("No Notion person for this client — nothing to import."); return out; }

  let rows: Json[];
  try {
    rows = await queryAll(dbs.homework, {
      filter: { property: "Client", people: { contains: link.notion_user_id } },
      sorts: [{ timestamp: "created_time", direction: "ascending" }],
    });
  } catch (e) {
    throw new Error(dbError(e, "Assigned Homework"));
  }

  // Master Assignment pages linked from the titles → library rows.
  const parsed = rows.map((page) => {
    const rt: Json[] = titleProp(page.properties)?.title ?? [];
    const mention = rt.find((t) => t.type === "mention" && t.mention?.type === "page");
    const masterId = mention ? normalizeId(mention.mention.page.id) : "";
    const rest = rt.filter((t) => t !== mention).map((t) => t.plain_text ?? "").join("").replace(/\s+/g, " ").trim();
    return { page, masterId, mentionText: mention ? String(mention.plain_text ?? "").trim() : "", rest };
  });
  const masterIds = [...new Set(parsed.map((p) => p.masterId).filter(Boolean))];
  const lib: Record<string, Json> = {};
  if (masterIds.length) {
    const { data, error } = await admin.from("assignment_library").select("*").in("notion_page_id", masterIds);
    if (error) throw new Error(error.message);
    for (const r of data ?? []) lib[r.notion_page_id] = r;
  }

  const ids = parsed.map((p) => normalizeId(p.page.id));
  const { data: existingRows, error: exErr } = await admin.from("client_assignments")
    .select("id, notion_page_id, title, status, due_date, kind, instructions, library_id").in("notion_page_id", ids);
  if (exErr) {
    if (/notion_page_id/.test(exErr.message)) throw new Error("Run scripts/notion_client_import.sql in Supabase first.");
    throw new Error(exErr.message);
  }
  const existing: Record<string, Json> = {};
  for (const r of existingRows ?? []) existing[r.notion_page_id] = r;

  const missingLib: string[] = [];
  for (const p of parsed) {
    const props = p.page.properties ?? {};
    const pageId = normalizeId(p.page.id);
    const notionStatus = text(prop(props, "Status")).toLowerCase();
    const status = HW_STATUS[notionStatus] ?? "assigned";
    const due = prop(props, "Due Date", "Due")?.date?.start?.slice(0, 10) ?? null;
    const isAssignment = !!p.masterId;
    let row: Json;

    if (isAssignment) {
      const l = lib[p.masterId];
      const split = splitCode(p.mentionText);
      const code = (l?.code || split.code || "").trim();
      const base = l?.title || split.title || p.mentionText || "Assignment";
      row = {
        kind: "assignment",
        title: (code ? code + " · " : "") + base + (p.rest ? " — " + p.rest : ""),
        instructions: l ? libraryText(l) : "",
        core_key: l?.core_key || split.core || "",
        library_id: l?.id ?? null,
      };
      if (l?.cover_url) row.cover_url = l.cover_url;
      if (!l) missingLib.push(p.mentionText || base);
      out.assignments++;
    } else {
      row = { kind: "todo", title: p.rest || "To-do", core_key: "" };
      out.todos++;
    }
    row.due_date = due;

    const cur = existing[pageId];
    if (!cur) {
      Object.assign(row, { client_id: clientId, notion_page_id: pageId, status });
      if (status === "complete" && (notionStatus === "habit" || notionStatus === "non-negotiable")) {
        row.coach_feedback = notionStatus === "habit" ? "Became a habit (in Notion)." : "Became a non-negotiable (in Notion).";
      }
      const { error } = await admin.from("client_assignments").insert(row);
      if (error) throw new Error(`${row.title}: ${error.message}`);
      out.created++;
    } else {
      // Keep what's been edited on the site unless overwriting.
      const patch: Json = {};
      if (overwrite || cur.status === "assigned") { if (cur.status !== status) patch.status = status; }
      if (overwrite || !cur.due_date) { if (due && cur.due_date !== due) patch.due_date = due; }
      if (overwrite) { if (cur.title !== row.title) patch.title = row.title; if (cur.kind !== row.kind) patch.kind = row.kind; }
      if (row.library_id && !cur.library_id) patch.library_id = row.library_id;
      if (row.instructions && (overwrite || !cur.instructions)) { if (cur.instructions !== row.instructions) patch.instructions = row.instructions; }
      if (Object.keys(patch).length) {
        const { error } = await admin.from("client_assignments").update(patch).eq("id", cur.id);
        if (error) throw new Error(`${row.title}: ${error.message}`);
        out.updated++;
      } else out.unchanged++;
    }
  }
  if (missingLib.length) {
    out.notes.push(`${missingLib.length} assignment${missingLib.length === 1 ? " isn't" : "s aren't"} in the Assignment Library yet, so ${missingLib.length === 1 ? "it came" : "they came"} in without instructions: ${missingLib.join("; ")}. Sync the library from Notion, then import again.`);
  }
  return out;
}

// ─── goals ───────────────────────────────────────────────────────────────

const GOAL_STATUS: Record<string, string> = {
  "": "not_started", "not started": "not_started", "reception": "not_started", "schedule/reminder": "not_started",
  "in progress": "in_progress", "on pause": "on_hold",
  "habit created": "achieved", "will complete": "achieved", "complete": "achieved",
};
const QUEST: Record<string, string> = { "the quest": "the_quest", "main quest": "main", "side quest": "side" };

function firstSentence(s: string, max = 140): string {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  const m = t.match(/^(.+?[.!?])(\s|$)/);
  const one = m ? m[1] : t;
  return one.length > max ? one.slice(0, max - 1).replace(/\s+\S*$/, "") + "…" : one;
}

async function doGoals(dbs: Json, clientId: string, link: Link, overwrite: boolean) {
  const out: Json = { created: 0, updated: 0, unchanged: 0, notes: [] as string[] };
  const upserts: Json[] = [];

  if (link.notion_user_id) {
    let rows: Json[];
    try {
      rows = await queryAll(dbs.goals, {
        filter: { property: "Client", people: { contains: link.notion_user_id } },
        sorts: [{ timestamp: "created_time", direction: "ascending" }],
      });
    } catch (e) {
      throw new Error(dbError(e, "Client Goals"));
    }
    const byId: Record<string, Json> = {};
    for (const r of rows) byId[normalizeId(r.id)] = r;
    const kids: Record<string, Json[]> = {};
    const tops: Json[] = [];
    for (const r of rows) {
      const parent = relationIds(prop(r.properties, "Parent item"))[0];
      if (parent && byId[parent]) (kids[parent] ??= []).push(r);
      else tops.push(r);
    }
    for (const r of tops) {
      const props = r.properties ?? {};
      const title = text(titleProp(props)) || "Untitled goal";
      const core = text(prop(props, "Core")).toLowerCase();
      upserts.push({
        notion_page_id: normalizeId(r.id),
        title,
        core_key: CORES.includes(core) ? core : "",
        status: GOAL_STATUS[text(prop(props, "Status")).toLowerCase()] ?? "not_started",
        quest: QUEST[text(prop(props, "Quest")).toLowerCase()] ?? "",
        target_date: deadlineFrom(title),
        milestones: (kids[normalizeId(r.id)] ?? []).map((k: Json) => {
          const st = GOAL_STATUS[text(prop(k.properties, "Status")).toLowerCase()] ?? "not_started";
          const label = text(titleProp(k.properties));
          const m: Json = { label, done: st === "achieved" };
          const d = deadlineFrom(label);
          if (d) m.date = d;
          return m;
        }).filter((m: Json) => m.label),
        created_by: "coach",
      });
    }
  } else {
    out.notes.push("No Notion person for this client — goals skipped.");
  }

  // The overall goal from the Onboarding Audit → The Quest. Only brought in
  // the first time, and only if no goal is The Quest yet: once the coach has
  // picked (or removed) The Quest in the portal, re-imports leave it alone.
  let hasQuest = upserts.some((u) => u.quest === "the_quest");
  if (!hasQuest) {
    const { data: q } = await admin.from("client_goals").select("id, notion_page_id")
      .eq("client_id", clientId).or("quest.eq.the_quest,notion_page_id.like.audit:*").limit(1);
    hasQuest = !!(q && q.length);
  }
  if (link.audit_id && !hasQuest) {
    try {
      const audit = await notion(`/pages/${link.audit_id}`);
      const goal = text(prop(audit.properties, "Goal"));
      if (goal) {
        upserts.push({
          notion_page_id: "audit:" + link.audit_id,
          title: firstSentence(goal),
          description: goal,
          core_key: "",
          status: "in_progress",
          quest: "the_quest",
          target_date: null,
          milestones: [],
          created_by: "client",
        });
      }
    } catch (e) {
      out.notes.push("Couldn't read the Onboarding Audit: " + (e as Error).message);
    }
  }

  if (!upserts.length) return out;
  const { data: existingRows, error: exErr } = await admin.from("client_goals")
    .select("id, notion_page_id, title, description, core_key, status, quest, target_date, milestones")
    .in("notion_page_id", upserts.map((u) => u.notion_page_id));
  if (exErr) {
    if (/notion_page_id|quest/.test(exErr.message)) throw new Error("Run scripts/notion_client_import.sql in Supabase first.");
    throw new Error(exErr.message);
  }
  const existing: Record<string, Json> = {};
  for (const r of existingRows ?? []) existing[r.notion_page_id] = r;

  for (const g of upserts) {
    const cur = existing[g.notion_page_id];
    if (!cur) {
      const { error } = await admin.from("client_goals").insert({ ...g, client_id: clientId });
      if (error) throw new Error(`${g.title}: ${error.message}`);
      out.created++;
      continue;
    }
    const patch: Json = {};
    const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
    // Quest is set in the portal too, so Notion only overrides it on overwrite.
    if (overwrite) {
      if (cur.quest !== g.quest) patch.quest = g.quest;
      for (const k of ["title", "description", "core_key", "status", "target_date", "milestones"]) {
        if (k in g && !same(cur[k], g[k])) patch[k] = g[k];
      }
    } else {
      if (!cur.core_key && g.core_key) patch.core_key = g.core_key;
      if (!cur.target_date && g.target_date) patch.target_date = g.target_date;
      if (!(cur.milestones ?? []).length && g.milestones.length) patch.milestones = g.milestones;
    }
    if (Object.keys(patch).length) {
      const { error } = await admin.from("client_goals").update(patch).eq("id", cur.id);
      if (error) throw new Error(`${g.title}: ${error.message}`);
      out.updated++;
    } else out.unchanged++;
  }
  return out;
}

// ─── uploads → assignments ───────────────────────────────────────────────

const STOP = new Set([
  "the", "a", "an", "and", "or", "of", "for", "to", "in", "on", "my", "your", "with", "at", "by", "from", "is",
  "png", "jpg", "jpeg", "heic", "gif", "pdf", "doc", "docx", "webp", "mov", "mp4", "txt", "xlsx", "csv",
  "screenshot", "screen", "shot", "img", "image", "photo", "scan", "copy", "final", "file", "upload", "homework",
  "assignment", "worksheet", "round", "v", "pm", "am",
]);
const SYNONYMS = [
  ["day", "week", "schedule", "calendar", "routine"],
  ["meal", "food", "eat", "eating", "nutrition", "recipe"],
  ["grocery", "groceries", "shopping"],
  ["restaurant", "travel", "eating out"],
  ["gym", "gyms", "fitness"],
];

function stem(w: string): string {
  return w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w;
}

function tokens(s: string, drop: Set<string>): string[] {
  return [...new Set(
    String(s ?? "").toLowerCase().replace(/\.[a-z0-9]{2,5}$/, "").split(/[^a-z0-9]+/)
      .filter((w) => w && !/^\d+$/.test(w) && !STOP.has(w) && !drop.has(w)).map(stem),
  )];
}

function overlap(a: string[], b: string[]): number {
  let score = 0;
  for (const w of a) {
    if (b.includes(w)) { score += 1; continue; }
    if (SYNONYMS.some((g) => g.map(stem).includes(w) && g.map(stem).some((x) => b.includes(x)))) score += 0.5;
  }
  return score;
}

function daysBetween(a: string, b: string): number {
  return Math.abs(new Date(a.slice(0, 10) + "T00:00:00Z").getTime() - new Date(b.slice(0, 10) + "T00:00:00Z").getTime()) / 864e5;
}

async function doUploads(clientId: string, who: Who) {
  const out: Json = { attached: 0, unmatched: [] as Json[], notes: [] as string[] };
  const [subsRes, hwRes] = await Promise.all([
    admin.from("client_pre_call_submissions")
      .select("id, submitted_at, files, text_url_upload, url_upload").eq("client_id", clientId).order("submitted_at"),
    admin.from("client_assignments")
      .select("id, title, due_date, created_at, files, client_note, submitted_at, kind").eq("client_id", clientId),
  ]);
  if (subsRes.error) throw new Error(subsRes.error.message);
  if (hwRes.error) throw new Error(hwRes.error.message);
  const assignments = (hwRes.data ?? []).filter((a: Json) => a.kind !== "todo");
  if (!assignments.length) { out.notes.push("No assignments to attach uploads to — import homework first."); return out; }

  // The client's initials ("AH - Core Planning.png") aren't a match signal.
  const parts = norm(who.full).split(" ").filter(Boolean);
  const drop = new Set<string>([...parts, parts.map((p) => p[0]).join("")].filter(Boolean));
  const hwTokens = assignments.map((a: Json) =>
    tokens(String(a.title).replace(/^[A-Z]{1,3}(\.\d{1,2})?\s*·\s*/, ""), drop));

  const changes: Record<string, Json> = {};
  const state = (a: Json) => changes[a.id] ??= {
    files: Array.isArray(a.files) ? [...a.files] : [], client_note: a.client_note ?? "", submitted_at: a.submitted_at,
  };

  for (const s of subsRes.data ?? []) {
    type Item = { kind: "file" | "text" | "url"; label: string; file?: Json; text?: string };
    const items: Item[] = [];
    for (const f of Array.isArray(s.files) ? s.files : []) items.push({ kind: "file", label: f.name ?? "", file: f });
    const txt = String(s.text_url_upload ?? "").trim();
    if (txt) {
      if (/^https?:\/\/\S+$/.test(txt)) items.push({ kind: "url", label: txt, file: { name: txt, url: txt } });
      else items.push({ kind: "text", label: txt.split("\n").find((l: string) => l.trim()) ?? "", text: txt });
    }
    const url = String(s.url_upload ?? "").trim();
    if (/^https?:\/\//.test(url)) items.push({ kind: "url", label: url, file: { name: url, url } });
    if (!items.length) continue;

    // Score each upload against each assignment due around that pre-call.
    const scored = items.map((it) => {
      const t = tokens(it.label, drop);
      const cands = assignments.map((a: Json, i: number) => {
        let sc = overlap(t, hwTokens[i]);
        const ref = a.due_date || a.created_at;
        const gap = ref ? daysBetween(s.submitted_at, ref) : 99;
        if (gap > 21) sc *= 0.4; // far from its due date: only a strong name match counts
        return { a, sc, gap };
      }).filter((c: Json) => c.sc >= 1).sort((x: Json, y: Json) => y.sc - x.sc || x.gap - y.gap);
      const margin = cands.length ? cands[0].sc - (cands[1]?.sc ?? 0) : -1;
      return { it, cands, margin };
    });
    // Most certain uploads first; each assignment takes one upload per pre-call.
    scored.sort((x, y) => y.margin - x.margin);
    const taken = new Set<string>();
    for (const { it, cands } of scored) {
      const c = cands.find((c: Json) => !taken.has(c.a.id));
      if (!c) {
        out.unmatched.push({ name: it.kind === "text" ? firstSentence(it.label, 60) : it.label, submitted_at: s.submitted_at });
        continue;
      }
      taken.add(c.a.id);
      const st = state(c.a);
      if (it.kind === "text") {
        if (!st.client_note.includes(it.text!.slice(0, 40))) {
          st.client_note = st.client_note.trim() ? st.client_note.trim() + "\n\n" + it.text : it.text!;
          out.attached++;
        }
      } else {
        const f = it.file!;
        const dup = st.files.some((x: Json) => (f.path && x.path === f.path) || (f.url && x.url === f.url));
        if (!dup) {
          st.files.push({ ...f, from_precall: s.id, uploaded_at: f.uploaded_at ?? s.submitted_at });
          out.attached++;
        }
      }
      if (!st.submitted_at || st.submitted_at > s.submitted_at) st.submitted_at = s.submitted_at;
    }
  }

  for (const [id, patch] of Object.entries(changes)) {
    const { error } = await admin.from("client_assignments").update(patch).eq("id", id);
    if (error) throw new Error(error.message);
  }
  if (out.unmatched.length) out.notes.push("Uploads that didn't match an assignment stay on their pre-call form in Check-ins.");
  return out;
}

// ─── cookbook ────────────────────────────────────────────────────────────

type Ctx = { clientId: string; budget: number; images: number };

function spans(rt: Json[] | undefined): Json[] {
  return (rt ?? []).map((t: Json) => {
    const s: Json = { text: t.plain_text ?? "" };
    if (t.annotations?.bold) s.b = true;
    if (t.annotations?.italic) s.i = true;
    const href = t.href || (t.type === "text" ? t.text?.link?.url : "");
    if (href && /^https?:\/\//i.test(href)) s.href = href;
    return s;
  }).filter((s: Json) => s.text);
}

async function fileBlock(b: Json, ctx: Ctx): Promise<Json | null> {
  const data = b[b.type] ?? {};
  const caption = spans(data.caption);
  const src = data.type === "external" ? data.external?.url : data.file?.url;
  if (!src) return null;
  if (b.type !== "image") {
    const name = caption.length ? caption.map((c: Json) => c.text).join("") : (data.name || fileNameFromUrl(src));
    if (data.type === "external") return { t: "p", rt: [{ text: name, href: src }] };
    const copied = await copyFile(src, `${ctx.clientId}/cookbook/${normalizeId(b.id)}-${safeName(data.name || fileNameFromUrl(src))}`);
    return copied ? { t: "file", path: copied.path, name } : null;
  }
  if (data.type === "external") return { t: "image", url: src, caption };
  if (ctx.images++ > 60) return null;
  const copied = await copyFile(src, `${ctx.clientId}/cookbook/${normalizeId(b.id)}-${safeName(fileNameFromUrl(src))}`);
  return copied ? { t: "image", path: copied.path, caption } : null;
}

async function convertBlocks(list: Json[], ctx: Ctx, depth: number): Promise<Json[]> {
  const out: Json[] = [];
  const kidsOf = async (b: Json) =>
    b.has_children && depth < 4 && ctx.budget-- > 0 ? await convertBlocks(await children(b.id), ctx, depth + 1) : [];

  for (const b of list) {
    const d = b[b.type] ?? {};
    switch (b.type) {
      case "paragraph": {
        const rt = spans(d.rich_text);
        if (rt.length) out.push({ t: "p", rt });
        out.push(...await kidsOf(b));
        break;
      }
      case "heading_1": case "heading_2": case "heading_3": {
        out.push({ t: "h" + b.type.slice(-1), rt: spans(d.rich_text) });
        if (d.is_toggleable) out.push(...await kidsOf(b));
        break;
      }
      case "bulleted_list_item": case "numbered_list_item": case "to_do": {
        const t = b.type === "to_do" ? "todo" : b.type === "numbered_list_item" ? "ol" : "ul";
        const item: Json = { rt: spans(d.rich_text) };
        if (t === "todo") item.done = !!d.checked;
        const sub = await kidsOf(b);
        if (sub.length) item.children = sub;
        const last = out[out.length - 1];
        if (last && last.t === t) last.items.push(item);
        else out.push({ t, items: [item] });
        break;
      }
      case "quote": case "callout": {
        const rt = spans(d.rich_text);
        const sub = await kidsOf(b);
        if (rt.length || sub.length) out.push({ t: b.type, rt, ...(sub.length ? { children: sub } : {}) });
        break;
      }
      case "toggle": {
        out.push({ t: "toggle", rt: spans(d.rich_text), children: await kidsOf(b) });
        break;
      }
      case "divider": out.push({ t: "divider" }); break;
      case "table": {
        if (ctx.budget-- <= 0) break;
        const rows = (await children(b.id)).filter((r: Json) => r.type === "table_row")
          .map((r: Json) => (r.table_row?.cells ?? []).map((c: Json[]) => spans(c)));
        if (rows.length) out.push({ t: "table", header: !!d.has_column_header, rows });
        break;
      }
      case "image": case "file": case "pdf": case "video": {
        const fb = await fileBlock(b, ctx);
        if (fb) out.push(fb);
        break;
      }
      case "bookmark": case "embed": case "link_preview": {
        const url = d.url;
        if (url) out.push({ t: "p", rt: spans(d.caption).length ? spans(d.caption).map((s: Json) => ({ ...s, href: url })) : [{ text: url, href: url }] });
        break;
      }
      case "column_list": case "column": case "synced_block": {
        out.push(...await kidsOf(b));
        break;
      }
      case "child_page": {
        // A recipe on its own page: its title as a heading, then the page.
        out.push({ t: "h3", rt: [{ text: d.title || "Untitled" }] });
        if (depth < 3 && ctx.budget-- > 0) out.push(...await convertBlocks(await children(b.id), ctx, depth + 1));
        break;
      }
      case "child_database": {
        if (depth < 3) out.push(...await databaseBlocks(normalizeId(b.id), d.title || "", ctx, depth + 1));
        break;
      }
      default: break; // link_to_page, breadcrumb, table_of_contents, equation…
    }
  }
  return out;
}

// A cookbook kept as a database: one section per row (title, its text
// properties, then the row's page).
async function databaseBlocks(dbId: string, title: string, ctx: Ctx, depth: number): Promise<Json[]> {
  const out: Json[] = [];
  let rows: Json[];
  try {
    rows = await queryAll(dbId, { sorts: [{ timestamp: "created_time", direction: "ascending" }] }, 200);
  } catch {
    return out;
  }
  if (title && depth > 1) out.push({ t: "h2", rt: [{ text: title }] });
  for (const r of rows) {
    const props = r.properties ?? {};
    out.push({ t: "h3", rt: [{ text: text(titleProp(props)) || "Untitled" }] });
    for (const [name, p] of Object.entries(props)) {
      const pp = p as Json;
      if (pp.type === "title") continue;
      if (pp.type === "files") {
        for (const f of pp.files ?? []) {
          const src = f.type === "external" ? f.external?.url : f.file?.url;
          if (!src) continue;
          if (f.type === "external") { out.push({ t: "image", url: src, caption: [] }); continue; }
          const copied = await copyFile(src, `${ctx.clientId}/cookbook/${normalizeId(r.id)}-${safeName(f.name || fileNameFromUrl(src))}`);
          if (copied) out.push({ t: "image", path: copied.path, caption: [] });
        }
        continue;
      }
      if (pp.type === "rich_text" && (pp.rich_text ?? []).length) {
        out.push({ t: "p", rt: [{ text: name + ": ", b: true }, ...spans(pp.rich_text)] });
        continue;
      }
      const v = text(pp);
      if (v) out.push({ t: "p", rt: [{ text: name + ": ", b: true }, pp.type === "url" ? { text: v, href: v } : { text: v }] });
    }
    if (ctx.budget-- > 0) {
      try { out.push(...await convertBlocks(await children(r.id), ctx, depth + 1)); } catch { /* row without a body */ }
    }
  }
  return out;
}

async function doCookbook(clientId: string, link: Link) {
  const out: Json = { created: 0, updated: 0, blocks: 0, notes: [] as string[] };
  if (!link.cookbook) { out.notes.push("No Cook Book found on the client's Notion dashboard."); return out; }
  const ctx: Ctx = { clientId, budget: 150, images: 0 };
  let blocks: Json[];
  try {
    blocks = link.cookbook.type === "database"
      ? await databaseBlocks(link.cookbook.id, link.cookbook.title, ctx, 1)
      : await convertBlocks(await children(link.cookbook.id), ctx, 1);
  } catch (e) {
    throw new Error(dbError(e, link.cookbook.title || "Cook Book"));
  }
  if (ctx.budget <= 0) out.notes.push("The Cook Book is very long — only the first part came across.");

  const { data: cur, error: exErr } = await admin.from("client_cookbooks").select("client_id").eq("client_id", clientId).maybeSingle();
  if (exErr) {
    if (/client_cookbooks/.test(exErr.message)) throw new Error("Run scripts/notion_client_import.sql in Supabase first.");
    throw new Error(exErr.message);
  }
  const { error } = await admin.from("client_cookbooks").upsert({
    client_id: clientId,
    title: link.cookbook.title || "Cook Book",
    blocks,
    notion_page_id: link.cookbook.id,
    notion_url: link.cookbook.url,
    synced_at: new Date().toISOString(),
  }, { onConflict: "client_id" });
  if (error) throw new Error(error.message);
  if (cur) out.updated++; else out.created++;
  out.blocks = blocks.length;
  if (!blocks.length) out.notes.push("The Cook Book in Notion is empty.");
  return out;
}

// ─── lists (Grocery List, Life charts) ───────────────────────────────────
// The databases every client dashboard is duplicated with → rows in
// client_list_items (scripts/client_core_lists.sql), shown on the Body page
// (Grocery List) and the Life page (Relationships / Environment /
// Experiences). Keyed on the Notion row, so a re-run updates instead of
// copying twice; rows already edited on the site are kept unless overwrite.

function multi(p: Json): string[] {
  return p?.type === "multi_select" ? (p.multi_select ?? []).map((o: Json) => o.name).filter(Boolean) : [];
}
function numberOf(p: Json): number | null {
  return p?.type === "number" && typeof p.number === "number" ? p.number : null;
}
function checked(p: Json): boolean {
  return p?.type === "checkbox" ? !!p.checkbox : false;
}
function placeText(p: Json): string {
  if (!p) return "";
  if (p.type === "place") {
    const pl = p.place ?? {};
    return String(pl.address ?? pl.name ?? "").trim();
  }
  return text(p);
}

const LISTS: { key: string; re: RegExp; name: string; map: (props: Json) => Json }[] = [
  {
    key: "grocery", re: /grocery/i, name: "Master Grocery List",
    map: (p) => ({
      name: text(titleProp(p)), category: text(prop(p, "Category")),
      cadence: text(prop(p, "Cadence")), have: checked(prop(p, "Have")),
    }),
  },
  {
    key: "circle", re: /circle\s*of\s*influence/i, name: "Circle of Influence",
    map: (p) => ({
      name: text(titleProp(p)), types: multi(prop(p, "Relationship Type")),
      tags: multi(prop(p, "Attributes & Activities", "Attributes and Activities")),
      place: placeText(prop(p, "Place")), last_hang: (text(prop(p, "Last Hang")) || "").slice(0, 10),
    }),
  },
  {
    key: "companion", re: /companion\s*chart/i, name: "Companion Chart",
    map: (p) => {
      const out: Json = { name: text(titleProp(p)) };
      for (let i = 1; i <= 5; i++) out["c" + i] = numberOf(prop(p, "Criteria " + i));
      return out;
    },
  },
  {
    key: "homes", re: /home\s*sweet\s*home/i, name: "Home Sweet Home",
    map: (p) => ({
      name: text(titleProp(p)), address: placeText(prop(p, "Address")), status: text(prop(p, "Status")),
      city: text(prop(p, "City")), cost: numberOf(prop(p, "Monthly Cost")), beds: numberOf(prop(p, "Beds")),
      baths: numberOf(prop(p, "Baths")), commute: numberOf(prop(p, "Commute (min)", "Commute")),
      move_in: (text(prop(p, "Move-in Date", "Move in Date")) || "").slice(0, 10), link: text(prop(p, "Link")),
      dealbreaker: checked(prop(p, "Dealbreakers", "Dealbreaker")), notes: text(prop(p, "Notes")),
      r1: checked(prop(p, "Requirement 1")), r2: checked(prop(p, "Requirement 2")), r3: checked(prop(p, "Requirement 3")),
    }),
  },
  {
    key: "peace", re: /prospecting\s*peace/i, name: "Prospecting Peace",
    map: (p) => ({ name: text(titleProp(p)), type: text(prop(p, "Type")), who: multi(prop(p, "Who")) }),
  },
];

// Every database anywhere on the dashboard (callouts, columns, untitled
// sub-pages, the Relationships / Environment / Experiences pages).
async function dashboardDatabases(rootId: string, maxDepth = 3, budget = { calls: 120 }): Promise<Json[]> {
  const found: Json[] = [];
  let level = [rootId];
  for (let depth = 0; depth <= maxDepth && level.length; depth++) {
    const next: string[] = [];
    for (const id of level) {
      if (budget.calls-- <= 0) return found;
      let kids: Json[];
      try { kids = await children(id, 300); } catch { continue; }
      for (const b of kids) {
        if (b.type === "child_database") { found.push(b); continue; }
        // Cook Books can be huge and never hold these lists.
        if (b.type === "child_page" && /cook\s*-?\s*book|recipes?/i.test(blockTitle(b))) continue;
        if (b.has_children || b.type === "child_page") next.push(b.id);
      }
    }
    level = next;
  }
  return found;
}

async function doLists(clientId: string, link: Link, overwrite: boolean) {
  const out: Json = { lists: {} as Json, created: 0, updated: 0, unchanged: 0, notes: [] as string[] };
  const root = link.dashboard_id || link.crm_page_id;
  if (!root) { out.notes.push("No Notion dashboard found for this client."); return out; }
  const dbs = await dashboardDatabases(root);

  for (const def of LISTS) {
    const db = dbs.find((b) => def.re.test(blockTitle(b)));
    if (!db) { out.lists[def.key] = null; continue; }
    let rows: Json[];
    try {
      rows = await queryAll(normalizeId(db.id), { sorts: [{ timestamp: "created_time", direction: "ascending" }] }, 1000);
    } catch (e) {
      out.notes.push(dbError(e, def.name));
      out.lists[def.key] = null;
      continue;
    }
    const { data: existing, error: exErr } = await admin.from("client_list_items")
      .select("id, notion_page_id, created_at, updated_at").eq("client_id", clientId).eq("list_key", def.key);
    if (exErr) {
      if (/client_list_items/.test(exErr.message)) throw new Error("Run scripts/client_core_lists.sql in Supabase first.");
      throw new Error(exErr.message);
    }
    const byNotion = new Map((existing ?? []).filter((r: Json) => r.notion_page_id).map((r: Json) => [r.notion_page_id, r]));
    let count = 0;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const data = def.map(r.properties ?? {});
      if (!String(data.name ?? "").trim()) continue; // blank template rows
      count++;
      const pid = normalizeId(r.id);
      const cur = byNotion.get(pid) as Json | undefined;
      if (cur) {
        // Edited on the site since it came in? Keep it, unless overwrite.
        const edited = new Date(cur.updated_at).getTime() - new Date(cur.created_at).getTime() > 2000;
        if (edited && !overwrite) { out.unchanged++; continue; }
        const { error } = await admin.from("client_list_items").update({ data }).eq("id", cur.id);
        if (error) throw new Error(error.message);
        out.updated++;
      } else {
        const { error } = await admin.from("client_list_items").insert({
          client_id: clientId, list_key: def.key, data, position: i + 1, notion_page_id: pid,
        });
        if (error) throw new Error(error.message);
        out.created++;
      }
    }
    out.lists[def.key] = count;
  }
  return out;
}

// ─── handler ─────────────────────────────────────────────────────────────

// ─── cover ───────────────────────────────────────────────────────────────

const VISION_BUCKET = "vision-boards";
const VISION_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
const VISION_MAX_BYTES = 50 * 1024 * 1024;

const VISION_MIN_WIDTH = 1920; // px, same floor as uploads in the portal

function coverUrl(page: Json): string {
  const c = page?.cover;
  if (!c) return "";
  let u = String(c.type === "external" ? c.external?.url ?? "" : c.file?.url ?? "");
  // Notion's built-in covers can come back as a path on notion.so.
  if (u.startsWith("/")) u = "https://www.notion.so" + u;
  // Unsplash covers can carry a small size; ask for a full-width one.
  try {
    const url = new URL(u);
    if (url.hostname === "images.unsplash.com") {
      for (const k of ["w", "h", "fit", "crop"]) url.searchParams.delete(k);
      url.searchParams.set("w", "3200");
      u = url.toString();
    }
  } catch { /* leave it as is */ }
  return u;
}

// Pixel width of a PNG, JPEG, GIF or WebP from its header; 0 if unknown.
function imageWidth(b: Uint8Array): number {
  const u16be = (i: number) => (b[i] << 8) | b[i + 1];
  const u16le = (i: number) => b[i] | (b[i + 1] << 8);
  if (b[0] === 0x89 && b[1] === 0x50) return (b[16] << 24 | b[17] << 16 | b[18] << 8 | b[19]) >>> 0; // PNG
  if (b[0] === 0x47 && b[1] === 0x49) return u16le(6); // GIF
  if (b[0] === 0x52 && b[8] === 0x57) { // WebP
    const kind = String.fromCharCode(b[12], b[13], b[14], b[15]);
    if (kind === "VP8 ") return u16le(26) & 0x3fff;
    if (kind === "VP8L") return 1 + (((b[22] & 0x3f) << 8) | b[21]);
    if (kind === "VP8X") return 1 + (b[24] | (b[25] << 8) | (b[26] << 16));
    return 0;
  }
  if (b[0] === 0xff && b[1] === 0xd8) { // JPEG: find the start-of-frame marker
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1];
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return u16be(i + 7);
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
      i += 2 + u16be(i + 2);
    }
  }
  return 0;
}

async function doCover(clientId: string, link: Link, overwrite: boolean) {
  const out: Json = { created: 0, updated: 0, unchanged: 0, notes: [] as string[] };
  const { data: cur, error } = await admin.from("client_dashboard")
    .select("vision_board_url").eq("client_id", clientId).maybeSingle();
  if (error) {
    if (/vision_board_url/.test(error.message)) throw new Error("Run scripts/client_vision_board.sql in Supabase first.");
    throw new Error(error.message);
  }
  if (cur?.vision_board_url && !overwrite) {
    out.unchanged = 1;
    out.notes.push("They already have a dashboard banner — tick “Replace…” to swap it for the Notion cover.");
    return out;
  }

  let src = "", from = "";
  for (const [id, label] of [[link.dashboard_id, "dashboard"], [link.crm_page_id, "CRM page"]]) {
    if (!id) continue;
    try { src = coverUrl(await notion(`/pages/${id}`)); } catch { /* try the next page */ }
    if (src) { from = label; break; }
  }
  if (!src) { out.notes.push("No cover photo on their Notion dashboard."); return out; }

  let buf: Uint8Array, type: string;
  try {
    const res = await fetch(src);
    if (!res.ok) throw new Error(String(res.status));
    buf = new Uint8Array(await res.arrayBuffer());
    type = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  } catch {
    out.notes.push("Couldn't download the Notion cover photo.");
    return out;
  }
  if (type === "image/jpg") type = "image/jpeg";
  if (!VISION_TYPES.includes(type)) { out.notes.push(`The Notion cover is a ${type || "non-image"} file, which the banner can't show.`); return out; }
  if (buf.length > VISION_MAX_BYTES) { out.notes.push("The Notion cover photo is over 50MB, too large for the banner."); return out; }
  // The banner spans the full screen width; a narrower photo would be blown up
  // and look soft or pixelated, so leave the banner as it is instead.
  const w = imageWidth(buf);
  if (w && w < VISION_MIN_WIDTH) {
    out.notes.push(`The Notion cover is only ${w}px wide, too small to stay sharp across the banner (it needs ${VISION_MIN_WIDTH}px). Upload a larger version in the portal.`);
    return out;
  }

  const path = `${clientId}/vision-board`;
  const up = await admin.storage.from(VISION_BUCKET).upload(path, buf, { contentType: type, upsert: true });
  if (up.error) throw new Error("Saving the cover failed: " + up.error.message);
  const pub = admin.storage.from(VISION_BUCKET).getPublicUrl(path).data.publicUrl;
  const url = `${pub}?t=${Date.now()}#pos=50,50`;
  const { error: upErr } = await admin.from("client_dashboard")
    .upsert({ client_id: clientId, vision_board_url: url }, { onConflict: "client_id" });
  if (upErr) throw new Error(upErr.message);
  if (cur?.vision_board_url) out.updated = 1; else out.created = 1;
  if (from !== "dashboard") out.notes.push(`Used the cover from their ${from}.`);
  return out;
}

// ─── CRM row ─────────────────────────────────────────────────────────────

// Notion "Client Status" → the portal's list (scripts/client_status.sql).
const CLIENT_STATUS: Record<string, string> = {
  "onboarding": "Onboarding", "core client": "Core Client", "college client": "College Client",
  "paused": "Paused", "off boarded": "Graduated", "offboarded": "Graduated", "graduated": "Graduated",
  "terminated": "Terminated",
};

function dayDiff(a: string, b: string): number {
  return Math.round((Date.UTC(+b.slice(0, 4), +b.slice(5, 7) - 1, +b.slice(8, 10)) - Date.UTC(+a.slice(0, 4), +a.slice(5, 7) - 1, +a.slice(8, 10))) / 86400000);
}

function addDays(day: string, n: number): string {
  const d = new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10) + n));
  return d.toISOString().slice(0, 10);
}

function addMonths(day: string, n: number): string {
  const d = new Date(Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1 + n, +day.slice(8, 10)));
  return d.toISOString().slice(0, 10);
}

// Same as timelinePatch() in client-portal/portal.js: route / week snapshot
// stored next to the dates (the portal recomputes them on load).
function timeline(on: string, off: string): Json {
  const out: Json = { onboard_date: on || null, offboard_date: off || null };
  if (!on || !off || off <= on) return out;
  const total = Math.max(1, Math.ceil(dayDiff(on, off) / 7));
  const elapsed = dayDiff(on, new Date().toISOString().slice(0, 10));
  out.week_total = total;
  out.week_now = elapsed < 0 ? 0 : Math.min(total, Math.floor(elapsed / 7) + 1);
  // routeForProgram(): the end date less a week, against 12 weeks / 6 months.
  const end = addDays(off, -7);
  out.route = end <= addDays(on, 84) ? "The 5K" : end <= addMonths(on, 6) ? "The 10K" : "The Marathon";
  return out;
}

function num(s: string): number | null {
  const n = parseFloat(String(s).replace(/[^0-9.\-]/g, ""));
  return Number.isFinite(n) ? n : null;
}

async function doCrm(clientId: string, link: Link, who: Who, overwrite: boolean) {
  const out: Json = { created: 0, updated: 0, unchanged: 0, notes: [] as string[], fields: {} as Json };
  if (!link.crm_page_id) { out.notes.push(`No "Current Clients" page in Notion for ${who.full || who.email}.`); return out; }
  const page = await notion(`/pages/${link.crm_page_id}`);
  const p = page.properties ?? {};
  const changed: string[] = [];

  // Program dates → client_dashboard (week + route follow from them).
  const d = prop(p, "Chasing Change Dates")?.date;
  const on = d?.start ? String(d.start).slice(0, 10) : "";
  const off = d?.end ? String(d.end).slice(0, 10) : "";
  const { data: dash, error: dErr } = await admin.from("client_dashboard")
    .select("onboard_date, offboard_date").eq("client_id", clientId).maybeSingle();
  if (dErr) throw new Error(/onboard_date/.test(dErr.message) ? "Run scripts/client_program_dates.sql in Supabase first." : dErr.message);
  const newOn = on && (overwrite || !dash?.onboard_date) ? on : (dash?.onboard_date ?? "");
  const newOff = off && (overwrite || !dash?.offboard_date) ? off : (dash?.offboard_date ?? "");
  if (newOn !== (dash?.onboard_date ?? "") || newOff !== (dash?.offboard_date ?? "")) {
    const { error } = await admin.from("client_dashboard").upsert({ client_id: clientId, ...timeline(newOn, newOff) }, { onConflict: "client_id" });
    if (error) throw new Error(error.message);
    changed.push("program dates");
  } else if ((on && on !== dash?.onboard_date) || (off && off !== dash?.offboard_date)) {
    out.notes.push("Kept the program dates already set in the portal (tick “Replace…” to take Notion’s).");
  }
  out.fields.start = newOn; out.fields.end = newOff;

  // Client Status → client_status.
  const rawStatus = text(prop(p, "Client Status"));
  const status = CLIENT_STATUS[rawStatus.toLowerCase()] ?? "";
  if (rawStatus && !status) out.notes.push(`Notion status “${rawStatus}” has no match in the portal, so it wasn't copied.`);
  if (status) {
    const { data: cur, error } = await admin.from("client_status").select("status").eq("client_id", clientId).maybeSingle();
    if (error) out.notes.push("Status not copied: run scripts/client_status.sql in Supabase.");
    else if (cur?.status !== status && (overwrite || !cur?.status)) {
      const { error: e2 } = await admin.from("client_status")
        .upsert({ client_id: clientId, status, updated_at: new Date().toISOString() }, { onConflict: "client_id" });
      if (e2) throw new Error(e2.message);
      changed.push("status");
    } else if (cur?.status && cur.status !== status) {
      out.notes.push(`Kept the portal status “${cur.status}” (Notion says “${rawStatus}”).`);
    }
  }
  out.fields.status = status || rawStatus;

  // The rest → client_crm.
  const row: Json = {
    client_id: clientId,
    email: text(prop(p, "Email")).slice(0, 320),
    time_zone: text(prop(p, "Time Zone")).slice(0, 120),
    address: text(prop(p, "Address")).slice(0, 500),
    cores: text(prop(p, "Core(s)", "Cores")).slice(0, 200),
    weight: num(text(prop(p, "Weight"))),
    goal_weight: num(text(prop(p, "Goal"))),
    notion_status: rawStatus.slice(0, 80),
    renewal: text(prop(p, "Renewal")).slice(0, 80),
    testimonial: text(prop(p, "Testimonial")).slice(0, 80),
    case_study: text(prop(p, "Case Study")).slice(0, 80),
    notion_url: link.crm_url || notionUrl(link.crm_page_id),
  };
  const { data: prev, error: cErr } = await admin.from("client_crm").select("*").eq("client_id", clientId).maybeSingle();
  if (cErr) throw new Error(/client_crm/.test(cErr.message) ? "Run scripts/client_crm.sql in Supabase first." : cErr.message);
  // Fields the coach edited on the Client Info tab keep the portal's value,
  // unless overwrite is on (then Notion's wins and the marks are cleared).
  const edited: string[] = Array.isArray(prev?.edited_fields) ? prev.edited_fields : [];
  const kept = overwrite ? [] : edited.filter((k) => k in row && String(prev?.[k] ?? "") !== String(row[k] ?? ""));
  for (const k of kept) row[k] = prev[k];
  if (kept.length) out.notes.push(`Kept the ${kept.join(", ").replace(/_/g, " ")} set in the portal (tick “Replace…” to take Notion’s).`);
  if (overwrite && edited.length) row.edited_fields = [];
  const same = prev && Object.keys(row).every((k) => String(prev[k] ?? "") === String(row[k] ?? ""));
  if (!same) {
    const now = new Date().toISOString();
    const { error } = await admin.from("client_crm").upsert({ ...row, synced_at: now, updated_at: now }, { onConflict: "client_id" });
    if (error) throw new Error(error.message);
    changed.push("details");
  }
  if (row.email && who.email && row.email.toLowerCase() !== who.email.toLowerCase()) {
    out.notes.push(`Notion email ${row.email} differs from their portal login (${who.email}); the login is unchanged.`);
  }
  Object.assign(out.fields, { email: row.email, time_zone: row.time_zone, weeks: out.fields.start && out.fields.end ? timeline(newOn, newOff).week_total ?? null : null });

  if (!changed.length) out.unchanged = 1;
  else if (!prev && !dash) out.created = 1;
  else out.updated = 1;
  out.changed = changed;
  return out;
}

// Notion property and type for each field the coach can set from the site.
// Values must be one of the options already in Notion (or "" to clear).
const CRM_SETTABLE: Record<string, { prop: string; kind: "status" | "select"; options: string[] }> = {
  testimonial: { prop: "Testimonial", kind: "status", options: ["Not started", "Asked", "Recontacted", "NA", "Done"] },
  case_study: { prop: "Case Study", kind: "status", options: ["Potential", "Not started", "In progress", "NA", "Done"] },
  renewal: { prop: "Renewal", kind: "select", options: ["Contacted", "Considering", "1st Renewal", "Declined", "NA"] },
};

async function doCrmSet(clientId: string, dbs: Json, who: Who, field: string, value: string) {
  const def = CRM_SETTABLE[field];
  if (!def) throw new Error("That field can't be set from the portal.");
  if (value && !def.options.includes(value)) throw new Error(`“${value}” isn't a ${def.prop} option in Notion.`);
  if (def.kind === "status" && !value) throw new Error(`${def.prop} can't be blank.`);

  // The CRM page id from the last import, else look it up again.
  const { data: prev } = await admin.from("client_crm").select("notion_url").eq("client_id", clientId).maybeSingle();
  const m = String(prev?.notion_url ?? "").replace(/-/g, "").match(/([0-9a-f]{32})(?:\?|$)/i);
  let pageId = m ? normalizeId(m[1]) : "";
  if (!pageId) pageId = (await loadLink(clientId, dbs, who)).crm_page_id;

  let notionOk = false;
  if (pageId) {
    const val = value ? { name: value } : null;
    await notion(`/pages/${pageId}`, { method: "PATCH", body: { properties: { [def.prop]: { [def.kind]: val } } } });
    notionOk = true;
  }
  const now = new Date().toISOString();
  const { error } = await admin.from("client_crm")
    .upsert({ client_id: clientId, [field]: value, updated_at: now }, { onConflict: "client_id" });
  if (error) throw new Error(/client_crm/.test(error.message) ? "Run scripts/client_crm.sql in Supabase first." : error.message);
  return { ok: true, notion: notionOk };
}

// ─── new client from Notion ──────────────────────────────────────────────
// "Import from Notion" on the roster can bring in someone who isn't on the
// portal yet: crm_list shows every Current Clients row (and who's already on
// the portal), create makes their portal account from one row — no email is
// sent; the coach invites them when ready — and the usual steps follow.

async function portalClients(): Promise<Json[]> {
  const { data: profs, error } = await admin.from("profiles").select("id, full_name, preferred_name, email, role");
  if (error) throw new Error(error.message);
  const { data: dash } = await admin.from("client_dashboard").select("client_id, notion_page_id");
  const pinned: Record<string, string> = {};
  (dash ?? []).forEach((d: Json) => { if (d.notion_page_id) pinned[d.client_id] = normalizeId(d.notion_page_id); });
  return (profs ?? []).filter((p: Json) => p.role !== "coach").map((p: Json) => ({ ...p, notion_page_id: pinned[p.id] ?? "" }));
}

function crmRow(page: Json) {
  const p = page.properties ?? {};
  const raw = text(prop(p, "Client Status"));
  const d = prop(p, "Chasing Change Dates")?.date;
  return {
    page_id: normalizeId(page.id),
    url: page.url ?? notionUrl(page.id),
    name: text(titleProp(p)),
    email: text(prop(p, "Email")).trim().toLowerCase(),
    notion_status: raw,
    status: CLIENT_STATUS[raw.toLowerCase()] ?? "",
    start: d?.start ? String(d.start).slice(0, 10) : "",
    end: d?.end ? String(d.end).slice(0, 10) : "",
  };
}

function matchPortal(row: ReturnType<typeof crmRow>, portal: Json[]): Json | null {
  return portal.find((c) => c.notion_page_id === row.page_id)
    ?? portal.find((c) => row.email && String(c.email ?? "").toLowerCase() === row.email)
    ?? portal.find((c) => nameMatches({ id: c.id, full: c.full_name ?? "", preferred: c.preferred_name ?? "", email: c.email ?? "" }, row.name))
    ?? null;
}

async function doCrmList(dbs: Json) {
  let pages: Json[];
  try {
    pages = await queryAll(dbs.crm, {}, 1000);
  } catch (e) {
    throw new Error(dbError(e, "Current Clients"));
  }
  const portal = await portalClients();
  const clients = pages.filter((pg) => !pg.archived && !pg.in_trash).map((pg) => {
    const row = crmRow(pg);
    const hit = matchPortal(row, portal);
    return { ...row, portal_id: hit?.id ?? null };
  }).filter((r) => r.name);
  clients.sort((a, b) => a.name.localeCompare(b.name));
  return { clients };
}

async function doCreate(dbs: Json, pageId: string, emailIn: string) {
  if (!pageId) throw new Error("Pick someone from Notion.");
  let page: Json;
  try {
    page = await notion(`/pages/${pageId}`);
  } catch (e) {
    throw new Error(dbError(e, "Current Clients"));
  }
  const row = crmRow(page);
  const email = (emailIn || row.email).trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { needs_email: true, name: row.name, error: `${row.name || "This client"} has no email in Notion. Add one to bring them over.` };
  }

  // Already on the portal (same Notion page, email or name)? Use them.
  const portal = await portalClients();
  const hit = portal.find((c) => String(c.email ?? "").toLowerCase() === email) ?? matchPortal(row, portal);
  let clientId: string = hit?.id ?? "";
  let created = false;
  if (!clientId) {
    // Account only — no email goes out, and no password is set. The address
    // is created CONFIRMED: Supabase treats an unconfirmed account as a
    // half-finished signup, so "Email me a sign-in link" fails for it ("No
    // account found…" when sign-ups are off) or sends a "Confirm your signup"
    // email instead. Confirmed, every way in works: the sign-in link, Forgot
    // password, and the coach's invite (invite-client sends a "set your
    // password" email for a confirmed address). has_password stays false,
    // so the portal opens on Set Password the first time they sign in.
    const { data, error } = await admin.auth.admin.createUser({
      email, email_confirm: true, user_metadata: row.name ? { full_name: row.name } : undefined,
    });
    if (error) throw new Error(/already|registered|exists/i.test(error.message)
      ? `${email} already has a login but no portal profile — run scripts/client_profiles_autocreate.sql, then try again.`
      : error.message);
    clientId = data.user!.id;
    created = true;
  }

  const prof: Json = { id: clientId, email };
  if (created && row.name) prof.full_name = row.name;
  const { error: pErr } = await admin.from("profiles").upsert(prof, { onConflict: "id" });
  if (pErr) throw new Error(pErr.message);
  // Pin them to this CRM page so every step finds the right person.
  const { error: dErr } = await admin.from("client_dashboard")
    .upsert({ client_id: clientId, notion_page_id: row.page_id }, { onConflict: "client_id" });
  if (dErr) throw new Error(/notion_page_id/.test(dErr.message) ? "Run scripts/notion_client_import.sql in Supabase first." : dErr.message);
  if (created) {
    await admin.from("client_status").upsert(
      { client_id: clientId, status: row.status || "Onboarding", updated_at: new Date().toISOString() },
      { onConflict: "client_id" },
    );
  }
  return { client_id: clientId, name: hit ? (hit.preferred_name || hit.full_name || row.name) : row.name, email, created };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });

  const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data: userData } = await admin.auth.getUser(jwt);
  const user = userData?.user;
  if (!user) return json({ error: "not_signed_in" }, 401);
  const { data: isCoach } = await admin.rpc("is_coach", { uid: user.id });
  if (!isCoach) return json({ error: "Only the coach can import from Notion." }, 403);

  const body = await req.json().catch(() => ({}));
  const action = String(body.action ?? "");
  const configured = !!Deno.env.get("NOTION_TOKEN");
  if (action === "status") return json({ configured });
  if (!configured) return json({ error: "NOTION_TOKEN is not set. Run: supabase secrets set NOTION_TOKEN=secret_…" });

  const dbs = {
    crm: normalizeId(Deno.env.get("NOTION_CRM_DATABASE_ID")) || DEFAULT_DBS.crm,
    homework: normalizeId(Deno.env.get("NOTION_HOMEWORK_DATABASE_ID")) || DEFAULT_DBS.homework,
    goals: normalizeId(Deno.env.get("NOTION_GOALS_DATABASE_ID")) || DEFAULT_DBS.goals,
    audit: normalizeId(Deno.env.get("NOTION_AUDIT_DATABASE_ID")) || DEFAULT_DBS.audit,
  };

  try {
    if (action === "crm_list") return json(await doCrmList(dbs));
    if (action === "create") return json(await doCreate(dbs, normalizeId(body.crm_page_id), String(body.email ?? "")));
  } catch (e) {
    return json({ error: (e as Error).message });
  }

  const clientId = String(body.client_id ?? "");
  if (!/^[0-9a-f-]{36}$/i.test(clientId)) return json({ error: "client_id is required." });
  const { data: prof, error: pErr } = await admin.from("profiles")
    .select("id, full_name, preferred_name, email, role").eq("id", clientId).maybeSingle();
  if (pErr) return json({ error: pErr.message });
  if (!prof || prof.role === "coach") return json({ error: "That client wasn't found." });
  const who: Who = { id: prof.id, full: prof.full_name ?? "", preferred: prof.preferred_name ?? "", email: prof.email ?? "" };
  const overwrite = body.overwrite === true;

  try {
    if (action === "link") {
      const { link, notes } = await doLink(dbs, who);
      await saveLink(clientId, link, notes);
      return json({ link, notes });
    }
    if (action === "crm_set") return json(await doCrmSet(clientId, dbs, who, String(body.field ?? ""), String(body.value ?? "").trim()));
    // Later steps reuse the link the UI got from "link" (it round-trips),
    // and look it up again when called on their own.
    const link: Link = body.link && typeof body.link === "object" ? body.link : await loadLink(clientId, dbs, who);
    if (action === "homework") return json(await doHomework(dbs, clientId, link, overwrite));
    if (action === "goals") return json(await doGoals(dbs, clientId, link, overwrite));
    if (action === "uploads") return json(await doUploads(clientId, who));
    if (action === "cookbook") return json(await doCookbook(clientId, link));
    if (action === "lists") return json(await doLists(clientId, link, overwrite));
    if (action === "cover") return json(await doCover(clientId, link, overwrite));
    if (action === "crm") return json(await doCrm(clientId, link, who, overwrite));
    if (action === "onboarding") return json(await doOnboarding(dbs, clientId, link, who, overwrite));
    return json({ error: "Unknown action." });
  } catch (e) {
    return json({ error: (e as Error).message });
  }
});
