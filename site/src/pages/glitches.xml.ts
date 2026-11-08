import rss from "@astrojs/rss";
import type { APIRoute } from "astro";
import { patchedDate, siteData } from "../lib/data.ts";
import { SITE_NAME } from "../lib/labels.ts";

const escapeXml = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** RSS of new and patched glitches only (feed-only approvals aren't included). */
export const GET: APIRoute = async (context) => {
  const data = await siteData();
  const items = data.glitches
    .filter((g) => g.status !== "debunked")
    .flatMap((g) => {
      const link = `/glitches/${g.slug}/`;
      const out = [
        {
          title: `New: ${g.name}`,
          link,
          pubDate: new Date(g.first_seen),
          description: g.summary,
          customData: `<guid isPermaLink="false">${escapeXml(`${g.id}:new`)}</guid>`,
        },
      ];
      const patched = patchedDate(data, g);
      if (g.patched_in && patched) {
        out.push({
          title: `Patched in ${g.patched_in}: ${g.name}`,
          link,
          pubDate: new Date(`${patched}T00:00:00Z`),
          description: g.summary,
          customData: `<guid isPermaLink="false">${escapeXml(`${g.id}:patched:${g.patched_in}`)}</guid>`,
        });
      }
      return out;
    })
    .sort((a, b) => b.pubDate.getTime() - a.pubDate.getTime())
    .slice(0, 50);

  return rss({
    title: `${SITE_NAME}: new and patched glitches`,
    description: "Glitches newly found or patched in the 2026 Ocarina of Time remake.",
    site: context.site ?? "https://remake.soh.tools",
    items,
  });
};
