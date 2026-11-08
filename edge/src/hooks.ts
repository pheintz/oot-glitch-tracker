/**
 * ogt-hooks: the public Worker. Webhooks + cron. Everything here authenticates by signature or
 * token; there are no user-facing pages.
 */
import { Hono } from "hono";
import { runCron } from "./cron.ts";
import type { Env } from "./env.ts";
import { discord } from "./routes/discord.ts";
import { websub } from "./routes/websub.ts";

export const app = new Hono<{ Bindings: Env }>();

app.get("/", (c) => c.text("OoT Remake Glitch Tracker: webhooks. Nothing to see here."));
app.route("/hooks/websub", websub);
app.route("/hooks/discord", discord);
app.notFound((c) => c.text("Not found", 404));
app.onError((err, c) => {
  console.error("hooks error", err);
  return c.text("Internal error", 500);
});

export default {
  fetch: app.fetch,
  scheduled(controller, env, ctx) {
    ctx.waitUntil(runCron(controller.cron, new Date(controller.scheduledTime), env));
  },
} satisfies ExportedHandler<Env>;
