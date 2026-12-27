# Observa

<!-- product-intro-video -->
<a href="https://github.com/awdemos/observa/releases/download/intro-video/awdemos-observa-intro.mp4"><img src="https://github.com/awdemos/observa/releases/download/intro-video/awdemos-observa-preview.gif" alt="Observa intro video preview (click for full video with sound)" width="100%"></a>

<p align="center"><a href="https://github.com/awdemos/observa/releases/download/intro-video/awdemos-observa-intro.mp4">Watch or download the intro video with sound (MP4)</a> | <a href="https://github.com/awdemos/observa/releases/download/intro-video/awdemos-observa-poster.jpg">Poster image</a></p>
<!-- /product-intro-video -->


Observa is a real-time system observability dashboard written in Rust. It samples system metrics, ingests logs, keeps history in SQLite, caches recent events in Redis when available, and streams live updates to a web UI. An OpenAI-compatible language model endpoint can be attached for a chat assistant.

> **Experimental, not production-ready.** Observa is an active work in progress. APIs, storage schemas, configuration options, and UI behavior may change without notice. It is meant for personal homelab monitoring, development, and experimentation rather than critical infrastructure.

![Observa dashboard](docs/screenshot.png)

## What it does

- **Live metrics**: CPU, memory, disks, networks, and top processes sampled from the host.
- **Log ingestor**: reads `journalctl` when it is available, or tails a fallback log file.
- **Persistent storage**: SQLite holds metric history, logs, and chat sessions.
- **Optional Redis cache**: speeds up recent metric and log lookups. The server keeps working if Redis is unreachable.
- **Server-Sent Events (SSE)**: `/events` pushes metric, log, and chat events to the browser, so the page updates without a refresh.
- **Chat assistant**: `POST /api/chat/ask` and `GET /api/chat/stream` talk to any OpenAI-compatible server. Recent metrics and logs are included in the prompt context.
- **Progressive UI**: server-rendered Tera templates (Tera is the Rust template engine used here) with HTMX, a small JavaScript library that swaps HTML fragments without a full page reload. Plain JavaScript adds live updates and a chart fallback.

## Prerequisites

- A Rust toolchain from [rustup.rs](https://rustup.rs).
- Nothing else. SQLite, Redis, and an LLM API key are all optional; the app runs with defaults.

## Quick start

```bash
# Build the whole workspace
cargo build --workspace

# Run the dashboard with defaults (no SQLite, no Redis, no LLM key)
cargo run -p observa-cli

# Open http://127.0.0.1:3000
```

## Configuration

`observa.toml` in the workspace root provides defaults. Every value can be overridden with an environment variable (`OBSERVA_*`) or a CLI flag.

```toml
bind_addr = "127.0.0.1:3000"
llm_api_base = "http://localhost:8080/v1"
llm_model = "llama"
sample_interval_ms = 2000
log_source = "journald"
log_tail = true
```

| Key | Env / CLI | Description |
|---|---|---|
| `bind_addr` | `OBSERVA_BIND_ADDR` | Address and port the HTTP server listens on |
| `database_url` | `--database-url` / `OBSERVA_DATABASE_URL` | Optional SQLite URL, e.g. `sqlite://observa.db` |
| `redis_url` | `--redis-url` / `OBSERVA_REDIS_URL` | Optional Redis URL, e.g. `redis://127.0.0.1:6379` |
| `llm_api_base` | `--llm-api-base` / `OBSERVA_LLM_API_BASE` | OpenAI-compatible root, e.g. `https://api.openai.com/v1` or `http://localhost:8080/v1` |
| `llm_api_key` | `--llm-api-key` / `OBSERVA_LLM_API_KEY` | Bearer token for the LLM endpoint; leave unset to use the built-in fallback responder |
| `llm_model` | `OBSERVA_LLM_MODEL` | Model name passed to the LLM server |
| `sample_interval_ms` | `OBSERVA_SAMPLE_INTERVAL_MS` | Milliseconds between metric samples |
| `log_source` | `--log-source` / `OBSERVA_LOG_SOURCE` | `journald` or `file` |
| `log_file` | `--log-file` / `OBSERVA_LOG_FILE` | Required when `log_source = "file"` |
| `log_tail` | `OBSERVA_LOG_TAIL` | Follow the log source instead of reading it once |

## Docker

A `Dockerfile` and `docker-compose.yml` are included, along with `run-docker.sh` at the repository root as a helper for building and starting the stack.

The default Compose stack is written for a Linux host with an NVIDIA GPU and a local model file, so `docker compose up --build` will not work as-is on a laptop without both. Read the compose file and adjust the model path and GPU reservations before the first run, or use the portable stack below.

```bash
# Build and start Observa (plus the inference sidecar defined in the compose file)
docker compose up --build

# Open http://localhost:3000
```

## macOS

Two paths, depending on what you want to see:

- **Containers**: use the portable Compose file. It runs in an isolated container, so it reports the container's own memory, process, and disk limits rather than the Mac's.
- **Real host metrics**: build natively. The binary reads macOS system information directly, so CPU, memory, disks, processes, and network interfaces reflect the actual Mac.

```bash
# Portable container stack
docker compose -f docker-compose.macos.yml up --build
```

```bash
# Native build
cargo build --release -p observa-cli
cargo run --release -p observa-cli
```

The default stack uses Linux-only host features (`network_mode: host`, a `/proc` bind mount, `pid: host`, and GPU device reservations) because Docker Desktop runs containers inside a Linux VM that does not expose the Mac's `/proc` or PID namespace. That is why the native build is the only way to see host metrics on a Mac.

To point the container at an inference server running on the Mac, set `OBSERVA_LLM_API_BASE` to `http://host.docker.internal:<port>/v1`.

## Optional Redis

```bash
docker run -d --name redis -p 6379:6379 redis:7-alpine
export OBSERVA_REDIS_URL=redis://127.0.0.1:6379
```

## LLM setup

Point the app at any OpenAI-compatible server. For a local model served by `llama.cpp`:

```bash
export OBSERVA_LLM_API_BASE=http://localhost:8080/v1
export OBSERVA_LLM_API_KEY=unused
export OBSERVA_LLM_MODEL=llama-3-8b
```

Without an API key, a built-in fallback responder answers instead.

## Tests

```bash
# All workspace tests
cargo test --workspace

# Clippy with warnings as errors
cargo clippy --workspace --all-targets -- -D warnings

# Integration test only (spins up server, collector, ingestor, and a mock LLM)
cargo test -p observa-server --test integration
```

## Architecture

The workspace is split into small crates, each with its own tests:

| Crate | Responsibility |
|---|---|
| `observa-shared` | Domain types, errors, events |
| `observa-config` | Configuration, CLI, tracing, shutdown |
| `observa-db` | SQLite persistence and migrations |
| `observa-cache` | Redis wrapper with in-memory fallback |
| `observa-bus` | SSE broadcast bus |
| `observa-collector` | System metrics sampler |
| `observa-ingestor` | Log and journal ingestion |
| `observa-llm` | OpenAI-compatible chat client |
| `observa-server` | HTTP dashboard and API |
| `observa-cli` | Composes all subsystems into a single binary |

## More

- [DESIGN.md](DESIGN.md): design notes.
- [AGENTS.md](AGENTS.md): contributor and agent guidance.
- [LICENSE](LICENSE): terms of use.
