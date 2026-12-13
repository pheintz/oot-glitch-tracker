"""Matching X posts to YouTube uploads, with fakes in place of YouTube (no network)."""

from __future__ import annotations

from datetime import date
from typing import Any

import pytest

from media.youtube_match import is_match, normalized, same_name, version

POST = {"duration_s": 49, "published_at": "2026-11-12T10:00:00Z"}


def test_normalized_ignores_case_spacing_and_symbols() -> None:
    assert normalized("Gaming Reinvented") == normalized("gaming_reinvented!")
    assert normalized("ネクロス-🦕") == normalized("ネクロス")


def test_same_name() -> None:
    assert same_name("Runner Ch. つかさ", "runner", "Display Name")
    assert same_name("Display name", "runner", "Display Name")
    assert not same_name("Maximum", "max", "MA-X")
    assert not same_name("Someone Else", "runner", "")


@pytest.mark.parametrize(
    ("duration", "approx", "expected"),
    [
        (50, date(2026, 11, 13), True),
        (50, None, True),
        (55, date(2026, 11, 13), False),
        (50, date(2026, 12, 12), False),
        (None, date(2026, 11, 13), False),
    ],
)
def test_is_match(duration: int | None, approx: date | None, expected: bool) -> None:
    assert is_match(POST, {"duration": duration, "_approx": approx}) is expected


def fetch(video_id: str) -> dict[str, Any] | None:
    if video_id == "gone4567890":
        return None
    return {"title": "Trick", "channel": "Runner", "timestamp": 1794477600, "duration": 49}


def test_version_is_a_screening_entry() -> None:
    v = version("AAAAAAAAAAA", fetch, lambda _: False)
    assert (v["platform"], v["url"]) == ("youtube", "https://www.youtube.com/watch?v=AAAAAAAAAAA")
    assert (v["title"], v["duration_s"]) == ("Trick", 49)


def test_version_refuses_shorts_and_missing_videos() -> None:
    with pytest.raises(ValueError, match="Short"):
        version("AAAAAAAAAAA", fetch, lambda _: True)
    with pytest.raises(ValueError, match="available"):
        version("gone4567890", fetch, lambda _: False)
