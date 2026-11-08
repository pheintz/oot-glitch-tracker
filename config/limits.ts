/**
 * Provider free-tier limits used by the Cloudflare Worker, GitHub Actions and planning.
 * The Python worker's limits are in limits.py; each limit lives in only one of the two files.
 *
 * Every value was read from the provider's own docs on `verified` (see `source`).
 * Limits change, so re-check the source before relying on a number for a new feature,
 * and bump `verified` when you do. `value: null` means the provider doesn't publish it;
 * the `note` says what to do instead. Conflicts with docs/design.md: docs/design-deltas.md.
 */

export type Limit = {
  value: number | null;
  unit: string;
  source: string;
  verified: string;
  note?: string;
};
export type LimitTree = { [key: string]: Limit | LimitTree };

const verified = "2026-11-07";

const CF_WORKERS = "https://developers.cloudflare.com/workers/platform/limits/";
const CF_WORKERS_PRICING = "https://developers.cloudflare.com/workers/platform/pricing/";
const CF_D1_PRICING = "https://developers.cloudflare.com/d1/platform/pricing/";
const CF_D1_LIMITS = "https://developers.cloudflare.com/d1/platform/limits/";
const CF_R2 = "https://developers.cloudflare.com/r2/pricing/";
const CF_VEC_PRICING = "https://developers.cloudflare.com/vectorize/platform/pricing/";
const CF_VEC_LIMITS = "https://developers.cloudflare.com/vectorize/platform/limits/";
const CF_AI_PRICING = "https://developers.cloudflare.com/workers-ai/platform/pricing/";
const CF_AI_BGE = "https://developers.cloudflare.com/workers-ai/models/bge-base-en-v1.5/";
const CF_TURNSTILE = "https://developers.cloudflare.com/turnstile/plans/";
const CF_ACCESS = "https://www.cloudflare.com/sase/products/access/";
const CF_ONE_LIMITS = "https://developers.cloudflare.com/cloudflare-one/account-limits/";
const YT_QUOTA = "https://developers.google.com/youtube/v3/determine_quota_cost";
const YT_SEARCH = "https://developers.google.com/youtube/v3/docs/search/list";
const YT_PLAYLIST_ITEMS = "https://developers.google.com/youtube/v3/docs/playlistItems/list";
const YT_VIDEOS = "https://developers.google.com/youtube/v3/docs/videos/list";
const YT_CHANNELS = "https://developers.google.com/youtube/v3/docs/channels/list";
const YT_PUSH = "https://developers.google.com/youtube/v3/guides/push_notifications";
const TW_GUIDE = "https://dev.twitch.tv/docs/api/guide/";
const TW_REFERENCE = "https://dev.twitch.tv/docs/api/reference/";
const TW_EVENTSUB = "https://dev.twitch.tv/docs/eventsub/";
const TW_EVENTSUB_MANAGE = "https://dev.twitch.tv/docs/eventsub/manage-subscriptions/";
const DC_INTERACTIONS = "https://docs.discord.com/developers/interactions/receiving-and-responding";
const DC_RATE_LIMITS = "https://docs.discord.com/developers/topics/rate-limits";
const BSKY_RATE_LIMITS =
  "https://raw.githubusercontent.com/bluesky-social/bsky-docs/main/docs/advanced-guides/rate-limits.md";
const REDDIT_UA = "https://github.com/reddit-archive/reddit/wiki/API";
const SRC_THROTTLING = "https://github.com/speedruncomorg/api/blob/master/throttling.md";
const SRC_PAGINATION = "https://github.com/speedruncomorg/api/blob/master/version1/pagination.md";
const IA_SPN2 =
  "https://docs.google.com/document/d/1Nsv52MvSjbLb2PCpHlat0gkzw0EvtSgpKHu4mk0MnrA/mobilebasic";
const HC_PRICING = "https://healthchecks.io/pricing/";
const GH_ACTIONS_BILLING =
  "https://docs.github.com/en/billing/concepts/product-billing/github-actions";
const GH_ACTIONS_LIMITS = "https://docs.github.com/en/actions/reference/limits";
const GH_PAGES =
  "https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits";
const GH_REST_LIMITS =
  "https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api";

export const limits = {
  cloudflare: {
    workers: {
      requestsPerDay: {
        value: 100_000,
        unit: "requests/day, resets 00:00 UTC",
        source: CF_WORKERS,
        verified,
      },
      cpuMsPerRequest: { value: 10, unit: "ms CPU per HTTP request", source: CF_WORKERS, verified },
      cpuMsPerCron: { value: 10, unit: "ms CPU per cron invocation", source: CF_WORKERS, verified },
      cronWallClockMinutes: {
        value: 15,
        unit: "min per cron invocation",
        source: CF_WORKERS,
        verified,
      },
      subrequestsPerInvocation: {
        value: 50,
        unit: "outbound fetches per invocation",
        source: CF_WORKERS,
        verified,
        note: "Redirects count. Internal Cloudflare services allow 1,000.",
      },
      simultaneousConnections: {
        value: 6,
        unit: "open connections per invocation",
        source: CF_WORKERS,
        verified,
      },
      cronTriggersPerAccount: {
        value: 5,
        unit: "cron triggers per account (all Workers)",
        source: CF_WORKERS,
        verified,
        note: "The design lists about 10 schedules. Use one dispatcher cron (design-deltas #1).",
      },
      scriptSizeMiB: { value: 64, unit: "MiB uncompressed", source: CF_WORKERS, verified },
      memoryMB: { value: 128, unit: "MB per isolate", source: CF_WORKERS, verified },
      workersPerAccount: { value: 100, unit: "Workers", source: CF_WORKERS, verified },
      logEventsPerDay: {
        value: 200_000,
        unit: "Workers Logs events/day, 3-day retention",
        source: CF_WORKERS_PRICING,
        verified,
      },
    },
    d1: {
      rowsReadPerDay: {
        value: 5_000_000,
        unit: "rows read/day, resets 00:00 UTC",
        source: CF_D1_PRICING,
        verified,
      },
      rowsWrittenPerDay: {
        value: 100_000,
        unit: "rows written/day",
        source: CF_D1_PRICING,
        verified,
      },
      totalStorageGB: { value: 5, unit: "GB per account", source: CF_D1_PRICING, verified },
      maxDatabaseMB: { value: 500, unit: "MB per database", source: CF_D1_LIMITS, verified },
      databasesPerAccount: { value: 10, unit: "databases", source: CF_D1_LIMITS, verified },
      boundParametersPerQuery: { value: 100, unit: "parameters", source: CF_D1_LIMITS, verified },
      queriesPerInvocation: {
        value: 50,
        unit: "queries per Worker invocation",
        source: CF_D1_LIMITS,
        verified,
      },
      maxStatementBytes: {
        value: 100_000,
        unit: "bytes per SQL statement",
        source: CF_D1_LIMITS,
        verified,
      },
      maxRowBytes: { value: 2_000_000, unit: "bytes per row", source: CF_D1_LIMITS, verified },
    },
    r2: {
      storageGBMonth: {
        value: 10,
        unit: "GB-month/month, Standard class",
        source: CF_R2,
        verified,
      },
      classAOpsPerMonth: {
        value: 1_000_000,
        unit: "writes/lists per month",
        source: CF_R2,
        verified,
      },
      classBOpsPerMonth: { value: 10_000_000, unit: "reads per month", source: CF_R2, verified },
    },
    vectorize: {
      storedDimensions: {
        value: 5_000_000,
        unit: "stored vector dimensions",
        source: CF_VEC_PRICING,
        verified,
        note: "About 6,500 vectors at 768 dims. Index published glitches and open drafts only (design-deltas #4).",
      },
      queriedDimensionsPerMonth: {
        value: 30_000_000,
        unit: "(queries + stored vectors) × dims per month",
        source: CF_VEC_PRICING,
        verified,
      },
      maxDimensions: {
        value: 1536,
        unit: "dims per vector (32-bit)",
        source: CF_VEC_LIMITS,
        verified,
      },
      indexesPerAccount: { value: 100, unit: "indexes", source: CF_VEC_LIMITS, verified },
      topKWithMetadata: {
        value: 50,
        unit: "results with values or metadata",
        source: CF_VEC_LIMITS,
        verified,
      },
      topKWithoutMetadata: { value: 100, unit: "results", source: CF_VEC_LIMITS, verified },
      namespacesPerIndex: { value: 1000, unit: "namespaces", source: CF_VEC_LIMITS, verified },
      metadataBytesPerVector: { value: 10_240, unit: "bytes", source: CF_VEC_LIMITS, verified },
    },
    workersAi: {
      neuronsPerDay: {
        value: 10_000,
        unit: "neurons/day, resets 00:00 UTC",
        source: CF_AI_PRICING,
        verified,
      },
      bgeBaseNeuronsPerMillionTokens: {
        value: 6058,
        unit: "neurons per 1M input tokens (@cf/baai/bge-base-en-v1.5)",
        source: CF_AI_PRICING,
        verified,
        note: "So the free allowance covers about 1.65M embedding tokens/day.",
      },
      bgeBaseDimensions: { value: 768, unit: "output dims", source: CF_AI_BGE, verified },
      bgeBaseMaxInputTokens: { value: 512, unit: "tokens per input", source: CF_AI_BGE, verified },
    },
    turnstile: {
      widgets: { value: 20, unit: "widgets", source: CF_TURNSTILE, verified },
      hostnamesPerWidget: { value: 10, unit: "hostnames", source: CF_TURNSTILE, verified },
      challenges: {
        value: null,
        unit: "challenges",
        source: CF_TURNSTILE,
        verified,
        note: "Unlimited on Free.",
      },
    },
    access: {
      freeSeats: {
        value: 50,
        unit: "users on the Zero Trust free plan",
        source: CF_ACCESS,
        verified,
      },
      applications: { value: 500, unit: "Access applications", source: CF_ONE_LIMITS, verified },
    },
  },

  youtube: {
    dailyQuotaUnits: {
      value: 10_000,
      unit: "units/day, resets midnight Pacific",
      source: YT_QUOTA,
      verified,
      note: "Shared by everything except search.list (and videos.insert), which have their own buckets.",
    },
    searchListCallsPerDay: {
      value: 100,
      unit: "search.list calls/day (own bucket)",
      source: YT_SEARCH,
      verified,
      note: "Changed from the old 100-units-per-call model (design-deltas #2).",
    },
    searchListCost: { value: 1, unit: "unit in the search bucket", source: YT_SEARCH, verified },
    playlistItemsListCost: { value: 1, unit: "unit", source: YT_PLAYLIST_ITEMS, verified },
    videosListCost: { value: 1, unit: "unit", source: YT_VIDEOS, verified },
    channelsListCost: { value: 1, unit: "unit", source: YT_CHANNELS, verified },
    maxResultsPerPage: { value: 50, unit: "items per page", source: YT_PLAYLIST_ITEMS, verified },
    videosListMaxIds: {
      value: null,
      unit: "ids per videos.list call",
      source: YT_VIDEOS,
      verified,
      note: "Not stated. The design assumes 50; batch at 50 and handle errors.",
    },
    websubLeaseSeconds: {
      value: null,
      unit: "s",
      source: YT_PUSH,
      verified,
      note: "Not documented. Read hub.lease_seconds from each verification request and renew within 48 h of expiry.",
    },
  },

  twitch: {
    helixPointsPerMinute: {
      value: null,
      unit: "points/min (app token bucket)",
      source: TW_GUIDE,
      verified,
      note: "Not published. Most calls cost 1 point; read the Ratelimit-Limit/-Remaining headers and back off on 429.",
    },
    clipsMaxFirst: {
      value: 100,
      unit: "clips per page (default 20)",
      source: TW_REFERENCE,
      verified,
    },
    eventsubDuplicateSubscriptions: {
      value: 3,
      unit: "per type + condition",
      source: TW_EVENTSUB_MANAGE,
      verified,
    },
    eventsubMaxMessageAgeMinutes: {
      value: 10,
      unit: "min (replay protection)",
      source: TW_EVENTSUB,
      verified,
    },
  },

  discordInteractions: {
    initialResponseSeconds: {
      value: 3,
      unit: "s to send the first response",
      source: DC_INTERACTIONS,
      verified,
    },
    interactionTokenMinutes: {
      value: 15,
      unit: "min for follow-ups",
      source: DC_INTERACTIONS,
      verified,
    },
    globalRequestsPerSecond: {
      value: 50,
      unit: "bot requests/s (interaction responses exempt)",
      source: DC_RATE_LIMITS,
      verified,
    },
    invalidRequestsPer10Minutes: {
      value: 10_000,
      unit: "401/403/429 responses before a temporary IP ban",
      source: DC_RATE_LIMITS,
      verified,
    },
  },

  blueskySearch: {
    requestsPer5MinutesPerIp: {
      value: 3000,
      unit: "requests / 5 min per IP (PDS)",
      source: BSKY_RATE_LIMITS,
      verified,
      note: "AppView limits aren't published. Use api.bsky.app; public.api.bsky.app returned 403 for searchPosts (design-deltas #5).",
    },
  },

  reddit: {
    unauthenticatedRssPerMinute: {
      value: 1,
      unit: "requests/min (observed, not documented)",
      source: REDDIT_UA,
      verified,
      note: "From a probe: a second immediate request returned 429. User-Agent format: <platform>:<app id>:<version> (by /u/<user>), with no personal email (design-deltas #6).",
    },
  },

  speedrunCom: {
    requestsPerMinutePerIp: {
      value: 100,
      unit: "requests/min (HTTP 420 when over)",
      source: SRC_THROTTLING,
      verified,
    },
    maxPageSize: { value: 200, unit: "items (default 20)", source: SRC_PAGINATION, verified },
  },

  internetArchive: {
    spn2CapturesPerMinute: {
      value: 7,
      unit: "captures/min, authenticated",
      source: IA_SPN2,
      verified,
    },
    spn2CapturesPerDay: {
      value: 30_000,
      unit: "captures/day, authenticated",
      source: IA_SPN2,
      verified,
    },
    spn2CapturesPerUrlPerDay: {
      value: 5,
      unit: "captures per URL per day",
      source: IA_SPN2,
      verified,
      note: "The doc says 5 in one place and 10 in another. 5 is used to stay safe.",
    },
    spn2DataGBPerDay: { value: 5, unit: "GB/day, authenticated", source: IA_SPN2, verified },
    spn2MaxCaptureSeconds: { value: 120, unit: "s per capture", source: IA_SPN2, verified },
  },

  healthchecks: {
    checks: { value: 20, unit: "checks (Hobbyist plan)", source: HC_PRICING, verified },
    logEntriesPerCheck: { value: 100, unit: "log entries", source: HC_PRICING, verified },
  },

  github: {
    actionsProIncludedUSD: {
      value: 18,
      unit: "USD/month of Actions usage on Pro (about 3,000 Linux 2-core min)",
      source: GH_ACTIONS_BILLING,
      verified,
      note: "Private repos only. Standard runners are free on public repos.",
    },
    actionsMaxJobHours: { value: 6, unit: "h per job", source: GH_ACTIONS_LIMITS, verified },
    actionsTokenRequestsPerHour: {
      value: 1000,
      unit: "GITHUB_TOKEN requests/h per repo",
      source: GH_ACTIONS_LIMITS,
      verified,
    },
    pagesSiteSizeGB: { value: 1, unit: "GB published site", source: GH_PAGES, verified },
    pagesBandwidthGBPerMonth: { value: 100, unit: "GB/month (soft)", source: GH_PAGES, verified },
    pagesDeployTimeoutMinutes: { value: 10, unit: "min", source: GH_PAGES, verified },
    appInstallationRequestsPerHour: {
      value: 5000,
      unit: "REST requests/h (installation token)",
      source: GH_REST_LIMITS,
      verified,
    },
    contentCreatingPerMinute: {
      value: 80,
      unit: "content-creating requests/min (secondary limit)",
      source: GH_REST_LIMITS,
      verified,
      note: "Also 500/h. Make mutating requests one at a time. A batch commit is GET ref, POST tree (inline content), POST commit, PATCH ref.",
    },
    contentCreatingPerHour: {
      value: 500,
      unit: "content-creating requests/h",
      source: GH_REST_LIMITS,
      verified,
    },
  },
} as const satisfies LimitTree;
