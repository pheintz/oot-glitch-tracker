/**
 * Smoke tests for the built site (docs/design.md, "Testing"): home, a glitch page,
 * search returns a known glitch, no broken internal links.
 *
 * CI builds the site from tests/fixtures/content (OGT_CONTENT_DIR) so these always have a
 * glitch, a feed and a video (tagged with an area, for /tricks/) to work with. Without OGT_CONTENT_DIR they run against the real
 * content/, and skip what it doesn't have yet.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { parse } from "yaml";

type Glitch = { slug: string; name: string; aliases?: string[] };
const REPO_ROOT = resolve(import.meta.dirname, "..", "..");
const FIXTURES = Boolean(process.env.OGT_CONTENT_DIR);
const CONTENT = FIXTURES
  ? resolve(REPO_ROOT, process.env.OGT_CONTENT_DIR ?? "")
  : join(REPO_ROOT, "content");
const glitchDir = join(CONTENT, "glitches");
const glitches: Glitch[] = existsSync(glitchDir)
  ? readdirSync(glitchDir)
      .filter((f) => f.endsWith(".yml"))
      .map((f) => parse(readFileSync(join(glitchDir, f), "utf8")) as Glitch)
  : [];

/** Prefer a glitch with an alias that isn't part of its name, so the search really goes by alias. */
const aliasOnly = (g: Glitch) =>
  (g.aliases ?? []).find((a) => !g.name.toLowerCase().includes(a.toLowerCase()));
const known = glitches.find((g) => aliasOnly(g)) ?? glitches[0];

test("home page is Tricks, with only Tricks and Latest in the nav and no footer", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "Tricks" })).toBeVisible();
  const nav = page.getByRole("navigation", { name: "Main" }).getByRole("link");
  await expect(nav).toHaveText(["Tricks", "Latest"]);
  await expect(page.locator("footer")).toHaveCount(0);
});

test("Latest renders at /latest/", async ({ page }) => {
  await page.goto("/latest/");
  await expect(page.getByRole("heading", { level: 1, name: "Latest" })).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Latest" }),
  ).toHaveAttribute("aria-current", "page");
});

test("a glitch page renders", async ({ page }) => {
  test.skip(!known, "no glitches in content/ yet");
  if (!known) return;
  await page.goto(`/glitches/${known.slug}/`);
  await expect(page.getByRole("heading", { level: 1, name: known.name })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Versions" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "History" })).toBeVisible();
});

test("search finds a known glitch by alias", async ({ page }) => {
  test.skip(!known, "no glitches in content/ yet");
  if (!known) return;
  const query = aliasOnly(known) ?? known.name;
  await page.goto(`/search/?q=${encodeURIComponent(query)}`);
  const result = page.locator(".pagefind-ui__result-link", { hasText: known.name });
  await expect(result.first()).toBeVisible();
  await expect(result.first()).toHaveAttribute("href", `/glitches/${known.slug}/`);
});

test("search says so when there's nothing to search", async ({ page }) => {
  test.skip(glitches.length > 0, "content has glitches");
  await page.goto("/search/");
  await expect(page.getByText("There are no glitches to search yet.")).toBeVisible();
});

test.describe("fixture content only", () => {
  test.skip(!FIXTURES, "needs OGT_CONTENT_DIR=tests/fixtures/content");

  test("feed text is escaped, never rendered as HTML", async ({ page }) => {
    await page.goto("/latest/");
    await expect(
      page.getByText("Fixture blurb with <b>html</b> that must render as text."),
    ).toBeVisible();
    await expect(page.locator(".feed-blurb b")).toHaveCount(0);
  });

  test("embeds load only after a click", async ({ page }) => {
    const thirdParty: string[] = [];
    page.on("request", (r) => {
      if (/youtube|ytimg|twitch|twimg|(^|\.)x\.com$/.test(new URL(r.url()).hostname))
        thirdParty.push(r.url());
    });
    await page.route(/youtube-nocookie\.com/, (route) => route.abort());
    await page.goto("/latest/");
    await expect(page.locator(".embed iframe")).toHaveCount(0);
    expect(thirdParty, "no third-party requests before the click").toEqual([]);

    await page
      .getByRole("link", { name: /Play here/ })
      .first()
      .click();
    await expect(page.locator(".embed iframe")).toHaveAttribute(
      "src",
      "https://www.youtube-nocookie.com/embed/AAAAAAAAAAA?autoplay=1&start=83",
    );
  });

  test("tricks page groups videos by area, searches, and plays one in a dialog", async ({
    page,
  }) => {
    await page.route(/youtube-nocookie\.com/, (route) => route.abort());
    await page.goto("/");
    const forest = page.locator("#area-kokiri-forest");
    const unsorted = page.locator("#area-unsorted");
    const index = page.getByRole("navigation", { name: "Areas" });
    await expect(forest.getByRole("heading", { name: "Kokiri Forest" })).toBeVisible();
    await expect(unsorted).toContainText("Sample evidence (placeholder)");
    await expect(index.getByRole("link", { name: /Kokiri Forest/ })).toHaveAttribute(
      "href",
      "#area-kokiri-forest",
    );

    // Search hides areas (and whole groups, and their index entries) with no match.
    await page.getByRole("searchbox", { name: "Search tricks" }).fill("fixturerunner");
    await expect(forest).toBeVisible();
    await expect(unsorted).toBeHidden();
    await expect(page.getByRole("heading", { level: 2, name: "Not sorted yet" })).toBeHidden();
    await expect(index.getByRole("link", { name: /Not sorted yet/ })).toBeHidden();
    await expect(page.locator("#trick-count")).toHaveText("1 of 2 tricks");

    const row = forest.getByRole("link", { name: /Fixture video/ });
    await expect(row).toHaveAttribute("href", "/videos/ev_01M6WJQ7YJ01DDNEWW61YCDPQY/");
    await row.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Fixture video" })).toBeVisible();
    await expect(dialog.locator("iframe")).toHaveAttribute(
      "src",
      "https://www.youtube-nocookie.com/embed/AAAAAAAAAAA?start=83",
    );
    await expect(dialog.getByRole("link", { name: "Watch on YouTube" })).toHaveAttribute(
      "href",
      "https://www.youtube.com/watch?v=AAAAAAAAAAA&t=83s",
    );
    await expect(page).toHaveURL(/:\d+\/\?v=ev_01M6WJQ7YJ01DDNEWW61YCDPQY$/);

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(page.locator("#trick-dialog iframe")).toHaveCount(0); // the video stops
    await expect(page).toHaveURL(/:\d+\/$/);

    // A shared link opens the trick straight away.
    await page.goto("/?v=ev_01M6WJQ7YJ01DDNEWW61YCDPQY");
    await expect(
      page.getByRole("dialog").getByRole("heading", { name: "Fixture video" }),
    ).toBeVisible();
  });

  test("each area has its own page, linked from the home page, that plays a video", async ({
    page,
  }) => {
    await page.route(/youtube-nocookie\.com/, (route) => route.abort());
    await page.goto("/");
    await page
      .locator("#area-kokiri-forest")
      .getByRole("heading", { name: "Kokiri Forest" })
      .getByRole("link")
      .click();
    await expect(page).toHaveURL(/:\d+\/areas\/kokiri-forest\/$/);
    await expect(page).toHaveTitle(/^Kokiri Forest Tricks & Glitches · /);
    await expect(
      page.getByRole("heading", { level: 1, name: "Kokiri Forest tricks and glitches" }),
    ).toBeVisible();
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      "href",
      "https://remake.soh.tools/areas/kokiri-forest/",
    );
    await expect(page.locator('meta[name="description"]')).toHaveAttribute(
      "content",
      /^1 trick and glitch video for Kokiri Forest in the 2026 Ocarina of Time remake/,
    );
    const others = page.getByRole("navigation", { name: "Other areas" });
    await expect(others.getByRole("link", { name: "Kokiri Forest" })).toHaveAttribute(
      "aria-current",
      "page",
    );

    await page.getByRole("link", { name: /Fixture video/ }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Fixture video" })).toBeVisible();
    await expect(page).toHaveURL(/\/areas\/kokiri-forest\/\?v=ev_01M6WJQ7YJ01DDNEWW61YCDPQY$/);
    await expect(dialog.getByRole("link", { name: "Kokiri Forest" })).toHaveAttribute(
      "href",
      "/areas/kokiri-forest/",
    );
  });

  test("each video has its own page, with video metadata and click-to-load", async ({ page }) => {
    const thirdParty: string[] = [];
    page.on("request", (r) => {
      if (/youtube|ytimg|twitch|twimg|(^|\.)x\.com$/.test(new URL(r.url()).hostname))
        thirdParty.push(r.url());
    });
    await page.route(/youtube-nocookie\.com/, (route) => route.abort());
    await page.goto("/videos/ev_01M6WJQ7YJ01DDNEWW61YCDPQY/");
    await expect(page.getByRole("heading", { level: 1, name: "Fixture video" })).toBeVisible();
    await expect(page).toHaveTitle(/^Fixture video · /);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
      "href",
      "https://remake.soh.tools/videos/ev_01M6WJQ7YJ01DDNEWW61YCDPQY/",
    );
    await expect(page.locator('meta[name="description"]')).toHaveAttribute(
      "content",
      /^Kokiri Forest trick video by FixtureRunner for the 2026 Ocarina of Time remake/,
    );
    await expect(page.locator('meta[property="og:image"]')).toHaveAttribute(
      "content",
      "https://i.ytimg.com/vi/AAAAAAAAAAA/hqdefault.jpg",
    );
    const video = page.locator('[itemtype="https://schema.org/VideoObject"]');
    await expect(video.locator('h1[itemprop="name"]')).toHaveText("Fixture video");
    await expect(video.locator('[itemprop="author"] meta[itemprop="name"]')).toHaveAttribute(
      "content",
      "FixtureRunner",
    );
    await expect(video.locator('meta[itemprop="thumbnailUrl"]')).toHaveAttribute(
      "content",
      "https://i.ytimg.com/vi/AAAAAAAAAAA/hqdefault.jpg",
    );
    await expect(video.locator('meta[itemprop="uploadDate"]')).toHaveAttribute(
      "content",
      "2026-11-07T01:00:00Z",
    );
    await expect(video.locator('meta[itemprop="embedUrl"]')).toHaveAttribute(
      "content",
      "https://www.youtube.com/embed/AAAAAAAAAAA",
    );
    await expect(
      page.locator(".crumbs").getByRole("link", { name: "Kokiri Forest" }),
    ).toHaveAttribute("href", "/areas/kokiri-forest/");
    await expect(page.getByRole("link", { name: "Watch on YouTube" })).toHaveAttribute(
      "href",
      "https://www.youtube.com/watch?v=AAAAAAAAAAA&t=83s",
    );
    expect(thirdParty, "no third-party requests before the click").toEqual([]);
    await page.getByRole("link", { name: /Play here/ }).click();
    await expect(page.locator(".embed iframe")).toHaveAttribute(
      "src",
      "https://www.youtube-nocookie.com/embed/AAAAAAAAAAA?autoplay=1&start=83",
    );

    // A video with no player and no area: no VideoObject, links back to "Not sorted yet".
    await page.goto("/videos/ev_01M6WJQ7YHQCFXTT0RXYJXNC5W/");
    await expect(
      page.getByRole("heading", { level: 1, name: "Sample evidence (placeholder)" }),
    ).toBeVisible();
    await expect(page.locator("[itemscope]")).toHaveCount(0);
    await expect(
      page.locator(".crumbs").getByRole("link", { name: "Not sorted yet" }),
    ).toHaveAttribute("href", "/#area-unsorted");
    await expect(page.getByRole("link", { name: "Open the original" })).toHaveAttribute(
      "href",
      "https://example.com/sample-evidence",
    );
  });

  test("robots.txt points at a sitemap of the home page, Latest, area and video pages", async ({
    request,
  }) => {
    const robots = await (await request.get("/robots.txt")).text();
    expect(robots).toContain("Sitemap: https://remake.soh.tools/sitemap.xml");
    const res = await request.get("/sitemap.xml");
    expect(res.headers()["content-type"]).toContain("xml");
    const xml = await res.text();
    const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    expect(locs).toEqual(
      expect.arrayContaining([
        "https://remake.soh.tools/",
        "https://remake.soh.tools/latest/",
        "https://remake.soh.tools/areas/kokiri-forest/",
        "https://remake.soh.tools/videos/ev_01M6WJQ7YJ01DDNEWW61YCDPQY/",
        "https://remake.soh.tools/videos/ev_01M6WJQ7YHQCFXTT0RXYJXNC5W/",
      ]),
    );
    expect(locs.some((l) => l?.includes("/tricks/"))).toBe(false);
  });

  test("old /tricks/ share links land on the home page with the trick open", async ({ page }) => {
    await page.route(/youtube-nocookie\.com/, (route) => route.abort());
    await page.goto("/tricks/?v=ev_01M6WJQ7YJ01DDNEWW61YCDPQY");
    await expect(page).toHaveURL(/:\d+\/\?v=ev_01M6WJQ7YJ01DDNEWW61YCDPQY$/);
    await expect(
      page.getByRole("dialog").getByRole("heading", { name: "Fixture video" }),
    ).toBeVisible();
  });
});

test("no broken internal links", async ({ request }) => {
  const seen = new Set<string>();
  const queue = ["/"];
  const broken: string[] = [];
  while (queue.length > 0 && seen.size < 2000) {
    const path = queue.shift() ?? "/";
    if (seen.has(path)) continue;
    seen.add(path);
    const res = await request.get(path);
    if (res.status() !== 200) {
      broken.push(`${path} → ${res.status()}`);
      continue;
    }
    if (!(res.headers()["content-type"] ?? "").includes("text/html")) continue;
    const html = await res.text();
    for (const m of html.matchAll(/(?:href|src)="(\/[^"#?]*)/g)) {
      const link = m[1];
      if (link && !link.startsWith("//") && !seen.has(link)) queue.push(link);
    }
  }
  expect(broken, `checked ${seen.size} internal URLs`).toEqual([]);
  expect(seen.size).toBeGreaterThan(5);
});
