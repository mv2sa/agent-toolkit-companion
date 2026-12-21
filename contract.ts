import type { GuestModelRef, GuestNotifyRequest, GuestStatusRow, GuestStatusView } from '@openchamber/sdk';

export const EXPECTED_MODEL_SCHEMA_VERSION = 1;

export const COMMON_VARIANTS = ['', 'low', 'medium', 'high', 'xhigh', 'max'] as const;

export const INHERIT_OPTION_ID = '__inherit__';

export const PAGE_DIRTY_REASON_MAX = 200;

export const STATUS_SUMMARY_MAX = 60;
export const STATUS_RECHECK_CONTROL_ID = 'recheck';
export const SETTING_TOOLKIT_PATH_ID = 'toolkit-path';
export const SETTING_DOCTOR_ALERTS_ID = 'doctor-alerts';
export const SCHEDULE_DOCTOR_CHECK_ID = 'doctor-check';
export const DOCTOR_ALERT_NOTIFICATION_TAG = 'toolkit-doctor';
export const TOOLKIT_PATH_MAX = 1024;
const NOTIFY_TITLE_MAX = 120;
const NOTIFY_BODY_MAX = 500;
const STATUS_VALUE_MAX = 80;
const STATUS_NOTE_MAX = 300;
const STATUS_ISSUES_DISPLAY_MAX = 4;
const STATUS_WARNINGS_DISPLAY_MAX = 3;
const HOST_MODEL_PROVIDER_ID_MAX = 128;
const HOST_MODEL_ID_MAX = 256;

const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const SHELL_META_RE = /[;&|$`<>()\[\]{}*?!~'"\\#%\s]/;
const SAFE_ABS_POSIX_PATH_RE = /^\/[A-Za-z0-9._+-]+(?:\/[A-Za-z0-9._+-]+)*$/;

const ANSI_ESCAPE_RE = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][AB012]/g;
const RELEASE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SECRET_PATTERN_RE = new RegExp(
  [
    String.raw`\bbearer\s+\S+`,
    String.raw`\bbasic\s+[A-Za-z0-9+/=]{8,}`,
    String.raw`["'\x60]?\b(?:api[_-]?key|apikey|access[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|private[_-]?key|secret[_-]?key|secret|token|password|passwd|pwd|authorization|auth[_-]?header|credential|cookie|x-api-key|session[_-]?id)\b["'\x60]?\s*[:=]\s*["'\x60]?[^\s,"'\x60}\]]+`,
    String.raw`\b(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[A-Za-z0-9-]+|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,})\b`,
    String.raw`-----BEGIN\s+[A-Z0-9 ]*PRIVATE KEY-----`,
    String.raw`[a-z][a-z0-9+.-]*:\/\/[^/\s@]+:[^/\s@]+@`,
  ].join('|'),
  'i',
);
const FILE_URL_RE = /\bfile:\/\/[^\s'"`)\]}]+/gi;
const UNC_PATH_RE = /(^|[\s'"`(\[{:=])\\\\[^\s'"`)\]}]+/g;
const WINDOWS_PATH_RE = /(^|[\s'"`(\[{:=])[A-Za-z]:[\\/][^\s'"`)\]}]+/g;
const UNIX_PATH_RE = /(^|[\s'"`(\[{:=])(?:~\/[A-Za-z0-9._~+-]+(?:\/[A-Za-z0-9._~+-]+)*|\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._~+-]+)+\/?)/g;
const AMBIGUOUS_PATH_RE =
  /(?:\bfile:|(?:^|[\s'"`(\[{:=\\/])\.\.(?:[\\/]|$)|\\|[A-Za-z]:[\\/]|(?:^|[\s'"`(\[{:=])(?:~\/|\/[A-Za-z0-9._-]+))/i;

export interface PageDirtySummary {
  dirty: boolean;
  reason?: string;
}

export function summarizePageDirty(dirtyTargets: readonly string[]): PageDirtySummary {
  const labels = dirtyTargets
    .map((label) => label.replace(/\s+/g, ' ').trim())
    .filter((label) => label.length > 0);
  if (labels.length === 0) return { dirty: false };
  if (labels.length === 1) {
    const prefix = 'Unsaved model change for ';
    const suffix = '.';
    const maxLabel = PAGE_DIRTY_REASON_MAX - prefix.length - suffix.length;
    const target = labels[0].length > maxLabel ? `${labels[0].slice(0, maxLabel - 1).trimEnd()}…` : labels[0];
    return { dirty: true, reason: `${prefix}${target}${suffix}` };
  }
  const heading = `${labels.length} unsaved model changes`;
  const shown: string[] = [];
  for (let index = 0; index < labels.length; index += 1) {
    const remaining = labels.length - (index + 1);
    const candidateNames = [...shown, labels[index]].join(', ');
    const tail = remaining > 0 ? `, +${remaining} more` : '';
    const candidate = `${heading} (${candidateNames}${tail}).`;
    if (candidate.length <= PAGE_DIRTY_REASON_MAX) {
      shown.push(labels[index]);
    } else {
      break;
    }
  }
  if (shown.length === 0) return { dirty: true, reason: `${heading}.` };
  const hidden = labels.length - shown.length;
  const tail = hidden > 0 ? `, +${hidden} more` : '';
  return { dirty: true, reason: `${heading} (${shown.join(', ')}${tail}).` };
}

const TARGET_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const MODEL_REF_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}\/[A-Za-z0-9.~_:@/+-]{1,160}(?:#[A-Za-z0-9._-]{1,64})?$/;
const BASE_MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}\/[A-Za-z0-9.~_:@/+-]{1,160}$/;
const VARIANT_RE = /^[A-Za-z0-9._-]{1,64}$/;

export interface ToolkitAgentModel {
  id: string;
  description: string;
  mode: string;
  model: string | null;
  inherits: boolean;
}

export interface ToolkitModelsState {
  schema_version: number;
  release_id: string | null;
  overlay_path: string;
  default_model: string | null;
  agents: ToolkitAgentModel[];
}

export interface ToolkitDoctorState {
  ok: boolean;
  issues: string[];
  warnings: string[];
  info: {
    release_id?: string | null;
    effective_skills?: string[];
    discovered_agents?: string[];
  };
}

export interface CatalogSnapshot {
  models: string[];
  fetchedAt: number | null;
  stale: boolean;
  loading: boolean;
  error: string | null;
}

export interface CompanionStateResponse {
  toolkit: ToolkitModelsState;
  doctor: ToolkitDoctorState;
  catalog: CatalogSnapshot;
}

export interface UpdateModelResponse {
  toolkit: ToolkitModelsState;
  doctor: ToolkitDoctorState;
  changed: { target: string; model: string | null };
}

export function isValidTarget(value: unknown): value is string {
  return typeof value === 'string' && TARGET_RE.test(value);
}

export function isValidModelRef(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value === value.trim() &&
    MODEL_REF_RE.test(value) &&
    !value.includes('//') &&
    !value.includes('..')
  );
}

export function isValidBaseModel(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value === value.trim() &&
    BASE_MODEL_RE.test(value) &&
    !value.includes('//') &&
    !value.includes('..')
  );
}

export function isValidVariant(value: unknown): value is string {
  return typeof value === 'string' && (value === '' || VARIANT_RE.test(value));
}

export function splitModelRef(modelRef: string | null): { baseModel: string | null; variant: string } {
  if (!modelRef) return { baseModel: null, variant: '' };
  const hashAt = modelRef.indexOf('#');
  if (hashAt === -1) return { baseModel: modelRef, variant: '' };
  return {
    baseModel: modelRef.slice(0, hashAt),
    variant: modelRef.slice(hashAt + 1),
  };
}

export function joinModelRef(baseModel: string | null, variant: string): string | null {
  if (!baseModel || baseModel === INHERIT_OPTION_ID) return null;
  const cleanBase = baseModel.trim();
  const cleanVariant = variant.trim();
  return cleanVariant ? `${cleanBase}#${cleanVariant}` : cleanBase;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

export function parseToolkitModelsState(raw: unknown): ToolkitModelsState {
  if (!isRecord(raw)) throw new Error('Invalid toolkit model response.');
  const schemaVersion = raw.schema_version;
  if (typeof schemaVersion !== 'number' || !Number.isInteger(schemaVersion)) {
    throw new Error('Toolkit CLI returned an unsupported schema_version; update mv2sa/agent-toolkit.');
  }
  if (schemaVersion !== EXPECTED_MODEL_SCHEMA_VERSION) {
    throw new Error(
      `Unsupported toolkit model schema_version ${schemaVersion} (expected ${EXPECTED_MODEL_SCHEMA_VERSION}).`
    );
  }
  const releaseId = typeof raw.release_id === 'string' ? raw.release_id : null;
  const overlayPath = typeof raw.overlay_path === 'string' ? raw.overlay_path : '';
  const defaultModel = typeof raw.default_model === 'string' ? raw.default_model : null;
  if (!Array.isArray(raw.agents)) throw new Error('Invalid agents list in toolkit model response.');
  const agents: ToolkitAgentModel[] = [];
  for (const item of raw.agents) {
    if (!isRecord(item) || typeof item.id !== 'string' || !isValidTarget(item.id)) continue;
    const model = typeof item.model === 'string' ? item.model : null;
    agents.push({
      id: item.id,
      description: typeof item.description === 'string' ? item.description : '',
      mode: typeof item.mode === 'string' ? item.mode : 'subagent',
      model,
      inherits: model === null,
    });
  }
  return {
    schema_version: schemaVersion,
    release_id: releaseId,
    overlay_path: overlayPath,
    default_model: defaultModel,
    agents,
  };
}

export function parseToolkitDoctorState(raw: unknown): ToolkitDoctorState {
  if (!isRecord(raw) || typeof raw.ok !== 'boolean') {
    throw new Error('Invalid toolkit doctor response.');
  }
  const infoRaw = isRecord(raw.info) ? raw.info : {};
  return {
    ok: raw.ok,
    issues: stringList(raw.issues),
    warnings: stringList(raw.warnings),
    info: {
      release_id: typeof infoRaw.release_id === 'string' ? infoRaw.release_id : null,
      effective_skills: stringList(infoRaw.effective_skills),
      discovered_agents: stringList(infoRaw.discovered_agents),
    },
  };
}

export function toHostModelRef(modelRef: string | null): GuestModelRef | null {
  const { baseModel } = splitModelRef(modelRef);
  if (!baseModel) return null;
  const slash = baseModel.indexOf('/');
  if (slash <= 0 || slash >= baseModel.length - 1) return null;
  const providerID = baseModel.slice(0, slash);
  const modelID = baseModel.slice(slash + 1);
  if (providerID.length > HOST_MODEL_PROVIDER_ID_MAX || modelID.length > HOST_MODEL_ID_MAX) {
    return null;
  }
  return { providerID, modelID };
}

export function formatHostModelRef(ref: GuestModelRef | null | undefined): string | null {
  if (!ref || typeof ref.providerID !== 'string' || typeof ref.modelID !== 'string') return null;
  const providerID = ref.providerID.trim();
  const modelID = ref.modelID.trim();
  if (!providerID || !modelID) return null;
  const candidate = `${providerID}/${modelID}`;
  return isValidBaseModel(candidate) ? candidate : null;
}

function clampText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  if (maxLen <= 1) return text.slice(0, maxLen);
  return `${text.slice(0, maxLen - 1).trimEnd()}…`;
}

function basenameOf(rawPath: string): string {
  const withoutQuery = rawPath.split(/[?#]/, 1)[0] ?? rawPath;
  const trimmed = withoutQuery.replace(/[\\/]+$/, '');
  const parts = trimmed.split(/[\\/]/).filter(Boolean);
  const base = parts[parts.length - 1] ?? '';
  if (!base || base === '~' || base === '.' || base === '..') return 'path';
  return base;
}

export function containsSensitiveText(raw: string): boolean {
  const stripped = raw.replace(ANSI_ESCAPE_RE, '');
  return SECRET_PATTERN_RE.test(stripped);
}

export function sanitizeReleaseId(raw: string | null | undefined, maxLen = STATUS_VALUE_MAX): string | null {
  if (typeof raw !== 'string') return null;
  const clean = raw.replace(ANSI_ESCAPE_RE, '').trim();
  if (!clean || clean.includes('..') || !RELEASE_ID_RE.test(clean) || containsSensitiveText(clean)) {
    return null;
  }
  return clampText(clean, maxLen);
}

export function sanitizeStatusText(raw: string, maxLen = STATUS_NOTE_MAX): string {
  const stripped = raw.replace(ANSI_ESCAPE_RE, '').replace(/\s+/g, ' ').trim();
  if (!stripped) return 'Toolkit status notice.';
  if (containsSensitiveText(stripped)) {
    return clampText('Sensitive detail redacted; run toolkit doctor locally.', maxLen);
  }
  const withoutFileUrls = stripped.replace(FILE_URL_RE, (match) => basenameOf(match.slice('file://'.length)));
  const withoutUnc = withoutFileUrls.replace(UNC_PATH_RE, (match, prefix: string) => {
    const pathPart = match.slice(prefix.length);
    return `${prefix}${basenameOf(pathPart)}`;
  });
  const withoutWin = withoutUnc.replace(WINDOWS_PATH_RE, (match, prefix: string) => {
    const pathPart = match.slice(prefix.length);
    return `${prefix}${basenameOf(pathPart)}`;
  });
  const withoutUnix = withoutWin.replace(UNIX_PATH_RE, (match, prefix: string) => {
    const pathPart = match.slice(prefix.length);
    return `${prefix}${basenameOf(pathPart)}`;
  });
  const clean = withoutUnix.replace(/\s+/g, ' ').trim();
  if (!clean) return 'Toolkit status notice.';
  if (AMBIGUOUS_PATH_RE.test(clean)) {
    return clampText('Toolkit diagnostic detail omitted; run toolkit doctor locally.', maxLen);
  }
  return clampText(clean, maxLen);
}

export function countActiveModelOverrides(toolkit: ToolkitModelsState): {
  total: number;
  defaultOverride: boolean;
  specialistOverrides: number;
  specialistTotal: number;
} {
  const defaultOverride = toolkit.default_model !== null;
  const specialistOverrides = toolkit.agents.filter((agent) => agent.model !== null).length;
  return {
    total: (defaultOverride ? 1 : 0) + specialistOverrides,
    defaultOverride,
    specialistOverrides,
    specialistTotal: toolkit.agents.length,
  };
}

export function buildStatusSummary(input: {
  releaseId?: string | null;
  doctor?: ToolkitDoctorState;
  error?: { message: string; enoent?: boolean };
}): string {
  if (input.error) {
    return clampText(input.error.enoent ? 'Toolkit CLI not found' : 'Toolkit unavailable', STATUS_SUMMARY_MAX);
  }
  const doctor = input.doctor;
  if (!doctor) return 'Toolkit status unknown';
  if (!doctor.ok) {
    const count = doctor.issues.length;
    return clampText(
      count > 0 ? `${count} doctor issue${count === 1 ? '' : 's'}` : 'Doctor unhealthy',
      STATUS_SUMMARY_MAX,
    );
  }
  if (doctor.warnings.length > 0) {
    const count = doctor.warnings.length;
    return clampText(`${count} doctor warning${count === 1 ? '' : 's'}`, STATUS_SUMMARY_MAX);
  }
  const release = sanitizeReleaseId(input.releaseId, STATUS_SUMMARY_MAX);
  if (!release) return 'Healthy';
  const suffix = ' · Healthy';
  if (release.length + suffix.length <= STATUS_SUMMARY_MAX) {
    return `${release}${suffix}`;
  }
  return `${clampText(release, STATUS_SUMMARY_MAX - suffix.length)}${suffix}`;
}

export function buildStatusView(input: {
  toolkit?: ToolkitModelsState;
  doctor?: ToolkitDoctorState;
  error?: { message: string; enoent?: boolean };
}): GuestStatusView {
  const controls: GuestStatusView['controls'] = [
    { kind: 'button', id: STATUS_RECHECK_CONTROL_ID, label: 'Recheck' },
  ];

  if (input.error || !input.toolkit || !input.doctor) {
    const enoent = Boolean(input.error?.enoent);
    const noteText = enoent
      ? "Could not find 'toolkit' on PATH. Install mv2sa/agent-toolkit and expose bin/toolkit on PATH."
      : sanitizeStatusText(input.error?.message ?? 'Toolkit companion service is unavailable.', STATUS_NOTE_MAX);
    return {
      rows: [
        {
          kind: 'line',
          id: 'health',
          label: 'Doctor',
          dot: 'error',
          badge: { label: enoent ? 'Not found' : 'Unavailable', tone: 'error' },
        },
        {
          kind: 'note',
          id: 'status-error',
          text: noteText,
          tone: 'error',
        },
      ],
      controls,
      summary: buildStatusSummary({ error: input.error ?? { message: noteText } }),
    };
  }

  const { toolkit, doctor } = input;
  const rawRelease = toolkit.release_id ?? doctor.info.release_id ?? null;
  const releaseValue = sanitizeReleaseId(rawRelease, STATUS_VALUE_MAX);
  const overrides = countActiveModelOverrides(toolkit);

  let healthRow: GuestStatusRow;
  if (!doctor.ok) {
    const count = doctor.issues.length;
    healthRow = {
      kind: 'line',
      id: 'health',
      label: 'Doctor',
      dot: 'error',
      badge: {
        label: count > 0 ? `${count} issue${count === 1 ? '' : 's'}` : 'Unhealthy',
        tone: 'error',
      },
    };
  } else if (doctor.warnings.length > 0) {
    const count = doctor.warnings.length;
    healthRow = {
      kind: 'line',
      id: 'health',
      label: 'Doctor',
      dot: 'warning',
      badge: {
        label: `${count} warning${count === 1 ? '' : 's'}`,
        tone: 'warning',
      },
    };
  } else {
    healthRow = {
      kind: 'line',
      id: 'health',
      label: 'Doctor',
      dot: 'success',
      badge: { label: 'Healthy', tone: 'success' },
    };
  }

  let overrideTooltip: string;
  if (overrides.total === 0) {
    overrideTooltip = 'All targets inherit the active session model';
  } else if (overrides.defaultOverride && overrides.specialistOverrides === 0) {
    overrideTooltip = 'Default session model';
  } else if (!overrides.defaultOverride) {
    overrideTooltip = `${overrides.specialistOverrides} of ${overrides.specialistTotal} specialist${overrides.specialistTotal === 1 ? '' : 's'}`;
  } else {
    overrideTooltip = `Default model and ${overrides.specialistOverrides} of ${overrides.specialistTotal} specialist${overrides.specialistTotal === 1 ? '' : 's'}`;
  }

  const rows: GuestStatusRow[] = [
    healthRow,
    {
      kind: 'line',
      id: 'release',
      label: 'Release',
      value: releaseValue ?? 'Not installed',
      ...(releaseValue ? {} : { valueTone: 'muted' as const }),
    },
    {
      kind: 'line',
      id: 'overrides',
      label: 'Model overrides',
      value: `${overrides.total} active`,
      valueTone: overrides.total > 0 ? 'info' : 'muted',
      tooltip: clampText(overrideTooltip, 200),
    },
  ];

  const displayedIssues = doctor.issues.slice(0, STATUS_ISSUES_DISPLAY_MAX);
  for (let index = 0; index < displayedIssues.length; index += 1) {
    rows.push({
      kind: 'note',
      id: `issue-${index + 1}`,
      text: sanitizeStatusText(displayedIssues[index], STATUS_NOTE_MAX),
      tone: 'error',
    });
  }

  const displayedWarnings = doctor.warnings.slice(0, STATUS_WARNINGS_DISPLAY_MAX);
  for (let index = 0; index < displayedWarnings.length; index += 1) {
    rows.push({
      kind: 'note',
      id: `warning-${index + 1}`,
      text: sanitizeStatusText(displayedWarnings[index], STATUS_NOTE_MAX),
      tone: 'warning',
    });
  }

  const hiddenCount =
    (doctor.issues.length - displayedIssues.length) +
    (doctor.warnings.length - displayedWarnings.length);
  if (hiddenCount > 0) {
    rows.push({
      kind: 'note',
      id: 'more-notes',
      text: `+${hiddenCount} more item${hiddenCount === 1 ? '' : 's'}; open Agent Toolkit for full doctor details.`,
      tone: 'muted',
    });
  }

  return {
    rows,
    controls,
    summary: buildStatusSummary({ releaseId: rawRelease, doctor }),
  };
}

export interface CompanionSettings {
  toolkitPath: string | null;
  toolkitPathError: string | null;
  doctorAlerts: boolean;
}

export type ToolkitPathValidation =
  | { ok: true; path: string }
  | { ok: false; error: string };

export function validateToolkitPathSyntax(raw: string): ToolkitPathValidation {
  if (typeof raw !== 'string') {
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
  if (!trimmed.startsWith('/')) {
    return { ok: false, error: "Configured 'toolkit-path' must be an absolute path starting with '/'." };
  }
  if (trimmed.endsWith('/') || trimmed.includes('//')) {
    return { ok: false, error: "Configured 'toolkit-path' must point directly to an executable file." };
  }
  const segments = trimmed.split('/').slice(1);
  if (segments.length === 0 || segments.some((segment) => segment === '.' || segment === '..')) {
    return { ok: false, error: "Configured 'toolkit-path' must not contain '.' or '..' path traversal segments." };
  }
  if (!SAFE_ABS_POSIX_PATH_RE.test(trimmed)) {
    return { ok: false, error: "Configured 'toolkit-path' contains unsupported path characters." };
  }
  return { ok: true, path: trimmed };
}

export function parseCompanionSettings(raw: Record<string, string> | null | undefined): CompanionSettings {
  const settings = raw && typeof raw === 'object' ? raw : {};
  const doctorAlerts = settings[SETTING_DOCTOR_ALERTS_ID] === 'true';
  const rawPath = settings[SETTING_TOOLKIT_PATH_ID];
  if (typeof rawPath !== 'string') {
    return { toolkitPath: null, toolkitPathError: null, doctorAlerts };
  }
  if (CONTROL_CHAR_RE.test(rawPath)) {
    return {
      toolkitPath: null,
      toolkitPathError: "Configured 'toolkit-path' contains disallowed control characters.",
      doctorAlerts,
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

export function buildDoctorAlertNotification(doctor: ToolkitDoctorState): GuestNotifyRequest {
  const sanitizedIssues = doctor.issues
    .map((issue) => sanitizeStatusText(issue, 160))
    .filter((issue) => issue.length > 0);
  const count = doctor.issues.length;
  const title = clampText(
    count > 0
      ? `Doctor found ${count} configuration issue${count === 1 ? '' : 's'}`
      : 'Toolkit doctor detected configuration drift',
    NOTIFY_TITLE_MAX,
  );
  let body: string;
  if (sanitizedIssues.length === 0) {
    body = 'Open Agent Toolkit to inspect toolkit doctor details.';
  } else {
    const shown = sanitizedIssues.slice(0, 3);
    const more = sanitizedIssues.length - shown.length;
    const suffix = more > 0 ? `; +${more} more` : '';
    body = clampText(`${shown.join('; ')}${suffix}`, NOTIFY_BODY_MAX);
  }
  return {
    title,
    body,
    tag: DOCTOR_ALERT_NOTIFICATION_TAG,
  };
}
