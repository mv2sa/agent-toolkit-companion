// node_modules/@openchamber/sdk/dist/scrollbar-style.js
var GUEST_SCROLLING_ATTRIBUTE = "data-oc-scrolling";
var GUEST_SCROLLBAR_CSS = `
:root {
  /* Quiet at rest like the app's own thumbs; hover gives a clear grab target. */
  --oc-scrollbar-thumb: color-mix(in srgb, var(--oc-muted, currentColor) 18%, transparent);
  --oc-scrollbar-thumb-hover: color-mix(in srgb, var(--oc-muted, currentColor) 36%, transparent);
  scrollbar-gutter: stable;
}
* {
  scrollbar-width: thin;
  scrollbar-color: transparent transparent;
}
:hover, [${GUEST_SCROLLING_ATTRIBUTE}] {
  scrollbar-color: var(--oc-scrollbar-thumb) transparent;
}
/* Chromium's standard scrollbar properties otherwise override its pseudo-elements. */
@supports selector(::-webkit-scrollbar) {
  *, :hover, [${GUEST_SCROLLING_ATTRIBUTE}] { scrollbar-width: auto; scrollbar-color: auto; }
  ::-webkit-scrollbar { width: 6px; height: 6px; background: transparent; }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-thumb {
    background: transparent;
    border-radius: 999px;
    min-width: 24px;
    min-height: 24px;
  }
  :hover::-webkit-scrollbar-thumb, [${GUEST_SCROLLING_ATTRIBUTE}]::-webkit-scrollbar-thumb { background: var(--oc-scrollbar-thumb); }
  ::-webkit-scrollbar-thumb:hover { background: var(--oc-scrollbar-thumb-hover); }
  ::-webkit-scrollbar-corner { background: transparent; }
  ::-webkit-scrollbar-button { display: none; width: 0; height: 0; }
}
@media (forced-colors: active) {
  *, :hover, [${GUEST_SCROLLING_ATTRIBUTE}] { scrollbar-color: auto; }
  ::-webkit-scrollbar-thumb, ::-webkit-scrollbar-thumb:hover { background: CanvasText; }
}
`;
function installGuestScrollbarActivity(doc) {
  const root = doc.documentElement;
  if (root.hasAttribute("data-oc-scrollbar-activity"))
    return;
  root.setAttribute("data-oc-scrollbar-activity", "");
  const timers = new WeakMap;
  doc.addEventListener("scroll", (event) => {
    const target = event.target === doc ? root : event.target;
    if (!(target instanceof Element))
      return;
    if (!target.hasAttribute("data-oc-scrolling"))
      target.setAttribute("data-oc-scrolling", "");
    const pending = timers.get(target);
    if (pending !== undefined)
      clearTimeout(pending);
    timers.set(target, setTimeout(() => {
      timers.delete(target);
      target.removeAttribute("data-oc-scrolling");
    }, 1000));
  }, { capture: true, passive: true });
}
var GUEST_SCROLLBAR_SCRIPT = `(${installGuestScrollbarActivity.toString()})(document);`;
// node_modules/@openchamber/sdk/dist/manifest.js
var GUEST_PROVIDER_LOGO_BYTES_MAX = 1024 * 1024;
var TRACKER_URL_TOKENS = ["{id}", "{segment}", "{segments+}"];
var TRACKER_URL_TOKEN_SET = new Set(TRACKER_URL_TOKENS);
// node_modules/@openchamber/sdk/dist/session-events.js
var GUEST_SESSION_EVENT_TYPES = [
  "turn-finished",
  "turn-failed",
  "permission-asked",
  "question-asked",
  "turn-started",
  "session-created",
  "session-archived",
  "session-deleted"
];
var SESSION_EVENTS_IDLE_MS = 10 * 60000;
var EVENT_TYPES = new Set(GUEST_SESSION_EVENT_TYPES);
// node_modules/@openchamber/sdk/dist/service-host.js
var SERVICE_HOST_PATH = "/service/call";
var OPENCHAMBER_HOST_CALLBACK_URL_ENV = "OPENCHAMBER_HOST_CALLBACK_URL";
var SERVICE_HOST_TIMEOUT_MS = 30000;
var SERVICE_SCHEDULE_PATH = "/schedule";
var SERVICE_SCHEDULE_WIRE_VERSION = 1;
var SERVICE_SCHEDULE_IDLE_MS = 10 * 60000;
var readServiceScheduleRequest = (body) => {
  let wire;
  try {
    wire = JSON.parse(body);
  } catch {
    return null;
  }
  if (Object(wire) !== wire || wire === null)
    return null;
  const { v, requestId, id, at } = wire;
  if (v !== SERVICE_SCHEDULE_WIRE_VERSION)
    return null;
  if (String(requestId) !== requestId || requestId.length === 0)
    return null;
  if (String(id) !== id || id.length === 0)
    return null;
  if (!Number.isFinite(at))
    return null;
  return { v: SERVICE_SCHEDULE_WIRE_VERSION, requestId, id, at: Number(at) };
};
var MENTIONS_IDLE_MS = 10 * 60000;
class ServiceHostError extends Error {
  code;
  status;
  constructor(message, code, status) {
    super(message);
    this.name = "ServiceHostError";
    this.code = code;
    this.status = status;
  }
}
var createServiceHost = ({ env }) => {
  const call = async (method, input) => {
    const base = env[OPENCHAMBER_HOST_CALLBACK_URL_ENV];
    const token = env.OPENCHAMBER_SERVICE_TOKEN;
    if (!base || !token)
      throw new ServiceHostError("This service was not started by OpenChamber.", "HOST_UNAVAILABLE", 0);
    let response;
    try {
      response = await fetch(`${base.replace(/\/+$/, "")}${SERVICE_HOST_PATH}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ method, input }),
        signal: AbortSignal.timeout(SERVICE_HOST_TIMEOUT_MS)
      });
    } catch {
      throw new ServiceHostError("OpenChamber did not answer.", "HOST_UNAVAILABLE", 0);
    }
    const body = await response.json().catch(() => null);
    if (response.ok && body?.result !== undefined)
      return body.result;
    throw new ServiceHostError(body?.error?.message ?? `OpenChamber answered HTTP ${response.status}.`, body?.error?.code ?? "HOST_UNAVAILABLE", response.status);
  };
  return {
    sessions: {
      start: (input) => call("sessions.start", input),
      send: (sessionId, prompt) => call("sessions.send", { sessionId, prompt }),
      retry: (sessionId) => call("sessions.retry", { sessionId }),
      status: (sessionId) => call("sessions.status", { sessionId }),
      lastReply: (sessionId) => call("sessions.lastReply", { sessionId }),
      stop: (sessionId) => call("sessions.stop", { sessionId }),
      answerPermission: (sessionId, requestId, answer) => call("sessions.answerPermission", { sessionId, requestId, ...answer }),
      answerForm: (sessionId, formId, values, message) => call("sessions.answerForm", { sessionId, formId, values, ...message === undefined ? {} : { message } })
    },
    setInstructions: (directory, text) => call("instructions.set", { directory, text }),
    emit: (topic, data) => call("panels.emit", { topic, data }),
    readSettings: () => call("settings.read", {}).then(({ settings }) => settings),
    readLocale: () => call("locale.read", {}).then(({ locale }) => locale),
    opencodePlugin: {
      getOptions: () => call("opencodePlugin.getOptions", {}),
      setOptions: (options, update) => {
        const input = { options };
        if (update?.unset !== undefined)
          input.unset = update.unset;
        if (update?.replace !== undefined)
          input.replace = update.replace;
        return call("opencodePlugin.setOptions", input);
      }
    },
    needsConfiguration: (message) => call("status.set", { needsConfiguration: message }),
    setMark: (target, mark) => call("marks.set", { target, mark }),
    notify: (input) => call("notifications.send", input),
    providerAccounts: {
      list: () => call("providerAccounts.list", {}).then(({ providers }) => providers),
      activate: (input) => call("providerAccounts.activate", input)
    }
  };
};
// node_modules/@openchamber/sdk/dist/file-editor.js
var patternExpressions = new Map;
// node_modules/@openchamber/sdk/dist/opencode-plugin.js
var RESERVED_OPTION_KEYS = new Set(["prototype", "constructor"]);
// node_modules/@openchamber/sdk/dist/contract.js
var GUEST_FILE_STAT_KINDS = ["file", "directory", "other", "missing"];
var GUEST_GENERATE_LATE_KEEP_MS = 60 * 60000;
var HOST_REQUEST_ERROR_CODES = [
  "HOST_UNAVAILABLE",
  "HOST_TIMEOUT",
  "HOST_REJECTED",
  "DISCONNECTED",
  "DISABLED",
  "BAD_PATH",
  "NO_INTEGRATION",
  "NO_SERVICE",
  "SERVICE_FAILED",
  "REQUEST_FAILED",
  "RESPONSE_TOO_LARGE",
  "NO_SESSION",
  "SESSION_BUSY",
  "NOT_GRANTED",
  "NO_DIRECTORY",
  "NOT_FOUND",
  "FILE_TOO_LARGE",
  "DENIED",
  "NO_MODEL",
  "MODEL_FAILED",
  "TOO_MANY_NOTIFICATIONS",
  "UNSUPPORTED"
];
var SERVICE_STATUS_VALUES = ["stopped", "starting", "ready", "failed"];
var hostRequestErrorCodeSet = new Set(HOST_REQUEST_ERROR_CODES);
var serviceStatusSet = new Set(SERVICE_STATUS_VALUES);
var fileStatKindSet = new Set(GUEST_FILE_STAT_KINDS);
var HOST_PUSH_TYPES = new Set([
  "workspace",
  "shells",
  "knowledge",
  "workflow-runs",
  "ready",
  "directory",
  "session",
  "connection",
  "settings",
  "opencode-plugin-options",
  "session-lifecycle",
  "item",
  "resolve",
  "action",
  "service-event",
  "status-control-event",
  "popover-closed",
  "file-open",
  "file-snapshot",
  "file-saved",
  "generate-late",
  "microphone-audio",
  "microphone-ended"
]);
// node_modules/@openchamber/sdk/dist/service-providers.js
var BROWSER_CONTROL_ACTIONS = [
  "browser.open",
  "browser.snapshot",
  "browser.click",
  "browser.type",
  "browser.select",
  "browser.scroll",
  "browser.back",
  "browser.forward",
  "browser.inspect",
  "browser.capture",
  "browser.resize",
  "browser.close"
];
var BROWSER_PROVIDER_IDLE_MS = 10 * 60000;
var CONTROL_ACTIONS = new Set(BROWSER_CONTROL_ACTIONS);
var SOURCE_CONTROL_PROVIDER_IDLE_MS = 10 * 60000;
var OPENCHAMBER_SERVICE_DATA_DIR = "OPENCHAMBER_SERVICE_DATA_DIR";
var NOTIFICATIONS_PROVIDER_IDLE_MS = 10 * 60000;
var TRACKER_PROVIDER_IDLE_MS = 10 * 60000;
var QUOTA_PROVIDER_IDLE_MS = 10 * 60000;
// node_modules/@openchamber/sdk/dist/service-surface.js
var SURFACE_CONTROLLERS = ["none", "agent", "user"];
var CONTROLLERS = new Set(SURFACE_CONTROLLERS);
// service/runner.ts
import crypto2 from "node:crypto";
import { execFile } from "node:child_process";
import fs2 from "node:fs/promises";
import os from "node:os";
import path2 from "node:path";

// contract.ts
var EXPECTED_MODEL_SCHEMA_VERSION = 1;
var STATUS_SUMMARY_MAX = 60;
var STATUS_RECHECK_CONTROL_ID = "recheck";
var SETTING_TOOLKIT_PATH_ID = "toolkit-path";
var SETTING_DOCTOR_ALERTS_ID = "doctor-alerts";
var SCHEDULE_DOCTOR_CHECK_ID = "doctor-check";
var DOCTOR_ALERT_NOTIFICATION_TAG = "toolkit-doctor";
var TOOLKIT_PATH_MAX = 1024;
var NOTIFY_TITLE_MAX = 120;
var NOTIFY_BODY_MAX = 500;
var STATUS_VALUE_MAX = 80;
var STATUS_NOTE_MAX = 300;
var STATUS_ISSUES_DISPLAY_MAX = 4;
var STATUS_WARNINGS_DISPLAY_MAX = 3;
var CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
var SHELL_META_RE = /[;&|$`<>()\[\]{}*?!~'"\\#%\s]/;
var SAFE_ABS_POSIX_PATH_RE = /^\/[A-Za-z0-9._+-]+(?:\/[A-Za-z0-9._+-]+)*$/;
var ANSI_ESCAPE_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][AB012]/g;
var RELEASE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
var SECRET_PATTERN_RE = new RegExp([
  String.raw`\bbearer\s+\S+`,
  String.raw`\bbasic\s+[A-Za-z0-9+/=]{8,}`,
  String.raw`["'\x60]?\b(?:api[_-]?key|apikey|access[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|private[_-]?key|secret[_-]?key|secret|token|password|passwd|pwd|authorization|auth[_-]?header|credential|cookie|x-api-key|session[_-]?id)\b["'\x60]?\s*[:=]\s*["'\x60]?[^\s,"'\x60}\]]+`,
  String.raw`\b(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[A-Za-z0-9-]+|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,})\b`,
  String.raw`-----BEGIN\s+[A-Z0-9 ]*PRIVATE KEY-----`,
  String.raw`[a-z][a-z0-9+.-]*:\/\/[^/\s@]+:[^/\s@]+@`
].join("|"), "i");
var FILE_URL_RE = /\bfile:\/\/[^\s'"`)\]}]+/gi;
var UNC_PATH_RE = /(^|[\s'"`(\[{:=])\\\\[^\s'"`)\]}]+/g;
var WINDOWS_PATH_RE = /(^|[\s'"`(\[{:=])[A-Za-z]:[\\/][^\s'"`)\]}]+/g;
var UNIX_PATH_RE = /(^|[\s'"`(\[{:=])(?:~\/[A-Za-z0-9._~+-]+(?:\/[A-Za-z0-9._~+-]+)*|\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._~+-]+)+\/?)/g;
var AMBIGUOUS_PATH_RE = /(?:\bfile:|(?:^|[\s'"`(\[{:=\\/])\.\.(?:[\\/]|$)|\\|[A-Za-z]:[\\/]|(?:^|[\s'"`(\[{:=])(?:~\/|\/[A-Za-z0-9._-]+))/i;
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
function clampText(text, maxLen) {
  if (text.length <= maxLen)
    return text;
  if (maxLen <= 1)
    return text.slice(0, maxLen);
  return `${text.slice(0, maxLen - 1).trimEnd()}…`;
}
function basenameOf(rawPath) {
  const withoutQuery = rawPath.split(/[?#]/, 1)[0] ?? rawPath;
  const trimmed = withoutQuery.replace(/[\\/]+$/, "");
  const parts = trimmed.split(/[\\/]/).filter(Boolean);
  const base = parts[parts.length - 1] ?? "";
  if (!base || base === "~" || base === "." || base === "..")
    return "path";
  return base;
}
function containsSensitiveText(raw) {
  const stripped = raw.replace(ANSI_ESCAPE_RE, "");
  return SECRET_PATTERN_RE.test(stripped);
}
function sanitizeReleaseId(raw, maxLen = STATUS_VALUE_MAX) {
  if (typeof raw !== "string")
    return null;
  const clean = raw.replace(ANSI_ESCAPE_RE, "").trim();
  if (!clean || clean.includes("..") || !RELEASE_ID_RE.test(clean) || containsSensitiveText(clean)) {
    return null;
  }
  return clampText(clean, maxLen);
}
function sanitizeStatusText(raw, maxLen = STATUS_NOTE_MAX) {
  const stripped = raw.replace(ANSI_ESCAPE_RE, "").replace(/\s+/g, " ").trim();
  if (!stripped)
    return "Toolkit status notice.";
  if (containsSensitiveText(stripped)) {
    return clampText("Sensitive detail redacted; run toolkit doctor locally.", maxLen);
  }
  const withoutFileUrls = stripped.replace(FILE_URL_RE, (match) => basenameOf(match.slice("file://".length)));
  const withoutUnc = withoutFileUrls.replace(UNC_PATH_RE, (match, prefix) => {
    const pathPart = match.slice(prefix.length);
    return `${prefix}${basenameOf(pathPart)}`;
  });
  const withoutWin = withoutUnc.replace(WINDOWS_PATH_RE, (match, prefix) => {
    const pathPart = match.slice(prefix.length);
    return `${prefix}${basenameOf(pathPart)}`;
  });
  const withoutUnix = withoutWin.replace(UNIX_PATH_RE, (match, prefix) => {
    const pathPart = match.slice(prefix.length);
    return `${prefix}${basenameOf(pathPart)}`;
  });
  const clean = withoutUnix.replace(/\s+/g, " ").trim();
  if (!clean)
    return "Toolkit status notice.";
  if (AMBIGUOUS_PATH_RE.test(clean)) {
    return clampText("Toolkit diagnostic detail omitted; run toolkit doctor locally.", maxLen);
  }
  return clampText(clean, maxLen);
}
function countActiveModelOverrides(toolkit) {
  const defaultOverride = toolkit.default_model !== null;
  const specialistOverrides = toolkit.agents.filter((agent) => agent.model !== null).length;
  return {
    total: (defaultOverride ? 1 : 0) + specialistOverrides,
    defaultOverride,
    specialistOverrides,
    specialistTotal: toolkit.agents.length
  };
}
function buildStatusSummary(input) {
  if (input.error) {
    return clampText(input.error.enoent ? "Toolkit CLI not found" : "Toolkit unavailable", STATUS_SUMMARY_MAX);
  }
  const doctor = input.doctor;
  if (!doctor)
    return "Toolkit status unknown";
  if (!doctor.ok) {
    const count = doctor.issues.length;
    return clampText(count > 0 ? `${count} doctor issue${count === 1 ? "" : "s"}` : "Doctor unhealthy", STATUS_SUMMARY_MAX);
  }
  if (doctor.warnings.length > 0) {
    const count = doctor.warnings.length;
    return clampText(`${count} doctor warning${count === 1 ? "" : "s"}`, STATUS_SUMMARY_MAX);
  }
  const release = sanitizeReleaseId(input.releaseId, STATUS_SUMMARY_MAX);
  if (!release)
    return "Healthy";
  const suffix = " · Healthy";
  if (release.length + suffix.length <= STATUS_SUMMARY_MAX) {
    return `${release}${suffix}`;
  }
  return `${clampText(release, STATUS_SUMMARY_MAX - suffix.length)}${suffix}`;
}
function buildStatusView(input) {
  const controls = [
    { kind: "button", id: STATUS_RECHECK_CONTROL_ID, label: "Recheck" }
  ];
  if (input.error || !input.toolkit || !input.doctor) {
    const enoent = Boolean(input.error?.enoent);
    const noteText = enoent ? "Could not find 'toolkit' on PATH. Install mv2sa/agent-toolkit and expose bin/toolkit on PATH." : sanitizeStatusText(input.error?.message ?? "Toolkit companion service is unavailable.", STATUS_NOTE_MAX);
    return {
      rows: [
        {
          kind: "line",
          id: "health",
          label: "Doctor",
          dot: "error",
          badge: { label: enoent ? "Not found" : "Unavailable", tone: "error" }
        },
        {
          kind: "note",
          id: "status-error",
          text: noteText,
          tone: "error"
        }
      ],
      controls,
      summary: buildStatusSummary({ error: input.error ?? { message: noteText } })
    };
  }
  const { toolkit, doctor } = input;
  const rawRelease = toolkit.release_id ?? doctor.info.release_id ?? null;
  const releaseValue = sanitizeReleaseId(rawRelease, STATUS_VALUE_MAX);
  const overrides = countActiveModelOverrides(toolkit);
  let healthRow;
  if (!doctor.ok) {
    const count = doctor.issues.length;
    healthRow = {
      kind: "line",
      id: "health",
      label: "Doctor",
      dot: "error",
      badge: {
        label: count > 0 ? `${count} issue${count === 1 ? "" : "s"}` : "Unhealthy",
        tone: "error"
      }
    };
  } else if (doctor.warnings.length > 0) {
    const count = doctor.warnings.length;
    healthRow = {
      kind: "line",
      id: "health",
      label: "Doctor",
      dot: "warning",
      badge: {
        label: `${count} warning${count === 1 ? "" : "s"}`,
        tone: "warning"
      }
    };
  } else {
    healthRow = {
      kind: "line",
      id: "health",
      label: "Doctor",
      dot: "success",
      badge: { label: "Healthy", tone: "success" }
    };
  }
  let overrideTooltip;
  if (overrides.total === 0) {
    overrideTooltip = "All targets inherit the active session model";
  } else if (overrides.defaultOverride && overrides.specialistOverrides === 0) {
    overrideTooltip = "Default session model";
  } else if (!overrides.defaultOverride) {
    overrideTooltip = `${overrides.specialistOverrides} of ${overrides.specialistTotal} specialist${overrides.specialistTotal === 1 ? "" : "s"}`;
  } else {
    overrideTooltip = `Default model and ${overrides.specialistOverrides} of ${overrides.specialistTotal} specialist${overrides.specialistTotal === 1 ? "" : "s"}`;
  }
  const rows = [
    healthRow,
    {
      kind: "line",
      id: "release",
      label: "Release",
      value: releaseValue ?? "Not installed",
      ...releaseValue ? {} : { valueTone: "muted" }
    },
    {
      kind: "line",
      id: "overrides",
      label: "Model overrides",
      value: `${overrides.total} active`,
      valueTone: overrides.total > 0 ? "info" : "muted",
      tooltip: clampText(overrideTooltip, 200)
    }
  ];
  const displayedIssues = doctor.issues.slice(0, STATUS_ISSUES_DISPLAY_MAX);
  for (let index = 0;index < displayedIssues.length; index += 1) {
    rows.push({
      kind: "note",
      id: `issue-${index + 1}`,
      text: sanitizeStatusText(displayedIssues[index], STATUS_NOTE_MAX),
      tone: "error"
    });
  }
  const displayedWarnings = doctor.warnings.slice(0, STATUS_WARNINGS_DISPLAY_MAX);
  for (let index = 0;index < displayedWarnings.length; index += 1) {
    rows.push({
      kind: "note",
      id: `warning-${index + 1}`,
      text: sanitizeStatusText(displayedWarnings[index], STATUS_NOTE_MAX),
      tone: "warning"
    });
  }
  const hiddenCount = doctor.issues.length - displayedIssues.length + (doctor.warnings.length - displayedWarnings.length);
  if (hiddenCount > 0) {
    rows.push({
      kind: "note",
      id: "more-notes",
      text: `+${hiddenCount} more item${hiddenCount === 1 ? "" : "s"}; open Agent Toolkit for full doctor details.`,
      tone: "muted"
    });
  }
  return {
    rows,
    controls,
    summary: buildStatusSummary({ releaseId: rawRelease, doctor })
  };
}
function validateToolkitPathSyntax(raw) {
  if (typeof raw !== "string") {
    return { ok: false, error: "Configured 'toolkit-path' must be an absolute executable path." };
  }
  if (CONTROL_CHAR_RE.test(raw)) {
    return { ok: false, error: "Configured 'toolkit-path' contains disallowed control characters." };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { ok: false, error: "Configured 'toolkit-path' cannot be empty." };
  }
  if (trimmed.length > TOOLKIT_PATH_MAX) {
    return { ok: false, error: "Configured 'toolkit-path' exceeds the maximum allowed path length." };
  }
  if (SHELL_META_RE.test(trimmed)) {
    return { ok: false, error: "Configured 'toolkit-path' contains disallowed shell metacharacters or whitespace." };
  }
  if (!trimmed.startsWith("/")) {
    return { ok: false, error: "Configured 'toolkit-path' must be an absolute path starting with '/'." };
  }
  if (trimmed.endsWith("/") || trimmed.includes("//")) {
    return { ok: false, error: "Configured 'toolkit-path' must point directly to an executable file." };
  }
  const segments = trimmed.split("/").slice(1);
  if (segments.length === 0 || segments.some((segment) => segment === "." || segment === "..")) {
    return { ok: false, error: "Configured 'toolkit-path' must not contain '.' or '..' path traversal segments." };
  }
  if (!SAFE_ABS_POSIX_PATH_RE.test(trimmed)) {
    return { ok: false, error: "Configured 'toolkit-path' contains unsupported path characters." };
  }
  return { ok: true, path: trimmed };
}
function parseCompanionSettings(raw) {
  const settings = raw && typeof raw === "object" ? raw : {};
  const doctorAlerts = settings[SETTING_DOCTOR_ALERTS_ID] === "true";
  const rawPath = settings[SETTING_TOOLKIT_PATH_ID];
  if (typeof rawPath !== "string") {
    return { toolkitPath: null, toolkitPathError: null, doctorAlerts };
  }
  if (CONTROL_CHAR_RE.test(rawPath)) {
    return {
      toolkitPath: null,
      toolkitPathError: "Configured 'toolkit-path' contains disallowed control characters.",
      doctorAlerts
    };
  }
  if (rawPath.trim().length === 0) {
    return { toolkitPath: null, toolkitPathError: null, doctorAlerts };
  }
  const validated = validateToolkitPathSyntax(rawPath);
  if (!validated.ok) {
    return { toolkitPath: null, toolkitPathError: validated.error, doctorAlerts };
  }
  return { toolkitPath: validated.path, toolkitPathError: null, doctorAlerts };
}
function buildDoctorAlertNotification(doctor) {
  const sanitizedIssues = doctor.issues.map((issue) => sanitizeStatusText(issue, 160)).filter((issue) => issue.length > 0);
  const count = doctor.issues.length;
  const title = clampText(count > 0 ? `Doctor found ${count} configuration issue${count === 1 ? "" : "s"}` : "Toolkit doctor detected configuration drift", NOTIFY_TITLE_MAX);
  let body;
  if (sanitizedIssues.length === 0) {
    body = "Open Agent Toolkit to inspect toolkit doctor details.";
  } else {
    const shown = sanitizedIssues.slice(0, 3);
    const more = sanitizedIssues.length - shown.length;
    const suffix = more > 0 ? `; +${more} more` : "";
    body = clampText(`${shown.join("; ")}${suffix}`, NOTIFY_BODY_MAX);
  }
  return {
    title,
    body,
    tag: DOCTOR_ALERT_NOTIFICATION_TAG
  };
}

// service/dedupe.ts
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
var DEDUPE_FILENAME = "doctor-alert-state.json";
var DEDUPE_SCHEMA_VERSION = 1;
var DEDUPE_MAX_BYTES = 4096;
var SHA256_HEX_RE = /^[a-f0-9]{64}$/;
var ATTEMPT_ID_RE = /^[a-f0-9-]{8,64}$/;

class DedupeIoError extends Error {
  constructor(message) {
    super(message);
    this.name = "DedupeIoError";
  }
}
function computeDoctorDriftHash(sanitizedIssues) {
  const normalized = [...new Set(sanitizedIssues.map((item) => item.trim()).filter((item) => item.length > 0))].sort();
  const payload = JSON.stringify({ v: DEDUPE_SCHEMA_VERSION, issues: normalized });
  return crypto.createHash("sha256").update(payload, "utf8").digest("hex");
}
async function assertValidDataDir(dataDir) {
  if (!dataDir || !path.isAbsolute(dataDir)) {
    throw new DedupeIoError("Service data directory is unavailable.");
  }
  let dirStat;
  try {
    dirStat = await fs.lstat(dataDir);
  } catch {
    throw new DedupeIoError("Service data directory could not be accessed.");
  }
  if (!dirStat.isDirectory()) {
    throw new DedupeIoError("Service data directory is not a regular directory.");
  }
  return dataDir;
}
async function readDoctorAlertDedupeState(dataDir) {
  const dir = await assertValidDataDir(dataDir);
  const filePath = path.join(dir, DEDUPE_FILENAME);
  let fileStat;
  try {
    fileStat = await fs.lstat(filePath);
  } catch (err) {
    const code = err?.code;
    if (code === "ENOENT") {
      return {
        v: DEDUPE_SCHEMA_VERSION,
        lastAlertHash: null,
        pendingAlertHash: null,
        pendingAttemptId: null,
        updatedAt: null
      };
    }
    throw new DedupeIoError("Could not inspect doctor alert dedupe state.");
  }
  if (!fileStat.isFile() || fileStat.size > DEDUPE_MAX_BYTES) {
    throw new DedupeIoError("Doctor alert dedupe state file is invalid.");
  }
  let raw;
  try {
    raw = await fs.readFile(filePath, "utf8");
  } catch {
    throw new DedupeIoError("Could not read doctor alert dedupe state.");
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new DedupeIoError("Doctor alert dedupe state contains invalid JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new DedupeIoError("Doctor alert dedupe state has an unexpected shape.");
  }
  const record = parsed;
  const validHash = record.lastAlertHash === null || typeof record.lastAlertHash === "string" && SHA256_HEX_RE.test(record.lastAlertHash);
  const validPendingHash = record.pendingAlertHash === undefined || record.pendingAlertHash === null || typeof record.pendingAlertHash === "string" && SHA256_HEX_RE.test(record.pendingAlertHash);
  const validPendingAttemptId = record.pendingAttemptId === undefined || record.pendingAttemptId === null || typeof record.pendingAttemptId === "string" && ATTEMPT_ID_RE.test(record.pendingAttemptId);
  const validUpdatedAt = record.updatedAt === null || typeof record.updatedAt === "number" && Number.isFinite(record.updatedAt);
  if (record.v !== DEDUPE_SCHEMA_VERSION || !validHash || !validPendingHash || !validPendingAttemptId || !validUpdatedAt) {
    throw new DedupeIoError("Doctor alert dedupe state failed schema validation.");
  }
  return {
    v: DEDUPE_SCHEMA_VERSION,
    lastAlertHash: record.lastAlertHash,
    pendingAlertHash: record.pendingAlertHash ?? null,
    pendingAttemptId: record.pendingAttemptId ?? null,
    updatedAt: record.updatedAt
  };
}
async function writeDoctorAlertDedupeState(dataDir, state) {
  const dir = await assertValidDataDir(dataDir);
  const filePath = path.join(dir, DEDUPE_FILENAME);
  try {
    const existing = await fs.lstat(filePath);
    if (!existing.isFile()) {
      throw new DedupeIoError("Doctor alert dedupe target is not a regular file.");
    }
  } catch (err) {
    if (err instanceof DedupeIoError)
      throw err;
    const code = err?.code;
    if (code !== "ENOENT") {
      throw new DedupeIoError("Could not inspect doctor alert dedupe target.");
    }
  }
  const tmpPath = path.join(dir, `.${DEDUPE_FILENAME}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`);
  const payload = JSON.stringify({
    v: DEDUPE_SCHEMA_VERSION,
    lastAlertHash: state.lastAlertHash,
    pendingAlertHash: state.pendingAlertHash ?? null,
    pendingAttemptId: state.pendingAttemptId ?? null,
    updatedAt: state.updatedAt
  });
  let handle = null;
  let dirHandle = null;
  try {
    handle = await fs.open(tmpPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 384);
    await handle.writeFile(payload, "utf8");
    await handle.chmod(384);
    await handle.sync();
    await handle.close();
    handle = null;
    await fs.rename(tmpPath, filePath);
    await fs.chmod(filePath, 384);
    dirHandle = await fs.open(dir, fs.constants.O_RDONLY);
    try {
      await dirHandle.sync();
    } catch (syncErr) {
      const code = syncErr?.code;
      if (code !== "EINVAL" && code !== "EROFS" && code !== "EBADF") {
        throw syncErr;
      }
    }
    await dirHandle.close();
    dirHandle = null;
  } catch {
    if (handle) {
      await handle.close().catch(() => {
        return;
      });
    }
    if (dirHandle) {
      await dirHandle.close().catch(() => {
        return;
      });
    }
    await fs.unlink(tmpPath).catch(() => {
      return;
    });
    throw new DedupeIoError("Could not persist doctor alert dedupe state.");
  }
}

// service/runner.ts
var TOOLKIT_TIMEOUT_MS = 15000;
var SCHEDULE_DOCTOR_TIMEOUT_MS = 8000;
var SCHEDULE_TOTAL_DEADLINE_MS = 9500;
var CATALOG_TIMEOUT_MS = 30000;
var CATALOG_TTL_MS = 5 * 60 * 1000;
var STATUS_TTL_MS = 30000;
var STATUS_ERROR_TTL_MS = 5000;
var TOOLKIT_MISSING_CONFIG_MESSAGE = "Install mv2sa/agent-toolkit and make 'toolkit' available on PATH.";
var MAX_BUFFER_BYTES = 4 * 1024 * 1024;

class ScheduleDeadlineError extends Error {
  constructor() {
    super("Scheduled doctor check exceeded deadline.");
    this.name = "ScheduleDeadlineError";
  }
}
function isUnsupportedHostSettingsError(error) {
  const isNoHostEnv = (code, status, message) => code === "HOST_UNAVAILABLE" && status === 0 && typeof message === "string" && message.includes("not started by OpenChamber");
  if (error instanceof ServiceHostError) {
    return error.code === "UNSUPPORTED" || error.status === 501 || isNoHostEnv(error.code, error.status, error.message);
  }
  if (error && typeof error === "object") {
    const rec = error;
    if (rec.code === "UNSUPPORTED" || rec.status === 501)
      return true;
    if (isNoHostEnv(rec.code, rec.status, rec.message))
      return true;
  }
  return false;
}
function raceWithDeadline(promise, remainingMs) {
  if (remainingMs <= 0) {
    promise.catch(() => {
      return;
    });
    return Promise.reject(new ScheduleDeadlineError);
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new ScheduleDeadlineError);
    }, remainingMs);
    promise.then((value) => {
      clearTimeout(timer);
      resolve(value);
    }, (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

class ToolkitCliError extends Error {
  enoent;
  invalidPath;
  settingsError;
  constructor(message, options = {}) {
    super(message);
    this.name = "ToolkitCliError";
    this.enoent = Boolean(options.enoent);
    this.invalidPath = Boolean(options.invalidPath);
    this.settingsError = Boolean(options.settingsError);
  }
}
async function verifyExecutableToolkitPath(candidatePath) {
  const syntax = validateToolkitPathSyntax(candidatePath);
  if (!syntax.ok)
    return syntax;
  try {
    const resolved = await fs2.realpath(syntax.path);
    const stat = await fs2.stat(resolved);
    if (!stat.isFile()) {
      return { ok: false, error: "Configured 'toolkit-path' is not a regular executable file." };
    }
    await fs2.access(resolved, fs2.constants.X_OK);
    return { ok: true, path: syntax.path };
  } catch {
    return { ok: false, error: "Configured 'toolkit-path' is not an executable file." };
  }
}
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
  const extraDirs = [path2.join(home, ".local", "bin"), path2.join(home, ".opencode", "bin")];
  const sep = path2.delimiter;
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
  const firstLine = result.stderr.replace(ANSI_RE, "").split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 0 && !containsSensitiveText(l));
  if (firstLine && firstLine.length <= 220)
    return firstLine;
  return `'${binary}' exited with code ${result.code ?? "unknown"}.`;
}

class CompanionRunner {
  env;
  dataDir;
  now;
  children = new Set;
  execFn;
  verifyExecutableFn;
  serviceHost;
  scheduleDeadlineMs;
  hostSettingsObserved = false;
  dedupeChain = Promise.resolve();
  mutationTail = Promise.resolve();
  scheduleTail = Promise.resolve();
  settingsInflight = null;
  catalogModels = [];
  catalogFetchedAt = null;
  catalogError = null;
  catalogInflight = null;
  statusCache = null;
  statusInflight = null;
  statusGen = 0;
  needsConfigCommitted = undefined;
  needsConfigTarget = undefined;
  needsConfigLoop = null;
  stopped = false;
  constructor(options = {}) {
    this.env = buildChildEnv(options.env ?? process.env);
    this.dataDir = options.dataDir ?? options.env?.[OPENCHAMBER_SERVICE_DATA_DIR];
    this.now = options.now ?? Date.now;
    this.execFn = options.execFn ?? this.defaultExec;
    this.verifyExecutableFn = options.verifyExecutableFn ?? verifyExecutableToolkitPath;
    this.serviceHost = options.serviceHost;
    this.scheduleDeadlineMs = options.scheduleDeadlineMs ?? SCHEDULE_TOTAL_DEADLINE_MS;
  }
  scheduleNeedsConfiguration(message) {
    if (!this.serviceHost?.needsConfiguration || this.stopped)
      return;
    if (this.needsConfigLoop !== null) {
      if (this.needsConfigTarget === message)
        return;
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
            await this.serviceHost.needsConfiguration(next);
            this.needsConfigCommitted = next;
            if (this.needsConfigTarget === next) {
              this.needsConfigTarget = undefined;
            }
          } catch {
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
  async flushNeedsConfiguration() {
    while (this.needsConfigLoop) {
      await this.needsConfigLoop;
    }
  }
  withDedupeLock(action) {
    const run = this.dedupeChain.catch(() => {
      return;
    }).then(action);
    this.dedupeChain = run.then(() => {
      return;
    }, () => {
      return;
    });
    return run;
  }
  readCompanionSettings(options = {}) {
    if (!this.serviceHost?.readSettings) {
      return Promise.resolve(parseCompanionSettings(null));
    }
    const invoke = async () => {
      try {
        const raw = await this.serviceHost.readSettings();
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
          throw new ToolkitCliError("OpenChamber extension settings returned an unexpected payload.", {
            settingsError: true
          });
        }
        this.hostSettingsObserved = true;
        return parseCompanionSettings(raw);
      } catch (err) {
        if (err instanceof ToolkitCliError)
          throw err;
        if (!this.hostSettingsObserved && isUnsupportedHostSettingsError(err)) {
          return parseCompanionSettings(null);
        }
        throw new ToolkitCliError("Could not read OpenChamber extension settings.", {
          settingsError: true
        });
      }
    };
    if (options.timeoutMs !== undefined) {
      return raceWithDeadline(invoke(), options.timeoutMs);
    }
    if (this.settingsInflight)
      return this.settingsInflight;
    const job = invoke().finally(() => {
      if (this.settingsInflight === job) {
        this.settingsInflight = null;
      }
    });
    this.settingsInflight = job;
    return job;
  }
  async resolveToolkitBinary(preloaded, deadlineAt) {
    const settings = preloaded ?? await this.readCompanionSettings();
    if (settings.toolkitPathError) {
      this.scheduleNeedsConfiguration(settings.toolkitPathError);
      throw new ToolkitCliError(settings.toolkitPathError, { invalidPath: true });
    }
    if (settings.toolkitPath) {
      if (deadlineAt !== undefined && deadlineAt - this.now() <= 0) {
        throw new ScheduleDeadlineError;
      }
      const verified = await this.verifyExecutableFn(settings.toolkitPath);
      if (deadlineAt !== undefined && deadlineAt - this.now() <= 0) {
        throw new ScheduleDeadlineError;
      }
      if (!verified.ok) {
        this.scheduleNeedsConfiguration(verified.error);
        throw new ToolkitCliError(verified.error, { invalidPath: true });
      }
      return verified.path;
    }
    return "toolkit";
  }
  updateStatusCacheIfCurrent(gen, toolkit, doctor) {
    if (this.statusGen !== gen)
      return;
    this.statusCache = {
      view: buildStatusView({ toolkit, doctor }),
      ok: true,
      fetchedAt: this.now()
    };
    this.statusInflight = null;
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
  async runToolkitJson(args, allowNonZeroJson = false, options = {}) {
    const binary = await this.resolveToolkitBinary(options.settings, options.deadlineAt);
    let effectiveTimeout = options.timeoutMs ?? TOOLKIT_TIMEOUT_MS;
    if (options.deadlineAt !== undefined) {
      const remaining = options.deadlineAt - this.now();
      if (remaining <= 0) {
        throw new ScheduleDeadlineError;
      }
      effectiveTimeout = Math.min(effectiveTimeout, remaining);
    }
    const res = await this.execFn(binary, args, {
      timeoutMs: effectiveTimeout,
      env: this.env
    });
    if (res.code === 0 || allowNonZeroJson && res.stdout.trim().startsWith("{")) {
      let parsed;
      try {
        parsed = JSON.parse(res.stdout);
      } catch {
        throw new ToolkitCliError(`Invalid JSON output from 'toolkit ${args[0] ?? ""}'.`);
      }
      this.scheduleNeedsConfiguration(null);
      return parsed;
    }
    if (res.enoent) {
      this.scheduleNeedsConfiguration(TOOLKIT_MISSING_CONFIG_MESSAGE);
    }
    throw new ToolkitCliError(sanitizeCliError("toolkit", res), { enoent: res.enoent });
  }
  async getModels(options = {}) {
    const raw = await this.runToolkitJson(["model", "list"], false, options);
    return parseToolkitModelsState(raw);
  }
  async getDoctor(options = {}) {
    const raw = await this.runToolkitJson(["doctor", "--skip-cli"], true, options);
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
      const settings = await this.readCompanionSettings();
      const args = model === null ? ["model", "clear", target] : ["model", "set", target, model];
      const raw = await this.runToolkitJson(args, false, { settings });
      const toolkit = parseToolkitModelsState(raw);
      const gen = ++this.statusGen;
      const doctor = await this.getDoctor({ settings });
      this.updateStatusCacheIfCurrent(gen, toolkit, doctor);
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
  async getState(options = {}) {
    const gen = ++this.statusGen;
    const settings = await this.readCompanionSettings();
    const [toolkit, doctor] = await Promise.all([
      this.getModels({ settings }),
      this.getDoctor({ settings })
    ]);
    this.updateStatusCacheIfCurrent(gen, toolkit, doctor);
    const currentCatalog = this.getCatalogSnapshot();
    if (options.eagerCatalog !== false && currentCatalog.stale && !currentCatalog.loading) {
      this.refreshCatalog(false);
    }
    return { toolkit, doctor, catalog: this.getCatalogSnapshot() };
  }
  getStatusView(force = false) {
    if (!force && this.statusCache) {
      const ttl = this.statusCache.ok ? STATUS_TTL_MS : STATUS_ERROR_TTL_MS;
      if (this.now() - this.statusCache.fetchedAt <= ttl) {
        return Promise.resolve(this.statusCache.view);
      }
    }
    if (!force && this.statusInflight)
      return this.statusInflight;
    const gen = ++this.statusGen;
    const job = (async () => {
      let view;
      let ok = false;
      try {
        const settings = await this.readCompanionSettings();
        const [toolkit, doctor] = await Promise.all([
          this.getModels({ settings }),
          this.getDoctor({ settings })
        ]);
        view = buildStatusView({ toolkit, doctor });
        ok = true;
      } catch (err) {
        const enoent = err instanceof ToolkitCliError ? err.enoent : false;
        const message = err instanceof Error ? err.message : "Toolkit companion service error.";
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
  async runScheduledDoctorCheck() {
    const deadlineAt = this.now() + this.scheduleDeadlineMs;
    const remainingMs = () => deadlineAt - this.now();
    const prev = this.scheduleTail;
    let release;
    this.scheduleTail = new Promise((resolve) => {
      release = resolve;
    });
    try {
      await raceWithDeadline(prev, remainingMs());
    } catch {
      prev.finally(release);
      return { ok: false, status: "deadline-exceeded", notified: false };
    }
    try {
      let settings;
      try {
        settings = await this.readCompanionSettings({ timeoutMs: remainingMs() });
      } catch (err) {
        if (err instanceof ScheduleDeadlineError) {
          return { ok: false, status: "deadline-exceeded", notified: false };
        }
        return { ok: false, status: "settings-error", notified: false };
      }
      if (!settings.doctorAlerts) {
        return { ok: true, status: "disabled", notified: false };
      }
      const doctorBudget = Math.min(SCHEDULE_DOCTOR_TIMEOUT_MS, remainingMs());
      if (doctorBudget <= 0) {
        return { ok: false, status: "deadline-exceeded", notified: false };
      }
      let doctor;
      try {
        doctor = await raceWithDeadline(this.getDoctor({ timeoutMs: doctorBudget, settings, deadlineAt }), remainingMs());
      } catch (err) {
        if (err instanceof ScheduleDeadlineError || remainingMs() <= 0) {
          return { ok: false, status: "deadline-exceeded", notified: false };
        }
        return { ok: false, status: "toolkit-error", notified: false };
      }
      let dedupeState;
      try {
        dedupeState = await raceWithDeadline(this.withDedupeLock(() => readDoctorAlertDedupeState(this.dataDir)), remainingMs());
      } catch (err) {
        if (err instanceof ScheduleDeadlineError) {
          return { ok: false, status: "deadline-exceeded", notified: false };
        }
        if (err instanceof DedupeIoError) {
          return { ok: false, status: "dedupe-io-error", notified: false };
        }
        return { ok: false, status: "dedupe-io-error", notified: false };
      }
      if (doctor.ok) {
        if (dedupeState.lastAlertHash !== null || (dedupeState.pendingAlertHash ?? null) !== null || (dedupeState.pendingAttemptId ?? null) !== null) {
          let cancelled = false;
          try {
            await raceWithDeadline(this.withDedupeLock(async () => {
              if (cancelled)
                return;
              await writeDoctorAlertDedupeState(this.dataDir, {
                v: 1,
                lastAlertHash: null,
                pendingAlertHash: null,
                pendingAttemptId: null,
                updatedAt: this.now()
              });
            }), remainingMs());
          } catch (err) {
            cancelled = true;
            if (err instanceof ScheduleDeadlineError) {
              return { ok: false, status: "deadline-exceeded", notified: false };
            }
            return { ok: false, status: "dedupe-io-error", notified: false };
          }
        }
        return { ok: true, status: "healthy", notified: false };
      }
      const normalizedIssues = doctor.issues.map((issue) => issue.trim()).filter((issue) => issue.length > 0);
      const driftHash = computeDoctorDriftHash(normalizedIssues.length > 0 ? normalizedIssues : ["doctor-unhealthy"]);
      if (dedupeState.lastAlertHash === driftHash) {
        return { ok: true, status: "deduplicated", notified: false };
      }
      if (!this.serviceHost?.notify) {
        return { ok: true, status: "notify-unavailable", notified: false };
      }
      const attemptId = crypto2.randomUUID();
      let alreadyConfirmed = false;
      {
        let cancelled = false;
        try {
          await raceWithDeadline(this.withDedupeLock(async () => {
            if (cancelled)
              return;
            const latest = await readDoctorAlertDedupeState(this.dataDir);
            if (latest.lastAlertHash === driftHash) {
              alreadyConfirmed = true;
              return;
            }
            await writeDoctorAlertDedupeState(this.dataDir, {
              v: 1,
              lastAlertHash: latest.lastAlertHash,
              pendingAlertHash: driftHash,
              pendingAttemptId: attemptId,
              updatedAt: this.now()
            });
          }), remainingMs());
        } catch (err) {
          cancelled = true;
          if (err instanceof ScheduleDeadlineError) {
            return { ok: false, status: "deadline-exceeded", notified: false };
          }
          return { ok: false, status: "dedupe-io-error", notified: false };
        }
      }
      if (alreadyConfirmed) {
        return { ok: true, status: "deduplicated", notified: false };
      }
      if (remainingMs() <= 0) {
        return { ok: false, status: "deadline-exceeded", notified: false };
      }
      const finalizeAttempt = async (wasDelivered) => {
        const latest = await readDoctorAlertDedupeState(this.dataDir);
        const ownsPending = latest.pendingAttemptId === attemptId && latest.pendingAlertHash === driftHash;
        if (wasDelivered) {
          const clearPending = ownsPending || latest.pendingAlertHash === driftHash;
          await writeDoctorAlertDedupeState(this.dataDir, {
            v: 1,
            lastAlertHash: driftHash,
            pendingAlertHash: clearPending ? null : latest.pendingAlertHash ?? null,
            pendingAttemptId: clearPending ? null : latest.pendingAttemptId ?? null,
            updatedAt: this.now()
          });
          return;
        }
        if (ownsPending) {
          await writeDoctorAlertDedupeState(this.dataDir, {
            v: 1,
            lastAlertHash: latest.lastAlertHash,
            pendingAlertHash: null,
            pendingAttemptId: null,
            updatedAt: this.now()
          });
        }
      };
      const notification = buildDoctorAlertNotification(doctor);
      const notifyPromise = this.serviceHost.notify(notification);
      let delivered = false;
      let notifyTimedOut = false;
      let notifyThrew = false;
      try {
        const result = await raceWithDeadline(notifyPromise, remainingMs());
        delivered = result.delivered;
      } catch (err) {
        if (err instanceof ScheduleDeadlineError) {
          notifyTimedOut = true;
        } else {
          notifyThrew = true;
        }
      }
      if (notifyTimedOut) {
        notifyPromise.then((lateResult) => this.withDedupeLock(() => finalizeAttempt(lateResult.delivered).catch(() => {
          return;
        })), () => this.withDedupeLock(() => finalizeAttempt(false).catch(() => {
          return;
        })));
        return { ok: false, status: "deadline-exceeded", notified: false };
      }
      {
        let cancelled = false;
        try {
          await raceWithDeadline(this.withDedupeLock(async () => {
            if (cancelled)
              return;
            await finalizeAttempt(delivered);
          }), remainingMs());
        } catch (err) {
          cancelled = true;
          if (err instanceof ScheduleDeadlineError) {
            return { ok: false, status: "deadline-exceeded", notified: delivered };
          }
          return { ok: false, status: "dedupe-io-error", notified: delivered };
        }
      }
      if (delivered) {
        return { ok: true, status: "notified", notified: true };
      }
      if (notifyThrew) {
        return { ok: true, status: "notify-failed", notified: false };
      }
      return { ok: true, status: "muted", notified: false };
    } finally {
      release();
    }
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
import crypto3 from "node:crypto";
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
  return crypto3.timingSafeEqual(a, b);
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
function readTextBody(req) {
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
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
  });
}
async function readJsonBody(req) {
  const raw = await readTextBody(req);
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new InvalidJsonError("Request body must be valid JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new InvalidJsonError("Request body must be a JSON object.");
  }
  return parsed;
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
        const eagerCatalog = url.searchParams.get("catalog") !== "lazy";
        const state = await runner.getState({ eagerCatalog });
        sendJson(res, 200, state);
        return;
      }
      if (req.method === "GET" && url.pathname === "/status") {
        const force = url.searchParams.get("refresh") === "1";
        const view = await runner.getStatusView(force);
        sendJson(res, 200, view);
        return;
      }
      if (req.method === "POST" && url.pathname === "/status") {
        const body = await readJsonBody(req);
        const keys = Object.keys(body);
        if (keys.some((k) => k !== "id" && k !== "value")) {
          sendJson(res, 400, { error: "unexpected fields in request body", message: "Unexpected fields in status action." });
          return;
        }
        if (body.value !== undefined && typeof body.value !== "string") {
          sendJson(res, 400, { error: "invalid status action value", message: "Invalid status action value." });
          return;
        }
        if (body.id !== STATUS_RECHECK_CONTROL_ID) {
          sendJson(res, 400, { error: "unknown status action", message: "Unknown status action." });
          return;
        }
        const view = await runner.getStatusView(true);
        sendJson(res, 200, view);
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
      if (req.method === "POST" && url.pathname === SERVICE_SCHEDULE_PATH) {
        const rawBody = await readTextBody(req);
        const scheduleReq = readServiceScheduleRequest(rawBody);
        if (!scheduleReq) {
          sendJson(res, 400, { error: "invalid schedule request" });
          return;
        }
        if (scheduleReq.id !== SCHEDULE_DOCTOR_CHECK_ID) {
          sendJson(res, 400, { error: "unknown schedule id" });
          return;
        }
        const result = await runner.runScheduledDoctorCheck();
        if (!result.ok && (result.status === "dedupe-io-error" || result.status === "settings-error" || result.status === "deadline-exceeded")) {
          sendJson(res, result.status === "deadline-exceeded" ? 504 : 500, result);
          return;
        }
        sendJson(res, 200, result);
        return;
      }
      if (url.pathname === "/health" || url.pathname === "/state" || url.pathname === "/status" || url.pathname === "/catalog" || url.pathname === "/model" || url.pathname === SERVICE_SCHEDULE_PATH) {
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
var serviceHost = process.env[OPENCHAMBER_HOST_CALLBACK_URL_ENV] ? createServiceHost({ env: process.env }) : undefined;
var runner = new CompanionRunner({
  serviceHost,
  dataDir: process.env[OPENCHAMBER_SERVICE_DATA_DIR]
});
var server = createCompanionServer({ runner, token });
var shutdown = () => {
  runner.stop();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2500).unref();
};
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
server.listen(port, "127.0.0.1");
