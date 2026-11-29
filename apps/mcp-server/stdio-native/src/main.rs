use base64::{engine::general_purpose::STANDARD, Engine as _};
use std::collections::{HashMap, HashSet};
use std::io::{self, Write};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::sync::{oneshot, watch};
use tokio::task::JoinSet;

fn report_error(id: &Option<serde_json::Value>, error: impl std::fmt::Display) {
    if let Some(id) = id {
        let response = serde_json::json!({"jsonrpc":"2.0", "id":id, "error":{"code":-32000,"message":error.to_string()}});
        let _ = writeln!(io::stdout().lock(), "{response}");
    }
}

const MAX_RESPONSE_BYTES: u64 = 32 * 1024 * 1024;

struct State {
    generation: u64,
    session: String,
    version: String,
    schemas: HashMap<String, serde_json::Value>,
}

fn remember_version(
    value: &serde_json::Value,
    id: &Option<serde_json::Value>,
    state: &Mutex<State>,
    generation: u64,
) {
    if value.get("id") != id.as_ref() {
        return;
    }
    if let Some(version) = value
        .pointer("/result/protocolVersion")
        .and_then(|v| v.as_str())
    {
        let mut state = state.lock().unwrap_or_else(|e| e.into_inner());
        if !version.is_empty() && state.generation == generation {
            state.version = version.to_string();
        }
    }
}

fn valid_schema(node: &serde_json::Value, reachable: bool, names: &mut HashSet<String>) -> bool {
    match node {
        serde_json::Value::Object(map) => {
            if let Some(annotation) = map.get("x-mcp-header") {
                let Some(name) = annotation.as_str() else {
                    return false;
                };
                let allowed_type = matches!(
                    map.get("type").and_then(|v| v.as_str()),
                    Some("string" | "integer" | "boolean")
                );
                if !reachable
                    || !allowed_type
                    || name.is_empty()
                    || !name
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&b))
                    || !names.insert(name.to_ascii_lowercase())
                {
                    return false;
                }
            }
            for (key, child) in map {
                if key == "properties" && reachable {
                    if let Some(properties) = child.as_object() {
                        if properties.values().any(|v| !valid_schema(v, true, names)) {
                            return false;
                        }
                    } else if !valid_schema(child, false, names) {
                        return false;
                    }
                } else if key != "x-mcp-header" && !valid_schema(child, false, names) {
                    return false;
                }
            }
            true
        }
        serde_json::Value::Array(values) => values.iter().all(|v| valid_schema(v, false, names)),
        _ => true,
    }
}

fn cache_tools(value: &mut serde_json::Value, state: &Mutex<State>, generation: u64) {
    if let Some(tools) = value
        .pointer_mut("/result/tools")
        .and_then(|v| v.as_array_mut())
    {
        tools.retain(|tool| {
            tool.get("inputSchema")
                .is_none_or(|schema| valid_schema(schema, true, &mut HashSet::new()))
        });
        let mut state = state.lock().unwrap_or_else(|e| e.into_inner());
        if state.generation != generation {
            return;
        }
        for tool in tools {
            if let (Some(name), Some(schema)) = (
                tool.get("name").and_then(|v| v.as_str()),
                tool.get("inputSchema"),
            ) {
                state.schemas.insert(name.to_string(), schema.clone());
            }
        }
    }
}

fn param_headers(
    schema: &serde_json::Value,
    args: &serde_json::Value,
    headers: &mut Vec<(String, String)>,
) {
    if let Some(properties) = schema.get("properties").and_then(|v| v.as_object()) {
        for (key, property) in properties {
            let Some(value) = args.get(key) else {
                continue;
            };
            if let Some(name) = property.get("x-mcp-header").and_then(|v| v.as_str()) {
                if name.is_empty()
                    || !name
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&b))
                {
                    continue;
                }
                let value = match value {
                    serde_json::Value::String(v) => v.clone(),
                    serde_json::Value::Bool(v) => v.to_string(),
                    serde_json::Value::Number(v) if v.is_i64() || v.is_u64() => v.to_string(),
                    _ => continue,
                };
                headers.push((format!("Mcp-Param-{name}"), encode_header(&value)));
            }
            param_headers(property, value, headers);
        }
    }
}

fn emit_event(
    data: &str,
    id: &Option<serde_json::Value>,
    state: &Mutex<State>,
    generation: u64,
    is_initialize: bool,
    is_tools_list: bool,
) -> bool {
    let Ok(mut value) = serde_json::from_str::<serde_json::Value>(data) else {
        return false;
    };
    if value.get("jsonrpc").and_then(|v| v.as_str()) != Some("2.0") {
        return false;
    }
    let method = value.get("method").and_then(|v| v.as_str());
    let has_id = value
        .get("id")
        .is_some_and(|id| id.is_string() || id.is_i64() || id.is_u64());
    let result = value.get("result").is_some();
    let error = value.get("error");
    let valid_error = error.is_some_and(|e| {
        e.get("code").is_some_and(|c| c.is_i64())
            && e.get("message").and_then(|m| m.as_str()).is_some()
    });
    if method.is_some() {
        if result || error.is_some() || (value.get("id").is_some() && !has_id) {
            return false;
        }
    } else if !has_id || result == error.is_some() || (error.is_some() && !valid_error) {
        return false;
    }
    let final_response = id.is_some()
        && value.get("id") == id.as_ref()
        && (value.get("result").is_some() || value.get("error").is_some());
    if method.is_none() && !final_response {
        return false;
    }
    if final_response && is_initialize {
        remember_version(&value, id, state, generation);
    }
    if final_response && is_tools_list {
        cache_tools(&mut value, state, generation);
    }
    let _ = writeln!(io::stdout().lock(), "{value}");
    final_response
}

async fn stream_sse(
    mut response: reqwest::Response,
    id: &Option<serde_json::Value>,
    state: &Mutex<State>,
    generation: u64,
    is_initialize: bool,
    is_tools_list: bool,
) {
    let mut line = Vec::new();
    let mut event = Vec::new();
    let mut completed = false;
    let mut after_cr = false;
    loop {
        let chunk = match response.chunk().await {
            Ok(Some(chunk)) => chunk,
            Ok(None) => break,
            Err(_) => {
                if !completed {
                    report_error(id, "HTTP event stream read failed");
                }
                return;
            }
        };
        for byte in chunk {
            let byte = [byte];
            if after_cr && byte[0] == b'\n' {
                after_cr = false;
                continue;
            }
            after_cr = byte[0] == b'\r';
            if byte[0] != b'\r' && byte[0] != b'\n' {
                line.push(byte[0]);
                if line.len() as u64 > MAX_RESPONSE_BYTES {
                    if !completed {
                        report_error(id, "HTTP event exceeds size limit");
                    }
                    return;
                }
                continue;
            }
            if line.is_empty() {
                if !event.is_empty() {
                    if let Ok(data) = std::str::from_utf8(&event) {
                        let final_response =
                            emit_event(data, id, state, generation, is_initialize, is_tools_list);
                        completed |= final_response;
                        if final_response {
                            return;
                        }
                    }
                    event.clear();
                }
            } else if line.starts_with(b"data:") {
                let mut data = &line[5..];
                if data.first() == Some(&b' ') {
                    data = &data[1..];
                }
                if !event.is_empty() {
                    event.push(b'\n');
                }
                event.extend_from_slice(data);
                if event.len() as u64 > MAX_RESPONSE_BYTES {
                    if !completed {
                        report_error(id, "HTTP event exceeds size limit");
                    }
                    return;
                }
            }
            line.clear();
        }
    }
    if !completed {
        report_error(id, "HTTP event stream ended without a response");
    }
}

fn encode_header(value: &str) -> String {
    let safe = value.trim() == value
        && value
            .bytes()
            .all(|byte| byte == b'\t' || (0x20..=0x7e).contains(&byte))
        && !(value.starts_with("=?base64?") && value.ends_with("?="));
    if safe {
        value.to_string()
    } else {
        format!("=?base64?{}?=", STANDARD.encode(value))
    }
}

async fn forward(
    line: String,
    id: Option<serde_json::Value>,
    url: &str,
    token: &str,
    session: &Mutex<State>,
    agent: &reqwest::Client,
) {
    let mut current = match url::Url::parse(url) {
        Ok(url) => url,
        Err(_) => {
            report_error(&id, "Invalid HTTP URL");
            return;
        }
    };
    let modern = serde_json::from_str::<serde_json::Value>(&line).ok();
    let method = modern
        .as_ref()
        .and_then(|v| v.get("method"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let (sid, version, generation) = {
        let mut state = session.lock().unwrap_or_else(|e| e.into_inner());
        if method == "initialize" {
            state.generation = state.generation.wrapping_add(1);
            state.session.clear();
            state.version.clear();
            state.schemas.clear();
        }
        (
            state.session.clone(),
            state.version.clone(),
            state.generation,
        )
    };
    let mut custom_headers = Vec::new();
    if method == "tools/call" {
        if let Some(message) = modern.as_ref() {
            if let (Some(name), Some(args)) = (
                message.pointer("/params/name").and_then(|v| v.as_str()),
                message.pointer("/params/arguments"),
            ) {
                let state = session.lock().unwrap_or_else(|e| e.into_inner());
                if state.generation == generation {
                    if let Some(schema) = state.schemas.get(name) {
                        param_headers(schema, args, &mut custom_headers);
                    }
                }
            }
        }
    }
    let mut redirects = 0;
    let response = loop {
        let mut request = agent
            .post(current.as_str())
            .header("Content-Type", "application/json")
            .header("Accept", "application/json, text/event-stream");
        if !version.is_empty()
            && method != "initialize"
            && modern
                .as_ref()
                .and_then(|v| v.pointer("/params/_meta/io.modelcontextprotocol~1protocolVersion"))
                .and_then(|v| v.as_str())
                .is_none()
        {
            request = request.header("MCP-Protocol-Version", &version);
        }
        if let Some(message) = modern.as_ref() {
            if let Some(version) = message
                .pointer("/params/_meta/io.modelcontextprotocol~1protocolVersion")
                .and_then(|v| v.as_str())
            {
                request = request.header("MCP-Protocol-Version", version);
                for (name, value) in &custom_headers {
                    request = request.header(name, value);
                }
                if let Some(method) = message.get("method").and_then(|v| v.as_str()) {
                    request = request.header("Mcp-Method", method);
                    let field = match method {
                        "tools/call" | "prompts/get" => Some("name"),
                        "resources/read" => Some("uri"),
                        _ => None,
                    };
                    if let Some(name) =
                        field.and_then(|field| message.get("params")?.get(field)?.as_str())
                    {
                        request = request.header("Mcp-Name", &encode_header(name));
                    }
                }
            }
        }
        if !token.is_empty() {
            request = request.header("Authorization", &format!("Bearer {token}"));
        }
        if !sid.is_empty() {
            request = request.header("mcp-session-id", &sid);
        }
        let response = match request.body(line.clone()).send().await {
            Ok(response) => response,
            Err(_) => {
                report_error(
                    &id,
                    "HTTP request failed; check URL, connection, and headers",
                );
                return;
            }
        };
        if !(300..400).contains(&response.status().as_u16()) {
            break response;
        }
        let next = response
            .headers()
            .get("location")
            .and_then(|v| v.to_str().ok())
            .and_then(|location| current.join(location).ok());
        let Some(next) = next else {
            report_error(&id, "Invalid HTTP redirect");
            return;
        };
        if current.origin() != next.origin()
            || !next.username().is_empty()
            || next.password().is_some()
        {
            report_error(&id, "Cross-origin HTTP redirect refused");
            return;
        }
        if redirects >= 5 {
            report_error(&id, "Too many HTTP redirects");
            return;
        }
        if !matches!(response.status().as_u16(), 307 | 308) {
            report_error(&id, "HTTP redirect cannot safely preserve request");
            return;
        }
        redirects += 1;
        current = next;
    };
    let status = response.status().as_u16();
    {
        let mut state = session.lock().unwrap_or_else(|e| e.into_inner());
        if status == 404
            && !sid.is_empty()
            && state.generation == generation
            && state.session == sid
        {
            state.generation = state.generation.wrapping_add(1);
            state.session.clear();
            state.version.clear();
            state.schemas.clear();
        } else if status < 400 && state.generation == generation {
            if let Some(new_sid) = response
                .headers()
                .get("mcp-session-id")
                .and_then(|v| v.to_str().ok())
                .filter(|s| !s.is_empty())
            {
                // Only initialization may establish a session. Other responses
                // must not replace or resurrect a session from an old request.
                if method == "initialize" {
                    state.session = new_sid.to_string();
                }
            }
        }
    }
    if id.is_none()
        || status == 204
        || (status < 400
            && response
                .headers()
                .get("content-length")
                .and_then(|v| v.to_str().ok())
                == Some("0"))
    {
        return;
    }
    let is_sse = response
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|value| {
            value
                .split(';')
                .next()
                .unwrap_or("")
                .trim()
                .eq_ignore_ascii_case("text/event-stream")
        });
    if status < 400 && is_sse {
        let initialize = modern
            .as_ref()
            .and_then(|v| v.get("method"))
            .and_then(|v| v.as_str())
            == Some("initialize");
        stream_sse(
            response,
            &id,
            session,
            generation,
            initialize,
            method == "tools/list",
        )
        .await;
        return;
    }
    let mut response = response;
    let mut bytes = Vec::new();
    loop {
        match response.chunk().await {
            Ok(Some(chunk)) => {
                if bytes.len().saturating_add(chunk.len()) > MAX_RESPONSE_BYTES as usize {
                    report_error(&id, "HTTP response exceeds size limit");
                    return;
                }
                bytes.extend_from_slice(&chunk);
            }
            Ok(None) => break,
            Err(_) => {
                report_error(&id, "HTTP response read failed");
                return;
            }
        }
    }
    let Ok(text) = String::from_utf8(bytes) else {
        report_error(&id, "HTTP response read failed");
        return;
    };
    if status >= 400 {
        if let Ok(value) = serde_json::from_str::<serde_json::Value>(&text) {
            if value.get("jsonrpc").and_then(|v| v.as_str()) == Some("2.0")
                && value.get("id") == id.as_ref()
                && value.get("error").is_some()
            {
                let _ = writeln!(io::stdout().lock(), "{value}");
                return;
            }
        }
        report_error(&id, format!("HTTP error {status}"));
        return;
    }
    let initialize = method == "initialize";
    let tools_list = method == "tools/list";
    if emit_event(&text, &id, session, generation, initialize, tools_list) {
        return;
    }
    report_error(&id, "Invalid HTTP JSON-RPC response");
}

struct Pending {
    serial: u64,
    version: Option<String>,
    dispatched: bool,
    cancel: oneshot::Sender<()>,
}

type PendingMap = Arc<Mutex<HashMap<String, Pending>>>;

// JSON serialization preserves the distinction between numeric and string IDs.
fn id_key(id: &serde_json::Value) -> String {
    id.to_string()
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let url = Arc::new(
        std::env::var("AUTOCAD_MCP_URL")
            .ok()
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| "http://127.0.0.1:8080/mcp".to_string()),
    );
    let token = Arc::new(
        std::env::var("AUTOCAD_MCP_TOKEN")
            .unwrap_or_default()
            .trim()
            .to_string(),
    );
    let session = Arc::new(Mutex::new(State {
        generation: 0,
        session: String::new(),
        version: String::new(),
        schemas: HashMap::new(),
    }));
    let agent = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .connect_timeout(Duration::from_secs(1))
        .build()
        .expect("HTTP client initialization failed");
    let pending: PendingMap = Arc::new(Mutex::new(HashMap::new()));
    let mut serial = 0u64;
    // Stateless clients advertise their version per request rather than initialize.
    let mut client_version = String::new();
    // Responses bypass the handshake gate, including during initialize SSE.
    let mut gate: Option<watch::Receiver<bool>> = None;
    let mut workers = JoinSet::new();
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    while let Ok(Some(line)) = lines.next_line().await {
        let line = line.trim();
        let Ok(message) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        let method = message.get("method").and_then(|v| v.as_str());
        let id = if method.is_some() {
            message.get("id").filter(|id| !id.is_null()).cloned()
        } else {
            None
        };
        if method == Some("notifications/cancelled") && id.is_none() {
            if let Some(target) = message.pointer("/params/requestId") {
                let key = id_key(target);
                let mut map = pending.lock().unwrap_or_else(|e| e.into_inner());
                // A request still behind the handshake gate has not reached the
                // server. Drop it locally rather than racing a cancellation POST.
                if map.get(&key).is_some_and(|entry| !entry.dispatched) {
                    if let Some(entry) = map.remove(&key) {
                        let _ = entry.cancel.send(());
                    }
                    continue;
                }
                let modern = map.get(&key).is_some_and(|entry| {
                    let version = entry.version.clone().unwrap_or_else(|| {
                        session
                            .lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .version
                            .clone()
                    });
                    version.as_str() >= "2026-07-28"
                });
                if modern {
                    if let Some(entry) = map.remove(&key) {
                        let _ = entry.cancel.send(());
                    }
                    continue;
                }
                // Unknown IDs under a modern session must not be posted either.
                let version = session
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .version
                    .clone();
                let explicit = message
                    .pointer("/params/_meta/io.modelcontextprotocol~1protocolVersion")
                    .and_then(|v| v.as_str())
                    .unwrap_or(if version.is_empty() {
                        &client_version
                    } else {
                        &version
                    });
                if !map.contains_key(&key) && explicit >= "2026-07-28" {
                    continue;
                }
            }
        }
        if method == Some("initialize") {
            client_version.clear();
        }
        if let Some(version) = message
            .pointer("/params/_meta/io.modelcontextprotocol~1protocolVersion")
            .and_then(|v| v.as_str())
        {
            client_version = version.to_owned();
        }
        let key = id.as_ref().map(id_key);
        let (cancel_tx, cancel_rx) = oneshot::channel();
        let mut keep_sender = Some(cancel_tx);
        serial = serial.wrapping_add(1);
        let current_serial = serial;
        if let Some(key) = &key {
            let mut map = pending.lock().unwrap_or_else(|e| e.into_inner());
            if map.contains_key(key) {
                report_error(&id, "Duplicate active request ID");
                continue;
            }
            let version = message
                .pointer("/params/_meta/io.modelcontextprotocol~1protocolVersion")
                .or_else(|| {
                    (method == Some("initialize"))
                        .then(|| message.pointer("/params/protocolVersion"))
                        .flatten()
                })
                .and_then(|v| v.as_str())
                .map(str::to_owned);
            map.insert(
                key.clone(),
                Pending {
                    serial: current_serial,
                    version,
                    dispatched: false,
                    cancel: keep_sender.take().expect("sender exists"),
                },
            );
        }
        let mut previous = if method.is_some() { gate.clone() } else { None };
        let done = if matches!(method, Some("initialize" | "notifications/initialized")) {
            let (tx, rx) = watch::channel(false);
            gate = Some(rx);
            Some(tx)
        } else {
            None
        };
        let (url, token, session, agent, pending) = (
            url.clone(),
            token.clone(),
            session.clone(),
            agent.clone(),
            pending.clone(),
        );
        let line = line.to_string();
        workers.spawn(async move {
            // Notifications keep their sender alive only for this task.
            let _keep_sender = keep_sender;
            tokio::select! {
                biased;
                _ = cancel_rx => {},
                _ = async {
                    if let Some(previous) = previous.as_mut() {
                        while !*previous.borrow_and_update() {
                            if previous.changed().await.is_err() { break; }
                        }
                    }
                    if let Some(key) = &key {
                        let mut map = pending.lock().unwrap_or_else(|e| e.into_inner());
                        let Some(entry) = map.get_mut(key).filter(|entry| entry.serial == current_serial) else {
                            return;
                        };
                        entry.dispatched = true;
                    }
                    forward(line, id, &url, &token, &session, &agent).await;
                } => {}
            }
            if let Some(key) = key {
                let mut map = pending.lock().unwrap_or_else(|e| e.into_inner());
                if map
                    .get(&key)
                    .is_some_and(|entry| entry.serial == current_serial)
                {
                    map.remove(&key);
                }
            }
            if let Some(done) = done {
                let _ = done.send(true);
            }
        });
        while workers.try_join_next().is_some() {}
    }
    // Allow normal in-flight requests to finish but never block shutdown forever.
    let drain = async { while workers.join_next().await.is_some() {} };
    if tokio::time::timeout(Duration::from_secs(2), drain)
        .await
        .is_err()
    {
        workers.abort_all();
        while workers.join_next().await.is_some() {}
    }
}
