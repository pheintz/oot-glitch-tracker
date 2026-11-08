/**
 * How approvals reach the site (docs/design.md, "How approvals reach the site"):
 *
 *  - publishBatch (cron, every 15 min): one commit to main with every unpublished feed-only
 *    approval (its evidence file + feed entry), feed entries whose glitch PR has merged, and newly
 *    trusted sources. The bot may write only content/feed/**, content/evidence/** and
 *    content/sources.yml directly (docs/design-deltas.md #10; enforced in CI).
 *  - publishDraft (review app): glitch changes (new glitch, attach evidence, edit) go to a pull
 *    request on draft/<id>, with auto-merge when the owner made the decision.
 *  - checkDraftPullRequests (cron): notices merged/closed PRs so their feed entries can publish.
 */
import type { Env } from "../env.ts";
import type { Glitch, RawItem, SourcesItem } from "../generated/schemas.ts";
import type { Reviewer } from "./access.ts";
import {
  appendFeed,
  appendSources,
  attachEvidence,
  checkGlitch,
  evidenceFor,
  evidencePath,
  evidenceYaml,
  feedPath,
  glitchPath,
  glitchYaml,
  parseYaml,
  SOURCES_PATH,
} from "./content-files.ts";
import { type FileChange, GitHub } from "./github.ts";
import { pendingSources } from "./sources.ts";
import { newId, nowIso } from "./util.ts";

/** What a draft carries. `glitch` holds the editor's fields for new_glitch and edit drafts. */
export type DraftData = {
  glitch?: Partial<Glitch>;
  raw_item_ids: string[];
};

export type DraftRow = {
  id: string;
  raw_item_id: string | null;
  kind: "new_glitch" | "attach" | "edit";
  glitch_slug: string | null;
  proposed_glitch_id: string | null;
  draft_json: string;
  state: "pending" | "open" | "merged" | "closed" | "failed";
  actor: string;
  branch: string | null;
  pr_number: number | null;
  pr_url: string | null;
  error: string | null;
};

const MAX_BATCH = 50;

async function audit(
  db: D1Database,
  actor: string,
  action: string,
  target: string,
  detail?: unknown,
) {
  await db
    .prepare("INSERT INTO audit_log (actor, action, target, detail, at) VALUES (?, ?, ?, ?, ?)")
    .bind(actor, action, target, detail === undefined ? null : JSON.stringify(detail), nowIso())
    .run();
}

type BatchRow = {
  id: string;
  glitch_id: string | null;
  draft_id: string | null;
  blurb: string | null;
  decided_at: string;
  payload_json: string;
  evidence_id: string | null;
};

export async function publishBatch(
  env: Env,
  gh: GitHub = new GitHub(env),
): Promise<{ published: number; sources: number; commit?: string; skipped?: string }> {
  if (!GitHub.configured(env))
    return { published: 0, sources: 0, skipped: "GitHub App not configured" };
  const { results: rows } = await env.DB.prepare(
    `SELECT d.id, d.glitch_id, d.draft_id, d.blurb, d.decided_at, r.payload_json, r.evidence_id
     FROM feed_decisions d
     JOIN raw_items r ON r.id = d.raw_item_id
     LEFT JOIN drafts dr ON dr.id = d.draft_id
     WHERE d.action = 'approve' AND d.published_commit IS NULL
       AND (d.draft_id IS NULL OR dr.state = 'merged')
     ORDER BY d.decided_at LIMIT ?`,
  )
    .bind(MAX_BATCH)
    .all<BatchRow>();
  const sources = await pendingSources(env.DB);
  if (rows.length === 0 && sources.length === 0) return { published: 0, sources: 0 };

  const main = await gh.headSha("main");
  if (!main) throw new Error("main branch not found");

  const files: FileChange[] = [];
  const lines: string[] = [];
  const byMonth = new Map<
    string,
    { evidence: string; approved_at: string; glitch?: string; blurb?: string }[]
  >();
  for (const row of rows) {
    if (!row.evidence_id) throw new Error(`decision ${row.id} has no evidence ID`);
    const item = JSON.parse(row.payload_json) as RawItem;
    // Evidence for attach / new-glitch decisions arrived with their (merged) PR.
    if (!row.draft_id)
      files.push({
        path: evidencePath(row.evidence_id),
        content: evidenceYaml(evidenceFor(item, row.evidence_id)),
      });
    const month = row.decided_at.slice(0, 7);
    const list = byMonth.get(month) ?? [];
    list.push({
      evidence: row.evidence_id,
      approved_at: row.decided_at,
      ...(row.glitch_id ? { glitch: row.glitch_id } : {}),
      ...(row.blurb ? { blurb: row.blurb } : {}),
    });
    byMonth.set(month, list);
    lines.push(`- ${(item.title ?? item.url).slice(0, 100)} (${row.evidence_id})`);
  }
  for (const [month, items] of byMonth) {
    const { text } = appendFeed(await gh.readFile(feedPath(month), main), items);
    files.push({ path: feedPath(month), content: text });
  }
  if (sources.length > 0) {
    const list: SourcesItem[] = sources.map((s) => ({
      kind: s.kind as SourcesItem["kind"],
      handle: s.handle,
      ...(s.channel_id ? { channel_id: s.channel_id } : {}),
      ...(s.name ? { name: s.name } : {}),
      added: s.added_at.slice(0, 10),
    }));
    const { text } = appendSources(await gh.readFile(SOURCES_PATH, main), list);
    files.push({ path: SOURCES_PATH, content: text });
    for (const s of sources) lines.push(`- track ${s.kind} ${s.name ?? s.handle}`);
  }

  const summary = [
    rows.length ? `${rows.length} approval${rows.length === 1 ? "" : "s"}` : "",
    sources.length ? `${sources.length} source${sources.length === 1 ? "" : "s"}` : "",
  ]
    .filter(Boolean)
    .join(", ");
  const commit = await gh.commit({
    branch: "main",
    parentSha: main,
    files,
    message: `Publish ${summary}\n\n${lines.join("\n")}`,
  });

  const now = nowIso();
  const stmts = rows.map((r) =>
    env.DB.prepare("UPDATE feed_decisions SET published_commit = ? WHERE id = ?").bind(
      commit,
      r.id,
    ),
  );
  for (const s of sources) {
    stmts.push(
      env.DB.prepare("UPDATE sources SET in_repo = 1 WHERE kind = ? AND handle = ?").bind(
        s.kind,
        s.handle,
      ),
    );
  }
  stmts.push(
    env.DB.prepare(
      "INSERT INTO kv (key, value, updated_at) VALUES ('publish:last', ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    ).bind(JSON.stringify({ commit, approvals: rows.length, sources: sources.length }), now),
  );
  await env.DB.batch(stmts);
  await audit(env.DB, "publisher", "publish-batch", commit, {
    approvals: rows.length,
    sources: sources.length,
  });
  return { published: rows.length, sources: sources.length, commit };
}

/** Evidence IDs for the draft's raw items, assigning any that are missing. */
async function draftEvidence(db: D1Database, ids: string[]) {
  const out: { rawItemId: string; item: RawItem; evidenceId: string }[] = [];
  for (const id of ids) {
    const row = await db
      .prepare("SELECT id, payload_json, evidence_id FROM raw_items WHERE id = ?")
      .bind(id)
      .first<{ id: string; payload_json: string; evidence_id: string | null }>();
    if (!row) throw new Error(`raw item ${id} not found`);
    let evidenceId = row.evidence_id;
    if (!evidenceId) {
      evidenceId = newId("ev");
      await db
        .prepare("UPDATE raw_items SET evidence_id = ? WHERE id = ?")
        .bind(evidenceId, id)
        .run();
    }
    out.push({ rawItemId: id, item: JSON.parse(row.payload_json) as RawItem, evidenceId });
  }
  return out;
}

export async function publishDraft(
  env: Env,
  draftId: string,
  reviewer: Reviewer,
  gh: GitHub = new GitHub(env),
): Promise<{ prUrl: string; prNumber: number; autoMerge: boolean; note?: string }> {
  const draft = await env.DB.prepare("SELECT * FROM drafts WHERE id = ?")
    .bind(draftId)
    .first<DraftRow>();
  if (!draft) throw new Error("draft not found");
  if (draft.state === "merged" || draft.state === "closed")
    throw new Error(`draft is already ${draft.state}`);
  const data = JSON.parse(draft.draft_json) as DraftData;
  const evidence = await draftEvidence(env.DB, data.raw_item_ids);
  const evidenceDocs = evidence.map((e) => evidenceFor(e.item, e.evidenceId));
  const main = await gh.headSha("main");
  if (!main) throw new Error("main branch not found");
  const today = nowIso().slice(0, 10);

  let glitch: Glitch;
  let glitchText: string;
  let title: string;
  if (draft.kind === "attach") {
    if (!draft.glitch_slug) throw new Error("attach draft has no glitch");
    const existing = await gh.readFile(glitchPath(draft.glitch_slug), main);
    if (!existing) throw new Error(`glitch ${draft.glitch_slug} isn't on main`);
    ({ text: glitchText, glitch } = attachEvidence(existing, evidenceDocs, today));
    title = `Add evidence to ${glitch.name}`;
  } else if (draft.kind === "new_glitch") {
    const g = data.glitch ?? {};
    if (!g.slug) throw new Error("new glitch needs a slug");
    if (await gh.readFile(glitchPath(g.slug), main))
      throw new Error(`a glitch with slug ${g.slug} already exists`);
    const earliest = evidenceDocs.map((e) => e.published_at).sort()[0];
    glitch = checkGlitch({
      ...g,
      id: draft.proposed_glitch_id ?? newId("gl"),
      evidence: evidenceDocs.map((e) => e.id),
      first_seen: g.first_seen ?? earliest,
      updated: today,
    });
    glitchText = glitchYaml(glitch);
    title = `New glitch: ${glitch.name}`;
  } else {
    if (!draft.glitch_slug) throw new Error("edit draft has no glitch");
    const existing = await gh.readFile(glitchPath(draft.glitch_slug), main);
    if (!existing) throw new Error(`glitch ${draft.glitch_slug} isn't on main`);
    const current = checkGlitch(parseYaml(existing));
    const evidenceIds = [...new Set([...current.evidence, ...evidenceDocs.map((e) => e.id)])];
    glitch = checkGlitch({
      ...current,
      ...data.glitch,
      id: current.id,
      slug: current.slug,
      evidence: evidenceIds,
      updated: today,
    });
    glitchText = glitchYaml(glitch);
    title = `Update ${glitch.name}`;
  }

  const files: FileChange[] = [
    { path: glitchPath(glitch.slug), content: glitchText },
    ...evidenceDocs.map((e) => ({ path: evidencePath(e.id), content: evidenceYaml(e) })),
  ];
  const branch = draft.branch ?? `draft/${draft.id}`;
  const branchHead = draft.state === "open" ? await gh.headSha(branch) : null;
  await gh.commit({
    branch,
    parentSha: branchHead ?? main,
    files,
    message: title,
    createBranch: !branchHead,
  });

  let pr = draft.pr_number ? await gh.getPull(draft.pr_number) : null;
  if (pr?.state !== "open") {
    const body = [
      `${title}, from the review feed.`,
      "",
      ...evidenceDocs.map((e) => `- Evidence: ${e.url}`),
      "",
      reviewer.isOwner
        ? "Approved by the owner: merges automatically once checks pass."
        : "Proposed by a co-reviewer: waiting for the owner's review.",
    ].join("\n");
    pr = await gh.openPull({ head: branch, base: "main", title, body });
  }

  let autoMerge = false;
  let note: string | undefined;
  if (reviewer.isOwner) {
    try {
      await gh.enableAutoMerge(pr.node_id);
      autoMerge = true;
    } catch (err) {
      note = `auto-merge not enabled: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  const now = nowIso();
  await env.DB.batch([
    env.DB.prepare(
      `UPDATE drafts SET state = 'open', branch = ?, pr_number = ?, pr_url = ?, proposed_glitch_id = ?,
         glitch_slug = ?, error = ?, updated_at = ? WHERE id = ?`,
    ).bind(branch, pr.number, pr.html_url, glitch.id, glitch.slug, note ?? null, now, draft.id),
    ...evidence.map((e) =>
      env.DB.prepare(
        `UPDATE feed_decisions SET draft_id = ?, glitch_id = ?, evidence_id = ?
         WHERE raw_item_id = ? AND action = 'approve' AND published_commit IS NULL`,
      ).bind(draft.id, glitch.id, e.evidenceId, e.rawItemId),
    ),
  ]);
  await audit(env.DB, reviewer.email, "publish-draft", draft.id, { pr: pr.number, autoMerge });
  return { prUrl: pr.html_url, prNumber: pr.number, autoMerge, ...(note ? { note } : {}) };
}

/** Mark open draft PRs merged or closed. Closed-unmerged drafts release their feed entries. */
export async function checkDraftPullRequests(
  env: Env,
  gh: GitHub = new GitHub(env),
): Promise<{ merged: number; closed: number; skipped?: string }> {
  if (!GitHub.configured(env))
    return { merged: 0, closed: 0, skipped: "GitHub App not configured" };
  const { results } = await env.DB.prepare(
    "SELECT id, pr_number FROM drafts WHERE state = 'open' AND pr_number IS NOT NULL",
  ).all<{ id: string; pr_number: number }>();
  let merged = 0;
  let closed = 0;
  for (const d of results) {
    const pr = await gh.getPull(d.pr_number);
    if (pr.merged) {
      await env.DB.prepare("UPDATE drafts SET state = 'merged', updated_at = ? WHERE id = ?")
        .bind(nowIso(), d.id)
        .run();
      merged++;
    } else if (pr.state === "closed") {
      // The glitch change was rejected; the approved video still goes to Latest, without the link.
      await env.DB.batch([
        env.DB.prepare("UPDATE drafts SET state = 'closed', updated_at = ? WHERE id = ?").bind(
          nowIso(),
          d.id,
        ),
        env.DB.prepare(
          "UPDATE feed_decisions SET draft_id = NULL, glitch_id = NULL WHERE draft_id = ? AND published_commit IS NULL",
        ).bind(d.id),
      ]);
      closed++;
    }
  }
  return { merged, closed };
}
