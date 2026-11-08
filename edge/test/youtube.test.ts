import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { deriveSecret } from "../src/lib/crypto.ts";
import { pacificDay } from "../src/lib/util.ts";
import {
  parseDuration,
  parseNotification,
  requestSubscription,
  videoIdFromUrl,
  YouTubeApi,
} from "../src/lib/youtube.ts";
import { pollUploads, renewSubscriptions } from "../src/lib/youtube-intake.ts";
import { addSource, CHANNEL, fakeFetch, json, resetDb } from "./helpers.ts";

beforeEach(resetDb);

/** Recorded-shape fixtures (the documented response formats of the Data API v3). */
const playlistItems = (ids: string[]) => ({
  kind: "youtube#playlistItemListResponse",
  items: ids.map((videoId) => ({ contentDetails: { videoId } })),
});
const videos = (ids: string[]) => ({
  kind: "youtube#videoListResponse",
  items: ids.map((id) => ({
    id,
    snippet: {
      publishedAt: "2026-11-07T02:00:00Z",
      channelId: CHANNEL,
      channelTitle: "ExampleRunner",
      title: `Remake clip ${id}`,
      description: "Switch 2, version 1.0.0",
      thumbnails: { high: { url: `https://i.ytimg.com/vi/${id}/hqdefault.jpg` } },
    },
    contentDetails: { duration: "PT3M34S", caption: "false" },
  })),
});
const youtubeApi = () =>
  fakeFetch((_req, url) => {
    if (url.hostname !== "www.googleapis.com") return undefined;
    if (url.pathname.endsWith("/playlistItems"))
      return json(playlistItems(["AAAAAAAAAAA", "BBBBBBBBBBB"]));
    if (url.pathname.endsWith("/videos"))
      return json(videos((url.searchParams.get("id") ?? "").split(",")));
    return undefined;
  });

describe("parsing", () => {
  it("skips deleted entries and malformed XML", () => {
    const deleted = `<feed xmlns:at="http://purl.org/atompub/tombstones/1.0"><at:deleted-entry ref="yt:video:AAAAAAAAAAA" when="2026-11-07T00:00:00+00:00"/></feed>`;
    expect(parseNotification(deleted)).toEqual([]);
    expect(parseNotification("<not xml")).toEqual([]);
  });

  it("reads ISO durations and video URLs", () => {
    expect(parseDuration("PT3M34S")).toBe(214);
    expect(parseDuration("PT1H")).toBe(3600);
    expect(parseDuration("P1DT1S")).toBe(86401);
    expect(parseDuration(undefined)).toBeNull();
    expect(videoIdFromUrl("https://m.youtube.com/watch?v=AAAAAAAAAAA&t=5")).toBe("AAAAAAAAAAA");
    expect(videoIdFromUrl("https://www.youtube.com/shorts/AAAAAAAAAAA")).toBe("AAAAAAAAAAA");
    expect(videoIdFromUrl("https://example.com/watch?v=AAAAAAAAAAA")).toBeNull();
  });
});

describe("Data API client", () => {
  it("batches video details and counts quota per Pacific day", async () => {
    const f = youtubeApi();
    const api = new YouTubeApi("key", env.DB, f);
    const ids = Array.from({ length: 60 }, (_, i) => `V${String(i).padStart(10, "0")}`);
    const out = await api.videos(ids);
    expect(out).toHaveLength(60);
    expect(f.calls).toHaveLength(2); // 50 + 10
    expect(out[0]).toMatchObject({
      durationS: 214,
      hasCaptions: false,
      channelTitle: "ExampleRunner",
    });
    const q = await env.DB.prepare("SELECT youtube_units FROM quota WHERE day = ?")
      .bind(pacificDay())
      .first();
    expect(q).toEqual({ youtube_units: 2 });
  });
});

describe("backup poll", () => {
  it("adds uploads it hasn't seen and fetches details only for those", async () => {
    await addSource("youtube", "@example", CHANNEL);
    await env.DB.prepare(
      "INSERT INTO raw_items (id, source, external_id, url, author_name, published_at, payload_json, created_at, updated_at) VALUES ('ri_x', 'youtube', 'yt:AAAAAAAAAAA', 'u', 'a', 'p', '{}', 'c', 'u')",
    ).run();
    const f = youtubeApi();
    const result = await pollUploads(env, f);
    expect(result).toEqual({ channels: 1, added: 1 });
    const detailsCall = f.calls.find((c) => c.url.includes("/videos"));
    expect(new URL(detailsCall?.url ?? "").searchParams.get("id")).toBe("BBBBBBBBBBB");
    const row = await env.DB.prepare(
      "SELECT review_state, tracked FROM raw_items WHERE external_id = 'yt:BBBBBBBBBBB'",
    ).first();
    expect(row).toEqual({ review_state: "inbox", tracked: 1 });
  });
});

describe("WebSub subscriptions", () => {
  it("sends the hub the callback, topic and the channel's derived secret", async () => {
    const f = fakeFetch((_req, url) =>
      url.hostname === "pubsubhubbub.appspot.com" ? new Response(null, { status: 202 }) : undefined,
    );
    expect(await requestSubscription(env, CHANNEL, "subscribe", f)).toBe(202);
    const form = new URLSearchParams(f.calls[0]?.body);
    expect(form.get("hub.callback")).toBe(`https://hooks.test/hooks/websub?channel=${CHANNEL}`);
    expect(form.get("hub.topic")).toBe(
      `https://www.youtube.com/xml/feeds/videos.xml?channel_id=${CHANNEL}`,
    );
    expect(form.get("hub.secret")).toBe(
      await deriveSecret("test-websub-seed", `websub:${CHANNEL}`),
    );
  });

  it("renews only leases that are missing or expire within 48 h", async () => {
    await addSource("youtube", "@a", "UCAAAAAAAAAAAAAAAAAAAAAA");
    await addSource("youtube", "@b", "UCBBBBBBBBBBBBBBBBBBBBBB");
    await addSource("youtube", "@c", "UCCCCCCCCCCCCCCCCCCCCCCC");
    const soon = new Date(Date.now() + 24 * 3600e3).toISOString();
    const later = new Date(Date.now() + 5 * 86400e3).toISOString();
    await env.DB.prepare("UPDATE sources SET websub_expires_at = ? WHERE handle = '@b'")
      .bind(soon)
      .run();
    await env.DB.prepare("UPDATE sources SET websub_expires_at = ? WHERE handle = '@c'")
      .bind(later)
      .run();
    const f = fakeFetch(() => new Response(null, { status: 202 }));
    expect(await renewSubscriptions(env, f)).toBe(2);
    const topics = f.calls.map((c) => new URLSearchParams(c.body).get("hub.topic") ?? "");
    expect(topics.some((t) => t.endsWith("UCCCCCCCCCCCCCCCCCCCCCCC"))).toBe(false);
  });
});
