"""List videos from X posts and accounts, for screening. Metadata only; nothing is downloaded.

X has no free search or timeline API, so this reads public posts through FxTwitter's public API
(the service behind fixupx.com links). Output is a dump.json in the same shape as channel_dump.py,
with `platform: "x"`, so `npm run screen:build` and the rest of the screening steps work on it.

    cd worker
    .venv/Scripts/python -m media.x_dump https://x.com/someone/status/123 --out ../dumps/<date>-x
    .venv/Scripts/python -m media.x_dump --accounts-file ../config/screen-x-accounts.yml \
        --out ../dumps/<date>-x

An account scan lists everything with a video, other games included, so every post needs the
remake check before it's recommended. GIFs are skipped.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import time
import urllib.parse
import urllib.request
from collections.abc import Callable, Iterable
from dataclasses import asdict, dataclass, field
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any

import yaml

from media.channel_dump import RELEASE, flag, load_keywords

API = "https://api.fxtwitter.com"
POST = re.compile(
    r"^(?:https?://)?(?:www\.)?(?:x|twitter|fixupx|fxtwitter|vxtwitter)\.com/(\w{1,15})/status/(\d+)",
    re.IGNORECASE,
)
ACCOUNT = re.compile(
    r"^(?:@|(?:https?://)?(?:www\.)?(?:x|twitter)\.com/)(\w{1,15})/?$", re.IGNORECASE
)
MAX_PAGES = 20

Fetch = Callable[[str], dict[str, Any]]


@dataclass
class XVideo:
    id: str
    url: str
    title: str
    channel: str
    channel_id: str
    channel_url: str
    published_at: str
    duration_s: int | None
    views: int | None
    description: str
    flags: list[str] = field(default_factory=list)
    thumbnail: str | None = None
    height: int | None = None
    video_count: int = 1
    platform: str = "x"
    tab: str = "posts"
    approx_date: str | None = None


def fetch_json(url: str) -> dict[str, Any]:
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (metadata reader)"})
    with urllib.request.urlopen(req, timeout=30) as res:
        data = json.load(res)
    return data if isinstance(data, dict) else {}


def posted_at(post: dict[str, Any]) -> datetime:
    return datetime.strptime(post["created_at"], "%a %b %d %H:%M:%S %z %Y").astimezone(UTC)


def to_video(post: dict[str, Any], keywords: dict[str, list[str]]) -> XVideo | None:
    """A screening entry for a post, or None when it has no real video (text, image, GIF)."""
    media = (post.get("media") or {}).get("all") or (post.get("media") or {}).get("videos") or []
    videos = [m for m in media if m.get("type") == "video" and m.get("duration")]
    if not videos:
        return None
    handle = post["author"]["screen_name"]
    text = str(post.get("text") or "")
    first_line = next((line.strip() for line in text.splitlines() if line.strip()), "")
    duration = round(float(videos[0]["duration"]))
    return XVideo(
        id=str(post["id"]),
        url=f"https://x.com/{handle}/status/{post['id']}",
        title=first_line[:200] or f"Post by @{handle}",
        channel=str(post["author"].get("name") or handle),
        channel_id=handle,
        channel_url=f"https://x.com/{handle}",
        published_at=posted_at(post).strftime("%Y-%m-%dT%H:%M:%SZ"),
        duration_s=duration,
        views=post.get("views"),
        description=text[:5000],
        flags=flag(text, "", keywords, duration),
        thumbnail=videos[0].get("thumbnail_url"),
        height=videos[0].get("height"),
        video_count=len(videos),
    )


def account_posts(
    handle: str, since: date, fetch: Fetch = fetch_json, pause: float = 1.0
) -> list[dict[str, Any]]:
    """Every post with media since the cutoff, newest first."""
    out: dict[str, dict[str, Any]] = {}
    cursor: str | None = None
    for _ in range(MAX_PAGES):
        query = f"?cursor={urllib.parse.quote(cursor, safe='')}" if cursor else ""
        page = fetch(f"{API}/2/profile/{handle}/media{query}")
        posts = page.get("results") or []
        for p in posts:
            # The listing can include reposts; keep the account's own posts.
            own = p["author"]["screen_name"].lower() == handle.lower()
            if own and posted_at(p).date() >= since:
                out[str(p["id"])] = p
        cursor = (page.get("cursor") or {}).get("bottom")
        if not posts or not cursor or posted_at(posts[-1]).date() < since:
            break
        time.sleep(pause)
    return list(out.values())


def load_accounts(path: Path) -> list[str]:
    """Handles from a list such as config/screen-x-accounts.yml (`accounts: [{name, handle}]`)."""
    data = yaml.safe_load(path.read_text(encoding="utf-8"))
    entries = data.get("accounts") if isinstance(data, dict) else None
    if not isinstance(entries, list) or not entries:
        raise ValueError(f"{path}: expected a non-empty `accounts:` list")
    handles: list[str] = []
    for i, e in enumerate(entries):
        handle = str(e.get("handle") or "") if isinstance(e, dict) else ""
        if not re.fullmatch(r"\w{1,15}", handle):
            raise ValueError(f"{path}: accounts[{i}] needs a `handle` (without the @)")
        if handle.lower() in (h.lower() for h in handles):
            raise ValueError(f"{path}: {handle} is listed twice")
        handles.append(handle)
    return handles


def main(argv: Iterable[str] | None = None, fetch: Fetch = fetch_json) -> int:
    p = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    p.add_argument("targets", nargs="*", help="post URLs (x.com, fixupx.com, ...) or @handles")
    p.add_argument("--accounts-file", type=Path, help="e.g. ../config/screen-x-accounts.yml")
    p.add_argument("--since", type=date.fromisoformat, default=RELEASE)
    p.add_argument("--out", type=Path, required=True, help="output folder for dump.json")
    args = p.parse_args(list(argv) if argv is not None else None)

    accounts = load_accounts(args.accounts_file) if args.accounts_file else []
    post_refs: list[tuple[str, str]] = []
    for t in args.targets:
        if m := POST.match(t):
            post_refs.append((m.group(1), m.group(2)))
        elif m := ACCOUNT.match(t):
            accounts.append(m.group(1))
        else:
            p.error(f"not an X post or account: {t}")
    if not accounts and not post_refs:
        p.error("give post URLs, @handles or --accounts-file")

    failed = 0
    posts: dict[str, dict[str, Any]] = {}
    for handle, post_id in post_refs:
        try:
            post = fetch(f"{API}/{handle}/status/{post_id}").get("tweet")
        except (OSError, ValueError) as exc:
            post = None
            print(f"  {handle}/{post_id}: {exc}", file=sys.stderr)
        if post:
            posts[str(post["id"])] = post
        else:
            failed += 1
            print(f"  {handle}/{post_id}: not available", file=sys.stderr)
    for handle in accounts:
        try:
            found = account_posts(handle, args.since, fetch)
        except (OSError, ValueError) as exc:
            failed += 1
            print(f"  @{handle}: {exc}", file=sys.stderr)
            continue
        print(f"@{handle}: {len(found)} posts with media since {args.since}", file=sys.stderr)
        posts |= {str(f["id"]): f for f in found}

    keywords = load_keywords()
    by_account: dict[str, list[dict[str, Any]]] = {}
    for post in posts.values():
        if v := to_video(post, keywords):
            by_account.setdefault(v.channel, []).append(asdict(v))
    for videos in by_account.values():
        videos.sort(key=lambda v: str(v["published_at"]), reverse=True)
    args.out.mkdir(parents=True, exist_ok=True)
    (args.out / "dump.json").write_text(
        json.dumps(by_account, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    total = sum(len(v) for v in by_account.values())
    print(f"wrote {args.out / 'dump.json'} ({total} videos, {failed} failed)", file=sys.stderr)
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
