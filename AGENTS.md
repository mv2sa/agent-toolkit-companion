# Agent Toolkit Companion (`mv2sa/agent-toolkit-companion`)

## Relationship to `mv2sa/agent-toolkit`

This repository is the OpenChamber desktop and mobile web companion UI for [`mv2sa/agent-toolkit`](https://github.com/mv2sa/agent-toolkit).

- Never hardcode specialist agent names or models here; all installed agents are discovered dynamically from `toolkit model list` (`schema_version: 1`).
- Never write `~/.config/opencode/opencode.json` or `~/.config/agent-toolkit/machine.local.jsonc` directly from this extension; delegate all mutations to `toolkit model set` and `toolkit model clear` so `0600` permissions, drift checks, and transactional rollback stay owned by `mv2sa/agent-toolkit`.
- Whenever `mv2sa/agent-toolkit` bumps `MODEL_SCHEMA_VERSION` or changes `toolkit model` / `toolkit doctor` JSON output, update `contract.ts`, `service/`, `page/`, and `tests/companion.test.ts` here in lockstep.

## OpenChamber Extension Rules

- Supported host contract: `@openchamber/sdk` `2.11.0` (awaiting `2.11.1` for `check:sdk` support of `contributes.settings`), `openchamber.apiVersion: 1`, `openchamber >= 2.8.0` (`pageDirtyGuard` feature-gated on `>= 2.10.2`, native `host.pickModel` gated on `ready.features?.modelPicker`, zero-iframe Work Status `statusSection.source`, `createServiceHost` `needsConfiguration`/`readSettings`/`notify`, `contributes.settings`, and `service.schedule`).
- Keep desktop and mobile web parity (`page.mobile: true`, coarse-pointer touch targets, responsive single-column controls on narrow viewports).
- Use `@openchamber/sdk/ui` and `applyHostReady`; no external scripts, styles, fonts, or heavy frontend frameworks.
- Commit built `page/main.js` and `service/main.js` artifacts with every change because OpenChamber does not build cloned Git repositories.
- Full verification gate before commit/push: `bun run check` (`typecheck`, `build`, `node --check`, `bun test`, and `check:sdk`).
