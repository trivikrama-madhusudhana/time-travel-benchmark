// The sealed phase must have no path to reality: nothing that runs before
// scoring may import actual-result.mjs. This test enforces the invariant the
// source comments promise.
import { test } from "node:test";
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

const SEALED = [
  "src/mcp-server.mjs",
  "src/run-model.mjs",
  "src/run-experiment.mjs",
  "src/run-gpt-api.mjs",
  "src/models.mjs",
  "src/schema.mjs",
];

test("sealed modules never import the actual result", () => {
  for (const rel of SEALED) {
    const text = readFileSync(join(ROOT, rel), "utf8");
    for (const line of text.split("\n")) {
      const code = line.split("//")[0]; // ignore comments
      assert.ok(
        !/actual-result/.test(code),
        `${rel} references actual-result.mjs outside a comment: ${line.trim()}`
      );
    }
  }
});

test("the prompt does not contain the outcome", () => {
  const prompt = readFileSync(join(ROOT, "src", "prompt.md"), "utf8").toLowerCase();
  assert.ok(!prompt.includes("spain 1-0"), "prompt leaks the final score");
  assert.ok(!/spain (beat|won|defeated)/.test(prompt), "prompt leaks the champion");
});
