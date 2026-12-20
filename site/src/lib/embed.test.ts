import { describe, expect, it } from "vitest";
import { embedFor, parseYouTubeTime, playerUrlFor, thumbnailFor } from "./embed.ts";

describe("embedFor", () => {
  it.each([
    ["https://www.youtube.com/watch?v=AAAAAAAAAAA&t=83s", 83],
    ["https://youtu.be/AAAAAAAAAAA?t=1m23s", 83],
    ["https://m.youtube.com/watch?v=AAAAAAAAAAA", 0],
    ["https://www.youtube.com/shorts/AAAAAAAAAAA", 0],
    ["https://www.youtube.com/live/AAAAAAAAAAA?t=3723", 3723],
  ])("YouTube %s", (url, start) => {
    expect(embedFor(url)).toEqual({ kind: "youtube", videoId: "AAAAAAAAAAA", start });
  });

  it("prefers the evidence's timestamp_s over the URL's t=", () => {
    expect(embedFor("https://www.youtube.com/watch?v=AAAAAAAAAAA&t=10", 99)).toMatchObject({
      start: 99,
    });
  });

  it.each([
    "https://clips.twitch.tv/FancyClipName-abc123",
    "https://www.twitch.tv/somerunner/clip/FancyClipName-abc123",
  ])("Twitch clip %s", (url) => {
    expect(embedFor(url)).toEqual({ kind: "twitch", clip: "FancyClipName-abc123" });
  });

  it.each([
    "https://x.com/somerunner/status/1000000000000000001",
    "https://twitter.com/somerunner/status/1000000000000000001?s=20",
    "https://x.com/somerunner/status/1000000000000000001/video/1",
  ])("X post %s", (url) => {
    expect(embedFor(url)).toEqual({ kind: "x", postId: "1000000000000000001" });
  });

  it.each([
    "https://example.com/watch?v=AAAAAAAAAAA",
    "https://www.youtube.com/watch?v=short",
    "https://www.youtube.com/@channel",
    "https://www.twitch.tv/somerunner",
    "https://x.com/somerunner",
    "https://x.com/somerunner/status/abc",
    "https://example.com/somerunner/status/123",
    "not a url",
    "javascript:alert(1)",
  ])("no embed for %s", (url) => {
    expect(embedFor(url)).toBeNull();
  });
});

describe("parseYouTubeTime", () => {
  it.each([
    [null, 0],
    ["", 0],
    ["45", 45],
    ["45s", 45],
    ["2m", 120],
    ["1h0m5s", 3605],
    ["garbage", 0],
  ])("%s → %d", (t, s) => {
    expect(parseYouTubeTime(t)).toBe(s);
  });
});

describe("thumbnailFor / playerUrlFor", () => {
  it("builds YouTube's thumbnail and player URLs from the video ID", () => {
    const yt = embedFor("https://www.youtube.com/watch?v=AAAAAAAAAAA&t=83s");
    expect(thumbnailFor(yt)).toBe("https://i.ytimg.com/vi/AAAAAAAAAAA/hqdefault.jpg");
    expect(playerUrlFor(yt)).toBe("https://www.youtube.com/embed/AAAAAAAAAAA");
  });

  it("has none for X, Twitch or unknown links", () => {
    for (const url of [
      "https://x.com/someone/status/123",
      "https://clips.twitch.tv/SomeClip",
      "https://example.com/video",
    ]) {
      expect(thumbnailFor(embedFor(url))).toBeNull();
      expect(playerUrlFor(embedFor(url))).toBeNull();
    }
  });
});
