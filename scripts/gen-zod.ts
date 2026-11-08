/**
 * Write site/src/generated/schemas.ts from schema/*.schema.json.
 * Runs before every site dev/build/check (see site/package.json). The output is gitignored.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { REPO_ROOT, SCHEMA_DIR } from "./lib/schemas.ts";
import { generateZod } from "./lib/zod-gen.ts";

const files = readdirSync(SCHEMA_DIR)
  .filter((f) => f.endsWith(".schema.json"))
  .sort()
  .map((file) => ({ file, schema: JSON.parse(readFileSync(join(SCHEMA_DIR, file), "utf8")) }));

const outDir = join(REPO_ROOT, "site", "src", "generated");
const outFile = join(outDir, "schemas.ts");
mkdirSync(outDir, { recursive: true });
writeFileSync(outFile, generateZod(files));
console.log(`wrote ${relative(REPO_ROOT, outFile)} from ${files.length} schemas`);
