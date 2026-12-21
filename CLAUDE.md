# CLAUDE.md

## What this is

A glitch tracker for the **2026 Ocarina of Time remake on Nintendo Switch 2** (released 2026-11-05).
New glitches are being found and patched quickly, so per-version tracking (`versions[]`,
`patched_in`) is central. The classic N64/3DS game is **out of scope** except as a cross-reference.
Most existing glitch content online is for the classic game and uses the same names, so treat
classic-game material as noise unless it is explicitly compared with the remake.

**The remake came out after the model's training data.** Don't fill in facts about it from memory:
title, item names, version numbers, patch dates, glitch names or setups. Classic-game knowledge does
not carry over. Use only what is in `content/`, cited evidence, or what the owner says, and ask
when unsure.

## Read first

- [docs/design.md](docs/design.md) is the owner's design doc and the source of truth. Don't edit
  it to match the code.
- [docs/design-deltas.md](docs/design-deltas.md) lists where verified facts disagree with the design,
  plus choices made where the design is silent. Add new conflicts there and ask the owner.
- Build in phase order. Finish each phase's "Done when" criteria before starting the next. Stop and
  ask when one of the doc's open questions blocks a phase.

## Phase status

- [x] **Phase 0: Foundation.** Schemas + fixtures, content validator, validate-pr workflow,
  `config/limits.{ts,py}`. Done: CI green on the first push to `pheintz/oot-glitch-tracker`
  (2026-11-07).
- [x] **Phase 1: Public site** (`site/`). Done 2026-11-08: commit `0489b42` was live on
  https://remake.soh.tools 59 s after the push, and searching the alias `pipeline check` found the
  glitch.
- [ ] **Phase 2: Edge, feed and review** (`edge/`). Code complete and tested locally: 55 workerd
  tests plus a browser check of the review app against a local D1. Not deployed: it waits on the
  owner's setup (`docs/phase2-setup.md`: Cloudflare, Access, GitHub App, Discord, secrets), then
  the acceptance test (tracked test channel upload in the inbox within 5 min, approval in Latest
  within 30 min, Discord /submit in the inbox). Placeholders to replace once the owner sends values:
  `database_id` and `HOOKS_BASE_URL` in both `edge/wrangler.*.jsonc`, `ACCESS_TEAM_DOMAIN` and
  `ACCESS_AUD` in `wrangler.review.jsonc`.
- [ ] Phase 3: Always-on worker and extraction (`worker/`)
- [ ] Phase 4: More sources
- [ ] Phase 5: Hardening

## Hosts (owner decisions, 2026-11-07)

| What | Where |
|---|---|
| GitHub repo | `pheintz/oot-glitch-tracker`, **public** |
| Public site | `https://remake.soh.tools` (GitHub Pages; `site: "https://remake.soh.tools"`, `base: "/"`) |
| Webhooks + cron | Worker `ogt-hooks` on `*.workers.dev` (public; every route checks a signature) |
| Review app + `/api/*` | Worker `ogt-review` on `*.workers.dev`, behind Cloudflare Access (and the Worker checks the JWT) |
| DNS | `soh.tools` stays on its current Google Cloud DNS. Only a `remake` CNAME → `pheintz.github.io` gets added |

Twitch embed `parent=` values are `remake.soh.tools` plus the review Worker's `workers.dev` host.
`soh.tools` itself is the owner's separate Ship of Harkinian tools site (repo `pheintz/sohtools`).
Don't change it from here.

## Commands

```bash
npm run check                     # everything below, in order
npm run validate                  # content/ vs schema/ + cross-file rules (scripts/lib/content.ts)
npm run lint                      # Biome (TS/JSON; YAML and Markdown are not formatted)
npm run typecheck                 # tsc --noEmit
npm test                          # vitest: fixtures, content rules, config, zod-gen, history, site libs
npm run id -- gl|ev [count]       # new IDs

npm run site:dev                  # Astro dev server (no search index in dev)
npm run site:build                # gen Zod → astro build → Pagefind, output site/dist
npm run check -w site             # astro check (TypeScript 6 in site/, TS 7 at the root)
npm run test:e2e -w site          # Playwright smoke tests against the built site
# Smoke tests with full coverage: build and test with OGT_CONTENT_DIR=tests/fixtures/content

npm test -w edge                  # Workers tests in workerd with a local D1 (no live APIs)
npm run typecheck -w edge         # Workers + review app
npm run dev:review -w edge        # local review app on :8787 (needs edge/.dev.vars DEV_BYPASS_ACCESS=true
                                  # and `npx wrangler d1 migrations apply ogt --local -c wrangler.review.jsonc`)

# Video screening before the Workers are live (no API key; yt-dlp metadata only).
# Everything lands in dumps/<date>/ (gitignored working data). Only owner-approved videos are published.
cd worker && .venv/Scripts/python -m media.channel_dump @handle @other --out ../dumps/<date>
# Rescan every channel the owner has named so far (config/screen-channels.yml; add new ones there).
# --known: only uploads no earlier dump or published video has, found through each channel's RSS feed
# (under a minute for every channel). A channel with no feed, or more than 15 new uploads, falls back to
# the full listing. Leave --known out for a full rescan (~30 min: details for every upload since release).
cd worker && .venv/Scripts/python -m media.channel_dump --channels-file ../config/screen-channels.yml --known ../dumps --out ../dumps/<date>
cd worker && .venv/Scripts/python -m media.enrich_videos refs.json --out refs.enriched.json  # e.g. ZSR-linked videos
npm run screen:build -- dumps/<date> [--refs dumps/<date>/refs.enriched.json]  # candidates.json + review.md
npm run screen:load -- dumps/<date>      # into the local review DB (re-runnable; keeps decisions)
npm run screen                           # local review app: http://localhost:8788/review/
npm run screen:publish -- dumps/<date>   # approved → content/evidence + content/feed, validated; then commit
npm run tag-areas -- --dumps dumps/<date> [--set <evidence-or-video-id>=<area>]...  # fill missing `area:`
# X posts (owner-named accounts in config/screen-x-accounts.yml), read through FxTwitter's public API.
# Only for people who don't cross-post: anyone who does goes in screen-channels.yml instead.
cd worker && .venv/Scripts/python -m media.x_dump <post URLs or @handles> --out ../dumps/<date>-x
# Standard for every X post: if the poster has the same video on YouTube, use that instead (never a Short).
cd worker && .venv/Scripts/python -m media.youtube_match ../dumps/<date>-x   # possible matches: compare the footage
cd worker && .venv/Scripts/python -m media.youtube_match ../dumps/<date>-x --use <post id>=<YouTube id>  # screen:build applies it
# Then screen:build/load/publish on that folder. --titles <json of id → English title> for other languages.
# Retitle a video in the review app with r. screen:publish uses the new title, and also updates videos it
# exported earlier.
# Remake check: title/description markers (Remake, OoT26, Ocarina of Time 2026, "Banc" tricks), listed on zsr.gg/oot2026,
# or the thumbnail compared with confirmed remake footage. Speedrun VODs, playthroughs and streams are excluded.
# screen:build marks every upload from a listed channel "remake confirmed", so do the remake check on a
# rescan's new uploads before loading them. Already-loaded videos keep the owner's decisions. Anything that
# fails the check (another game, classic OoT) goes in with screen:build --exclude "<video id>=<reason>".

cd worker && .venv/Scripts/python -m pytest      # same fixtures through Python jsonschema
cd worker && .venv/Scripts/ruff check . ../config && .venv/Scripts/mypy
```

## Conventions

**Languages:** TypeScript (Node 24) for the site, the Worker and scripts; Python ≥ 3.12 for `worker/`
(CI pins 3.12).

**Content (`content/`)**
- One file per glitch (`glitches/<slug>.yml`, filename = slug) and per evidence item
  (`evidence/<id>.yml`, filename = id). Feed files are `feed/<YYYY-MM>.yml`. Anything else in
  `content/` fails validation.
- `areas.yml` lists the areas the Tricks page (the home page, `/`) groups videos by. Names and slugs follow ZSR's oot2026
  pages, and `zsr` is the page path. Evidence `area:` must be one of them. Areas are assigned in
  this order: the video's ZSR page, then a whole-word alias in the title, then one in the
  description (`scripts/lib/areas.ts`). `screen:publish` sets it on export. If none of those says
  where a video happens, leave it out ("Not sorted yet") and ask the owner. Never guess a remake
  location.
- IDs are `gl_`/`ev_` + a 26-character ULID from `npm run id`. The design doc's short example IDs
  don't validate.
- Quote version strings (`"1.0.0"`). Timestamps are UTC with a trailing `Z`. Dates are `YYYY-MM-DD`.
- Every version a glitch cites must exist in `versions.yml`. Only add a version when there's a
  source for it.
- Glitch files are changed only through PRs. The publisher bot may push directly only to
  `content/feed/**` and `content/sources.yml`.
- `content/` holds only real, reviewed data. Test data lives in `tests/fixtures/content/`, which is
  never published: the content tests copy it, and CI builds the site from it for the smoke tests
  (`OGT_CONTENT_DIR=tests/fixtures/content`).

**Schemas (`schema/`)**
- These are the single definition for the Worker, the Python worker and the site. When you change
  one: update the fixtures, then run both `npm test` and `pytest`.
- Fixtures: `schema/fixtures/<schema>/valid/*` must pass. `invalid/<keyword>--<what>.yml` must
  fail, with `<keyword>` among the errors, so a fixture can't pass by failing for another reason.
- `extraction.schema.json` must stay self-contained (no `$ref`) so it can be passed straight to an
  LLM's structured-output mode. A test keeps its enums in sync with `common.schema.json`.
- `$id` base is `https://remake.soh.tools/schema/`. Phase 1 publishes the schemas at that path, so
  the IDs resolve.

**Limits (`config/limits.ts`, `config/limits.py`)**
- Every provider number lives in one of these two files, each with `source` and `verified`.
  Never hardcode a provider limit anywhere else.
- Before relying on a limit for new work, re-check its source and bump `verified`. `value: null`
  means the provider doesn't publish it; follow the note.

**Secrets:** never commit values. Names are listed in `edge/.env.example` and
`worker/.env.example`; where each one is stored is in the design doc's Secrets table.

**Tests:** CI never calls live APIs. Every external client gets a mock and a recorded fixture.
The owner records fixtures manually with `scripts/record-fixtures` (to be written).

**Site (`site/`)**
- Content comes in through `src/content.config.ts`, which runs the full ajv validation first and
  throws on any error. Zod types are generated from `schema/` into `src/generated/` (gitignored)
  by `scripts/gen-zod.ts` before every dev/build/check.
- Never use `set:html` for content. Setup text is parsed into blocks (`src/lib/setup.ts`) and
  rendered with normal escaped expressions.
- Embeds load only on click (`src/components/Embed.astro`). A video that is also a full YouTube upload is
  published as the YouTube version; only the other X posts use X's video-only player
  (`x.com/i/videos/tweet/<id>`), which plays up to the posted quality; X's video files refuse other sites. No third-party requests before that.
- The status timeline is read from git (`scripts/lib/history.ts`), so CI checkouts need
  `fetch-depth: 0`.
- Area pages (`src/pages/areas/[slug].astro`) share their rows and video dialog with the home page
  (`TrickList.astro`, `TrickDialog.astro`). Every video has its own page
  (`src/pages/videos/[id].astro`, `videoPath()`), which rows link to; YouTube ones carry
  `VideoObject` microdata as escaped attributes (no JSON-LD, since that needs `set:html`).
  `robots.txt` and `sitemap.xml` are endpoints in `src/pages/`; a new page type that should be
  found in search goes in the sitemap.
- The search index covers glitch pages only (`site/scripts/search-index.mjs`). With no glitches
  it's skipped, and `/search/` says there's nothing to search.
- Astro 7 allows only one `astro preview` per project. Stop any other preview before
  running Playwright.

**Edge (`edge/`)**
- Two Workers share one D1: `src/hooks.ts` (WebSub, Discord interactions, cron) and `src/review.ts`
  (review app + `/api`). Free plan: 5 cron triggers per account, so `src/cron.ts` dispatches all jobs
  from one 15-minute trigger plus one nightly trigger.
- Every connector normalizes to `schema/raw-item.schema.json` and calls `ingest()` (`src/lib/items.ts`),
  which applies the pre-filter and mute rules and dedupes by `external_id`.
- Every external client takes a `fetch` argument; tests pass fakes (`test/helpers.ts` has an
  in-memory GitHub). Never call live APIs from tests.
- The publisher (`src/lib/publish.ts`) commits directly only to content/feed, content/evidence and
  content/sources.yml (CI's `bot-paths` job enforces this). Glitch changes always go through PRs.
- Workers can't run ajv (no eval). Validate with the generated Zod (`npm run gen -w edge`), and keep
  `tests/edge-content.test.ts` (ajv on the publisher's output) passing.
- Review app (`review-app/`): plain TypeScript, DOM built with `textContent` only, served under a strict
  CSP. Never use `innerHTML` with data.
- Secrets: `edge/.env.example`. `OWNER_EMAILS` is a secret because the Worker configs are public.

**Untrusted input:** transcripts and posts go to the LLM only as delimited data. Extraction output
is schema-validated and never executed or used to pick tools.
