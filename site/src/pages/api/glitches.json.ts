import type { APIRoute } from "astro";
import { evidenceFor, siteData } from "../../lib/data.ts";

/**
 * Static export of every glitch with its evidence, for wikis and route tools.
 * Each glitch object matches /schema/glitch.schema.json, plus `url` and `evidence_items`.
 */
export const GET: APIRoute = async (context) => {
  const data = await siteData();
  const site = context.site ?? new URL("https://remake.soh.tools");
  const body = {
    schema: new URL("/schema/glitch.schema.json", site).href,
    generated_at: new Date().toISOString(),
    latest_version: data.latest?.version ?? null,
    versions: data.versions,
    glitches: data.glitches.map((g) => ({
      ...g,
      url: new URL(`/glitches/${g.slug}/`, site).href,
      evidence_items: evidenceFor(data, g),
    })),
  };
  return new Response(JSON.stringify(body, null, 2), {
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
};
