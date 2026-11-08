# edge/: Cloudflare Workers (Phase 2)

Two Workers share one D1 database (docs/design-deltas.md #9):

| Worker | Config | What |
|---|---|---|
| `ogt-hooks` (public) | `wrangler.hooks.jsonc` | `/hooks/websub` (YouTube push), `/hooks/discord` (slash command + message action), cron |
| `ogt-review` (Access) | `wrangler.review.jsonc` | `/review/` (review app), `/api/*` (feed, decisions, drafts, authors, stats) |

```
src/
  hooks.ts, review.ts     Worker entry points
  cron.ts                 one 15-min dispatcher + one nightly trigger (Free plan: 5 crons/account)
  routes/                 websub, discord, api
  lib/
    items.ts              ingest(): validate, pre-filter, mute, dedupe by external_id
    youtube*.ts           WebSub, Atom parsing, Data API client (quota-tracked), backup poll, renewal
    discord.ts            interactions (/submit, "Send to tracker")
    decisions.ts          approve / deny / later / undo, author trust
    publish.ts            batch commit to main + glitch PRs with auto-merge
    content-files.ts      YAML for evidence, feed, sources, glitches (Zod-validated)
    github.ts             GitHub App auth (PKCS#1 keys accepted), git data API, PRs
    access.ts             Cloudflare Access JWT check (fails closed)
  generated/              Zod + config from ../schema and ../config (npm run gen; gitignored)
migrations/               D1 SQL
review-app/               the review SPA (plain TS, built by scripts/build-review.mjs)
scripts/                  build-review.mjs, register-discord-commands.ts
test/                     Vitest in workerd with a local D1; fake fetch for every external API
```

## Commands (from the repo root)

```bash
npm test -w edge            # all Workers tests (no live APIs)
npm run typecheck -w edge   # Workers + review app
npm run dev:review -w edge  # local review app; see below
npm run dev:hooks -w edge   # local webhooks Worker
```

Local review app: create `edge/.dev.vars` with `DEV_BYPASS_ACCESS=true` (gitignored; it skips
Access for localhost only), apply migrations with
`npx wrangler d1 migrations apply ogt --local -c wrangler.review.jsonc` (from `edge/`), then open
http://localhost:8787/review/.

Setup and deploy: [docs/phase2-setup.md](../docs/phase2-setup.md). Deploys run from
`.github/workflows/deploy-edge.yml`.
