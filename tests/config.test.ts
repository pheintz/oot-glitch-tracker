import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type Limit, type LimitTree, limits } from "../config/limits.ts";
import { REPO_ROOT } from "../scripts/lib/schemas.ts";
import { loadYaml } from "../scripts/lib/yaml.ts";

function leaves(tree: LimitTree, prefix = ""): [string, Limit][] {
  return Object.entries(tree).flatMap(([k, v]) =>
    "unit" in v && "source" in v
      ? [[prefix + k, v as Limit]]
      : leaves(v as LimitTree, `${prefix + k}.`),
  );
}

const yml = (f: string) => {
  const parsed = loadYaml(readFileSync(join(REPO_ROOT, "config", f), "utf8"));
  expect(parsed.errors).toEqual([]);
  return parsed.data as Record<string, unknown>;
};

describe("config/limits.ts", () => {
  const all = leaves(limits);

  it("has entries", () => expect(all.length).toBeGreaterThan(50));

  it.each(all)("%s has a source, verified date and sane value", (_, limit) => {
    expect(limit.source).toMatch(/^https:\/\//);
    expect(limit.verified).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    if (limit.value === null)
      expect(limit.note, "unpublished limits must say what to do").toBeTruthy();
    else expect(Number.isFinite(limit.value) && limit.value >= 0).toBe(true);
  });
});

describe("config/ranking.yml", () => {
  const ranking = yml("ranking.yml") as { weights: Record<string, number> };

  it("weights sum to 1", () => {
    const sum = Object.values(ranking.weights).reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1, 10);
  });
});

describe("config/keywords.yml", () => {
  const k = yml("keywords.yml") as Record<string, string[]>;

  it.each(["remake_markers", "glitch_terms", "classic_markers", "discovery_queries"])(
    "%s is a non-empty list",
    (key) => {
      expect(Array.isArray(k[key]) && (k[key] ?? []).length > 0).toBe(true);
    },
  );

  it("keeps discovery to 4 queries per run (search.list budget)", () => {
    expect(k.discovery_queries?.length).toBeLessThanOrEqual(4);
  });
});
