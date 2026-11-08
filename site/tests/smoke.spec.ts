/**
 * Smoke tests for the built site (docs/design.md, "Testing"): home, a glitch page,
 * search returns a known glitch, no broken internal links.
 *
 * CI builds the site from tests/fixtures/content (OGT_CONTENT_DIR) so these always have a
 * glitch, a feed and a video to work with. Without OGT_CONTENT_DIR they run against the real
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

test("home page renders", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "Latest" })).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Glitches" }),
  ).toBeVisible();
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
    await page.goto("/");
    await expect(
      page.getByText("Fixture blurb with <b>html</b> that must render as text."),
    ).toBeVisible();
    await expect(page.locator(".feed-blurb b")).toHaveCount(0);
  });

  test("embeds load only after a click", async ({ page }) => {
    const thirdParty: string[] = [];
    page.on("request", (r) => {
      if (/youtube|ytimg|twitch/.test(new URL(r.url()).hostname)) thirdParty.push(r.url());
    });
    await page.route(/youtube-nocookie\.com/, (route) => route.abort());
    await page.goto("/");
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
});

test("no broken internal links", async ({ request }) => {
  const seen = new Set<string>();
  const queue = ["/"];
  const broken: string[] = [];
  while (queue.length > 0 && seen.size < 500) {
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
