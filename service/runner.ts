import { execFile, type ChildProcess } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import type { GuestStatusView, ServiceHost } from '@openchamber/sdk';
import {
  buildStatusView,
  containsSensitiveText,
  isValidBaseModel,
  isValidModelRef,
  isValidTarget,
  parseToolkitDoctorState,
  parseToolkitModelsState,
  type CatalogSnapshot,
  type ToolkitDoctorState,
  type ToolkitModelsState,
} from '../contract.ts';

export const TOOLKIT_TIMEOUT_MS = 15_000;
export const CATALOG_TIMEOUT_MS = 30_000;
export const CATALOG_TTL_MS = 5 * 60 * 1000;
export const STATUS_TTL_MS = 30_000;
export const STATUS_ERROR_TTL_MS = 5_000;
export const TOOLKIT_MISSING_CONFIG_MESSAGE =
  "Install mv2sa/agent-toolkit and make 'toolkit' available on PATH.";
const MAX_BUFFER_BYTES = 4 * 1024 * 1024;

export type CompanionServiceHost = Pick<ServiceHost, 'needsConfiguration'>;

export class ToolkitCliError extends Error {
  readonly enoent: boolean;

  constructor(message: string, options: { enoent?: boolean } = {}) {
    super(message);
    this.name = 'ToolkitCliError';
    this.enoent = Boolean(options.enoent);
  }
}

// Strict allowlist: never forward OPENCHAMBER_SERVICE_TOKEN or host secrets to child CLIs.
const ALLOWED_ENV_KEYS = [
  'PATH', 'HOME', 'USER', 'LOGNAME', 'TMPDIR', 'TMP', 'TEMP',
  'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ',
  'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME',
  'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT',
] as const;

const ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][AB012]/g;

export type ExecResult = {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  enoent?: boolean;
  timedOut?: boolean;
};

export type ExecRunner = (
  file: string,
  args: readonly string[],
  options: { timeoutMs: number; env: Record<string, string> },
) => Promise<ExecResult>;

export function buildChildEnv(sourceEnv: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of ALLOWED_ENV_KEYS) {
    const value = sourceEnv[key];
    if (typeof value === 'string' && value.length > 0) out[key] = value;
  }
  const home = out.HOME || os.homedir();
  const extraDirs = [path.join(home, '.local', 'bin'), path.join(home, '.opencode', 'bin')];
  const sep = path.delimiter;
  const existing = (out.PATH ?? '').split(sep).filter(Boolean);
  const merged: string[] = [];
  for (const dir of [...extraDirs, ...existing]) {
    if (!merged.includes(dir)) merged.push(dir);
  }
  out.PATH = merged.join(sep);
  return out;
}

export function parseModelCatalogStdout(stdout: string): string[] {
  const clean = stdout.replace(ANSI_RE, '');
  const seen = new Set<string>();
  for (const rawLine of clean.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (isValidBaseModel(line)) seen.add(line);
  }
  return [...seen].sort();
}

export function sanitizeCliError(binary: string, result: ExecResult): string {
  if (result.enoent) {
    if (binary === 'toolkit') {
      return "Could not find 'toolkit' on PATH. Install mv2sa/agent-toolkit and symlink bin/toolkit to ~/.local/bin/toolkit.";
    }
    return `Could not find '${binary}' on PATH.`;
  }
  if (result.timedOut) return `'${binary}' timed out before finishing.`;
  if (result.signal) return `'${binary}' was stopped by signal ${result.signal}.`;
  // Only expose safe first line (no stack dumps or secret-like strings)
  const firstLine = result.stderr
    .replace(ANSI_RE, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0 && !containsSensitiveText(l));
  if (firstLine && firstLine.length <= 220) return firstLine;
  return `'${binary}' exited with code ${result.code ?? 'unknown'}.`;
}

export class CompanionRunner {
  private readonly env: Record<string, string>;
  private readonly now: () => number;
  private readonly children = new Set<ChildProcess>();
  private readonly execFn: ExecRunner;
  private readonly serviceHost: CompanionServiceHost | undefined;
  private mutationTail: Promise<void> = Promise.resolve();
  private catalogModels: string[] = [];
  private catalogFetchedAt: number | null = null;
  private catalogError: string | null = null;
  private catalogInflight: Promise<CatalogSnapshot> | null = null;
  private statusCache: { view: GuestStatusView; ok: boolean; fetchedAt: number } | null = null;
  private statusInflight: Promise<GuestStatusView> | null = null;
  private statusGen = 0;
  private needsConfigCommitted: string | null | undefined = undefined;
  private needsConfigTarget: string | null | undefined = undefined;
  private needsConfigLoop: Promise<void> | null = null;
  private stopped = false;

  constructor(options: {
    env?: NodeJS.ProcessEnv;
    now?: () => number;
    execFn?: ExecRunner;
    serviceHost?: CompanionServiceHost;
  } = {}) {
    this.env = buildChildEnv(options.env ?? process.env);
    this.now = options.now ?? Date.now;
    this.execFn = options.execFn ?? this.defaultExec;
    this.serviceHost = options.serviceHost;
  }

  private scheduleNeedsConfiguration(message: string | null): void {
    if (!this.serviceHost || this.stopped) return;
    if (this.needsConfigLoop !== null) {
      if (this.needsConfigTarget === message) return;
      this.needsConfigTarget = message;
      return;
    }
    if (this.needsConfigTarget === undefined && this.needsConfigCommitted === message) {
      return;
    }
    this.needsConfigTarget = message;
    this.needsConfigLoop = (async () => {
      try {
        while (!this.stopped && this.needsConfigTarget !== undefined) {
          const next = this.needsConfigTarget;
          if (next === this.needsConfigCommitted) {
            this.needsConfigTarget = undefined;
            break;
          }
          try {
            await this.serviceHost!.needsConfiguration(next);
            this.needsConfigCommitted = next;
            if (this.needsConfigTarget === next) {
              this.needsConfigTarget = undefined;
            }
          } catch {
            // Fail-safe when host IPC is unavailable; keep processing if a newer target superseded `next`.
            if (this.needsConfigTarget === next) {
              this.needsConfigTarget = undefined;
              break;
            }
          }
        }
      } finally {
        this.needsConfigLoop = null;
        if (!this.stopped && this.needsConfigTarget !== undefined && this.needsConfigTarget !== this.needsConfigCommitted) {
          const pending = this.needsConfigTarget;
          this.needsConfigTarget = undefined;
          this.scheduleNeedsConfiguration(pending);
        }
      }
    })();
  }

  /** Wait for any in-flight background needsConfiguration IPC to settle. */
  async flushNeedsConfiguration(): Promise<void> {
    while (this.needsConfigLoop) {
      await this.needsConfigLoop;
    }
  }

  private updateStatusCacheIfCurrent(gen: number, toolkit: ToolkitModelsState, doctor: ToolkitDoctorState): void {
    if (this.statusGen !== gen) return;
    this.statusCache = {
      view: buildStatusView({ toolkit, doctor }),
      ok: true,
      fetchedAt: this.now(),
    };
    this.statusInflight = null;
  }

  private defaultExec: ExecRunner = (file, args, options) => new Promise((resolve) => {
    if (this.stopped) {
      resolve({ code: null, signal: 'SIGTERM', stdout: '', stderr: 'service stopping' });
      return;
    }
    let settled = false;
    const finish = (res: ExecResult) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };
    const child = execFile(
      file,
      [...args],
      {
        env: options.env,
        timeout: options.timeoutMs,
        maxBuffer: MAX_BUFFER_BYTES,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        this.children.delete(child);
        if (!error) {
          finish({ code: 0, signal: null, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
          return;
        }
        const err = error as NodeJS.ErrnoException & { killed?: boolean; signal?: NodeJS.Signals | null };
        finish({
          code: typeof err.code === 'number' ? err.code : null,
          signal: err.signal ?? null,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
          enoent: err.code === 'ENOENT',
          timedOut: Boolean(err.killed && !err.code),
        });
      },
    );
    this.children.add(child);
  });

  private async runToolkitJson(args: readonly string[], allowNonZeroJson = false): Promise<unknown> {
    const res = await this.execFn('toolkit', args, { timeoutMs: TOOLKIT_TIMEOUT_MS, env: this.env });
    if (res.code === 0 || (allowNonZeroJson && res.stdout.trim().startsWith('{'))) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(res.stdout);
      } catch {
        throw new ToolkitCliError(`Invalid JSON output from 'toolkit ${args[0] ?? ''}'.`);
      }
      this.scheduleNeedsConfiguration(null);
      return parsed;
    }
    if (res.enoent) {
      this.scheduleNeedsConfiguration(TOOLKIT_MISSING_CONFIG_MESSAGE);
    }
    throw new ToolkitCliError(sanitizeCliError('toolkit', res), { enoent: res.enoent });
  }

  async getModels(): Promise<ToolkitModelsState> {
    const raw = await this.runToolkitJson(['model', 'list']);
    return parseToolkitModelsState(raw);
  }

  async getDoctor(): Promise<ToolkitDoctorState> {
    // doctor returns exit code 1 when ok=false; stdout still holds structured JSON.
    const raw = await this.runToolkitJson(['doctor', '--skip-cli'], true);
    return parseToolkitDoctorState(raw);
  }

  async setOrClearModel(target: string, model: string | null): Promise<{
    toolkit: ToolkitModelsState;
    doctor: ToolkitDoctorState;
    changed: { target: string; model: string | null };
  }> {
    if (!isValidTarget(target)) {
      throw new Error(`Invalid target '${String(target)}'.`);
    }
    if (model !== null && !isValidModelRef(model)) {
      throw new Error(`Invalid model reference '${String(model)}'. Expected 'provider/model' or 'provider/model#variant'.`);
    }

    // Serialize mutations so rapid UI saves never race on machine.local.jsonc or opencode.json.
    const prev = this.mutationTail;
    let release!: () => void;
    this.mutationTail = new Promise<void>((r) => { release = r; });
    await prev;
    try {
      const args = model === null ? ['model', 'clear', target] : ['model', 'set', target, model];
      const raw = await this.runToolkitJson(args);
      const toolkit = parseToolkitModelsState(raw);
      const gen = ++this.statusGen;
      const doctor = await this.getDoctor();
      this.updateStatusCacheIfCurrent(gen, toolkit, doctor);
      return { toolkit, doctor, changed: { target, model } };
    } finally {
      release();
    }
  }

  getCatalogSnapshot(): CatalogSnapshot {
    const stale = this.catalogFetchedAt === null || (this.now() - this.catalogFetchedAt) > CATALOG_TTL_MS;
    return {
      models: [...this.catalogModels],
      fetchedAt: this.catalogFetchedAt,
      stale,
      loading: this.catalogInflight !== null,
      error: this.catalogError,
    };
  }

  refreshCatalog(force = false): Promise<CatalogSnapshot> {
    const snap = this.getCatalogSnapshot();
    if (!force && !snap.stale && snap.models.length > 0) {
      return Promise.resolve(snap);
    }
    if (this.catalogInflight) return this.catalogInflight;

    const job = (async (): Promise<CatalogSnapshot> => {
      try {
        const res = await this.execFn('opencode', ['models', '--standalone'], {
          timeoutMs: CATALOG_TIMEOUT_MS,
          env: this.env,
        });
        if (res.code !== 0) {
          this.catalogError = sanitizeCliError('opencode', res);
        } else {
          this.catalogModels = parseModelCatalogStdout(res.stdout);
          this.catalogFetchedAt = this.now();
          this.catalogError = null;
        }
      } catch (err) {
        this.catalogError = err instanceof Error ? err.message : 'Failed to load model catalog.';
      } finally {
        this.catalogInflight = null;
      }
      return this.getCatalogSnapshot();
    })();

    this.catalogInflight = job;
    return job;
  }

  async getState(options: { eagerCatalog?: boolean } = {}): Promise<{
    toolkit: ToolkitModelsState;
    doctor: ToolkitDoctorState;
    catalog: CatalogSnapshot;
  }> {
    const gen = ++this.statusGen;
    const [toolkit, doctor] = await Promise.all([this.getModels(), this.getDoctor()]);
    this.updateStatusCacheIfCurrent(gen, toolkit, doctor);
    const currentCatalog = this.getCatalogSnapshot();
    if (options.eagerCatalog !== false && currentCatalog.stale && !currentCatalog.loading) {
      // Kick off catalog refresh in the background when the host relies on the fallback picker.
      void this.refreshCatalog(false);
    }
    return { toolkit, doctor, catalog: this.getCatalogSnapshot() };
  }

  getStatusView(force = false): Promise<GuestStatusView> {
    if (!force && this.statusCache) {
      const ttl = this.statusCache.ok ? STATUS_TTL_MS : STATUS_ERROR_TTL_MS;
      if ((this.now() - this.statusCache.fetchedAt) <= ttl) {
        return Promise.resolve(this.statusCache.view);
      }
    }
    if (!force && this.statusInflight) return this.statusInflight;

    const gen = ++this.statusGen;
    const job = (async (): Promise<GuestStatusView> => {
      let view: GuestStatusView;
      let ok = false;
      try {
        const [toolkit, doctor] = await Promise.all([this.getModels(), this.getDoctor()]);
        view = buildStatusView({ toolkit, doctor });
        ok = true;
      } catch (err) {
        const enoent = err instanceof ToolkitCliError ? err.enoent : false;
        const message = err instanceof Error ? err.message : 'Toolkit companion service error.';
        view = buildStatusView({ error: { message, enoent } });
      }
      if (this.statusGen === gen) {
        this.statusCache = { view, ok, fetchedAt: this.now() };
      }
      return view;
    })().finally(() => {
      if (this.statusInflight === job) {
        this.statusInflight = null;
      }
    });

    this.statusInflight = job;
    return job;
  }

  stop(): void {
    this.stopped = true;
    for (const child of this.children) {
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
    }
    this.children.clear();
  }
}
