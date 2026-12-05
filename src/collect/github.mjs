// GitHub numbers through the `gh` CLI. Read-only: contributions, merged pull requests in
// other people's public repositories, and the releases of one repository.
import { spawnSync } from "node:child_process";

// Runs `gh api <args>` and returns the parsed JSON.
export function ghApi(args) {
  const r = spawnSync("gh", ["api", ...args], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
  if (r.error?.code === "ENOENT") {
    throw new Error("The GitHub CLI (gh) is not installed. Install it from https://cli.github.com and run `gh auth login`.");
  }
  if (r.status !== 0) {
    const msg = (r.stderr || r.stdout || "").trim();
    if (/auth login|not logged in|authentication/i.test(msg)) {
      throw new Error("The GitHub CLI is not signed in. Run `gh auth login` and try again.");
    }
    const error = new Error(`gh api ${args.filter((a) => !a.startsWith("-")).join(" ").slice(0, 80)} failed: ${msg}`);
    error.notFound = /HTTP 404|Not Found/i.test(msg);
    throw error;
  }
  return JSON.parse(r.stdout);
}

const CONTRIBUTIONS = `query($login:String!,$from:DateTime!,$to:DateTime!){
  user(login:$login){
    organizations(first:100){nodes{login}}
    contributionsCollection(from:$from,to:$to){
      contributionCalendar{totalContributions weeks{contributionDays{date contributionCount}}}
    }
  }
}`;

// Pages of a list endpoint until a short page.
function pages(gh, path, extra = []) {
  const all = [];
  for (let page = 1; page <= 30; page++) {
    const sep = path.includes("?") ? "&" : "?";
    const res = gh([`${path}${sep}per_page=100&page=${page}`, ...extra]);
    const items = Array.isArray(res) ? res : res.items;
    all.push(...items);
    if (items.length < 100) break;
  }
  return all;
}

export function yearBounds(year, now) {
  const thisYear = now.getUTCFullYear();
  if (year > thisYear) throw new Error(`The year ${year} has not started yet.`);
  const from = `${year}-01-01T00:00:00Z`;
  const to = year === thisYear ? now.toISOString().replace(/\.\d+Z$/, "Z") : `${year}-12-31T23:59:59Z`;
  return { from, to };
}

export function collectContributions(gh, user, year, now) {
  const { from, to } = yearBounds(year, now);
  const res = gh(["graphql", "-f", `query=${CONTRIBUTIONS}`, "-f", `login=${user}`, "-f", `from=${from}`, "-f", `to=${to}`]);
  const u = res.data.user;
  const c = u.contributionsCollection;
  const weeks = c.contributionCalendar.weeks.map((w) => w.contributionDays.map((d) => d.contributionCount));
  return {
    contributions: c.contributionCalendar.totalContributions,
    weeks,
    orgs: u.organizations.nodes.map((o) => o.login),
  };
}

// Merged pull requests in public repositories of other people. Only public repositories are
// searched, and each repository is looked up again: one that is not public never reaches the result.
export function collectUpstream(gh, user, year, orgs) {
  const q = `is:pr is:merged is:public author:${user} merged:${year}-01-01..${year}-12-31`;
  const items = pages(gh, `search/issues?q=${encodeURIComponent(q)}`);
  const own = new Set([user.toLowerCase(), ...orgs.map((o) => o.toLowerCase())]);
  const byRepo = new Map();
  for (const it of items) {
    const repo = it.repository_url.replace(/^.*\/repos\//, "");
    if (own.has(repo.split("/")[0].toLowerCase())) continue;
    byRepo.set(repo, (byRepo.get(repo) ?? 0) + 1);
  }
  const counts = new Map();
  for (const [repo, count] of byRepo) {
    let info;
    try {
      info = gh([`repos/${repo}`]);
    } catch (e) {
      if (e.notFound) continue;
      throw e;
    }
    if (info.private === false) counts.set(repo, count);
  }
  const ranked = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return {
    merged: ranked.reduce((s, [, c]) => s + c, 0),
    topRepo: ranked.length ? { name: ranked[0][0], count: ranked[0][1] } : null,
  };
}

export function collectProduct(gh, repo, year, { productName, productNote }) {
  const info = gh([`repos/${repo}`]);
  const list = pages(gh, `repos/${repo}/releases`)
    .filter((r) => !r.draft && r.published_at && new Date(r.published_at).getUTCFullYear() === year)
    .sort((a, b) => Date.parse(a.published_at) - Date.parse(b.published_at))
    .map((r) => ({
      tag: r.tag_name,
      date: r.published_at.slice(0, 10),
      downloads: (r.assets ?? []).reduce((s, a) => s + a.download_count, 0),
    }));
  return {
    name: productName || repo.split("/").pop(),
    note: productNote || "",
    stars: info.stargazers_count,
    downloads: list.reduce((s, r) => s + r.downloads, 0),
    first: list[0] ? { tag: list[0].tag, date: list[0].date } : null,
    latest: list.at(-1) ? { tag: list.at(-1).tag, date: list.at(-1).date } : null,
    list,
  };
}

// Returns { github, product } for numbers.json; product is null when the config names no repository.
export function collectGithub({ year, config, now = new Date() }, gh = ghApi) {
  const cfg = config.github ?? {};
  const user = cfg.user || gh(["user"]).login;
  const c = collectContributions(gh, user, year, now);
  const upstream = collectUpstream(gh, user, year, c.orgs);
  const github = { contributions: c.contributions, weeks: c.weeks, upstream };
  const product = cfg.product ? collectProduct(gh, cfg.product, year, cfg) : null;
  return { github, product, user };
}
