import type { APIRoute } from "astro";
import { addedAt, areaPath, siteData, videoPath, videosByArea } from "../lib/data.ts";

/**
 * sitemap.xml for search engines (named in robots.txt and submitted in Search Console): the home
 * page, Latest, every area page, every video page and every glitch page. `lastmod` is when the
 * newest video on that page was added. Redirects, search, submit and the other unlinked pages are left out.
 */
export const GET: APIRoute = async (context) => {
  const data = await siteData();
  const site = context.site ?? new URL("https://remake.soh.tools");
  const added = addedAt(data);
  const newest = (ids: string[]) =>
    ids
      .map((id) => added.get(id))
      .filter((d): d is string => Boolean(d))
      .sort()
      .at(-1);
  const all = newest([...data.evidence.keys()]);

  const pages: { path: string; lastmod: string | undefined }[] = [
    { path: "/", lastmod: all },
    { path: "/latest/", lastmod: all },
  ];
  const groups = videosByArea(data);
  for (const g of groups)
    for (const { area, videos } of g.areas)
      if (area) pages.push({ path: areaPath(area), lastmod: newest(videos.map((v) => v.id)) });
  for (const g of groups)
    for (const { videos } of g.areas)
      for (const v of videos) pages.push({ path: videoPath(v), lastmod: added.get(v.id) });
  for (const g of data.glitches) pages.push({ path: `/glitches/${g.slug}/`, lastmod: undefined });

  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const body = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...pages.map(
      (p) =>
        `  <url><loc>${esc(new URL(p.path, site).href)}</loc>${p.lastmod ? `<lastmod>${p.lastmod}</lastmod>` : ""}</url>`,
    ),
    "</urlset>",
    "",
  ].join("\n");
  return new Response(body, { headers: { "Content-Type": "application/xml; charset=utf-8" } });
};
