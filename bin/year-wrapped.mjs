#!/usr/bin/env node
// year-wrapped: collect your numbers for a year and render a vertical "wrapped" video.
//   year-wrapped init
//   year-wrapped collect [--year N] [--config file] [--numbers file]
//   year-wrapped render  [--music file] [--bpm N] [--start S] [--numbers file] [--out file] [--config file]
//   year-wrapped                      collect, then render
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { DEFAULT_BPM, buildFilm, readNumbers } from "../src/build.mjs";
import { collect, formatTable } from "../src/collect/index.mjs";

const HYPERFRAMES = "hyperframes@0.10.15";
const NO_TELEMETRY = { ...process.env, HYPERFRAMES_NO_TELEMETRY: "1" };
const FADE_OUT_S = 1.5;
const TARGET_LUFS = -16;

// The built-in SQLite module prints an experimental warning on some Node versions; nothing else is silenced.
const emitWarning = process.emitWarning;
process.emitWarning = (w, ...rest) => (/SQLite/i.test(String(w)) ? undefined : emitWarning.call(process, w, ...rest));

class UserError extends Error {}

const OPTIONS = {
  config: { type: "string", default: "wrapped.config.json" },
  numbers: { type: "string", default: "numbers.json" },
  year: { type: "string" },
  music: { type: "string" },
  bpm: { type: "string" },
  start: { type: "string" },
  out: { type: "string" },
  help: { type: "boolean", short: "h" },
};

const USAGE = `Usage:
  year-wrapped init                        create wrapped.config.json from the example
  year-wrapped collect [--year N]          collect numbers.json and print what each card got
  year-wrapped render                      render the video from numbers.json
  year-wrapped                             collect, then render

Options:
  --config <file>    settings file (default wrapped.config.json)
  --numbers <file>   numbers file, written by collect and read by render (default numbers.json)
  --year <N>         year to collect (default: "year" in the settings, else this year)
  --music <file>     music track for render (default: music.file in the settings; none means a silent video)
  --bpm <N>          tempo of the track (default: music.bpm, else detected)
  --start <seconds>  where in the track the video starts (default: music.start, else 0)
  --out <file>       video file (default out/wrapped-<year>.mp4)`;

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...opts });
  if (r.error?.code === "ENOENT") {
    throw new UserError(
      cmd === "ffmpeg" || cmd === "ffprobe"
        ? `${cmd} is not installed. Install ffmpeg (for example: brew install ffmpeg) and try again.`
        : `${cmd} was not found on PATH.`,
    );
  }
  return r;
}

function readConfig(file, { required }) {
  if (!existsSync(file)) {
    if (required) throw new UserError(`${file} not found. Run "year-wrapped init" and fill it in.`);
    return {};
  }
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    throw new UserError(`${file} is not valid JSON: ${e.message}`);
  }
}

function init(values) {
  const target = values.config;
  if (existsSync(target)) {
    console.log(`${target} already exists, left as it is.`);
    return;
  }
  copyFileSync(new URL("../wrapped.config.example.json", import.meta.url), target);
  console.log(`Created ${target}. Fill it in, then run: year-wrapped collect`);
}

async function collectCommand(values) {
  const config = readConfig(values.config, { required: true });
  if (!config.name) throw new UserError(`"name" is empty in ${values.config}.`);
  const year = Number(values.year ?? config.year ?? new Date().getFullYear());
  if (!Number.isInteger(year)) throw new UserError(`Bad year: ${values.year ?? config.year}`);
  const { numbers, rows, inVideo } = await collect({ config, year });
  console.log(formatTable(rows));
  if (!inVideo.length) {
    throw new UserError("Nothing to show: no card has data. Fill in linkedin or github.product in the settings, or use an account with activity in that year.");
  }
  writeFileSync(values.numbers, `${JSON.stringify(numbers, null, 1)}\n`);
  console.log(`\nWrote ${values.numbers}: ${inVideo.length - 2} data cards, ${inVideo.length} scenes with cover and summary`);
  return numbers;
}

function ffmpegLog(args) {
  return run("ffmpeg", ["-hide_banner", "-nostats", ...args]).stderr;
}

function detectBpm(file) {
  const r = run("npx", ["--yes", HYPERFRAMES, "beats", file, "--json"], { env: NO_TELEMETRY });
  const text = r.stdout ?? "";
  try {
    const bpm = JSON.parse(text.slice(text.indexOf("{"))).bpm;
    if (!(bpm > 0)) throw new Error("no bpm");
    // The tracker often reports eighth notes: a tempo above 140 is halved.
    return bpm > 140 ? bpm / 2 : bpm;
  } catch {
    throw new UserError(`Could not detect the tempo of ${file}. Pass it with --bpm or music.bpm.`);
  }
}

// Cuts the track to the film: starts at `start`, 3 ms fade in, 1.5 s fade out, -16 LUFS, peaks below -1 dBTP.
function cutMusic(file, start, total, target) {
  const probe = run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]);
  const length = Number.parseFloat(probe.stdout);
  if (!(length > 0)) throw new UserError(`${file} is not an audio file ffmpeg can read.`);
  if (length < start + total) {
    throw new UserError(`${file} is ${length.toFixed(1)} s long; the video needs ${total} s from ${start} s on (${(start + total).toFixed(1)} s in total).`);
  }
  const fades = `afade=t=in:st=0:d=0.003,afade=t=out:st=${total - FADE_OUT_S}:d=${FADE_OUT_S}`;
  const input = ["-ss", String(start), "-t", String(total), "-i", file];
  const log = ffmpegLog([...input, "-af", `${fades},ebur128`, "-f", "null", "-"]);
  const loudness = [...log.matchAll(/\n\s*I:\s+(-?[\d.]+) LUFS/g)].at(-1);
  if (!loudness) throw new UserError(`Could not measure the loudness of ${file}.`);
  const gain = (TARGET_LUFS - Number(loudness[1])).toFixed(2);
  const chain = `volume=${gain}dB,aresample=192000,alimiter=limit=0.84:attack=5:release=50:level=disabled,aresample=48000,${fades}`;
  const r = run("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", ...input, "-af", chain, "-ar", "48000", "-ac", "2", "-c:a", "pcm_s24le", target]);
  if (r.status !== 0) throw new UserError(`ffmpeg could not cut the music: ${r.stderr.trim()}`);
}

function renderCommand(values) {
  const numbers = readNumbers(values.numbers);
  const config = readConfig(values.config, { required: false });
  const cfgMusic = config.music ?? {};
  const musicFile = values.music ?? cfgMusic.file ?? null;
  if (musicFile && !existsSync(musicFile)) throw new UserError(`Music file not found: ${musicFile}`);
  const start = Number(values.start ?? cfgMusic.start ?? 0);
  if (!(start >= 0)) throw new UserError("The music start must be a number of seconds, 0 or more.");
  run("ffmpeg", ["-version"]);

  let bpm = DEFAULT_BPM;
  if (musicFile) {
    const given = values.bpm ?? cfgMusic.bpm;
    bpm = given != null ? Number(given) : detectBpm(musicFile);
    if (!(bpm > 0)) throw new UserError(`Bad tempo: ${given}`);
  }

  const out = resolve(values.out ?? join("out", `wrapped-${numbers.year}.mp4`));
  const work = resolve("out", "film");
  mkdirSync(dirname(out), { recursive: true });
  const built = buildFilm(numbers, work, { bpm, music: Boolean(musicFile) });
  console.log(`${built.ids.length} scenes (${built.ids.join(" ")}), ${built.total} s at ${Math.round(bpm * 10) / 10} BPM${musicFile ? "" : ", silent"}`);
  if (musicFile) cutMusic(musicFile, start, built.total, join(work, "assets", "music", "track.wav"));

  const r = run("npx", ["--yes", HYPERFRAMES, "render", work, "-o", out], { stdio: "inherit", encoding: undefined, env: NO_TELEMETRY });
  if (r.status !== 0) throw new UserError("The render failed; see the output above.");
  console.log(`\nWrote ${out}`);
}

async function main() {
  const { values, positionals } = parseArgs({ options: OPTIONS, allowPositionals: true });
  const [command] = positionals;
  if (values.help) return console.log(USAGE);
  if (positionals.length > 1) throw new UserError(`Unexpected argument "${positionals[1]}".\n\n${USAGE}`);
  switch (command) {
    case "init":
      return init(values);
    case "collect":
      await collectCommand(values);
      return;
    case "render":
      return renderCommand(values);
    case undefined:
      await collectCommand(values);
      return renderCommand(values);
    default:
      throw new UserError(`Unknown command "${command}".\n\n${USAGE}`);
  }
}

main().catch((e) => {
  if (e instanceof UserError || e.code === "ERR_PARSE_ARGS_UNKNOWN_OPTION" || /not found\./.test(e.message) || /gh/.test(e.message)) {
    console.error(`Error: ${e.message}`);
  } else {
    console.error(e);
  }
  process.exit(1);
});
