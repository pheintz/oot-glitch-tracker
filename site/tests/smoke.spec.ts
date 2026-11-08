/**
 * Smoke tests for the built site (docs/design.md, "Testing"): home, a glitch page,
 * search returns a known glitch, and no broken internal links.
 * They read the real content/, so they keep working as glitches are added or removed.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { parse } from "yaml";

type Glitch = { slug: string; name: string; aliases?: string[] };
const GLITCH_DIR = join(import.meta.dirname, "..", "..", "content", "glitches");
const glitches: Glitch[] = readdirSync(GLITCH_DIR)
  .filter((f) => f.endsWith(".yml"))
  .map((f) => parse(readFileSync(join(GLITCH_DIR, f), "utf8")) as Glitch);

/** Prefer a glitch with an alias that doesn't appear in its name, so the search really goes by alias. */
const pick = glitches.find((g) =>
  (g.aliases ?? []).some((a) => !g.name.toLowerCase().includes(a.toLowerCase())),
);
const known = pick ?? glitches[0];

test("home page renders", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "Latest" })).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Glitches" }),
  ).toBeVisible();
});

test("a glitch page renders", async ({ page }) => {
  test.skip(!known, "no glitches in content/");
  if (!known) return;
  await page.goto(`/glitches/${known.slug}/`);
  await expect(page.getByRole("heading", { level: 1, name: known.name })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Versions" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "History" })).toBeVisible();
});

test("search finds a known glitch by alias", async ({ page }) => {
  test.skip(!known, "no glitches in content/");
  if (!known) return;
  const alias = pick?.aliases?.find((a) => !known.name.toLowerCase().includes(a.toLowerCase()));
  const query = alias ?? known.name;
  await page.goto(`/search/?q=${encodeURIComponent(query)}`);
  const result = page.locator(".pagefind-ui__result-link", { hasText: known.name });
  await expect(result.first()).toBeVisible();
  await expect(result.first()).toHaveAttribute("href", `/glitches/${known.slug}/`);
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
