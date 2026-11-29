# Connecting AI clients to Aleph Connector

Aleph Connector runs a **local MCP server** on your own Windows machine. It speaks **Streamable HTTP** at `http://127.0.0.1:8080/mcp` (port configurable via `MCP_AUTOCAD_PORT`) and needs **no account, no OAuth, no API key**: the runtime binds to loopback only and rejects any request with a non-loopback `Host` or a cross-origin `Origin`. Your AI agent is yours — Claude, Codex, Antigravity, Cursor, or anything that speaks MCP.

The Aleph Connector desktop app starts the runtime, keeps the AutoCAD Bridge connected, and writes each agent's MCP config for you (**Install Plugin**). Doing it by hand is also fine; the per-client files below are the whole setup.

**Install Plugin** does two things:

1. Points each client's MCP config at the local runtime (the loopback URL, or the bundled stdio bridge for stdio-only hosts).
2. Deploys the **agent pack** (`packages/agent-pack`): `AGENTS.md` + skills (`autocad-drafting`, `pccc-fire-alarm-design`, …) into that client's skill directories.

| Client | MCP config | Skills / instructions |
|--------|------------|------------------------|
| Cursor | `%USERPROFILE%\.cursor\mcp.json` | `%USERPROFILE%\.cursor\skills\` + `.cursor\rules\aleph-connector.mdc` |
| Antigravity | `%USERPROFILE%\.gemini\config\mcp_config.json` | `%USERPROFILE%\.gemini\config\plugins\aleph-connector\` (+ mirrored skills under `config\skills`) |
| Claude Desktop / Code | Claude Desktop JSON / `claude mcp add` | `%USERPROFILE%\.claude\skills\` |
| VS Code | `%USERPROFILE%\.vscode\mcp.json` | `%USERPROFILE%\.vscode\skills\aleph-connector\` |
| Codex CLI | `%USERPROFILE%\.codex\config.toml` | `%USERPROFILE%\.codex\skills\` |

PCCC / drafting skills are also exposed over MCP as resources (`autocad://guide/drafting/…`, `autocad://guide/pccc/…`) and via the `guide` tool topics (`pccc`, `pccc-fire-alarm-design`, …).

## Cursor

`%USERPROFILE%\.cursor\mcp.json` (global) or `.cursor/mcp.json` (project):

```json
{
  "mcpServers": {
    "aleph-connector": {
      "url": "http://127.0.0.1:8080/mcp"
    }
  }
}
```

## Antigravity

`%USERPROFILE%\.gemini\config\mcp_config.json`:

```json
{
  "mcpServers": {
    "aleph-connector": {
      "serverUrl": "http://127.0.0.1:8080/mcp"
    }
  }
}
```

In Antigravity: **⋯ → MCP Servers** after Connector writes the file.

## Claude Desktop

Claude Desktop (current builds) accepts HTTP servers directly in `%APPDATA%\Claude\claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "aleph-connector": {
      "url": "http://127.0.0.1:8080/mcp"
    }
  }
}
```

For stdio-only hosts, the Connector ships a bundled native stdio bridge (`aleph-mcp-stdio.exe`, source `apps/mcp-server/stdio-native`) that relays to the local runtime — no `npx` or runtime installation required:

```json
{
  "mcpServers": {
    "aleph-connector": {
      "command": "C:\\Users\\YOU\\AppData\\Local\\CadAI\\connector\\aleph-mcp-stdio.exe"
    }
  }
}
```

The bridge defaults to `http://127.0.0.1:8080/mcp`; set `AUTOCAD_MCP_URL` for a different endpoint and, if needed, `AUTOCAD_MCP_TOKEN` for a bearer token. Connector's generated Claude Desktop config sets the active local URL automatically. To build it for a Windows release, install the Rust MSVC toolchain and run `bun run build:stdio` at the repository root; Cargo dependencies are locked in `apps/mcp-server/stdio-native/Cargo.lock`. The executable has no Bun/Node or Visual C++ redistributable dependency. Its HTTP implementation uses `reqwest` with Rustls for HTTPS and `serde_json`.

The bridge forwards MCP protocol-version, method, and name headers for modern requests and remembers the negotiated version for legacy sessions. It streams SSE messages as they arrive, with a 32 MiB per-event/JSON-response limit. Redirects remain on the same origin; cross-origin redirects fail rather than forwarding credentials or session IDs. The legacy TypeScript proxy does not implement these transport fixes.

Cancellation is best effort, **not a rollback**: an AutoCAD operation may already have committed when it is cancelled. For legacy MCP sessions the current local server uses a separate handler instance per HTTP POST, so a cancellation notification may not reach an in-flight tool; inspect the drawing or operation status before retrying. Modern MCP cancellation closes the corresponding HTTP request, but the tool and AutoCAD must still cooperate with the abort signal. Legacy server-initiated messages delivered only on a standalone GET event stream are not supported by this bridge.

## Claude Code

```bash
claude mcp add --transport http aleph-connector http://127.0.0.1:8080/mcp
```

## VS Code (Copilot agent mode)

`%USERPROFILE%\.vscode\mcp.json` or workspace `.vscode/mcp.json`:

```json
{
  "servers": {
    "aleph-connector": {
      "type": "http",
      "url": "http://127.0.0.1:8080/mcp"
    }
  }
}
```

## Codex CLI

`%USERPROFILE%\.codex\config.toml`:

```toml
[mcp_servers.aleph-connector]
url = "http://127.0.0.1:8080/mcp"
```

## Local / e2e only

`bun run e2e:live` (from `apps/mcp-server`) starts the local runtime itself, restarts the CadAI Bridge task, and drives the real stack — no tokens anywhere in the lane. `--doctor-only` runs just the read-only preflight.
