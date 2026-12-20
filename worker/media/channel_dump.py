"""One-off "deep search" of YouTube channels, without an API key.

Lists every upload on each channel's Videos, Shorts and Live tabs (yt-dlp flat listing, with
approximate dates), keeps the ones since a cutoff (default: the remake's release, 2026-11-05),
fetches full details for those, and writes a dump plus a shortlist for the owner to review.
Nothing here publishes anything; scripts/publish-dump.ts does that for approved videos only.

    cd worker
    .venv/Scripts/python -m media.channel_dump @SomeRunner @Other --out ../dumps/2026-11-28
    .venv/Scripts/python -m media.channel_dump --channels-file ../config/screen-channels.yml \
        --out ../dumps/2026-12-05

Rescans: `--known ../dumps` dumps only uploads that no earlier dump in that folder has. Each
channel's RSS feed (one request, its 15 newest uploads) says what's new, and only those get full
details. A channel whose feed is all new (never scanned, or more than 15 uploads since the last
scan) or whose feed can't be read gets the full listing instead, still skipping known videos.

Metadata only: no video or audio is downloaded.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import time
import urllib.request
import xml.etree.ElementTree as ET
from collections.abc import Iterable
from dataclasses import asdict, dataclass, field
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

import yaml

REPO_ROOT = Path(__file__).resolve().parents[2]
RELEASE = date(2026, 11, 5)
TABS = ("videos", "shorts", "streams")
# Approximate dates ("3 weeks ago") can be off by days; keep a margin before the exact check.
APPROX_MARGIN = timedelta(days=10)
CHANNEL_ID = re.compile(r"^UC[0-9A-Za-z_-]{22}$")
YT_URL_ID = re.compile(
    r"^url: https://www\.youtube\.com/watch\?v=([0-9A-Za-z_-]{11})", re.MULTILINE
)
FEED_URL = "https://www.youtube.com/feeds/videos.xml?channel_id={}"
FEED_NS = {
    "atom": "http://www.w3.org/2005/Atom",
    "yt": "http://www.youtube.com/xml/schemas/2015",
    "media": "http://search.yahoo.com/mrss/",
}
# The feed lists this many of a channel's newest uploads (Videos, Shorts and Live together).
FEED_SIZE = 15
USER_AGENT = "Mozilla/5.0 (compatible; oot-glitch-tracker screening)"


class _QuietLogger:
    """Silence yt-dlp's own log lines ("no shorts tab" is logged as an ERROR); we report skips."""

    def debug(self, msg: str) -> None:
        pass

    def info(self, msg: str) -> None:
        pass

    def warning(self, msg: str) -> None:
        pass

    def error(self, msg: str) -> None:
        pass


@dataclass
class Video:
    id: str
    url: str
    title: str
    tab: str
    channel: str
    channel_id: str | None
    channel_url: str | None
    published_at: str | None  # exact, UTC, when details were fetched
    approx_date: str | None  # from the listing ("3 days ago")
    duration_s: int | None
    views: int | None
    description: str = ""
    flags: list[str] = field(default_factory=list)
    tags: list[str] = field(default_factory=list)
    categories: list[str] = field(default_factory=list)
    thumbnail: str | None = None


def channel_url(arg: str) -> str:
    """Accept @handle, a channel ID, or any channel URL; return the channel's base URL."""
    a = arg.strip().rstrip("/")
    if a.startswith("@"):
        return f"https://www.youtube.com/{a}"
    if CHANNEL_ID.match(a):
        return f"https://www.youtube.com/channel/{a}"
    m = re.match(
        r"^(?:https?://)?(?:www\.|m\.)?youtube\.com/(@[^/?#]+|channel/UC[0-9A-Za-z_-]{22}|c/[^/?#]+|user/[^/?#]+)",
        a,
    )
    if m:
        return f"https://www.youtube.com/{m.group(1)}"
    raise ValueError(f"not a YouTube channel: {arg!r}")


def load_keywords() -> dict[str, list[str]]:
    data = yaml.safe_load((REPO_ROOT / "config" / "keywords.yml").read_text(encoding="utf-8"))
    return {k: [str(x).lower() for x in v] for k, v in data.items() if isinstance(v, list)}


def load_channel_list(path: Path) -> list[str]:
    """Channel URLs from a list such as config/screen-channels.yml (`channels: [{name, url}]`)."""
    data = yaml.safe_load(path.read_text(encoding="utf-8"))
    entries = data.get("channels") if isinstance(data, dict) else None
    if not isinstance(entries, list) or not entries:
        raise ValueError(f"{path}: expected a non-empty `channels:` list")
    urls: list[str] = []
    for i, e in enumerate(entries):
        if not (isinstance(e, dict) and isinstance(e.get("name"), str) and e.get("url")):
            raise ValueError(f"{path}: channels[{i}] needs a `name` and a `url`")
        url = channel_url(str(e["url"]))  # anything that isn't a channel link raises here
        if url in urls:
            raise ValueError(f"{path}: {url} is listed twice")
        urls.append(url)
    return urls


# Speedrun VODs run long; trick demonstrations are short. A hint, not a rule.
LONG_SECONDS = 20 * 60
RUN_TITLE = re.compile(
    r"speedrun|any%|100%|\b(pb|wr)\b|\b\d:\d\d:\d\d\b|\brta\b|\brace\b|\bvod\b", re.IGNORECASE
)


def flag(
    title: str,
    description: str,
    keywords: dict[str, list[str]],
    duration_s: int | None = None,
    tags: Iterable[str] = (),
) -> list[str]:
    """Reviewer hints: remake/glitch/classic mentions, long or run-like uploads. Not decisions."""
    text = f"{title}\n{description}\n{' '.join(tags)}".lower()
    out = []
    if any(k in text for k in keywords.get("remake_markers", [])):
        out.append("remake")
    if any(k in text for k in keywords.get("glitch_terms", [])):
        out.append("glitch")
    if any(k in text for k in keywords.get("classic_markers", [])):
        out.append("classic")
    if duration_s and duration_s >= LONG_SECONDS:
        out.append("long")
    if RUN_TITLE.search(title):
        out.append("run")
    return out


def _date_from_ts(ts: Any) -> date | None:
    return datetime.fromtimestamp(float(ts), UTC).date() if isinstance(ts, (int, float)) else None


def _iso(ts: Any) -> str | None:
    if isinstance(ts, (int, float)):
        return datetime.fromtimestamp(float(ts), UTC).strftime("%Y-%m-%dT%H:%M:%SZ")
    return None


def list_channel(
    base: str, since: date, max_per_tab: int, tabs: Iterable[str] = TABS
) -> list[dict[str, Any]]:
    """Flat listing of each tab, newest first, with approximate dates. One request per page."""
    from yt_dlp import YoutubeDL  # lazy: only needed when actually dumping

    opts: dict[str, Any] = {
        "extract_flat": "in_playlist",
        "skip_download": True,
        "quiet": True,
        "no_warnings": True,
        "playlistend": max_per_tab,
        "sleep_interval_requests": 1,
        "extractor_args": {"youtubetab": {"approximate_date": [""]}},
        "logger": _QuietLogger(),
    }
    entries: list[dict[str, Any]] = []
    with YoutubeDL(opts) as ydl:
        for tab in tabs:
            try:
                info = ydl.extract_info(f"{base}/{tab}", download=False)
            except Exception as exc:  # a channel without Shorts or Live has no such tab
                print(f"  {tab}: skipped ({str(exc).splitlines()[0][:120]})", file=sys.stderr)
                continue
            for e in (info or {}).get("entries") or []:
                if not e or not e.get("id"):
                    continue
                approx = _date_from_ts(e.get("timestamp") or e.get("release_timestamp"))
                if approx is not None and approx < since - APPROX_MARGIN:
                    continue
                entries.append(
                    {
                        **e,
                        "_tab": tab,
                        "_approx": approx,
                        "_channel": info.get("channel") or info.get("uploader"),
                        "_channel_id": info.get("channel_id"),
                        "_channel_url": info.get("channel_url"),
                    }
                )
            print(f"  {tab}: {len(info.get('entries') or [])} listed", file=sys.stderr)
    return entries


def details(video_id: str) -> dict[str, Any] | None:
    """Full metadata for one video (exact upload time, full description). No download."""
    from yt_dlp import YoutubeDL

    opts = {
        "skip_download": True,
        "quiet": True,
        "no_warnings": True,
        "sleep_interval_requests": 1,
        "logger": _QuietLogger(),
    }
    try:
        with YoutubeDL(opts) as ydl:
            info = ydl.extract_info(f"https://www.youtube.com/watch?v={video_id}", download=False)
            return dict(info) if info else None
    except Exception as exc:
        print(f"  {video_id}: details failed ({str(exc).splitlines()[0][:120]})", file=sys.stderr)
        return None


def dump_channel(
    arg: str,
    since: date,
    max_per_tab: int,
    keywords: dict[str, list[str]],
    known: set[str] | None = None,
) -> list[Video]:
    """Full listing of every tab. Videos in `known` (from earlier dumps) are left out unfetched."""
    base = channel_url(arg)
    print(f"{arg} -> {base}", file=sys.stderr)
    videos: list[Video] = []
    seen: set[str] = set(known or ())
    finished_tabs: set[str] = set()
    for e in list_channel(base, since, max_per_tab):
        if e["id"] in seen or e["_tab"] in finished_tabs:
            continue
        seen.add(e["id"])
        d = details(e["id"]) or {}
        ts = d.get("timestamp") or d.get("release_timestamp")
        exact = _date_from_ts(ts)
        if exact is not None and exact < since:
            # Tabs list newest first: once an undated entry turns out older, the rest are too.
            if e["_approx"] is None:
                finished_tabs.add(e["_tab"])
            continue
        if exact is None and e["_approx"] is not None and e["_approx"] < since:
            continue
        videos.append(make_video(e, d, arg, keywords))
        time.sleep(0.5)
    videos.sort(key=lambda v: v.published_at or v.approx_date or "", reverse=True)
    return videos


def make_video(
    e: dict[str, Any], d: dict[str, Any], arg: str, keywords: dict[str, list[str]]
) -> Video:
    """A dump entry from a listing (or feed) entry `e` and the video's full details `d`."""
    ts = d.get("timestamp") or d.get("release_timestamp")
    title = str(d.get("title") or e.get("title") or "")
    description = str(d.get("description") or e.get("description") or "")
    tags = [str(t) for t in d.get("tags") or []]
    duration = int(d.get("duration") or e.get("duration") or 0) or None
    approx = e.get("_approx")
    return Video(
        id=e["id"],
        url=f"https://www.youtube.com/watch?v={e['id']}",
        title=title,
        tab=e["_tab"],
        channel=str(d.get("channel") or e.get("_channel") or arg),
        channel_id=d.get("channel_id") or e.get("_channel_id"),
        channel_url=d.get("channel_url") or e.get("_channel_url"),
        published_at=_iso(ts) or e.get("_published"),
        approx_date=approx.isoformat() if isinstance(approx, date) else None,
        duration_s=duration,
        views=d.get("view_count") or e.get("view_count"),
        description=description[:5000],
        flags=flag(title, description, keywords, duration, tags),
        tags=tags[:40],
        categories=[str(c) for c in d.get("categories") or []],
        thumbnail=d.get("thumbnail"),
    )


def tab_of(d: dict[str, Any]) -> str:
    """Which channel tab a video sits on, from its details (the feed doesn't say)."""
    if d.get("media_type") == "livestream" or d.get("live_status") in {
        "is_live",
        "was_live",
        "post_live",
        "is_upcoming",
    }:
        return "streams"
    return "shorts" if d.get("media_type") == "short" else "videos"


def known_ids(
    dumps_root: Path, skip: Path | None = None, evidence_dir: Path | None = None
) -> set[str]:
    """Every video ID in the dump.json files under dumps_root (one level down), except `skip`,
    plus every YouTube video already published (content/evidence; some came from links the owner
    sent rather than from a dump)."""
    ids: set[str] = set()
    evidence = REPO_ROOT / "content" / "evidence" if evidence_dir is None else evidence_dir
    for f in sorted(evidence.glob("*.yml")):
        m = YT_URL_ID.search(f.read_text(encoding="utf-8"))
        if m:
            ids.add(m.group(1))
    skip_dir = skip.resolve() if skip else None
    for f in sorted(dumps_root.glob("*/dump.json")):
        if skip_dir is not None and f.parent.resolve() == skip_dir:
            continue
        data = json.loads(f.read_text(encoding="utf-8"))
        groups = data.values() if isinstance(data, dict) else [data]
        for group in groups:
            for v in group if isinstance(group, list) else []:
                if isinstance(v, dict) and v.get("id"):
                    ids.add(str(v["id"]))
    return ids


def parse_feed(xml_text: str) -> list[dict[str, Any]]:
    """A channel's RSS feed → [{id, title, description, published, channel, channel_id}].

    Newest first.
    """
    root = ET.fromstring(xml_text)
    channel = root.findtext("atom:title", default="", namespaces=FEED_NS)
    out: list[dict[str, Any]] = []
    for entry in root.findall("atom:entry", FEED_NS):
        vid = entry.findtext("yt:videoId", default="", namespaces=FEED_NS)
        if not vid:
            continue
        published = entry.findtext("atom:published", default="", namespaces=FEED_NS)
        try:
            when = datetime.fromisoformat(published).astimezone(UTC)
        except ValueError:
            when = None
        out.append(
            {
                "id": vid,
                "title": entry.findtext("atom:title", default="", namespaces=FEED_NS),
                "description": entry.findtext(
                    "media:group/media:description", default="", namespaces=FEED_NS
                ),
                "published": when.strftime("%Y-%m-%dT%H:%M:%SZ") if when else None,
                "channel": channel,
                # Per entry: the feed-level yt:channelId leaves out the "UC" prefix.
                "channel_id": entry.findtext("yt:channelId", default="", namespaces=FEED_NS)
                or None,
            }
        )
    out.sort(key=lambda x: x["published"] or "", reverse=True)
    return out


def new_in_feed(
    entries: list[dict[str, Any]], known: set[str], since: date
) -> tuple[list[dict[str, Any]], bool]:
    """The feed entries to dump, and whether the feed covers everything new.

    It covers it when the feed reaches back to a video an earlier dump has, or past `since`, or
    when the channel has fewer uploads than the feed holds. Otherwise there may be new uploads
    older than the feed's oldest, and the caller does a full listing.
    """
    fresh = [
        e
        for e in entries
        if e["id"] not in known
        and not (e["published"] and date.fromisoformat(e["published"][:10]) < since)
    ]
    complete = (
        len(entries) < FEED_SIZE
        or any(e["id"] in known for e in entries)
        or any(e["published"] and date.fromisoformat(e["published"][:10]) < since for e in entries)
    )
    return fresh, complete


def _get(url: str) -> str | None:
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(req, timeout=30) as res:
            return str(res.read().decode("utf-8", "replace"))
    except Exception as exc:
        print(f"  {url}: {str(exc)[:120]}", file=sys.stderr)
        return None


def resolve_channel_id(base: str) -> str | None:
    """UC… ID for a channel base URL; @handles need one request for the channel page."""
    m = re.search(r"/channel/(UC[0-9A-Za-z_-]{22})$", base)
    if m:
        return m.group(1)
    page = _get(base)
    m = re.search(
        r'<link rel="canonical" href="https://www\.youtube\.com/channel/(UC[0-9A-Za-z_-]{22})"',
        page or "",
    ) or re.search(r'"externalId":"(UC[0-9A-Za-z_-]{22})"', page or "")
    return m.group(1) if m else None


def dump_channel_new(
    arg: str, since: date, max_per_tab: int, keywords: dict[str, list[str]], known: set[str]
) -> list[Video]:
    """Only uploads not in `known`: from the feed, or a full listing when the feed can't tell."""
    base = channel_url(arg)
    cid = resolve_channel_id(base)
    xml_text = _get(FEED_URL.format(cid)) if cid else None
    try:
        entries = parse_feed(xml_text) if xml_text else None
    except ET.ParseError:
        entries = None
    fresh, complete = new_in_feed(entries, known, since) if entries is not None else ([], False)
    if not complete:
        why = "no feed" if entries is None else f"all {len(entries)} feed uploads are new"
        print(f"{arg}: {why}, full listing", file=sys.stderr)
        return dump_channel(arg, since, max_per_tab, keywords, known)
    print(f"{arg}: feed has {len(entries or [])}, {len(fresh)} new", file=sys.stderr)
    videos: list[Video] = []
    for f in fresh:
        d = details(f["id"]) or {}
        exact = _date_from_ts(d.get("timestamp") or d.get("release_timestamp"))
        if exact is not None and exact < since:
            continue
        e = {
            "id": f["id"],
            "title": f["title"],
            "description": f["description"],
            "_tab": tab_of(d),
            "_published": f["published"],
            "_channel": f["channel"],
            "_channel_id": f["channel_id"],
            "_channel_url": f"https://www.youtube.com/channel/{f['channel_id']}"
            if f["channel_id"]
            else None,
        }
        videos.append(make_video(e, d, arg, keywords))
        time.sleep(0.5)
    return videos


def shortlist_md(by_channel: dict[str, list[Video]], since: date) -> str:
    lines = [
        f"# Channel dump: uploads since {since.isoformat()}",
        "",
        "Flags are keyword hints only (`remake`, `glitch`, `classic`). Tick the videos to publish",
        "to Latest, or just list their numbers in chat.",
        "",
    ]
    n = 0
    for channel, videos in by_channel.items():
        lines += [
            f"## {channel} ({len(videos)} uploads)",
            "",
            "| # | Date | Title | Length | Flags |",
            "|---|---|---|---|---|",
        ]
        for v in videos:
            n += 1
            length = f"{v.duration_s // 60}:{v.duration_s % 60:02d}" if v.duration_s else ""
            title = v.title.replace("|", "\\|")
            when = (
                v.published_at[:10]
                if v.published_at
                else f"~{v.approx_date}"
                if v.approx_date
                else ""
            )
            tab = "" if v.tab == "videos" else f" ({v.tab[:-1] if v.tab.endswith('s') else v.tab})"
            lines.append(
                f"| {n} | {when} | [{title}]({v.url}){tab} | {length} | {', '.join(v.flags)} |"
            )
        lines.append("")
    return "\n".join(lines)


def main(argv: Iterable[str] | None = None) -> int:
    p = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    p.add_argument("channels", nargs="*", help="@handle, channel ID or channel URL")
    p.add_argument(
        "--channels-file",
        type=Path,
        help="a channel list such as ../config/screen-channels.yml (scanned first)",
    )
    p.add_argument(
        "--since",
        type=date.fromisoformat,
        default=RELEASE,
        help="earliest upload date (default: remake release)",
    )
    p.add_argument(
        "--max-per-tab", type=int, default=400, help="listing cap per tab (newest first)"
    )
    p.add_argument(
        "--out", type=Path, required=True, help="output folder for dump.json and shortlist.md"
    )
    p.add_argument(
        "--known",
        type=Path,
        help="dumps folder (e.g. ../dumps): leave out videos any earlier dump has, and read each "
        "channel's RSS feed first",
    )
    args = p.parse_args(list(argv) if argv is not None else None)

    channels = load_channel_list(args.channels_file) if args.channels_file else []
    for ch in args.channels:
        if channel_url(ch) not in channels:
            channels.append(channel_url(ch))
    if not channels:
        p.error("give channels, --channels-file, or both")

    keywords = load_keywords()
    known = known_ids(args.known, skip=args.out) if args.known else None
    if known is not None:
        print(f"{len(known)} videos known from earlier dumps in {args.known}", file=sys.stderr)
    by_channel: dict[str, list[Video]] = {}
    for ch in channels:
        videos = (
            dump_channel_new(ch, args.since, args.max_per_tab, keywords, known)
            if known is not None
            else dump_channel(ch, args.since, args.max_per_tab, keywords)
        )
        by_channel[videos[0].channel if videos else ch] = videos
        print(
            f"  kept {len(videos)} {'new ' if known is not None else ''}uploads since {args.since}",
            file=sys.stderr,
        )

    args.out.mkdir(parents=True, exist_ok=True)
    (args.out / "dump.json").write_text(
        json.dumps(
            {k: [asdict(v) for v in vs] for k, vs in by_channel.items()},
            indent=2,
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    (args.out / "shortlist.md").write_text(shortlist_md(by_channel, args.since), encoding="utf-8")
    total = sum(len(v) for v in by_channel.values())
    print(
        f"wrote {args.out / 'shortlist.md'} ({total} uploads from {len(by_channel)} channels)",
        file=sys.stderr,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
