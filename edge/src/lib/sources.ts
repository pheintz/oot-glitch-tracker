/**
 * Tracked sources: content/sources.yml in git is the truth; D1 `sources` mirrors it and adds
 * runtime state (WebSub leases, poll cursors). "Trust author" adds a pending row (in_repo = 0) that
 * the publisher writes into sources.yml with its next batch commit.
 */
import { parse } from "yaml";
import type { Env } from "../env.ts";
import { type SourcesItem, sourcesSchema } from "../generated/schemas.ts";
import { nowIso } from "./util.ts";
import type { Fetch } from "./youtube.ts";

export type SourceRow = {
  kind: string;
  handle: string;
  channel_id: string | null;
  name: string | null;
  active: number;
  in_repo: number;
  websub_expires_at: string | null;
  last_polled_at: string | null;
  added_at: string;
};

export function trackedChannel(db: D1Database, channelId: string): Promise<SourceRow | null> {
  return db
    .prepare("SELECT * FROM sources WHERE kind = 'youtube' AND channel_id = ? AND active = 1")
    .bind(channelId)
    .first<SourceRow>();
}

/** Is this author a tracked source? (Tracked authors skip the pre-filter.) */
export async function isTracked(
  db: D1Database,
  source: string,
  handle: string | undefined,
): Promise<boolean> {
  if (!handle) return false;
  if (source === "youtube") return Boolean(await trackedChannel(db, handle));
  const kind = source === "twitch" ? "twitch" : source === "bluesky" ? "bluesky" : null;
  if (!kind) return false;
  const row = await db
    .prepare("SELECT 1 AS x FROM sources WHERE kind = ? AND handle = ? AND active = 1")
    .bind(kind, handle)
    .first();
  return Boolean(row);
}

export const rawSourcesUrl = (env: Env) =>
  `https://raw.githubusercontent.com/${env.GITHUB_REPO}/main/content/sources.yml`;

/**
 * Pull content/sources.yml from main (the repo is public) and mirror it into D1. Sources that left
 * the file are deactivated, unless they're pending (trusted but not committed yet).
 */
export async function syncSourcesFromRepo(
  env: Env,
  fetcher: Fetch = fetch,
): Promise<{ active: number }> {
  const res = await fetcher(rawSourcesUrl(env), { headers: { "Cache-Control": "no-cache" } });
  if (!res.ok) throw new Error(`sources.yml fetch failed: ${res.status}`);
  const list: SourcesItem[] = sourcesSchema.parse(parse(await res.text()) ?? []);
  const now = nowIso();
  const stmts = [env.DB.prepare("UPDATE sources SET in_repo = 2 WHERE in_repo = 1")]; // 2 = "not seen yet"
  for (const s of list) {
    stmts.push(
      env.DB.prepare(
        `INSERT INTO sources (kind, handle, channel_id, name, active, in_repo, added_at)
         VALUES (?, ?, ?, ?, ?, 1, ?)
         ON CONFLICT (kind, handle) DO UPDATE SET channel_id = excluded.channel_id,
           name = COALESCE(excluded.name, sources.name), active = excluded.active, in_repo = 1`,
      ).bind(
        s.kind,
        s.handle,
        s.channel_id ?? null,
        s.name ?? null,
        s.active === false ? 0 : 1,
        s.added ?? now.slice(0, 10),
      ),
    );
  }
  stmts.push(env.DB.prepare("UPDATE sources SET in_repo = 0, active = 0 WHERE in_repo = 2"));
  await env.DB.batch(stmts);
  return { active: list.filter((s) => s.active !== false).length };
}

/** Sources trusted in the review app but not in sources.yml yet. */
export function pendingSources(db: D1Database): Promise<SourceRow[]> {
  return db
    .prepare("SELECT * FROM sources WHERE in_repo = 0 AND active = 1 ORDER BY added_at")
    .all<SourceRow>()
    .then((r) => r.results);
}

/** Map a raw-item source to a sources.yml kind, or null if that source can't be tracked. */
export function trackableKind(source: string): SourcesItem["kind"] | null {
  return source === "youtube"
    ? "youtube"
    : source === "twitch"
      ? "twitch"
      : source === "bluesky"
        ? "bluesky"
        : null;
}
