// Futuresight Score (0-100), computed AFTER the sealed runs.
//   champion correct: 50
//   runner-up correct: 20
//   each correct semifinalist (set comparison): 7.5 (max 30)
// Tie-breakers: champion probability (when champion correct), then # correct semis.
// Usage: node src/score.mjs   (reads runs/world-cup-2026.json, writes runs/scored.json)
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { ACTUAL } from "./actual-result.mjs";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const norm = (s) => String(s).trim().toLowerCase();

export function scoreModel(prediction, actual = ACTUAL) {
  if (!prediction) return null;
  const championCorrect = norm(prediction.champion) === norm(actual.champion);
  const runnerUpCorrect = norm(prediction.runnerUp) === norm(actual.runnerUp);
  const actualSemis = new Set(actual.semifinalists.map(norm));
  const correctSemis = prediction.semifinalists.filter((t) => actualSemis.has(norm(t)));
  const semiPoints = Math.min(correctSemis.length * 7.5, 30);
  const total = (championCorrect ? 50 : 0) + (runnerUpCorrect ? 20 : 0) + semiPoints;
  return {
    championCorrect,
    runnerUpCorrect,
    correctSemifinalists: correctSemis,
    semifinalistPoints: semiPoints,
    total,
  };
}

export function rank(models) {
  return [...models].sort((a, b) => {
    if ((b.score?.total ?? -1) !== (a.score?.total ?? -1)) return (b.score?.total ?? -1) - (a.score?.total ?? -1);
    const aProb = a.score?.championCorrect ? a.prediction.championProbability : -1;
    const bProb = b.score?.championCorrect ? b.prediction.championProbability : -1;
    if (bProb !== aProb) return bProb - aProb;
    return (b.score?.correctSemifinalists.length ?? 0) - (a.score?.correctSemifinalists.length ?? 0);
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // Prefer a fresh local run; fall back to the sanitized artifact shipped in data/.
  const src = [join(ROOT, "runs", "world-cup-2026.json"), join(ROOT, "data", "world-cup-2026.json")]
    .find((f) => existsSync(f));
  if (!src) { console.error("no artifact found in runs/ or data/"); process.exit(1); }
  const artifact = JSON.parse(readFileSync(src, "utf8"));
  for (const m of artifact.models) m.score = scoreModel(m.prediction);
  artifact.actual = ACTUAL;
  artifact.leaderboard = rank(artifact.models).map((m, i) => ({
    rank: i + 1,
    model: m.model.displayName,
    champion: m.prediction?.champion ?? null,
    confidence: m.prediction?.championProbability ?? null,
    total: m.score?.total ?? null,
  }));
  const spainPickers = artifact.models.filter((m) => m.score?.championCorrect).length;
  artifact.headline =
    spainPickers === 0 ? "None of them saw Spain coming."
    : spainPickers === 1 ? "One model saw it coming."
    : `${spainPickers} models saw it coming.`;
  mkdirSync(join(ROOT, "runs"), { recursive: true });
  writeFileSync(join(ROOT, "runs", "scored.json"), JSON.stringify(artifact, null, 2));
  console.log(JSON.stringify(artifact.leaderboard, null, 2));
  console.log(artifact.headline);
}
