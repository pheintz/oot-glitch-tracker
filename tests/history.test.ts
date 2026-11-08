import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { diff, glitchHistory } from "../scripts/lib/history.ts";

let repo: string;
let day = 1;
const git = (...args: string[]) =>
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], {
    cwd: repo,
    env: {
      ...process.env,
      GIT_AUTHOR_DATE: `2026-11-0${day}T12:00:00Z`,
      GIT_COMMITTER_DATE: `2026-11-0${day}T12:00:00Z`,
    },
    stdio: "ignore",
  });
const commit = (msg: string) => {
  git("add", "-A");
  git("commit", "-q", "-m", msg);
  day++;
};
const yml = (lines: string[]) => `${lines.join("\n")}\n`;
const V100 = ['  - version: "1.0.0"', "    works: true", "    tested: 2026-11-02"];

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), "ogt-history-"));
  git("init", "-q", "-b", "main");
  mkdirSync(join(repo, "content", "glitches"), { recursive: true });
  const original = join(repo, "content", "glitches", "ledge-warp.yml");
  const renamed = join(repo, "content", "glitches", "ledge-clip.yml");
  const head = (slug: string, name: string) => [`slug: ${slug}`, `name: ${name}`, "summary: s"];

  writeFileSync(
    original,
    yml([
      ...head("ledge-warp", "Ledge Warp"),
      "status: rumored",
      "versions: []",
      "patched_in: null",
    ]),
  );
  commit("add ledge warp");

  writeFileSync(
    original,
    yml([
      ...head("ledge-warp", "Ledge Warp"),
      "status: reproduced",
      "versions:",
      '  - {version: "1.0.0", works: true, tested: 2026-11-02}',
      "patched_in: null",
    ]),
  );
  commit("second confirmation");

  // Reformatting only (flow → block style): no event expected.
  writeFileSync(
    original,
    yml([
      ...head("ledge-warp", "Ledge Warp"),
      "status: reproduced",
      "versions:",
      ...V100,
      "patched_in: null",
    ]),
  );
  commit("reformat");

  // A slug rename changes the filename, slug and name only, so git's rename detection follows it.
  renameSync(original, renamed);
  writeFileSync(
    renamed,
    yml([
      ...head("ledge-clip", "Ledge Clip"),
      "status: reproduced",
      "versions:",
      ...V100,
      "patched_in: null",
    ]),
  );
  commit("rename to ledge clip");

  writeFileSync(
    renamed,
    yml([
      ...head("ledge-clip", "Ledge Clip"),
      "status: patched",
      "versions:",
      ...V100,
      '  - version: "1.0.1"',
      "    works: false",
      "    tested: 2026-11-05",
      'patched_in: "1.0.1"',
    ]),
  );
  commit("patched in 1.0.1");
});

afterAll(() => rmSync(repo, { recursive: true, force: true }));

describe("glitchHistory", () => {
  it("follows the file through a rename and skips no-op commits", () => {
    const events = glitchHistory(repo, "content/glitches/ledge-clip.yml");
    expect(events.map((e) => e.subject)).toEqual([
      "add ledge warp",
      "second confirmation",
      "rename to ledge clip",
      "patched in 1.0.1",
    ]);
    expect(events[0]?.date.startsWith("2026-11-01")).toBe(true);
  });

  it("describes each change", () => {
    const [added, confirmed, renamed, patched] = glitchHistory(
      repo,
      "content/glitches/ledge-clip.yml",
    );
    expect(added?.changes).toEqual([{ kind: "added", status: "rumored" }]);
    expect(confirmed?.changes).toEqual([
      { kind: "status", from: "rumored", to: "reproduced" },
      { kind: "tested", version: "1.0.0", works: true },
    ]);
    expect(renamed?.changes).toEqual([
      { kind: "renamed", from: "ledge-warp", to: "ledge-clip" },
      { kind: "edited", fields: ["name"] },
    ]);
    expect(patched?.changes).toEqual([
      { kind: "status", from: "reproduced", to: "patched" },
      { kind: "tested", version: "1.0.1", works: false },
      { kind: "patched", version: "1.0.1", previously: null },
    ]);
  });

  it("returns [] outside a git repo", () => {
    expect(glitchHistory(tmpdir(), "nope.yml")).toEqual([]);
  });
});

describe("diff", () => {
  it("reports a version that stopped working", () => {
    const a = { status: "reproduced", versions: [{ version: "1.0.0", works: true }] };
    const b = { status: "reproduced", versions: [{ version: "1.0.0", works: false }] };
    expect(diff(a, b)).toEqual([
      { kind: "tested", version: "1.0.0", works: false, previously: true },
    ]);
  });

  it("ignores the updated date on its own", () => {
    expect(
      diff(
        { status: "rumored", updated: "2026-11-01" },
        { status: "rumored", updated: "2026-11-02" },
      ),
    ).toEqual([]);
  });
});
