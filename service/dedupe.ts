import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export const DEDUPE_FILENAME = 'doctor-alert-state.json';
const DEDUPE_SCHEMA_VERSION = 1;
const DEDUPE_MAX_BYTES = 4096;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const ATTEMPT_ID_RE = /^[a-f0-9-]{8,64}$/;

export interface DoctorAlertDedupeState {
  v: 1;
  lastAlertHash: string | null;
  pendingAlertHash?: string | null;
  pendingAttemptId?: string | null;
  updatedAt: number | null;
}

export class DedupeIoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DedupeIoError';
  }
}

export function computeDoctorDriftHash(sanitizedIssues: readonly string[]): string {
  const normalized = [...new Set(sanitizedIssues.map((item) => item.trim()).filter((item) => item.length > 0))].sort();
  const payload = JSON.stringify({ v: DEDUPE_SCHEMA_VERSION, issues: normalized });
  return crypto.createHash('sha256').update(payload, 'utf8').digest('hex');
}

async function assertValidDataDir(dataDir: string | undefined): Promise<string> {
  if (!dataDir || !path.isAbsolute(dataDir)) {
    throw new DedupeIoError('Service data directory is unavailable.');
  }
  let dirStat;
  try {
    dirStat = await fs.lstat(dataDir);
  } catch {
    throw new DedupeIoError('Service data directory could not be accessed.');
  }
  if (!dirStat.isDirectory()) {
    throw new DedupeIoError('Service data directory is not a regular directory.');
  }
  return dataDir;
}

export async function readDoctorAlertDedupeState(dataDir: string | undefined): Promise<DoctorAlertDedupeState> {
  const dir = await assertValidDataDir(dataDir);
  const filePath = path.join(dir, DEDUPE_FILENAME);

  let fileStat;
  try {
    fileStat = await fs.lstat(filePath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'ENOENT') {
      return {
        v: DEDUPE_SCHEMA_VERSION,
        lastAlertHash: null,
        pendingAlertHash: null,
        pendingAttemptId: null,
        updatedAt: null,
      };
    }
    throw new DedupeIoError('Could not inspect doctor alert dedupe state.');
  }

  if (!fileStat.isFile() || fileStat.size > DEDUPE_MAX_BYTES) {
    throw new DedupeIoError('Doctor alert dedupe state file is invalid.');
  }

  let raw: string;
  try {
    raw = await fs.readFile(filePath, 'utf8');
  } catch {
    throw new DedupeIoError('Could not read doctor alert dedupe state.');
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new DedupeIoError('Doctor alert dedupe state contains invalid JSON.');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new DedupeIoError('Doctor alert dedupe state has an unexpected shape.');
  }
  const record = parsed as Record<string, unknown>;
  const validHash =
    record.lastAlertHash === null ||
    (typeof record.lastAlertHash === 'string' && SHA256_HEX_RE.test(record.lastAlertHash));
  const validPendingHash =
    record.pendingAlertHash === undefined ||
    record.pendingAlertHash === null ||
    (typeof record.pendingAlertHash === 'string' && SHA256_HEX_RE.test(record.pendingAlertHash));
  const validPendingAttemptId =
    record.pendingAttemptId === undefined ||
    record.pendingAttemptId === null ||
    (typeof record.pendingAttemptId === 'string' && ATTEMPT_ID_RE.test(record.pendingAttemptId));
  const validUpdatedAt =
    record.updatedAt === null ||
    (typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt));
  if (
    record.v !== DEDUPE_SCHEMA_VERSION ||
    !validHash ||
    !validPendingHash ||
    !validPendingAttemptId ||
    !validUpdatedAt
  ) {
    throw new DedupeIoError('Doctor alert dedupe state failed schema validation.');
  }

  return {
    v: DEDUPE_SCHEMA_VERSION,
    lastAlertHash: record.lastAlertHash as string | null,
    pendingAlertHash: (record.pendingAlertHash ?? null) as string | null,
    pendingAttemptId: (record.pendingAttemptId ?? null) as string | null,
    updatedAt: record.updatedAt as number | null,
  };
}

export async function writeDoctorAlertDedupeState(
  dataDir: string | undefined,
  state: DoctorAlertDedupeState,
): Promise<void> {
  const dir = await assertValidDataDir(dataDir);
  const filePath = path.join(dir, DEDUPE_FILENAME);

  try {
    const existing = await fs.lstat(filePath);
    if (!existing.isFile()) {
      throw new DedupeIoError('Doctor alert dedupe target is not a regular file.');
    }
  } catch (err) {
    if (err instanceof DedupeIoError) throw err;
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code !== 'ENOENT') {
      throw new DedupeIoError('Could not inspect doctor alert dedupe target.');
    }
  }

  const tmpPath = path.join(
    dir,
    `.${DEDUPE_FILENAME}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`,
  );
  const payload = JSON.stringify({
    v: DEDUPE_SCHEMA_VERSION,
    lastAlertHash: state.lastAlertHash,
    pendingAlertHash: state.pendingAlertHash ?? null,
    pendingAttemptId: state.pendingAttemptId ?? null,
    updatedAt: state.updatedAt,
  });

  let handle: fs.FileHandle | null = null;
  let dirHandle: fs.FileHandle | null = null;
  try {
    handle = await fs.open(tmpPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
    await handle.writeFile(payload, 'utf8');
    await handle.chmod(0o600);
    await handle.sync();
    await handle.close();
    handle = null;
    await fs.rename(tmpPath, filePath);
    await fs.chmod(filePath, 0o600);
    // Sync the parent directory so the atomic rename is durable across power loss / crash.
    dirHandle = await fs.open(dir, fs.constants.O_RDONLY);
    try {
      await dirHandle.sync();
    } catch (syncErr) {
      const code = (syncErr as NodeJS.ErrnoException | null)?.code;
      if (code !== 'EINVAL' && code !== 'EROFS' && code !== 'EBADF') {
        throw syncErr;
      }
    }
    await dirHandle.close();
    dirHandle = null;
  } catch {
    if (handle) {
      await handle.close().catch(() => undefined);
    }
    if (dirHandle) {
      await dirHandle.close().catch(() => undefined);
    }
    await fs.unlink(tmpPath).catch(() => undefined);
    throw new DedupeIoError('Could not persist doctor alert dedupe state.');
  }
}
