// Generate share cards from runs/scored.json -> cards/*.png
// Hero: 1200x630. Per-model: 1200x675.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
// Prefer a fresh local scoring run; fall back to the sanitized artifact shipped in data/.
const SCORED = [join(ROOT, "runs", "scored.json"), join(ROOT, "data", "scored.json")]
  .find((f) => existsSync(f));
if (!SCORED) { console.error("no scored.json found in runs/ or data/"); process.exit(1); }
const scored = JSON.parse(readFileSync(SCORED, "utf8"));
const OUT = join(ROOT, "cards");
mkdirSync(OUT, { recursive: true });

const FONTS = `
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Archivo:wght@500;700;900&family=Archivo+Black&family=IBM+Plex+Mono:wght@400;500;600&display=swap" rel="stylesheet">
`;

const BASE_CSS = `
* { margin: 0; padding: 0; box-sizing: border-box; }
:root {
  --bg: #070b14;
  --bg2: #0b1220;
  --ink: #f2efe8;
  --dim: #8b93a5;
  --amber: #f0a832;
  --lock: #34e07c;
  --esp-red: #c8102e;
  --esp-gold: #f1bf00;
  --line: rgba(139,147,165,.18);
}
body { background: var(--bg); color: var(--ink); font-family: 'Archivo', sans-serif; overflow: hidden; }
.mono { font-family: 'IBM Plex Mono', monospace; }
.grid-bg {
  position: absolute; inset: 0;
  background-image: linear-gradient(var(--line) 1px, transparent 1px), linear-gradient(90deg, var(--line) 1px, transparent 1px);
  background-size: 60px 60px;
  mask-image: radial-gradient(ellipse 90% 80% at 50% 40%, black 30%, transparent 100%);
}
.lockchip {
  display: inline-flex; align-items: center; gap: 8px;
  border: 1px solid var(--lock); color: var(--lock);
  padding: 5px 12px; border-radius: 3px; font-size: 15px; letter-spacing: .08em;
}
.lockdot { width: 8px; height: 8px; background: var(--lock); border-radius: 50%; box-shadow: 0 0 8px var(--lock); }
.badge { font-size: 12.5px; letter-spacing: .06em; padding: 3px 8px; border-radius: 3px; font-weight: 600; }
.badge.pre { color: var(--lock); border: 1px solid rgba(52,224,124,.5); }
.badge.post { color: var(--amber); border: 1px solid rgba(240,168,50,.5); }
`;

const badgeHtml = (m) =>
  m.model.badge === "pre-event model"
    ? `<span class="badge pre mono">PRE-EVENT MODEL</span>`
    : `<span class="badge post mono">WEB-LOCKED ONLY</span>`;

// ---------- hero card ----------
function heroHtml() {
  const rows = scored.leaderboard.map((l) => {
    const m = scored.models.find((x) => x.model.displayName === l.model);
    const correct = m?.score?.championCorrect;
    const pick = l.champion ?? "run failed";
    return `<div class="row">
      <div class="mname">${l.model}</div>
      <div class="arrow mono">&rarr;</div>
      <div class="pick ${correct ? "hit" : ""}">${pick.toUpperCase()}${l.confidence != null ? `<span class="conf mono">${l.confidence}%</span>` : ""}</div>
      <div class="score mono">${m?.score ? m.score.total + "/100" : "&mdash;"}</div>
      ${badgeHtml(m)}
    </div>`;
  }).join("");
  const champ = scored.leaderboard[0];
  const preEvent = scored.models
    .filter((m) => m.model.badge === "pre-event model" && m.score)
    .sort((a, b) => (b.score.total - a.score.total) ||
      ((b.score.championCorrect ? b.prediction.championProbability : -1) -
       (a.score.championCorrect ? a.prediction.championProbability : -1)))[0];
  return `<!doctype html><html><head>${FONTS}<style>${BASE_CSS}
html, body { width: 1200px; height: 630px; }
.wrap { position: relative; width: 1200px; height: 630px; padding: 40px 56px; display: flex; flex-direction: column; }
.top { display: flex; justify-content: space-between; align-items: center; }
.ts { color: var(--amber); font-size: 15px; letter-spacing: .1em; }
h1 { font-family: 'Archivo Black'; font-size: 46px; line-height: 1.06; margin: 20px 0 4px; letter-spacing: -.01em; max-width: 980px; }
h1 .date { color: var(--amber); }
.rows { margin-top: 24px; display: flex; flex-direction: column; gap: 13px; }
.row { display: grid; grid-template-columns: 240px 30px 1fr 90px auto; align-items: center; gap: 12px;
  border-top: 1px solid var(--line); padding-top: 13px; }
.mname { font-size: 21px; font-weight: 700; }
.arrow { color: var(--dim); font-size: 18px; }
.pick { font-size: 22px; font-weight: 900; letter-spacing: .02em; color: var(--dim); }
.pick.hit { color: var(--lock); }
.conf { font-size: 15px; color: var(--dim); font-weight: 400; margin-left: 10px; }
.score { text-align: right; font-size: 17px; color: var(--ink); }
.bottom { margin-top: auto; display: flex; justify-content: space-between; align-items: flex-end;
  border-top: 3px solid var(--esp-red); padding-top: 14px; }
.reality { font-family: 'Archivo Black'; font-size: 26px; }
.toolcredit { color: var(--dim); font-size: 14px; letter-spacing: .08em; margin-top: 8px; }
.toolcredit b { color: var(--lock); }
.reality .esp { color: var(--esp-gold); }
.champline { text-align: right; font-size: 15px; color: var(--dim); line-height: 1.5; }
.champline b { color: var(--ink); font-size: 18px; }
</style></head><body><div class="wrap"><div class="grid-bg"></div>
<div class="top">
  <span class="lockchip mono"><span class="lockdot"></span>ARCHIVE LOCKED</span>
  <span class="ts mono">CUTOFF 2026-06-10 &middot; 24H BEFORE KICKOFF</span>
</div>
<h1>WE LOCKED 5 AIs<br>INSIDE <span class="date">JUNE 10, 2026</span></h1>
<div class="rows">${rows}</div>
<div class="bottom">
  <div>
    <div class="reality">GRADED AGAINST REALITY: <span class="esp">SPAIN WON</span></div>
    <div class="toolcredit mono">BACKDATED SEARCH &middot; OPENREWARD BY GENERAL REASONING</div>
  </div>
  <div class="champline">FUTURESIGHT CHAMPION &middot; <b>${champ.model} (${champ.total}/100)</b>${preEvent && preEvent.model.displayName !== champ.model ? `<br>BEST PRE-EVENT MODEL &middot; <b>${preEvent.model.displayName} (${preEvent.score.total}/100)</b>` : ""}</div>
</div>
</div></body></html>`;
}

// ---------- per-model cards ----------
function modelHtml(m) {
  const p = m.prediction;
  const correct = m.score?.championCorrect;
  const stamp = !p ? "RUN FAILED" : correct ? "CORRECT" : "INCORRECT";
  const stampColor = !p ? "var(--dim)" : correct ? "var(--lock)" : "var(--esp-red)";
  const semis = p ? p.semifinalists.map((s) => {
    const hit = m.score.correctSemifinalists.map((x) => x.toLowerCase()).includes(s.toLowerCase());
    return `<span class="semi ${hit ? "hit" : ""}">${s}</span>`;
  }).join("") : "";
  return `<!doctype html><html><head>${FONTS}<style>${BASE_CSS}
html, body { width: 1200px; height: 675px; }
.wrap { position: relative; width: 1200px; height: 675px; padding: 44px 60px; display: flex; flex-direction: column; }
.top { display: flex; justify-content: space-between; align-items: center; }
.provider { color: var(--dim); font-size: 17px; letter-spacing: .12em; }
h2 { font-family: 'Archivo Black'; font-size: 43px; margin-top: 20px; }
.predlabel { color: var(--dim); font-size: 17px; letter-spacing: .14em; margin-top: 30px; }
.team { font-family: 'Archivo Black'; font-size: 96px; line-height: 1; color: ${correct ? "var(--lock)" : "var(--ink)"}; }
.conf { font-size: 23px; color: var(--amber); margin-top: 10px; }
.semilabel { color: var(--dim); font-size: 14px; letter-spacing: .14em; margin-top: 26px; }
.semis { margin-top: 10px; display: flex; gap: 10px; }
.semi { border: 1px solid var(--line); color: var(--dim); padding: 5px 12px; border-radius: 3px; font-size: 17px; }
.semi.hit { color: var(--lock); border-color: rgba(52,224,124,.5); }
.signal { margin-top: 26px; max-width: 760px; border-left: 3px solid var(--amber); padding-left: 18px; }
.signal .slabel { color: var(--amber); font-size: 14px; letter-spacing: .14em; }
.signal .sname { font-size: 21px; font-weight: 700; margin-top: 6px; }
.signal .stext { color: var(--dim); font-size: 17px; line-height: 1.45; margin-top: 5px; }
.stamp { position: absolute; right: 60px; top: 190px; transform: rotate(8deg);
  border: 4px solid ${stampColor}; color: ${stampColor}; font-family: 'Archivo Black';
  font-size: 40px; padding: 8px 22px; border-radius: 6px; opacity: .92; }
.bottom { margin-top: auto; display: flex; justify-content: space-between; align-items: center;
  border-top: 1px solid var(--line); padding-top: 16px; color: var(--dim); font-size: 15.5px; }
.result { color: var(--ink); }
</style></head><body><div class="wrap"><div class="grid-bg"></div>
<div class="top">
  <span class="lockchip mono"><span class="lockdot"></span>WEB FROZEN &middot; JUNE 10, 2026</span>
  <span class="provider mono">${m.model.provider.toUpperCase()} ${badgeHtml(m)}</span>
</div>
<h2>${m.model.displayName.toUpperCase()}</h2>
<div class="predlabel mono">PREDICTED CHAMPION</div>
<div class="team">${p ? p.champion.toUpperCase() : "&mdash;"}</div>
${p ? `<div class="conf mono">CONFIDENCE ${p.championProbability}%</div>` : ""}
${p ? `<div class="semilabel mono">PREDICTED SEMIFINAL FOUR</div><div class="semis">${semis}</div>` : ""}
${p?.decisiveSignals?.[0] ? `<div class="signal">
  <div class="slabel mono">DECISIVE SIGNAL</div>
  <div class="sname">${p.decisiveSignals[0].signal}</div>
  <div class="stext">${p.decisiveSignals[0].explanation}</div>
</div>` : ""}
<div class="stamp">${stamp}</div>
<div class="bottom mono">
  <span>${m.toolStats?.searches ?? 0} archived searches &middot; ${m.toolStats?.fetches ?? 0} page fetches</span>
  <span class="result">REALITY: SPAIN 1-0 ARGENTINA (AET) &middot; SCORE ${m.score ? m.score.total : 0}/100</span>
</div>
</div></body></html>`;
}

const browser = await chromium.launch();
const shots = [{ name: "hero", html: heroHtml(), w: 1200, h: 630 }];
for (const m of scored.models) {
  if (!m.model.displayName) continue;
  shots.push({ name: `model-${m.model.key}`, html: modelHtml(m), w: 1200, h: 675 });
}
for (const s of shots) {
  const page = await browser.newPage({ viewport: { width: s.w, height: s.h }, deviceScaleFactor: 2 });
  const file = join(OUT, s.name + ".html");
  writeFileSync(file, s.html);
  await page.goto("file://" + file);
  await page.waitForTimeout(1200); // let webfonts land
  await page.screenshot({ path: join(OUT, s.name + ".png") });
  await page.close();
  console.log("wrote", s.name + ".png");
}
await browser.close();
