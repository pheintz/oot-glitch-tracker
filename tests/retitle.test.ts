import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { externalIdFromUrl, retitleEvidence } from "../scripts/lib/retitle.ts";

describe("externalIdFromUrl", () => {
  it.each([
    ["https://www.youtube.com/watch?v=AAAAAAAAAAA&t=10s", "yt:AAAAAAAAAAA"],
    ["https://x.com/runner/status/1000000000000000001", "x:1000000000000000001"],
    ["https://www.twitch.tv/runner/clip/Abc", null],
    ["https://netflix.com/runner/status/1", null],
  ])("%s → %s", (url, id) => {
    expect(externalIdFromUrl(url)).toBe(id);
  });
});

describe("retitleEvidence", () => {
  it("changes only the title of the listed videos, and only when it differs", () => {
    const dir = mkdtempSync(join(tmpdir(), "ogt-"));
    mkdirSync(join(dir, "evidence"));
    const file = (n: string) => join(dir, "evidence", `${n}.yml`);
    const yaml = (post: string) =>
      `id: ev_${post}\nurl: https://x.com/runner/status/${post}\ntitle: "Old: title"\narea: graveyard\n`;
    writeFileSync(file("a"), yaml("1"));
    writeFileSync(file("b"), yaml("2"));
    const titles = new Map([["x:1", "New: title"]]);

    expect(retitleEvidence(dir, titles)).toHaveLength(1);
    expect(readFileSync(file("a"), "utf8")).toBe(yaml("1").replace("Old", "New"));
    expect(readFileSync(file("b"), "utf8")).toBe(yaml("2"));
    expect(retitleEvidence(dir, titles)).toEqual([]);
  });
});
