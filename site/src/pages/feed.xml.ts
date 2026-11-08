import rss from "@astrojs/rss";
import type { APIRoute } from "astro";
import { siteData } from "../lib/data.ts";
import { evidenceTitle, KIND, SITE_NAME } from "../lib/labels.ts";

const escapeXml = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** RSS of the Latest section (approved videos and posts). */
export const GET: APIRoute = async (context) => {
  const data = await siteData();
  return rss({
    title: `${SITE_NAME}: Latest`,
    description:
      "Newly approved videos and posts about glitches in the 2026 Ocarina of Time remake.",
    site: context.site ?? "https://remake.soh.tools",
    items: data.feed.slice(0, 50).map((entry) => ({
      title: entry.glitchEntry
        ? `${entry.glitchEntry.name}: ${evidenceTitle(entry.item)}`
        : evidenceTitle(entry.item),
      link: entry.glitchEntry ? `/glitches/${entry.glitchEntry.slug}/` : entry.item.url,
      pubDate: new Date(entry.approved_at),
      description: entry.blurb ?? `${KIND[entry.item.kind]} by ${entry.item.author.name}`,
      categories: [KIND[entry.item.kind]],
      customData: `<guid isPermaLink="false">${escapeXml(entry.evidence)}</guid>`,
    })),
  });
};
