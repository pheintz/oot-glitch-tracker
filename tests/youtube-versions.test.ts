import { describe, expect, it } from "vitest";
import { useYoutubeVersions } from "../scripts/lib/youtube-versions.ts";

type V = { id: string; platform: "x" | "youtube"; title: string };
const x = (id: string): V => ({ id, platform: "x", title: `post ${id}` });
const yt = (id: string): V => ({ id, platform: "youtube", title: `video ${id}` });

describe("useYoutubeVersions", () => {
  it("plays an X post from YouTube when there's a version, and lists that video once", () => {
    const dump = { Runner: [x("1"), x("2")], "Runner on YouTube": [yt("AAAAAAAAAAA"), yt("B")] };
    expect(useYoutubeVersions(dump, { "1": yt("AAAAAAAAAAA") })).toEqual({
      Runner: [{ ...yt("AAAAAAAAAAA"), x_post: "1" }, x("2")],
      "Runner on YouTube": [yt("B")],
    });
  });

  it("keeps a video whose X post isn't in the dump", () => {
    const dump = { Runner: [yt("AAAAAAAAAAA")] };
    expect(useYoutubeVersions(dump, { "9": yt("AAAAAAAAAAA") })).toEqual(dump);
  });
});
