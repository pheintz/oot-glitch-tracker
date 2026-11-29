"""Add YouTube metadata (title, channel, length, upload time) to a list of referenced videos.

Input: a JSON list of objects with at least {"kind": "youtube", "id": "<11 chars>"}, e.g. videos
found on community trick pages. Output: the same objects plus a "youtube" block per video.

    cd worker
    .venv/Scripts/python -m media.enrich_videos refs.json --out refs.enriched.json

Metadata only: nothing is downloaded.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from collections.abc import Iterable
from pathlib import Path
from typing import Any

from media.channel_dump import _iso, details


def enrich(refs: list[dict[str, Any]]) -> list[dict[str, Any]]:
    cache: dict[str, dict[str, Any] | None] = {}
    for i, ref in enumerate(refs, 1):
        if ref.get("kind") != "youtube":
            continue
        vid = str(ref["id"])
        if vid not in cache:
            d = details(vid)
            cache[vid] = (
                {
                    "title": d.get("title"),
                    "channel": d.get("channel") or d.get("uploader"),
                    "channel_id": d.get("channel_id"),
                    "channel_url": d.get("channel_url"),
                    "published_at": _iso(d.get("timestamp") or d.get("release_timestamp")),
                    "duration_s": d.get("duration"),
                    "description": str(d.get("description") or "")[:2000],
                    "tags": [str(t) for t in d.get("tags") or []][:40],
                    "availability": d.get("availability"),
                }
                if d
                else None
            )
            print(
                f"  [{i}/{len(refs)}] {vid}: {(cache[vid] or {}).get('title', 'unavailable')}",
                file=sys.stderr,
            )
            time.sleep(0.5)
        ref["youtube"] = cache[vid]
    return refs


def main(argv: Iterable[str] | None = None) -> int:
    p = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    p.add_argument("refs", type=Path)
    p.add_argument("--out", type=Path, required=True)
    args = p.parse_args(list(argv) if argv is not None else None)
    refs = json.loads(args.refs.read_text(encoding="utf-8"))
    args.out.write_text(json.dumps(enrich(refs), indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"wrote {args.out}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
