"""The X dump tool, with a fake in place of FxTwitter's API (no network)."""

from __future__ import annotations

import json
from datetime import date
from pathlib import Path
from typing import Any

import pytest

from media.x_dump import account_posts, load_accounts, main, to_video


def post(
    post_id: str, created: str, *, kind: str = "video", handle: str = "runner"
) -> dict[str, Any]:
    return {
        "id": post_id,
        "text": "時オカリメイクのバグ技\nsecond line",
        "created_at": created,
        "views": 10,
        "author": {"name": "Runner", "screen_name": handle},
        "media": {
            "all": [
                {
                    "type": kind,
                    "duration": 29.8 if kind == "video" else 0,
                    "height": 720,
                    "thumbnail_url": "https://pbs.twimg.com/thumb.jpg",
                }
            ]
        },
    }


NOV_20 = "Fri Nov 20 11:22:00 +0000 2026"
NOV_10 = "Tue Nov 10 11:22:00 +0000 2026"
OCT_01 = "Thu Oct 01 11:22:00 +0000 2026"


def test_to_video() -> None:
    v = to_video(post("101", NOV_20), {})
    assert v is not None
    assert (v.id, v.platform, v.url) == ("101", "x", "https://x.com/runner/status/101")
    assert v.title == "時オカリメイクのバグ技"
    assert (v.published_at, v.duration_s) == ("2026-11-20T11:22:00Z", 30)


def test_gifs_are_not_videos() -> None:
    assert to_video(post("102", NOV_20, kind="gif"), {}) is None


def test_account_posts_pages_until_the_cutoff() -> None:
    pages = [
        {
            "results": [post("3", NOV_20), post("9", NOV_20, handle="other")],
            "cursor": {"bottom": "a b"},
        },
        {"results": [post("2", NOV_10), post("1", OCT_01)], "cursor": {"bottom": "c"}},
    ]
    urls: list[str] = []

    def fetch(url: str) -> dict[str, Any]:
        urls.append(url)
        return pages[len(urls) - 1]

    posts = account_posts("runner", date(2026, 11, 5), fetch, pause=0)
    assert [p["id"] for p in posts] == ["3", "2"]  # no reposts, nothing older than the cutoff
    assert len(urls) == 2
    assert urls[1].endswith("?cursor=a%20b")


def test_main_writes_a_dump_and_reports_failures(tmp_path: Path) -> None:
    def fetch(url: str) -> dict[str, Any]:
        return {"tweet": post("101", NOV_20)} if url.endswith("/101") else {"code": 404}

    urls = ["https://fixupx.com/runner/status/101", "https://x.com/runner/status/404"]
    assert main([*urls, "--out", str(tmp_path)], fetch) == 1
    dump = json.loads((tmp_path / "dump.json").read_text(encoding="utf-8"))
    assert [v["id"] for v in dump["Runner"]] == ["101"]


def test_load_accounts(tmp_path: Path) -> None:
    f = tmp_path / "a.yml"
    f.write_text("accounts:\n  - {name: A, handle: one}\n  - {name: B, handle: two}\n", "utf-8")
    assert load_accounts(f) == ["one", "two"]
    f.write_text("accounts:\n  - {name: A, handle: one}\n  - {name: B, handle: ONE}\n", "utf-8")
    with pytest.raises(ValueError, match="listed twice"):
        load_accounts(f)
