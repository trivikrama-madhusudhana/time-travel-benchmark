// The verified real outcome of the 2026 FIFA World Cup.
// This module must NEVER be imported by mcp-server.mjs, run-model.mjs or
// run-experiment.mjs — the sealed phase cannot see reality.
export const ACTUAL = {
  champion: "Spain",
  runnerUp: "Argentina",
  semifinalists: ["Spain", "Argentina", "France", "England"],
  finalScore: "Spain 1-0 Argentina",
  extraTime: true,
  date: "2026-07-19",
  source: "https://www.fifa.com/en/tournaments/mens/worldcup/canadamexicousa2026",
};
