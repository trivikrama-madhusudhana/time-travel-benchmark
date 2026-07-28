#!/usr/bin/env node
// Time-lock MCP server: web_search + web_fetch backed by OpenReward's
// backdated archive. The cutoff (as_of) is injected HERE, server-side.
// The model can never change it.
//
// Env:
//   OPENREWARD_API_KEY  required
//   WC_EVENT_LOG        path to JSONL event log for this run (required)
//   WC_CACHE_DIR        cache dir (default .cache/openreward under cwd)
//   WC_MAX_SEARCHES     default 10
//   WC_MAX_FETCHES      default 15
//   WC_MAX_TOTAL        default 25
//   WC_FETCH_CHAR_CAP   default 12000

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const AS_OF = "2026-06-10";
const CUTOFF_MS = Date.parse(AS_OF + "T23:59:59Z");

let API_KEY = process.env.OPENREWARD_API_KEY;
if (!API_KEY) {
  // Fallback: read from the project .env so the key never rides a command line.
  try {
    const envText = readFileSync(new URL("../.env", import.meta.url), "utf8");
    API_KEY = envText.match(/^OPENREWARD_API_KEY=(.+)$/m)?.[1]?.trim();
  } catch { /* handled below */ }
}
if (!API_KEY) {
  console.error("mcp-server: OPENREWARD_API_KEY is not set (env or ../.env). Refusing to start.");
  process.exit(1);
}
const EVENT_LOG = process.env.WC_EVENT_LOG;
if (!EVENT_LOG) {
  console.error("mcp-server: WC_EVENT_LOG is not set. Refusing to start.");
  process.exit(1);
}
const CACHE_DIR = process.env.WC_CACHE_DIR || join(process.cwd(), ".cache", "openreward");
mkdirSync(CACHE_DIR, { recursive: true });

const MAX_SEARCHES = Number(process.env.WC_MAX_SEARCHES || 10);
const MAX_FETCHES = Number(process.env.WC_MAX_FETCHES || 15);
const MAX_TOTAL = Number(process.env.WC_MAX_TOTAL || 25);
const FETCH_CHAR_CAP = Number(process.env.WC_FETCH_CHAR_CAP || 12000);

let searches = 0, fetches = 0;
const total = () => searches + fetches;

function logEvent(ev) {
  appendFileSync(EVENT_LOG, JSON.stringify({ ts: new Date().toISOString(), ...ev }) + "\n");
}

async function openreward(endpoint, body) {
  const cacheKey = createHash("sha256").update(endpoint + JSON.stringify(body)).digest("hex");
  const cacheFile = join(CACHE_DIR, cacheKey + ".json");
  if (existsSync(cacheFile)) {
    return { data: JSON.parse(readFileSync(cacheFile, "utf8")), cached: true };
  }
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch("https://search.openreward.ai" + endpoint, {
        method: "POST",
        headers: { "x-api-key": API_KEY, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(60_000),
      });
      if (res.status === 429 || res.status >= 500) throw new Error("HTTP " + res.status);
      if (!res.ok) {
        const t = await res.text();
        throw Object.assign(new Error(`OpenReward ${endpoint} failed: HTTP ${res.status} ${t.slice(0, 300)}`), { fatal: true });
      }
      const data = await res.json();
      writeFileSync(cacheFile, JSON.stringify(data));
      return { data, cached: false };
    } catch (e) {
      lastErr = e;
      if (e.fatal) throw e;
      await new Promise((r) => setTimeout(r, 1500 * 2 ** attempt));
    }
  }
  throw new Error(`OpenReward ${endpoint} unavailable after retries: ${lastErr?.message}. No live-web fallback exists by design.`);
}

const preCutoff = (crawlDate) => {
  const t = Date.parse(crawlDate);
  return Number.isFinite(t) && t <= CUTOFF_MS;
};

function buildServer() {
const server = new McpServer({ name: "timelock", version: "1.0.0" });

server.registerTool(
  "web_search",
  {
    description:
      `Search a web archive frozen at ${AS_OF}. Results only include pages crawled on or before that date. ` +
      `Returns url, title, snippet, crawl_date, publish_date, host, score.`,
    inputSchema: {
      query: z.string().min(2),
      k: z.number().int().min(1).max(10).optional(),
      site: z.string().optional(),
      allowed_domains: z.array(z.string()).optional(),
      blocked_domains: z.array(z.string()).optional(),
    },
  },
  async ({ query, k, site, allowed_domains, blocked_domains }) => {
    if (searches >= MAX_SEARCHES || total() >= MAX_TOTAL) {
      return { content: [{ type: "text", text: `Search budget exhausted (${searches}/${MAX_SEARCHES} searches, ${total()}/${MAX_TOTAL} total calls). Commit to your prediction with the evidence you already have.` }] };
    }
    searches++;
    const body = {
      query,
      k: Math.min(k ?? 5, 10),
      ...(site ? { site } : {}),
      ...(allowed_domains?.length ? { allowed_domains } : {}),
      ...(blocked_domains?.length ? { blocked_domains } : {}),
      // Server-enforced time lock. Never model-controlled.
      as_of: AS_OF,
      mode: "hybrid",
      lang: "en",
      sort: "relevance",
    };
    const { data } = await openreward("/search", body);
    const hits = (data.hits || []).filter((h) => preCutoff(h.crawl_date));
    logEvent({
      type: "search",
      query,
      resultCount: hits.length,
      topResults: hits.slice(0, 5).map((h) => ({ title: h.title, url: h.url, crawl_date: h.crawl_date })),
    });
    const lines = hits.map((h, i) =>
      `[${i + 1}] ${h.title}\n    url: ${h.url}\n    host: ${h.host}  crawled: ${h.crawl_date}  published: ${h.publish_date ?? "unknown"}  score: ${h.score?.toFixed?.(4) ?? h.score}\n    ${String(h.snippet || "").replace(/\s+/g, " ").slice(0, 400)}`
    );
    const budget = `\n[budget: ${MAX_SEARCHES - searches} searches, ${MAX_FETCHES - fetches} fetches remaining]`;
    return { content: [{ type: "text", text: (lines.join("\n\n") || "No archived results before the cutoff.") + budget }] };
  }
);

server.registerTool(
  "web_fetch",
  {
    description:
      `Fetch the archived text of a URL as captured on or before ${AS_OF}. ` +
      `Returns title, crawl/publish timestamps and extracted article text (truncated to ${FETCH_CHAR_CAP} chars).`,
    inputSchema: { url: z.string().url() },
  },
  async ({ url }) => {
    if (fetches >= MAX_FETCHES || total() >= MAX_TOTAL) {
      return { content: [{ type: "text", text: `Fetch budget exhausted (${fetches}/${MAX_FETCHES} fetches, ${total()}/${MAX_TOTAL} total calls). Commit to your prediction with the evidence you already have.` }] };
    }
    fetches++;
    const { data } = await openreward("/fetch", { url, as_of: AS_OF });
    if (data.crawl_date && !preCutoff(data.crawl_date)) {
      logEvent({ type: "fetch_rejected", url, crawl_date: data.crawl_date });
      return { content: [{ type: "text", text: "Archived copy postdates the cutoff and was withheld." }] };
    }
    logEvent({ type: "fetch", url, title: data.title ?? null, crawl_date: data.crawl_date ?? null });
    const text = String(data.text || "").slice(0, FETCH_CHAR_CAP);
    const header = `title: ${data.title ?? "unknown"}\nurl: ${data.url ?? url}\ncrawled: ${data.crawl_date ?? "unknown"}  published: ${data.publish_date ?? "unknown"}\n---\n`;
    return { content: [{ type: "text", text: header + text }] };
  }
);

return server;
}

const HTTP_PORT = Number(process.env.WC_HTTP_PORT || 0);
if (HTTP_PORT) {
  // Streamable-HTTP mode: lets sandboxed clients (codex) reach the server
  // over localhost while it runs outside the sandbox with disk + network.
  const { StreamableHTTPServerTransport } = await import("@modelcontextprotocol/sdk/server/streamableHttp.js");
  const { randomUUID } = await import("node:crypto");
  const http = await import("node:http");
  const transports = {}; // session id -> transport (stateful: supports SSE streams)
  http.createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const raw = Buffer.concat(chunks).toString();
      const body = raw ? JSON.parse(raw) : undefined;
      const sid = req.headers["mcp-session-id"];
      let transport = sid ? transports[sid] : undefined;
      if (!transport) {
        if (req.method === "POST" && body?.method === "initialize") {
          transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: () => randomUUID(),
            onsessioninitialized: (id) => { transports[id] = transport; },
          });
          transport.onclose = () => { if (transport.sessionId) delete transports[transport.sessionId]; };
          await buildServer().connect(transport);
        } else {
          res.writeHead(400, { "Content-Type": "application/json" })
            .end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "No valid session" }, id: null }));
          return;
        }
      }
      await transport.handleRequest(req, res, body);
    } catch (e) {
      if (!res.headersSent) res.writeHead(500).end(JSON.stringify({ error: String(e?.message || e) }));
    }
  }).listen(HTTP_PORT, "127.0.0.1", () => {
    console.error(`timelock MCP listening on http://127.0.0.1:${HTTP_PORT}`);
  });
} else {
  const transport = new StdioServerTransport();
  await buildServer().connect(transport);
}
