/**
 * /hooks/discord: Discord HTTP interactions. The Ed25519 signature is verified on every request
 * before the body is parsed, and requests older than 10 minutes are rejected.
 */
import { Hono } from "hono";
import type { Env } from "../env.ts";
import { verifyEd25519 } from "../lib/crypto.ts";
import {
  handleCommand,
  type Interaction,
  InteractionType,
  MAX_AGE_SECONDS,
  ResponseType,
} from "../lib/discord.ts";
import { enrichVideos } from "../lib/youtube-intake.ts";

export const discord = new Hono<{ Bindings: Env }>();

discord.post("/", async (c) => {
  const signature = c.req.header("X-Signature-Ed25519") ?? "";
  const timestamp = c.req.header("X-Signature-Timestamp") ?? "";
  const body = new Uint8Array(await c.req.arrayBuffer());
  const key = c.env.DISCORD_PUBLIC_KEY;
  if (!key || !signature || !/^\d+$/.test(timestamp))
    return c.text("invalid request signature", 401);

  const age = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (age > MAX_AGE_SECONDS) return c.text("stale request", 401);

  const message = new Uint8Array([...new TextEncoder().encode(timestamp), ...body]);
  if (!(await verifyEd25519(key, signature, message)))
    return c.text("invalid request signature", 401);

  const interaction = JSON.parse(new TextDecoder().decode(body)) as Interaction;
  if (interaction.type === InteractionType.PING) return c.json({ type: ResponseType.PONG });
  if (interaction.type === InteractionType.APPLICATION_COMMAND) {
    const response = await handleCommand(
      c.env,
      interaction,
      (p) => c.executionCtx.waitUntil(p),
      (env, ids) => enrichVideos(env, ids),
    );
    return c.json(response);
  }
  return c.text("unsupported interaction", 400);
});
