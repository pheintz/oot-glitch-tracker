from __future__ import annotations

import math
import re

import pytest

from config.limits import LIMITS, Limit

ALL = [
    (f"{group}.{name}", limit) for group, items in LIMITS.items() for name, limit in items.items()
]


@pytest.mark.parametrize(("name", "limit"), ALL, ids=[n for n, _ in ALL])
def test_limit_is_sourced(name: str, limit: Limit) -> None:
    assert limit.source.startswith("https://")
    assert re.fullmatch(r"\d{4}-\d{2}-\d{2}", limit.verified)
    if limit.value is None:
        assert limit.note, f"{name}: unpublished limits must say what to do instead"
    else:
        assert math.isfinite(limit.value)
        assert limit.value >= 0
