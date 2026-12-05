import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
    sources: ["claude-code", "codex", "opencode", "gemini"],
    home: fileURLToPathSafe(fixture("home")),
    env: {},
  });
  assert.equal(status.codex.found, false);
  assert.equal(status.opencode.found, false);
  assert.equal(status.gemini.found, false);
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

const claudeLine = (id, ts, tokens) =>
  JSON.stringify({ type: "assistant", timestamp: ts, message: { id, model: "claude-opus-5-5", usage: { input_tokens: tokens, output_tokens: 0 } } });

test("Claude Code: two profile directories share one set of message ids", async () => {
  const root = mkdtempSync(join(tmpdir(), "yw-claude-"));
  const a = join(root, "profile-a", "projects", "p");
  const b = join(root, "home", ".claude", "projects", "p");
  mkdirSync(a, { recursive: true });
  mkdirSync(b, { recursive: true });
  writeFileSync(join(a, "s.jsonl"), `${claudeLine("m1", "2026-02-01T00:00:00Z", 100)}\n${claudeLine("m2", "2026-02-02T00:00:00Z", 50)}\n`);
  writeFileSync(join(b, "s.jsonl"), `${claudeLine("m2", "2026-02-02T00:00:00Z", 50)}\n${claudeLine("m3", "2026-02-03T00:00:00Z", 7)}\n`);
  const { agents } = await collectAgents({
    year: 2026,
    sources: ["claude-code"],
    home: join(root, "home"),
    env: { CLAUDE_CONFIG_DIR: join(root, "profile-a") },
  });
  assert.equal(agents.tokens, 157);
});

test("Codex: two profile directories with overlapping threads are not counted twice, the larger count wins", async (t) => {
  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import("node:sqlite"));
  } catch {
    return t.skip("node:sqlite needs Node 22.13+");
  }
  const root = mkdtempSync(join(tmpdir(), "yw-codex-"));
  const make = (dir, state, rows) => {
    mkdirSync(dir, { recursive: true });
    const db = new DatabaseSync(join(dir, state));
    db.exec("CREATE TABLE threads (id TEXT PRIMARY KEY, model TEXT, created_at INTEGER, tokens_used INTEGER)");
    const ins = db.prepare("INSERT INTO threads VALUES (?, ?, ?, ?)");
    for (const r of rows) ins.run(...r);
    db.close();
  };
  const t0 = Date.UTC(2026, 4, 1) / 1000;
  make(join(root, "profile"), "state_5.sqlite", [["t1", "gpt-6-sol", t0, 100], ["t2", "gpt-6-sol", t0, 40]]);
  make(join(root, "home", ".codex"), "state_5.sqlite", [["t1", "gpt-6-sol", t0, 120], ["t2", "gpt-6-sol", t0, 40], ["t3", "gpt-6-sol", t0, 5]]);
  const { agents, status } = await collectAgents({
    year: 2026,
    sources: ["codex"],
    home: join(root, "home"),
    env: { CODEX_HOME: join(root, "profile") },
  });
  assert.equal(agents.tokens, 165);
  assert.equal(status.codex.found, true);
});

test("OpenCode: ids repeated across data directories are counted once, only assistant messages of the year", async (t) => {
  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import("node:sqlite"));
  } catch {
    return t.skip("node:sqlite needs Node 22.13+");
  }
  const root = mkdtempSync(join(tmpdir(), "yw-opencode-"));
  const make = (dir, rows) => {
    mkdirSync(dir, { recursive: true });
    const db = new DatabaseSync(join(dir, "opencode.db"));
    db.exec("CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT)");
    const ins = db.prepare("INSERT INTO message VALUES (?, 's', ?, ?, ?)");
    for (const [id, when, data] of rows) ins.run(id, when, when, JSON.stringify(data));
    db.close();
  };
  const assistant = (model, input, output, reasoning, read, write) => ({
    role: "assistant",
    modelID: model,
    tokens: { input, output, reasoning, cache: { read, write } },
  });
  const may = Date.UTC(2026, 4, 2);
  make(join(root, "xdg", "opencode"), [
    ["m1", may, assistant("big-model", 100, 10, 5, 1000, 50)],
    ["m2", may, { role: "user", time: { created: may } }],
    ["old", Date.UTC(2025, 11, 31), assistant("big-model", 999, 999, 999, 999, 999)],
  ]);
  make(join(root, "home", ".local", "share", "opencode"), [
    ["m1", may, assistant("big-model", 100, 10, 5, 1000, 50)],
    ["m3", may, assistant("small-model", 1, 2, 3, 4, 5)],
  ]);
  const { agents, status } = await collectAgents({
    year: 2026,
    sources: ["opencode"],
    home: join(root, "home"),
    env: { XDG_DATA_HOME: join(root, "xdg") },
  });
  assert.equal(agents.tokens, 1165 + 15);
  assert.equal(status.opencode.found, true);
  assert.deepEqual(agents.models.map((m) => m.name), ["Big Model", "Small Model"]);
});

test("Gemini CLI: a message seen in several records and files is counted once, cached input is not added twice", async () => {
  const home = mkdtempSync(join(tmpdir(), "yw-gemini-"));
  const chats = join(home, ".gemini", "tmp", "project-one", "chats");
  mkdirSync(chats, { recursive: true });
  const msg = (id, ts, tokens) => ({ id, timestamp: ts, type: "gemini", content: "x", model: "gemini-2.5-pro", tokens });
  const a = msg("g1", "2026-08-04T10:00:00.000Z", { input: 1000, output: 100, cached: 700, thoughts: 50, tool: 10, total: 1160 });
  const b = msg("g2", "2026-08-05T10:00:00.000Z", { input: 20, output: 5, cached: 0, total: 25 });
  const old = msg("g0", "2025-08-05T10:00:00.000Z", { input: 9999, output: 1, cached: 0, total: 10000 });
  const lines = [
    { sessionId: "s", projectHash: "h", kind: "main" },
    { id: "u1", timestamp: "2026-08-04T09:59:00.000Z", type: "user", content: [{ text: "hi" }] },
    a,
    { $set: { messages: [a, b, old] } },
  ];
  writeFileSync(join(chats, "session-1.jsonl"), `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
  writeFileSync(join(chats, "session-0.json"), JSON.stringify({ sessionId: "s", messages: [b] }));
  const { agents, status } = await collectAgents({ year: 2026, sources: ["gemini"], home, env: {} });
  assert.equal(agents.tokens, 1160 + 25);
  assert.equal(status.gemini.found, true);
  assert.equal(agents.firstDay, "2026-08-04");
  assert.equal(agents.families.gemini, 1185);
});
