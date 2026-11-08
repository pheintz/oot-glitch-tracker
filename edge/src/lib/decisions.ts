/**
 * Review decisions (docs/design.md, "Decisions"). Each one is written to D1 at once so the feed
 * updates instantly; publishing to the site happens later (lib/publish.ts).
 */
import { ranking } from "../generated/config.ts";
import type { Reviewer } from "./access.ts";
import { newId, nowIso } from "./util.ts";

export const DENY_REASONS = [
  "off_topic",
  "not_remake",
  "duplicate",
  "low_quality",
  "fake",
] as const;
export type DenyReason = (typeof DENY_REASONS)[number];
export type Action = "approve" | "deny" | "later" | "inbox";

export type DecisionInput = {
  action: Action;
  /** Approve + attach: the target glitch. */
  glitch?: { id: string; slug: string } | undefined;
  reason?: string | undefined;
  blurb?: string | undefined;
};

export class DecisionError extends Error {}

const LATER_MS = 24 * 3600 * 1000;

type ItemRow = {
  id: string;
  source: string;
  author_handle: string | null;
  author_name: string;
  review_state: string;
  evidence_id: string | null;
};

/** Nudge an author's trust, clamped to the configured range (docs/design.md, "Feed ranking score"). */
function trustStatement(db: D1Database, item: ItemRow, delta: number, now: string) {
  if (!item.author_handle) return null;
  const { min, max, unknown } = ranking.trust;
  return db
    .prepare(
      `INSERT INTO authors (source, handle, name, trust, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (source, handle) DO UPDATE SET trust = MIN(?, MAX(?, authors.trust + ?)), updated_at = excluded.updated_at`,
    )
    .bind(
      item.source,
      item.author_handle,
      item.author_name,
      Math.min(max, Math.max(min, unknown + delta)),
      now,
      max,
      min,
      delta,
    );
}

export async function decide(
  db: D1Database,
  itemId: string,
  reviewer: Reviewer,
  input: DecisionInput,
  now = new Date(),
): Promise<{ reviewState: string; evidenceId?: string; draftId?: string }> {
  const item = await db
    .prepare(
      "SELECT id, source, author_handle, author_name, review_state, evidence_id FROM raw_items WHERE id = ?",
    )
    .bind(itemId)
    .first<ItemRow>();
  if (!item) throw new DecisionError("item not found");

  const published = await db
    .prepare(
      "SELECT 1 AS x FROM feed_decisions WHERE raw_item_id = ? AND action = 'approve' AND published_commit IS NOT NULL",
    )
    .bind(itemId)
    .first();
  if (published)
    throw new DecisionError("already published to the site; revert the commit to undo it");

  const linked = await db
    .prepare(
      `SELECT d.id, d.state, d.pr_url FROM feed_decisions f JOIN drafts d ON d.id = f.draft_id
       WHERE f.raw_item_id = ? AND f.published_commit IS NULL AND d.state IN ('pending', 'open', 'failed')`,
    )
    .bind(itemId)
    .first<{ id: string; state: string; pr_url: string | null }>();
  if (linked?.state === "open") {
    throw new DecisionError(
      `a glitch pull request is open for this item (${linked.pr_url}); merge or close it first`,
    );
  }

  const at = nowIso(now);
  // A new decision replaces any earlier one that hasn't been published (approve → deny, undo, ...),
  // and closes an attach draft that was never sent.
  const clear = db
    .prepare("DELETE FROM feed_decisions WHERE raw_item_id = ? AND published_commit IS NULL")
    .bind(itemId);
  if (linked) {
    await db
      .prepare("UPDATE drafts SET state = 'closed', updated_at = ? WHERE id = ?")
      .bind(nowIso(now), linked.id)
      .run();
  }
  const record = (
    action: Action,
    extra: {
      reason?: string;
      glitchId?: string;
      draftId?: string;
      blurb?: string;
      evidenceId?: string;
    } = {},
  ) =>
    db
      .prepare(
        `INSERT INTO feed_decisions (id, raw_item_id, actor, action, reason, glitch_id, draft_id, blurb, evidence_id, decided_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        newId("fd"),
        itemId,
        reviewer.email,
        action,
        extra.reason ?? null,
        extra.glitchId ?? null,
        extra.draftId ?? null,
        extra.blurb ?? null,
        extra.evidenceId ?? null,
        at,
      );
  const setState = (state: string, snooze: string | null = null) =>
    db
      .prepare(
        "UPDATE raw_items SET review_state = ?, snooze_until = ?, updated_at = ? WHERE id = ?",
      )
      .bind(state, snooze, at, itemId);
  const log = (detail: unknown) =>
    db
      .prepare("INSERT INTO audit_log (actor, action, target, detail, at) VALUES (?, ?, ?, ?, ?)")
      .bind(reviewer.email, input.action, itemId, JSON.stringify(detail), at);

  switch (input.action) {
    case "approve": {
      const blurb = input.blurb?.trim() || undefined;
      if (blurb && blurb.length > 500)
        throw new DecisionError("blurb is limited to 500 characters");
      const evidenceId = item.evidence_id ?? newId("ev");
      let draftId: string | undefined;
      const stmts = [clear];
      if (input.glitch) {
        draftId = newId("dr");
        stmts.push(
          db
            .prepare(
              `INSERT INTO drafts (id, raw_item_id, kind, glitch_slug, proposed_glitch_id, draft_json, actor, created_at, updated_at)
               VALUES (?, ?, 'attach', ?, ?, ?, ?, ?, ?)`,
            )
            .bind(
              draftId,
              itemId,
              input.glitch.slug,
              input.glitch.id,
              JSON.stringify({ raw_item_ids: [itemId] }),
              reviewer.email,
              at,
              at,
            ),
        );
      }
      stmts.push(
        record("approve", { glitchId: input.glitch?.id, draftId, blurb, evidenceId }),
        db
          .prepare(
            "UPDATE raw_items SET review_state = 'approved', evidence_id = ?, snooze_until = NULL, updated_at = ? WHERE id = ?",
          )
          .bind(evidenceId, at, itemId),
        log({ glitch: input.glitch?.slug, blurb: Boolean(blurb) }),
      );
      const trust =
        item.review_state === "approved"
          ? null
          : trustStatement(db, item, ranking.trust.approve_step, at);
      if (trust) stmts.push(trust);
      await db.batch(stmts);
      return { reviewState: "approved", evidenceId, ...(draftId ? { draftId } : {}) };
    }
    case "deny": {
      if (!DENY_REASONS.includes(input.reason as DenyReason)) {
        throw new DecisionError(`deny needs a reason: ${DENY_REASONS.join(", ")}`);
      }
      const stmts = [
        clear,
        record("deny", { reason: input.reason }),
        setState("denied"),
        log({ reason: input.reason }),
      ];
      const trust =
        item.review_state === "denied"
          ? null
          : trustStatement(db, item, -ranking.trust.deny_step, at);
      if (trust) stmts.push(trust);
      await db.batch(stmts);
      return { reviewState: "denied" };
    }
    case "later": {
      const until = nowIso(new Date(now.getTime() + LATER_MS));
      await db.batch([clear, record("later"), setState("later", until), log({ until })]);
      return { reviewState: "later" };
    }
    case "inbox": {
      await db.batch([clear, setState("inbox"), log({})]);
      return { reviewState: "inbox" };
    }
    default:
      throw new DecisionError("unknown action");
  }
}
