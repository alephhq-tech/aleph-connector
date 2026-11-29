# Security Policy

Aleph Connector bridges local AutoCAD drawing sessions to user-owned AI assistants via the Model Context Protocol (MCP). Because CAD models represent proprietary engineering designs and intellectual property, security is designed into every layer of the architecture.

## Supported Versions

Only the latest release train receives security patches and bug fixes.

| Version | Supported          |
| ------- | ------------------ |
| 0.2.x   | :white_check_mark: |
| < 0.2.0 | :x:                |

## Security Principles & Product Boundaries

### 1. Local-First & Zero Telemetry
- All communication between your AI assistant (Claude, Cursor, VS Code, Codex), the Aleph MCP runtime, the C# Bridge, and AutoCAD occurs strictly over local loopback (`127.0.0.1`) and local Windows Named Pipes.
- Aleph Connector does not transmit drawing data, geometry, file paths, or credentials to any remote server or cloud relay.

### 2. Transactional & Bounded AutoCAD Execution
- Drawing modifications are executed via AutoCAD's official .NET API (`Autodesk.AutoCAD.DatabaseServices`).
- Every mutation is wrapped in atomic transactions with native Undo (`Ctrl+Z`) support.
- Aleph Connector deliberately does not expose arbitrary command string execution (`SendStringToExecute` / AutoLISP `eval`) or remote script invocation. Only typed, schema-validated drawing operations are permitted.

### 3. Cryptographically Signed Distribution & Updates
- Release binaries and update packages are signed with a production RSA-3072 private key.
- The desktop updater validates SHA-256 digests and RSA signatures against an embedded public key before staging or executing any installer package.
- Release tags and artifacts are published immutably via automated GitHub Actions CI pipelines.

### 4. Filesystem Safety
- Drawing save and export operations strictly enforce path validation: drawings can only be written to absolute local paths with valid `.dwg` extensions, and cannot arbitrarily overwrite unrelated files without explicit user consent.

## Reporting a Vulnerability

We take the security of Aleph Connector seriously. If you believe you have discovered a vulnerability, please report it responsibly:

1. **Do not create a public issue** on GitHub.
2. Open a private security advisory via [GitHub Security Advisories](https://github.com/alephhq-tech/aleph-connector/security/advisories/new) or contact the project security lead ([@louisdevzz](https://github.com/louisdevzz)).
3. Include details of the vulnerability, affected components, steps to reproduce, and any proof-of-concept material.

We will acknowledge receipt within 48 hours and work with you on a fix and coordinated disclosure timeline.
