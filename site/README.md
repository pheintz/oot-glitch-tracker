# site/: public Astro site (Phase 1)

Not started. Built from `content/`, deployed to GitHub Pages (docs/design.md, "Public site").

Phase 1 notes:

- Don't use Astro's default YAML loader for content. It parses dates into `Date` objects, but
  the schemas (and `scripts/lib/yaml.ts`) keep them as strings. Use a custom loader built on the
  same `yaml` package.
- Generate the Zod types from `schema/*.schema.json`, and dereference the `common.schema.json`
  `$ref`s first.
- Host: **`https://remake.soh.tools`**. Set `site: "https://remake.soh.tools"` and `base: "/"`, and
  commit `site/public/CNAME` containing `remake.soh.tools`. In repo Settings → Pages, set the source
  to "GitHub Actions" and the custom domain to `remake.soh.tools` *before* the owner adds the
  `remake` CNAME → `pheintz.github.io` record in Google Cloud DNS. Verifying `soh.tools` under the
  account's Pages settings also protects every subdomain from takeover.
- Publish `schema/*.schema.json` at `/schema/` so the schema `$id`s resolve.
- Delete the placeholder `content/glitches/sample-glitch.yml` and its evidence before the site goes public.
