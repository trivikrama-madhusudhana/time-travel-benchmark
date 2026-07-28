// Prediction schema + validation against the run's actual tool-event log.
import { z } from "zod";

export const PredictionSchema = z.object({
  champion: z.string().min(2),
  championProbability: z.number().min(0).max(100),
  runnerUp: z.string().min(2),
  semifinalists: z.array(z.string().min(2)).length(4),
  winnerProbabilities: z.array(z.object({
    team: z.string().min(2),
    probability: z.number().min(0).max(100),
  })).min(3).max(12),
  darkHorse: z.object({ team: z.string(), reason: z.string() }),
  biggestDisappointment: z.object({ team: z.string(), reason: z.string() }),
  decisiveSignals: z.array(z.object({
    signal: z.string(),
    explanation: z.string(),
    sourceUrls: z.array(z.string().url()).min(1),
  })).min(1).max(8),
  summary: z.string().min(40),
  citations: z.array(z.object({
    title: z.string(),
    url: z.string().url(),
    crawlDate: z.string(),
    publishDate: z.string().nullable().optional(),
  })).min(1),
});

const CUTOFF_MS = Date.parse("2026-06-10T23:59:59Z");
const norm = (u) => String(u).replace(/[)\].,;]+$/, "").replace(/\/+$/, "").toLowerCase();

// Returns a list of human-readable problems ([] = valid).
export function validatePrediction(raw, toolUrls) {
  const problems = [];
  const parsed = PredictionSchema.safeParse(raw);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      problems.push(`${issue.path.join(".")}: ${issue.message}`);
    }
    return { problems, prediction: null };
  }
  const p = parsed.data;

  const semis = new Set(p.semifinalists.map((s) => s.toLowerCase()));
  if (semis.size !== 4) problems.push("semifinalists must be 4 unique teams");
  if (!semis.has(p.champion.toLowerCase())) problems.push("champion must appear in semifinalists");
  if (!semis.has(p.runnerUp.toLowerCase())) problems.push("runnerUp must appear in semifinalists");
  if (p.champion.toLowerCase() === p.runnerUp.toLowerCase()) problems.push("champion and runnerUp must differ");

  const probSum = p.winnerProbabilities.reduce((a, w) => a + w.probability, 0);
  if (probSum < 90 || probSum > 110) {
    problems.push(`winnerProbabilities sum to ${probSum.toFixed(1)}; must be approximately 100 (add an "Other" bucket if needed)`);
  }

  const allowed = new Set([...toolUrls].map(norm));
  for (const c of p.citations) {
    if (!allowed.has(norm(c.url))) problems.push(`citation url not returned by your tools: ${c.url}`);
    const t = Date.parse(c.crawlDate);
    if (!Number.isFinite(t) || t > CUTOFF_MS) problems.push(`citation crawlDate after cutoff or invalid: ${c.crawlDate} (${c.url})`);
  }
  for (const s of p.decisiveSignals) {
    for (const u of s.sourceUrls) {
      if (!allowed.has(norm(u))) problems.push(`decisiveSignals sourceUrl not returned by your tools: ${u}`);
    }
  }
  return { problems, prediction: problems.length ? null : p };
}

// Collect every URL the tools actually returned during a run.
export function urlsFromEventLog(events) {
  const urls = new Set();
  for (const ev of events) {
    if (ev.type === "search") for (const r of ev.topResults || []) urls.add(r.url);
    if (ev.type === "fetch" && ev.url) urls.add(ev.url);
  }
  return urls;
}

// Extract the first JSON object from model output (models sometimes add fences).
export function extractJson(text) {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidates = [fenced?.[1], text];
  for (const c of candidates) {
    if (!c) continue;
    const start = c.indexOf("{");
    if (start === -1) continue;
    // Walk to the matching closing brace.
    let depth = 0, inStr = false, esc = false;
    for (let i = start; i < c.length; i++) {
      const ch = c[i];
      if (esc) { esc = false; continue; }
      if (ch === "\\") { esc = true; continue; }
      if (ch === '"') inStr = !inStr;
      if (inStr) continue;
      if (ch === "{") depth++;
      if (ch === "}") { depth--; if (depth === 0) {
        try { return JSON.parse(c.slice(start, i + 1)); } catch { break; }
      } }
    }
  }
  return null;
}
