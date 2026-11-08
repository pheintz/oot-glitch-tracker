# site/: public Astro site (Phase 1)

Static Astro 7 site built from `../content/`, deployed to GitHub Pages at
**https://remake.soh.tools** by `.github/workflows/build-deploy.yml` (every push to `main` + nightly).

| Route | What |
|---|---|
| `/` and `/latest/2/`… | Latest: approved feed items, 30 per page, plus "Recently discovered" and "Recently patched" |
| `/glitches/` | Table with filters (category, status, age, works on latest). Filters need JS; the table doesn't |
| `/glitches/<slug>/` | Summary, setup, version matrix, evidence (click-to-load embeds), git-based history |
| `/versions/`, `/discoverers/`, `/submit/`, `/about/`, `/search/` | As described in docs/design.md |
| `/feed.xml`, `/feed.json`, `/glitches.xml` | RSS / JSON Feed of Latest; RSS of new and patched glitches |
| `/api/glitches.json` | All glitches with evidence, for other tools |
| `/schema/*.schema.json` | The JSON Schemas, so their `$id`s resolve |

## How it fits together

- `src/content.config.ts` runs `scripts/lib/content.ts` (ajv, the same as CI) and throws on any
  error, then loads entries with Zod types generated from `../schema/` (`npm run gen`, output in
  `src/generated/`, which is gitignored).
- `src/lib/data.ts` has the sorted collections and derived views. `src/lib/setup.ts` parses setup
  text into blocks rendered without `set:html`. `src/lib/embed.ts` gets YouTube and Twitch embed
  info from evidence URLs.
- `../scripts/lib/history.ts` builds each glitch's timeline from git history.
- `scripts/search-index.mjs` runs Pagefind after `astro build`, over glitch pages only. With no
  glitches it skips the index, and `/search/` says there's nothing to search.
- `OGT_CONTENT_DIR` (relative to the repo root) builds from other content. CI uses
  `tests/fixtures/content` for the smoke tests.

## Commands (from the repo root)

```bash
npm run site:dev               # http://localhost:4321 (search index isn't built in dev)
npm run site:build             # site/dist with the Pagefind index
npm run check -w site          # astro check
npm run test:e2e -w site       # Playwright smoke tests (build first; stop any other astro preview)
```

Full smoke coverage uses the fixture content (bash):

```bash
OGT_CONTENT_DIR=tests/fixtures/content npm run site:build && OGT_CONTENT_DIR=tests/fixtures/content npm run test:e2e -w site
```

The first local Playwright run needs `npx playwright install chromium` (run inside `site/`).

## Going live (owner steps)

Actions deploys ignore CNAME files, so the custom domain lives in the repo's Pages settings:

1. Repo **Settings → Pages**: Source **GitHub Actions**, custom domain `remake.soh.tools`.
2. DNS for soh.tools (Squarespace Domains): `CNAME remake → pheintz.github.io`.
3. Once the DNS check passes, tick **Enforce HTTPS**.
4. Optional, recommended: verify `soh.tools` under the account's **Settings → Pages**, so no one else can claim its subdomains.
