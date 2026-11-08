import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { ingest, mentionsClassic, mentionsRemake } from "../src/lib/items.ts";
import { resetDb, video } from "./helpers.ts";

const state = (id: string) =>
  env.DB.prepare(
    "SELECT review_state, filter_reason, title, submitted_by FROM raw_items WHERE id = ?",
  )
    .bind(id)
    .first<{
      review_state: string;
      filter_reason: string | null;
      title: string;
      submitted_by: string | null;
    }>();

beforeEach(resetDb);

describe("pre-filter", () => {
  it("keeps untracked items that mention the remake", async () => {
    const r = await ingest(
      env.DB,
      video("AAAAAAAAAAA", { title: "Ocarina remake skip on Switch 2" }),
    );
    expect(r).toMatchObject({ created: true, reviewState: "inbox" });
  });

  it("filters untracked items with no remake keyword, and keeps the reason", async () => {
    const r = await ingest(
      env.DB,
      video("AAAAAAAAAAA", { title: "N64 wrong warp", text: "classic any%" }),
    );
    expect(r.reviewState).toBe("filtered");
    expect((await state(r.id))?.filter_reason).toBe("no remake keyword");
  });

  it("lets tracked sources and explicit submissions through", async () => {
    const tracked = await ingest(
      env.DB,
      video("AAAAAAAAAAA", { title: "stream highlights", tracked_source: true }),
    );
    const submitted = await ingest(env.DB, video("BBBBBBBBBBB", { title: "look at this" }), {
      submittedBy: "pat",
    });
    expect([tracked.reviewState, submitted.reviewState]).toEqual(["inbox", "inbox"]);
    expect((await state(submitted.id))?.submitted_by).toBe("pat");
  });

  it("filters muted authors even when they mention the remake", async () => {
    await env.DB.prepare(
      "INSERT INTO authors (source, handle, trust, muted, updated_at) VALUES ('youtube', 'UCAAAAAAAAAAAAAAAAAAAAAA', 0.1, 1, '2026-11-07T00:00:00Z')",
    ).run();
    const r = await ingest(env.DB, video("AAAAAAAAAAA", { title: "remake glitch" }));
    expect(r.reviewState).toBe("filtered");
    expect((await state(r.id))?.filter_reason).toBe("muted author");
  });

  it("matches markers case-insensitively and tags classic mentions", () => {
    expect(mentionsRemake("OoT REMAKE glitch")).toBe(true);
    expect(mentionsRemake("ocarina any%")).toBe(false);
    expect(mentionsClassic("N64 vs remake")).toBe(true);
  });
});

describe("dedupe by external_id", () => {
  it("updates the existing item instead of adding a second one", async () => {
    const a = await ingest(env.DB, video("AAAAAAAAAAA", { title: "remake clip v1" }));
    const b = await ingest(env.DB, video("AAAAAAAAAAA", { title: "remake clip v2" }));
    expect(b).toMatchObject({ id: a.id, created: false });
    expect((await state(a.id))?.title).toBe("remake clip v2");
    const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM raw_items").first<{
      n: number;
    }>();
    expect(count?.n).toBe(1);
  });

  it("moves a filtered item to the inbox when someone submits it", async () => {
    const a = await ingest(env.DB, video("AAAAAAAAAAA", { title: "unrelated", text: "nothing" }));
    expect(a.reviewState).toBe("filtered");
    const b = await ingest(env.DB, video("AAAAAAAAAAA", { title: "unrelated", text: "nothing" }), {
      submittedBy: "pat",
    });
    expect(b.reviewState).toBe("inbox");
    expect((await state(a.id))?.filter_reason).toBeNull();
  });

  it("never changes a decided item's review state", async () => {
    const a = await ingest(env.DB, video("AAAAAAAAAAA", { title: "remake clip" }));
    await env.DB.prepare("UPDATE raw_items SET review_state = 'denied' WHERE id = ?")
      .bind(a.id)
      .run();
    const b = await ingest(env.DB, video("AAAAAAAAAAA", { title: "remake clip" }), {
      submittedBy: "pat",
    });
    expect(b.reviewState).toBe("denied");
  });

  it("rejects items that don't match the raw item schema", async () => {
    await expect(ingest(env.DB, { ...video(), external_id: "no-prefix" })).rejects.toThrow();
  });
});
