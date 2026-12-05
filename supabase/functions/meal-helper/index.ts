// The meal helper on the Body page's Meal Plans tab (client-portal/body/meal-helper.js).
// A client (or the coach, on a client's plan) chats about one meal plan:
// "I need a high-protein vegan lunch", "yep, add that", "make it half",
// "how can I cut carbs out of this plan?". Claude answers and proposes
// changes; the page applies them. Nothing is saved here.
//
// Auth: any signed-in user's own Supabase session (Authorization: Bearer <jwt>).
//
// Deploy:
//   supabase secrets set ANTHROPIC_API_KEY=<key from console.anthropic.com>   (already set if onboarding-goals works)
//   supabase functions deploy meal-helper
//
// Request (POST JSON), built by the page:
//   {
//     "plan": { "title", "goal": "cut|bulk|maintain", "targets": {kcal,p,c,f}, "totals": {kcal,p,c,f},
//               "meals": [{ "name": "Lunch", "options": [[{ name, kcal, p, c, f }, …], …] }] },
//     "catalog": [[name, meal, cuisine, "vegan dairy-free", kcal, p, c, f], …],   // Meal Prep Matrix
//     "messages": [{ "role": "user"|"assistant", "content": "…" }, …]           // last one is the user's
//   }
// → { ok: true, reply, apply, actions: [{ op: "add"|"replace"|"remove", meal, option, index, target, item, why }] }
//   apply: true when the person confirmed or asked for the change outright; the page applies at once (with Undo).

import Anthropic from "npm:@anthropic-ai/sdk";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const MAX_MESSAGES = 20;
const MAX_TEXT = 4000;
const MAX_CATALOG = 400;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
}

const SYSTEM = `You are the meal helper in the Chasing Change client portal. You're talking with a coaching client (or their coach) about one of the client's meal plans, shown to you as <current_plan>.

How a plan works:
- It has meals such as Breakfast, Lunch, Dinner, Snacks, Dessert, Pre-workout and Post-workout (it may have others). Pre-workout and Post-workout are their own meals, separate from Snacks.
- Each meal has one or more options. Option 0 is what the day totals count; options 1+ are "OR" swaps for it.
- Each food has a name and macros (kcal, protein p, carbs c, fat f, in grams; any may be null).

What you can do:
- Suggest foods, best of all recipes from the Meal Prep Matrix (<catalog>, the coach's recipe book). Use a catalog recipe's exact name and macros. Respect the filters people ask for (vegan, dairy-free, high protein, a cuisine, savory or sweet).
- Scale a portion: multiply the macros (round to one decimal) and put the portion before the name, like "½ × Chicken Taco Bowl", "1½ × Overnight Oats", "2 × Egg Muffins".
- Swap or remove foods, for example to cut carbs (lower-carb catalog recipes, smaller portions of the starchy items, swapping a carb-heavy side), raise protein or hit the plan's targets.
- A food that isn't in the catalog is fine when they ask for it or nothing fits: give sensible estimated macros and say they're estimates.

Changes go in "actions":
- add: put "item" into "meal", option "option" (usually 0). Use the plan's exact meal name when it has that meal; otherwise one of the standard names above, and the page creates it.
- replace: "target" is the exact name of the food being swapped and "index" its position (from 0) in that option's list; "item" is the new food.
- remove: "target" and "index" as for replace; "item" is null.
- "why": a few words on the change (e.g. "−38g carbs", "vegan, 32g protein").
- When you offer alternatives, give each as its own action and say in the reply to pick one. Keep it to about three.

"apply":
- true only when the latest message confirms changes you proposed ("yes", "add that", "do the second one") or directly asks for a specific change ("add egg muffins to breakfast", "make my lunch half", "take the rice cakes out"). Then "actions" holds exactly the changes to make now: for a confirmation, the proposed changes that are NOT YET APPLIED (as the conversation marks them), adjusted if they asked for a tweak such as half a portion. Never repeat a change marked APPLIED.
- false for questions, ideas and options. Then the actions are proposals the person can apply with a tap.

Your reply: short and friendly plain text (no headings or tables), a few sentences or a short list. Mention macros when they help a decision. If something is unclear (which meal, which food), ask instead of guessing, with no actions. You're not a doctor: for medical conditions, allergies or eating-disorder concerns, keep suggestions general and point them to their coach. Stay on food and this plan.`;

const NUM = { anyOf: [{ type: "number" }, { type: "null" }] };
const SCHEMA = {
  type: "object",
  properties: {
    reply: { type: "string" },
    apply: { type: "boolean" },
    actions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          op: { type: "string", enum: ["add", "replace", "remove"] },
          meal: { type: "string" },
          option: { type: "integer" },
          index: { anyOf: [{ type: "integer" }, { type: "null" }] },
          target: { anyOf: [{ type: "string" }, { type: "null" }] },
          item: {
            anyOf: [
              {
                type: "object",
                properties: { name: { type: "string" }, kcal: NUM, p: NUM, c: NUM, f: NUM },
                required: ["name", "kcal", "p", "c", "f"],
                additionalProperties: false,
              },
              { type: "null" },
            ],
          },
          why: { type: "string" },
        },
        required: ["op", "meal", "option", "index", "target", "item", "why"],
        additionalProperties: false,
      },
    },
  },
  required: ["reply", "apply", "actions"],
  additionalProperties: false,
};

const clip = (v: unknown, n = MAX_TEXT) => String(v ?? "").trim().slice(0, n);
const numOrNull = (v: unknown) => (typeof v === "number" && isFinite(v) ? Math.round(v * 10) / 10 : null);

type Food = { name: string; kcal: number | null; p: number | null; c: number | null; f: number | null };

function foodLine(it: Food, i: number) {
  const m = [it.kcal != null ? `${it.kcal} kcal` : "", ["p", "c", "f"].map((k) => `${(it as Record<string, unknown>)[k] ?? "?"}${k.toUpperCase()}`).join("/")].filter(Boolean).join(", ");
  return `    ${i}. ${it.name || "(unnamed)"} (${m})`;
}

function planText(plan: Record<string, unknown>) {
  const t = (plan?.targets ?? {}) as Record<string, unknown>;
  const tot = (plan?.totals ?? {}) as Record<string, unknown>;
  const macro = (o: Record<string, unknown>) => `${numOrNull(o.kcal) ?? "?"} kcal, ${numOrNull(o.p) ?? "?"}P / ${numOrNull(o.c) ?? "?"}C / ${numOrNull(o.f) ?? "?"}F`;
  const meals = (Array.isArray(plan?.meals) ? plan.meals : []).slice(0, 20) as Record<string, unknown>[];
  const lines = [
    `Title: ${clip(plan?.title, 120) || "Meal plan"}`,
    `Goal: ${clip(plan?.goal, 20) || "unknown"}`,
    `Targets: ${macro(t)}`,
    `Day total now (option 0 of each meal): ${macro(tot)}`,
    "Meals:",
  ];
  if (!meals.length) lines.push("  (none yet)");
  meals.forEach((m) => {
    lines.push(`  ${clip(m.name, 60) || "(unnamed meal)"}`);
    const opts = (Array.isArray(m.options) ? m.options : []).slice(0, 6) as unknown[];
    if (!opts.length) lines.push("    (empty)");
    opts.forEach((o, oi) => {
      const items = (Array.isArray(o) ? o : []).slice(0, 30).map((x: Record<string, unknown>) => ({
        name: clip(x?.name, 160), kcal: numOrNull(x?.kcal), p: numOrNull(x?.p), c: numOrNull(x?.c), f: numOrNull(x?.f),
      }));
      lines.push(`   option ${oi}${oi ? " (OR swap)" : ""}:`);
      if (!items.length) lines.push("    (empty)");
      items.forEach((it, i) => lines.push(foodLine(it, i)));
    });
  });
  return lines.join("\n");
}

function catalogText(rows: unknown[]) {
  return rows.slice(0, MAX_CATALOG).map((r) => {
    const a = Array.isArray(r) ? r : [];
    const [name, meal, label, tags] = a.slice(0, 4).map((v) => clip(v, 120));
    const [kcal, p, c, f] = a.slice(4, 8).map(numOrNull);
    if (!name) return "";
    return `${name} | ${meal} | ${label || "-"} | ${tags || "-"} | ${kcal ?? "?"} kcal, ${p ?? "?"}P/${c ?? "?"}C/${f ?? "?"}F`;
  }).filter(Boolean).join("\n");
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data: userData } = await admin.auth.getUser(jwt);
  if (!userData?.user) return json({ ok: false, error: "Sign in to use the meal helper." }, 401);

  if (!Deno.env.get("ANTHROPIC_API_KEY")) return json({ ok: false, error: "no_api_key" }, 500);

  const body = await req.json().catch(() => null);
  // The conversation: user/assistant turns, starting and ending with the user.
  const turns: { role: "user" | "assistant"; content: string }[] = [];
  for (const m of (Array.isArray(body?.messages) ? body.messages : []).slice(-MAX_MESSAGES)) {
    const role = m?.role === "assistant" ? "assistant" : m?.role === "user" ? "user" : null;
    const content = clip(m?.content);
    if (!role || !content) continue;
    const last = turns[turns.length - 1];
    if (last && last.role === role) last.content += "\n\n" + content;
    else turns.push({ role, content });
  }
  while (turns.length && turns[0].role !== "user") turns.shift();
  if (!turns.length || turns[turns.length - 1].role !== "user") return json({ ok: false, error: "Ask the helper something first." }, 400);

  // The plan as it is right now goes with the latest message.
  const lastTurn = turns[turns.length - 1];
  lastTurn.content = `<current_plan>\n${planText(body?.plan ?? {})}\n</current_plan>\n\n${lastTurn.content}`;
  const catalog = catalogText(Array.isArray(body?.catalog) ? body.catalog : []);
  const system = SYSTEM + `\n\n<catalog>\nname | meal | cuisine or savory/sweet | diet | macros per serving\n${catalog || "(no recipes loaded)"}\n</catalog>`;

  try {
    const client = new Anthropic();
    const res = await client.beta.messages.create({
      model: "claude-opus-5-5",
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system,
      output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
      messages: turns,
    // deno-lint-ignore no-explicit-any
    } as any);
    if (res.stop_reason === "refusal") return json({ ok: false, error: "The helper can’t help with that one. Try asking another way." }, 502);
    if (res.stop_reason === "max_tokens") return json({ ok: false, error: "That answer ran too long. Try a narrower question." }, 502);
    const text = res.content.map((b: { type: string; text?: string }) => (b.type === "text" ? b.text ?? "" : "")).join("");
    const parsed = JSON.parse(text);
    const actions = (Array.isArray(parsed?.actions) ? parsed.actions : []).slice(0, 12).map((a: Record<string, unknown>) => {
      const it = a.item as Record<string, unknown> | null;
      return {
        op: ["add", "replace", "remove"].includes(String(a.op)) ? String(a.op) : "add",
        meal: clip(a.meal, 60),
        option: Number.isInteger(a.option) && (a.option as number) >= 0 ? a.option : 0,
        index: Number.isInteger(a.index) ? a.index : null,
        target: a.target == null ? null : clip(a.target, 160),
        item: it && it.name ? { name: clip(it.name, 160), kcal: numOrNull(it.kcal), p: numOrNull(it.p), c: numOrNull(it.c), f: numOrNull(it.f) } : null,
        why: clip(a.why, 200),
      };
    }).filter((a: { meal: string; op: string; item: unknown }) => a.meal && (a.op === "remove" || a.item));
    return json({ ok: true, reply: clip(parsed?.reply, 6000), apply: parsed?.apply === true && actions.length > 0, actions });
  } catch (e) {
    if (e instanceof Anthropic.APIError) return json({ ok: false, error: `Claude API error (${e.status}): ${e.message}` }, 502);
    return json({ ok: false, error: String((e as Error)?.message ?? e) }, 500);
  }
});
