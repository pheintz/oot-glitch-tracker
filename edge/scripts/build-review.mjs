// Build the review app into review-app/dist/review/ (served by the review Worker's assets binding).
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { build } from "esbuild";

const out = "review-app/dist/review";
rmSync("review-app/dist", { recursive: true, force: true });
mkdirSync(out, { recursive: true });
await build({
  entryPoints: ["review-app/src/main.ts"],
  bundle: true,
  format: "esm",
  target: "es2022",
  minify: true,
  sourcemap: true,
  outfile: `${out}/app.js`,
  logLevel: "warning",
});
cpSync("review-app/public", out, { recursive: true });
console.log(`review app built into ${out}`);
