"""Run the shared fixtures in schema/fixtures/ through Python jsonschema.

tests/schemas.test.ts runs the same files through ajv. Keeping both green keeps the Worker,
the Python worker and the site on one definition (docs/design.md, "Data model").
"""

from __future__ import annotations

from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest

from shared.schemas import SCHEMA_DIR, error_keywords, load_file, load_yaml, schema_names, validator

FIXTURES = SCHEMA_DIR / "fixtures"


def _cases(kind: str) -> Iterator[Any]:
    for schema_dir in sorted(p for p in FIXTURES.iterdir() if p.is_dir()):
        for path in sorted((schema_dir / kind).glob("*")):
            if path.suffix in {".yml", ".json"}:
                yield pytest.param(schema_dir.name, path, id=f"{schema_dir.name}/{path.name}")


def test_every_schema_compiles() -> None:
    for name in schema_names():
        validator(name).check_schema(validator(name).schema)


def test_every_fixture_dir_has_a_schema() -> None:
    names = set(schema_names())
    for schema_dir in FIXTURES.iterdir():
        assert schema_dir.name in names


@pytest.mark.parametrize(("schema", "path"), list(_cases("valid")))
def test_valid_fixture(schema: str, path: Path) -> None:
    errors = list(validator(schema).iter_errors(load_file(path)))
    assert errors == [], [e.message for e in errors]


@pytest.mark.parametrize(("schema", "path"), list(_cases("invalid")))
def test_invalid_fixture(schema: str, path: Path) -> None:
    expected = path.stem.split("--")[0]
    errors = list(validator(schema).iter_errors(load_file(path)))
    assert errors, "fixture should be invalid"
    assert expected in error_keywords(errors)


def test_yaml_dates_stay_strings() -> None:
    data = load_yaml("tested: 2026-11-06\nfirst_seen: 2026-11-06T03:12:00Z\n")
    assert data == {"tested": "2026-11-06", "first_seen": "2026-11-06T03:12:00Z"}


def test_unquoted_two_part_version_is_a_number() -> None:
    # Why content/ quotes versions: the schema then rejects the float with a type error.
    assert load_yaml("version: 1.1") == {"version": 1.1}
