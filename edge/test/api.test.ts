import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { ingest, updatePayload } from "../src/lib/items.ts";
import review from "../src/review.ts";
import { call, resetDb, video } from "./helpers.ts";

// Local-dev bypass: requests to localhost act as the owner (the real Access check is in access.test.ts).
const DEV = { DEV_BYPASS_ACCESS: "true", GITHUB_APP_PRIVATE_KEY: undefined };
const get = (path: string) => call(review, new Request(`http://localhost${path}`), DEV);
const post = (path: string, body: unknown, method = "POST") =>
  call(
    review,
    new Request(`http://localhost${path}`, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    DEV,
  );
type Feed = {
  items: {
    id: string;
    review_state: string;
    decision: { action: string; reason: string | null } | null;
    author: { trust: number };
  }[];
  next_cursor: string | null;
};
const feed = async (tab: string, extra = "") =>
  (await (await get(`/api/feed?tab=${tab}${extra}`)).json()) as Feed;

beforeEach(resetDb);

describe("access", () => {
  it("refuses everything without a verified Access token", async () => {
    for (const path of ["/api/feed", "/review/", "/api/stats"]) {
      const res = await call(review, new Request(`https://ogt-review.example.workers.dev${path}`));
      expect(res.status).toBe(403);
    }
  });

  it("refuses non-JSON writes (CSRF guard)", async () => {
    const res = await call(
      review,
      new Request("http://localhost/api/feed/bulk", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "ids=1",
      }),
      DEV,
    );
    expect(res.status).toBe(415);
  });
});

describe("feed and decisions", () => {
  it("lists the inbox newest first, then moves items between tabs", async () => {
    const a = await ingest(
      env.DB,
      video("AAAAAAAAAAA", { title: "remake A", published_at: "2026-11-07T01:00:00Z" }),
    );
    const b = await ingest(
      env.DB,
      video("BBBBBBBBBBB", { title: "remake B", published_at: "2026-11-07T02:00:00Z" }),
    );
    await ingest(env.DB, video("CCCCCCCCCCC", { title: "n64 any%", text: "classic" }));

    expect((await feed("inbox")).items.map((i) => i.id)).toEqual([b.id, a.id]);
    expect((await feed("filtered")).items).toHaveLength(1);

    expect(
      (await post(`/api/feed/${a.id}/decision`, { action: "approve", blurb: "Nice." })).status,
    ).toBe(200);
    expect((await post(`/api/feed/${b.id}/decision`, { action: "later" })).status).toBe(200);
    expect((await feed("inbox")).items).toEqual([]);
    expect((await feed("later")).items.map((i) => i.id)).toEqual([b.id]);
    const approved = await feed("approved");
    expect(approved.items[0]).toMatchObject({ id: a.id, decision: { action: "approve" } });
    expect(approved.items[0]?.author.trust).toBeCloseTo(0.25); // 0.2 + 0.05
  });

  it("deny needs a valid reason, lowers trust, and can be undone", async () => {
    const a = await ingest(env.DB, video("AAAAAAAAAAA", { title: "remake A" }));
    expect((await post(`/api/feed/${a.id}/decision`, { action: "deny" })).status).toBe(409);
    expect(
      (await post(`/api/feed/${a.id}/decision`, { action: "deny", reason: "fake" })).status,
    ).toBe(200);
    const denied = await feed("denied");
    expect(denied.items[0]).toMatchObject({ decision: { action: "deny", reason: "fake" } });
    expect(denied.items[0]?.author.trust).toBeCloseTo(0.15);
    await post(`/api/feed/${a.id}/decision`, { action: "inbox" });
    expect((await feed("inbox")).items.map((i) => i.id)).toEqual([a.id]);
  });

  it("refuses to change a decision that's already on the site", async () => {
    const a = await ingest(env.DB, video("AAAAAAAAAAA", { title: "remake A" }));
    await post(`/api/feed/${a.id}/decision`, { action: "approve" });
    await env.DB.prepare("UPDATE feed_decisions SET published_commit = 'abc'").run();
    const res = await post(`/api/feed/${a.id}/decision`, { action: "deny", reason: "fake" });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toMatch(/already published/);
  });

  it("retitles an item, and a later refresh from the source keeps the new title", async () => {
    const a = await ingest(env.DB, video("AAAAAAAAAAA", { title: "remake A" }));
    const path = `/api/feed/${a.id}/title`;
    expect((await post(path, { title: "  " }, "PUT")).status).toBe(400);
    expect((await post(path, { title: "x".repeat(301) }, "PUT")).status).toBe(400);
    expect((await post("/api/feed/ri_none/title", { title: "x" }, "PUT")).status).toBe(404);
    expect((await post(path, { title: " Ledge  clip " }, "PUT")).status).toBe(200);

    await ingest(env.DB, video("AAAAAAAAAAA", { title: "remake A, renamed", text: "new text" }));
    await updatePayload(env.DB, a.id, video("AAAAAAAAAAA", { title: "remake A again", text: "t" }));
    const row = await env.DB.prepare("SELECT title, payload_json FROM raw_items").first<{
      title: string;
      payload_json: string;
    }>();
    expect(row?.title).toBe("Ledge clip");
    expect(JSON.parse(row?.payload_json ?? "{}")).toMatchObject({ title: "Ledge clip", text: "t" });

    await post(`/api/feed/${a.id}/decision`, { action: "approve" });
    const published = (commit: string) =>
      env.DB.prepare("UPDATE feed_decisions SET published_commit = ?").bind(commit).run();
    await published("local-export");
    expect((await post(path, { title: "Better" }, "PUT")).status).toBe(200);
    await published("abc123");
    expect((await post(path, { title: "Too late" }, "PUT")).status).toBe(409);
  });

  it("'Later' items come back to the inbox after 24 h", async () => {
    const a = await ingest(env.DB, video("AAAAAAAAAAA", { title: "remake A" }));
    await post(`/api/feed/${a.id}/decision`, { action: "later" });
    await env.DB.prepare("UPDATE raw_items SET snooze_until = '2000-01-01T00:00:00Z'").run();
    expect((await feed("inbox")).items.map((i) => i.id)).toEqual([a.id]);
  });

  it("bulk-denies and refuses bulk approval", async () => {
    const a = await ingest(env.DB, video("AAAAAAAAAAA", { title: "remake A" }));
    const b = await ingest(env.DB, video("BBBBBBBBBBB", { title: "remake B" }));
    expect((await post("/api/feed/bulk", { ids: [a.id, b.id], action: "approve" })).status).toBe(
      400,
    );
    const res = await post("/api/feed/bulk", {
      ids: [a.id, b.id],
      action: "deny",
      reason: "off_topic",
    });
    expect(((await res.json()) as { results: Record<string, string> }).results).toEqual({
      [a.id]: "denied",
      [b.id]: "denied",
    });
  });

  it("pages with a cursor", async () => {
    for (let i = 0; i < 3; i++)
      await ingest(env.DB, video(`AAAAAAAAAA${i}`, { title: `remake ${i}` }));
    const first = await feed("inbox", "&limit=2");
    expect(first.items).toHaveLength(2);
    const second = await feed("inbox", `&limit=2&cursor=${first.next_cursor}`);
    expect(second.items).toHaveLength(1);
    expect(second.next_cursor).toBeNull();
  });

  it("approve + attach creates an attach draft", async () => {
    const a = await ingest(env.DB, video("AAAAAAAAAAA", { title: "remake A" }));
    const res = await post(`/api/feed/${a.id}/decision`, {
      action: "approve",
      glitch: { id: "gl_01M6WJQ6WFB00F3BYNBW7BPVGS", slug: "deku-stick-clip" },
    });
    const body = (await res.json()) as { draftId: string };
    expect(body.draftId).toMatch(/^dr_/);
    const d = await env.DB.prepare("SELECT kind, glitch_slug, state FROM drafts").first();
    expect(d).toEqual({ kind: "attach", glitch_slug: "deku-stick-clip", state: "pending" });
  });
});

describe("authors", () => {
  it("trusting a YouTube author adds a pending source; muting filters their future items", async () => {
    const a = await ingest(env.DB, video("AAAAAAAAAAA", { title: "remake A" }));
    expect(a.reviewState).toBe("inbox");
    const handle = "UCAAAAAAAAAAAAAAAAAAAAAA";
    await post(`/api/authors/youtube/${handle}`, { action: "trust" });
    expect(
      await env.DB.prepare("SELECT kind, channel_id, active, in_repo FROM sources").first(),
    ).toEqual({
      kind: "youtube",
      channel_id: handle,
      active: 1,
      in_repo: 0,
    });
    await post(`/api/authors/youtube/${handle}`, { action: "mute" });
    const b = await ingest(env.DB, video("BBBBBBBBBBB", { title: "remake B" }));
    expect(b.reviewState).toBe("filtered");
  });
});

describe("drafts and stats", () => {
  it("creates and updates a new-glitch draft; publishing needs the GitHub App", async () => {
    const a = await ingest(env.DB, video("AAAAAAAAAAA", { title: "remake A" }));
    const created = await post("/api/drafts", {
      kind: "new_glitch",
      raw_item_ids: [a.id],
      glitch: { name: "Ledge Clip" },
    });
    const { id } = (await created.json()) as { id: string };
    await post(`/api/drafts/${id}`, { glitch: { name: "Ledge Clip", slug: "ledge-clip" } }, "PUT");
    const got = (await (await get(`/api/drafts/${id}`)).json()) as {
      draft: { data: { glitch: { slug: string } } };
    };
    expect(got.draft.data.glitch.slug).toBe("ledge-clip");
    expect((await post(`/api/drafts/${id}/publish`, {})).status).toBe(503);
  });

  it("reports header stats", async () => {
    await ingest(env.DB, video("AAAAAAAAAAA", { title: "remake A" }));
    await ingest(env.DB, video("BBBBBBBBBBB", { title: "n64", text: "x" }));
    const stats = (await (await get("/api/stats")).json()) as Record<string, unknown>;
    expect(stats).toMatchObject({
      inbox: 1,
      filtered: 1,
      unpublished_approvals: 0,
      last_24h: { youtube: 2 },
    });
  });
});
