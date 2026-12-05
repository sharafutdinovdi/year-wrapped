import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildFilm, formatCount, planScenes } from "../src/build.mjs";

const numbers = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
const example = JSON.parse(readFileSync(new URL("../examples/numbers.example.json", import.meta.url), "utf8"));

function built(n, opts) {
  const dir = mkdtempSync(join(tmpdir(), "yw-"));
  try {
    const result = buildFilm(n, dir, opts);
    const index = readFileSync(join(dir, "index.html"), "utf8");
    const slots = [...index.matchAll(/<div id="(\w+)" data-composition-id="\w+" data-composition-src="[^"]+" data-start="([\d.]+)" data-duration="([\d.]+)"/g)].map(
      ([, id, start, dur]) => ({ id, start: Number(start), dur: Number(dur) }),
    );
    const files = Object.fromEntries(result.ids.map((id) => [id, readFileSync(join(dir, "compositions", `${id}.html`), "utf8")]));
    return { ...result, slots, scene: (id) => files[id] };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("without LinkedIn and without a product the film keeps the remaining scenes, cuts follow each other", () => {
  const { linkedin, product, ...rest } = example;
  const r = built(rest);
  assert.deepEqual(r.slots.map((s) => s.id), ["K1", "G1", "T1", "T2", "E1"]);
  r.slots.slice(1).forEach((s, i) => {
    assert.ok(Math.abs(s.start - (r.slots[i].start + r.slots[i].dur)) < 1e-3, `${s.id} starts where ${r.slots[i].id} ends`);
  });
  assert.ok(Math.abs(r.slots.at(-1).start + r.slots.at(-1).dur - r.total) < 1e-3);
});

test("an empty set of numbers is an error", () => {
  assert.throws(() => planScenes({ year: 2026, name: "Nobody" }), /No numbers to show/);
});

test("the captions come from the numbers: year, name, tiles, address", () => {
  const n = { ...numbers("numbers-small.json"), year: 2031, url: undefined };
  const r = built(n);
  assert.match(r.scene("K1"), />SAM SMALL</);
  assert.match(r.scene("K1"), />2031,</);
  assert.match(r.scene("E1"), /id="E1-tile-1-num"[^>]*>300</);
  assert.doesNotMatch(r.scene("E1"), /E1-note-1/, "no url, no address line");
  assert.match(r.scene("M2"), /stars on GitHub/);
});

test("many releases: 30 equal steps, the real number in the frame", () => {
  const r = built(numbers("numbers-large.json"));
  const m1 = r.scene("M1");
  assert.equal((m1.match(/class="wr-step"/g) ?? []).length, 30);
  assert.match(m1, /id="M1-hero" class="wr-hero">40</);
});

test("T1 notes only when the logs start after January 7", () => {
  assert.match(built(numbers("numbers-small.json")).scene("T1"), /Counted since Nov 20/);
  assert.doesNotMatch(built(numbers("numbers-large.json")).scene("T1"), /Counted since|Earlier logs/);
});

test("one rule for abbreviated numbers", () => {
  assert.equal(formatCount(999), "999");
  assert.equal(formatCount(4700), "4.7K");
  assert.equal(formatCount(167500), "168K");
  assert.equal(formatCount(28_400_000), "28M");
  assert.equal(formatCount(9_296_686_084), "9.3B");
  assert.equal(formatCount(37_552_864_136), "38B");
  assert.equal(formatCount(999_600), "1.0M");
});

test("a single unit is not plural: one PR, one star, one contribution, one impression, one day", () => {
  const n = {
    year: 2026,
    name: "Solo",
    linkedin: { impressions: 1, topPost: {}, weekly: [] },
    github: { contributions: 1, weeks: [[1]], upstream: { merged: 1, topRepo: { name: "acme/lib", count: 1 } } },
    product: {
      name: "Solo Tool",
      stars: 1,
      downloads: 0,
      first: { tag: "v1", date: "2026-05-01" },
      latest: { tag: "v2", date: "2026-05-01" },
      list: [{ tag: "v1", date: "2026-05-01", downloads: 0 }, { tag: "v2", date: "2026-05-01", downloads: 0 }],
    },
  };
  const r = built(n);
  assert.match(r.scene("L1"), />impression in 2026</);
  assert.match(r.scene("G1"), />contribution this year</);
  assert.match(r.scene("G1"), />1 PR merged upstream</);
  assert.match(r.scene("M1"), />releases in 1 day</);
  assert.match(r.scene("M2"), />star on GitHub</);
  assert.match(r.scene("E1"), />impression</);
  assert.match(r.scene("E1"), />contribution</);
  assert.match(built({ ...n, product: { ...n.product, downloads: 3, list: n.product.list } }).scene("M2"), />1 star</);
});

test("T2 family line: a family that rounds to 0% is left out, one family shows no line", () => {
  const base = numbers("numbers-large.json");
  const tokens = base.agents.tokens;
  const withFamilies = (families) => built({ ...base, agents: { ...base.agents, families } }).scene("T2");
  const nearlyAll = withFamilies({ claude: 0, gpt: Math.round(tokens * 0.997), gemini: 0, other: Math.round(tokens * 0.003) });
  assert.doesNotMatch(nearlyAll, /T2-note-1/);
  assert.doesNotMatch(nearlyAll, /0%/);
  const two = withFamilies({ claude: Math.round(tokens * 0.6), gpt: Math.round(tokens * 0.396), gemini: Math.round(tokens * 0.004), other: 0 });
  assert.match(two, />Claude 60%, GPT 40%</);
});
