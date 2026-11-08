/**
 * The cron dispatcher. Workers Free allows 5 cron triggers per account, so one 15-minute trigger
 * runs everything frequent and one nightly trigger runs the rest (docs/design-deltas.md #1).
 * Each job is isolated: one failing doesn't stop the others.
 */
import type { Env } from "./env.ts";
import { checkDraftPullRequests, publishBatch } from "./lib/publish.ts";
import { syncSourcesFromRepo } from "./lib/sources.ts";
import { nowIso } from "./lib/util.ts";
import { pollUploads, renewSubscriptions } from "./lib/youtube-intake.ts";

export const EVERY_15_MIN = "*/15 * * * *";
export const NIGHTLY = "17 5 * * *";

type Job = { name: string; run: () => Promise<unknown> };

/** Which jobs run at this tick. Exported so tests can check the schedule without running jobs. */
export function jobsFor(cron: string, at: Date, env: Env): Job[] {
  if (cron === NIGHTLY) {
    return [
      { name: "sync-sources", run: () => syncSourcesFromRepo(env) },
      { name: "websub-renew", run: () => renewSubscriptions(env) },
    ];
  }
  const jobs: Job[] = [
    { name: "publish-batch", run: () => publishBatch(env) },
    { name: "draft-prs", run: () => checkDraftPullRequests(env) },
  ];
  if (at.getUTCMinutes() < 15) {
    // Hourly, on the first tick of the hour.
    jobs.push({ name: "sync-sources", run: () => syncSourcesFromRepo(env) });
    jobs.push({ name: "youtube-poll", run: () => pollUploads(env) });
    // Picks up newly trusted channels (no lease yet) within the hour; the nightly run catches the rest.
    jobs.push({ name: "websub-renew", run: () => renewSubscriptions(env) });
  }
  return jobs;
}

export async function runCron(cron: string, at: Date, env: Env): Promise<Record<string, string>> {
  const outcome: Record<string, string> = {};
  for (const job of jobsFor(cron, at, env)) {
    try {
      const result = await job.run();
      outcome[job.name] = `ok ${JSON.stringify(result ?? null)}`;
    } catch (err) {
      outcome[job.name] = `failed: ${err instanceof Error ? err.message : String(err)}`;
      console.error(`cron ${job.name} failed`, err);
    }
  }
  await env.DB.prepare(
    "INSERT INTO kv (key, value, updated_at) VALUES ('cron:last', ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
  )
    .bind(JSON.stringify({ cron, at: nowIso(at), outcome }), nowIso())
    .run();
  return outcome;
}
