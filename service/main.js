// service/runner.ts
import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";

// contract.ts
var EXPECTED_MODEL_SCHEMA_VERSION = 1;
var TARGET_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
var MODEL_REF_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}\/[A-Za-z0-9.~_:@/+-]{1,160}(?:#[A-Za-z0-9._-]{1,64})?$/;
var BASE_MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}\/[A-Za-z0-9.~_:@/+-]{1,160}$/;
function isValidTarget(value) {
  return typeof value === "string" && TARGET_RE.test(value);
}
function isValidModelRef(value) {
  return typeof value === "string" && value === value.trim() && MODEL_REF_RE.test(value) && !value.includes("//") && !value.includes("..");
}
function isValidBaseModel(value) {
  return typeof value === "string" && value === value.trim() && BASE_MODEL_RE.test(value) && !value.includes("//") && !value.includes("..");
}
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function stringList(value) {
  if (!Array.isArray(value))
    return [];
  return value.filter((item) => typeof item === "string");
}
function parseToolkitModelsState(raw) {
  if (!isRecord(raw))
    throw new Error("Invalid toolkit model response.");
  const schemaVersion = raw.schema_version;
  if (typeof schemaVersion !== "number" || !Number.isInteger(schemaVersion)) {
    throw new Error("Toolkit CLI returned an unsupported schema_version; update mv2sa/agent-toolkit.");
  }
  if (schemaVersion !== EXPECTED_MODEL_SCHEMA_VERSION) {
    throw new Error(`Unsupported toolkit model schema_version ${schemaVersion} (expected ${EXPECTED_MODEL_SCHEMA_VERSION}).`);
  }
  const releaseId = typeof raw.release_id === "string" ? raw.release_id : null;
  const overlayPath = typeof raw.overlay_path === "string" ? raw.overlay_path : "";
  const defaultModel = typeof raw.default_model === "string" ? raw.default_model : null;
  if (!Array.isArray(raw.agents))
    throw new Error("Invalid agents list in toolkit model response.");
  const agents = [];
  for (const item of raw.agents) {
    if (!isRecord(item) || typeof item.id !== "string" || !isValidTarget(item.id))
      continue;
    const model = typeof item.model === "string" ? item.model : null;
    agents.push({
      id: item.id,
      description: typeof item.description === "string" ? item.description : "",
      mode: typeof item.mode === "string" ? item.mode : "subagent",
      model,
      inherits: model === null
    });
  }
  return {
    schema_version: schemaVersion,
    release_id: releaseId,
    overlay_path: overlayPath,
    default_model: defaultModel,
    agents
  };
}
function parseToolkitDoctorState(raw) {
  if (!isRecord(raw) || typeof raw.ok !== "boolean") {
    throw new Error("Invalid toolkit doctor response.");
  }
  const infoRaw = isRecord(raw.info) ? raw.info : {};
  return {
    ok: raw.ok,
    issues: stringList(raw.issues),
    warnings: stringList(raw.warnings),
    info: {
      release_id: typeof infoRaw.release_id === "string" ? infoRaw.release_id : null,
      effective_skills: stringList(infoRaw.effective_skills),
      discovered_agents: stringList(infoRaw.discovered_agents)
    }
  };
}

// service/runner.ts
var TOOLKIT_TIMEOUT_MS = 15000;
var CATALOG_TIMEOUT_MS = 30000;
var CATALOG_TTL_MS = 5 * 60 * 1000;
var MAX_BUFFER_BYTES = 4 * 1024 * 1024;
var ALLOWED_ENV_KEYS = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TZ",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME",
  "XDG_STATE_HOME",
  "SYSTEMROOT",
  "WINDIR",
  "COMSPEC",
  "PATHEXT"
];
var ANSI_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][AB012]/g;
function buildChildEnv(sourceEnv = process.env) {
  const out = {};
  for (const key of ALLOWED_ENV_KEYS) {
    const value = sourceEnv[key];
    if (typeof value === "string" && value.length > 0)
      out[key] = value;
  }
  const home = out.HOME || os.homedir();
  const extraDirs = [path.join(home, ".local", "bin"), path.join(home, ".opencode", "bin")];
  const sep = path.delimiter;
  const existing = (out.PATH ?? "").split(sep).filter(Boolean);
  const merged = [];
  for (const dir of [...extraDirs, ...existing]) {
    if (!merged.includes(dir))
      merged.push(dir);
  }
  out.PATH = merged.join(sep);
  return out;
}
function parseModelCatalogStdout(stdout) {
  const clean = stdout.replace(ANSI_RE, "");
  const seen = new Set;
  for (const rawLine of clean.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (isValidBaseModel(line))
      seen.add(line);
  }
  return [...seen].sort();
}
function sanitizeCliError(binary, result) {
  if (result.enoent) {
    if (binary === "toolkit") {
      return "Could not find 'toolkit' on PATH. Install mv2sa/agent-toolkit and symlink bin/toolkit to ~/.local/bin/toolkit.";
    }
    return `Could not find '${binary}' on PATH.`;
  }
  if (result.timedOut)
    return `'${binary}' timed out before finishing.`;
  if (result.signal)
    return `'${binary}' was stopped by signal ${result.signal}.`;
  const firstLine = result.stderr.replace(ANSI_RE, "").split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 0 && !/bearer|token|secret|password|key=/i.test(l));
  if (firstLine && firstLine.length <= 220)
    return firstLine;
  return `'${binary}' exited with code ${result.code ?? "unknown"}.`;
}

class CompanionRunner {
  env;
  now;
  children = new Set;
  execFn;
  mutationTail = Promise.resolve();
  catalogModels = [];
  catalogFetchedAt = null;
  catalogError = null;
  catalogInflight = null;
  stopped = false;
  constructor(options = {}) {
    this.env = buildChildEnv(options.env ?? process.env);
    this.now = options.now ?? Date.now;
    this.execFn = options.execFn ?? this.defaultExec;
  }
  defaultExec = (file, args, options) => new Promise((resolve) => {
    if (this.stopped) {
      resolve({ code: null, signal: "SIGTERM", stdout: "", stderr: "service stopping" });
      return;
    }
    let settled = false;
    const finish = (res) => {
      if (settled)
        return;
      settled = true;
      resolve(res);
    };
    const child = execFile(file, [...args], {
      env: options.env,
      timeout: options.timeoutMs,
      maxBuffer: MAX_BUFFER_BYTES,
      windowsHide: true
    }, (error, stdout, stderr) => {
      this.children.delete(child);
      if (!error) {
        finish({ code: 0, signal: null, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
        return;
      }
      const err = error;
      finish({
        code: typeof err.code === "number" ? err.code : null,
        signal: err.signal ?? null,
        stdout: String(stdout ?? ""),
        stderr: String(stderr ?? ""),
        enoent: err.code === "ENOENT",
        timedOut: Boolean(err.killed && !err.code)
      });
    });
    this.children.add(child);
  });
  async runToolkitJson(args, allowNonZeroJson = false) {
    const res = await this.execFn("toolkit", args, { timeoutMs: TOOLKIT_TIMEOUT_MS, env: this.env });
    if (res.code === 0 || allowNonZeroJson && res.stdout.trim().startsWith("{")) {
      try {
        return JSON.parse(res.stdout);
      } catch {
        throw new Error(`Invalid JSON output from 'toolkit ${args[0] ?? ""}'.`);
      }
    }
    throw new Error(sanitizeCliError("toolkit", res));
  }
  async getModels() {
    const raw = await this.runToolkitJson(["model", "list"]);
    return parseToolkitModelsState(raw);
  }
  async getDoctor() {
    const raw = await this.runToolkitJson(["doctor", "--skip-cli"], true);
    return parseToolkitDoctorState(raw);
  }
  async setOrClearModel(target, model) {
    if (!isValidTarget(target)) {
      throw new Error(`Invalid target '${String(target)}'.`);
    }
    if (model !== null && !isValidModelRef(model)) {
      throw new Error(`Invalid model reference '${String(model)}'. Expected 'provider/model' or 'provider/model#variant'.`);
    }
    const prev = this.mutationTail;
    let release;
    this.mutationTail = new Promise((r) => {
      release = r;
    });
    await prev;
    try {
      const args = model === null ? ["model", "clear", target] : ["model", "set", target, model];
      const raw = await this.runToolkitJson(args);
      const toolkit = parseToolkitModelsState(raw);
      const doctor = await this.getDoctor();
      return { toolkit, doctor, changed: { target, model } };
    } finally {
      release();
    }
  }
  getCatalogSnapshot() {
    const stale = this.catalogFetchedAt === null || this.now() - this.catalogFetchedAt > CATALOG_TTL_MS;
    return {
      models: [...this.catalogModels],
      fetchedAt: this.catalogFetchedAt,
      stale,
      loading: this.catalogInflight !== null,
      error: this.catalogError
    };
  }
  refreshCatalog(force = false) {
    const snap = this.getCatalogSnapshot();
    if (!force && !snap.stale && snap.models.length > 0) {
      return Promise.resolve(snap);
    }
    if (this.catalogInflight)
      return this.catalogInflight;
    const job = (async () => {
      try {
        const res = await this.execFn("opencode", ["models", "--standalone"], {
          timeoutMs: CATALOG_TIMEOUT_MS,
          env: this.env
        });
        if (res.code !== 0) {
          this.catalogError = sanitizeCliError("opencode", res);
        } else {
          this.catalogModels = parseModelCatalogStdout(res.stdout);
          this.catalogFetchedAt = this.now();
          this.catalogError = null;
        }
      } catch (err) {
        this.catalogError = err instanceof Error ? err.message : "Failed to load model catalog.";
      } finally {
        this.catalogInflight = null;
      }
      return this.getCatalogSnapshot();
    })();
    this.catalogInflight = job;
    return job;
  }
  async getState() {
    const [toolkit, doctor] = await Promise.all([this.getModels(), this.getDoctor()]);
    const currentCatalog = this.getCatalogSnapshot();
    if (currentCatalog.stale && !currentCatalog.loading) {
      this.refreshCatalog(false);
    }
    return { toolkit, doctor, catalog: this.getCatalogSnapshot() };
  }
  stop() {
    this.stopped = true;
    for (const child of this.children) {
      try {
        child.kill("SIGTERM");
      } catch {}
    }
    this.children.clear();
  }
}

// service/server.ts
import crypto from "node:crypto";
import http from "node:http";
var MAX_BODY_BYTES = 8 * 1024;
function authorized(header, expectedToken) {
  if (!header || !header.startsWith("Bearer "))
    return false;
  const supplied = header.slice(7);
  const a = Buffer.from(supplied, "utf8");
  const b = Buffer.from(expectedToken, "utf8");
  if (a.length !== b.length)
    return false;
  return crypto.timingSafeEqual(a, b);
}
function sendJson(res, status, body) {
  if (res.headersSent || res.destroyed)
    return;
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store"
  });
  res.end(JSON.stringify(body));
}

class PayloadTooLargeError extends Error {
}

class InvalidJsonError extends Error {
}
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const contentLength = Number(req.headers["content-length"]);
    if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
      req.resume();
      reject(new PayloadTooLargeError("Request body too large."));
      return;
    }
    const chunks = [];
    let total = 0;
    let overflow = false;
    req.on("data", (chunk) => {
      if (overflow)
        return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > MAX_BODY_BYTES) {
        overflow = true;
        chunks.length = 0;
        return;
      }
      chunks.push(buf);
    });
    req.on("error", (err) => reject(err));
    req.on("end", () => {
      if (overflow) {
        reject(new PayloadTooLargeError("Request body too large."));
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        reject(new InvalidJsonError("Request body must be valid JSON."));
        return;
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        reject(new InvalidJsonError("Request body must be a JSON object."));
        return;
      }
      resolve(parsed);
    });
  });
}
function createCompanionServer(options) {
  const { runner, token } = options;
  return http.createServer((req, res) => {
    (async () => {
      if (!authorized(req.headers.authorization, token)) {
        sendJson(res, 401, { error: "unauthorized" });
        return;
      }
      let url;
      try {
        url = new URL(req.url ?? "/", "http://127.0.0.1");
      } catch {
        sendJson(res, 400, { error: "invalid request url" });
        return;
      }
      if (req.method === "GET" && url.pathname === "/health") {
        sendJson(res, 200, { ok: true });
        return;
      }
      if (req.method === "GET" && url.pathname === "/state") {
        const state = await runner.getState();
        sendJson(res, 200, state);
        return;
      }
      if (req.method === "GET" && url.pathname === "/catalog") {
        const force = url.searchParams.get("refresh") === "1";
        const catalog = await runner.refreshCatalog(force);
        sendJson(res, 200, catalog);
        return;
      }
      if (req.method === "POST" && url.pathname === "/model") {
        const body = await readJsonBody(req);
        const keys = Object.keys(body);
        if (keys.some((k) => k !== "target" && k !== "model")) {
          sendJson(res, 400, { error: "unexpected fields in request body" });
          return;
        }
        const target = body.target;
        const model = body.model;
        if (!isValidTarget(target)) {
          sendJson(res, 400, { error: "invalid target" });
          return;
        }
        if (model !== null && !isValidModelRef(model)) {
          sendJson(res, 400, { error: "invalid model reference (expected 'provider/model' or 'provider/model#variant')" });
          return;
        }
        const updated = await runner.setOrClearModel(target, model);
        sendJson(res, 200, updated);
        return;
      }
      if (url.pathname === "/health" || url.pathname === "/state" || url.pathname === "/catalog" || url.pathname === "/model") {
        sendJson(res, 405, { error: "method not allowed" });
        return;
      }
      sendJson(res, 404, { error: "not found" });
    })().catch((error) => {
      if (error instanceof PayloadTooLargeError) {
        sendJson(res, 413, { error: error.message });
      } else if (error instanceof InvalidJsonError) {
        sendJson(res, 400, { error: error.message });
      } else {
        const message = error instanceof Error ? error.message : "Toolkit companion service error.";
        sendJson(res, 502, { error: message });
      }
    });
  });
}

// service/main.ts
var port = Number(process.env.OPENCHAMBER_SERVICE_PORT);
var token = process.env.OPENCHAMBER_SERVICE_TOKEN ?? "";
if (!Number.isInteger(port) || port < 1 || port > 65535 || !token) {
  throw new Error("OpenChamber service configuration unavailable.");
}
var runner = new CompanionRunner;
var server = createCompanionServer({ runner, token });
var shutdown = () => {
  runner.stop();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2500).unref();
};
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
server.listen(port, "127.0.0.1");
