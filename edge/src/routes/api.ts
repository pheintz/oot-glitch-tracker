/**
 * Feed API for the review app (docs/design.md, "Feed API"). Mounted at /api on the review Worker,
 * behind Cloudflare Access; the reviewer comes from the verified Access token.
 */
import { Hono } from "hono";
import { parse } from "yaml";
import type { Env } from "../env.ts";
import type { Glitch, RawItem } from "../generated/schemas.ts";
import type { Reviewer } from "../lib/access.ts";
import { checkGlitch } from "../lib/content-files.ts";
import { type Action, DecisionError, decide } from "../lib/decisions.ts";
import { GitHub } from "../lib/github.ts";
import { mentionsClassic } from "../lib/items.ts";
import { type DraftData, type DraftRow, publishDraft } from "../lib/publish.ts";
import { trackableKind } from "../lib/sources.ts";
import { newId, nowIso, pacificDay } from "../lib/util.ts";

type Vars = { reviewer: Reviewer };
export const api = new Hono<{ Bindings: Env; Variables: Vars }>();

const TABS = ["inbox", "later", "approved", "denied", "filtered"] as const;
type Tab = (typeof TABS)[number];

// Writes must be JSON: a cross-site form can't send that without a CORS preflight, which fails.
api.use("*", async (c, next) => {
  if (c.req.method !== "GET" && !c.req.header("Content-Type")?.startsWith("application/json")) {
    return c.json({ error: "send JSON" }, 415);
  }
  await next();
});

api.onError((err, c) => {
  if (err instanceof DecisionError) return c.json({ error: err.message }, 409);
  console.error("api error", err);
  return c.json({ error: err instanceof Error ? err.message : "internal error" }, 500);
});

api.get("/me", (c) => c.json(c.get("reviewer")));

type ItemRow = {
  id: string;
  source: string;
  url: string;
  title: string | null;
  author_name: string;
  author_handle: string | null;
  published_at: string;
  payload_json: string;
  tracked: number;
  submitted_by: string | null;
  submit_note: string | null;
  review_state: string;
  filter_reason: string | null;
  score: number | null;
  snooze_until: string | null;
  evidence_id: string | null;
  created_at: string;
  trust: number | null;
  muted: number | null;
  d_action: string | null;
  d_reason: string | null;
  d_blurb: string | null;
  d_glitch: string | null;
  d_actor: string | null;
  d_at: string | null;
  d_commit: string | null;
  dr_id: string | null;
  dr_state: string | null;
  dr_pr: string | null;
};

function toItem(r: ItemRow) {
  const payload = JSON.parse(r.payload_json) as RawItem;
  return {
    id: r.id,
    source: r.source,
    url: r.url,
    title: r.title,
    text: payload.text ?? null,
    media: payload.media ?? null,
    published_at: r.published_at,
    captured_at: r.created_at,
    author: {
      name: r.author_name,
      url: payload.author.url ?? null,
      handle: r.author_handle,
      trust: r.trust ?? null,
      muted: r.muted === 1,
      tracked: r.tracked === 1,
    },
    review_state: r.review_state,
    filter_reason: r.filter_reason,
    snooze_until: r.snooze_until,
    submitted_by: r.submitted_by,
    submit_note: r.submit_note,
    score: r.score,
    evidence_id: r.evidence_id,
    mentions_classic: mentionsClassic(`${r.title ?? ""} ${payload.text ?? ""}`),
    decision: r.d_action
      ? {
          action: r.d_action,
          reason: r.d_reason,
          blurb: r.d_blurb,
          glitch_id: r.d_glitch,
          actor: r.d_actor,
          at: r.d_at,
          published_commit: r.d_commit,
        }
      : null,
    draft: r.dr_id ? { id: r.dr_id, state: r.dr_state, pr_url: r.dr_pr } : null,
    match: null, // Phase 3: embedding match suggestion
  };
}

const ITEM_SELECT = `
  SELECT r.*, a.trust, a.muted,
    d.action AS d_action, d.reason AS d_reason, d.blurb AS d_blurb, d.glitch_id AS d_glitch,
    d.actor AS d_actor, d.decided_at AS d_at, d.published_commit AS d_commit,
    dr.id AS dr_id, dr.state AS dr_state, dr.pr_url AS dr_pr
  FROM raw_items r
  LEFT JOIN authors a ON a.source = r.source AND a.handle = r.author_handle
  LEFT JOIN feed_decisions d ON d.id = (
    SELECT id FROM feed_decisions WHERE raw_item_id = r.id ORDER BY decided_at DESC LIMIT 1)
  LEFT JOIN drafts dr ON dr.id = d.draft_id`;

api.get("/feed", async (c) => {
  const q = c.req.query();
  const tab: Tab = TABS.includes(q.tab as Tab) ? (q.tab as Tab) : "inbox";
  const limit = Math.min(100, Math.max(1, Number(q.limit ?? 50) || 50));
  const offset = Math.max(0, Number(q.cursor ?? 0) || 0);
  const now = nowIso();
  const where: string[] = [];
  const args: (string | number)[] = [];

  if (tab === "inbox") {
    where.push("(r.review_state = 'inbox' OR (r.review_state = 'later' AND r.snooze_until <= ?))");
    args.push(now);
  } else if (tab === "later") {
    where.push("r.review_state = 'later' AND r.snooze_until > ?");
    args.push(now);
  } else {
    where.push("r.review_state = ?");
    args.push(tab);
  }
  if (q.source) {
    where.push("r.source = ?");
    args.push(q.source);
  }
  if (q.author) {
    where.push("(r.author_handle = ? OR r.author_name = ?)");
    args.push(q.author, q.author);
  }
  if (q.tracked === "1") where.push("r.tracked = 1");
  if (q.min_score) {
    where.push("r.score >= ?");
    args.push(Number(q.min_score));
  }
  if (q.from) {
    where.push("r.published_at >= ?");
    args.push(q.from);
  }
  if (q.to) {
    where.push("r.published_at <= ?");
    args.push(q.to);
  }
  if (q.q) {
    where.push("(r.title LIKE ? OR r.author_name LIKE ? OR r.url LIKE ?)");
    const like = `%${q.q.replace(/[%_]/g, "")}%`;
    args.push(like, like, like);
  }
  const order =
    tab === "inbox" || tab === "later"
      ? "r.score IS NULL, r.score DESC, r.published_at DESC, r.id DESC"
      : "COALESCE(d.decided_at, r.updated_at) DESC, r.id DESC";
  const { results } = await c.env.DB.prepare(
    `${ITEM_SELECT} WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT ? OFFSET ?`,
  )
    .bind(...args, limit + 1, offset)
    .all<ItemRow>();
  const more = results.length > limit;
  return c.json({
    tab,
    items: results.slice(0, limit).map(toItem),
    next_cursor: more ? String(offset + limit) : null,
  });
});

/** Run a draft publish without failing the decision that triggered it (errors land on the draft). */
async function publishSoon(env: Env, draftId: string, reviewer: Reviewer) {
  try {
    await publishDraft(env, draftId, reviewer);
  } catch (err) {
    await env.DB.prepare(
      "UPDATE drafts SET state = 'failed', error = ?, updated_at = ? WHERE id = ?",
    )
      .bind(err instanceof Error ? err.message : String(err), nowIso(), draftId)
      .run();
  }
}

api.post("/feed/:id/decision", async (c) => {
  const body = (await c.req.json()) as {
    action: Action;
    glitch?: { id: string; slug: string };
    reason?: string;
    blurb?: string;
  };
  const result = await decide(c.env.DB, c.req.param("id"), c.get("reviewer"), body);
  if (result.draftId && GitHub.configured(c.env)) {
    c.executionCtx.waitUntil(publishSoon(c.env, result.draftId, c.get("reviewer")));
  }
  return c.json(result);
});

/** Retitle an item. Evidence titles are capped at 300 characters (schema/evidence.schema.json). */
api.put("/feed/:id/title", async (c) => {
  const body = (await c.req.json()) as { title?: unknown };
  const title = typeof body.title === "string" ? body.title.replace(/\s+/g, " ").trim() : "";
  if (!title || title.length > 300)
    return c.json({ error: "a title needs 1 to 300 characters" }, 400);
  const id = c.req.param("id");
  const row = await c.env.DB.prepare(
    `SELECT r.id, (SELECT published_commit FROM feed_decisions WHERE raw_item_id = r.id
       ORDER BY decided_at DESC LIMIT 1) AS published
     FROM raw_items r WHERE r.id = ?`,
  )
    .bind(id)
    .first<{ id: string; published: string | null }>();
  if (!row) return c.json({ error: "no such item" }, 404);
  // Videos exported with screen:publish get the new title on its next run. The Worker's own
  // publisher only writes new files, so it can't change one that's already committed.
  if (row.published && row.published !== "local-export")
    return c.json({ error: "already published: change the title in its evidence file" }, 409);
  const now = nowIso();
  await c.env.DB.prepare(
    `UPDATE raw_items SET title = ?, payload_json = json_set(payload_json, '$.title', ?),
       title_edited_at = ?, updated_at = ? WHERE id = ?`,
  )
    .bind(title, title, now, now, id)
    .run();
  return c.json({ title });
});

api.post("/feed/bulk", async (c) => {
  const body = (await c.req.json()) as { ids: string[]; action: Action; reason?: string };
  if (!Array.isArray(body.ids) || body.ids.length === 0 || body.ids.length > 200) {
    return c.json({ error: "ids must be a list of 1–200 items" }, 400);
  }
  if (body.action === "approve") return c.json({ error: "approve items one at a time" }, 400);
  const results: Record<string, string> = {};
  for (const id of body.ids) {
    try {
      results[id] = (
        await decide(c.env.DB, id, c.get("reviewer"), { action: body.action, reason: body.reason })
      ).reviewState;
    } catch (err) {
      results[id] = `error: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
  return c.json({ results });
});

// ---- Glitches (read from the public site's export, which is at most one deploy behind main)

type SiteGlitch = Pick<Glitch, "id" | "slug" | "name" | "aliases" | "status" | "category"> & {
  url: string;
};
let glitchCache: { at: number; list: SiteGlitch[] } | undefined;

async function siteGlitches(env: Env): Promise<SiteGlitch[]> {
  if (glitchCache && Date.now() - glitchCache.at < 5 * 60_000) return glitchCache.list;
  const res = await fetch(`${env.SITE_URL}/api/glitches.json`, {
    headers: { "Cache-Control": "no-cache" },
  });
  if (!res.ok) throw new Error(`site glitches.json: ${res.status}`);
  const data = (await res.json()) as { glitches: SiteGlitch[] };
  glitchCache = { at: Date.now(), list: data.glitches };
  return data.glitches;
}

api.get("/glitches/search", async (c) => {
  const q = (c.req.query("q") ?? "").trim().toLowerCase();
  const list = await siteGlitches(c.env);
  const hits = list
    .filter(
      (g) => !q || [g.name, g.slug, ...(g.aliases ?? [])].some((s) => s.toLowerCase().includes(q)),
    )
    .slice(0, 20)
    .map(({ id, slug, name, aliases, status, category }) => ({
      id,
      slug,
      name,
      aliases: aliases ?? [],
      status,
      category,
    }));
  return c.json({ glitches: hits });
});

/** The current glitch file from main, for the editor. */
api.get("/glitches/:slug", async (c) => {
  const slug = c.req.param("slug");
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return c.json({ error: "bad slug" }, 400);
  const res = await fetch(
    `https://raw.githubusercontent.com/${c.env.GITHUB_REPO}/main/content/glitches/${slug}.yml`,
    {
      headers: { "Cache-Control": "no-cache" },
    },
  );
  if (res.status === 404) return c.json({ error: "not found" }, 404);
  if (!res.ok) return c.json({ error: `GitHub: ${res.status}` }, 502);
  return c.json({ glitch: checkGlitch(parse(await res.text())) });
});

// ---- Drafts (glitch editor)

const draftJson = (d: DraftRow) => ({
  ...d,
  draft_json: undefined,
  data: JSON.parse(d.draft_json) as DraftData,
});

api.get("/drafts", async (c) => {
  const state = c.req.query("state");
  const { results } = await c.env.DB.prepare(
    `SELECT * FROM drafts ${state ? "WHERE state = ?" : ""} ORDER BY updated_at DESC LIMIT 100`,
  )
    .bind(...(state ? [state] : []))
    .all<DraftRow>();
  return c.json({ drafts: results.map(draftJson) });
});

api.get("/drafts/:id", async (c) => {
  const d = await c.env.DB.prepare("SELECT * FROM drafts WHERE id = ?")
    .bind(c.req.param("id"))
    .first<DraftRow>();
  return d ? c.json({ draft: draftJson(d) }) : c.json({ error: "not found" }, 404);
});

api.post("/drafts", async (c) => {
  const body = (await c.req.json()) as {
    kind: "new_glitch" | "edit";
    raw_item_ids?: string[];
    glitch_slug?: string;
    glitch?: Partial<Glitch>;
  };
  if (body.kind !== "new_glitch" && body.kind !== "edit")
    return c.json({ error: "kind must be new_glitch or edit" }, 400);
  if (body.kind === "edit" && !body.glitch_slug)
    return c.json({ error: "edit needs glitch_slug" }, 400);
  const id = newId("dr");
  const now = nowIso();
  const data: DraftData = { glitch: body.glitch ?? {}, raw_item_ids: body.raw_item_ids ?? [] };
  await c.env.DB.prepare(
    `INSERT INTO drafts (id, raw_item_id, kind, glitch_slug, draft_json, actor, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      data.raw_item_ids[0] ?? null,
      body.kind,
      body.glitch_slug ?? null,
      JSON.stringify(data),
      c.get("reviewer").email,
      now,
      now,
    )
    .run();
  return c.json({ id }, 201);
});

api.put("/drafts/:id", async (c) => {
  const body = (await c.req.json()) as { glitch?: Partial<Glitch>; raw_item_ids?: string[] };
  const d = await c.env.DB.prepare("SELECT * FROM drafts WHERE id = ?")
    .bind(c.req.param("id"))
    .first<DraftRow>();
  if (!d) return c.json({ error: "not found" }, 404);
  if (d.state === "merged" || d.state === "closed")
    return c.json({ error: `draft is ${d.state}` }, 409);
  const current = JSON.parse(d.draft_json) as DraftData;
  const data: DraftData = {
    glitch: body.glitch ?? current.glitch ?? {},
    raw_item_ids: body.raw_item_ids ?? current.raw_item_ids,
  };
  await c.env.DB.prepare("UPDATE drafts SET draft_json = ?, updated_at = ? WHERE id = ?")
    .bind(JSON.stringify(data), nowIso(), d.id)
    .run();
  return c.json({ ok: true });
});

/** Open or update the glitch PR. Items in the draft are approved (linked to the glitch) if they aren't yet. */
api.post("/drafts/:id/publish", async (c) => {
  if (!GitHub.configured(c.env)) return c.json({ error: "GitHub App is not configured" }, 503);
  const reviewer = c.get("reviewer");
  const d = await c.env.DB.prepare("SELECT * FROM drafts WHERE id = ?")
    .bind(c.req.param("id"))
    .first<DraftRow>();
  if (!d) return c.json({ error: "not found" }, 404);
  const data = JSON.parse(d.draft_json) as DraftData;
  for (const itemId of data.raw_item_ids) {
    const row = await c.env.DB.prepare("SELECT review_state FROM raw_items WHERE id = ?")
      .bind(itemId)
      .first<{ review_state: string }>();
    if (row && row.review_state !== "approved")
      await decide(c.env.DB, itemId, reviewer, { action: "approve" });
  }
  try {
    return c.json(await publishDraft(c.env, d.id, reviewer));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await c.env.DB.prepare(
      "UPDATE drafts SET state = CASE WHEN state = 'open' THEN state ELSE 'failed' END, error = ?, updated_at = ? WHERE id = ?",
    )
      .bind(message, nowIso(), d.id)
      .run();
    return c.json({ error: message }, 422);
  }
});

// ---- Authors

api.post("/authors/:source/:handle", async (c) => {
  const { source, handle } = c.req.param();
  const { action } = (await c.req.json()) as { action: "trust" | "untrust" | "mute" | "unmute" };
  const now = nowIso();
  const author = await c.env.DB.prepare("SELECT name FROM authors WHERE source = ? AND handle = ?")
    .bind(source, handle)
    .first<{ name: string | null }>();
  if (!author) return c.json({ error: "unknown author" }, 404);

  const stmts: D1PreparedStatement[] = [];
  if (action === "trust" || action === "untrust") {
    stmts.push(
      c.env.DB.prepare(
        "UPDATE authors SET trust = ?, muted = 0, updated_at = ? WHERE source = ? AND handle = ?",
      ).bind(action === "trust" ? 1.0 : 0.5, now, source, handle),
    );
    const kind = trackableKind(source);
    if (kind && action === "trust") {
      // Pending until the next batch commit adds it to sources.yml; WebSub subscribes within the hour.
      stmts.push(
        c.env.DB.prepare(
          `INSERT INTO sources (kind, handle, channel_id, name, active, in_repo, added_at) VALUES (?, ?, ?, ?, 1, 0, ?)
           ON CONFLICT (kind, handle) DO UPDATE SET active = 1`,
        ).bind(kind, handle, kind === "youtube" ? handle : null, author.name, now),
      );
    }
  } else if (action === "mute" || action === "unmute") {
    stmts.push(
      c.env.DB.prepare(
        "UPDATE authors SET muted = ?, updated_at = ? WHERE source = ? AND handle = ?",
      ).bind(action === "mute" ? 1 : 0, now, source, handle),
    );
  } else {
    return c.json({ error: "action must be trust, untrust, mute or unmute" }, 400);
  }
  stmts.push(
    c.env.DB.prepare("INSERT INTO audit_log (actor, action, target, at) VALUES (?, ?, ?, ?)").bind(
      c.get("reviewer").email,
      `author-${action}`,
      `${source}:${handle}`,
      now,
    ),
  );
  await c.env.DB.batch(stmts);
  return c.json({ ok: true });
});

// ---- Header stats (docs/design.md, "Feed stats")

api.get("/stats", async (c) => {
  const since = nowIso(new Date(Date.now() - 24 * 3600e3));
  const now = nowIso();
  const [bySource, counts, pending, drafts, kv, quota] = await Promise.all([
    c.env.DB.prepare(
      "SELECT source, COUNT(*) AS n FROM raw_items WHERE created_at >= ? GROUP BY source",
    )
      .bind(since)
      .all<{ source: string; n: number }>(),
    c.env.DB.prepare(
      `SELECT
         SUM(review_state = 'inbox' OR (review_state = 'later' AND snooze_until <= ?)) AS inbox,
         SUM(review_state = 'later' AND snooze_until > ?) AS later,
         SUM(review_state = 'filtered') AS filtered
       FROM raw_items`,
    )
      .bind(now, now)
      .first<{ inbox: number | null; later: number | null; filtered: number | null }>(),
    c.env.DB.prepare(
      "SELECT COUNT(*) AS n FROM feed_decisions WHERE action = 'approve' AND published_commit IS NULL",
    ).first<{ n: number }>(),
    c.env.DB.prepare(
      "SELECT state, COUNT(*) AS n FROM drafts WHERE state IN ('open', 'failed') GROUP BY state",
    ).all<{ state: string; n: number }>(),
    c.env.DB.prepare(
      "SELECT key, value, updated_at FROM kv WHERE key IN ('publish:last', 'cron:last')",
    ).all<{ key: string; value: string; updated_at: string }>(),
    c.env.DB.prepare("SELECT youtube_units, youtube_search FROM quota WHERE day = ?")
      .bind(pacificDay())
      .first(),
  ]);
  const kvMap = Object.fromEntries(
    kv.results.map((r) => [r.key, { ...JSON.parse(r.value), at: r.updated_at }]),
  );
  return c.json({
    last_24h: Object.fromEntries(bySource.results.map((r) => [r.source, r.n])),
    inbox: counts?.inbox ?? 0,
    later: counts?.later ?? 0,
    filtered: counts?.filtered ?? 0,
    unpublished_approvals: pending?.n ?? 0,
    drafts: Object.fromEntries(drafts.results.map((r) => [r.state, r.n])),
    last_publish: kvMap["publish:last"] ?? null,
    last_cron: kvMap["cron:last"] ?? null,
    youtube_quota_today: quota ?? { youtube_units: 0, youtube_search: 0 },
  });
});
