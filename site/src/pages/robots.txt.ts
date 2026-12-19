import type { APIRoute } from "astro";

/** robots.txt: everything may be crawled; the sitemap lists the pages worth indexing. */
export const GET: APIRoute = (context) => {
  const site = context.site ?? new URL("https://remake.soh.tools");
  const body = `User-agent: *\nAllow: /\n\nSitemap: ${new URL("/sitemap.xml", site).href}\n`;
  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
};
