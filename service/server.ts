import crypto from 'node:crypto';
import http from 'node:http';
import { readServiceScheduleRequest, SERVICE_SCHEDULE_PATH } from '@openchamber/sdk';
import {
  isValidModelRef,
  isValidTarget,
  SCHEDULE_DOCTOR_CHECK_ID,
  STATUS_RECHECK_CONTROL_ID,
} from '../contract.ts';
import type { CompanionRunner } from './runner.ts';

const MAX_BODY_BYTES = 8 * 1024;

function authorized(header: string | undefined, expectedToken: string): boolean {
  if (!header || !header.startsWith('Bearer ')) return false;
  const supplied = header.slice(7);
  const a = Buffer.from(supplied, 'utf8');
  const b = Buffer.from(expectedToken, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  if (res.headersSent || res.destroyed) return;
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

class PayloadTooLargeError extends Error {}
class InvalidJsonError extends Error {}

function readTextBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const contentLength = Number(req.headers['content-length']);
    if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
      req.resume();
      reject(new PayloadTooLargeError('Request body too large.'));
      return;
    }
    const chunks: Buffer[] = [];
    let total = 0;
    let overflow = false;
    req.on('data', (chunk: Buffer | string) => {
      if (overflow) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > MAX_BODY_BYTES) {
        overflow = true;
        chunks.length = 0;
        return;
      }
      chunks.push(buf);
    });
    req.on('error', (err) => reject(err));
    req.on('end', () => {
      if (overflow) {
        reject(new PayloadTooLargeError('Request body too large.'));
        return;
      }
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
  });
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const raw = await readTextBody(req);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new InvalidJsonError('Request body must be valid JSON.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new InvalidJsonError('Request body must be a JSON object.');
  }
  return parsed as Record<string, unknown>;
}

export function createCompanionServer(options: {
  runner: CompanionRunner;
  token: string;
}): http.Server {
  const { runner, token } = options;

  return http.createServer((req, res) => {
    void (async () => {
      if (!authorized(req.headers.authorization, token)) {
        sendJson(res, 401, { error: 'unauthorized' });
        return;
      }

      let url: URL;
      try {
        url = new URL(req.url ?? '/', 'http://127.0.0.1');
      } catch {
        sendJson(res, 400, { error: 'invalid request url' });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/health') {
        sendJson(res, 200, { ok: true });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/state') {
        const eagerCatalog = url.searchParams.get('catalog') !== 'lazy';
        const state = await runner.getState({ eagerCatalog });
        sendJson(res, 200, state);
        return;
      }

      if (req.method === 'GET' && url.pathname === '/status') {
        const force = url.searchParams.get('refresh') === '1';
        const view = await runner.getStatusView(force);
        sendJson(res, 200, view);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/status') {
        const body = await readJsonBody(req);
        const keys = Object.keys(body);
        if (keys.some((k) => k !== 'id' && k !== 'value')) {
          sendJson(res, 400, { error: 'unexpected fields in request body', message: 'Unexpected fields in status action.' });
          return;
        }
        if (body.value !== undefined && typeof body.value !== 'string') {
          sendJson(res, 400, { error: 'invalid status action value', message: 'Invalid status action value.' });
          return;
        }
        if (body.id !== STATUS_RECHECK_CONTROL_ID) {
          sendJson(res, 400, { error: 'unknown status action', message: 'Unknown status action.' });
          return;
        }
        const view = await runner.getStatusView(true);
        sendJson(res, 200, view);
        return;
      }

      if (req.method === 'GET' && url.pathname === '/catalog') {
        const force = url.searchParams.get('refresh') === '1';
        const catalog = await runner.refreshCatalog(force);
        sendJson(res, 200, catalog);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/model') {
        const body = await readJsonBody(req);
        const keys = Object.keys(body);
        if (keys.some((k) => k !== 'target' && k !== 'model')) {
          sendJson(res, 400, { error: 'unexpected fields in request body' });
          return;
        }
        const target = body.target;
        const model = body.model;
        if (!isValidTarget(target)) {
          sendJson(res, 400, { error: 'invalid target' });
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

      if (req.method === 'POST' && url.pathname === SERVICE_SCHEDULE_PATH) {
        const rawBody = await readTextBody(req);
        const scheduleReq = readServiceScheduleRequest(rawBody);
        if (!scheduleReq) {
          sendJson(res, 400, { error: 'invalid schedule request' });
          return;
        }
        if (scheduleReq.id !== SCHEDULE_DOCTOR_CHECK_ID) {
          sendJson(res, 400, { error: 'unknown schedule id' });
          return;
        }
        const result = await runner.runScheduledDoctorCheck();
        if (!result.ok && (result.status === 'dedupe-io-error' || result.status === 'settings-error' || result.status === 'deadline-exceeded')) {
          sendJson(res, result.status === 'deadline-exceeded' ? 504 : 500, result);
          return;
        }
        sendJson(res, 200, result);
        return;
      }

      if (
        url.pathname === '/health' ||
        url.pathname === '/state' ||
        url.pathname === '/status' ||
        url.pathname === '/catalog' ||
        url.pathname === '/model' ||
        url.pathname === SERVICE_SCHEDULE_PATH
      ) {
        sendJson(res, 405, { error: 'method not allowed' });
        return;
      }

      sendJson(res, 404, { error: 'not found' });
    })().catch((error: unknown) => {
      if (error instanceof PayloadTooLargeError) {
        sendJson(res, 413, { error: error.message });
      } else if (error instanceof InvalidJsonError) {
        sendJson(res, 400, { error: error.message });
      } else {
        const message = error instanceof Error ? error.message : 'Toolkit companion service error.';
        sendJson(res, 502, { error: message });
      }
    });
  });
}
