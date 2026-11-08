// Build the Pagefind search index over glitch pages only (dist/glitches/<slug>/index.html).
// Restricting the files, rather than relying on data-pagefind-body, means other pages never
// show up in results, even when there are no glitches. With no glitch pages yet there's nothing
// to index, so the index is skipped; the search page says so instead of loading a missing index.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import * as pagefind from "pagefind";

const SITE = "dist";
const glitchDir = join(SITE, "glitches");
const pages = existsSync(glitchDir)
  ? readdirSync(glitchDir, { withFileTypes: true }).filter(
      (d) => d.isDirectory() && existsSync(join(glitchDir, d.name, "index.html")),
    )
  : [];

if (pages.length === 0) {
  console.log("search index: no glitch pages yet, skipping");
  process.exit(0);
}

const fail = (step, errors) => {
  if (errors?.length) {
    console.error(`search index: ${step} failed:\n  ${errors.join("\n  ")}`);
    process.exit(1);
  }
};

const { index, errors } = await pagefind.createIndex({});
fail("createIndex", errors);
if (!index) fail("createIndex", ["no index returned"]);
const added = await index.addDirectory({ path: SITE, glob: "glitches/*/index.html" });
fail("addDirectory", added.errors);
const written = await index.writeFiles({ outputPath: join(SITE, "pagefind") });
fail("writeFiles", written.errors);
await pagefind.close();
console.log(`search index: ${added.page_count} glitch page(s) indexed into ${written.outputPath}`);
