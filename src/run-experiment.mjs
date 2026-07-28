// Orchestrate the five sealed runs (max 2 concurrent), then assemble the
// sanitized experiment artifact. This module never touches actual results.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { MODELS, CUTOFF } from "./models.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const CONCURRENCY = Number(process.env.WC_CONCURRENCY || 2);
const only = process.argv.slice(2); // optional model keys to (re)run

const queue = MODELS.filter((m) => !only.length || only.includes(m.key));
let portBase = 8341;

function runOne(model, port) {
  return new Promise((resolve) => {
    // Dedicated timelock server per model: per-model budgets + event log.
    const server = spawn("node", [join(ROOT, "src", "mcp-server.mjs")], {
      env: {
        ...process.env,
        WC_HTTP_PORT: String(port),
        WC_EVENT_LOG: join(ROOT, "runs", model.key, "events.jsonl"),
        WC_CACHE_DIR: join(ROOT, ".cache", "openreward"),
      },
      stdio: ["ignore", "ignore", "pipe"],
    });
    let serr = "";
    server.stderr.on("data", (d) => (serr += d));
    mkdirSync(join(ROOT, "runs", model.key), { recursive: true });

    setTimeout(() => {
      const child = spawn("node", [join(ROOT, "src", "run-model.mjs"), model.key, String(port)], {
        stdio: "inherit",
      });
      child.on("close", (code) => {
        server.kill();
        resolve({ key: model.key, code });
      });
    }, 1200);
  });
}

async function main() {
  const results = [];
  const pending = [...queue];
  const running = new Set();
  await new Promise((resolveAll) => {
    const pump = () => {
      if (!pending.length && !running.size) return resolveAll();
      while (running.size < CONCURRENCY && pending.length) {
        const m = pending.shift();
        const port = portBase++;
        const p = runOne(m, port).then((r) => {
          running.delete(p);
          results.push(r);
          pump();
        });
        running.add(p);
      }
    };
    pump();
  });

  // Assemble artifact from per-model result files.
  const models = [];
  for (const m of MODELS) {
    const f = join(ROOT, "runs", m.key, "result.json");
    if (!existsSync(f)) {
      models.push({ model: { key: m.key, displayName: m.displayName }, status: "missing" });
      continue;
    }
    const r = JSON.parse(readFileSync(f, "utf8"));
    // Attach the observable event log (already sanitized: queries, urls, titles, dates only).
    const evFile = join(ROOT, "runs", m.key, "events.jsonl");
    r.events = existsSync(evFile)
      ? readFileSync(evFile, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
      : [];
    models.push(r);
  }

  const artifact = {
    experiment: "The Time-Travel Model World Cup",
    cutoff: CUTOFF,
    description:
      `Five AI models researched the 2026 FIFA World Cup using only OpenReward's backdated ` +
      `search/fetch archive frozen at ${CUTOFF} (server-enforced), then committed to predictions. ` +
      `Models released after the cutoff carry a "web-locked only" badge: their web access was ` +
      `restricted, but their weights may contain later information.`,
    generatedAt: new Date().toISOString(),
    limits: { maxSearches: 10, maxFetches: 15, maxTotalCalls: 25 },
    models,
  };
  const outFile = join(ROOT, "runs", "world-cup-2026.json");
  writeFileSync(outFile, JSON.stringify(artifact, null, 2));

  // Secret scan: refuse to write an artifact containing obvious secrets.
  const text = readFileSync(outFile, "utf8");
  for (const pat of [/or_[A-Za-z0-9_-]{20,}/, /sk-[A-Za-z0-9_-]{20,}/, /x-api-key/i, /AUTH_TOKEN/]) {
    if (pat.test(text)) {
      console.error(`ARTIFACT CONTAINS A SECRET-LIKE PATTERN: ${pat}. Fix before publishing.`);
      process.exit(1);
    }
  }
  console.log(`\nArtifact written: ${outFile}`);
  for (const m of models) {
    const p = m.prediction;
    console.log(`  ${m.model.displayName ?? m.model.key}: ${m.status}${p ? ` -> ${p.champion} (${p.championProbability}%)` : ""}`);
  }
}

await main();
