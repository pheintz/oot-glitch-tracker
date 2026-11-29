"""The dump tool's pure parts. The listing itself needs the network, so it isn't tested in CI."""

from __future__ import annotations

import pytest

from media.channel_dump import Video, channel_url, flag, load_keywords, shortlist_md


@pytest.mark.parametrize(
    ("arg", "url"),
    [
        ("@ZFG_Vods", "https://www.youtube.com/@ZFG_Vods"),
        ("https://www.youtube.com/@ZFG_Vods/videos", "https://www.youtube.com/@ZFG_Vods"),
        ("youtube.com/@someone?si=x", "https://www.youtube.com/@someone"),
        ("UCAAAAAAAAAAAAAAAAAAAAAA", "https://www.youtube.com/channel/UCAAAAAAAAAAAAAAAAAAAAAA"),
        (
            "https://m.youtube.com/channel/UCAAAAAAAAAAAAAAAAAAAAAA/shorts",
            "https://www.youtube.com/channel/UCAAAAAAAAAAAAAAAAAAAAAA",
        ),
    ],
)
def test_channel_url(arg: str, url: str) -> None:
    assert channel_url(arg) == url


def test_channel_url_rejects_other_links() -> None:
    with pytest.raises(ValueError):
        channel_url("https://www.youtube.com/watch?v=AAAAAAAAAAA")


def test_flags_are_hints() -> None:
    kw = load_keywords()
    assert flag("Ocarina of Time Remake wrong warp", "", kw) == ["remake", "glitch"]
    assert flag("N64 any% PB", "", kw) == ["classic", "run"]
    assert flag("vlog", "", kw) == []
    assert flag("Ocarina of Time Remake Speedrun in 1:51:57", "", kw, 7068) == [
        "remake",
        "long",
        "run",
    ]
    assert flag("ledge clip setup", "", kw, 45, ["oot remake"]) == ["remake", "glitch"]


def test_shortlist_numbers_videos_across_channels() -> None:
    v = Video(
        id="AAAAAAAAAAA",
        url="https://www.youtube.com/watch?v=AAAAAAAAAAA",
        title="Remake | clip",
        tab="shorts",
        channel="Runner",
        channel_id=None,
        channel_url=None,
        published_at="2026-11-20T10:00:00Z",
        approx_date=None,
        duration_s=75,
        views=10,
        flags=["remake"],
    )
    md = shortlist_md({"Runner": [v], "Other": [v]}, __import__("datetime").date(2026, 11, 5))
    row = (
        r"| 1 | 2026-11-20 | [Remake \| clip](https://www.youtube.com/watch?v=AAAAAAAAAAA)"
        " (short) | 1:15 | remake |"
    )
    assert row in md
    assert "| 2 | 2026-11-20 |" in md
