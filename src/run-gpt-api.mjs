// Sealed GPT run via the OpenAI SDK (chat completions + function calling).
// Replaces the codex adapter (codex exec auto-cancels custom MCP tool calls).
// Same seal: only web_search/web_fetch, backed by the same HTTP timelock server,
// same caps, same event log, same validation + one repair attempt.
// Usage: node src/run-gpt-api.mjs <httpPort>   (server must already be running)
//
// This file must never import actual-result.mjs.

import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { MODELS, badgeFor } from "./models.mjs";
import { validatePrediction, urlsFromEventLog, extractJson } from "./schema.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const port = Number(process.argv[2]);
if (!port) { console.error("usage: node src/run-gpt-api.mjs <httpPort>"); process.exit(2); }

const model = MODELS.find((m) => m.key === "gpt");
const RUN_DIR = join(ROOT, "runs", "gpt");
mkdirSync(RUN_DIR, { recursive: true });
const EVENT_LOG = join(RUN_DIR, "events.jsonl");

const envFile = join(ROOT, ".env");
if (!existsSync(envFile)) { console.error(".env not found; see .env.example"); process.exit(1); }
const envText = readFileSync(envFile, "utf8");
const OPENAI_KEY = envText.match(/^OPENAI_API_KEY=(.+)$/m)?.[1]?.trim();
if (!OPENAI_KEY) { console.error("OPENAI_API_KEY missing from .env"); process.exit(1); }
const MODEL_ID = envText.match(/^OPENAI_MODEL_ID=(.+)$/m)?.[1]?.trim() || "gpt-5.6-sol";

const PROMPT = readFileSync(join(ROOT, "src", "prompt.md"), "utf8") +
  "\n\nTOOLING NOTE: Use ONLY the provided web_search and web_fetch tools for external information.";

const log = (m) => console.log(`[${new Date().toISOString()}] [gpt-api] ${m}`);

// MCP JSON-RPC client against the local timelock server (keeps caps/logging server-side).
let mcpSession = null;
async function mcpCall(method, params, id) {
  const res = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Accept": "application/json, text/event-stream",
      ...(mcpSession ? { "mcp-session-id": mcpSession } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    signal: AbortSignal.timeout(180_000),
  });
  if (res.headers.get("mcp-session-id")) mcpSession = res.headers.get("mcp-session-id");
  const text = await res.text();
  // Streamable HTTP may answer as SSE; take the last data: line.
  const dataLines = text.split("\n").filter((l) => l.startsWith("data:"));
  const payload = dataLines.length ? dataLines[dataLines.length - 1].slice(5) : text;
  return payload ? JSON.parse(payload) : null;
}
let rpcId = 0;
async function mcpInit() {
  await mcpCall("initialize", {
    protocolVersion: "2025-03-26", capabilities: {},
    clientInfo: { name: "gpt-runner", version: "1.0" },
  }, ++rpcId);
}
async function callTool(name, args) {
  const r = await mcpCall("tools/call", { name, arguments: args }, ++rpcId);
  if (r?.error) return `Tool error: ${r.error.message}`;
  return r?.result?.content?.map((c) => c.text).join("\n") ?? "No content.";
}

const TOOLS = [
  {
    type: "function",
    name: "web_search",
    description: "Search a web archive frozen at 2026-06-10. Returns url, title, snippet, crawl_date, publish_date, host, score for pages crawled on or before that date.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string" },
        k: { type: "integer", minimum: 1, maximum: 10 },
        site: { type: "string" },
        allowed_domains: { type: "array", items: { type: "string" } },
        blocked_domains: { type: "array", items: { type: "string" } },
      },
      required: ["query"],
    },
  },
  {
    type: "function",
    name: "web_fetch",
    description: "Fetch the archived text of a URL as captured on or before 2026-06-10.",
    parameters: {
      type: "object",
      properties: { url: { type: "string" } },
      required: ["url"],
    },
  },
];

async function respond(input, useTools) {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetch("https://api.openai.com/v1/responses", {
        method: "POST",
        headers: { Authorization: `Bearer ${OPENAI_KEY}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model: MODEL_ID,
          input,
          ...(useTools ? { tools: TOOLS } : {}),
          max_output_tokens: 12000,
          store: false,
        }),
        signal: AbortSignal.timeout(300_000),
      });
      if (res.status === 429 || res.status >= 500) throw new Error("HTTP " + res.status);
      const j = await res.json();
      if (j.error) throw Object.assign(new Error(j.error.message), { fatal: !/rate/i.test(j.error.message) });
      return j;
    } catch (e) {
      if (e.fatal || attempt === 3) throw e;
      await new Promise((r) => setTimeout(r, 3000 * 2 ** attempt));
    }
  }
}

const startedAt = new Date().toISOString();
const t0 = Date.now();
if (existsSync(EVENT_LOG)) rmSync(EVENT_LOG);
await mcpInit();
log(`starting sealed run (${MODEL_ID})`);

const input = [{ role: "user", content: PROMPT }];
let finalText = "";
let usage = { input_tokens: 0, output_tokens: 0 };
for (let turn = 0; turn < 40; turn++) {
  const resp = await respond(input, true);
  if (resp.usage) {
    usage.input_tokens += resp.usage.input_tokens ?? 0;
    usage.output_tokens += resp.usage.output_tokens ?? 0;
  }
  const items = resp.output ?? [];
  const calls = items.filter((it) => it.type === "function_call");
  // Reasoning items must be replayed alongside their function calls.
  for (const it of items) if (it.type !== "message") input.push(it);
  if (calls.length) {
    for (const tc of calls) {
      let args = {};
      try { args = JSON.parse(tc.arguments || "{}"); } catch {}
      log(`tool ${tc.name}: ${JSON.stringify(args).slice(0, 120)}`);
      const content = await callTool(tc.name, args);
      input.push({ type: "function_call_output", call_id: tc.call_id, output: content });
    }
    continue;
  }
  const msg = items.find((it) => it.type === "message");
  finalText = msg?.content?.map((c) => c.text ?? "").join("") ?? "";
  break;
}
const elapsedMs = Date.now() - t0;
log(`model returned in ${(elapsedMs / 60000).toFixed(1)} min`);

const events = existsSync(EVENT_LOG)
  ? readFileSync(EVENT_LOG, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
  : [];
const toolUrls = urlsFromEventLog(events);

let raw = extractJson(finalText);
let { problems, prediction } = raw
  ? validatePrediction(raw, toolUrls)
  : { problems: ["no JSON object found in model output"], prediction: null };

let repaired = false;
if (!prediction) {
  log(`validation failed (${problems.slice(0, 3).join(" | ")}); one sealed repair (no tools)`);
  const repairPrompt =
    "You previously produced a World Cup 2026 prediction JSON that failed validation. " +
    "Fix ONLY the listed problems and return the corrected JSON object, nothing else. " +
    "You have NO web access now. You may only cite URLs from this list (returned by your earlier tool calls):\n" +
    [...toolUrls].map((u) => "- " + u).join("\n") +
    "\n\nPROBLEMS:\n" + problems.map((p) => "- " + p).join("\n") +
    "\n\nYOUR PREVIOUS OUTPUT:\n" + (raw ? JSON.stringify(raw) : finalText.slice(0, 8000));
  const resp = await respond([{ role: "user", content: repairPrompt }], false);
  const rmsg = (resp.output ?? []).find((it) => it.type === "message");
  raw = extractJson(rmsg?.content?.map((c) => c.text ?? "").join("") ?? "");
  ({ problems, prediction } = raw
    ? validatePrediction(raw, toolUrls)
    : { problems: ["repair: no JSON object found"], prediction: null });
  repaired = true;
}

const searches = events.filter((e) => e.type === "search").length;
const fetches = events.filter((e) => e.type === "fetch").length;
const result = {
  model: {
    key: model.key, displayName: model.displayName, provider: model.provider,
    modelId: MODEL_ID, releaseDate: model.releaseDate, ...badgeFor(model.releaseDate),
  },
  status: prediction ? "ok" : "failed",
  problems: prediction ? [] : problems,
  repaired,
  prediction,
  toolStats: { searches, fetches, totalCalls: searches + fetches },
  usage,
  adapter: "openai-sdk (direct function calling; codex exec cancels custom MCP tools)",
  startedAt, elapsedMs,
};
writeFileSync(join(RUN_DIR, "result.json"), JSON.stringify(result, null, 2));
log(`done: status=${result.status} searches=${searches} fetches=${fetches}` +
  (prediction ? ` champion=${prediction.champion} (${prediction.championProbability}%)` : ""));
process.exit(prediction ? 0 : 1);
