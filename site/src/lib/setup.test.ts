import { describe, expect, it } from "vitest";
import { inline, parseSetup } from "./setup.ts";

const t = (text: string) => ({ code: false, text });

describe("parseSetup", () => {
  it("turns numbered lines into one ordered list", () => {
    expect(parseSetup("1. Stand by the door.\n2. Swing.\n")).toEqual([
      { type: "ol", items: [[t("Stand by the door.")], [t("Swing.")]] },
    ]);
  });

  it("separates paragraphs and bullet lists", () => {
    expect(parseSetup("Works as child only.\nNeeds sticks.\n\n- Deku Stick\n- Patience")).toEqual([
      { type: "p", text: [t("Works as child only. Needs sticks.")] },
      { type: "ul", items: [[t("Deku Stick")], [t("Patience")]] },
    ]);
  });

  it("continues a list item on an indented line", () => {
    expect(parseSetup("1. Stand here\n   facing left.\n2. Go")).toEqual([
      { type: "ol", items: [[t("Stand here"), t(" "), t("facing left.")], [t("Go")]] },
    ]);
  });

  it("keeps HTML as plain text (Astro escapes it when rendering)", () => {
    expect(parseSetup("<img src=x onerror=alert(1)>")).toEqual([
      { type: "p", text: [t("<img src=x onerror=alert(1)>")] },
    ]);
  });
});

describe("inline", () => {
  it("splits out `code` spans", () => {
    expect(inline("press `Z` then `A`")).toEqual([
      t("press "),
      { code: true, text: "Z" },
      t(" then "),
      { code: true, text: "A" },
    ]);
  });
});
