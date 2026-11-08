import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import type { Env } from "../src/env.ts";
import { GitHub, toPkcs8Pem } from "../src/lib/github.ts";
import { ingest } from "../src/lib/items.ts";
import { checkDraftPullRequests, publishBatch, publishDraft } from "../src/lib/publish.ts";
import { newId } from "../src/lib/util.ts";
import { addSource, fakeFetch, fakeGitHub, pem, resetDb, rsaKeys, video } from "./helpers.ts";

const owner = { email: "owner@example.com", isOwner: true };
const helper = { email: "helper@example.com", isOwner: false };
let ghEnv: Env;

beforeEach(async () => {
  await resetDb();
  ghEnv = { ...env, GITHUB_APP_PRIVATE_KEY: (await rsaKeys()).pem } as Env;
});

async function approve(
  itemId: string,
  opts: { glitchId?: string; blurb?: string; at?: string } = {},
) {
  const evidenceId = newId("ev");
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE raw_items SET review_state = 'approved', evidence_id = ? WHERE id = ?",
    ).bind(evidenceId, itemId),
    env.DB.prepare(
      "INSERT INTO feed_decisions (id, raw_item_id, actor, action, glitch_id, blurb, evidence_id, decided_at) VALUES (?, ?, 'owner@example.com', 'approve', ?, ?, ?, ?)",
    ).bind(
      newId("fd"),
      itemId,
      opts.glitchId ?? null,
      opts.blurb ?? null,
      evidenceId,
      opts.at ?? "2026-11-07T10:00:00Z",
    ),
  ]);
  return evidenceId;
}

async function draft(
  kind: string,
  rawItemIds: string[],
  data: Record<string, unknown> = {},
  slug: string | null = null,
) {
  const id = newId("dr");
  await env.DB.prepare(
    "INSERT INTO drafts (id, kind, glitch_slug, draft_json, actor, created_at, updated_at) VALUES (?, ?, ?, ?, 'owner@example.com', 'c', 'u')",
  )
    .bind(id, kind, slug, JSON.stringify({ raw_item_ids: rawItemIds, ...data }))
    .run();
  return id;
}

const SOURCES = "# Tracked accounts.\n[]\n";

describe("toPkcs8Pem", () => {
  it("wraps GitHub's PKCS#1 key into the PKCS#8 that Web Crypto imports", async () => {
    const { pkcs8 } = await rsaKeys();
    // A 2048-bit PKCS#8 RSA key is a 26-byte header followed by the PKCS#1 key.
    const pkcs1 = pem("RSA PRIVATE KEY", pkcs8.slice(26));
    expect(toPkcs8Pem(pkcs1)).toBe(pem("PRIVATE KEY", pkcs8));
    expect(toPkcs8Pem(pkcs1.replaceAll("\n", "\\n"))).toBe(pem("PRIVATE KEY", pkcs8)); // pasted on one line
  });
});

describe("publishBatch", () => {
  it("does nothing without the GitHub App, or with nothing to publish", async () => {
    expect(await publishBatch({ ...env, GITHUB_APP_PRIVATE_KEY: undefined } as Env)).toMatchObject({
      skipped: "GitHub App not configured",
    });
    const gh = fakeGitHub();
    expect(await publishBatch(ghEnv, new GitHub(ghEnv, fakeFetch(gh.route)))).toEqual({
      published: 0,
      sources: 0,
    });
  });

  it("commits evidence + feed entries for feed-only approvals in one commit to main", async () => {
    const a = await ingest(env.DB, video("AAAAAAAAAAA", { title: "Remake clip A" }));
    const b = await ingest(env.DB, video("BBBBBBBBBBB", { title: "Remake clip B" }));
    const evA = await approve(a.id, { blurb: "First look." });
    const evB = await approve(b.id, { at: "2026-11-07T11:00:00Z" });
    const gh = fakeGitHub({
      "content/feed/2026-11.yml": "# November\n[]\n",
      "content/sources.yml": SOURCES,
    });

    const result = await publishBatch(ghEnv, new GitHub(ghEnv, fakeFetch(gh.route)));
    expect(result).toMatchObject({ published: 2, sources: 0 });
    expect(gh.yaml(`content/evidence/${evA}.yml`)).toMatchObject({
      id: evA,
      kind: "youtube",
      title: "Remake clip A",
      game_version: null,
    });
    expect(gh.yaml("content/feed/2026-11.yml")).toEqual([
      { evidence: evA, approved_at: "2026-11-07T10:00:00Z", blurb: "First look." },
      { evidence: evB, approved_at: "2026-11-07T11:00:00Z" },
    ]);
    expect(gh.files()["content/feed/2026-11.yml"]).toMatch(/^# November/); // comments kept
    expect(gh.message()).toMatch(/^Publish 2 approvals/);

    const unpublished = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM feed_decisions WHERE published_commit IS NULL",
    ).first();
    expect(unpublished).toEqual({ n: 0 });
    // Running again publishes nothing new.
    expect(await publishBatch(ghEnv, new GitHub(ghEnv, fakeFetch(gh.route)))).toEqual({
      published: 0,
      sources: 0,
    });
  });

  it("creates a new month file when needed, and adds pending sources to sources.yml", async () => {
    const a = await ingest(env.DB, video());
    const ev = await approve(a.id, { at: "2026-12-01T00:00:00Z" });
    await addSource("youtube", "UCBBBBBBBBBBBBBBBBBBBBBB", "UCBBBBBBBBBBBBBBBBBBBBBB", 0);
    const gh = fakeGitHub({ "content/sources.yml": SOURCES });
    const result = await publishBatch(ghEnv, new GitHub(ghEnv, fakeFetch(gh.route)));
    expect(result).toMatchObject({ published: 1, sources: 1 });
    expect(gh.yaml("content/feed/2026-12.yml")).toEqual([
      { evidence: ev, approved_at: "2026-12-01T00:00:00Z" },
    ]);
    expect(gh.yaml("content/sources.yml")).toEqual([
      {
        kind: "youtube",
        handle: "UCBBBBBBBBBBBBBBBBBBBBBB",
        channel_id: "UCBBBBBBBBBBBBBBBBBBBBBB",
        name: "UCBBBBBBBBBBBBBBBBBBBBBB",
        added: "2026-11-07",
      },
    ]);
    const src = await env.DB.prepare("SELECT in_repo FROM sources").first();
    expect(src).toEqual({ in_repo: 1 });
  });

  it("uses an excerpt, not a title, for Discord evidence", async () => {
    const r = await ingest(
      env.DB,
      {
        source: "discord",
        external_id: "dc:600000000000000006",
        url: "https://discord.com/channels/1/2/600000000000000006",
        text: "got the clip on 1.0.0",
        author: { name: "Runner", source_handle: "800000000000000008" },
        published_at: "2026-11-07T04:00:00Z",
        tracked_source: false,
      },
      { submittedBy: "Pat" },
    );
    const ev = await approve(r.id);
    const gh = fakeGitHub({ "content/sources.yml": SOURCES });
    await publishBatch(ghEnv, new GitHub(ghEnv, fakeFetch(gh.route)));
    const doc = gh.yaml(`content/evidence/${ev}.yml`) as Record<string, unknown>;
    expect(doc).toMatchObject({
      kind: "discord",
      excerpt: "got the clip on 1.0.0",
      author: { name: "Runner" },
    });
    expect(doc.title).toBeUndefined();
  });
});

describe("glitch drafts → pull requests", () => {
  const glitchFields = {
    slug: "ledge-clip",
    name: "Ledge Clip",
    aliases: ["lc"],
    summary: "Clip through a ledge.",
    category: "clip",
    status: "rumored",
    rta_viable: false,
    age: "both",
    versions: [],
    patched_in: null,
    discovered_by: [{ name: "ExampleRunner" }],
  };

  it("opens a PR for a new glitch with auto-merge, then publishes the feed entry once it merges", async () => {
    const a = await ingest(env.DB, video());
    await approve(a.id);
    const d = await draft("new_glitch", [a.id], { glitch: glitchFields });
    const gh = fakeGitHub({ "content/sources.yml": SOURCES });
    const client = () => new GitHub(ghEnv, fakeFetch(gh.route));

    const pr = await publishDraft(ghEnv, d, owner, client());
    expect(pr).toMatchObject({ prNumber: 1, autoMerge: true });
    expect(gh.autoMerged).toEqual(["PR_1"]);
    const glitch = gh.yaml("content/glitches/ledge-clip.yml", `draft/${d}`) as Record<string, any>;
    expect(glitch).toMatchObject({
      slug: "ledge-clip",
      first_seen: "2026-11-07T01:00:00Z",
      status: "rumored",
    });
    expect(glitch.id).toMatch(/^gl_/);
    expect(glitch.evidence).toHaveLength(1);
    expect(gh.files()["content/glitches/ledge-clip.yml"]).toBeUndefined(); // not on main yet

    // While the PR is open the feed entry waits.
    expect(await publishBatch(ghEnv, client())).toMatchObject({ published: 0 });
    gh.merge(1);
    expect(await checkDraftPullRequests(ghEnv, client())).toEqual({ merged: 1, closed: 0 });
    const batch = await publishBatch(ghEnv, client());
    expect(batch).toMatchObject({ published: 1 });
    const feed = gh.yaml("content/feed/2026-11.yml") as { evidence: string; glitch?: string }[];
    expect(feed[0]?.glitch).toBe(glitch.id);
    expect(feed[0]?.evidence).toBe(glitch.evidence[0]);
  });

  it("doesn't enable auto-merge for a co-reviewer", async () => {
    const a = await ingest(env.DB, video());
    const d = await draft("new_glitch", [a.id], { glitch: glitchFields });
    const gh = fakeGitHub();
    const pr = await publishDraft(ghEnv, d, helper, new GitHub(ghEnv, fakeFetch(gh.route)));
    expect(pr.autoMerge).toBe(false);
    expect(gh.autoMerged).toEqual([]);
  });

  it("attaches evidence to an existing glitch, keeping its comments", async () => {
    const existing = [
      "# Hand-written notes stay put.",
      "id: gl_01M6WJQ6WFB00F3BYNBW7BPVGS",
      "slug: ledge-clip",
      "name: Ledge Clip",
      "summary: Clip through a ledge.",
      "category: clip",
      "status: rumored",
      "rta_viable: false",
      "age: both",
      "versions: []",
      "patched_in: null",
      "discovered_by: []",
      "first_seen: 2026-11-08T00:00:00Z",
      "evidence: [ev_01M6WJQ7YJZT67B2P9MRYF6D7N]",
      "updated: 2026-11-08",
      "",
    ].join("\n");
    const a = await ingest(env.DB, video());
    const d = await draft("attach", [a.id], {}, "ledge-clip");
    const gh = fakeGitHub({ "content/glitches/ledge-clip.yml": existing });
    await publishDraft(ghEnv, d, owner, new GitHub(ghEnv, fakeFetch(gh.route)));
    const text = gh.files(`draft/${d}`)["content/glitches/ledge-clip.yml"] ?? "";
    expect(text).toMatch(/^# Hand-written notes stay put\./);
    const doc = gh.yaml("content/glitches/ledge-clip.yml", `draft/${d}`) as Record<string, any>;
    expect(doc.evidence).toHaveLength(2);
    expect(doc.first_seen).toBe("2026-11-07T01:00:00Z"); // the new evidence is earlier
  });

  it("refuses a new glitch whose slug already exists", async () => {
    const a = await ingest(env.DB, video());
    const d = await draft("new_glitch", [a.id], { glitch: glitchFields });
    const gh = fakeGitHub({ "content/glitches/ledge-clip.yml": "id: x\n" });
    await expect(
      publishDraft(ghEnv, d, owner, new GitHub(ghEnv, fakeFetch(gh.route))),
    ).rejects.toThrow(/already exists/);
  });

  it("a closed PR releases its approvals to publish as feed-only entries", async () => {
    const a = await ingest(env.DB, video());
    const ev = await approve(a.id);
    const d = await draft("new_glitch", [a.id], { glitch: glitchFields });
    const gh = fakeGitHub({ "content/sources.yml": SOURCES });
    await publishDraft(ghEnv, d, owner, new GitHub(ghEnv, fakeFetch(gh.route)));
    gh.pulls[0]!.state = "closed";
    expect(await checkDraftPullRequests(ghEnv, new GitHub(ghEnv, fakeFetch(gh.route)))).toEqual({
      merged: 0,
      closed: 1,
    });
    await publishBatch(ghEnv, new GitHub(ghEnv, fakeFetch(gh.route)));
    expect(gh.yaml("content/feed/2026-11.yml")).toEqual([
      { evidence: ev, approved_at: "2026-11-07T10:00:00Z" },
    ]);
    expect(gh.yaml(`content/evidence/${ev}.yml`)).toMatchObject({ id: ev });
  });
});
