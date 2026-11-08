/**
 * The edge publisher writes content/ files directly to main (feed, evidence, sources). Inside the
 * Worker they're checked with the generated Zod schemas; here the same serializers' output goes
 * through the canonical ajv validator (scripts/lib/content.ts), exactly as CI would check it.
 */
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RawItem } from "../edge/src/generated/schemas.ts";
import {
  appendFeed,
  appendSources,
  attachEvidence,
  checkGlitch,
  evidenceFor,
  evidenceYaml,
  glitchYaml,
} from "../edge/src/lib/content-files.ts";
import { validateContent } from "../scripts/lib/content.ts";
import { loadSchemas, REPO_ROOT, SCHEMA_DIR } from "../scripts/lib/schemas.ts";
import { newId } from "../scripts/lib/ulid.ts";

const schemas = loadSchemas();
const rawFixtures = readdirSync(join(SCHEMA_DIR, "fixtures", "raw-item", "valid")).map(
  (f) =>
    JSON.parse(
      readFileSync(join(SCHEMA_DIR, "fixtures", "raw-item", "valid", f), "utf8"),
    ) as RawItem,
);
const discordItem: RawItem = {
  source: "discord",
  external_id: "dc:600000000000000006",
  url: "https://discord.com/channels/1/2/600000000000000006",
  text: `a long message ${"x".repeat(400)}`,
  author: { name: "Runner", source_handle: "800000000000000008" },
  published_at: "2026-11-07T04:00:00Z",
  tracked_source: false,
};

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "ogt-edge-content-"));
  for (const sub of ["glitches", "evidence", "feed"]) mkdirSync(join(dir, sub));
  copyFileSync(join(REPO_ROOT, "content", "versions.yml"), join(dir, "versions.yml"));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("publisher output passes the canonical validator", () => {
  it("evidence, feed, sources and a new glitch, written as the publisher writes them", () => {
    const items = [...rawFixtures, discordItem];
    const evidence = items.map((item) => evidenceFor(item, newId("ev")));
    for (const e of evidence) writeFileSync(join(dir, "evidence", `${e.id}.yml`), evidenceYaml(e));

    const glitch = checkGlitch({
      id: newId("gl"),
      slug: "ledge-clip",
      name: "Ledge Clip",
      aliases: ["lc"],
      summary: "Clip through a ledge.",
      category: "clip",
      status: "reproduced",
      rta_viable: false,
      age: "child",
      setup: "1. Stand here.\n2. Jump.",
      versions: [{ version: "1.0.0", works: true, tested: "2026-11-07" }],
      patched_in: null,
      discovered_by: [{ name: "ExampleRunner", url: "https://youtube.com/@example" }],
      first_seen: [...evidence.map((e) => e.published_at)].sort()[0],
      evidence: evidence.map((e) => e.id),
      updated: "2026-11-07",
    });
    writeFileSync(join(dir, "glitches", "ledge-clip.yml"), glitchYaml(glitch));

    const feed = appendFeed("# November\n[]\n", [
      {
        evidence: evidence[0]!.id,
        approved_at: "2026-11-07T10:00:00Z",
        glitch: glitch.id,
        blurb: "First confirmation.",
      },
      ...evidence
        .slice(1)
        .map((e, i) => ({ evidence: e.id, approved_at: `2026-11-07T1${i + 1}:00:00Z` })),
    ]);
    writeFileSync(join(dir, "feed", "2026-11.yml"), feed.text);

    const sources = appendSources("# Tracked accounts\n[]\n", [
      {
        kind: "youtube",
        handle: "@example",
        channel_id: "UCAAAAAAAAAAAAAAAAAAAAAA",
        name: "ExampleRunner",
        added: "2026-11-07",
      },
    ]);
    writeFileSync(join(dir, "sources.yml"), sources.text);

    const report = validateContent(dir, schemas);
    expect(report.errors).toEqual([]);
    expect(report.warnings).toEqual([]);
    expect(report.counts).toMatchObject({
      glitches: 1,
      evidence: items.length,
      feedItems: items.length,
      sources: 1,
    });
  });

  it("attaching evidence keeps the file valid", () => {
    const extra = evidenceFor(
      { ...rawFixtures[0]!, external_id: "yt:CCCCCCCCCCC", published_at: "2026-11-01T00:00:00Z" },
      newId("ev"),
    );
    writeFileSync(join(dir, "evidence", `${extra.id}.yml`), evidenceYaml(extra));
    const path = join(dir, "glitches", "ledge-clip.yml");
    const { text, glitch } = attachEvidence(readFileSync(path, "utf8"), [extra], "2026-11-08");
    writeFileSync(path, text);
    expect(glitch.first_seen).toBe("2026-11-01T00:00:00Z");
    expect(validateContent(dir, schemas).errors).toEqual([]);
  });
});
