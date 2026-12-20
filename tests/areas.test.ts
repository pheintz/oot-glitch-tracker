import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type Area, areaFromText, areaFromZsrPage, guessArea } from "../scripts/lib/areas.ts";
import { REPO_ROOT } from "../scripts/lib/schemas.ts";
import { loadYaml } from "../scripts/lib/yaml.ts";

const areas = loadYaml(readFileSync(join(REPO_ROOT, "content", "areas.yml"), "utf8"))
  .data as Area[];

describe("areaFromText", () => {
  it.each([
    ["Ocarina of Time Remake - Fire Temple Scarecrow Skip", "fire-temple"],
    ["Oot26 Fire Temple 3-Keys Skip Boulder Maze to Flare Dancer", "fire-temple"],
    ["OoT 2026 - ZD | JSC past Jabu Jabu", "zora-domain"],
    ["Optimal Jabu out of bounds to Barinade route (via Ruto Teleport)", "lord-jabu-jabus-belly"],
    ["Ocarina of Time Remake - DMT Bean Skip", "death-mountain-trail"],
    ["Twinrova 2 Cycle (Hammer + Kokiri Sword)", "twinrova"],
    ["Phantom Ganon 2 Cycle w/Hammer Cancelling", "phantom-ganon"],
    ["OoT26: Ganon's Castle Iron Knuckles strat", "inside-ganondorfs-castle"],
    ["Skip Longshot in Tower Collapse", "inside-ganondorfs-castle"],
    ["Forest BK Skip (Shieldless, Scaleless)", "forest-temple"],
    ["dc bomb hover", "dodongo-cavern"],
    ["OOT26: Lenseless Wasteland", "mirage-desert"],
    ["General - run vs roll as child", "general"],
  ])("%s → %s", (title, slug) => {
    expect(areaFromText(areas, title)).toBe(slug);
  });

  it("matches whole words only", () => {
    expect(areaFromText(areas, "Flare dance practice")).toBeNull(); // "dc" isn't in "dance"
    expect(areaFromText(areas, "Kokiri Sword quickspin")).toBeNull(); // not Kokiri Forest
  });
});

describe("guessArea", () => {
  it("prefers the ZSR page, then the title, then the description", () => {
    expect(
      guessArea(areas, { title: "Fire Temple thing", zsrPage: "/oot2026/boss/twinrova" }),
    ).toEqual({ slug: "twinrova", how: "zsr" });
    expect(guessArea(areas, { title: "Graveyard clip", description: "in kakariko" })).toEqual({
      slug: "graveyard",
      how: "title",
    });
    expect(
      guessArea(areas, { title: "new skip", description: "done in the Water Temple" }),
    ).toEqual({ slug: "water-temple", how: "description" });
    expect(guessArea(areas, { title: "hoolahoop" })).toEqual({ slug: null, how: null });
  });

  it("reads ZR as Zora River in a title, but as the button in a description", () => {
    expect(guessArea(areas, { title: "NOoT ZR Owl Skip" })).toEqual({
      slug: "zora-river",
      how: "title",
    });
    expect(
      guessArea(areas, {
        title: "Use Deku sticks with 0 item count (1.0)",
        description: "Double tap ZR and then hold ZL while stepping onto a down slope.",
      }),
    ).toEqual({ slug: null, how: null });
  });

  it("maps technique and general pages, and ignores route pages", () => {
    expect(areaFromZsrPage(areas, "/oot2026/tech/hookshot-storage")).toBe("techniques");
    expect(areaFromZsrPage(areas, "/oot2026/player-state-glitches/puberty-skip")).toBe(
      "techniques",
    );
    expect(areaFromZsrPage(areas, "/oot2026/general/movement-speeds")).toBe("general");
    expect(areaFromZsrPage(areas, "/oot2026/route/child-dungeons")).toBeNull();
    expect(areaFromZsrPage(areas, "/oot2026/area/dmc")).toBe("death-mountain-crater");
  });
});
