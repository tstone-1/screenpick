// Run with node --test tools/agents-md.test.mjs (part of npm run test:unit).
// AGENTS.md is loaded into every agent session together with the maintainer's global
// instructions, which leave a repo about 30,000 characters. Long entries belong in
// docs/lessons.md, with one `- *Title* - hook` index line in AGENTS.md.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const MAX_CHARS = 25_000;
const agents = readFileSync("AGENTS.md", "utf8");
const corpus = readFileSync("docs/lessons.md", "utf8");

const titles = [...agents.matchAll(/^- \*(?!\*)(.+?)\*(?!\*) - /gm)].map((m) => m[1]);
const headings = [...corpus.matchAll(/^## (.+?)\s*$/gm)].map((m) => m[1]);

test(`AGENTS.md stays under ${MAX_CHARS} characters`, () => {
  assert.ok(
    agents.length <= MAX_CHARS,
    `AGENTS.md has ${agents.length} characters; move entries into docs/lessons.md`,
  );
});

test("the index and docs/lessons.md are not empty", () => {
  assert.ok(titles.length > 0, "AGENTS.md has no `- *Title* - hook` index lines");
  assert.ok(headings.length > 0, "docs/lessons.md has no `## ` headings");
});

test("every index line names a heading in docs/lessons.md", () => {
  const missing = titles.filter((t) => !headings.includes(t));
  assert.deepEqual(missing, []);
});

test("every heading in docs/lessons.md has an index line", () => {
  const orphans = headings.filter((h) => !titles.includes(h));
  assert.deepEqual(orphans, []);
});
