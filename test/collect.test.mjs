import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { collectAgents, modelFamily, modelName } from "../src/collect/agents.mjs";
import { collectGithub } from "../src/collect/github.mjs";

const fixture = (name) => new URL(`./fixtures/${name}`, import.meta.url);
const recorded = JSON.parse(readFileSync(fixture("github.json"), "utf8"));

// Answers like the GitHub API, from the recorded responses; the search honours its query like the real one.
function fakeGh(args) {
  const path = args[0];
  if (path === "user") return recorded.user;
  if (path === "graphql") return recorded.graphql;
  if (path.startsWith("search/issues")) {
    assert.match(decodeURIComponent(path), /is:public/, "the search must be limited to public repositories");
    return { items: recorded.search };
  }
  const releases = path.match(/^repos\/(.+)\/releases/);
  if (releases) return recorded.releases;
  const repo = recorded.repos[path.replace(/^repos\//, "")];
  if (!repo) throw Object.assign(new Error("Not Found"), { notFound: true });
  return repo;
}

test("Claude Code: a repeated message id is counted once, other years are dropped", async () => {
  const { agents, status } = await collectAgents({
    year: 2026,
    sources: ["claude-code"],
    home: fileURLToPathSafe(fixture("home")),
    env: {},
  });
  // msg_a1 once: 100 + 200 + 1000 + 50; msg_a2: 10 + 20 + 300. The 2025 record and the synthetic one are out.
  assert.equal(agents.tokens, 1350 + 330);
  assert.equal(status["claude-code"].found, true);
  assert.equal(agents.firstDay, "2026-03-02");
  assert.deepEqual(agents.models.map((m) => m.name), ["Claude Opus 5.5", "Claude Sonnet 5.5"]);
  assert.equal(agents.monthly[2].tokens, 1680);
});

test("a source that is not on the disk is reported as not found, the rest still counts", async () => {
  const { agents, status } = await collectAgents({
    year: 2026,
    sources: ["claude-code", "codex", "omp"],
    home: fileURLToPathSafe(fixture("home")),
    env: {},
  });
  assert.equal(status.codex.found, false);
  assert.equal(status.omp.found, false);
  assert.equal(agents.tokens, 1680);
});

test("GitHub: a private repository never reaches the result, own and organisation repositories are excluded", () => {
  const { github, product } = collectGithub(
    { year: 2026, config: { github: { product: "demouser/tool", productName: "Demo Tool" } }, now: new Date("2026-12-05T10:00:00Z") },
    fakeGh,
  );
  assert.equal(github.upstream.merged, 3);
  assert.deepEqual(github.upstream.topRepo, { name: "acme/public-lib", count: 2 });
  assert.ok(!JSON.stringify(github).includes("private-repo"));
  assert.equal(github.contributions, 21);
  assert.equal(product.list.length, 2, "last year's release and the draft are not counted");
  assert.equal(product.downloads, 35);
  assert.deepEqual([product.first.tag, product.latest.tag], ["v1.0.0", "v1.1.0"]);
});

test("model names come from one rule", () => {
  assert.equal(modelName("claude-opus-5-5"), "Claude Opus 5.5");
  assert.equal(modelName("gpt-6.1-sol"), "GPT-6.1 Sol");
  assert.equal(modelName("claude-haiku-4-5-20251001"), "Claude Haiku 4.5");
  assert.equal(modelName("gemini-2.5-pro"), "Gemini 2.5 Pro");
  assert.equal(modelName("vendor/gpt-4o-mini"), "GPT-4o Mini");
  assert.equal(modelFamily("claude-sonnet-5"), "claude");
  assert.equal(modelFamily("gpt-6-sol"), "gpt");
});

function fileURLToPathSafe(url) {
  return decodeURIComponent(url.pathname).replace(/\/$/, "");
}
