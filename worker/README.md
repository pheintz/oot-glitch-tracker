# worker/: always-on Python worker (Phases 3–4)

Runs on the owner's PC (Docker Compose) or a fallback VM. It only makes outbound calls; it pulls
jobs from the Worker's job API.

| Package | Phase | Purpose |
|---|---|---|
| `shared/` | 0 | Schema validation against `../schema/` (the same files as the TS side); job client + heartbeat later |
| `media/` | 3 | yt-dlp captions/audio, faster-whisper |
| `extract/` | 3 | LLM extraction validated against `extraction.schema.json`, with repair and cloud fallback |
| `bot/` | 4 | discord.py gateway bot, allow-listed channels only |
| `ingest/` | 4 | Bluesky Jetstream listener |

## Dev setup

Requires Python ≥ 3.12 (CI and the Docker image use 3.12).

```bash
cd worker
python -m venv .venv
.venv/Scripts/python -m pip install -e ".[dev]"   # macOS/Linux: .venv/bin/python
.venv/Scripts/python -m pytest
.venv/Scripts/ruff check . ../config
.venv/Scripts/mypy
```

Secret names are in [.env.example](.env.example). Copy it to `.env`, which is gitignored.
Provider limits are in [`../config/limits.py`](../config/limits.py).
