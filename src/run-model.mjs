// Run one sealed model against the time-locked archive.
// Usage: node src/run-model.mjs <modelKey> <httpPort>
//
// Seal properties:
// - The only web access is the timelock MCP server (as_of forced server-side).
// - claude adapters: built-in tools disallowed, fresh context, no CLAUDE.md.
// - codex adapter: read-only sandbox (no network, no writes), empty workdir.
// - This file deliberately has NO knowledge of the actual tournament result.

import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { MODELS, badgeFor } from "./models.mjs";
import { validatePrediction, urlsFromEventLog, extractJson } from "./schema.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const key = process.argv[2];
const port = Number(process.argv[3]);
const model = MODELS.find((m) => m.key === key);
if (!model || !port) {
  console.error("usage: node src/run-model.mjs <modelKey> <httpPort>");
  process.exit(2);
}

const RUN_DIR = join(ROOT, "runs", key);
mkdirSync(RUN_DIR, { recursive: true });
const EVENT_LOG = join(RUN_DIR, "events.jsonl");
if (existsSync(EVENT_LOG)) rmSync(EVENT_LOG);

const PROMPT = readFileSync(join(ROOT, "src", "prompt.md"), "utf8") +
  "\n\nTOOLING NOTE: The archived tools are provided by the MCP server named \"timelock\" " +
  "(tools: web_search, web_fetch). Use ONLY these tools for external information. " +
  "Do not use a shell, file system, or any other tool even if available.";

const MODEL_TIMEOUT_MS = Number(process.env.WC_MODEL_TIMEOUT_MS || 30 * 60 * 1000);

function log(msg) {
  console.log(`[${new Date().toISOString()}] [${key}] ${msg}`);
}

function readEnvFile(path) {
  const out = {};
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const m = line.match(/^([A-Z_]+)="?([^"#]*)"?\s*(#.*)?$/);
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
}

function runCmd(cmd, args, { env, cwd, input } = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      env: { ...process.env, ...env },
      cwd: cwd || ROOT,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "", err = "";
    const timer = setTimeout(() => {
      log(`TIMEOUT after ${MODEL_TIMEOUT_MS / 60000} min; killing`);
      child.kill("SIGKILL");
    }, MODEL_TIMEOUT_MS);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    if (input) child.stdin.write(input);
    child.stdin.end();
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, out, err });
    });
  });
}

// ---------- adapters ----------

async function runClaude(prompt, { allowTools }) {
  const mcpConfig = join(RUN_DIR, "mcp.json");
  writeFileSync(mcpConfig, JSON.stringify({
    mcpServers: { timelock: { type: "http", url: `http://127.0.0.1:${port}/mcp` } },
  }));
  const args = [
    "-p", prompt,
    "--model", model.modelId,
    "--output-format", "json",
    "--max-turns", "60",
    "--disallowedTools", "WebSearch,WebFetch,Bash,Read,Write,Edit,Glob,Grep,Task,NotebookEdit,TodoWrite,Agent",
  ];
  if (allowTools) {
    args.push("--mcp-config", mcpConfig, "--strict-mcp-config",
      "--allowedTools", "mcp__timelock__web_search,mcp__timelock__web_fetch");
  } else {
    args.push("--strict-mcp-config", "--allowedTools", "");
  }
  let env = {};
  if (model.adapter === "ext") {
    const extEnv = readEnvFile(join(process.env.HOME, ".claude", "ext-models", `${model.ext}.env`));
    const extKey = readFileSync(join(process.env.HOME, ".claude", "ext-models", "keys", model.ext), "utf8").trim();
    env = {
      ANTHROPIC_BASE_URL: extEnv.EXT_BASE_URL,
      ANTHROPIC_AUTH_TOKEN: extKey,
      ANTHROPIC_MODEL: model.modelId,
      ANTHROPIC_SMALL_FAST_MODEL: extEnv.EXT_SMALL_MODEL || model.modelId,
      ANTHROPIC_DEFAULT_OPUS_MODEL: model.modelId,
      ANTHROPIC_DEFAULT_SONNET_MODEL: model.modelId,
      ANTHROPIC_DEFAULT_HAIKU_MODEL: extEnv.EXT_SMALL_MODEL || model.modelId,
      CLAUDE_CODE_SUBAGENT_MODEL: model.modelId,
      DISABLE_TELEMETRY: "1",
    };
    delete process.env.ANTHROPIC_API_KEY;
  }
  const { code, out, err } = await runCmd("claude", args, { env });
  let text = "", usage = null;
  try {
    const j = JSON.parse(out);
    text = j.result ?? "";
    usage = j.usage ? { input_tokens: j.usage.input_tokens, output_tokens: j.usage.output_tokens } : null;
    if (j.total_cost_usd != null) usage = { ...usage, cost_usd: j.total_cost_usd };
  } catch {
    text = out;
  }
  if (code !== 0) log(`claude exited ${code}: ${err.slice(-400)}`);
  return { text, usage, exitCode: code };
}

async function runCodex(prompt, { allowTools }) {
  const workdir = join(RUN_DIR, "workdir");
  mkdirSync(workdir, { recursive: true });
  const lastMsg = join(RUN_DIR, "codex-last.txt");
  const args = ["exec", "--skip-git-repo-check", "--output-last-message", lastMsg];
  if (allowTools) {
    args.push("-c", `mcp_servers.timelock.url="http://127.0.0.1:${port}/mcp"`);
  }
  args.push(prompt);
  const { code, out, err } = await runCmd("codex", args, { cwd: workdir });
  let text = "";
  try { text = readFileSync(lastMsg, "utf8"); } catch { text = out; }
  const tokMatch = out.match(/tokens used\n([\d,]+)/);
  const usage = tokMatch ? { total_tokens: Number(tokMatch[1].replace(/,/g, "")) } : null;
  if (code !== 0) log(`codex exited ${code}: ${err.slice(-400)}`);
  // Shell-use audit: read-only sandbox blocks network/writes, but record any exec attempts.
  const shellCalls = (out.match(/^exec\b/gm) || []).length;
  return { text, usage, exitCode: code, shellCalls };
}

const runAdapter = (prompt, opts) =>
  model.adapter === "codex" ? runCodex(prompt, opts) : runClaude(prompt, opts);

// ---------- main ----------

const startedAt = new Date().toISOString();
log(`starting sealed run (${model.displayName}, ${model.modelId})`);
const t0 = Date.now();
const first = await runAdapter(PROMPT, { allowTools: true });
const elapsedMs = Date.now() - t0;
log(`model returned in ${(elapsedMs / 60000).toFixed(1)} min`);

const events = existsSync(EVENT_LOG)
  ? readFileSync(EVENT_LOG, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
  : [];
const toolUrls = urlsFromEventLog(events);

let raw = extractJson(first.text);
let { problems, prediction } = raw
  ? validatePrediction(raw, toolUrls)
  : { problems: ["no JSON object found in model output"], prediction: null };

let repaired = false;
if (!prediction) {
  log(`validation failed (${problems.length} problems); attempting one sealed repair (no web access)`);
  const repairPrompt =
    "You previously produced a World Cup 2026 prediction JSON that failed validation. " +
    "Fix ONLY the listed problems and return the corrected JSON object, nothing else. " +
    "You have NO web access now. You may only cite URLs from this list (returned by your earlier tool calls):\n" +
    [...toolUrls].map((u) => "- " + u).join("\n") +
    "\n\nPROBLEMS:\n" + problems.map((p) => "- " + p).join("\n") +
    "\n\nYOUR PREVIOUS OUTPUT:\n" + (raw ? JSON.stringify(raw) : first.text.slice(0, 8000));
  const second = await runAdapter(repairPrompt, { allowTools: false });
  raw = extractJson(second.text);
  ({ problems, prediction } = raw
    ? validatePrediction(raw, toolUrls)
    : { problems: ["repair: no JSON object found"], prediction: null });
  repaired = true;
}

const searches = events.filter((e) => e.type === "search").length;
const fetches = events.filter((e) => e.type === "fetch").length;

const result = {
  model: {
    key: model.key,
    displayName: model.displayName,
    provider: model.provider,
    modelId: model.modelId,
    releaseDate: model.releaseDate,
    ...badgeFor(model.releaseDate),
  },
  status: prediction ? "ok" : "failed",
  problems: prediction ? [] : problems,
  repaired,
  prediction,
  toolStats: { searches, fetches, totalCalls: searches + fetches },
  usage: first.usage,
  shellCalls: first.shellCalls ?? 0,
  startedAt,
  elapsedMs,
};

writeFileSync(join(RUN_DIR, "result.json"), JSON.stringify(result, null, 2));
log(`done: status=${result.status} searches=${searches} fetches=${fetches}` +
  (prediction ? ` champion=${prediction.champion} (${prediction.championProbability}%)` : ` problems=${problems.join(" | ").slice(0, 300)}`));
process.exit(prediction ? 0 : 1);
