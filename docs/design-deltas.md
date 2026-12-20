# Design deltas

Places where verified facts disagree with [design.md](design.md), or where the build had to pick
something the doc leaves open. The design doc stays as the owner wrote it. Each entry here waits for
the owner to accept it or decide otherwise.

Limit values come from provider docs checked on 2026-11-07. The numbers and source links are in
[`config/limits.ts`](../config/limits.ts) and [`config/limits.py`](../config/limits.py).

## Conflicts with the design (decide before the phase noted)

| # | Design says | Verified fact | Proposed handling | Blocks |
|---|---|---|---|---|
| 1 | About 10 separate Worker cron schedules (YouTube backup, discovery, Twitch, Reddit, speedrun.com, WebSub renewal, feed publish, archive, Bluesky fallback, D1 export) | Workers Free allows **5 cron triggers per account**, shared by every Worker on the account. Each cron run also gets 10 ms CPU, 50 subrequests and 50 D1 queries | Use one `*/15 * * * *` dispatcher and route jobs by `scheduledTime`, plus one nightly trigger. Spread pollers across ticks so no single run does all of them | Phase 2 |
| 2 | YouTube discovery: `search.list` is "100 units per call; cap at 4 keywords per run" | `search.list` now has its **own bucket of 100 calls per day** (1 unit each), separate from the 10,000-unit pool | Quota guard tracks two counters (units and search calls). 4 keywords × 4 runs = 16 calls/day, well inside 100 | Phase 4 |
| 3 | 15-min batch commit through git data API (blobs, tree, commit, ref) | Every call counts against the 50-subrequest cap. Tree entries can carry `content` inline, so separate blob calls aren't needed | GET ref → POST tree (inline content) → POST commit → PATCH ref = 4 subrequests per batch | Phase 2 |
| 4 | Vectorize free tier for duplicate detection | 5M stored dimensions ÷ 768 (bge-base) ≈ **6,500 vectors** in total. Queries cost (queries + stored vectors) × 768 against 30M per month | Store published glitches and open drafts only, never raw items. Drop drafts from the index once they're decided | Phase 3 |
| 5 | Bluesky fallback: `searchPosts` every 30 min | `public.api.bsky.app` returned 403 for `searchPosts` during research. `api.bsky.app` returned 200 | Use `api.bsky.app` and recheck before Phase 4 | Phase 4 |
| 6 | Reddit RSS every 30 min, no key | An unauthenticated probe got about 1 request/min (a second immediate request returned 429), and `.json` was blocked. Worker egress IPs are shared with other Cloudflare customers | Fetch one subreddit per cron tick, spaced ≥ 60 s apart, and accept that the source may be flaky. Revisit OAuth if it fails | Phase 4 |
| 7 | Oracle Cloud Always Free ARM fallback host | Always Free A1 is now **2 OCPU / 12 GB**, and idle instances can be reclaimed (p95 CPU, network and memory all < 20% over 7 days) | Treat Oracle as a cold standby, not a primary. Open question 5 still decides the host | Phase 3 |
| 8 | Gemini free tier as LLM fallback | Free-tier limits are shown only in the AI Studio dashboard, free-tier prompts are used to improve Google's products, and model IDs change often (`gemini-2.5-flash` is rerouted from 2026-12-01) | Keep the model ID in config, not code. Inputs are public posts and transcripts, so the training clause is probably fine, but the owner should confirm | Phase 3 |
| 9 | `/review` and `/api/*` behind Access on a Cloudflare-proxied `review.<domain>` | `soh.tools` DNS is on Google Cloud DNS, not Cloudflare, and the owner chose to keep it there, so the Worker lives on `workers.dev`. Turning on Access for a `workers.dev` host covers the whole hostname, which would also block YouTube, Twitch and Discord from reaching `/hooks/*` | Default to two Workers sharing the same D1/R2 bindings: a public one for hooks, cron, `/submit` and the job API (each route verifies signatures or tokens), and a review one for `/review` and `/api/*` with Access on its whole host. If path-scoped Access apps turn out to work on `workers.dev`, one Worker is enough; check this first in Phase 2. Either way the Worker still checks `Cf-Access-Jwt-Assertion` | Phase 2 |
| 10 | The bot commits directly only to `content/feed/**` and `content/sources.yml`; evidence arrives with glitch PRs | Feed items must reference evidence files that exist, or the validator rejects `main`. Feed-only approvals have no PR to carry their evidence | The bot also commits `content/evidence/**` directly (new evidence files for feed-only approvals). Glitch files still change only through PRs. Feed entries for attach or new-glitch decisions wait until that PR has merged, so `main` never references evidence that isn't there. CI's bot path guard allows feed, evidence and sources.yml | Phase 2 (done) |
| 11 | Phase 2 checklist includes an R2 bucket | Nothing in Phase 2 stores files, and enabling R2 asks for a payment method on the Cloudflare account | The R2 binding is left out until thumbnails and transcripts arrive (Phases 3 and 5) | Phase 3 |

## Owner decisions

| Date | Open question | Decision |
|---|---|---|
| 2026-11-07 | Scope | Remake only (2026 Switch 2). Classic N64/3DS content is noise unless compared with the remake |
| 2026-11-07 | 1. Public or private repo | **Public** (`pheintz/oot-glitch-tracker`) |
| 2026-11-07 | 2. Custom domain | Public site at **`remake.soh.tools`** (CNAME → `pheintz.github.io`). `soh.tools` DNS stays on Google Cloud DNS. Review feed and webhooks go on **`workers.dev` with Access** (see conflict #9) |

Still open: 3 (Discord servers and channels), 4 (starting tracked sources), 5 (always-on host), 6 (blurb required?), 7 (co-reviewers), 8 (community wiki).

## Choices made where the doc is silent (Phase 0)

- **Repo location:** a new repo at `oot-glitch-tracker/`, a sibling of `sohtools`, because the doc describes its own monorepo. It will be the public repo `pheintz/oot-glitch-tracker`, which hasn't been created yet.
- **Package managers:** npm workspaces (Node 24 LTS) and pip + `pyproject.toml` (Python ≥ 3.12; CI pins 3.12). Neither pnpm nor uv was installed locally.
- **Lint and typecheck:** Biome + `tsc` for TypeScript; ruff + mypy for Python.
- **IDs:** full 26-character ULIDs with a prefix (`gl_`, `ev_`). The doc's examples (`gl_01JC8Z4K2M`) are shortened and won't validate as written.
- **Version strings:** `MAJOR.MINOR.PATCH`, as in the doc's examples. YAML reads an unquoted `1.1` as a number, so the schema requires strings. Quote versions in YAML.
- **Timestamps:** stored in UTC with a trailing `Z`, so plain string order is time order.
- **Evidence without a title:** Discord and Bluesky evidence requires an `excerpt` (≤ 280 characters) instead of a `title`, following the "short excerpt only" rule.
- **Feed blurb:** optional for now (open question 6).
- **Extraction schema:** self-contained with no `$ref`, so it can be passed as-is to Ollama, Gemini or Groq structured output.
- **Extraction `is_remake` field (added):** not in the design's field list. The owner confirmed on
  2026-11-07 that the tracker covers the remake only, and most glitch videos online are for the
  classic game and use the same names, so the model reports whether an item is about the remake
  (`null` if it can't tell). `config/keywords.yml` lists classic markers to tag items, not drop
  them, so "N64 vs remake" comparisons stay in the feed.
- **Extraction `age`** may be `null` (unknown). Published glitches still require child, adult or both.
- **Schema `$id` base:** `https://remake.soh.tools/schema/`. Phase 1 publishes `schema/*.json` at that path.
## Choices made where the doc is silent (Phase 1)

- **Zod generation:** a small in-repo generator (`scripts/lib/zod-gen.ts`) instead of a library. It
  supports exactly this repo's JSON Schema subset and throws on anything else. Zod provides types
  and a shape check; ajv stays the full validator (formats, if/then, uniqueItems) and runs first in
  the content loader.
- **Setup rendering:** setup text supports numbered lists, bullets, paragraphs and `code`, parsed
  into blocks and rendered escaped. There is no Markdown library and no raw HTML.
- **Status timeline:** each commit's YAML is parsed and compared with the previous one (via
  `git log --follow` + `git show`) instead of parsing `git log -p` diff lines, so reformatting
  produces no false events.
- **Extra route `/search/`:** the Pagefind UI page, linked in the nav. Only glitch pages are
  indexed, with filters for status and category. It uses Pagefind's
  Default UI, which 1.6 still supports; its newer Component UI is an option later.
- **Paging:** the home page shows the newest 30 items; `/latest/2/` onward has the rest.
- **`/submit/`:** shows a GitHub-issue fallback until `PUBLIC_SUBMIT_URL` and
  `PUBLIC_TURNSTILE_SITEKEY` are set (the Worker's `/submit` is Phase 4).
- **Corrections and removals:** go through GitHub issues on the public repo (prefilled links
  on every glitch page and on `/about/`). No email address is published.
- **Also published:** `/schema/*.schema.json`, so schema `$id`s resolve.
- **Test content:** the Phase 0 placeholder glitch moved to `tests/fixtures/content/` (never
  published), along with a fixture video and feed file. CI builds the site from it
  (`OGT_CONTENT_DIR`) for the smoke tests, so they always cover a glitch page, alias search,
  escaping and embeds, even while the real `content/` is empty. Its alias `pipeline check` isn't in
  the name, so the alias search is a real test.
- **Search index scope:** Pagefind indexes `glitches/*/index.html` only. With zero glitches it would
  otherwise index every page (or fail), so in that case the index is skipped.

## Choices made where the doc is silent (Phase 2)

- **Two Workers** (`ogt-hooks` public, `ogt-review` behind Access) sharing one D1, per #9.
- **One cron dispatcher** per #1: every 15 min (publish batch, draft PR status), hourly (sources
  sync from `content/sources.yml`, YouTube backup poll, WebSub renewal for new or expiring leases),
  nightly (sources sync, WebSub renewal). The last run's outcome is in D1 `kv` `cron:last`.
- **Discord submissions skip the keyword pre-filter.** They're deliberate, so they go to the inbox,
  and a filtered item that someone submits moves to the inbox. Discord messages keep at most 500
  characters in D1 (private) and 280 in published evidence.
- **`OWNER_EMAILS` is a Worker secret**, not a var: the Worker config is committed to a public repo.
- **Reading glitches:** the review app's attach search reads the public site's `/api/glitches.json`
  (at most one deploy behind `main`), and the editor reads glitch files from
  `raw.githubusercontent.com`, so no GitHub token is needed to read.
- **Validation in the Worker** uses the generated Zod schemas plus the evidence title/excerpt rule.
  ajv can't run in Workers (no `eval`), so a root test (`tests/edge-content.test.ts`) runs the
  publisher's serializers through the canonical ajv validator.
- **Fixtures for external APIs** (YouTube, GitHub, Discord) are hand-written from the documented
  response shapes for now. `scripts/record-fixtures` (owner-run, needs keys) is still to do.
- **Ranking:** until extraction exists (Phase 3) `score` is null, and the inbox sorts newest first.
  Author trust already moves ±0.05 per approve or deny, clamped to 0.1–1.0.
- **Undoing a decision** is allowed until it's published. Trust changes aren't reverted on undo.

## Deferred

- **Bot path guard** (App commits only under `content/feed/**` and `content/sources.yml`): left for Phase 2, when the GitHub App exists and its bot login is known.

## X posts as a source (2026-12-12)

- **Why:** the owner sent X posts to add, and several Japanese glitch hunters post setups only there.
  The design doesn't list X as a source.
- **Finding posts:** X has no free search or timeline API, so `worker/media/x_dump.py` reads public
  posts and account media lists through FxTwitter's public API. It's a manual screening tool, not a
  polled source, and it may stop working if X or FxTwitter change something.
- **YouTube first (owner decision, 2026-12-12):** when the poster has the same video as a full YouTube
  upload, that upload is used instead of the X post (`worker/media/youtube_match.py`). Shorts are never
  used, matches are confirmed by comparing the footage, and someone else's re-upload doesn't count.
  People who cross-post are scanned on YouTube only (`config/screen-channels.yml`).
- **Player size:** X's player picks its quality from its width, so the 1080p posts play at 720p in the
  site's 880px window and at 1080p in full screen. The owner chose to keep that width.
- **Playing the rest:** `kind: x` evidence uses X's own video-only player in an iframe, loaded on click.
  It reached 1280x720 in the site's video window, where the normal post embed stayed at 640x360.
  X's video files return 403 to requests from other sites, so they aren't linked directly.
- **Limits:** for a post with several videos the player shows one; "Watch on X" opens the rest.
- **Titles:** posts and videos in other languages get an English title; the original text is in the
  review app and on the linked page.

## Search engines (owner request, 2026-12-18)

- **Why:** the owner asked how to get the site found in search. It wasn't indexed yet, had no
  `robots.txt` or sitemap, and only two linked pages.
- **Area pages:** `/areas/<slug>/` for every area that has videos, with the same rows and video dialog
  as the home page plus links to the other areas. The design has no per-area pages. The nav is still
  only Tricks and Latest; the home page's area headings link to these pages.
- **`robots.txt` and `/sitemap.xml`:** built from content. The sitemap lists the home page, Latest,
  the area pages and glitch pages, with `lastmod` from the newest Latest entry on each page.
- **Titles and preview card:** the home page title says "Ocarina of Time Remake Tricks & Glitches
  (Switch 2)", and there's a one-line intro under the heading. Every page has `og:url`, `og:image`
  (`site/public/og.png`, 1200×630) and a large X card.
- **Owner steps:** verify the site in Google Search Console and Bing Webmaster Tools and submit
  `https://remake.soh.tools/sitemap.xml`.
- **Video pages (owner request, 2026-12-20):** `/videos/<evidence id>/` for every published video:
  title, runner, date, area, the click-to-load player, a link to the original and ZSR, and the
  area's other videos. The design has glitch pages for each trick but no page per video. Rows on
  the home and area pages now link here (JavaScript still opens the dialog), "Copy link" copies this
  page, and Latest entries link to it. Old `?v=` share links still open the dialog.
  - YouTube videos carry schema.org `VideoObject` microdata (name, description, thumbnail, upload
    date, embed URL), and `og:image` is the YouTube thumbnail. X and Twitch videos have no
    thumbnail URL, so they get the default card and no `VideoObject`.
  - The player still loads only on click, so Google may report "no video detected" for some pages
    in Search Console's video report; the pages are still indexed as ordinary pages.
  - The sitemap lists every video page, with `lastmod` from the video's Latest entry.
