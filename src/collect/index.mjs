// Builds numbers.json from the collectors and the settings, and describes what each card got.
import { planScenes, formatCount } from "../build.mjs";
import { collectAgents } from "./agents.mjs";
import { collectGithub } from "./github.mjs";

const weeklyNumbers = (weekly) => weekly.map((w) => (typeof w === "number" ? w : w?.impressions ?? 0));

function linkedinBlock(cfg, year, now) {
  if (!cfg || typeof cfg.impressions !== "number") return null;
  const to = year === now.getUTCFullYear() ? now.toISOString().slice(0, 10) : `${year}-12-31`;
  return {
    from: `${year}-01-01`,
    to,
    impressions: cfg.impressions,
    peopleReached: cfg.peopleReached ?? null,
    topPost: { impressions: cfg.topPost?.impressions ?? null, note: cfg.topPost?.note ?? "" },
    weekly: weeklyNumbers(cfg.weekly ?? []),
  };
}

// Returns { numbers, rows, statuses }. rows: [card, number, source, inVideo] for the table.
export async function collect({ config, year, now = new Date() }, deps = {}) {
  const gh = deps.collectGithub ?? collectGithub;
  const agentReader = deps.collectAgents ?? collectAgents;
  const { github, product, user } = gh({ year, config, now });
  const { agents, status } = await agentReader({ year, sources: config.agents?.sources });
  const numbers = {
    year,
    name: config.name,
    url: config.url || null,
    frozenAt: now.toISOString().replace(/\.\d+Z$/, ""),
  };
  const li = linkedinBlock(config.linkedin, year, now);
  if (li) numbers.linkedin = li;
  numbers.github = github;
  if (product) numbers.product = product;
  if (agents) numbers.agents = agents;

  let inVideo = [];
  try {
    inVideo = planScenes(numbers);
  } catch {
    // nothing to show: every row says "no"
  }
  const num = (v) => (v == null ? "-" : v.toLocaleString("en-US"));
  const ghSource = `gh api (${user})`;
  const rows = [
    ["L1 LinkedIn impressions", num(li?.impressions), "config", inVideo.includes("L1")],
    ["L2 top post", num(li?.topPost.impressions), "config", inVideo.includes("L2")],
    ["M1 product releases", product ? num(product.list.length) : "-", product ? `gh api (${config.github.product})` : "no product", inVideo.includes("M1")],
    ["M2 downloads or stars", product ? num(product.downloads || product.stars) : "-", product ? `gh api (${config.github.product})` : "no product", inVideo.includes("M2")],
    ["G1 contributions (as on your profile)", num(github.contributions), ghSource, inVideo.includes("G1")],
    ["   merged upstream PRs", num(github.upstream.merged), ghSource, inVideo.includes("G1")],
    ["T1 tokens", agents ? formatCount(agents.tokens) : "-", "local logs", inVideo.includes("T1")],
    ["T2 top models", agents ? agents.models.map((m) => m.name).slice(0, 2).join(", ") : "-", "local logs", inVideo.includes("T2")],
  ];
  const statuses = Object.entries(status).map(([source, s]) => [
    `   agent log: ${source}`,
    s.found ? formatCount(s.tokens) : s.note ?? "not found",
    s.found ? "local logs" : "-",
    null,
  ]);
  return { numbers, rows: [...rows, ...statuses], inVideo };
}

export function formatTable(rows) {
  const head = ["Card", "Number", "Source", "In video"];
  const body = rows.map(([a, b, c, d]) => [a, String(b), c, d === null ? "" : d ? "yes" : "no"]);
  const w = head.map((h, i) => Math.max(h.length, ...body.map((r) => r[i].length)));
  const line = (r) => r.map((c, i) => c.padEnd(w[i])).join("  ").trimEnd();
  return [line(head), line(w.map((n) => "-".repeat(n))), ...body.map(line)].join("\n");
}
