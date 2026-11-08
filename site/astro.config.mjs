// @ts-check
import { fileURLToPath } from "node:url";
import { defineConfig } from "astro/config";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

export default defineConfig({
  // Owner decision 2026-11-07: public site at remake.soh.tools (docs/design-deltas.md).
  site: "https://remake.soh.tools",
  base: "/",
  // Astro 7 defaults to "jsx" whitespace rules, which drop the spaces between inline elements.
  compressHTML: true,
  vite: {
    // content/, schema/ and the shared validator live outside site/.
    define: { __REPO_ROOT__: JSON.stringify(repoRoot) },
    server: { fs: { allow: [repoRoot] } },
  },
});
