import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { loadSchemas, REPO_ROOT, SCHEMA_DIR } from "../scripts/lib/schemas.ts";
import { loadYaml } from "../scripts/lib/yaml.ts";
import { generateZod } from "../scripts/lib/zod-gen.ts";

/**
 * The generated Zod must agree with ajv on every fixture, except where the failure comes from
 * a rule that only ajv enforces (formats, if/then/else, uniqueItems).
 */
type ZodLike = { safeParse(v: unknown): { success: boolean; error?: unknown } };
const camel = (s: string) => s.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());

const files = readdirSync(SCHEMA_DIR)
  .filter((f) => f.endsWith(".schema.json"))
  .sort()
  .map((file) => ({ file, schema: JSON.parse(readFileSync(join(SCHEMA_DIR, file), "utf8")) }));
const schemas = loadSchemas();
let generated: Record<string, ZodLike>;

beforeAll(async () => {
  // Inside the repo so "astro/zod" resolves from node_modules; gitignored.
  const dir = join(REPO_ROOT, "node_modules", ".cache", "ogt-zod-test");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "schemas.ts");
  writeFileSync(file, generateZod(files));
  generated = await import(/* @vite-ignore */ `${file}?t=${Date.now()}`);
});

function fixtures(schema: string, kind: "valid" | "invalid") {
  const dir = join(SCHEMA_DIR, "fixtures", schema, kind);
  return readdirSync(dir).map((name) => ({
    name,
    data: loadYaml(readFileSync(join(dir, name), "utf8")).data,
  }));
}

const withFixtures = files
  .map((f) => f.file.replace(".schema.json", ""))
  .filter((n) => n !== "common");

describe.each(withFixtures)("generated Zod for %s", (schema) => {
  const zodSchema = () => generated[`${camel(schema)}Schema`] as ZodLike;

  it.each(fixtures(schema, "valid"))("accepts $name", ({ data }) => {
    expect(zodSchema().safeParse(data).success).toBe(true);
  });

  it.each(fixtures(schema, "invalid"))(
    "rejects $name unless only ajv enforces the rule",
    ({ data }) => {
      const validate = schemas.validator(schema);
      validate(data);
      const ajvOnly = (validate.errors ?? []).every(
        (e) =>
          e.keyword === "format" ||
          e.keyword === "uniqueItems" ||
          e.keyword === "if" ||
          /\/(then|else)\//.test(e.schemaPath),
      );
      if (!ajvOnly) expect(zodSchema().safeParse(data).success).toBe(false);
    },
  );
});

describe("generateZod", () => {
  it("throws on keywords it doesn't support", () => {
    const bad = [
      {
        file: "x.schema.json",
        schema: { type: "object", properties: { a: { type: "string", oneOf: [] } } },
      },
    ];
    expect(() => generateZod(bad)).toThrow(/unsupported JSON Schema keyword "oneOf"/);
  });
});
