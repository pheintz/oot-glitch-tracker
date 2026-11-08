import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import hooks from "../src/hooks.ts";
import { hmacHex } from "../src/lib/crypto.ts";
import { topicFor, websubSecret } from "../src/lib/youtube.ts";
import { addSource, CHANNEL, call, ed25519Keys, resetDb } from "./helpers.ts";

// Enrichment would call the YouTube API, so these tests run without a key.
const NO_YT = { YOUTUBE_API_KEY: undefined };

const atom = (videoId = "AAAAAAAAAAA", channel = CHANNEL) => `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns="http://www.w3.org/2005/Atom">
  <link rel="hub" href="https://pubsubhubbub.appspot.com"/>
  <title>YouTube video feed</title>
  <entry>
    <id>yt:video:${videoId}</id>
    <yt:videoId>${videoId}</yt:videoId>
    <yt:channelId>${channel}</yt:channelId>
    <title>New clip &amp; skip</title>
    <link rel="alternate" href="http://www.youtube.com/watch?v=${videoId}"/>
    <author><name>ExampleRunner</name><uri>http://www.youtube.com/channel/${channel}</uri></author>
    <published>2026-11-07T03:12:00+00:00</published>
    <updated>2026-11-07T03:13:00.123456789+00:00</updated>
  </entry>
</feed>`;

const items = () =>
  env.DB.prepare("SELECT external_id, review_state, title, tracked FROM raw_items")
    .all()
    .then((r) => r.results);

beforeEach(resetDb);

describe("WebSub verification (GET)", () => {
  const verify = (mode: string, channel = CHANNEL, topic = topicFor(channel)) =>
    call(
      hooks,
      new Request(
        `https://hooks.test/hooks/websub?channel=${channel}&hub.mode=${mode}&hub.topic=${encodeURIComponent(topic)}&hub.challenge=abc123&hub.lease_seconds=432000`,
      ),
    );

  it("echoes the challenge for a tracked channel and records the lease", async () => {
    await addSource("youtube", "@example", CHANNEL);
    const res = await verify("subscribe");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("abc123");
    const row = await env.DB.prepare("SELECT websub_expires_at FROM sources").first<{
      websub_expires_at: string;
    }>();
    const days = (Date.parse(row?.websub_expires_at ?? "") - Date.now()) / 86400e3;
    expect(days).toBeGreaterThan(4.9);
    expect(days).toBeLessThan(5.1);
  });

  it("refuses subscriptions we didn't ask for, and mismatched topics", async () => {
    expect((await verify("subscribe")).status).toBe(404);
    await addSource("youtube", "@example", CHANNEL);
    expect((await verify("subscribe", CHANNEL, topicFor("UCBBBBBBBBBBBBBBBBBBBBBB"))).status).toBe(
      404,
    );
  });

  it("refuses to unsubscribe a channel that's still tracked", async () => {
    await addSource("youtube", "@example", CHANNEL);
    expect((await verify("unsubscribe")).status).toBe(404);
  });
});

describe("WebSub notifications (POST)", () => {
  const push = async (body: string, signature?: string, channel = CHANNEL) => {
    const sig =
      signature ?? `sha1=${await hmacHex("SHA-1", await websubSecret(env, channel), body)}`;
    return call(
      hooks,
      new Request(`https://hooks.test/hooks/websub?channel=${channel}`, {
        method: "POST",
        headers: { "Content-Type": "application/atom+xml", "X-Hub-Signature": sig },
        body,
      }),
      NO_YT,
    );
  };

  it("ingests a signed upload from a tracked channel", async () => {
    await addSource("youtube", "@example", CHANNEL);
    const res = await push(atom());
    expect(res.status).toBe(202);
    expect(await items()).toEqual([
      {
        external_id: "yt:AAAAAAAAAAA",
        review_state: "inbox",
        title: "New clip & skip",
        tracked: 1,
      },
    ]);
  });

  it("acknowledges but ignores a bad signature (WebSub spec)", async () => {
    await addSource("youtube", "@example", CHANNEL);
    const res = await push(atom(), "sha1=0000000000000000000000000000000000000000");
    expect(res.status).toBe(202);
    expect(await items()).toEqual([]);
  });

  it("ignores channels that aren't tracked, and entries for other channels", async () => {
    expect((await push(atom())).status).toBe(202);
    await addSource("youtube", "@example", CHANNEL);
    await push(atom("BBBBBBBBBBB", "UCBBBBBBBBBBBBBBBBBBBBBB"));
    expect(await items()).toEqual([]);
  });

  it("dedupes a repeated push", async () => {
    await addSource("youtube", "@example", CHANNEL);
    await push(atom());
    await push(atom());
    expect(await items()).toHaveLength(1);
  });
});

describe("Discord interactions", () => {
  async function send(
    body: unknown,
    opts: { keys?: Awaited<ReturnType<typeof ed25519Keys>>; age?: number; badSig?: boolean } = {},
  ) {
    const keys = opts.keys ?? (await ed25519Keys());
    const text = JSON.stringify(body);
    const ts = String(Math.floor(Date.now() / 1000) - (opts.age ?? 0));
    const sig = opts.badSig ? "00".repeat(64) : await keys.sign(ts + text);
    return call(
      hooks,
      new Request("https://hooks.test/hooks/discord", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Signature-Ed25519": sig,
          "X-Signature-Timestamp": ts,
        },
        body: text,
      }),
      { ...NO_YT, DISCORD_PUBLIC_KEY: keys.publicHex },
    );
  }
  const user = { id: "200000000000000002", username: "pat", global_name: "Pat" };
  const submit = (url: string, note?: string) => ({
    id: "300000000000000003",
    type: 2,
    guild_id: "400000000000000004",
    member: { user },
    data: {
      name: "submit",
      type: 1,
      options: [{ name: "url", value: url }, ...(note ? [{ name: "note", value: note }] : [])],
    },
  });

  it("answers PING", async () => {
    const res = await send({ id: "1", type: 1 });
    expect(await res.json()).toEqual({ type: 1 });
  });

  it("rejects a bad signature and stale requests", async () => {
    expect((await send({ id: "1", type: 1 }, { badSig: true })).status).toBe(401);
    expect((await send({ id: "1", type: 1 }, { age: 3600 })).status).toBe(401);
  });

  it("/submit with a YouTube link adds it to the inbox, with the note", async () => {
    const res = await send(submit("https://youtu.be/AAAAAAAAAAA?t=83", "works on 1.0.0"));
    const reply = (await res.json()) as { type: number; data: { content: string; flags: number } };
    expect(reply.type).toBe(4);
    expect(reply.data.flags).toBe(64); // only the submitter sees it
    expect(reply.data.content).toMatch(/Sent to the glitch tracker/);
    const row = await env.DB.prepare(
      "SELECT external_id, review_state, submitted_by, submit_note FROM raw_items",
    ).first();
    expect(row).toEqual({
      external_id: "yt:AAAAAAAAAAA",
      review_state: "inbox",
      submitted_by: "Pat",
      submit_note: "works on 1.0.0",
    });
  });

  it("/submit of the same link again says it's already there", async () => {
    const keys = await ed25519Keys();
    await send(submit("https://www.youtube.com/watch?v=AAAAAAAAAAA"), { keys });
    const res = await send(submit("https://youtu.be/AAAAAAAAAAA"), { keys });
    expect(((await res.json()) as { data: { content: string } }).data.content).toMatch(/already/);
  });

  it("/submit with something that isn't a link explains the format", async () => {
    const res = await send(submit("not a link"));
    expect(((await res.json()) as { data: { content: string } }).data.content).toMatch(
      /doesn't look like a link/,
    );
    expect(await items()).toEqual([]);
  });

  it("'Send to tracker' keeps a link, the display name and an excerpt", async () => {
    const long = `New remake clip! ${"x".repeat(900)}`;
    const res = await send({
      id: "5",
      type: 2,
      guild_id: "400000000000000004",
      member: { user },
      data: {
        name: "Send to tracker",
        type: 3,
        target_id: "600000000000000006",
        resolved: {
          messages: {
            "600000000000000006": {
              id: "600000000000000006",
              channel_id: "700000000000000007",
              content: long,
              timestamp: "2026-11-07T04:00:00.000000+00:00",
              author: { id: "800000000000000008", username: "runner", global_name: "Runner" },
            },
          },
        },
      },
    });
    expect(res.status).toBe(200);
    const row = await env.DB.prepare(
      "SELECT url, author_name, payload_json, review_state FROM raw_items",
    ).first<{
      url: string;
      author_name: string;
      payload_json: string;
      review_state: string;
    }>();
    expect(row?.url).toBe(
      "https://discord.com/channels/400000000000000004/700000000000000007/600000000000000006",
    );
    expect(row?.author_name).toBe("Runner");
    expect(row?.review_state).toBe("inbox");
    expect(
      (JSON.parse(row?.payload_json ?? "{}") as { text: string }).text.length,
    ).toBeLessThanOrEqual(500);
  });
});
