import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { compareVersions, validateContent } from "../scripts/lib/content.ts";
import { loadSchemas, REPO_ROOT } from "../scripts/lib/schemas.ts";

const schemas = loadSchemas();
/** Test-only content (never published); the real content/ starts empty. */
const FIXTURE_CONTENT = join(REPO_ROOT, "tests", "fixtures", "content");
const GLITCH = "glitches/sample-glitch.yml";
const EVIDENCE_ID = "ev_01M6WJQ7YHQCFXTT0RXYJXNC5W";
const GLITCH_ID = "gl_01M6WJQ6WFMHHNAN45NPZH64WZ";

let dir: string;
const file = (p: string) => join(dir, p);
const read = (p: string) => readFileSync(file(p), "utf8");
const write = (p: string, s: string) => writeFileSync(file(p), s);
const edit = (p: string, from: string | RegExp, to: string) => {
  const before = read(p);
  const after = before.replace(from, to);
  expect(after, `edit of ${p} must change something`).not.toBe(before);
  write(p, after);
};
const run = () => validateContent(dir, schemas);
const messages = (issues: { message: string }[]) => issues.map((i) => i.message).join("\n");

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ogt-content-"));
  cpSync(FIXTURE_CONTENT, dir, { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("repo content", () => {
  it("validates with no errors", () => {
    const report = validateContent(join(REPO_ROOT, "content"), schemas);
    expect(report.errors).toEqual([]);
  });

  it("test fixture content validates with no errors or warnings", () => {
    const report = validateContent(FIXTURE_CONTENT, schemas);
    expect(report.errors).toEqual([]);
    expect(report.warnings).toEqual([]);
  });
});

describe("cross-file rules", () => {
  it("baseline copy is clean", () => {
    expect(run().errors).toEqual([]);
  });

  it("reports schema errors with a line number", () => {
    edit(GLITCH, "category: other", "category: teleport");
    const [err] = run().errors;
    expect(err?.file).toBe("content/glitches/sample-glitch.yml");
    expect(err?.line).toBe(read(GLITCH).split("\n").indexOf("category: teleport") + 1);
  });

  it("slug must match filename", () => {
    edit(GLITCH, "slug: sample-glitch", "slug: other-name");
    expect(messages(run().errors)).toMatch(/must match the filename/);
  });

  it("evidence id must match filename", () => {
    cpSync(file(`evidence/${EVIDENCE_ID}.yml`), file("evidence/ev_01M6WJQ7YJ01DDNEWW61YCDPQY.yml"));
    expect(messages(run().errors)).toMatch(/must match the filename/);
  });

  it("cited evidence must exist", () => {
    rmSync(file(`evidence/${EVIDENCE_ID}.yml`));
    expect(messages(run().errors)).toMatch(`evidence ${EVIDENCE_ID} not found`);
  });

  it("tested versions must exist in versions.yml", () => {
    edit(
      GLITCH,
      "versions: []",
      'versions:\n  - {version: "9.9.9", works: true, tested: 2026-11-07}',
    );
    expect(messages(run().errors)).toMatch(/"9\.9\.9" is not in content\/versions\.yml/);
  });

  it("can't be marked working on the version that patched it", () => {
    edit(
      GLITCH,
      "versions: []",
      'versions:\n  - {version: "1.0.0", works: true, tested: 2026-11-07}',
    );
    edit(GLITCH, "status: rumored", "status: patched");
    edit(GLITCH, "patched_in: null", 'patched_in: "1.0.0"');
    expect(messages(run().errors)).toMatch(/marked working on 1\.0\.0/);
  });

  it("related glitches must exist and not be self", () => {
    write(GLITCH, `${read(GLITCH)}related: [${GLITCH_ID}]\n`);
    expect(messages(run().errors)).toMatch(/related to itself/);
  });

  it("versions.yml must be oldest first", () => {
    write(
      "versions.yml",
      '- {version: "1.0.1", released: 2026-11-20}\n- {version: "1.0.0", released: 2026-11-05}\n',
    );
    expect(messages(run().errors)).toMatch(/oldest first/);
  });

  it("rejects unexpected files such as .yaml", () => {
    cpSync(file(GLITCH), file("glitches/sample-glitch.yaml"));
    expect(messages(run().errors)).toMatch(/unexpected file/);
  });

  it("rejects duplicate YAML keys", () => {
    write(GLITCH, `${read(GLITCH)}status: patched\n`);
    expect(messages(run().errors)).toMatch(/[Uu]nique|duplicate/);
  });

  describe("feed", () => {
    const item = (month = "2026-11") =>
      `- evidence: ${EVIDENCE_ID}\n  approved_at: ${month}-07T12:00:00Z\n`;

    it("accepts a valid month file", () => {
      write("feed/2026-11.yml", item());
      const r = run();
      expect(r.errors).toEqual([]);
      expect(r.counts.feedItems).toBe(1);
    });

    it("approved_at must fall in the file's month", () => {
      write("feed/2026-12.yml", item("2026-11"));
      expect(messages(run().errors)).toMatch(/is not in 2026-12/);
    });

    it("file name must be YYYY-MM", () => {
      write("feed/november.yml", item());
      expect(messages(run().errors)).toMatch(/YYYY-MM/);
    });

    it("the same evidence can't appear twice", () => {
      write("feed/2026-11.yml", item() + item());
      expect(messages(run().errors)).toMatch(/already in the feed/);
    });

    it("warns (not errors) when the glitch PR hasn't merged yet", () => {
      cpSync(
        file(`evidence/${EVIDENCE_ID}.yml`),
        file("evidence/ev_01M6WJQ7YJ01DDNEWW61YCDPQY.yml"),
      );
      edit(
        "evidence/ev_01M6WJQ7YJ01DDNEWW61YCDPQY.yml",
        `id: ${EVIDENCE_ID}`,
        "id: ev_01M6WJQ7YJ01DDNEWW61YCDPQY",
      );
      write(
        "feed/2026-11.yml",
        `- evidence: ev_01M6WJQ7YJ01DDNEWW61YCDPQY\n  approved_at: 2026-11-07T12:00:00Z\n  glitch: ${GLITCH_ID}\n`,
      );
      const r = run();
      expect(r.errors).toEqual([]);
      expect(messages(r.warnings)).toMatch(/not \(yet\) listed/);
    });
  });

  describe("areas", () => {
    const fixtureVideo = "evidence/ev_01M6WJQ7YJ01DDNEWW61YCDPQY.yml";

    it("evidence must name an area that exists in areas.yml", () => {
      edit(fixtureVideo, "area: kokiri-forest", "area: goron-city");
      expect(messages(run().errors)).toMatch(/area "goron-city" is not in content\/areas\.yml/);
    });

    it("an alias can belong to only one area", () => {
      edit("areas.yml", "aliases: [lost woods]", "aliases: [lost woods, mido]");
      expect(messages(run().errors)).toMatch(/alias "mido" is also used by kokiri-forest/);
    });
  });

  describe("warnings", () => {
    it("first_seen should equal the earliest evidence", () => {
      edit(GLITCH, "first_seen: 2026-11-07T00:00:00Z", "first_seen: 2026-11-08T00:00:00Z");
      const r = run();
      expect(r.errors).toEqual([]);
      expect(messages(r.warnings)).toMatch(/differs from the earliest evidence/);
    });

    it("orphan evidence", () => {
      cpSync(
        file(`evidence/${EVIDENCE_ID}.yml`),
        file("evidence/ev_01M6WJQ7YJM29239P8N7XSSB56.yml"),
      );
      edit(
        "evidence/ev_01M6WJQ7YJM29239P8N7XSSB56.yml",
        `id: ${EVIDENCE_ID}`,
        "id: ev_01M6WJQ7YJM29239P8N7XSSB56",
      );
      expect(messages(run().warnings)).toMatch(/not referenced/);
    });
  });
});

describe("compareVersions", () => {
  it("compares numerically, not as strings", () => {
    expect(compareVersions("1.0.10", "1.0.9")).toBeGreaterThan(0);
    expect(compareVersions("1.2.0", "1.10.0")).toBeLessThan(0);
    expect(compareVersions("2.0.0", "2.0.0")).toBe(0);
  });
});
