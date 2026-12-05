// Token counts from the local logs of coding agents. Read-only. Only numbers are kept:
// no prompt text, session name or project folder ever leaves this file.
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const AGENT_SOURCES = ["claude-code", "codex", "opencode", "gemini"];

// "claude-opus-5-5" -> "Claude Opus 5.5", "gpt-6.1-sol" -> "GPT-6.1 Sol", one rule for every name.
export function modelName(raw) {
  const s = String(raw).toLowerCase().replace(/^.*\//, "").replace(/[:[].*$/, "").trim();
  const parts = s.split("-").filter((t) => t && !/^\d{8}$/.test(t) && t !== "latest");
  const words = [];
  for (const t of parts) {
    if (/^\d{1,2}$/.test(t) && /^\d+(\.\d+)*$/.test(words.at(-1) ?? "x")) words[words.length - 1] += `.${t}`;
    else words.push(t);
  }
  const cap = (w) => (w === "gpt" ? "GPT" : w.charAt(0).toUpperCase() + w.slice(1));
  const [head, ...rest] = words.map(cap);
  if (head === "GPT" && /^\d/.test(rest[0] ?? "")) return [`GPT-${rest[0]}`, ...rest.slice(1)].join(" ");
  return [head, ...rest].join(" ");
}

export function modelFamily(raw) {
  const s = String(raw).toLowerCase();
  if (/claude|opus|sonnet|haiku|fable/.test(s)) return "claude";
  if (/gpt|codex|(^|\/)o\d/.test(s)) return "gpt";
  if (/gemini/.test(s)) return "gemini";
  return "other";
}

function* filesUnder(dir, extensions) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* filesUnder(p, extensions);
    else if (extensions.some((x) => e.name.endsWith(x))) yield p;
  }
}

// The configured directory and the default one are both read when they differ (compared by real path).
function profileDirs(configured, fallback) {
  const out = [];
  const seen = new Set();
  for (const dir of [configured, fallback]) {
    if (!dir || !existsSync(dir)) continue;
    const real = realpathSync(dir);
    if (seen.has(real)) continue;
    seen.add(real);
    out.push(dir);
  }
  return out;
}

// Each reader calls add(model, day, tokens) and returns the number of records it counted,
// or null when the source is not on this machine.
function readClaudeCode({ home, env }, year, add) {
  const dirs = profileDirs(env.CLAUDE_CONFIG_DIR, join(home, ".claude")).map((d) => join(d, "projects")).filter(existsSync);
  if (!dirs.length) return null;
  const seen = new Set();
  let n = 0;
  for (const dir of dirs) {
    for (const file of filesUnder(dir, [".jsonl"])) {
      for (const line of readFileSync(file, "utf8").split("\n")) {
        if (!line.includes('"usage"')) continue;
        let rec;
        try {
          rec = JSON.parse(line);
        } catch {
          continue;
        }
        const msg = rec.message;
        const u = msg?.usage;
        if (!u || typeof rec.timestamp !== "string" || !rec.timestamp.startsWith(`${year}-`)) continue;
        if (!msg.model || msg.model.startsWith("<")) continue;
        if (msg.id) {
          if (seen.has(msg.id)) continue;
          seen.add(msg.id);
        }
        const tokens = (u.input_tokens ?? 0) + (u.output_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
        if (tokens > 0) {
          add(msg.model, rec.timestamp.slice(0, 10), tokens);
          n++;
        }
      }
    }
  }
  return n;
}

// node:sqlite is loaded only here, so everything else works without it (it needs Node 22.13+).
async function openReadOnly(file) {
  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import("node:sqlite"));
  } catch {
    throw Object.assign(new Error("node:sqlite is not available"), { needsNewerNode: true });
  }
  return new DatabaseSync(file, { readOnly: true });
}

async function readCodex({ home, env }, year, add) {
  const dirs = profileDirs(env.CODEX_HOME, join(home, ".codex"));
  const from = Date.UTC(year, 0, 1) / 1000;
  const to = Date.UTC(year + 1, 0, 1) / 1000;
  // A thread can be in the logs of more than one profile: one entry per id, the larger count wins.
  const threads = new Map();
  let found = false;
  for (const dir of dirs) {
    const states = readdirSync(dir)
      .map((f) => f.match(/^state_(\d+)\.sqlite$/))
      .filter(Boolean)
      .sort((a, b) => Number(b[1]) - Number(a[1]));
    if (!states.length) continue;
    found = true;
    const db = await openReadOnly(join(dir, states[0][0]));
    try {
      const rows = db
        .prepare(
          `SELECT id, model, date(created_at, 'unixepoch') AS day, tokens_used AS tokens
           FROM threads WHERE created_at >= ? AND created_at < ? AND tokens_used > 0`,
        )
        .all(from, to);
      for (const r of rows) if (!threads.has(r.id) || threads.get(r.id).tokens < r.tokens) threads.set(r.id, r);
    } finally {
      db.close();
    }
  }
  if (!found) return null;
  for (const r of threads.values()) add(r.model, r.day, r.tokens);
  return threads.size;
}

// OpenCode keeps one row per message in opencode.db; an assistant message carries
// tokens { input, output, reasoning, cache: { read, write } }.
async function readOpenCode({ home, env }, year, add) {
  const dirs = profileDirs(env.XDG_DATA_HOME && join(env.XDG_DATA_HOME, "opencode"), join(home, ".local", "share", "opencode"))
    .map((d) => join(d, "opencode.db"))
    .filter(existsSync);
  if (!dirs.length) return null;
  const from = Date.UTC(year, 0, 1);
  const to = Date.UTC(year + 1, 0, 1);
  const seen = new Set();
  for (const file of dirs) {
    const db = await openReadOnly(file);
    try {
      const rows = db
        .prepare(
          `SELECT id, json_extract(data, '$.modelID') AS model, date(time_created / 1000, 'unixepoch') AS day,
                  COALESCE(json_extract(data, '$.tokens.input'), 0) + COALESCE(json_extract(data, '$.tokens.output'), 0)
                  + COALESCE(json_extract(data, '$.tokens.reasoning'), 0) + COALESCE(json_extract(data, '$.tokens.cache.read'), 0)
                  + COALESCE(json_extract(data, '$.tokens.cache.write'), 0) AS tokens
           FROM message
           WHERE time_created >= ? AND time_created < ? AND json_extract(data, '$.role') = 'assistant'
             AND json_extract(data, '$.tokens') IS NOT NULL`,
        )
        .all(from, to);
      for (const r of rows) {
        if (seen.has(r.id) || !(r.tokens > 0)) continue;
        seen.add(r.id);
        add(r.model, r.day, r.tokens);
      }
    } catch (e) {
      if (!/no such table/.test(e.message)) throw e;
    } finally {
      db.close();
    }
  }
  return seen.size;
}

// Gemini CLI writes chats as ~/.gemini/tmp/<project>/chats/*.jsonl (older versions: *.json).
// A message of type "gemini" carries tokens { input, output, cached, thoughts, tool, total };
// input already includes cached, so cached is not added again.
function readGemini({ home }, year, add) {
  const root = join(home, ".gemini", "tmp");
  if (!existsSync(root)) return null;
  const messages = new Map();
  const take = (m) => {
    if (m && typeof m === "object" && m.type === "gemini" && m.id && m.tokens) messages.set(m.id, m);
  };
  for (const project of readdirSync(root, { withFileTypes: true })) {
    const chats = join(root, project.name, "chats");
    if (!project.isDirectory() || !existsSync(chats)) continue;
    for (const file of filesUnder(chats, [".jsonl", ".json"])) {
      const parse = (t) => {
        try {
          return JSON.parse(t);
        } catch {
          return null;
        }
      };
      const text = readFileSync(file, "utf8");
      const records = file.endsWith(".jsonl") ? text.split("\n").map(parse) : [parse(text)];
      for (const rec of records) {
        if (!rec) continue;
        take(rec);
        for (const m of rec.$set?.messages ?? rec.messages ?? []) take(m);
      }
    }
  }
  for (const m of messages.values()) {
    if (typeof m.timestamp !== "string" || !m.timestamp.startsWith(`${year}-`)) continue;
    const t = m.tokens;
    const tokens = (t.input ?? 0) + (t.output ?? 0) + (t.thoughts ?? 0) + (t.tool ?? 0);
    if (tokens > 0) add(m.model, m.timestamp.slice(0, 10), tokens);
  }
  return messages.size;
}

const READERS = { "claude-code": readClaudeCode, codex: readCodex, opencode: readOpenCode, gemini: readGemini };

// Returns { agents, status }: agents is the block for numbers.json (null when nothing was found),
// status maps each requested source to { found, tokens }.
export async function collectAgents({ year, sources = AGENT_SOURCES, home = homedir(), env = process.env }) {
  const byModel = new Map();
  const byMonth = new Map();
  let firstDay = null;
  let total = 0;
  const status = {};
  for (const source of sources) {
    const read = READERS[source];
    if (!read) throw new Error(`Unknown agent source "${source}". Known: ${AGENT_SOURCES.join(", ")}.`);
    let sourceTokens = 0;
    const add = (model, day, tokens) => {
      tokens = Number(tokens);
      sourceTokens += tokens;
      total += tokens;
      const key = model ? modelName(model) : null;
      const family = model ? modelFamily(model) : "other";
      if (key) byModel.set(key, { tokens: (byModel.get(key)?.tokens ?? 0) + tokens, family });
      else byModel.set("", { tokens: (byModel.get("")?.tokens ?? 0) + tokens, family });
      byMonth.set(day.slice(0, 7), (byMonth.get(day.slice(0, 7)) ?? 0) + tokens);
      if (!firstDay || day < firstDay) firstDay = day;
    };
    try {
      const count = await read({ home, env }, year, add);
      status[source] = { found: count !== null, tokens: sourceTokens };
    } catch (e) {
      if (!e.needsNewerNode) throw e;
      status[source] = { found: false, tokens: 0, note: "needs Node 22.13+" };
    }
  }
  if (total === 0) return { agents: null, status };

  const families = { claude: 0, gpt: 0, gemini: 0, other: 0 };
  for (const { tokens, family } of byModel.values()) families[family] += tokens;
  const models = [...byModel]
    .filter(([name]) => name)
    .sort((a, b) => b[1].tokens - a[1].tokens)
    .slice(0, 5)
    .map(([name, { tokens }]) => ({ name, tokens }));
  const monthly = Array.from({ length: 12 }, (_, i) => {
    const month = `${year}-${String(i + 1).padStart(2, "0")}`;
    return { month, tokens: byMonth.get(month) ?? 0 };
  });
  return { agents: { tokens: total, firstDay, monthly, models, families }, status };
}
