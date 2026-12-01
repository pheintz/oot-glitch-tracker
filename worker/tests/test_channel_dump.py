"""The dump tool's pure parts. The listing itself needs the network, so it isn't tested in CI."""

from __future__ import annotations

from pathlib import Path

import pytest

import media.channel_dump as cd
from media.channel_dump import (
    REPO_ROOT,
    Video,
    channel_url,
    flag,
    load_channel_list,
    load_keywords,
    shortlist_md,
)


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


def test_the_owners_channel_list_loads() -> None:
    urls = load_channel_list(REPO_ROOT / "config" / "screen-channels.yml")
    assert len(urls) >= 18
    assert len(set(urls)) == len(urls)
    assert all(u.startswith("https://www.youtube.com/") for u in urls)


@pytest.mark.parametrize(
    ("body", "error"),
    [
        ("channels: []\n", "non-empty"),
        ("channels:\n  - url: https://www.youtube.com/@a\n", "needs a `name`"),
        ("channels:\n  - name: A\n", "needs a `name`"),
        (
            "channels:\n  - {name: A, url: '@a'}\n  - {name: B, url: 'https://youtube.com/@a/videos'}\n",
            "listed twice",
        ),
        (
            "channels:\n  - {name: A, url: 'https://www.youtube.com/watch?v=AAAAAAAAAAA'}\n",
            "not a YouTube channel",
        ),
    ],
)
def test_channel_list_rejects_bad_entries(tmp_path: Path, body: str, error: str) -> None:
    f = tmp_path / "channels.yml"
    f.write_text(body, encoding="utf-8")
    with pytest.raises(ValueError, match=error):
        load_channel_list(f)


def test_main_scans_the_list_then_extra_channels_once(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    f = tmp_path / "channels.yml"
    f.write_text("channels:\n  - {name: A, url: '@a'}\n  - {name: B, url: '@b'}\n", "utf-8")
    scanned: list[str] = []

    def fake_dump(arg: str, *_: object) -> list[Video]:
        scanned.append(arg)
        return []

    monkeypatch.setattr(cd, "dump_channel", fake_dump)
    assert cd.main(["@c", "@a", "--channels-file", str(f), "--out", str(tmp_path / "out")]) == 0
    assert scanned == [
        "https://www.youtube.com/@a",
        "https://www.youtube.com/@b",
        "https://www.youtube.com/@c",
    ]
    assert (tmp_path / "out" / "dump.json").exists()


def test_main_needs_some_channel(tmp_path: Path) -> None:
    with pytest.raises(SystemExit):
        cd.main(["--out", str(tmp_path)])
