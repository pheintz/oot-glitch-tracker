/**
 * ogt-review: the private Worker. Serves the review app (/review/) and the feed API (/api/*).
 * Cloudflare Access protects the whole host; every request is also checked here, so a
 * misconfigured Access rule fails closed (docs/design.md, "Security rules").
 */
import { Hono } from "hono";
import type { Env } from "./env.ts";
import { type Reviewer, verifyAccess } from "./lib/access.ts";
import { api } from "./routes/api.ts";

export const app = new Hono<{ Bindings: Env; Variables: { reviewer: Reviewer } }>();

app.use("*", async (c, next) => {
  const reviewer = await verifyAccess(c.req.raw, c.env);
  if (!reviewer) return c.text("Forbidden: sign in through Cloudflare Access.", 403);
  c.set("reviewer", reviewer);
  c.header("Cache-Control", "no-store");
  c.header("X-Frame-Options", "DENY");
  c.header("Referrer-Policy", "same-origin");
  await next();
});

app.route("/api", api);
app.get("/", (c) => c.redirect("/review/"));
app.get("/review", (c) => c.redirect("/review/"));
app.get("/review/*", async (c) => {
  if (!c.env.ASSETS) return c.text("Review app assets are missing (npm run build:review).", 500);
  const res = await c.env.ASSETS.fetch(c.req.raw);
  const out = new Response(res.body, res);
  // A fresh Response drops the headers the middleware set, so set them again here.
  out.headers.set("Cache-Control", "no-store");
  out.headers.set("X-Frame-Options", "DENY");
  out.headers.set("Referrer-Policy", "same-origin");
  // The app only talks to its own /api; embeds come from YouTube (no-cookie), Twitch and X.
  out.headers.set(
    "Content-Security-Policy",
    "default-src 'self'; img-src 'self' https://i.ytimg.com data:; frame-src https://www.youtube-nocookie.com https://clips.twitch.tv https://x.com; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'",
  );
  return out;
});
app.notFound((c) => c.text("Not found", 404));

export default { fetch: app.fetch } satisfies ExportedHandler<Env>;
