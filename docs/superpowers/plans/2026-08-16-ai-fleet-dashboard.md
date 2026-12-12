# AI Fleet Dashboard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Extend Observa's existing `/ai-servers` page so it can monitor a configurable fleet of remote OpenAI-compatible inference endpoints (vLLM, Ollama, llama.cpp, etc.) alongside the local process-based AI servers it already detects.

**Architecture:** A background poller in `observa-server` probes each configured endpoint's `/v1/models` on an interval, stores the results in an in-memory cache inside `AppState`, and emits SSE events when an endpoint goes online or offline. The existing `/ai-servers` page merges local AI servers from the collector with remote endpoints from the cache and renders them as a unified fleet grid.

**Tech Stack:** Rust 2021, Axum, Tera, HTMX, tokio, reqwest, serde, SQLite (existing).

---

## File Structure

| File | Responsibility |
|---|---|
| `crates/observa-shared/src/types.rs` | Add `AiServerStatus` enum; extend `AiServerMetrics` with status, latency, error, optional PID. |
| `crates/observa-shared/src/lib.rs` | Re-export `AiServerStatus` and `AiServerEvent`. |
| `crates/observa-config/src/config.rs` | Add `AiServerConfig` struct; replace `ai_server_endpoints: Vec<String>` with `ai_servers: Vec<AiServerConfig>`; add poll/timeout config. |
| `crates/observa-config/src/cli.rs` | No CLI changes required for this iteration. |
| `crates/observa-bus/src/lib.rs` | Add `Event::AiServer` variant and SSE event name mapping. |
| `crates/observa-server/src/ai_poll.rs` | New module: endpoint poller, OpenAI `/v1/models` client, cache updates, event emission. |
| `crates/observa-server/src/state.rs` | Add `ai_servers: Arc<RwLock<Vec<AiServerMetrics>>>` to `AppState`. |
| `crates/observa-server/src/background.rs` | Spawn the poller as a background task with shutdown handling. |
| `crates/observa-server/src/lib.rs` | Re-export `ai_poll` module. |
| `crates/observa-server/src/routes/mod.rs` | Merge remote endpoints into `build_ai_servers_context`. |
| `crates/observa-server/src/routes/view.rs` | Update `AiServerCard` to display status, latency, and remote-only fields. |
| `templates/partials/ai_server_cards.html` | Show status badge, latency, model list, last error; hide PID for remote servers. |
| `templates/ai_servers.html` | Update KPI strip and raw-data table for new fields. |
| `assets/js/observa.js` | Listen for `ai-server` SSE events and refresh the AI servers partial. |
| `observa.toml` | Replace commented string list with example `[[ai_server]]` tables. |
| `crates/observa-config/src/lib.rs` | Re-export `AiServerConfig` alongside `Config`. |
| `crates/observa-collector/src/normalize.rs` | Wrap local PID in `Some(...)` to match new `Option<u32>`. |
| `crates/observa-collector/src/ai_scanner.rs` | Set discovered-server PID to `None`. |
| `crates/observa-cli/src/main.rs` | Pass new config shape to collector. |
| `crates/observa-server/tests/ai_fleet.rs` | New integration test with a mock OpenAI endpoint. |

---

## Task 1: Extend shared types for remote endpoint status

**Files:**
- Modify: `crates/observa-shared/src/types.rs`
- Modify: `crates/observa-shared/src/lib.rs`
- Test: `crates/observa-shared/src/types.rs` (existing `#[cfg(test)]` block)

- [ ] **Step 1: Add `AiServerStatus` enum and `AiServerEvent`**

Add to `crates/observa-shared/src/types.rs` after the `AiServerKind` enum:

```rust
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AiServerStatus {
    #[default]
    Unknown,
    Online,
    Offline,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AiServerEvent {
    pub endpoint: String,
    pub status: AiServerStatus,
}
```

- [ ] **Step 2: Extend `AiServerMetrics`**

Replace the existing `AiServerMetrics` struct in `crates/observa-shared/src/types.rs` with:

```rust
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AiServerMetrics {
    pub pid: Option<u32>,
    pub kind: AiServerKind,
    pub name: String,
    pub port_hint: Option<u16>,
    #[serde(default)]
    pub endpoint: Option<String>,
    #[serde(default)]
    pub status: AiServerStatus,
    #[serde(default)]
    pub latency_ms: Option<u64>,
    #[serde(default)]
    pub models: Vec<String>,
    #[serde(default)]
    pub last_error: Option<String>,
    pub cpu_percent: f32,
    pub memory_bytes: u64,
}
```

- [ ] **Step 3: Update `Event` enum**

Add an `AiServer` variant to the `Event` enum in `crates/observa-shared/src/types.rs`:

```rust
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum Event {
    Metric(MetricSnapshot),
    Log(LogEvent),
    Chat(ChatMessage),
    Heartbeat(HeartbeatEvent),
    Alert(SecurityAlert),
    AiServer(AiServerEvent),
}
```

- [ ] **Step 4: Re-export new types**

Update `crates/observa-shared/src/lib.rs`:

```rust
pub use types::{
    format_bytes, format_rate, memory_pct, severity_class, AiServerEvent, AiServerKind,
    AiServerMetrics, AiServerStatus, ChatMessage, ChatSessionSummary, CpuMetrics, DiskMetrics,
    Event, GpuMetrics, HealthStatus, HeartbeatEvent, InsightSnapshot, LogEvent, LogSource,
    MemoryMetrics, MetricSnapshot, NetworkMetrics, ProcessMetrics, Role, SecurityAlert, Severity,
    SwapMetrics,
};
```

- [ ] **Step 5: Add unit test for default status**

Append to the `#[cfg(test)]` block in `crates/observa-shared/src/types.rs`:

```rust
#[test]
fn ai_server_status_defaults_to_unknown() {
    assert_eq!(AiServerStatus::default(), AiServerStatus::Unknown);
}
```

- [ ] **Step 6: Run tests**

Run: `cargo test -p observa-shared`
Expected: PASS

- [ ] **Step 7: Commit**

```bash
git add crates/observa-shared/src/types.rs crates/observa-shared/src/lib.rs
git commit -m "feat(shared): add AiServerStatus, AiServerEvent, and extend AiServerMetrics"
```

---

## Task 2: Update configuration for remote endpoints

**Files:**
- Modify: `crates/observa-config/src/config.rs`
- Modify: `crates/observa-config/src/lib.rs`
- Modify: `crates/observa-cli/src/main.rs`

- [ ] **Step 1: Add `AiServerConfig` and update `RawConfig`/`Config`**

In `crates/observa-config/src/lib.rs`, update the re-export:

```rust
pub use config::{AiServerConfig, Config};
```

Replace the `ai_server_endpoints` field in `crates/observa-config/src/config.rs` `RawConfig` with:

```rust
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiServerConfig {
    pub endpoint: String,
    pub name: Option<String>,
    pub kind: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct RawConfig {
    // ... existing fields ...
    ai_servers: Option<Vec<AiServerConfig>>,
    ai_server_poll_interval_ms: Option<u64>,
    ai_server_probe_timeout_ms: Option<u64>,
    ai_server_subnet_scan: Option<bool>,
    // ...
}
```

Replace `Config` fields:

```rust
#[derive(Debug, Clone, Serialize, Eq, PartialEq)]
pub struct Config {
    // ... existing fields ...
    pub ai_servers: Vec<AiServerConfig>,
    pub ai_server_poll_interval_ms: u64,
    pub ai_server_probe_timeout_ms: u64,
    pub ai_server_subnet_scan: bool,
    // ...
}
```

- [ ] **Step 2: Update `RawConfig::default`**

Change `ai_server_endpoints: Some(default.ai_server_endpoints.clone())` to:

```rust
ai_servers: Some(default.ai_servers.clone()),
ai_server_poll_interval_ms: Some(default.ai_server_poll_interval_ms),
ai_server_probe_timeout_ms: Some(default.ai_server_probe_timeout_ms),
```

- [ ] **Step 3: Update `Config::default`**

Replace the `ai_server_endpoints` and `ai_server_subnet_scan` lines with:

```rust
ai_servers: Vec::new(),
ai_server_poll_interval_ms: 10_000,
ai_server_probe_timeout_ms: 5_000,
ai_server_subnet_scan: false,
```

- [ ] **Step 4: Update `RawConfig::resolve`**

Replace the `ai_server_endpoints` resolution block with:

```rust
ai_servers: self.ai_servers.unwrap_or_else(|| Config::default().ai_servers.clone()),
ai_server_poll_interval_ms: self
    .ai_server_poll_interval_ms
    .unwrap_or_else(|| Config::default().ai_server_poll_interval_ms),
ai_server_probe_timeout_ms: self
    .ai_server_probe_timeout_ms
    .unwrap_or_else(|| Config::default().ai_server_probe_timeout_ms),
```

- [ ] **Step 5: Remove `default_ai_server_endpoints` function**

Delete the entire `fn default_ai_server_endpoints() -> Vec<String>` function from `crates/observa-config/src/config.rs`.

- [ ] **Step 6: Update `main.rs` to pass endpoint strings to the collector**

The collector's local scanner still expects bare endpoint strings. In `crates/observa-cli/src/main.rs`, update the collector opts to extract endpoint strings from the new config:

```rust
let collector_handle = spawn_collector(CollectorOpts {
    interval_ms: config.sample_interval_ms,
    db: db.clone(),
    cache: cache.clone(),
    bus: bus.clone(),
    shutdown: shutdown_rx.clone(),
    compression_enabled: config.compression_enabled,
    ai_server_endpoints: config.ai_servers.iter().map(|s| s.endpoint.clone()).collect(),
    ai_server_subnet_scan: config.ai_server_subnet_scan,
});
```

- [ ] **Step 7: Add config parsing test**

Append to the `#[cfg(test)]` block in `crates/observa-config/src/config.rs` (create one at the bottom if it doesn't exist):

```rust
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ai_server_config_defaults_to_empty() {
        let config = Config::default();
        assert!(config.ai_servers.is_empty());
        assert_eq!(config.ai_server_poll_interval_ms, 10_000);
        assert_eq!(config.ai_server_probe_timeout_ms, 5_000);
    }
}
```

- [ ] **Step 8: Run tests**

Run: `cargo test -p observa-config`
Expected: PASS

- [ ] **Step 9: Commit**

```bash
git add crates/observa-config/src/config.rs crates/observa-config/src/lib.rs crates/observa-cli/src/main.rs
git commit -m "feat(config): replace ai_server_endpoints with AiServerConfig table"
```

---

## Task 3: Update the collector for optional PID

**Files:**
- Modify: `crates/observa-collector/src/normalize.rs`
- Modify: `crates/observa-collector/src/ai_scanner.rs`

- [ ] **Step 1: Wrap local PID in `Some`**

In `crates/observa-collector/src/normalize.rs`, find the `AiServerMetrics` construction inside `detect_ai_servers` and change `pid: p.pid` to `pid: Some(p.pid)`.

- [ ] **Step 2: Set scanner PID to `None`**

In `crates/observa-collector/src/ai_scanner.rs`, in the `build_server` function, change `pid: 0` to `pid: None`.

- [ ] **Step 3: Run collector tests**

Run: `cargo test -p observa-collector`
Expected: PASS

- [ ] **Step 4: Commit**

```bash
git add crates/observa-collector/src/normalize.rs crates/observa-collector/src/ai_scanner.rs
git commit -m "fix(collector): adapt AiServerMetrics to optional pid"
```

---

## Task 4: Add `Event::AiServer` to the SSE bus

**Files:**
- Modify: `crates/observa-bus/src/lib.rs`

- [ ] **Step 1: Map the new event name**

In `crates/observa-bus/src/lib.rs`, update the `event_name` function:

```rust
const fn event_name(event: &Event) -> &'static str {
    match event {
        Event::Metric(_) => "metric",
        Event::Log(_) => "log",
        Event::Chat(_) => "chat",
        Event::Heartbeat(_) => "heartbeat",
        Event::Alert(_) => "alert",
        Event::AiServer(_) => "ai-server",
    }
}
```

- [ ] **Step 2: Add bus test**

Append to the `#[cfg(test)]` block (create one at the bottom if missing):

```rust
#[cfg(test)]
mod tests {
    use super::*;
    use observa_shared::{AiServerEvent, AiServerStatus};

    #[test]
    fn event_name_for_ai_server() {
        let event = Event::AiServer(AiServerEvent {
            endpoint: "http://localhost:11434/v1".to_string(),
            status: AiServerStatus::Online,
        });
        assert_eq!(event_name(&event), "ai-server");
    }
}
```

- [ ] **Step 3: Run tests**

Run: `cargo test -p observa-bus`
Expected: PASS

- [ ] **Step 4: Commit**

```bash
git add crates/observa-bus/src/lib.rs
git commit -m "feat(bus): add ai-server SSE event name mapping"
```

---

## Task 5: Create the endpoint poller module

**Files:**
- Create: `crates/observa-server/src/ai_poll.rs`

- [ ] **Step 1: Create the poller module**

Create `crates/observa-server/src/ai_poll.rs` with the following content:

```rust
use std::sync::Arc;
use std::time::{Duration, Instant};

use observa_bus::Bus;
use observa_config::{AiServerConfig, Config};
use observa_shared::{AiServerEvent, AiServerKind, AiServerMetrics, AiServerStatus, Event};
use tokio::sync::{watch, RwLock};
use tracing::{debug, warn};

/// Shared cache of remote AI server endpoint state.
pub type AiServerCache = Arc<RwLock<Vec<AiServerMetrics>>>;

/// Spawn a background task that probes configured AI inference endpoints.
pub fn spawn_ai_server_poller(
    config: Arc<Config>,
    cache: AiServerCache,
    bus: Bus,
    shutdown: watch::Receiver<bool>,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        if config.ai_servers.is_empty() {
            return;
        }

        let client = match reqwest::Client::builder()
            .timeout(Duration::from_millis(config.ai_server_probe_timeout_ms))
            .connect_timeout(Duration::from_secs(2))
            .build()
        {
            Ok(client) => client,
            Err(error) => {
                warn!(%error, "failed to build AI server probe client");
                return;
            }
        };

        let interval = Duration::from_millis(config.ai_server_poll_interval_ms);
        let mut ticker = tokio::time::interval(interval);
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

        // Initial probe immediately.
        run_probe_round(&client, &config, &cache, &bus).await;

        loop {
            ticker.tick().await;
            if *shutdown.borrow() {
                break;
            }
            run_probe_round(&client, &config, &cache, &bus).await;
        }
    })
}

async fn run_probe_round(
    client: &reqwest::Client,
    config: &Config,
    cache: &AiServerCache,
    bus: &Bus,
) {
    let mut results = Vec::with_capacity(config.ai_servers.len());

    for cfg in &config.ai_servers {
        let result = probe_endpoint(client, cfg).await;
        results.push(result);
    }

    let previous: Vec<AiServerMetrics> = cache.read().await.clone();
    *cache.write().await = results.clone();

    for (prev, curr) in previous.iter().zip(results.iter()) {
        if prev.status != curr.status {
            let event = Event::AiServer(AiServerEvent {
                endpoint: curr.endpoint.clone().unwrap_or_else(|| curr.name.clone()),
                status: curr.status,
            });
            if let Err(error) = bus.publish(event) {
                warn!(%error, "failed to publish ai-server event");
            }
        }
    }
}

async fn probe_endpoint(client: &reqwest::Client, cfg: &AiServerConfig) -> AiServerMetrics {
    let url = format!("{}/models", cfg.endpoint.trim_end_matches('/'));
    let name = cfg.name.clone().unwrap_or_else(|| cfg.endpoint.clone());
    let kind = cfg
        .kind
        .as_deref()
        .and_then(parse_kind)
        .unwrap_or(AiServerKind::Generic);

    let start = Instant::now();
    match client.get(&url).send().await {
        Ok(response) if response.status().is_success() => {
            let latency_ms = start.elapsed().as_millis() as u64;
            let models = response
                .json::<ModelListResponse>()
                .await
                .map(|r| r.data.into_iter().map(|m| m.id).collect())
                .unwrap_or_default();
            AiServerMetrics {
                pid: None,
                kind,
                name,
                port_hint: None,
                endpoint: Some(cfg.endpoint.clone()),
                status: AiServerStatus::Online,
                latency_ms: Some(latency_ms),
                models,
                last_error: None,
                cpu_percent: 0.0,
                memory_bytes: 0,
            }
        }
        Ok(response) => AiServerMetrics {
            pid: None,
            kind,
            name,
            port_hint: None,
            endpoint: Some(cfg.endpoint.clone()),
            status: AiServerStatus::Offline,
            latency_ms: None,
            models: Vec::new(),
            last_error: Some(format!("HTTP {}", response.status())),
            cpu_percent: 0.0,
            memory_bytes: 0,
        },
        Err(error) => AiServerMetrics {
            pid: None,
            kind,
            name,
            port_hint: None,
            endpoint: Some(cfg.endpoint.clone()),
            status: AiServerStatus::Offline,
            latency_ms: None,
            models: Vec::new(),
            last_error: Some(error.to_string()),
            cpu_percent: 0.0,
            memory_bytes: 0,
        },
    }
}

fn parse_kind(s: &str) -> Option<AiServerKind> {
    match s.to_lowercase().as_str() {
        "vllm" => Some(AiServerKind::Vllm),
        "ollama" => Some(AiServerKind::Ollama),
        "triton" => Some(AiServerKind::Triton),
        "openai" => Some(AiServerKind::OpenAi),
        "sglang" => Some(AiServerKind::Sglang),
        "llamacpp" | "llama.cpp" => Some(AiServerKind::LlamaCpp),
        "exllamav2" | "exllama" => Some(AiServerKind::ExllamaV2),
        "koboldcpp" | "kobold" => Some(AiServerKind::KoboldCpp),
        "tabbyapi" | "tabby" => Some(AiServerKind::TabbyApi),
        "lmstudio" => Some(AiServerKind::LmStudio),
        "tgi" | "text_generation_inference" | "text-generation-inference" => {
            Some(AiServerKind::TextGenerationInference)
        }
        _ => Some(AiServerKind::Generic),
    }
}

#[derive(Debug, serde::Deserialize)]
struct ModelListResponse {
    data: Vec<ModelEntry>,
}

#[derive(Debug, serde::Deserialize)]
struct ModelEntry {
    id: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_kind_recognizes_known_backends() {
        assert_eq!(parse_kind("vllm"), Some(AiServerKind::Vllm));
        assert_eq!(parse_kind("Ollama"), Some(AiServerKind::Ollama));
        assert_eq!(parse_kind("unknown"), Some(AiServerKind::Generic));
    }
}
```

- [ ] **Step 2: Register the module**

Add `pub mod ai_poll;` to `crates/observa-server/src/lib.rs`:

```rust
pub mod ai_poll;
pub mod api;
// ... existing modules ...
```

- [ ] **Step 3: Run server tests**

Run: `cargo test -p observa-server ai_poll`
Expected: PASS

- [ ] **Step 4: Commit**

```bash
git add crates/observa-server/src/ai_poll.rs crates/observa-server/src/lib.rs
git commit -m "feat(server): add remote AI endpoint poller"
```

---

## Task 6: Add the AI server cache to `AppState`

**Files:**
- Modify: `crates/observa-server/src/state.rs`
- Modify: `crates/observa-server/src/background.rs`

- [ ] **Step 1: Add the cache field**

In `crates/observa-server/src/state.rs`, import the new type and add the field to `AppState`:

```rust
use crate::ai_poll::AiServerCache;

pub struct AppState {
    // ... existing fields ...
    pub ai_servers: AiServerCache,
}
```

- [ ] **Step 2: Initialize the cache in `AppState::new`**

Add before `Ok(Self { ... })`:

```rust
let ai_servers = Arc::new(RwLock::new(Vec::new()));
```

And add `ai_servers,` to the `Ok(Self { ... })` struct literal.

- [ ] **Step 3: Spawn the poller in background tasks**

In `crates/observa-server/src/background.rs`, update `spawn_background_tasks`:

```rust
pub fn spawn_background_tasks(
    state: SharedState,
    shutdown: watch::Receiver<bool>,
) -> Vec<JoinHandle<()>> {
    vec![
        spawn_heartbeat(state.clone(), shutdown.clone()),
        spawn_health_check(state.clone(), shutdown.clone()),
        spawn_alerting(state.clone(), shutdown.clone()),
        spawn_insight_digest(state.clone(), shutdown.clone()),
        spawn_maintenance(state.clone(), shutdown.clone()),
        spawn_notifications(state.clone(), shutdown.clone()),
        crate::ai_poll::spawn_ai_server_poller(
            Arc::new(state.config.clone()),
            state.ai_servers.clone(),
            state.bus.clone(),
            shutdown.clone(),
        ),
    ]
}
```

Add `use std::sync::Arc;` to the imports in `background.rs` if not already present.

- [ ] **Step 4: Run server tests**

Run: `cargo test -p observa-server`
Expected: PASS (or at least compile)

- [ ] **Step 5: Commit**

```bash
git add crates/observa-server/src/state.rs crates/observa-server/src/background.rs
git commit -m "feat(server): wire AI server cache and poller into AppState"
```

---

## Task 7: Update `AiServerCard` to render remote endpoint fields

**Files:**
- Modify: `crates/observa-server/src/routes/view.rs`

- [ ] **Step 1: Extend `AiServerCard`**

Replace the `AiServerCard` struct in `crates/observa-server/src/routes/view.rs` with:

```rust
#[derive(Debug, serde::Serialize)]
pub struct AiServerCard {
    pub kind: String,
    pub name: String,
    pub pid: Option<u32>,
    pub cpu_pct: String,
    pub cpu_pct_num: f32,
    pub memory: String,
    pub memory_bytes: u64,
    pub port_hint: Option<u16>,
    pub endpoint: Option<String>,
    pub models: Vec<String>,
    pub status: String,
    pub status_class: String,
    pub latency_ms: Option<u64>,
    pub last_error: Option<String>,
    pub is_remote: bool,
}
```

- [ ] **Step 2: Update `AiServerCard::from_ai_server`**

Replace the implementation with:

```rust
impl AiServerCard {
    pub fn from_ai_server(s: &AiServerMetrics) -> Self {
        let endpoint = s
            .endpoint
            .clone()
            .or_else(|| s.port_hint.map(|p| format!("http://127.0.0.1:{}", p)));
        let status = format!("{:?}", s.status).to_lowercase();
        let status_class = match s.status {
            observa_shared::AiServerStatus::Online => "status-online",
            observa_shared::AiServerStatus::Offline => "status-offline",
            observa_shared::AiServerStatus::Unknown => "status-unknown",
        }
        .to_string();
        Self {
            kind: format!("{:?}", s.kind),
            name: s.name.clone(),
            pid: s.pid,
            cpu_pct: format!("{:.1}%", s.cpu_percent),
            cpu_pct_num: s.cpu_percent,
            memory: format_bytes(s.memory_bytes),
            memory_bytes: s.memory_bytes,
            port_hint: s.port_hint,
            endpoint,
            models: s.models.clone(),
            status,
            status_class,
            latency_ms: s.latency_ms,
            last_error: s.last_error.clone(),
            is_remote: s.pid.is_none(),
        }
    }
}
```

- [ ] **Step 3: Run server tests**

Run: `cargo test -p observa-server view`
Expected: PASS

- [ ] **Step 4: Commit**

```bash
git add crates/observa-server/src/routes/view.rs
git commit -m "feat(server): extend AiServerCard with status, latency, and remote flags"
```

---

## Task 8: Merge remote endpoints into the `/ai-servers` route context

**Files:**
- Modify: `crates/observa-server/src/routes/mod.rs`

- [ ] **Step 1: Read the remote cache in `build_ai_servers_context`**

Replace the body of `build_ai_servers_context` in `crates/observa-server/src/routes/mod.rs` with:

```rust
async fn build_ai_servers_context(state: &AppState) -> tera::Context {
    let mut ctx = tera::Context::new();
    let latest = degrade_on_error("latest_metric", state.store.latest_metric().await).await;
    let mut local: Vec<AiServerCard> = latest
        .map(|m| m.ai_servers.iter().map(AiServerCard::from_ai_server).collect())
        .unwrap_or_default();
    let mut remote: Vec<AiServerCard> = state
        .ai_servers
        .read()
        .await
        .iter()
        .map(AiServerCard::from_ai_server)
        .collect();

    let mut servers = Vec::with_capacity(local.len() + remote.len());
    servers.append(&mut local);
    servers.append(&mut remote);

    servers.sort_by(|a, b| {
        let status_order = |s: &str| match s {
            "offline" => 0,
            "unknown" => 1,
            _ => 2,
        };
        let ord = status_order(&a.status.to_lowercase())
            .cmp(&status_order(&b.status.to_lowercase()))
            .reverse();
        if ord != std::cmp::Ordering::Equal {
            return ord;
        }
        a.name.to_lowercase().cmp(&b.name.to_lowercase())
    });

    let events: Vec<StorageEventRow> = degrade_on_error("recent_logs", state.store.recent_logs(20).await)
        .await
        .into_iter()
        .map(StorageEventRow::from_log)
        .collect();
    ctx.insert("servers", &servers);
    ctx.insert("server_count", &servers.len());
    ctx.insert("ai_server_events", &events);
    ctx.insert("ai_server_event_count", &events.len());
    ctx
}
```

- [ ] **Step 2: Run server tests**

Run: `cargo test -p observa-server routes`
Expected: PASS

- [ ] **Step 3: Commit**

```bash
git add crates/observa-server/src/routes/mod.rs
git commit -m "feat(server): merge remote AI endpoints into ai-servers context"
```

**Files:**
- Modify: `crates/observa-server/src/routes/view.rs`

- [ ] **Step 1: Extend `AiServerCard`**

Replace the `AiServerCard` struct in `crates/observa-server/src/routes/view.rs` with:

```rust
#[derive(Debug, serde::Serialize)]
pub struct AiServerCard {
    pub kind: String,
    pub name: String,
    pub pid: Option<u32>,
    pub cpu_pct: String,
    pub cpu_pct_num: f32,
    pub memory: String,
    pub memory_bytes: u64,
    pub port_hint: Option<u16>,
    pub endpoint: Option<String>,
    pub models: Vec<String>,
    pub status: String,
    pub status_class: String,
    pub latency_ms: Option<u64>,
    pub last_error: Option<String>,
    pub is_remote: bool,
}
```

- [ ] **Step 2: Update `AiServerCard::from_ai_server`**

Replace the implementation with:

```rust
impl AiServerCard {
    pub fn from_ai_server(s: &AiServerMetrics) -> Self {
        let endpoint = s
            .endpoint
            .clone()
            .or_else(|| s.port_hint.map(|p| format!("http://127.0.0.1:{}", p)));
        let status = format!("{:?}", s.status).to_lowercase();
        let status_class = match s.status {
            observa_shared::AiServerStatus::Online => "status-online",
            observa_shared::AiServerStatus::Offline => "status-offline",
            observa_shared::AiServerStatus::Unknown => "status-unknown",
        }
        .to_string();
        Self {
            kind: format!("{:?}", s.kind),
            name: s.name.clone(),
            pid: s.pid,
            cpu_pct: format!("{:.1}%", s.cpu_percent),
            cpu_pct_num: s.cpu_percent,
            memory: format_bytes(s.memory_bytes),
            memory_bytes: s.memory_bytes,
            port_hint: s.port_hint,
            endpoint,
            models: s.models.clone(),
            status,
            status_class,
            latency_ms: s.latency_ms,
            last_error: s.last_error.clone(),
            is_remote: s.pid.is_none(),
        }
    }
}
```

- [ ] **Step 3: Run server tests**

Run: `cargo test -p observa-server view`
Expected: PASS

- [ ] **Step 4: Commit**

```bash
git add crates/observa-server/src/routes/view.rs
git commit -m "feat(server): extend AiServerCard with status, latency, and remote flags"
```

---

## Task 9: Update the AI servers templates

**Files:**
- Modify: `templates/partials/ai_server_cards.html`
- Modify: `templates/ai_servers.html`

- [ ] **Step 1: Update the partial card rendering**

Replace the contents of `templates/partials/ai_server_cards.html` with:

```html
<script type="application/json" id="ai-server-data">
[
  {% for s in servers %}
  {"kind": "{{ s.kind|json_escape }}", "name": "{{ s.name|json_escape }}", "pid": {% if s.pid %}{{ s.pid }}{% else %}null{% endif %}, "cpu_pct": {{ s.cpu_pct_num }}, "memory_bytes": {{ s.memory_bytes }}, "port_hint": {% if s.port_hint %}{{ s.port_hint }}{% else %}null{% endif %}, "endpoint": {% if s.endpoint %}"{{ s.endpoint|json_escape }}"{% else %}null{% endif %}, "status": "{{ s.status|json_escape }}", "latency_ms": {% if s.latency_ms %}{{ s.latency_ms }}{% else %}null{% endif %}, "models": [{% for m in s.models %}"{{ m|json_escape }}"{% if not loop.last %},{% endif %}{% endfor %}]}{% if not loop.last %},{% endif %}
  {% endfor %}
]
</script>
{% if servers %}
  <div class="ai-server-grid">
    {% for s in servers %}
      <div class="ai-server-card {{ s.status_class }}">
        <div class="ai-server-header">
          <div class="ai-server-kind">{{ s.kind }}</div>
          <div class="ai-server-status {{ s.status_class }}">{{ s.status }}</div>
        </div>
        <div class="ai-server-name">{{ s.name }}</div>
        <div class="ai-server-meta">
          {% if s.pid %}
          <span class="ai-server-pid">PID {{ s.pid }}</span>
          {% endif %}
          {% if s.latency_ms %}
          <span class="ai-server-latency">{{ s.latency_ms }} ms</span>
          {% endif %}
          {% if not s.is_remote %}
          <span class="ai-server-memory">{{ s.memory }}</span>
          {% endif %}
        </div>
        {% if not s.is_remote %}
        <div class="ai-server-meter">
          <span class="ai-server-meter-label">CPU</span>
          <div class="ai-server-meter-bar">
            <div class="ai-server-meter-fill" style="width: {{ s.cpu_pct_num }}%"></div>
          </div>
          <span class="ai-server-meter-value">{{ s.cpu_pct }}</span>
        </div>
        {% endif %}
        {% if s.endpoint %}
        <div class="ai-server-endpoint">
          <a href="{{ s.endpoint }}" target="_blank" rel="noopener noreferrer">{{ s.endpoint }}</a>
        </div>
        {% endif %}
        {% if s.models %}
        <div class="ai-server-models">
          <span class="ai-server-models-label">Models:</span>
          <span class="ai-server-models-list">{% for m in s.models %}{{ m }}{% if not loop.last %}, {% endif %}{% endfor %}</span>
        </div>
        {% endif %}
        {% if s.last_error %}
        <div class="ai-server-error" title="{{ s.last_error }}">Offline: {{ s.last_error }}</div>
        {% endif %}
      </div>
    {% endfor %}
  </div>
{% else %}
  <p class="empty-state">No AI model servers detected yet.</p>
{% endif %}
```

- [ ] **Step 2: Update the full page KPI strip and raw table**

In `templates/ai_servers.html`, update the KPI strip to show online/offline counts. Replace the first `<div class="metric-tile accent" ...>` block with:

```html
  <div class="metric-tile accent" data-metric="ai-servers">
    <div class="metric-label">AI Servers</div>
    <div class="metric-value" id="ai-server-count-value">{{ server_count }}</div>
    <div class="metric-detail">Hosted models detected</div>
  </div>
  <div class="metric-tile" data-metric="ai-online">
    <div class="metric-label">Online</div>
    <div class="metric-value" id="ai-server-online-value">{{ servers | selectattr("status", "equalto", "online") | list | length }}</div>
    <div class="metric-detail">Reachable endpoints</div>
  </div>
  <div class="metric-tile" data-metric="ai-offline">
    <div class="metric-label">Offline</div>
    <div class="metric-value" id="ai-server-offline-value">{{ servers | selectattr("status", "equalto", "offline") | list | length }}</div>
    <div class="metric-detail">Unreachable endpoints</div>
  </div>
```

Remove or keep the Combined CPU/Memory tiles as desired; for remote servers these values are zero, so they are misleading. Replace them with the online/offline counts above.

Update the raw-data table header to include Status and Latency:

```html
<tr><th>Kind</th><th>Name</th><th>Status</th><th>PID</th><th>CPU %</th><th>Memory</th><th>Latency</th><th>Endpoint</th></tr>
```

And the row:

```html
{% for s in servers %}
<tr>
  <td>{{ s.kind }}</td>
  <td>{{ s.name }}</td>
  <td class="{{ s.status_class }}">{{ s.status }}</td>
  <td class="mono">{{ s.pid | default(value="—") }}</td>
  <td class="mono">{{ s.cpu_pct }}</td>
  <td class="mono">{{ s.memory }}</td>
  <td class="mono">{{ s.latency_ms | default(value="—") }}</td>
  <td class="mono">{{ s.endpoint | default(value="—") }}</td>
</tr>
{% endfor %}
```

- [ ] **Step 3: Validate templates**

Run the server integration tests to exercise template rendering:

Run: `cargo test -p observa-server --test integration`
Expected: PASS

- [ ] **Step 4: Commit**

```bash
git add templates/partials/ai_server_cards.html templates/ai_servers.html
git commit -m "feat(templates): render remote AI endpoint status, latency, and models"
```

---

## Task 10: Add frontend SSE handling for AI server events

**Files:**
- Modify: `assets/js/observa.js`

- [ ] **Step 1: Add event listener and refresh function**

In `assets/js/observa.js`, inside `wireSse`'s `createSource` function, add after the `alert` listener:

```js
s.addEventListener('ai-server', () => {
  refreshAiServersPanel();
});
```

Add the refresh function near the other refresh helpers:

```js
function refreshAiServersPanel() {
  const cards = el('ai-server-cards');
  if (!cards) return;
  htmx.ajax('GET', '/partials/ai-servers', { target: '#ai-server-cards', swap: 'innerHTML' });
}
```

- [ ] **Step 2: Test manually**

Start the server with a configured endpoint, open `/ai-servers`, and stop/start the endpoint. The card status should update without a page reload.

- [ ] **Step 3: Commit**

```bash
git add assets/js/observa.js
git commit -m "feat(ui): refresh AI servers panel on ai-server SSE events"
```

---

## Task 11: Update `observa.toml` example

**Files:**
- Modify: `observa.toml`

- [ ] **Step 1: Replace the commented endpoint list**

Replace the commented `ai_server_endpoints` section in `observa.toml` with:

```toml
# Optional: remote AI inference endpoints to monitor as part of the fleet.
# Each endpoint must expose an OpenAI-compatible `/v1/models` route.
# If no [[ai_server]] entries are configured, Observa only shows local servers.
# ai_server_poll_interval_ms = 10000
# ai_server_probe_timeout_ms = 5000
# [[ai_server]]
# endpoint = "http://localhost:11434/v1"
# name = "lab-ollama"
# kind = "ollama"
# [[ai_server]]
# endpoint = "http://192.168.1.10:8000/v1"
# name = "lab-vllm"
# kind = "vllm"
```

- [ ] **Step 2: Commit**

```bash
git add observa.toml
git commit -m "docs(config): update observa.toml with [[ai_server]] examples"
```

---

## Task 12: Add unit tests for model-list parsing

**Files:**
- Modify: `crates/observa-server/src/ai_poll.rs`

- [ ] **Step 1: Add a parse helper test**

Append to the `#[cfg(test)]` block in `crates/observa-server/src/ai_poll.rs`:

```rust
#[test]
fn model_list_response_extracts_ids() {
    let json = r#"{"object":"list","data":[{"id":"qwen2.5:7b","object":"model"},{"id":"llama3.1:latest","object":"model"}]}"#;
    let parsed: ModelListResponse = serde_json::from_str(json).unwrap();
    assert_eq!(parsed.data.len(), 2);
    assert_eq!(parsed.data[0].id, "qwen2.5:7b");
    assert_eq!(parsed.data[1].id, "llama3.1:latest");
}
```

- [ ] **Step 2: Run tests**

Run: `cargo test -p observa-server ai_poll`
Expected: PASS

- [ ] **Step 3: Commit**

```bash
git add crates/observa-server/src/ai_poll.rs
git commit -m "test(server): add model-list parsing test"
```

---

## Task 13: Add an integration test with a mock OpenAI endpoint

**Files:**
- Create: `crates/observa-server/tests/ai_fleet.rs`

- [ ] **Step 1: Create the integration test**

Create `crates/observa-server/tests/ai_fleet.rs`:

```rust
use std::sync::Arc;
use std::time::Duration;

use axum::{routing::get, Json, Router};
use observa_bus::Bus;
use observa_config::{AiServerConfig, Config};
use observa_server::{
    ai_poll::{spawn_ai_server_poller, AiServerCache},
    state::AppState,
};
use observa_shared::AiServerStatus;
use serde_json::json;
use tokio::sync::{watch, RwLock};

fn test_config(endpoint: String) -> Config {
    Config {
        database_url: None,
        redis_url: None,
        bind_addr: "127.0.0.1:0".to_string(),
        llm_api_base: "http://localhost:8080/v1".to_string(),
        llm_model: "test".to_string(),
        llm_api_key: None,
        llm_timeout_secs: 120,
        sample_interval_ms: 2000,
        log_source: observa_shared::LogSource::Journald,
        log_tail: true,
        retention_days: 7,
        compression_enabled: false,
        vacuum_interval_hours: 24,
        notifications_enabled: false,
        notifications_webhook_url: None,
        log_page_size: 50,
        metric_history_minutes: 60,
        ai_servers: vec![AiServerConfig {
            endpoint,
            name: Some("mock-ollama".to_string()),
            kind: Some("ollama".to_string()),
        }],
        ai_server_poll_interval_ms: 100,
        ai_server_probe_timeout_ms: 1_000,
        ai_server_subnet_scan: false,
        dashboard_token: None,
    }
}

async fn mock_server() -> (String, tokio::task::JoinHandle<()>) {
    let app = Router::new().route(
        "/v1/models",
        get(|| async {
            Json(json!({
                "object": "list",
                "data": [
                    {"id": "mock-model", "object": "model"}
                ]
            }))
        }),
    );

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let handle = tokio::spawn(async move {
        axum::serve(listener, app.into_make_service())
            .await
            .unwrap();
    });
    (format!("http://{}", addr), handle)
}

#[tokio::test]
async fn poller_marks_remote_endpoint_online_and_lists_models() {
    let (endpoint, _server) = mock_server().await;
    let config = Arc::new(test_config(endpoint));
    let cache: AiServerCache = Arc::new(RwLock::new(Vec::new()));
    let bus = Bus::new();
    let (_tx, shutdown) = watch::channel(false);

    let handle = spawn_ai_server_poller(config, cache.clone(), bus, shutdown);

    // Wait for the initial probe.
    tokio::time::sleep(Duration::from_millis(300)).await;

    let servers = cache.read().await;
    assert_eq!(servers.len(), 1);
    assert_eq!(servers[0].status, AiServerStatus::Online);
    assert_eq!(servers[0].models, vec!["mock-model"]);
    assert!(servers[0].latency_ms.is_some());

    let _ = handle.abort();
}

#[tokio::test]
async fn poller_marks_unreachable_endpoint_offline() {
    let config = Arc::new(test_config("http://127.0.0.1:1/v1".to_string()));
    let cache: AiServerCache = Arc::new(RwLock::new(Vec::new()));
    let bus = Bus::new();
    let (_tx, shutdown) = watch::channel(false);

    let handle = spawn_ai_server_poller(config, cache.clone(), bus, shutdown);

    tokio::time::sleep(Duration::from_millis(300)).await;

    let servers = cache.read().await;
    assert_eq!(servers.len(), 1);
    assert_eq!(servers[0].status, AiServerStatus::Offline);
    assert!(servers[0].last_error.is_some());

    let _ = handle.abort();
}
```

- [ ] **Step 2: Run the integration test**

Run: `cargo test -p observa-server --test ai_fleet`
Expected: PASS

- [ ] **Step 3: Commit**

```bash
git add crates/observa-server/tests/ai_fleet.rs
git commit -m "test(server): add AI fleet poller integration tests"
```

---

## Task 14: Final verification

**Files:**
- All touched files

- [ ] **Step 1: Run the full workspace test suite**

Run: `cargo test --workspace`
Expected: PASS

- [ ] **Step 2: Run clippy with warnings as errors**

Run: `cargo clippy --workspace --all-targets -- -D warnings`
Expected: PASS with no warnings

- [ ] **Step 3: Manual smoke test**

Run: `cargo run -p observa-cli`
Configure at least one `[[ai_server]]` in `observa.toml` pointing to a real local endpoint (e.g., Ollama on `http://localhost:11434/v1`), open `http://127.0.0.1:3000/ai-servers`, and verify:
- The endpoint appears with status `online`.
- Its loaded models are listed.
- Stopping the endpoint updates the card to `offline` within the poll interval.

- [ ] **Step 4: Commit any final fixes**

```bash
git commit -m "fix: final clippy and test cleanups for AI fleet dashboard"
```

---

## Self-Review Checklist

- [ ] Every spec requirement (config, poller, merge, UI, events, tests) has at least one implementing task.
- [ ] No placeholders like "TBD", "implement later", or "add validation" remain.
- [ ] Type names and field names are consistent across all tasks (`AiServerStatus`, `AiServerMetrics`, `AiServerCache`, `AiServerEvent`).
- [ ] File paths are exact and match the repository layout.
- [ ] Each task produces a working, testable increment.
