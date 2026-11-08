/**
 * /hooks/websub: YouTube's hub verifies subscriptions with GET and pushes new uploads with POST.
 * Every POST's X-Hub-Signature (HMAC-SHA1 with the channel's derived secret) is checked before the
 * body is parsed. Per the WebSub spec, a bad signature still gets a 2xx, and the body is ignored.
 */
import { Hono } from "hono";
import type { Env } from "../env.ts";
import { hmacHex, safeEqual } from "../lib/crypto.ts";
import { ingest } from "../lib/items.ts";
import { trackedChannel } from "../lib/sources.ts";
import { nowIso } from "../lib/util.ts";
import {
  CHANNEL_ID,
  entryToItem,
  parseNotification,
  topicFor,
  websubSecret,
} from "../lib/youtube.ts";
import { enrichVideos } from "../lib/youtube-intake.ts";

export const websub = new Hono<{ Bindings: Env }>();

websub.get("/", async (c) => {
  const q = c.req.query();
  const channel = q.channel ?? "";
  const mode = q["hub.mode"];
  const challenge = q["hub.challenge"];
  if (!CHANNEL_ID.test(channel) || q["hub.topic"] !== topicFor(channel) || !challenge) {
    return c.text("Not found", 404);
  }
  const source = await trackedChannel(c.env.DB, channel);

  if (mode === "subscribe") {
    if (!source) return c.text("Not found", 404); // we didn't ask for this
    const lease = Number(q["hub.lease_seconds"] ?? 0);
    const expires = lease > 0 ? nowIso(new Date(Date.now() + lease * 1000)) : null;
    await c.env.DB.prepare(
      "UPDATE sources SET websub_expires_at = ? WHERE kind = 'youtube' AND channel_id = ?",
    )
      .bind(expires, channel)
      .run();
    return c.text(challenge);
  }
  if (mode === "unsubscribe") {
    if (source) return c.text("Not found", 404); // still tracked: refuse
    return c.text(challenge);
  }
  return c.text("Not found", 404);
});

websub.post("/", async (c) => {
  const channel = c.req.query("channel") ?? "";
  const body = new Uint8Array(await c.req.arrayBuffer());
  const signature = c.req.header("X-Hub-Signature") ?? "";
  if (!CHANNEL_ID.test(channel) || !signature.startsWith("sha1=")) return c.body(null, 202);

  const expected = `sha1=${await hmacHex("SHA-1", await websubSecret(c.env, channel), body)}`;
  if (!safeEqual(signature, expected)) {
    console.warn("websub: bad signature", { channel });
    return c.body(null, 202);
  }
  if (!(await trackedChannel(c.env.DB, channel))) return c.body(null, 202);

  const entries = parseNotification(new TextDecoder().decode(body)).filter(
    (e) => e.channelId === channel,
  );
  const created: string[] = [];
  for (const entry of entries) {
    const result = await ingest(c.env.DB, entryToItem(entry, true));
    if (result.created) created.push(entry.videoId);
  }
  if (created.length > 0 && c.env.YOUTUBE_API_KEY) {
    c.executionCtx.waitUntil(
      enrichVideos(c.env, created).catch((err) => console.error("websub enrich", err)),
    );
  }
  return c.body(null, 202);
});
