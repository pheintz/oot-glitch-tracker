# OoT Remake Glitch Tracker — Design Document

Nov 6, 2026

> This is the owner's design document, reformatted into Markdown with the wording unchanged.
> Where verified provider limits disagree with it, see [design-deltas.md](design-deltas.md).
> Don't edit this file to match the code. Record the difference in the deltas file and ask the owner.

## Overview

The tracker is a static site on GitHub Pages that documents every known glitch in the Ocarina of Time remake (Nintendo Switch 2, released 2026-11-05), fed by bots that turn new videos and Discord posts into draft entries a human approves in one click. Everything runs on free tiers except the GitHub Pages plan already paid for.

### Goals

- One page per glitch: what it does, setup, requirements, game versions it works on, discoverer, first-seen date, and linked evidence.
- Automatic capture of new evidence from YouTube, Twitch, Discord, Bluesky, Reddit and speedrun.com within minutes to hours.
- Automatic drafting: transcripts and posts become structured draft entries via an LLM, with duplicate detection.
- Human approval for every public change. Nothing reaches the site without a reviewer.
- Version awareness: every glitch records which game versions it was tested on and when it was patched.
- $0 running cost beyond the existing GitHub plan (a custom domain is optional).

### Non-goals

- Hosting or re-uploading other people's videos or clips.
- Scraping Discord servers that have not invited the bot, or using a user-account bot (selfbot).
- Speedrun leaderboards (speedrun.com already does this) or a discussion forum.
- Coverage of the original N64 / 3DS versions, except as cross-references.

### Principles

1. **Git is the source of truth for published content.** Approved glitches are YAML files in the repo; the site is built from them.
2. **Automation drafts, humans publish.** Credit and accuracy matter in this community more than speed.
3. **Link and attribute, never rehost.** Store metadata, thumbnails and archive links only.
4. **Serverless by default.** Only work that needs a persistent connection or heavy compute runs on the always-on worker.
5. **No inbound ports at home.** The always-on worker only makes outbound calls.

### Notes for the Claude Code agent

- Build in the phase order in the Build plan section; each phase has acceptance criteria. Stop and ask the owner when an open question blocks a phase.
- Language: TypeScript for the site and the Cloudflare Worker; Python 3.12 for the always-on worker.
- Never commit secrets. Every secret is listed in the Secrets section with where it lives.
- Every external API client gets a mock and a recorded fixture for tests; CI must never call live APIs.
- Keep free-tier limits in `config/limits.ts` / `config/limits.py` and verify them against the providers' current docs before relying on them, since limits change.

## Architecture

Four parts work together: Cloudflare handles everything event-driven, the always-on worker does the heavy and persistent jobs, the owner's review feed is the gate, and GitHub holds and publishes the approved content.

Every item flows left to right and stops at the review feed until the owner acts; only the publisher writes to the repo.

### Components

| Component | Responsibility | Talks to |
|---|---|---|
| Cloudflare Worker | Webhook receivers (WebSub, Twitch EventSub, Discord interactions, submit form), cron pollers, pre-filter, matching, feed API, review app hosting, publisher | D1, R2, Vectorize, Workers AI, GitHub API, source APIs |
| D1 / R2 / Vectorize | Raw items, jobs, drafts, decisions; transcripts and thumbnails; glitch embeddings | Worker only |
| Always-on worker | Discord gateway bot, Bluesky Jetstream, transcription, LLM extraction | Worker job API (outbound HTTPS only) |
| Review feed | Owner's ranked inbox; approve, deny, attach, draft | Worker feed API |
| GitHub repo | Published glitches, evidence, feed items, sources list | Publisher (writes), Actions (reads) |
| GitHub Actions | Validate PRs, build Astro, deploy Pages, nightly link check, announcements | Repo, Pages, Discord/Bluesky webhooks |
| GitHub Pages | Public site, RSS/JSON feeds, glitches.json | Visitors |

### Data flow for one video

1. A tracked channel uploads; YouTube's hub pushes to `/hooks/websub` within minutes.
2. The Worker verifies, normalizes, pre-filters, inserts a `raw_item` and queues `transcribe` and `archive` jobs.
3. The always-on worker claims `transcribe`, then `extract`, and posts the results back.
4. The Worker embeds, matches, scores, and the item appears in the review feed (and in Discord #review if the score is ≥ 0.7).
5. The owner approves and attaches it to a glitch; the decision is stored at once.
6. The publisher commits the feed item and opens an auto-merging PR for the evidence; Actions validates, builds and deploys; the video is live in the Latest section and on the glitch page.

## Repository layout and tech stack

One monorepo holds the site, the content, the Cloudflare Worker and the always-on worker, so a single Claude Code session can change any part and CI checks all of it.

```
oot-glitch-tracker/
├─ content/
│  ├─ glitches/            # one <slug>.yml per approved glitch (source of truth)
│  ├─ versions.yml         # known game versions + release dates
│  └─ sources.yml          # tracked YouTube channels, Twitch users, keywords
├─ schema/                 # JSON Schema for glitch, evidence, draft (shared by all parts)
├─ site/                   # Astro project → built to GitHub Pages
├─ edge/                   # Cloudflare Worker (TypeScript, Hono router)
│  ├─ src/routes/          # websub, discord-interactions, submit, worker-api
│  ├─ src/cron/            # pollers + subscription renewal
│  └─ migrations/          # D1 SQL migrations
├─ worker/                 # always-on Python worker (Docker Compose)
│  ├─ bot/                 # discord.py gateway bot
│  ├─ ingest/              # Bluesky Jetstream listener
│  ├─ media/               # yt-dlp + faster-whisper
│  └─ extract/             # LLM extraction + embeddings
├─ .github/workflows/      # build-deploy, validate-pr, nightly-linkcheck
├─ config/                 # limits, keyword lists, prompt templates
└─ CLAUDE.md               # pointer to this design doc + conventions
```

| Layer | Choice | Free tier / cost | Why |
|---|---|---|---|
| Site hosting | GitHub Pages | Already paid | Owner's existing plan; deploys from Actions |
| Site generator | Astro + content collections | Free | Builds pages straight from YAML, zero JS by default |
| Site search | Pagefind | Free | Static index built at deploy time, no server |
| CI / builds / nightly jobs | GitHub Actions | Free on public repos; Pro includes 3,000 min/month on private | Already integrated with Pages |
| HTTP endpoints + cron | Cloudflare Workers | Free plan | Pages is static; webhooks need a live URL |
| Draft + evidence database | Cloudflare D1 (SQLite) | Free plan | Lives next to the Worker, plain SQL |
| Blob storage | Cloudflare R2 | Free tier, no egress fees | Thumbnails, transcripts, attachments |
| Vector search | Cloudflare Vectorize | Free tier | Duplicate detection |
| Spam protection | Cloudflare Turnstile | Free | Public submit form |
| Always-on compute | Owner's PC (Docker Compose); fallback Oracle Cloud Always Free ARM VM | Free | Gateway bot, firehose, yt-dlp, Whisper, local LLM |
| Transcription | faster-whisper on local GPU; fallback Groq Whisper API | Free | Fast on an RTX-class GPU |
| LLM extraction | Ollama local model; fallback Gemini or Groq free tier | Free | Unlimited locally, cloud only if PC is off |
| Embeddings | Cloudflare Workers AI bge model | Free daily allowance | Same model everywhere keeps vectors comparable |
| Archiving | Internet Archive Save Page Now API | Free with account keys | Evidence survives deleted videos |
| Uptime checks | Healthchecks.io | Free tier | Alerts when cron or worker goes silent |

Cloudflare's free plan limits (requests per day, CPU time per request, D1 size, Workers AI allowance) should be copied into `config/limits.ts` from Cloudflare's current pricing pages during Phase 0.

## Data model

Published glitches live as YAML in `content/glitches/`; everything still in motion (raw evidence, drafts, jobs) lives in D1. A glitch file is only ever written by an approved pull request.

### Glitch file (`content/glitches/<slug>.yml`)

```yaml
id: gl_01JC8Z4K2M            # ULID, never changes, even if slug is renamed
slug: deku-stick-clip
name: Deku Stick Clip
aliases: [stick clip, DSC]
summary: Clip through thin walls by swinging a Deku Stick at a precise angle.
category: clip             # clip | skip | dupe | warp | softlock | visual | crash | other
status: reproduced         # see lifecycle table
rta_viable: false          # usable in real-time speedruns
age: child                 # child | adult | both
requirements: [deku-stick]
setup: |
  1. Stand against the wall left of the Kokiri Shop door.
  2. ...
versions:
  - version: 1.0.0
    works: true
    tested: 2026-11-06
  - version: 1.0.1
    works: false
    tested: 2026-11-20
patched_in: 1.0.1          # null when not patched
discovered_by: [{name: ExampleRunner, url: https://youtube.com/@example}]
first_seen: 2026-11-06T03:12:00Z   # earliest evidence timestamp
evidence: [ev_01JC8Z5A, ev_01JC8Z9Q]   # IDs into content/evidence/*.yml
related: [gl_01JC9...]     # optional
updated: 2026-11-20
```

### Evidence file (`content/evidence/<id>.yml`)

```yaml
id: ev_01JC8Z5A
kind: youtube              # youtube | twitch_clip | discord | bluesky | reddit | src | other
url: https://www.youtube.com/watch?v=XXXX&t=83s
title: "New clip in Kokiri Forest"
author: {name: ExampleRunner, url: https://youtube.com/@example}
published_at: 2026-11-06T03:12:00Z
timestamp_s: 83            # where the glitch appears, if known
game_version: 1.0.0        # stated or inferred, null if unknown
archive_url: https://web.archive.org/web/2026.../...
thumbnail: r2://thumbs/ev_01JC8Z5A.jpg
```

Discord evidence stores the message link, author display name and a short excerpt only, never the full message, and only from servers that invited the bot.

### Status lifecycle

| Status | Meaning | Who sets it |
|---|---|---|
| rumored | Claimed in a post or video, not reproduced by a second person | Automation (draft default) |
| reproduced | At least two independent evidence items show it | Reviewer |
| setup_known | Reliable written setup exists | Reviewer |
| rta_viable | Used or proposed in a real-time run route | Reviewer |
| patched | No longer works on the latest version; patched_in set | Reviewer, or automation suggests when a new version's evidence says it fails |
| debunked | Shown to be fake, misattributed or an emulator artifact | Reviewer |

Status only moves forward through review, and every change is a commit, so the git log is the glitch's history page.

### D1 tables (working state)

| Table | Key columns | Purpose |
|---|---|---|
| raw_items | id, source, external_id (unique), url, author, published_at, payload_json, state | Every captured item; external_id dedupes repeats |
| jobs | id, raw_item_id, kind (transcribe, extract, archive), state, attempts, locked_until, error | Queue the always-on worker pulls from |
| drafts | id, raw_item_id, proposed_glitch_id, match_score, draft_json, state (pending, approved, merged, rejected), review_msg_id, pr_url | One per candidate glitch or update |
| sources | id, kind, handle, active, websub_expires_at | Mirror of content/sources.yml with runtime state |
| audit_log | id, actor, action, target, at | Who approved or rejected what |

The JSON Schemas in `schema/` are the single definition; the Worker, the Python worker and the Astro content config all validate against them.

## Ingestion

Every source writes to one place, `raw_items` in D1, through the Worker's `POST /ingest` (internal) or directly from a Worker route, and every item lands in the owner's review feed. Each connector does only three things: fetch, normalize to the raw_item shape, and upsert by `external_id`.

| Source | Mechanism | Runs on | Schedule | Notes |
|---|---|---|---|---|
| YouTube, tracked channels | WebSub push (`https://pubsubhubbub.appspot.com/subscribe`, topic = channel's Atom feed) | Worker route `/hooks/websub` | Push, near real time | Verify the hub's `hub.challenge` GET; verify HMAC `X-Hub-Signature` with the per-subscription secret. Leases expire, so a daily cron renews anything expiring within 48 h |
| YouTube, tracked channels (backup) | Data API `playlistItems.list` on the channel's uploads playlist | Worker cron | Every 60 min | About 1 quota unit per call; catches missed pushes |
| YouTube, discovery | Data API `search.list`, `publishedAfter` = last run, keywords from `config/keywords.yml` | Worker cron | Every 6 h | 100 units per call; cap at 4 keywords per run to stay well under the 10,000/day quota |
| Video details | Data API `videos.list` (title, description, duration, captions flag) | Worker, on new item | On insert | 1 unit per 50 IDs, batched |
| Twitch clips | Helix `GET /clips?game_id=<remake id>&started_at=` with an app access token | Worker cron | Every 30 min | Look up the game ID once via `GET /games?name=`; store it in config |
| Twitch live | EventSub `stream.online` webhooks for tracked users | Worker route `/hooks/twitch` | Push | Verify the EventSub HMAC; used to poll that user's clips more often while live |
| Discord, opt-in submit | Slash command `/submit <url or text>` and message context menu "Send to tracker" | Worker route `/hooks/discord` (HTTP interactions) | Push | Verify Ed25519 signature on every request; no gateway needed |
| Discord, invited channels | Gateway bot with Message Content intent, allow-listed channel IDs only | Always-on worker | Live | Filter messages by keyword list or attachment or link presence before forwarding |
| Bluesky | Jetstream WebSocket, filter `app.bsky.feed.post` by keyword | Always-on worker | Live | Fallback when worker is offline: Worker cron calls `app.bsky.feed.searchPosts` every 30 min |
| Reddit | Subreddit search RSS (`/r/<sub>/search.rss?q=...&restrict_sr=1&sort=new`) | Worker cron | Every 30 min | No key needed; set a descriptive User-Agent with the project URL, not a personal email |
| speedrun.com | REST API v1: new runs, category and rule changes for the remake | Worker cron | Every 60 min | Category or rule changes become high-priority feed items |
| Public submit form | Form on the site posting to Worker `/submit` | Worker route | Push | Turnstile token required; rate-limit by IP |

### Normalized raw_item shape

```json
{
  "source": "youtube",
  "external_id": "yt:dQw4w9WgXcQ",
  "url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
  "title": "...",
  "text": "description or post body",
  "author": {"name": "...", "url": "...", "source_handle": "UC..."},
  "published_at": "2026-11-06T03:12:00Z",
  "media": {"kind": "video", "duration_s": 214, "thumbnail": "https://...", "has_captions": true},
  "tracked_source": true
}
```

### Pre-filter

Before an item enters the feed, a cheap rule pass in the Worker drops obvious noise and tags the rest: title or text must match the remake (keywords like "remake", "Switch 2", the remake's version strings) unless the author is a tracked source. Dropped items are kept in D1 for 30 days with `state = filtered` so the owner can audit the filter from the feed's "Filtered" tab.

## Processing pipeline

Each raw item passes through four jobs: transcribe, extract, match, archive. Each job is retried independently. The always-on worker pulls jobs over HTTPS (`GET /worker/jobs?kinds=...` with a bearer token), so the home machine never accepts inbound connections.

1. **Transcribe** (video items only, always-on worker)
   - `yt-dlp --skip-download --write-auto-subs --sub-langs en --sub-format vtt` first; if no captions, `yt-dlp -x --audio-format opus` and run faster-whisper (large-v3 on GPU, small on CPU fallback).
   - Store the transcript with word timestamps in R2 at `transcripts/<raw_item_id>.json`; delete the audio file immediately.
   - Skip videos longer than 3 h unless the author is a tracked source (long streams go to the feed untranscribed with a "long video" tag).
2. **Extract** (always-on worker; cloud fallback when offline for over 2 h)
   - Prompt template in `config/prompts/extract.md`; input = title, description or post text, transcript chunks containing glitch keywords (about 6,000 tokens max).
   - Model returns JSON validated against `schema/extraction.json`: `is_glitch_content` (bool), `relevance` (0–1), `glitches[]` with `name`, `aliases`, `summary`, `category`, `setup_steps`, `requirements`, `age`, `game_version`, `timestamp_s`, `claims_discovery` (bool), `confidence` (0–1).
   - Invalid JSON gets one repair retry; a second failure marks the job `needs_human` and the item still enters the feed, unranked.
3. **Match** (Worker)
   - Embed name + aliases + summary with Workers AI `@cf/baai/bge-base-en-v1.5`; query Vectorize for the top 5 published glitches and open drafts.
   - Score ≥ 0.88 → propose attach as evidence to that glitch. 0.75–0.88 → propose possible duplicate, reviewer picks. Below 0.75 → propose new glitch.
   - Also exact-match aliases and slugs, since short names embed poorly.
4. **Archive** (Worker cron, low priority)
   - Call Save Page Now for the URL; store `archive_url`. Download the thumbnail to R2.

### Feed ranking score

The review feed is sorted by a score computed after extraction, so the most likely glitch content is on top:

```
score = 0.45 * relevance            # from the LLM
      + 0.20 * source_trust         # 1.0 tracked runner, 0.5 known community, 0.2 unknown
      + 0.15 * novelty              # 1 - best match score (new glitches rank higher)
      + 0.10 * recency              # decays over 72 h
      + 0.10 * engagement           # views/likes normalized per source, capped
```

Weights live in `config/ranking.yml`. Each approve or deny updates `source_trust` for that author: approvals nudge it up by 0.05 and denials down by 0.05, clamped to the 0.1–1.0 range. Over time, channels that only post noise sink and good new channels rise.

### Job queue rules

- Claim: `UPDATE jobs SET state='running', locked_until=now+10min WHERE id=? AND (state='queued' OR locked_until<now)`.
- Retry with backoff of 1 min, 10 min, then 1 h; after 3 attempts, `state='failed'` and a Discord alert.
- All jobs are idempotent: rerunning one overwrites its own output only.

## Personal review feed and approval

All sources consolidate into one private feed for the owner, ranked by the feed score. Every item gets approved or denied there, and only approved items reach the public site's main "Latest" section or a glitch page. The feed is the only way content becomes public.

### Where it lives

- **Web feed (primary):** a small single-page app served by the Cloudflare Worker at `/review`, protected by Cloudflare Access (Zero Trust free plan) with a GitHub login allow-list containing the owner's account. Can add co-reviewers later; each decision records who made it.
- **Discord (mobile fallback):** the bot posts items with score ≥ 0.7 to a private #review channel with buttons, plus a twice-daily digest of the rest. Buttons call the same decision API, so both stay in sync; acting in one updates the other.
- It is not on GitHub Pages, because Pages is public and static; the feed needs login and write actions.

### Feed layout

- **Tabs:** Inbox (undecided, by score) · Later · Approved · Denied · Filtered (pre-filter drops) · Failed (jobs needing a human).
- **Filters:** source type, channel or author, minimum score, date range, "tracked sources only".
- **Card per item:** inline player (YouTube via youtube-nocookie.com starting at the extracted `timestamp_s`; Twitch clip embed with `parent=` set to the review host), title, author with trust badge, source icon, published time, score breakdown, LLM summary, and the match suggestion ("Looks like Deku Stick Clip (0.91)" or "New glitch?").
- **Keyboard:** j/k move, a approve, d deny, l later, g attach to glitch (opens search), n new glitch draft, o open source, m mute author, t trust author.
- **Bulk:** select several items and deny or snooze in one action; "deny all in Filtered older than 7 days".

### Decisions

| Action | Result on the public site | Result internally |
|---|---|---|
| Approve | Video appears in the main "Latest" section | Added to the feed publish batch; author trust +0.05 |
| Approve + attach to glitch | Also listed as evidence on that glitch's page | Evidence file added in the glitch PR; may suggest a status bump (e.g. second independent source → reproduced) |
| Approve + new glitch | New glitch page after the PR merges | Opens the draft editor prefilled from extraction; "Publish" opens the PR |
| Later | Nothing | Moves to Later tab; returns to Inbox after 24 h |
| Deny (reason: off-topic, not remake, duplicate, low quality, fake) | Nothing | Hidden; reason stored; author trust −0.05; "duplicate" links to the original item |
| Mute author | Nothing | Future items from that author go straight to Filtered |
| Trust author | Nothing | Adds to `content/sources.yml` (via the next batch commit) so their channel gets WebSub push |

### How approvals reach the site

1. A decision is written to D1 immediately (`feed_decisions`), so the feed updates instantly.
2. Feed-only approvals are batched: a Worker cron every 15 min commits all new approvals to `content/feed/<YYYY-MM>.yml` in one commit through the GitHub API (git data endpoints: create blobs, tree and commit, then update ref). The bot may commit directly to `main` only under `content/feed/**` and `content/sources.yml` (enforced by the validate workflow).
3. Glitch changes (attach, new glitch, status change) open a pull request on branch `draft/<draft_id>` with auto-merge enabled. CI validates the YAML against the schemas, and the PR merges automatically if the decision came from the owner. Co-reviewers' PRs wait for the owner's approval.
4. Each push to `main` triggers the build-deploy workflow, so a decision is public within about 20 min.

Public feed item format (`content/feed/2026-11.yml`):

```yaml
- evidence: ev_01JC8Z5A
  approved_at: 2026-11-06T20:41:00Z
  glitch: gl_01JC8Z4K2M     # optional
  blurb: Second confirmation of Deku Stick Clip on 1.0.0.   # optional, owner-written
```

### Feed API (Worker, behind Access)

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/feed?tab=&source=&min_score=&cursor=` | Paged items with extraction and match data |
| POST | `/api/feed/:id/decision` | Body `{action, glitch_id?, reason?, blurb?}` |
| POST | `/api/feed/bulk` | Body `{ids[], action, reason?}` |
| GET | `/api/glitches/search?q=` | Typeahead for attach |
| POST | `/api/drafts/:id/publish` | Opens or updates the glitch PR |
| POST | `/api/authors/:handle` | Body `{trust \| mute}` |

Additional D1 table: `feed_decisions` (id, raw_item_id, actor, action, reason, glitch_id, blurb, decided_at, published_commit). `raw_items` gains `score`, `review_state` and `snooze_until`.

## Public site (GitHub Pages)

The public site is a fully static Astro build deployed to the owner's GitHub Pages by the build-deploy workflow on every push to `main` and nightly. No JavaScript is needed except search, embeds and the submit form.

### Pages

| Route | Content |
|---|---|
| `/` | Main section: "Latest" feed of approved videos and posts (newest first, 30 per page), plus "Recently discovered" and "Recently patched" strips |
| `/glitches/` | Filterable table: name, category, status, age, works on latest version, first seen, discoverer |
| `/glitches/<slug>/` | Glitch page: summary, setup steps, requirements, version matrix, status timeline from git history, evidence list with embeds and archive links |
| `/versions/` | Each game version with release date and what it patched or broke |
| `/discoverers/` | Credits: everyone with a first discovery, linked to their glitches |
| `/submit/` | Public submit form (Turnstile-protected, posts to the Worker) |
| `/about/` | Method, attribution policy, how to request a correction or removal |

### Build details

- Astro content collections for glitches, evidence, feed, versions, all typed from `schema/` (generate Zod from JSON Schema at build time).
- Status timeline: a build step runs `git log --follow -p content/glitches/<slug>.yml`, parses status and version changes, and writes them into the page. The workflow checks out with `fetch-depth: 0`.
- Embeds load on click (a thumbnail placeholder first) to keep pages fast and avoid third-party cookies until the visitor asks.
- Pagefind runs after `astro build` and indexes glitch names, aliases, summaries and setup text.
- Set `site` and `base` in `astro.config.mjs` from the Pages URL; if a custom domain is used, commit `site/public/CNAME`.
- Deploy with `actions/upload-pages-artifact` + `actions/deploy-pages`; Pages source set to "GitHub Actions".

### Feeds and announcements

- `/feed.xml` (RSS) and `/feed.json` of the Latest section; `/glitches.xml` for new and patched glitches only.
- A post-deploy workflow step diffs the content against the previous deploy and posts new glitches, status changes and patches to a public Discord webhook and Bluesky (app password). Feed-only approvals are not announced, to avoid noise.
- `/api/glitches.json`: a static JSON export of all glitches so others (the community wiki, route tools) can reuse the data.

## Secrets, security and community rules

Every secret lives in exactly one store, and the agent must reference it by name, never by value. `.env.example` files list names only.

| Secret | Used by | Stored in |
|---|---|---|
| `YOUTUBE_API_KEY` | Worker cron | Cloudflare Worker secret |
| `WEBSUB_SECRET_SEED` (per-subscription HMAC secrets derive from it) | Worker | Cloudflare Worker secret |
| `TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET`, `TWITCH_EVENTSUB_SECRET` | Worker | Cloudflare Worker secret |
| `DISCORD_PUBLIC_KEY`, `DISCORD_APP_ID` | Worker (interactions) | Cloudflare Worker secret |
| `DISCORD_BOT_TOKEN` | Always-on worker; Worker for posting review cards | Worker secret + local `.env` (gitignored) |
| `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` | Worker (commits and PRs) | Cloudflare Worker secret |
| `WORKER_API_TOKEN` | Always-on worker → Worker job API | Both sides; rotate quarterly |
| `TURNSTILE_SECRET` | Worker `/submit` | Cloudflare Worker secret |
| `IA_S3_ACCESS`, `IA_S3_SECRET` (Internet Archive) | Worker cron | Cloudflare Worker secret |
| `GEMINI_API_KEY` / `GROQ_API_KEY` (fallbacks) | Always-on worker | Local `.env` |
| `BLUESKY_APP_PASSWORD`, `DISCORD_ANNOUNCE_WEBHOOK` | Post-deploy announce step | GitHub Actions secrets |

### Security rules

- Use a GitHub App, not a personal token, installed on this repo only, with Contents read/write and Pull requests read/write permissions. Branch protection on `main`: required checks pass; the App may push directly only for `content/feed/**` and `content/sources.yml` (validated by the validate-pr workflow, which fails any App commit touching other paths).
- Verify every webhook signature (WebSub HMAC, Twitch EventSub HMAC, Discord Ed25519) before parsing the body; reject anything older than 10 min.
- `/review` and `/api/*` sit behind Cloudflare Access; the Worker also checks the `Cf-Access-Jwt-Assertion` header, so a misconfigured Access rule fails closed.
- Treat all fetched text as untrusted. Transcripts and posts go to the LLM as data inside clearly delimited blocks; the extraction output is schema-validated and never executed or used to choose tools. Markdown from sources is escaped on the site.
- yt-dlp and Whisper run in a container with no access to the host filesystem beyond a scratch volume.
- Rate-limit `/submit` (5 per IP per hour) and `/hooks/*` (by source IP range where providers publish them).

### Community and platform rules

- **Discord:** read only servers that invited the bot, only allow-listed channels, and state the bot's purpose in its profile. No selfbots. Store excerpts and links, not full message logs.
- **YouTube and Twitch:** embed through official players and link to the original. Never download video for display; audio is fetched only for transcription and deleted after.
- **Attribution:** every glitch shows discoverer and first-seen evidence. The `/about/` page explains how to request a credit correction or removal, and removals are honored within 48 h.
- **API terms:** follow each provider's terms and quotas; Reddit requests use a project User-Agent; nothing is resold.

## Monitoring, testing and operations

The owner should hear about a failure from an alert, never from noticing the feed went quiet.

### Monitoring

- **Healthchecks.io:** one check per cron (YouTube backup poll, discovery, Twitch, Reddit, speedrun.com, WebSub renewal, feed publish) and one heartbeat every 5 min from the always-on worker. Alerts go to a private Discord #ops channel.
- **Quota guard:** the Worker tracks YouTube quota units used per day in D1 and skips discovery searches above 80% of the daily quota.
- **Feed stats** in the review app header: items in the last 24 h by source, queue depth, failed jobs, last successful publish.
- **Nightly link check** (GitHub Actions): checks every evidence URL; a dead link flips the evidence to show its `archive_url` and posts a note to #ops.

### Testing

| Layer | Tooling | Must cover |
|---|---|---|
| Schemas | ajv in CI | Every file in `content/` validates; sample fixtures for each schema |
| Worker | Vitest + Miniflare (local D1, R2) | Signature checks (valid, invalid, stale), each connector's normalize on recorded fixtures, job claiming, decision API, batch commit with a mocked GitHub API |
| Always-on worker | pytest | yt-dlp wrapper (mocked), extraction JSON repair, queue client retries |
| Extraction quality | `evals/` set of 30 labeled items (glitch / not glitch, expected name) | Precision and recall printed in CI; warn if relevance accuracy drops below 85% |
| Site | Astro build + Playwright smoke test | Home, a glitch page, search returns a known glitch, no broken internal links |

CI never calls live APIs; fixtures are recorded once with a script in `scripts/record-fixtures` that the owner runs manually.

### Operations

- **Deploys:** site via the build-deploy workflow; Worker via `wrangler deploy` in a deploy-edge workflow on changes under `edge/`; D1 migrations run with `wrangler d1 migrations apply` before deploy.
- **Always-on worker:** `docker compose up -d` with `restart: unless-stopped`; Watchtower or a manual `git pull && docker compose up -d --build` for updates.
- **Backups:** nightly `wrangler d1 export` to R2 (keep 14 days). Published content is already in git.
- **Runbook** in `docs/runbook.md`: rotate a secret, re-subscribe all WebSub topics, replay failed jobs, revert a bad publish (`git revert` the commit; the next deploy fixes the site).

## Build plan

Six phases, each shippable on its own; the agent finishes one phase's acceptance criteria before starting the next. Phases 0–2 give a working site with a personal feed fed by YouTube and Discord submissions.

### Phase 0: Foundation

- [ ] Monorepo scaffold per the layout above; CLAUDE.md linking this doc and listing conventions
- [ ] JSON Schemas for glitch, evidence, feed item, raw item, extraction; fixtures for each
- [ ] validate-pr workflow: schema validation, lint, typecheck, tests
- [ ] `config/limits.ts` filled from providers' current docs, with source links in comments

**Done when:** CI is green on an empty repo plus one hand-written sample glitch and evidence file.

### Phase 1: Public site

- [ ] Astro site with all routes in the Public site section, built from `content/`
- [ ] Pagefind search, RSS/JSON feeds, static glitches.json
- [ ] build-deploy workflow to GitHub Pages; status timeline from git history

**Done when:** pushing a new glitch YAML to main shows it on the live Pages site within 10 min, and search finds it by alias.

### Phase 2: Edge, feed and review

- [ ] Worker with Hono, D1 migrations, R2 bucket, Access-protected `/review` and `/api/*`
- [ ] YouTube WebSub subscribe, callback, verification, renewal cron; uploads-playlist backup poll
- [ ] Discord application: `/submit` slash command and "Send to tracker" context menu over HTTP interactions
- [ ] Review feed app: Inbox / Later / Approved / Denied / Filtered tabs, keyboard shortcuts, embeds
- [ ] Decision API; 15-min batch commit of approvals to `content/feed/` via the GitHub App
- [ ] Glitch draft editor and PR-with-auto-merge publish

**Done when:** a new upload on a tracked test channel appears in the feed within 5 min; approving it shows it in the site's Latest section within 30 min; a `/submit` from Discord appears in the feed.

### Phase 3: Always-on worker and extraction

- [ ] Docker Compose stack: job client, yt-dlp + faster-whisper, Ollama extraction, heartbeat
- [ ] Extraction prompt, schema validation and repair; cloud fallback
- [ ] Workers AI embeddings + Vectorize matching; match suggestions on feed cards
- [ ] Feed ranking score and author-trust updates
- [ ] `evals/` set and CI report

**Done when:** a glitch video with captions gets a summary and a correct match suggestion in its feed card within 15 min of upload, and the eval set reaches ≥ 85% relevance accuracy.

### Phase 4: More sources

- [ ] Twitch clips poll + EventSub `stream.online`
- [ ] Discord gateway bot for invited, allow-listed channels; Discord review cards and digest
- [ ] Bluesky Jetstream listener with searchPosts fallback
- [ ] Reddit RSS, speedrun.com API, public submit form with Turnstile
- [ ] YouTube discovery search with quota guard

**Done when:** each source has produced at least one real item in the feed, and quota usage stays under 50% for 3 consecutive days.

### Phase 5: Hardening

- [ ] Healthchecks for every cron and the heartbeat; #ops alerts
- [ ] Save Page Now archiving, nightly link check with archive fallback
- [ ] D1 nightly export; runbook
- [ ] Post-deploy announcements to Discord and Bluesky

**Done when:** stopping the always-on worker triggers an alert within 10 min, and a deleted test video's page falls back to its archive link.

## Open questions

- [ ] Is the GitHub repo public or private? Public gives unlimited Actions minutes and lets the community send correction PRs; private keeps drafts hidden but uses the plan's minute allowance.
- [ ] Custom domain, or the default github.io address? This decides the Twitch embed `parent` values and the Cloudflare Access hostname for `/review`. (A Cloudflare-proxied subdomain such as `review.<domain>` is simplest if a domain exists.)
- [ ] Which Discord servers will invite the bot, and which channels? The answer sets the allow-list for Phase 4.
- [ ] Starting list of tracked YouTube channels and Twitch users for `content/sources.yml`.
- [ ] Always-on host: the owner's PC (fastest Whisper and LLM, but only when it's on) or an Oracle Cloud free VM (always on, CPU-only, and YouTube may block its IP)?
- [ ] Should approved feed items show without a written blurb, or require one?
- [ ] Co-reviewers at launch, or owner only?
- [ ] Relationship to the existing community wiki: link out, or offer the glitches.json export for them to pull?
