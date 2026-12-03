// Suggests goals for a client from their onboarding form, so the coach can
// add them (or edit, or dismiss them) on the client's Onboarding tab before
// marking the form reviewed. Claude reads the answers; nothing is saved here.
//
// Auth: the coach's own Supabase session (Authorization: Bearer <jwt>).
//
// Deploy:
//   supabase secrets set ANTHROPIC_API_KEY=<key from console.anthropic.com>
//   supabase functions deploy onboarding-goals
//
// Request (POST JSON), built by the portal from the form's questions:
//   {
//     "client_name": "Jane",
//     "answers": [{ "question": "Which core(s)…", "answer": "Body, Career" }, …],
//     "existing_goals": ["Lose 15 lbs"]          // optional, to avoid repeats
//   }
// → { ok: true, goals: [{ title, description, core_key, milestones: [string] }] }

import Anthropic from "npm:@anthropic-ai/sdk";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.4";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const CORES = ["body", "mind", "art", "soul", "career", "life"];
const MAX_ANSWERS = 80;
const MAX_TEXT = 4000;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
}

const SYSTEM = `You help a life coach at Chasing Change plan a new client's program. Clients work on up to six "cores": body (fitness, nutrition, weight), mind (learning, skills, mental health), art (creative work), soul (faith, mindfulness), career (work, money) and life (systems, relationships, environment, bold experiences).

Read the client's onboarding form and suggest 3 to 6 goals the coach could set with them. Each goal:
- Comes from what the client actually wrote. Use their numbers and words (a goal weight, a cardio target, a salary, a skill). Don't invent facts.
- Stays within the cores they picked, plus their identity goal if they gave one.
- Is specific and checkable, with a short title (under 70 characters), written as an outcome ("Run a 5K without stopping", not "Cardio").
- Has a one or two sentence description linking it to their answers, and 2 to 4 concrete first steps as milestones.
- Respects health limits, injuries and dietary restrictions they mentioned.
Put the most important goal first. Skip anything that repeats a goal they already have.`;

const SCHEMA = {
  type: "object",
  properties: {
    goals: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { type: "string" },
          description: { type: "string" },
          core_key: { type: "string", enum: CORES },
          milestones: { type: "array", items: { type: "string" } },
        },
        required: ["title", "description", "core_key", "milestones"],
        additionalProperties: false,
      },
    },
  },
  required: ["goals"],
  additionalProperties: false,
};

const clip = (v: unknown, n = MAX_TEXT) => String(v ?? "").trim().slice(0, n);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data: userData } = await admin.auth.getUser(jwt);
  const caller = userData?.user;
  if (!caller) return json({ ok: false, error: "not_authorized" }, 401);
  const { data: isCoach } = await admin.rpc("is_coach", { uid: caller.id });
  if (!isCoach) return json({ ok: false, error: "Only the coach can do this." }, 403);

  if (!Deno.env.get("ANTHROPIC_API_KEY")) return json({ ok: false, error: "no_api_key" }, 500);

  const body = await req.json().catch(() => null);
  const answers = Array.isArray(body?.answers) ? body.answers.slice(0, MAX_ANSWERS) : [];
  const lines = answers
    .map((a: { question?: unknown; answer?: unknown }) => ({ q: clip(a?.question, 300), a: clip(a?.answer) }))
    .filter((a: { q: string; a: string }) => a.q && a.a);
  if (!lines.length) return json({ ok: false, error: "No onboarding answers to read." }, 400);
  const existing = (Array.isArray(body?.existing_goals) ? body.existing_goals : []).map((g: unknown) => clip(g, 200)).filter(Boolean).slice(0, 50);

  const form = lines.map((l: { q: string; a: string }) => `Q: ${l.q}\nA: ${l.a}`).join("\n\n");
  const prompt = `Client: ${clip(body?.client_name, 100) || "the client"}\n\n<onboarding_form>\n${form}\n</onboarding_form>\n\n`
    + (existing.length ? `Goals they already have:\n${existing.map((g: string) => "- " + g).join("\n")}\n\n` : "")
    + "Suggest their goals.";

  try {
    const client = new Anthropic();
    const res = await client.beta.messages.create({
      model: "claude-opus-5-5",
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: SYSTEM,
      output_config: { effort: "medium", format: { type: "json_schema", schema: SCHEMA } },
      messages: [{ role: "user", content: prompt }],
    // deno-lint-ignore no-explicit-any
    } as any);
    if (res.stop_reason === "refusal") return json({ ok: false, error: "Claude declined to suggest goals for this form." }, 502);
    const text = res.content.map((b: { type: string; text?: string }) => (b.type === "text" ? b.text ?? "" : "")).join("");
    const parsed = JSON.parse(text);
    const goals = (Array.isArray(parsed?.goals) ? parsed.goals : []).map((g: Record<string, unknown>) => ({
      title: clip(g.title, 120),
      description: clip(g.description, 600),
      core_key: CORES.includes(String(g.core_key)) ? String(g.core_key) : "",
      milestones: (Array.isArray(g.milestones) ? g.milestones : []).map((m: unknown) => clip(m, 160)).filter(Boolean).slice(0, 6),
    })).filter((g: { title: string }) => g.title).slice(0, 8);
    return json({ ok: true, goals });
  } catch (e) {
    if (e instanceof Anthropic.APIError) return json({ ok: false, error: `Claude API error (${e.status}): ${e.message}` }, 502);
    return json({ ok: false, error: String((e as Error)?.message ?? e) }, 500);
  }
});
