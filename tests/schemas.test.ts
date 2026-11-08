import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadSchemas, SCHEMA_DIR } from "../scripts/lib/schemas.ts";
import { loadYaml } from "../scripts/lib/yaml.ts";

/**
 * Fixture layout (the same files drive worker/tests/test_schemas.py):
 *   schema/fixtures/<schema>/valid/*.{yml,json}    must pass
 *   schema/fixtures/<schema>/invalid/<keyword>--<description>.{yml,json}
 *     must fail, and one of the errors must come from <keyword>,
 *     so a fixture can't pass by failing for an unrelated reason.
 */
const FIXTURES = join(SCHEMA_DIR, "fixtures");
const schemas = loadSchemas();
const withFixtures = schemas.names.filter((n) => n !== "common");

function fixtures(schema: string, kind: "valid" | "invalid") {
  const dir = join(FIXTURES, schema, kind);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /\.(ya?ml|json)$/.test(f))
    .map((f) => {
      const parsed = loadYaml(readFileSync(join(dir, f), "utf8"));
      expect(parsed.errors, `${schema}/${kind}/${f} must parse`).toEqual([]);
      return { name: f, data: parsed.data };
    });
}

describe("schemas", () => {
  it("all compile in strict mode", () => {
    for (const name of schemas.names) expect(() => schemas.validator(name)).not.toThrow();
  });

  it.each(withFixtures)("%s has valid and invalid fixtures", (schema) => {
    expect(fixtures(schema, "valid").length).toBeGreaterThan(0);
    expect(fixtures(schema, "invalid").length).toBeGreaterThan(0);
  });

  it("every fixture directory belongs to a schema", () => {
    for (const dir of readdirSync(FIXTURES)) expect(withFixtures).toContain(dir);
  });

  describe.each(withFixtures)("%s", (schema) => {
    const validate = schemas.validator(schema);

    it.each(fixtures(schema, "valid"))("accepts $name", ({ data }) => {
      const ok = validate(data);
      expect(validate.errors ?? [], "unexpected errors").toEqual([]);
      expect(ok).toBe(true);
    });

    it.each(fixtures(schema, "invalid"))("rejects $name", ({ name, data }) => {
      const expected = name.split("--")[0];
      expect(name, "invalid fixture names start with <keyword>--").toContain("--");
      expect(validate(data)).toBe(false);
      expect((validate.errors ?? []).map((e) => e.keyword)).toContain(expected);
    });
  });
});

describe("extraction schema stays in sync with common.schema.json", () => {
  const read = (f: string) => JSON.parse(readFileSync(join(SCHEMA_DIR, f), "utf8"));
  const common = read("common.schema.json").$defs;
  const item = read("extraction.schema.json").properties.glitches.items.properties;

  it("category enum", () => {
    expect(item.category.enum).toEqual(common.category.enum);
  });

  it("age enum (plus null for unknown)", () => {
    expect(item.age.enum.filter((v: unknown) => v !== null)).toEqual(common.age.enum);
  });

  it("has no $ref (must stay self-contained for LLM structured output)", () => {
    const keys: string[] = [];
    const collect = (node: unknown): void => {
      if (node && typeof node === "object") {
        for (const [k, v] of Object.entries(node)) {
          keys.push(k);
          collect(v);
        }
      }
    };
    collect(read("extraction.schema.json"));
    expect(keys).not.toContain("$ref");
  });
});
