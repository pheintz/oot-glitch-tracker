# edge/: Cloudflare Worker (Phase 2)

Not started. Planned layout (docs/design.md, "Repository layout"):

```
edge/
├─ src/routes/   # websub, discord-interactions, submit, worker-api, feed API, /review app
├─ src/cron/     # pollers + WebSub renewal, all behind ONE dispatcher cron (design-deltas #1)
├─ migrations/   # D1 SQL migrations
└─ wrangler.toml
```

Hosting: `*.workers.dev`. `soh.tools` stays off Cloudflare. Access on a `workers.dev` host covers
the whole hostname, so the default is two Workers sharing the same D1/R2 bindings: a public one
(hooks, cron, `/submit`, job API) and an Access-protected one (`/review`, `/api/*`). See
[design-deltas #9](../docs/design-deltas.md).

TypeScript + Hono, tested with Vitest + Miniflare. Secret names are in [.env.example](.env.example).
Import provider limits from [`../config/limits.ts`](../config/limits.ts) instead of hardcoding numbers.
