# Agent Toolkit Companion

OpenChamber companion extension for [`mv2sa/agent-toolkit`](https://github.com/mv2sa/agent-toolkit).

Because `mv2sa/agent-toolkit` installs immutable, read-only agent markdown symlinks (`agents/*.md`), editing an agent's model directly in OpenChamber's built-in markdown editor fails with a write error. This companion page gives you a clean desktop and mobile web UI to configure your default model and per-agent specialist models through `toolkit model` (`~/.config/agent-toolkit/machine.local.jsonc` + atomic `0600` `opencode.json`), while also surfacing live `toolkit doctor` status and release metadata.

## Prerequisites

1. Install [`mv2sa/agent-toolkit`](https://github.com/mv2sa/agent-toolkit) (with `toolkit model`, `schema_version: 1`).
2. Expose `toolkit` on `PATH` (for example: `ln -sf /path/to/agent-toolkit/bin/toolkit ~/.local/bin/toolkit`).
3. OpenChamber `>= 2.8.0` with OpenCode V2.

## Install in OpenChamber

1. Open **Settings -> Extensions**.
2. Paste `https://github.com/mv2sa/agent-toolkit-companion` into **Folder, ZIP, or URL** and choose **Add**.
3. Review the requested host-service permissions (`exec: ["toolkit", "opencode"]`) and choose **Allow and enable**.

The repository ships the built `page/main.js` and `service/main.js` bundles so installing requires no build step. On mobile web, the extension runs on the OpenChamber server you are connected to and adapts to phone layouts automatically (`page.mobile: true`).

## CLI Contract with `mv2sa/agent-toolkit`

This extension delegates all configuration writes and validation to [`mv2sa/agent-toolkit`](https://github.com/mv2sa/agent-toolkit):

- `toolkit model list` (`schema_version: 1`): dynamically discovers all installed specialist agents and active model overrides (zero hardcoded agent lists).
- `toolkit model set <target> <provider/model[#variant]>`: atomically updates `machine.local.jsonc` (`0600`) and renders `opencode.json` (`0600`).
- `toolkit model clear <target>`: clears an override so the target inherits the active OpenCode session model.
- `toolkit doctor --skip-cli`: reads release integrity, config permissions, V2 policy validation, and global skill status.
- `opencode models --standalone`: populates the searchable provider/model picker (cached for 5 minutes; falls back cleanly to manual model entry if unavailable).

## Permissions & Security

The host service binds only to `127.0.0.1`, authenticates every request with a constant-time bearer check against `OPENCHAMBER_SERVICE_TOKEN`, runs `toolkit` and `opencode` via `execFile` (never a shell) with a small allowlisted environment (stripping service tokens), serializes concurrent writes, and never reads or returns credentials.

## Build & Verify from Source

```bash
bun install --frozen-lockfile
bun run check
```
