# year-wrapped

Your year in numbers as a short vertical video. One command collects your stats and renders a 1080x1350 MP4 you can post on LinkedIn or anywhere else.

![Final card of the video](docs/poster.png)

![All nine cards](docs/scenes.png)

The pictures above are my own 2026, made with this repo.

## What is in the video

Nine cards, about 40 seconds, 30 fps:

| Card | Number | Where it comes from |
|---|---|---|
| Cover | year, your name | config |
| LinkedIn | impressions, people reached | you type them in |
| Top post | impressions of your best post and its share of the year | you type them in |
| Product | releases this year, first and latest version | GitHub, one repo you choose |
| Downloads | release downloads and stars | GitHub, the same repo |
| GitHub | contributions this year, pull requests merged into other people's projects | GitHub |
| AI agents | tokens per month and in total | local logs of Claude Code, Codex and omp |
| Top models | five models by tokens | the same logs |
| Summary | up to four tiles and your link | everything above |

A card without data is simply skipped, and the timing is rebuilt around the cards that are left. If you only have GitHub, you get a three card video.

## Quick start

```bash
git clone https://github.com/sharafutdinovdi/year-wrapped
cd year-wrapped
node bin/year-wrapped.mjs init
```

Open `wrapped.config.json`, put in your name, your product repo and your LinkedIn numbers, then:

```bash
node bin/year-wrapped.mjs
```

The video lands in `out/wrapped-2026.mp4`.

Want to see it work before touching your own data? Render my numbers:

```bash
node bin/year-wrapped.mjs render --numbers examples/numbers.example.json
```

Or just ask your coding agent:

```text
Clone https://github.com/sharafutdinovdi/year-wrapped and make my 2026 wrapped video
```

## Requirements

- Node.js 22.13 or newer
- ffmpeg
- GitHub CLI (`gh`), logged in
- macOS or Linux. On Windows use WSL.

There are no npm dependencies. The first render downloads HyperFrames from npm and a headless Chrome.

## Commands

```bash
node bin/year-wrapped.mjs init                  # create wrapped.config.json
node bin/year-wrapped.mjs collect [--year N]    # write numbers.json and print what goes into the video
node bin/year-wrapped.mjs render [--music file] [--bpm N] [--start S] [--numbers file] [--out file]
node bin/year-wrapped.mjs                       # collect, then render
```

`collect` prints a table with every card, its number, the source and whether the card makes it into the video. Check it before you render, `numbers.json` is a plain file and you can fix any number by hand.

## Config

| Field | What it does |
|---|---|
| `year` | The year to count |
| `name` | Your name on the cover |
| `url` | Your link on the last card, leave empty to hide it |
| `github.user` | GitHub login, `null` means the account `gh` is logged in with |
| `github.product` | `owner/repo` for the product cards, `null` turns them off |
| `github.productName` | How the product is called on screen |
| `github.productNote` | One extra line under the downloads, for example a store listing |
| `linkedin.impressions`, `linkedin.peopleReached` | From LinkedIn analytics, `null` turns the LinkedIn cards off |
| `linkedin.topPost` | Impressions of your best post and a short note about it |
| `linkedin.weekly` | Optional list of weekly impressions for the bar chart |
| `agents.sources` | Which logs to read: `claude-code`, `codex`, `omp` |
| `music` | Track file, tempo and start offset, see below |

LinkedIn has no open API for personal analytics, so these numbers are typed in by hand. You find them in LinkedIn under Analytics, Content, with a custom date range.

## Music

No track ships with this repo. Without music the video is silent.

```bash
node bin/year-wrapped.mjs render --music track.mp3 --bpm 80 --start 10.5
```

The cuts land on the beats of your track, the loudness is set to -16 LUFS and the end fades out. If you skip `--bpm`, the tempo is detected. Use a track you have the rights to post. My video uses "Good Night" by FASSounds from Pixabay.

## Privacy

- Everything runs on your machine, nothing is uploaded.
- Only numbers are kept. No prompt text, no session names, no project folders.
- Names of private repositories never get into the video or into `numbers.json`. Merged pull requests are counted in public repositories only, and the contribution count is the number from your profile.
- No money, no prices.
- `numbers.json`, `wrapped.config.json` and `out/` are in `.gitignore`.
- Network during a run: the GitHub API through `gh`, npm for HyperFrames, a Chrome download for rendering, fonts from Google Fonts and GSAP from jsDelivr. HyperFrames telemetry is switched off.

## Make it yours

Colors and type live in `film/styles.css`, the cards are plain HTML in `film/compositions/`. Fonts are Inter and JetBrains Mono.

```bash
npm test
```

## License

MIT. Rendering is done by [HyperFrames](https://github.com/heygen-com/hyperframes) (Apache-2.0).
