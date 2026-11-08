"""Provider free-tier limits used by the always-on Python worker.

The Cloudflare Worker's limits are in limits.ts; each limit lives in only one of the two files.

Every value was read from the provider's own docs on `verified` (see `source`). Limits change,
so re-check the source before relying on a number for a new feature, and bump `verified` when
you do. `value=None` means the provider doesn't publish it; the note says what to do instead.
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class Limit:
    value: float | None
    unit: str
    source: str
    verified: str
    note: str = ""


VERIFIED = "2026-11-07"

_GROQ_LIMITS = "https://console.groq.com/docs/rate-limits"
_GROQ_STT = "https://console.groq.com/docs/speech-to-text"
_GEMINI_LIMITS = "https://aistudio.google.com/docs/rate-limits"
_GEMINI_PRICING = "https://aistudio.google.com/docs/pricing"
_DISCORD_GATEWAY = "https://docs.discord.com/developers/events/gateway"
_JETSTREAM = "https://atproto.com/blog/introducing-bluesky-protocol-services"
_ORACLE = (
    "https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm"
)

_GROQ_TABLE_NOTE = (
    "This is the table labelled 'Developer plan base limits'. The free-plan numbers weren't"
    " readable; check console.groq.com/settings/limits before relying on them."
)

LIMITS: dict[str, dict[str, Limit]] = {
    "groq_whisper": {
        # whisper-large-v3 and whisper-large-v3-turbo share these numbers.
        "requests_per_minute": Limit(20, "requests/min", _GROQ_LIMITS, VERIFIED, _GROQ_TABLE_NOTE),
        "requests_per_day": Limit(2000, "requests/day", _GROQ_LIMITS, VERIFIED, _GROQ_TABLE_NOTE),
        "audio_seconds_per_hour": Limit(
            7200, "audio s/h", _GROQ_LIMITS, VERIFIED, _GROQ_TABLE_NOTE
        ),
        "audio_seconds_per_day": Limit(
            28_800, "audio s/day", _GROQ_LIMITS, VERIFIED, _GROQ_TABLE_NOTE
        ),
        "max_file_mb": Limit(25, "MB per upload (free tier)", _GROQ_STT, VERIFIED),
    },
    "gemini": {
        "free_tier_rate_limits": Limit(
            None,
            "RPM / RPD / TPM",
            _GEMINI_LIMITS,
            VERIFIED,
            "Shown only in the AI Studio dashboard, per project; RPD resets at midnight Pacific."
            " Model IDs change often, so keep the model name in config (design-deltas #8).",
        ),
        "free_tier_used_for_training": Limit(
            1,
            "boolean (1 = yes)",
            _GEMINI_PRICING,
            VERIFIED,
            "Free-tier prompts are used to improve Google's products. Inputs are public posts and"
            " transcripts; owner to confirm this is acceptable.",
        ),
    },
    "discord_gateway": {
        "identify_per_24h": Limit(1000, "IDENTIFY calls / 24 h", _DISCORD_GATEWAY, VERIFIED),
        "verification_guilds": Limit(
            100, "guilds before the bot must be verified", _DISCORD_GATEWAY, VERIFIED
        ),
        "message_content_self_serve_users": Limit(
            10_000,
            "users below which privileged intents need no review",
            _DISCORD_GATEWAY,
            VERIFIED,
        ),
    },
    "bluesky_jetstream": {
        "collections_per_subscription": Limit(100, "collections", _JETSTREAM, VERIFIED),
        "dids_per_subscription": Limit(
            10_000,
            "DIDs",
            _JETSTREAM,
            VERIFIED,
            "The live tail is unauthenticated. Recommended v2 hosts:"
            " jetstream.us-east.bsky.network, jetstream.us-west.bsky.network.",
        ),
    },
    "oracle_always_free": {
        "a1_ocpus": Limit(
            2,
            "OCPUs (1,500 OCPU-h/month)",
            _ORACLE,
            VERIFIED,
            "Down from the older 4 OCPU allowance (design-deltas #7).",
        ),
        "a1_memory_gb": Limit(12, "GB (9,000 GB-h/month)", _ORACLE, VERIFIED),
        "egress_tb_per_month": Limit(10, "TB/month outbound", _ORACLE, VERIFIED),
        "idle_reclaim_days": Limit(
            7,
            "days",
            _ORACLE,
            VERIFIED,
            "An instance can be reclaimed if p95 CPU, network and memory all stay under 20%"
            " for 7 days.",
        ),
    },
}
