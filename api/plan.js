// POST /api/plan — runs on the server. Builds the plan from the dataset; no outside AI service is called.
import { generate, parseRequest, PlanError } from "../lib/planner.js";

// Best-effort limit per visitor. It resets when the server instance restarts.
const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 10;
const hits = new Map();

function tooMany(ip) {
  const now = Date.now();
  if (hits.size > 1000) hits.clear();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < WINDOW_MS);
  recent.push(now);
  hits.set(ip, recent);
  return recent.length > MAX_PER_WINDOW;
}

const reply = (data, status = 200) =>
  Response.json(data, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request) {
  try {
    const ip = request.headers.get("x-forwarded-for")?.split(",")[0].trim() || "local";
    if (tooMany(ip)) throw new PlanError("Too many requests. Wait a minute, then try again.", 429);

    const text = await request.text();
    if (text.length > 10_000) throw new PlanError("That request is too large.", 413);

    let body;
    try {
      body = JSON.parse(text);
    } catch {
      throw new PlanError("Send the request as JSON.");
    }

    return reply(await generate(parseRequest(body)));
  } catch (error) {
    if (error instanceof PlanError) return reply({ error: error.message }, error.status);
    console.error(error);
    return reply({ error: "Something went wrong on the server." }, 500);
  }
}
