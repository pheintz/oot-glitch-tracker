/**
 * Discord HTTP interactions (no gateway needed): the /submit slash command and the
 * "Send to tracker" message context menu (docs/design.md, "Ingestion").
 * Only a link, the display name and a short excerpt of a message are kept, never the full log.
 */

import type { Env } from "../env.ts";
import type { RawItem } from "../generated/schemas.ts";
import { toHex } from "./crypto.ts";
import { ingest } from "./items.ts";
import { excerpt, nowIso } from "./util.ts";
import { videoIdFromUrl, watchUrl } from "./youtube.ts";

export const InteractionType = { PING: 1, APPLICATION_COMMAND: 2 } as const;
export const ResponseType = { PONG: 1, CHANNEL_MESSAGE: 4 } as const;
export const EPHEMERAL = 64;
/** Requests older than this are rejected (docs/design.md, "Security rules"). */
export const MAX_AGE_SECONDS = 600;
/** Discord message text kept for review (private, in D1). Evidence keeps ≤ 280 characters. */
export const MESSAGE_EXCERPT = 500;

export const COMMANDS = [
  {
    name: "submit",
    type: 1,
    description: "Send a glitch video or post from the 2026 OoT remake to the glitch tracker",
    options: [
      { type: 3, name: "url", description: "Link to the video or post", required: true },
      {
        type: 3,
        name: "note",
        description: "Game version, setup, who found it first",
        required: false,
      },
    ],
  },
  { name: "Send to tracker", type: 3 },
] as const;

type DiscordUser = { id: string; username: string; global_name?: string | null };
type DiscordMessage = {
  id: string;
  channel_id: string;
  content: string;
  timestamp: string;
  author: DiscordUser;
  attachments?: { url: string; content_type?: string }[];
};
export type Interaction = {
  id: string;
  type: number;
  guild_id?: string;
  channel_id?: string;
  member?: { user: DiscordUser };
  user?: DiscordUser;
  data?: {
    name: string;
    type: number;
    target_id?: string;
    options?: { name: string; value: string }[];
    resolved?: { messages?: Record<string, DiscordMessage> };
  };
};

const displayName = (u: DiscordUser | undefined) => u?.global_name || u?.username || "someone";

export function reply(content: string) {
  return { type: ResponseType.CHANNEL_MESSAGE, data: { content, flags: EPHEMERAL } };
}

async function sha256Hex(s: string): Promise<string> {
  return toHex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
}

/** Turn a submitted URL into a raw item: YouTube videos keep their natural ID so they dedupe. */
export async function itemForUrl(url: URL, now: Date): Promise<RawItem> {
  const videoId = videoIdFromUrl(url.href);
  if (videoId) {
    // Placeholder until enrichVideos() fills in the details.
    return {
      source: "youtube",
      external_id: `yt:${videoId}`,
      url: watchUrl(videoId),
      title: "YouTube video (details loading)",
      author: { name: "YouTube" },
      published_at: nowIso(now),
      media: { kind: "video", duration_s: null, thumbnail: null, has_captions: null },
      tracked_source: false,
    };
  }
  return {
    source: "submit",
    external_id: `sub:${(await sha256Hex(url.href)).slice(0, 32)}`,
    url: url.href,
    title: url.href.slice(0, 500),
    author: { name: url.hostname },
    published_at: nowIso(now),
    media: { kind: "link" },
    tracked_source: false,
  };
}

export function itemForMessage(m: DiscordMessage, guildId: string | undefined): RawItem {
  const image = m.attachments?.find(
    (a) => a.content_type?.startsWith("image/") || a.content_type?.startsWith("video/"),
  );
  const hasLink = /https?:\/\//.test(m.content);
  return {
    source: "discord",
    external_id: `dc:${m.id}`,
    url: `https://discord.com/channels/${guildId ?? "@me"}/${m.channel_id}/${m.id}`,
    text: excerpt(m.content || "(no text)", MESSAGE_EXCERPT),
    author: { name: displayName(m.author), source_handle: m.author.id },
    published_at: nowIso(new Date(m.timestamp)),
    media: {
      kind: image
        ? image.content_type?.startsWith("video/")
          ? "video"
          : "image"
        : hasLink
          ? "link"
          : "none",
    },
    tracked_source: false,
  };
}

/** Handle a verified application command. `defer` runs work after the response (enrichment). */
export async function handleCommand(
  env: Env,
  i: Interaction,
  defer: (p: Promise<unknown>) => void,
  enrich: (env: Env, videoIds: string[]) => Promise<unknown>,
  now = new Date(),
) {
  const submitter = displayName(i.member?.user ?? i.user);
  const data = i.data;

  if (data?.name === "submit" && data.type === 1) {
    const raw = data.options?.find((o) => o.name === "url")?.value?.trim() ?? "";
    const note = data.options?.find((o) => o.name === "note")?.value?.trim() || null;
    let url: URL;
    try {
      url = new URL(raw);
      if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("scheme");
    } catch {
      return reply("That doesn't look like a link. Try `/submit url:https://…`");
    }
    const item = await itemForUrl(url, now);
    const result = await ingest(env.DB, item, { submittedBy: submitter, now });
    if (note) {
      await env.DB.prepare(
        "UPDATE raw_items SET submit_note = COALESCE(submit_note, ?) WHERE id = ?",
      )
        .bind(note.slice(0, 2000), result.id)
        .run();
    }
    if (result.created && item.source === "youtube") {
      defer(
        enrich(env, [item.external_id.slice(3)]).catch((err) =>
          console.error("discord enrich", err),
        ),
      );
    }
    return reply(
      result.created
        ? "Thanks! Sent to the glitch tracker for review."
        : "Thanks! That one's already in the tracker.",
    );
  }

  if (data?.type === 3 && data.target_id) {
    const message = data.resolved?.messages?.[data.target_id];
    if (!message) return reply("Couldn't read that message.");
    const result = await ingest(env.DB, itemForMessage(message, i.guild_id), {
      submittedBy: submitter,
      now,
    });
    return reply(
      result.created
        ? "Sent to the glitch tracker for review. Thanks!"
        : "That message is already in the tracker. Thanks!",
    );
  }

  return reply("Unknown command.");
}
