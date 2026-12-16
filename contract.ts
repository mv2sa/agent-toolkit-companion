export const EXPECTED_MODEL_SCHEMA_VERSION = 1;

export const COMMON_VARIANTS = ['', 'low', 'medium', 'high', 'xhigh', 'max'] as const;

export const INHERIT_OPTION_ID = '__inherit__';

export const PAGE_DIRTY_REASON_MAX = 200;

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
