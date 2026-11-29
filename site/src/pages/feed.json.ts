import type { APIRoute } from "astro";
import { siteData } from "../lib/data.ts";
import { evidenceTitle, KIND, SITE_NAME } from "../lib/labels.ts";

/** JSON Feed 1.1 of the Latest section. https://www.jsonfeed.org/version/1.1/ */
export const GET: APIRoute = async (context) => {
  const data = await siteData();
  const site = context.site ?? new URL("https://remake.soh.tools");
  const feed = {
    version: "https://jsonfeed.org/version/1.1",
    title: `${SITE_NAME}: Latest`,
    home_page_url: new URL("/latest/", site).href,
    feed_url: new URL("/feed.json", site).href,
    description:
      "Newly approved videos and posts about glitches in the 2026 Ocarina of Time remake.",
    language: "en",
    items: data.feed.slice(0, 50).map((entry) => ({
      id: entry.evidence,
      url: entry.glitchEntry
        ? new URL(`/glitches/${entry.glitchEntry.slug}/`, site).href
        : entry.item.url,
      external_url: entry.item.url,
      title: entry.glitchEntry
        ? `${entry.glitchEntry.name}: ${evidenceTitle(entry.item)}`
        : evidenceTitle(entry.item),
      content_text: entry.blurb ?? `${KIND[entry.item.kind]} by ${entry.item.author.name}`,
      date_published: entry.approved_at,
      authors: [
        {
          name: entry.item.author.name,
          ...(entry.item.author.url ? { url: entry.item.author.url } : {}),
        },
      ],
      tags: [KIND[entry.item.kind], ...(entry.glitchEntry ? [entry.glitchEntry.name] : [])],
    })),
  };
  return new Response(JSON.stringify(feed, null, 2), {
    headers: { "Content-Type": "application/feed+json; charset=utf-8" },
  });
};
