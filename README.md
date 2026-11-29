<p align="center">
  <img src="docs/assets/banner.jpeg" alt="Aleph Connector" width="100%" />
</p>

# Aleph Connector

### The AI bridge for Autodesk AutoCAD.

Aleph Connector connects your AutoCAD workspace with modern AI assistants. Prompt Claude, Cursor, or your favorite agent to inspect drawing geometry, draft floor plans, automate repetitive layouts, and check engineering standards — all in real time directly inside your active AutoCAD session.

[Download for Windows](https://github.com/alephhq-tech/aleph-connector/releases/latest) | [Quick Start](#quick-start) | [Documentation](docs/)

---

## What You Can Do

* **Talk to your drawings:** Ask your AI about dimensions, room areas, layer structure, or missing annotations. Your agent inspects live DWG data directly from AutoCAD.
* **Draft with precision:** Generate clean lines, polylines, hatches, dimensions, and blocks. Every entity is placed using AutoCAD's official .NET API with native snapping and full Undo (`Ctrl+Z`) support.
* **Automate engineering workflows:** Built-in toolkits for fire protection (PCCC), sprinkler routing, emergency lighting, and automatic Bill of Quantities (BoQ) generation.
* **Works with your preferred assistant:** Seamlessly connect with Claude Desktop, Cursor, VS Code, Codex, or any tool supporting the Model Context Protocol (MCP).
* **Runs quietly in the background:** Sits unobtrusively in your Windows system tray, keeping the bridge active whenever you or your AI need it.

---

## Quick Start

### 1. Install Aleph Connector
Download and run the latest installer from [Releases](https://github.com/alephhq-tech/aleph-connector/releases/latest):
* **`AlephConnector-v0.2.2-setup.exe`** (Recommended) or **`AlephConnector-v0.2.2.msi`**

### 2. Open AutoCAD
Launch Autodesk AutoCAD (versions 2021 through 2027+ are automatically detected). Aleph Connector installs the companion plugin and connects to your active drawing.

### 3. Connect Your Assistant
Open Aleph Connector and select your assistants under the **Agents** tab:
* **Claude Desktop:** One-click configuration automatically configures your `claude_desktop_config.json`.
* **Cursor / VS Code / Antigravity:** Connect via the local loopback endpoint (`http://127.0.0.1:8080/mcp`).
* **Codex CLI:** Automatically writes configuration to `~/.codex/config.toml`.

Click **Install Agent Pack** to equip your assistants with CAD drafting and standards skills, then start prompting.

---

## Example Prompts

Here are a few practical examples of what you can ask your assistant once connected:

> *"Check the current drawing for overlapping entities and list all layers without standard colors."*

> *"Place optical smoke detectors spaced per TCVN 7568-14 across Room 102 and connect them with an alarm loop circuit."*

> *"Generate an equipment schedule table in paper space summarizing all hydrant cabinets and fire extinguishers."*

> *"Draw the centerlines for a 2-meter wide corridor connecting Grid A and Grid D, offset walls by 100mm, and add dimensions."*

---

## Compatibility

| Component | Supported Environments |
|---|---|
| **Operating System** | Windows 10 / 11 (64-bit) |
| **AutoCAD** | Autodesk AutoCAD 2021, 2022, 2023, 2024, 2025, 2026, 2027+ |
| **AI Clients** | Claude Desktop, Cursor, VS Code (Cline / Continue), Codex CLI, Antigravity, or any MCP client |
| **Privacy & Network** | Runs entirely on your local machine (`127.0.0.1`). No cloud accounts, external servers, or data collection. |

---

## How It Works

Aleph Connector coordinates three lightweight layers on your machine:

1. **Local MCP Runtime:** A lightweight local service that exposes structured, validated CAD tools (inspection, creation, editing, standards verification) over the open Model Context Protocol.
2. **AutoCAD Bridge:** A native .NET plugin running inside AutoCAD that translates tool actions into official database transactions. Everything stays atomic, verified, and completely undoable.
3. **Desktop Tray App:** A companion controller that monitors runtime health, configures agent settings with one click, and runs quietly in your Windows system tray.

---

## Building from Source

If you want to contribute or build from source:

### Prerequisites
* [Bun](https://bun.sh/) (v1.3+)
* [.NET SDK](https://dotnet.microsoft.com/) (8.0 & 10.0)
* [Rust](https://www.rust-lang.org/) & Cargo (2021 edition)
* Autodesk AutoCAD managed references (`AUTOCAD_NETFX_REF_DIR` for .NET Framework 4.8 builds)

### Build & Test
```powershell
# Clone the repository
git clone https://github.com/alephhq-tech/aleph-connector.git
cd aleph-connector

# Install dependencies & run TypeScript tests
bun install
bun test

# Run .NET integration tests
dotnet test windows/connector.Tests -c Release
dotnet test windows/autocad-plugin.Tests -c Release

# Build the desktop app
cd windows/connector-app
bun run tauri:build
```

---

## Contributing

Contributions, bug reports, and suggestions are welcome! Please check out [CONTRIBUTING.md](CONTRIBUTING.md) to get started.

## License

Aleph Connector is open source software licensed under the [Apache License, Version 2.0](LICENSE).
