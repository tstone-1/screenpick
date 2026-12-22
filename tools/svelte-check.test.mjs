// Run with node --test tools/svelte-check.test.mjs (part of npm run test:unit).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkVerdict } from "./svelte-check-verdict.mjs";

const START = '1797947303156 START "/work/screenpick"\n';
const CLEAN = "1797947303159 COMPLETED 618 FILES 0 ERRORS 0 WARNINGS 0 FILES_WITH_PROBLEMS\n";

test("a run that finished without errors passes, warnings included", () => {
  assert.equal(checkVerdict(0, START + CLEAN), 0);
  assert.equal(checkVerdict(0, START + CLEAN.replace("0 WARNINGS", "3 WARNINGS")), 0);
});

test("an exit code of 0 fails when the run never said it finished", () => {
  assert.equal(checkVerdict(0, ""), 1);
  assert.equal(checkVerdict(0, START), 1);
});

test("an exit code of 0 fails when it contradicts the summary", () => {
  assert.equal(checkVerdict(0, START + CLEAN.replace("0 ERRORS", "10 ERRORS")), 1);
  assert.equal(checkVerdict(0, START + CLEAN.replace("618 FILES", "0 FILES")), 1);
});

test("a failing exit code is kept, and a run ended by a signal fails", () => {
  assert.equal(checkVerdict(2, START + CLEAN), 2);
  assert.equal(checkVerdict(null, START + CLEAN), 1);
});

test("npm run typecheck runs both passes through the wrapper", () => {
  const { scripts } = JSON.parse(readFileSync("package.json", "utf8"));
  const wrapped = "node tools/svelte-check.mjs --tsconfig ./tsconfig.json";
  assert.equal(scripts.typecheck, `svelte-kit sync && ${wrapped} --tsgo && ${wrapped}`);
  assert.match(scripts.check, /^npm run typecheck &&/);
});
