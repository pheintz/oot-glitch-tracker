"""The dump tool's pure parts. The listing itself needs the network, so it isn't tested in CI."""

from __future__ import annotations

from datetime import date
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


# A channel's RSS feed, trimmed from a real one (two entries). Note the feed-level yt:channelId
# without its "UC" prefix, as YouTube sends it.
FEED = """<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015"
      xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
 <yt:channelId>AAAAAAAAAAAAAAAAAAAAAA</yt:channelId>
 <title>Some Runner</title>
 <published>2013-07-05T15:11:45+00:00</published>
 <entry>
  <yt:videoId>BBBBBBBBBBB</yt:videoId>
  <yt:channelId>UCAAAAAAAAAAAAAAAAAAAAAA</yt:channelId>
  <title>OOT26: Older trick</title>
  <published>2026-12-19T03:21:43+00:00</published>
  <media:group><media:description></media:description></media:group>
 </entry>
 <entry>
  <yt:videoId>CCCCCCCCCCC</yt:videoId>
  <yt:channelId>UCAAAAAAAAAAAAAAAAAAAAAA</yt:channelId>
  <title>OOT26: Newer trick</title>
  <published>2026-12-20T06:40:11+00:00</published>
  <media:group><media:description>Setup in the description</media:description></media:group>
 </entry>
</feed>"""


def test_parse_feed() -> None:
    entries = cd.parse_feed(FEED)
    assert [e["id"] for e in entries] == ["CCCCCCCCCCC", "BBBBBBBBBBB"]  # newest first
    assert entries[0] == {
        "id": "CCCCCCCCCCC",
        "title": "OOT26: Newer trick",
        "description": "Setup in the description",
        "published": "2026-12-20T06:40:11Z",
        "channel": "Some Runner",
        "channel_id": "UCAAAAAAAAAAAAAAAAAAAAAA",
    }
    assert entries[1]["description"] == ""


def _entries(n: int, start_day: int = 30) -> list[dict[str, object]]:
    """n feed entries, newest first, one a day back from 2026-12-<start_day>."""
    return [
        {"id": f"v{i:02d}", "published": f"2026-12-{start_day - i:02d}T00:00:00Z"} for i in range(n)
    ]


def test_new_in_feed_stops_at_a_known_video() -> None:
    entries = _entries(cd.FEED_SIZE)
    fresh, complete = cd.new_in_feed(entries, {"v03"}, date(2026, 11, 5))
    assert complete
    assert [e["id"] for e in fresh] == [e["id"] for e in entries if e["id"] != "v03"]


def test_new_in_feed_wants_a_full_listing_when_all_are_new() -> None:
    fresh, complete = cd.new_in_feed(_entries(cd.FEED_SIZE), set(), date(2026, 11, 5))
    assert not complete
    assert len(fresh) == cd.FEED_SIZE


def test_new_in_feed_is_complete_for_small_channels_and_old_uploads() -> None:
    assert cd.new_in_feed(_entries(3), set(), date(2026, 11, 5))[1]
    # The feed reaches back past the cutoff: nothing newer can be missing. Old ones are dropped.
    fresh, complete = cd.new_in_feed(_entries(cd.FEED_SIZE), set(), date(2026, 12, 25))
    assert complete
    assert [e["id"] for e in fresh] == ["v00", "v01", "v02", "v03", "v04", "v05"]


@pytest.mark.parametrize(
    ("d", "tab"),
    [
        ({"media_type": "video", "live_status": "not_live"}, "videos"),
        ({"media_type": "short", "live_status": "not_live"}, "shorts"),
        ({"media_type": "livestream"}, "streams"),
        ({"media_type": "video", "live_status": "was_live"}, "streams"),
        ({}, "videos"),
    ],
)
def test_tab_of(d: dict[str, str], tab: str) -> None:
    assert cd.tab_of(d) == tab


def test_known_ids_reads_every_earlier_dump(tmp_path: Path) -> None:
    (tmp_path / "2026-12-18").mkdir()
    (tmp_path / "2026-12-18" / "dump.json").write_text(
        '{"Runner": [{"id": "AAAAAAAAAAA"}], "Other": []}', encoding="utf-8"
    )
    (tmp_path / "2026-12-18-x").mkdir()
    (tmp_path / "2026-12-18-x" / "dump.json").write_text('[{"id": "123"}]', encoding="utf-8")
    (tmp_path / "2026-12-20").mkdir()
    (tmp_path / "2026-12-20" / "dump.json").write_text(
        '{"Runner": [{"id": "BBBBBBBBBBB"}]}', encoding="utf-8"
    )
    evidence = tmp_path / "evidence"
    evidence.mkdir()
    (evidence / "ev_1.yml").write_text(
        "id: ev_1\nkind: youtube\nurl: https://www.youtube.com/watch?v=DDDDDDDDDDD\n",
        encoding="utf-8",
    )
    (evidence / "ev_2.yml").write_text(
        "id: ev_2\nkind: x\nurl: https://x.com/someone/status/456\n", encoding="utf-8"
    )
    known = cd.known_ids(tmp_path, evidence_dir=evidence)
    assert known == {"AAAAAAAAAAA", "123", "BBBBBBBBBBB", "DDDDDDDDDDD"}
    # The folder being written is left out, so a re-run finds the same new videos again.
    assert cd.known_ids(tmp_path, skip=tmp_path / "2026-12-20", evidence_dir=evidence) == {
        "AAAAAAAAAAA",
        "123",
        "DDDDDDDDDDD",
    }
