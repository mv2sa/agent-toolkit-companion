# Agent Toolkit Companion

OpenChamber companion extension for [`mv2sa/agent-toolkit`](https://github.com/mv2sa/agent-toolkit).

Because `mv2sa/agent-toolkit` installs immutable, read-only agent markdown symlinks (`agents/*.md`), editing an agent's model directly in OpenChamber's built-in markdown editor fails with a write error. This companion extension gives you a clean desktop and mobile web UI to configure your default model and per-agent specialist models through `toolkit model` (`~/.config/agent-toolkit/machine.local.jsonc` + atomic `0600` `opencode.json`), while also surfacing live `toolkit doctor` status and release metadata in both the full-screen page and OpenChamber's Work Status panel.

## Highlights

- **Native OpenChamber model picker (OpenChamber 2.11+):** When the host advertises `features.modelPicker`, clicking any card's Model control opens OpenChamber's native model picker (`host.pickModel`) and preserves the current effort/variant. Each card also includes a 1-tap **Inherit** button whenever an override is staged or saved, plus a **Custom ID** fallback dialog for manual `provider/model[#variant]` entry. On older hosts, the searchable fallback dialog opens automatically.
- **Zero-iframe Work Status health section:** Contributes a native `statusSection.source` (`GET /status` and `POST /status` `recheck`) showing doctor health, active release ID, active model override count, sanitized issue/warning notes, a **Recheck** header button, and a concise collapsed summary.
- **Setup diagnostics:** Reports a missing `toolkit` binary (`ENOENT`) or invalid `toolkit-path` setting to OpenChamber via `serviceHost.needsConfiguration` and clears the notice automatically once `toolkit` is available.
- **Native extension settings and daily doctor alerts (OpenChamber 2.11.1+):** Exposes **Toolkit executable path** (`toolkit-path`) and **Daily doctor alerts** (`doctor-alerts`, default off) natively on the extension's Settings card via `contributes.settings`, plus a daily `doctor-check` schedule (`0 14 * * *`) that sends deduplicated `toolkit-doctor` notifications when drift is detected.

## Screenshots

Captured in stock OpenChamber 2.11.0 (dark mode) using synthetic models, agents, and `toolkit doctor` output. Phone captures use browser emulation and are not a physical-device test.

### Companion page on desktop

![Agent Toolkit Companion desktop page showing default session model, dynamically discovered specialist agent cards, Inherit and Custom ID controls, and healthy toolkit doctor status](docs/screenshots/companion-desktop.png)

### Work Status health card and emulated phone view

<img src="docs/screenshots/work-status-desktop.png" alt="Work Status Agent Toolkit section showing Healthy doctor badge, release ID, active model override count, and Recheck button" width="320">

<img src="docs/screenshots/companion-mobile.png" alt="Agent Toolkit Companion on an emulated phone showing single-column model controls and doctor status" width="390">

### Native extension settings (OpenChamber 2.11.1+)

Captured in stock OpenChamber 2.11.1 (dark mode, synthetic paths) showing **Toolkit executable path** and opt-in **Daily doctor alerts** under **Settings -> Extensions -> Agent Toolkit**:

![Desktop OpenChamber Extensions settings showing Agent Toolkit executable path, Daily doctor alerts toggle, and scheduled check permissions](docs/screenshots/native-settings-desktop.png)

<img src="docs/screenshots/native-settings-mobile.png" alt="Mobile OpenChamber Extensions settings on an emulated phone showing Agent Toolkit executable path and Daily doctor alerts toggle" width="390">

## Prerequisites

1. Install [`mv2sa/agent-toolkit`](https://github.com/mv2sa/agent-toolkit) (with `toolkit model`, `schema_version: 1`).
2. Expose `toolkit` on `PATH` (for example: `ln -sf /path/to/agent-toolkit/bin/toolkit ~/.local/bin/toolkit`).
3. OpenChamber `>= 2.8.0` with OpenCode V2 (`>= 2.10.2` for unsaved-changes leave protection, `>= 2.11.0` for the native model picker and Work Status health section, `>= 2.11.1` for native extension settings and tap-to-open doctor notifications).

## Install in OpenChamber

1. Open **Settings -> Extensions**.
2. Paste `https://github.com/mv2sa/agent-toolkit-companion` into **Folder, ZIP, or URL** and choose **Add**.
3. Review the requested host-service permissions (`exec: ["toolkit", "opencode"]`, daily `doctor-check` schedule, and `notify` for opt-in drift alerts) and choose **Allow and enable**.

The repository ships the built `page/main.js` and `service/main.js` bundles so installing requires no build step. On mobile web, the extension runs on the OpenChamber server you are connected to and adapts to phone layouts automatically (`page.mobile: true`).

## CLI Contract with `mv2sa/agent-toolkit`

This extension delegates all configuration writes and validation to [`mv2sa/agent-toolkit`](https://github.com/mv2sa/agent-toolkit):

- `toolkit model list` (`schema_version: 1`): dynamically discovers all installed specialist agents and active model overrides (zero hardcoded agent lists).
- `toolkit model set <target> <provider/model[#variant]>`: atomically updates `machine.local.jsonc` (`0600`) and renders `opencode.json` (`0600`).
- `toolkit model clear <target>`: clears an override so the target inherits the active OpenCode session model.
- `toolkit doctor --skip-cli`: reads release integrity, config permissions, V2 policy validation, and global skill status.
- `opencode models --standalone`: populates the fallback searchable model picker (loaded on demand when opening **Custom ID** or clicking **Refresh catalog** on hosts with the native model picker, or automatically on older hosts; cached for 5 minutes).

## Permissions & Security

The host service binds only to `127.0.0.1`, authenticates every request with a constant-time bearer check against `OPENCHAMBER_SERVICE_TOKEN`, runs `toolkit` and `opencode` via `execFile` (never a shell) with a small allowlisted environment (stripping service tokens), serializes concurrent writes, and never reads or returns credentials.

## Build & Verify from Source

```bash
bun install --frozen-lockfile
bun run check
```
