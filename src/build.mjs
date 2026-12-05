// numbers.json -> scene data and time grid.
// Copies the film/ template into a work directory, fills the scenes that the numbers
// support, drops the rest and writes the scene slots and the time grid into index.html.
// A caption is always derived from the numbers: nothing is typed by hand in film/.
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const FILM = new URL("../film/", import.meta.url);

const NOTE_MAX = 40;
const LEFT = 92;
const WIDTH = 896;
const FRAME_W = 1080;
const FPS = 30;
const WIPE_S = 0.4;
const TAIL_S = 1.5;
export const DEFAULT_BPM = 120;
const MAX_FILM_S = 60;

export const MIDDLE_SCENES = ["L1", "L2", "M1", "M2", "G1", "T1", "T2"];

const num = (v) => v.toLocaleString("en-US");
const pad = (i, w = 2) => String(i).padStart(w, "0");
const px = (v) => `${Math.round(v * 100) / 100}px`;
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const day = (iso) =>
  new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const daysBetween = (a, b) => Math.round((Date.parse(b.slice(0, 10)) - Date.parse(a.slice(0, 10))) / 864e5);
const monthName = (ym) => new Date(`${ym}-01T00:00:00Z`).toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });
// Written times are cut down to 0.1 ms, never rounded up: a start written past its frame shows a frame late.
const seconds = (s) => Math.floor(s * 1e4 + 1e-6) / 1e4;
const onFrame = (s) => Math.round(s * FPS) / FPS;
// "1 star", "2 stars": one rule for every caption and tile.
const plural = (n, word) => (n === 1 ? word : `${word}s`);
const positive = (v) => typeof v === "number" && v > 0;

// One rule for every abbreviated number: under 1,000 as is; then K, M, B. 100 and above whole,
// 10 to 99 whole, under 10 with one decimal: 9.3B, 38B, 28M, 4.7K, 168K.
export function formatCount(v) {
  if (v < 1000) return String(Math.round(v));
  const units = [[1e3, "K"], [1e6, "M"], [1e9, "B"]];
  let i = v >= 1e9 ? 2 : v >= 1e6 ? 1 : 0;
  let x = v / units[i][0];
  if (Math.round(x) >= 1000 && i < 2) {
    i += 1;
    x = v / units[i][0];
  }
  const r = Math.round(x * 10) / 10;
  return `${r >= 10 ? Math.round(x) : r.toFixed(1)}${units[i][1]}`;
}

// ---- which cards the numbers support ----
const L1 = (n) => positive(n.linkedin?.impressions);
const productReleases = (n) => n.product?.list?.length ?? 0;
const CARDS = {
  L1,
  L2: (n) => L1(n) && positive(n.linkedin.topPost?.impressions),
  M1: (n) => productReleases(n) >= 2,
  M2: (n) => positive(n.product?.downloads) || positive(n.product?.stars),
  G1: (n) => positive(n.github?.contributions),
  T1: (n) => positive(n.agents?.tokens),
  T2: (n) => positive(n.agents?.tokens) && (n.agents?.models?.length ?? 0) > 0,
};

// The scenes of the film in order: the cover, every card the numbers support, the finish.
export function planScenes(n) {
  const cards = MIDDLE_SCENES.filter((id) => CARDS[id](n));
  if (!cards.length) {
    throw new Error("No numbers to show. Fill in at least one of: linkedin.impressions, github, product, agents.");
  }
  return ["K1", ...cards, "E1"];
}

// ---- time grid ----
// A scene is a whole number of beats. The number is the one that lands closest to the target length
// inside the allowed range: 3.5-4.5 s, T2 5-6.5 s, E1 at least 5 s (its last 1.5 s hold still).
const SCENE_RULES = {
  K1: { target: 3.77, lo: 3.5, hi: 4.5 },
  T2: { target: 6, lo: 5, hi: 6.5 },
  E1: { target: 6, lo: 5, hi: 8 },
};
const ORDINARY = { target: 4.5, lo: 3.5, hi: 4.5 };

export function timeGrid(ids, bpm) {
  assert.ok(bpm > 0, "tempo must be positive");
  const beat = 60 / bpm;
  let beats = 0;
  const grid = ids.map((id, i) => {
    const last = i === ids.length - 1;
    const { target, lo, hi } = SCENE_RULES[id] ?? ORDINARY;
    const tail = last ? TAIL_S : 0;
    let best = 0;
    for (let k = 1; k < 400; k++) {
      const d = k * beat + tail;
      if (d < lo || d > hi) continue;
      if (!best || Math.abs(d - target) < Math.abs(best * beat + tail - target)) best = k;
    }
    if (!best) throw new Error(`Tempo ${bpm} BPM cannot fit scene ${id} into ${lo}-${hi} s.`);
    const start = onFrame(beats * beat);
    beats += best;
    const end = onFrame(beats * beat + tail);
    return { id, start: seconds(start), dur: seconds(seconds(end) - seconds(start)), next: ids[i + 1], wipeFrom: i % 2 ? "right" : "bottom" };
  });
  return { beat, grid, total: seconds(grid.at(-1).start + grid.at(-1).dur) };
}

// ---- figures ----
// Columns standing on a baseline, height by square root of the value, 8 px minimum.
// A zero draws no column: the baseline stands alone.
function bars(id, values, { base, maxH, gap, labels, baseline = false, maxW = Infinity }) {
  const w = Math.min(maxW, (WIDTH - gap * (values.length - 1)) / values.length);
  const x = (i) => LEFT + i * (w + gap);
  const max = Math.sqrt(Math.max(0, ...values));
  const items = [];
  values.forEach((v, i) => {
    if (v === 0) return;
    const h = Math.max(8, Math.round((Math.sqrt(v) / max) * maxH));
    items.push(`<div id="${id}-bar-${pad(i + 1)}" class="wr-bar" style="left:${px(x(i))};width:${px(w)};height:${h}px"></div>`);
  });
  if (labels) {
    labels.forEach((text, i) =>
      items.push(`<span id="${id}-label-${pad(i + 1)}" class="wr-figlabel" style="left:${px(x(i))};width:${px(w)};top:${maxH + 18}px;text-align:center;font-size:${Math.min(36, Math.floor(w / 1.9))}px">${text}</span>`),
    );
  }
  if (baseline) {
    items.push(`<div id="${id}-baseline" style="position:absolute;left:${LEFT}px;width:${WIDTH}px;bottom:-3px;height:3px;background:currentColor"></div>`);
  }
  return `<div id="${id}-fig" class="wr-bars" style="top:${base - maxH}px;height:${maxH}px">\n${items.join("\n")}\n</div>`;
}

// Equal steps from the lower left to the upper right; the last one runs under the crop.
// The labels sit clear of the steps: the first above the steps under it, the last inside a step.
function stairs(id, count, { base, height, span, first, last }) {
  const rise = Math.floor(height / count);
  const run = Math.floor(span / count);
  const charW = 21.6;
  const steps = Array.from({ length: count }, (_, i) => {
    const h = rise * (i + 1);
    return `<div id="${id}-step-${pad(i + 1)}" class="wr-step" style="left:${LEFT + i * run}px;width:${run}px;height:${h}px"></div>`;
  });
  const top = base - rise * count;
  const firstW = first.length * charW;
  const lastW = last.length * charW;
  const under = Math.min(count, Math.ceil(firstW / run) + (run < firstW ? 1 : 0));
  const firstStepUnderLast = Math.min(count, Math.floor((FRAME_W - LEFT - lastW - LEFT) / run) + 1);
  const labels = [
    `<span id="${id}-label-first" class="wr-figlabel" data-steps="${under}" style="left:${LEFT}px;bottom:${rise * under + 16}px">${esc(first)}</span>`,
    `<span id="${id}-label-last" class="wr-figlabel is-inside" data-steps="${count - 1}" style="right:${LEFT}px;top:${rise * (count - firstStepUnderLast) + 24}px">${esc(last)}</span>`,
  ];
  return `<div id="${id}-fig" class="wr-stairs" style="top:${top}px;height:${base - top}px">\n${[...steps, ...labels].join("\n")}\n</div>`;
}

// Every day of the year in order, 26 columns, five density levels (quartiles of active days).
function dayGrid(id, values, { cols, pitch, cell, bottom }) {
  const active = values.filter((v) => v > 0).sort((a, b) => a - b);
  const cuts = [0.25, 0.5, 0.75].map((q) => active[Math.floor(q * active.length)]);
  const level = (v) => (v === 0 ? 0 : 1 + cuts.filter((c) => v > c).length);
  const rows = Math.ceil(values.length / cols);
  const left = FRAME_W - (cols * pitch - (pitch - cell));
  const top = bottom - (rows * pitch - (pitch - cell));
  const cells = values.map((v, i) => {
    const x = (i % cols) * pitch;
    const y = Math.floor(i / cols) * pitch;
    return `<div id="${id}-day-${pad(i + 1, 3)}" class="wr-cell l${level(v)}" style="left:${x}px;top:${y}px"></div>`;
  });
  // One grid row per source line keeps the scene file readable.
  const lines = Array.from({ length: rows }, (_, r) => cells.slice(r * cols, (r + 1) * cols).join(""));
  return `<div id="${id}-fig" class="wr-grid" style="left:${left}px;top:${top}px">\n${lines.join("\n")}\n</div>`;
}

// One strip across the frame: the muted whole, and over its left part the share in the accent colour.
function shareStrip(id, sharePct) {
  return [
    `<div id="${id}-fig" class="wr-strip">`,
    `<div id="${id}-rest" class="wr-strip-part" style="left:0;right:0"></div>`,
    `<div id="${id}-share" class="wr-strip-part" style="left:0;width:${sharePct.toFixed(2)}%;transform-origin:0 50%"></div>`,
    `</div>`,
  ].join("\n");
}

function modelRows(id, models, { top, pitch }) {
  const max = models[0].tokens;
  const rows = models.map((m, i) => {
    const k = i + 1;
    return [
      `<div id="${id}-row-${k}" class="wr-row" style="top:${top + i * pitch}px">`,
      `<span id="${id}-rank-${k}" class="wr-rank">${k}</span>`,
      `<span id="${id}-name-${k}" class="wr-name">${esc(m.name)}</span>`,
      `<span id="${id}-value-${k}" class="wr-value">${formatCount(m.tokens)}</span>`,
      `<div id="${id}-bar-${k}" class="wr-rowbar" style="width:${px((m.tokens / max) * WIDTH)}"></div>`,
      `</div>`,
    ].join("\n");
  });
  return `<div id="${id}-fig" class="wr-rows">\n${rows.join("\n")}\n</div>`;
}

// Widest a text can get before it leaves its box: font size scaled down so the text fits `width`.
// Per-character widths are those of Inter ExtraBold (digits) and JetBrains Mono (kicker), measured on the render.
function fitSize(text, size, width, { mono = false } = {}) {
  const units = mono
    ? text.length * 0.74
    : [...text].reduce((u, c) => u + (/\d/.test(c) ? 0.58 : /[,.]/.test(c) ? 0.28 : 0.66), 0);
  return Math.min(size, Math.floor((width / units)));
}

const FAMILY_LABEL = { claude: "Claude", gpt: "GPT", gemini: "Gemini", other: "Other" };
const STRIPES = { linkedin: "#368ef5", product: "#3cc7d4", github: "#54af63", agents: "#ffffff" };
const TILE_SPOTS = [[92, 540], [548, 540], [92, 856], [548, 856]];

// ---- what goes where: scene -> { text by element id (null removes the element), figure by marker id } ----
function sceneData(n, ids) {
  const year = n.year;
  const li = n.linkedin;
  const gh = n.github;
  const pr = n.product;
  const ag = n.agents;
  const has = (id) => ids.includes(id);
  const scenes = {};

  // Cover: the spheres that made it into the film, two lines of the footnote, one stripe each.
  const spheres = [
    has("L1") && ["linkedin", "LinkedIn"],
    (has("M1") || has("M2")) && ["product", pr.name],
    has("G1") && ["github", "GitHub"],
    (has("T1") || has("T2")) && ["agents", "AI agents"],
  ].filter(Boolean);
  const names = spheres.map(([, label]) => `${esc(label)}.`);
  const half = Math.ceil(names.length / 2);
  const stripes = spheres
    .map(([key], i) => `<div id="K1-stripe-${key}" style="left:${i * 100}px;background:${STRIPES[key]}"></div>`)
    .join("\n");
  scenes.K1 = {
    text: {
      "K1-kicker": esc(String(n.name ?? "").toUpperCase()),
      "K1-hero-1": `${year},`,
      "K1-note-1": names.slice(0, half).join(" "),
      "K1-note-2": names.length > 1 ? names.slice(half).join(" ") : null,
    },
    kickerWidth: FRAME_W - spheres.length * 100 - LEFT - 40,
    figures: {
      "K1-fig": `<div id="K1-fig" style="position:absolute;left:${FRAME_W - spheres.length * 100}px;top:0;width:${spheres.length * 100}px;height:385px">\n${stripes}\n</div>`,
    },
  };

  if (has("L1")) {
    const from = li.from ?? `${year}-01-01`;
    const to = li.to ?? n.frozenAt ?? `${year}-12-31`;
    scenes.L1 = {
      text: {
        "L1-hero": num(li.impressions),
        "L1-caption": `${plural(li.impressions, "impression")} in ${year}`,
        "L1-note-1": `${day(from)} to ${day(to)}`,
        "L1-note-2": positive(li.peopleReached) ? `${num(li.peopleReached)} people reached` : null,
      },
      figures: { "L1-fig": bars("L1", li.weekly ?? [], { base: 520, maxH: 330, gap: 6, baseline: true }) },
    };
  }
  if (has("L2")) {
    const top = li.topPost;
    if (top.impressions > li.impressions) throw new Error("linkedin.topPost.impressions is larger than linkedin.impressions.");
    const share = Math.round((top.impressions / li.impressions) * 1000) / 10;
    scenes.L2 = {
      text: {
        "L2-hero": num(top.impressions),
        "L2-caption": `${Math.round(share)}% of it came from one post.`,
        "L2-note-1": top.note ? esc(top.note) : null,
      },
      figures: { "L2-fig": shareStrip("L2", share) },
    };
  }
  if (has("M1")) {
    const days = Math.max(1, daysBetween(pr.first.date, pr.latest.date));
    // At most 30 steps, all of one width; the number in the frame is the real count.
    const steps = Math.min(30, pr.list.length);
    scenes.M1 = {
      text: {
        "M1-kicker": esc(pr.name.toUpperCase()),
        "M1-hero": String(pr.list.length),
        "M1-caption": `releases in ${days} ${plural(days, "day")}`,
        "M1-note-1": `${esc(pr.first.tag)} to ${esc(pr.latest.tag)}`,
      },
      kickerWidth: 560,
      figures: { "M1-fig": stairs("M1", steps, { base: 415, height: 360, span: 990, first: pr.first.tag, last: pr.latest.tag }) },
    };
  }
  if (has("M2")) {
    const downloads = positive(pr.downloads);
    const notes = [downloads && positive(pr.stars) ? `${num(pr.stars)} ${plural(pr.stars, "star")}` : null, pr.note ? esc(pr.note) : null].filter(Boolean);
    scenes.M2 = {
      text: {
        "M2-kicker": esc(pr.name.toUpperCase()),
        "M2-hero": num(downloads ? pr.downloads : pr.stars),
        "M2-caption": downloads ? `${plural(pr.downloads, "download")} on GitHub` : `${plural(pr.stars, "star")} on GitHub`,
        "M2-note-1": notes[0] ?? null,
        "M2-note-2": notes[1] ?? null,
      },
      figures: { "M2-fig": downloads ? bars("M2", pr.list.map((r) => r.downloads), { base: 470, maxH: 280, gap: Math.min(16, Math.floor(WIDTH / (pr.list.length * 3))) }) : "" },
    };
  }
  if (has("G1")) {
    const up = gh.upstream;
    const text = {
      "G1-hero": num(gh.contributions),
      "G1-caption": `${plural(gh.contributions, "contribution")} this year`,
      "G1-note-1": up?.merged > 0 ? `${up.merged} ${plural(up.merged, "PR")} merged upstream` : null,
      "G1-note-2": up?.merged > 0 && up.topRepo ? `${up.topRepo.count} of them in ${esc(up.topRepo.name.split("/").pop())}` : null,
    };
    scenes.G1 = { text, figures: { "G1-fig": dayGrid("G1", (gh.weeks ?? []).flat(), { cols: 26, pitch: 29, cell: 24, bottom: 470 }) } };
  }
  if (has("T1")) {
    const m = ag.monthly ?? [];
    const first = m.findIndex((x) => x.tokens > 0);
    const lastIdx = m.findLastIndex((x) => x.tokens > 0);
    const months = first < 0 ? [] : m.slice(first, lastIdx + 1);
    const jan7 = `${year}-01-07`;
    const late = ag.firstDay && ag.firstDay > jan7;
    scenes.T1 = {
      text: {
        "T1-hero": formatCount(ag.tokens),
        "T1-caption": "tokens through my agents",
        "T1-note-1": late ? `Counted since ${day(ag.firstDay)}` : null,
        "T1-note-2": late ? "Earlier logs do not exist" : null,
      },
      figures: {
        "T1-fig": bars("T1", months.map((x) => x.tokens), {
          base: 331, maxH: 146, gap: 24, maxW: 130,
          labels: months.map((x) => monthName(x.month)),
        }),
      },
    };
  }
  if (has("T2")) {
    const models = ag.models.slice(0, 5);
    // Families whose share rounds to 0% are left out; a single family shows no line.
    const fams = Object.entries(ag.families ?? {})
      .map(([k, v]) => [k, Math.round((v / ag.tokens) * 100)])
      .filter(([, pct]) => pct >= 1)
      .sort((a, b) => b[1] - a[1]);
    const note = fams.length > 1 ? fams.slice(0, 2).map(([k, pct]) => `${FAMILY_LABEL[k] ?? k} ${pct}%`).join(", ") : null;
    scenes.T2 = { text: { "T2-note-1": note }, figures: { "T2-fig": modelRows("T2", models, { top: 289, pitch: 164 }) } };
  }

  // Finish: one tile per sphere, in the order LinkedIn, product, GitHub, tokens.
  const tiles = [
    has("L1") && [formatCount(li.impressions), plural(li.impressions, "impression"), "#368ef5", "#ffffff"],
    (has("M1") || has("M2")) &&
      (has("M1") ? [String(pr.list.length), "releases"] : positive(pr.downloads) ? [num(pr.downloads), plural(pr.downloads, "download")] : [num(pr.stars), plural(pr.stars, "star")]).concat("#3cc7d4", "#081c38"),
    has("G1") && [num(gh.contributions), plural(gh.contributions, "contribution"), "#54af63", "#081c38"],
    (has("T1") || has("T2")) && [formatCount(ag.tokens), plural(ag.tokens, "token"), "#ffffff", "#081c38"],
  ].filter(Boolean);
  const tileHtml = tiles
    .map(([value, label, bg, fg], i) => {
      const k = i + 1;
      const [x, y] = TILE_SPOTS[i];
      return `<div id="E1-tile-${k}" class="wr-tile" style="left:${x}px;top:${y}px;background:${bg};color:${fg}"><p id="E1-tile-${k}-num" class="wr-tile-num" style="font-size:${fitSize(value, 132, 376)}px">${esc(value)}</p><p id="E1-tile-${k}-label" class="wr-tile-label">${label}</p></div>`;
    })
    .join("\n");
  scenes.E1 = {
    text: { "E1-hero-1": `${year},`, "E1-note-1": n.url ? esc(n.url) : null },
    figures: { "E1-tiles": tileHtml },
  };
  return scenes;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function fieldColour(id) {
  const html = readFileSync(new URL(`compositions/${id}.html`, FILM), "utf8");
  const found = html.match(new RegExp(`#${id}-field \\{ background: (#[0-9a-f]{6});`));
  assert.ok(found, `${id}: no field colour in its styles`);
  return found[1];
}

function fillScene(file, scene, { text, figures, kickerWidth = WIDTH }) {
  let html = readFileSync(file, "utf8");
  // Heroes and kickers shrink to their box when the text is long.
  const css = [];
  for (const [id, value] of Object.entries(text)) {
    if (value === null) continue;
    if (/^\w+-hero$/.test(id)) {
      const size = Number(html.match(new RegExp(`#${id} \\{ font-size: (\\d+)px`))?.[1]);
      if (size && fitSize(value, size, WIDTH) < size) css.push(`#${id} { font-size: ${fitSize(value, size, WIDTH)}px; }`);
    }
    if (/^\w+-kicker$/.test(id) && fitSize(value, 36, kickerWidth, { mono: true }) < 36) {
      css.push(`#${id} { font-size: ${fitSize(value, 36, kickerWidth, { mono: true })}px; }`);
    }
  }
  if (css.length) html = html.replace("</style>", `  ${css.join("\n        ")}\n      </style>`);
  for (const [id, value] of Object.entries(text)) {
    if (value === null) {
      const gone = new RegExp(`<(\\w+)[^>]*\\sid="${escapeRe(id)}"[^>]*>[^<]*</\\1>`);
      assert.match(html, gone, `${scene}: no text element with id ${id}`);
      html = html.replace(gone, "");
      continue;
    }
    const re = new RegExp(`(<(\\w+)[^>]*\\sid="${escapeRe(id)}"[^>]*>)[^<]*(</\\2>)`);
    assert.match(html, re, `${scene}: no text element with id ${id}`);
    html = html.replace(re, (_, open, _tag, close) => open + value + close);
  }
  for (const [id, markup] of Object.entries(figures)) {
    const re = new RegExp(`(<!-- data:${escapeRe(id)} -->)[\\s\\S]*?(<!-- /data:${escapeRe(id)} -->)`);
    assert.match(html, re, `${scene}: no figure marker ${id}`);
    html = html.replace(re, (_, open, close) => `${open}\n${markup}\n${close}`);
  }
  for (const [, line] of html.matchAll(/<span id="[\w-]*-note-\d"[^>]*>([^<]*)<\/span>/g)) {
    if (line.length > NOTE_MAX) throw new Error(`Footnote on the ${scene} scene is longer than ${NOTE_MAX} characters: "${line}"`);
  }
  writeFileSync(file, html);
}

// Builds the film in outDir. `music: true` adds the track element; the caller writes
// assets/music/track.wav (total seconds long) there. Returns what was built.
export function buildFilm(n, outDir, { bpm = DEFAULT_BPM, music = false } = {}) {
  const ids = planScenes(n);
  const { beat, grid, total } = timeGrid(ids, bpm);
  assert.ok(total <= MAX_FILM_S, `the film is ${total} s, longer than ${MAX_FILM_S} s`);
  const scenes = sceneData(n, ids);

  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  cpSync(FILM, outDir, {
    recursive: true,
    filter: (src) => !/[\\/]compositions[\\/](\w+)\.html$/.test(src) || ids.includes(src.match(/(\w+)\.html$/)[1]),
  });

  for (const { id, next, wipeFrom } of grid) {
    if (next) {
      scenes[id].figures[`${id}-wipe`] =
        `<div id="${id}-wipe" class="wr-wipe" data-from="${wipeFrom}" data-layout-ignore style="background:${fieldColour(next)}"></div>`;
    }
  }
  for (const id of ids) {
    const file = join(outDir, "compositions", `${id}.html`);
    fillScene(file, id, scenes[id]);
  }

  const indexFile = join(outDir, "index.html");
  let index = readFileSync(indexFile, "utf8");
  const put = (re, value, what) => {
    assert.match(index, re, `index.html: no ${what}`);
    index = index.replace(re, (_, open, close) => open + value + close);
  };
  put(/(<div id="root"[^>]* data-duration=")[^"]*(")/, total, "root duration");
  const slots = grid
    .map(
      ({ id, start, dur }) =>
        `      <div id="${id}" data-composition-id="${id}" data-composition-src="compositions/${id}.html" data-start="${start}" data-duration="${dur}" data-track-index="1" data-track-kind="graphics" data-width="1080" data-height="1350"></div>`,
    )
    .join("\n");
  put(/(<!-- data:scenes -->)[\s\S]*?(<!-- \/data:scenes -->)/, `\n${slots}\n      `, "scenes marker");
  const audio = music
    ? `\n      <audio id="music" src="assets/music/track.wav" data-start="0" data-duration="${total}" data-track-index="2" data-timeline-role="music" data-volume="1"></audio>\n      `
    : "\n      ";
  put(/(<!-- data:music -->)[\s\S]*?(<!-- \/data:music -->)/, audio, "music marker");
  const gridJson = JSON.stringify({ bpm, beat, wipe: WIPE_S, scenes: Object.fromEntries(grid.map((g) => [g.id, g.dur])) });
  put(/(\/\* data:grid \*\/)[\s\S]*?(\/\* \/data:grid \*\/)/, ` window.wrGrid = ${gridJson}; `, "grid marker");
  writeFileSync(indexFile, index);
  if (music) mkdirSync(join(outDir, "assets", "music"), { recursive: true });
  return { ids, grid, total, beat, bpm };
}

export function readNumbers(file) {
  if (!existsSync(file)) throw new Error(`${file} not found. Run "collect" first, or pass --numbers <file>.`);
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new Error(`${file} is not valid JSON: ${e.message}`);
  }
}
