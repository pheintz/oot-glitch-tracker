"""Validate data against schema/*.schema.json, the same definitions the TypeScript side uses.

The always-on worker validates LLM extraction output (Phase 3) and job payloads with this.
"""

from __future__ import annotations

import json
from collections.abc import Iterable
from functools import cache
from pathlib import Path
from typing import Any

import yaml
from jsonschema import Draft202012Validator, FormatChecker
from jsonschema.exceptions import ValidationError
from referencing import Registry, Resource
from referencing.jsonschema import DRAFT202012

REPO_ROOT = Path(__file__).resolve().parents[2]
SCHEMA_DIR = REPO_ROOT / "schema"
SCHEMA_BASE = "https://remake.soh.tools/schema/"


@cache
def _registry() -> Registry[Any]:
    resources = []
    for path in sorted(SCHEMA_DIR.glob("*.schema.json")):
        contents = json.loads(path.read_text(encoding="utf-8"))
        expected = SCHEMA_BASE + path.name
        if contents.get("$id") != expected:
            raise ValueError(f"schema/{path.name}: $id must be {expected!r}")
        resources.append(
            (expected, Resource.from_contents(contents, default_specification=DRAFT202012))
        )
    return Registry().with_resources(resources)


def schema_names() -> list[str]:
    return sorted(p.name.removesuffix(".schema.json") for p in SCHEMA_DIR.glob("*.schema.json"))


@cache
def validator(name: str) -> Draft202012Validator:
    uri = f"{SCHEMA_BASE}{name}.schema.json"
    try:
        schema = _registry().contents(uri)
    except LookupError as exc:
        raise KeyError(f"unknown schema {name!r} (have: {', '.join(schema_names())})") from exc
    return Draft202012Validator(schema, registry=_registry(), format_checker=FormatChecker())


def error_keywords(errors: Iterable[ValidationError]) -> set[str]:
    """Every schema keyword that failed, including ones nested under anyOf/oneOf."""
    found: set[str] = set()
    for error in errors:
        found.add(str(error.validator))
        found |= error_keywords(error.context or [])
    return found


class _StringDatesLoader(yaml.SafeLoader):
    """SafeLoader that keeps dates and timestamps as strings, as YAML 1.2 and the schemas expect.

    PyYAML (YAML 1.1) would otherwise turn 2026-11-06 into a datetime.date.
    """


_StringDatesLoader.yaml_implicit_resolvers = {
    first: [(tag, rx) for tag, rx in resolvers if tag != "tag:yaml.org,2002:timestamp"]
    for first, resolvers in yaml.SafeLoader.yaml_implicit_resolvers.items()
}


def load_yaml(text: str) -> Any:
    return yaml.load(text, Loader=_StringDatesLoader)


def load_file(path: Path) -> Any:
    text = path.read_text(encoding="utf-8")
    return json.loads(text) if path.suffix == ".json" else load_yaml(text)
