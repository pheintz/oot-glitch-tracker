# OoT Remake Glitch Tracker

Tracks glitches in the **2026 Ocarina of Time remake for Nintendo Switch 2** (released 2026-11-05)
as they're found, reproduced and patched. It does **not** cover the classic N64/3DS game, except as
cross-references.

Site: <https://remake.soh.tools>

Bots turn new videos and posts into draft entries; a human approves every public change.
Design: [docs/design.md](docs/design.md). Where verified provider limits differ from the design:
[docs/design-deltas.md](docs/design-deltas.md).

## Status

Phases 0 (foundation) and 1 (the public site, live at https://remake.soh.tools) are done. Phase 2
(Cloudflare Workers: intake, review app, publisher) is built and tested, and waits on account
setup to deploy ([docs/phase2-setup.md](docs/phase2-setup.md)). No glitches are published yet.

## Layout

| Path | What |
|---|---|
| `content/` | Published data: `glitches/<slug>.yml`, `evidence/<id>.yml`, `feed/<YYYY-MM>.yml`, `versions.yml`, `sources.yml` |
| `schema/` | JSON Schemas (the single definition) + `fixtures/` used by both TS and Python tests |
| `config/` | Provider limits (`limits.ts`, `limits.py`), ranking weights, keyword lists |
| `scripts/` | Content validator and ID generator |
| `site/` | Astro site (Phase 1) |
| `edge/` | Cloudflare Worker (Phase 2) |
| `worker/` | Always-on Python worker (Phases 3–4) |

## Commands

```bash
npm ci
npm run check            # validate + lint + typecheck + test
npm run validate         # content/ against schema/ + cross-file rules
npm run id -- gl         # new glitch ID (ev for evidence)
npm run site:dev         # local site at http://localhost:4321
npm run site:build       # production build in site/dist (with search index)
```

Python worker: see [worker/README.md](worker/README.md).
