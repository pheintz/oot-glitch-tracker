"""Find the full YouTube upload of videos posted on X, so the site can play that instead.

YouTube usually has the sharper copy, so it's the standard player for a video posted in both
places. YouTube Shorts are never used: only a channel's Videos tab is searched, and a Short is
refused by ID as well.

    cd worker
    # 1. Compare a dump's X posts with their posters' own YouTube uploads (length and date):
    .venv/Scripts/python -m media.youtube_match ../dumps/<date>-x [--channel <handle>=<URL>]
    # 2. Check that the footage is the same (30-second Switch clips often match by length alone),
    #    then record the real matches:
    .venv/Scripts/python -m media.youtube_match ../dumps/<date>-x --use <post id>=<YouTube id> ...

Step 2 writes youtube_versions.json, which `npm run screen:build` applies by itself. Metadata only;
nothing is downloaded.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable, Iterable
from datetime import date, timedelta
from pathlib import Path
from typing import Any

from media.channel_dump import _iso, channel_url, details, list_channel

LENGTH_MARGIN_S = 2
DATE_MARGIN = timedelta(days=14)  # YouTube listings only give approximate dates

Json = dict[str, Any]


def normalized(name: str) -> str:
    """A name without case, spacing, punctuation or emoji, for comparing accounts."""
    return re.sub(r"[\W_]+", "", unicodedata.normalize("NFKC", name)).casefold()


def same_name(channel: str, handle: str, name: str) -> bool:
    """The channel is named like the X account, or starts with its handle ("Runner Ch.")."""
    title, short = normalized(channel), normalized(handle)
    return title in {short, normalized(name)} - {""} or (
        len(short) >= 5 and title.startswith(short)
    )


def find_channels(handle: str, name: str) -> list[str]:
    """The X account's likely YouTube channels, by name. Anything else needs --channel."""
    from yt_dlp import YoutubeDL  # lazy: only needed when actually searching

    opts = {"extract_flat": True, "skip_download": True, "quiet": True, "playlistend": 5}
    urls: list[str] = []
    for text in dict.fromkeys([handle, name]):
        query = urllib.parse.urlencode({"search_query": text, "sp": "EgIQAg=="})  # channels only
        with YoutubeDL(opts) as ydl:
            found = ydl.extract_info(f"https://www.youtube.com/results?{query}", download=False)
        for e in (found or {}).get("entries") or []:
            title = str(e.get("channel") or e.get("title") or "")
            if same_name(title, handle, name) and e.get("url") and e["url"] not in urls:
                urls.append(str(e["url"]))
    return urls


def is_match(post: Json, upload: Json) -> bool:
    """Same length and posted around the same time. The footage still has to be compared."""
    if not post.get("duration_s") or not upload.get("duration"):
        return False
    if abs(float(upload["duration"]) - float(post["duration_s"])) > LENGTH_MARGIN_S:
        return False
    posted = date.fromisoformat(str(post["published_at"])[:10])
    approx = upload.get("_approx")
    return approx is None or abs(approx - posted) <= DATE_MARGIN


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args: Any, **kwargs: Any) -> None:
        return None


def is_short(video_id: str) -> bool:
    """YouTube serves /shorts/<id> for a Short and redirects to /watch for any other video."""
    req = urllib.request.Request(
        f"https://www.youtube.com/shorts/{video_id}",
        method="HEAD",
        headers={"User-Agent": "Mozilla/5.0 (metadata reader)"},
    )
    try:
        with urllib.request.build_opener(_NoRedirect).open(req, timeout=30) as res:
            return bool(res.status == 200)
    except urllib.error.HTTPError as exc:
        if exc.code in (301, 302, 303, 307, 308):
            return False
        raise


def version(
    video_id: str,
    fetch: Callable[[str], Json | None] = details,
    short: Callable[[str], bool] = is_short,
) -> Json:
    """The screening entry for a YouTube upload."""
    if short(video_id):
        raise ValueError(f"{video_id} is a YouTube Short; keep the X post")
    d = fetch(video_id)
    if not d:
        raise ValueError(f"{video_id} isn't available on YouTube")
    return {
        "id": video_id,
        "platform": "youtube",
        "url": f"https://www.youtube.com/watch?v={video_id}",
        "title": str(d.get("title") or ""),
        "tab": "videos",
        "channel": str(d.get("channel") or d.get("uploader") or ""),
        "channel_id": d.get("channel_id"),
        "channel_url": d.get("channel_url"),
        "published_at": _iso(d.get("timestamp") or d.get("release_timestamp")),
        "approx_date": None,
        "duration_s": int(d.get("duration") or 0) or None,
        "description": str(d.get("description") or "")[:5000],
        "flags": [],
    }


def x_posts(dump: dict[str, list[Json]]) -> dict[str, Json]:
    return {v["id"]: v for vs in dump.values() for v in vs if v.get("platform") == "x"}


def main(argv: Iterable[str] | None = None) -> int:
    p = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    p.add_argument("dump", type=Path, help="dump folder with an x_dump.py dump.json")
    p.add_argument("--channel", action="append", default=[], metavar="HANDLE=URL")
    p.add_argument("--use", nargs="+", default=[], metavar="POST=VIDEO")
    args = p.parse_args(list(argv) if argv is not None else None)
    posts = x_posts(json.loads((args.dump / "dump.json").read_text(encoding="utf-8")))

    if args.use:
        out = args.dump / "youtube_versions.json"
        versions: dict[str, Json] = (
            json.loads(out.read_text(encoding="utf-8")) if out.exists() else {}
        )
        for pair in args.use:
            post_id, _, video_id = pair.partition("=")
            if post_id not in posts or not re.fullmatch(r"[\w-]{11}", video_id):
                p.error(f"--use {pair}: expected <post id in this dump>=<YouTube video id>")
            versions[post_id] = version(video_id)
            print(f"  {posts[post_id]['url']} → {versions[post_id]['title']}", file=sys.stderr)
        out.write_text(json.dumps(versions, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"wrote {out} ({len(versions)} YouTube versions)", file=sys.stderr)
        return 0

    given: dict[str, list[str]] = {}
    for pair in args.channel:
        handle, _, url = pair.partition("=")
        given.setdefault(handle.lower(), []).append(channel_url(url))
    by_handle: dict[str, list[Json]] = {}
    for v in posts.values():
        by_handle.setdefault(v["channel_id"], []).append(v)
    matches: list[Json] = []
    for handle, own in by_handle.items():
        channels = given.get(handle.lower()) or find_channels(handle, own[0]["channel"])
        print(
            f"@{handle}: {', '.join(channels) or 'no channel with that name; try --channel'}",
            file=sys.stderr,
        )
        since = date.fromisoformat(min(v["published_at"] for v in own)[:10]) - DATE_MARGIN
        for channel in channels:
            for u in list_channel(channel, since, 200, tabs=("videos",)):
                for v in own:
                    if not is_match(v, u):
                        continue
                    matches.append(
                        {
                            "post": v["id"],
                            "post_url": v["url"],
                            "post_text": v["description"][:120],
                            "youtube": u["id"],
                            "youtube_title": u.get("title"),
                            "channel": channel,
                        }
                    )
                    print(f"  {v['url']} ~ {u['id']} {u.get('title')}", file=sys.stderr)
    path = args.dump / "youtube_matches.json"
    path.write_text(json.dumps(matches, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"wrote {path} ({len(matches)} possible matches; compare the footage)", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
