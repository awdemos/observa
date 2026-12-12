# AI Fleet Dashboard — Endpoint-Centric Fleet View

**Date:** 2026-08-16  
**Approach:** A — extend the existing `/ai-servers` page to monitor remote AI inference endpoints while keeping Observa a single binary.

## 1. Goal & Scope

Make Observa a single-binary dashboard for a homelab fleet of AI inference servers.

- Keep the current local AI-server discovery (process-based) exactly as-is.
- Add a configurable list of remote AI inference endpoints.
- Poll each remote endpoint for liveness (via `/v1/models`) and capture loaded models.
- Render a unified `/ai-servers` fleet grid that mixes local + remote servers.
- Feed endpoint state into the existing SSE event bus so the UI updates live.

**Out of scope for this iteration:**
- Host-level remote metrics (CPU/GPU of the machine running the endpoint).
- Distributed agents/workers.
- Multi-tenancy or authentication between nodes.
- A separate agent binary.

## 2. Architecture & Data Flow

```
┌─────────────────┐      ┌──────────────────────────────┐
│  observa.toml   │─────▶│  observa-config              │
│  [[ai_server]]  │      │  Vec<AiServerConfig>         │
└─────────────────┘      └──────────────────────────────┘
                                    │
                                    ▼
┌─────────────────────────────────────────────────────────┐
│  observa-server                                         │
│  ┌─────────────┐    ┌──────────────┐    ┌───────────┐  │
│  │ ai_poll.rs  │───▶│ endpoint     │───▶│  AppState │  │
│  │ (poller)    │    │ cache        │    │  cache    │  │
│  └─────────────┘    └──────────────┘    └─────┬─────┘  │
└─────────────────────────────────────────────────┼───────┘
                                                  │
        ┌────────────────────┐                    │
        │ collector (local)  │────local AI servers┘
        │ detect_ai_servers  │
        └────────────────────┘
                  │
                  ▼
        ┌────────────────────┐
        │ /ai-servers page   │
        │ AiServerCard grid  │
        └────────────────────┘
```

1. **Config** — `observa.toml` exposes a list of remote OpenAI-compatible root URLs. Each entry can carry an optional name and kind.
2. **Endpoint poller** — A background task in `observa-server` probes each configured endpoint's `/v1/models` on an interval. Results are cached in `AppState`.
3. **Merge** — `build_ai_servers_context` unions local AI servers from the collector with remote endpoints from the cache.
4. **Render** — The existing `/ai-servers` page and partial render the merged list.
5. **Events** — State transitions (online ↔ offline) publish `BusEvent::AiServer` events over the existing SSE stream.

## 3. Components

### 3.1 Configuration (`observa-config`)

Add to the existing config:

```rust
pub struct AiServerConfig {
    pub endpoint: String,        // e.g. "http://192.168.1.42:11434/v1"
    pub name: Option<String>,    // display name, falls back to endpoint
    pub kind: Option<AiServerKind>, // ollama, vllm, llamacpp, etc.
}
```

TOML representation:

```toml
[[ai_server]]
endpoint = "http://localhost:11434/v1"
name = "lab-ollama"
kind = "Ollama"

[[ai_server]]
endpoint = "http://192.168.1.10:8000/v1"
name = "lab-vllm"
kind = "Vllm"
```

The existing commented `ai_server_endpoints` string list is replaced by this table form.

### 3.2 Shared types (`observa-shared`)

Extend `AiServerMetrics`:

```rust
pub struct AiServerMetrics {
    pub pid: Option<u32>,              // local processes only
    pub kind: AiServerKind,
    pub name: String,
    pub endpoint: Option<String>,      // remote endpoints only
    pub status: AiServerStatus,        // Online / Offline / Unknown
    pub latency_ms: Option<u64>,       // last probe round-trip
    pub models: Vec<String>,           // loaded models from /v1/models
    pub cpu_percent: f32,              // local only
    pub memory_bytes: u64,             // local only
    pub last_error: Option<String>,    // remote only
}

pub enum AiServerStatus {
    Online,   // last probe succeeded
    Offline,  // last probe failed or timed out
    Unknown,  // before the first probe has completed
}
```

`AiServerKind` already exists; add any missing kinds only when needed.

### 3.3 Endpoint poller (`observa-server/src/ai_poll.rs`)

Responsibilities:
- Spawn a tokio task on server startup if any `ai_server` configs exist.
- Probe each endpoint every `ai_server_poll_interval_ms` (default 10s, overridable).
- Issue `GET {endpoint}/models` with a short timeout (default 5s).
- Parse the OpenAI-compatible model list:
  ```json
  { "data": [{ "id": "model-name", ... }] }
  ```
- If the request succeeds, mark `Online`, capture model IDs, and record latency.
- If it fails, mark `Offline`, record the error, and clear the model list so stale models are not shown.
- On status change, publish a `BusEvent::AiServer` event.

Degrade gracefully:
- Invalid URL → log warning, mark `Offline`.
- Timeout → mark `Offline`, `last_error = "timeout"`.
- Non-JSON success → mark `Online` with empty models.

### 3.4 Server state (`observa-server/src/state.rs`)

Add an `Arc<RwLock<Vec<RemoteAiServer>>>` (or equivalent) to `AppState`. The poller writes; route handlers read.

### 3.5 Route context (`observa-server/src/routes/mod.rs`)

`build_ai_servers_context` currently reads local servers from the latest metric snapshot. Extend it to:

1. Read local `AiServerMetrics` from `latest.ai_servers`.
2. Read remote `AiServerMetrics` from `state.ai_server_cache`.
3. Convert both to `AiServerCard` and render together.
4. Sort by status (offline first) then name.

### 3.6 UI (`templates/ai_servers.html` / `partials/ai_server_cards.html`)

Each card shows:
- Name and kind badge.
- Status badge (online/offline/unknown).
- Latency (remote only).
- Loaded model list, truncated if long.
- CPU / memory (local only).
- Last error tooltip (offline remote only).

Add a small legend or filter so users can hide local or remote servers.

## 4. Error Handling

- The poller never panics. All probe errors become `Offline` + `last_error`.
- The `/ai-servers` page renders even when all remote endpoints are unreachable.
- Timeouts and intervals are configurable via `observa.toml` and env vars (`OBSERVA_AI_SERVER_POLL_INTERVAL_MS`, `OBSERVA_AI_SERVER_PROBE_TIMEOUT_MS`).
- If the config contains no `[[ai_server]]` entries, the poller does not spawn and the page behaves exactly as today.

## 5. Testing

- **Unit:** config parsing for `[[ai_server]]` tables; OpenAI model-list JSON parsing; `AiServerStatus` ordering.
- **Integration:** spin up a tiny Axum mock OpenAI server in `observa-server/tests`, configure Observa to poll it, and verify `/ai-servers` renders the mocked endpoint and models.
- **Manual:** configure two real endpoints (e.g., Ollama + vLLM) and verify live status changes when one stops.

## 6. Migration Notes

- Replace the existing commented `ai_server_endpoints` string list in `observa.toml` with the new `[[ai_server]]` table form.
- The existing local AI-server detection is untouched.

## 7. Future Work (not this iteration)

- Remote host metrics via a lightweight exporter or agent mode.
- Per-endpoint request/token throughput where endpoints expose Prometheus metrics.
- Grouping/tagging of endpoints.
- Alerting when an endpoint goes offline.
