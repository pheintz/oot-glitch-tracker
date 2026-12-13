/**
 * Intake: every connector normalizes to the raw item shape (schema/raw-item.schema.json) and calls
 * ingest(). It validates the item, applies the pre-filter and mute rules, and upserts by
 * external_id, so repeats (a WebSub push and the backup poll for the same video) become one item.
 */
import { keywords } from "../generated/config.ts";
import { type RawItem, rawItemSchema } from "../generated/schemas.ts";
import { newId, nowIso } from "./util.ts";

export type ReviewState = "inbox" | "later" | "approved" | "denied" | "filtered";

export type IngestOptions = {
  /** Who sent it in (Discord /submit, context menu). Submissions skip the keyword pre-filter. */
  submittedBy?: string;
  now?: Date;
};

export type IngestResult = { id: string; created: boolean; reviewState: ReviewState };

const lower = (s: string) => s.toLowerCase();

/** Does the text look like it's about the 2026 remake? (config/keywords.yml remake_markers) */
export function mentionsRemake(text: string): boolean {
  const t = lower(text);
  return keywords.remake_markers.some((k) => t.includes(lower(k)));
}

/** Tag-only: mentions the classic N64/3DS game. Never drops an item by itself. */
export function mentionsClassic(text: string): boolean {
  const t = lower(text);
  return keywords.classic_markers.some((k) => t.includes(lower(k)));
}

/**
 * Pre-filter (docs/design.md, "Pre-filter"): items from untracked authors must mention the remake.
 * Returns the reason an item is filtered, or null to keep it.
 */
export function prefilter(
  item: RawItem,
  opts: { muted: boolean; submitted: boolean },
): string | null {
  if (opts.muted) return "muted author";
  if (item.tracked_source || opts.submitted) return null;
  const text = `${item.title ?? ""}\n${item.text ?? ""}`;
  return mentionsRemake(text) ? null : "no remake keyword";
}

export async function ingest(
  db: D1Database,
  input: RawItem,
  opts: IngestOptions = {},
): Promise<IngestResult> {
  const item = rawItemSchema.parse(input);
  const now = nowIso(opts.now);
  const handle = item.author.source_handle ?? null;

  const author = handle
    ? await db
        .prepare("SELECT muted FROM authors WHERE source = ? AND handle = ?")
        .bind(item.source, handle)
        .first<{ muted: number }>()
    : null;
  const reason = prefilter(item, {
    muted: author?.muted === 1,
    submitted: Boolean(opts.submittedBy),
  });
  const reviewState: ReviewState = reason ? "filtered" : "inbox";

  const existing = await db
    .prepare("SELECT id, review_state FROM raw_items WHERE external_id = ?")
    .bind(item.external_id)
    .first<{ id: string; review_state: ReviewState }>();

  if (existing) {
    // Refresh what the source says (title edits, enrichment), never the review state or a title the
    // reviewer changed. A filtered
    // item that someone explicitly submits moves to the inbox.
    const promote = existing.review_state === "filtered" && reviewState === "inbox";
    await db
      .prepare(
        `UPDATE raw_items SET title = CASE WHEN title_edited_at IS NULL THEN ? ELSE title END,
           url = ?, author_name = ?,
           payload_json = CASE WHEN title_edited_at IS NULL THEN ? ELSE json_set(?, '$.title', title) END,
           tracked = MAX(tracked, ?), submitted_by = COALESCE(submitted_by, ?),
           review_state = CASE WHEN ? THEN 'inbox' ELSE review_state END,
           filter_reason = CASE WHEN ? THEN NULL ELSE filter_reason END,
           updated_at = ?
         WHERE id = ?`,
      )
      .bind(
        item.title ?? null,
        item.url,
        item.author.name,
        JSON.stringify(item),
        JSON.stringify(item),
        item.tracked_source ? 1 : 0,
        opts.submittedBy ?? null,
        promote ? 1 : 0,
        promote ? 1 : 0,
        now,
        existing.id,
      )
      .run();
    return {
      id: existing.id,
      created: false,
      reviewState: promote ? "inbox" : existing.review_state,
    };
  }

  const id = newId("ri");
  const statements = [
    db
      .prepare(
        `INSERT INTO raw_items (id, source, external_id, url, title, author_name, author_handle,
           published_at, payload_json, tracked, submitted_by, review_state, filter_reason,
           created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        item.source,
        item.external_id,
        item.url,
        item.title ?? null,
        item.author.name,
        handle,
        item.published_at,
        JSON.stringify(item),
        item.tracked_source ? 1 : 0,
        opts.submittedBy ?? null,
        reviewState,
        reason,
        now,
        now,
      ),
  ];
  if (handle) {
    statements.push(
      db
        .prepare(
          `INSERT INTO authors (source, handle, name, url, trust, updated_at) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (source, handle) DO UPDATE SET name = excluded.name,
             url = COALESCE(excluded.url, authors.url), updated_at = excluded.updated_at`,
        )
        .bind(
          item.source,
          handle,
          item.author.name,
          item.author.url ?? null,
          item.tracked_source ? 1.0 : 0.2,
          now,
        ),
    );
  }
  await db.batch(statements);
  return { id, created: true, reviewState };
}

/** Replace an item's normalized payload after enrichment (e.g. YouTube video details). */
export async function updatePayload(db: D1Database, id: string, item: RawItem): Promise<void> {
  const valid = rawItemSchema.parse(item);
  await db
    .prepare(
      `UPDATE raw_items SET title = CASE WHEN title_edited_at IS NULL THEN ? ELSE title END,
         author_name = ?, author_handle = COALESCE(?, author_handle),
         payload_json = CASE WHEN title_edited_at IS NULL THEN ? ELSE json_set(?, '$.title', title) END,
         updated_at = ?
       WHERE id = ?`,
    )
    .bind(
      valid.title ?? null,
      valid.author.name,
      valid.author.source_handle ?? null,
      JSON.stringify(valid),
      JSON.stringify(valid),
      nowIso(),
      id,
    )
    .run();
}
