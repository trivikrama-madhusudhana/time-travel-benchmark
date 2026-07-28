import { test } from "node:test";
import assert from "node:assert";
import { scoreModel, rank } from "../src/score.mjs";

const actual = {
  champion: "Spain", runnerUp: "Argentina",
  semifinalists: ["Spain", "Argentina", "France", "England"],
};

const pred = (champion, runnerUp, semis, prob = 30) => ({
  champion, championProbability: prob, runnerUp, semifinalists: semis,
});

test("perfect prediction scores 100", () => {
  const s = scoreModel(pred("Spain", "Argentina", ["Spain", "Argentina", "France", "England"]), actual);
  assert.equal(s.total, 100);
});

test("champion only (in semis) scores 50 + 7.5", () => {
  const s = scoreModel(pred("Spain", "Brazil", ["Spain", "Brazil", "Germany", "Portugal"]), actual);
  assert.equal(s.total, 57.5);
});

test("all wrong scores 0", () => {
  const s = scoreModel(pred("Brazil", "Germany", ["Brazil", "Germany", "Portugal", "Netherlands"]), actual);
  assert.equal(s.total, 0);
});

test("semis compared as a set, case-insensitive", () => {
  const s = scoreModel(pred("brazil", "germany", ["england", "FRANCE", "spain", "argentina"]), actual);
  assert.equal(s.semifinalistPoints, 30);
  assert.equal(s.total, 30);
});

test("tie-break: higher champion confidence wins when both pick champion", () => {
  const a = { prediction: pred("Spain", "France", ["Spain", "France", "X", "Y"], 40), model: { displayName: "A" } };
  const b = { prediction: pred("Spain", "France", ["Spain", "France", "X", "Y"], 25), model: { displayName: "B" } };
  a.score = scoreModel(a.prediction, actual);
  b.score = scoreModel(b.prediction, actual);
  const ranked = rank([b, a]);
  assert.equal(ranked[0].model.displayName, "A");
});

test("failed run (null prediction) ranks last", () => {
  const ok = { prediction: pred("Brazil", "Germany", ["Brazil", "Germany", "P", "N"]), model: { displayName: "OK" } };
  ok.score = scoreModel(ok.prediction, actual);
  const failed = { prediction: null, score: null, model: { displayName: "FAILED" } };
  const ranked = rank([failed, ok]);
  assert.equal(ranked[ranked.length - 1].model.displayName, "FAILED");
});
