import { describe, expect, test } from 'bun:test';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  createServiceHost,
  isServiceScheduleCron,
  OPENCHAMBER_HOST_CALLBACK_URL_ENV,
  SERVICE_HOST_PATH,
  SERVICE_SCHEDULE_PATH,
  SERVICE_SCHEDULE_WIRE_VERSION,
  ServiceHostError,
  type GuestNotifyRequest,
  type GuestStatusView,
} from '@openchamber/sdk';
import { guestNotifyRequestSchema, guestStatusViewSchema } from '@openchamber/sdk/schemas';
import {
  DOCTOR_ALERT_NOTIFICATION_TAG,
  INHERIT_OPTION_ID,
  PAGE_DIRTY_REASON_MAX,
  SCHEDULE_DOCTOR_CHECK_ID,
  SETTING_DOCTOR_ALERTS_ID,
  SETTING_TOOLKIT_PATH_ID,
  STATUS_SUMMARY_MAX,
  buildDoctorAlertNotification,
  buildStatusSummary,
  buildStatusView,
  countActiveModelOverrides,
  formatHostModelRef,
  isValidModelRef,
  isValidTarget,
  joinModelRef,
  parseCompanionSettings,
  parseToolkitDoctorState,
  parseToolkitModelsState,
  sanitizeReleaseId,
  sanitizeStatusText,
  splitModelRef,
  summarizePageDirty,
  toHostModelRef,
  validateToolkitPathSyntax,
} from '../contract.ts';
import { DEDUPE_FILENAME } from '../service/dedupe.ts';
import {
  CompanionRunner,
  STATUS_TTL_MS,
  TOOLKIT_MISSING_CONFIG_MESSAGE,
  buildChildEnv,
  parseModelCatalogStdout,
  sanitizeCliError,
  verifyExecutableToolkitPath,
  type ExecRunner,
} from '../service/runner.ts';
import { createCompanionServer } from '../service/server.ts';

function sampleToolkitJson(reviewerModel: string | null = 'provider-a/review-1#high') {
  return JSON.stringify({
    schema_version: 1,
    release_id: 'abc123def456',
    overlay_path: '/tmp/machine.local.jsonc',
    default_model: 'provider-a/main-1#high',
    agents: [
      {
        id: 'architect',
        description: 'Escalation architect',
        mode: 'subagent',
        model: null,
        inherits: true,
      },
      {
        id: 'reviewer',
        description: 'Code reviewer',
        mode: 'subagent',
        model: reviewerModel,
        inherits: reviewerModel === null,
      },
    ],
  });
}

function sampleDoctorJson(ok = true) {
  return JSON.stringify({
    ok,
    issues: ok ? [] : ['Rendered config drifted'],
    warnings: [],
    info: {
      release_id: 'abc123def456',
      effective_skills: ['agent-maintainer', 'execute-end-to-end', 'skill-creator'],
    },
  });
}

describe('contract helpers', () => {
  test('validates targets and model refs strictly', () => {
    expect(isValidTarget('default')).toBe(true);
    expect(isValidTarget('security-reviewer')).toBe(true);
    expect(isValidTarget('../escape')).toBe(false);
    expect(isValidTarget('BadCaps')).toBe(false);

    expect(isValidModelRef('github-copilot/gpt-6.2-sol#high')).toBe(true);
    expect(isValidModelRef('openrouter/~anthropic/claude-sonnet-latest')).toBe(true);
    expect(isValidModelRef('ollama/qwen2.5vl:7b')).toBe(true);
    expect(isValidModelRef('no-slash')).toBe(false);
    expect(isValidModelRef('provider/bad model')).toBe(false);
    expect(isValidModelRef('provider/bad//model')).toBe(false);
    expect(isValidModelRef('provider/../model')).toBe(false);
    expect(isValidModelRef('provider/model#')).toBe(false);
  });

  test('splits and joins model refs cleanly', () => {
    expect(splitModelRef(null)).toEqual({ baseModel: null, variant: '' });
    expect(splitModelRef('openai/gpt-6.3-astra#high')).toEqual({
      baseModel: 'openai/gpt-6.3-astra',
      variant: 'high',
    });
    expect(splitModelRef('openai/gpt-6.3-astra')).toEqual({
      baseModel: 'openai/gpt-6.3-astra',
      variant: '',
    });
    expect(joinModelRef('openai/gpt-6.3-astra', 'high')).toBe('openai/gpt-6.3-astra#high');
    expect(joinModelRef('openai/gpt-6.3-astra', '')).toBe('openai/gpt-6.3-astra');
    expect(joinModelRef(INHERIT_OPTION_ID, 'high')).toBeNull();
  });

  test('rejects unsupported toolkit schema versions', () => {
    expect(() => parseToolkitModelsState({ schema_version: 99, agents: [] })).toThrow('schema_version');
    expect(() => parseToolkitDoctorState({ nope: true })).toThrow('doctor');
  });

  test('summarizes dirty model cards within the host reason limit', () => {
    expect(summarizePageDirty([])).toEqual({ dirty: false });
    expect(summarizePageDirty(['  ', '\t'])).toEqual({ dirty: false });
    expect(summarizePageDirty(['Default session model'])).toEqual({
      dirty: true,
      reason: 'Unsaved model change for Default session model.',
    });
    expect(summarizePageDirty(['@reviewer'])).toEqual({
      dirty: true,
      reason: 'Unsaved model change for @reviewer.',
    });
    expect(summarizePageDirty(['Default session model', '@reviewer'])).toEqual({
      dirty: true,
      reason: '2 unsaved model changes (Default session model, @reviewer).',
    });

    const many = Array.from({ length: 20 }, (_, i) => `@agent-${String(i + 1).padStart(2, '0')}-specialist`);
    const summary = summarizePageDirty(many);
    expect(summary.dirty).toBe(true);
    expect(summary.reason).toBeDefined();
    expect(summary.reason!.length).toBeLessThanOrEqual(PAGE_DIRTY_REASON_MAX);
    expect(summary.reason).toContain('20 unsaved model changes');
    expect(summary.reason).toContain('more).');

    const hugeSingle = summarizePageDirty(['@' + 'a'.repeat(300)]);
    expect(hugeSingle.dirty).toBe(true);
    expect(hugeSingle.reason!.length).toBeLessThanOrEqual(PAGE_DIRTY_REASON_MAX);
  });
});

describe('runner safety & catalog parsing', () => {
  test('buildChildEnv strips OpenChamber service tokens and prepends local bins', () => {
    const env = buildChildEnv({
      HOME: '/tmp/fake-home',
      PATH: '/usr/bin:/bin',
      OPENCHAMBER_SERVICE_TOKEN: 'secret-bearer-token',
      OPENCHAMBER_HOST_CALLBACK_URL: 'http://127.0.0.1:9999',
      AWS_SECRET_ACCESS_KEY: 'super-secret',
    });
    expect(env.OPENCHAMBER_SERVICE_TOKEN).toBeUndefined();
    expect(env.OPENCHAMBER_HOST_CALLBACK_URL).toBeUndefined();
    expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined();
    expect(env.PATH.startsWith('/tmp/fake-home/.local/bin:/tmp/fake-home/.opencode/bin:')).toBe(true);
  });

  test('parseModelCatalogStdout strips ANSI, ignores noise, deduplicates & sorts', () => {
    const raw = '\x1b[32mopenai/gpt-6.2-sol\x1b[0m\nnot-a-model\nazure/gpt-6.2-sol\nopenai/gpt-6.2-sol\n';
    expect(parseModelCatalogStdout(raw)).toEqual(['azure/gpt-6.2-sol', 'openai/gpt-6.2-sol']);
  });

  test('sanitizeCliError gives actionable ENOENT message and suppresses secret lines', () => {
    expect(sanitizeCliError('toolkit', { code: null, signal: null, stdout: '', stderr: '', enoent: true }))
      .toContain('mv2sa/agent-toolkit');
    expect(sanitizeCliError('toolkit', { code: 1, signal: null, stdout: '', stderr: 'Authorization: Bearer topsecret' }))
      .toBe("'toolkit' exited with code 1.");
    expect(sanitizeCliError('toolkit', { code: 1, signal: null, stdout: '', stderr: '{"password":"private-value"}' }))
      .toBe("'toolkit' exited with code 1.");
  });
});

describe('HTTP companion server', () => {
  async function startTestServer(execFn: ExecRunner, token = 'test-token-123') {
    const runner = new CompanionRunner({ execFn, env: { HOME: '/tmp/test', PATH: '/usr/bin' } });
    const server = createCompanionServer({ runner, token });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('expected TCP address');
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    return {
      baseUrl,
      token,
      close: async () => {
        runner.stop();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      },
    };
  }

  test('enforces bearer auth and serves health, state, catalog & model mutations', async () => {
    let currentReviewer: string | null = 'provider-a/review-1#high';
    const seenCalls: Array<{ file: string; args: readonly string[] }> = [];

    const mockExec: ExecRunner = async (file, args) => {
      seenCalls.push({ file, args });
      if (file === 'toolkit' && args[0] === 'model' && args[1] === 'list') {
        return { code: 0, signal: null, stdout: sampleToolkitJson(currentReviewer), stderr: '' };
      }
      if (file === 'toolkit' && args[0] === 'model' && args[1] === 'set') {
        currentReviewer = args[3] ?? null;
        return { code: 0, signal: null, stdout: sampleToolkitJson(currentReviewer), stderr: '' };
      }
      if (file === 'toolkit' && args[0] === 'model' && args[1] === 'clear') {
        currentReviewer = null;
        return { code: 0, signal: null, stdout: sampleToolkitJson(currentReviewer), stderr: '' };
      }
      if (file === 'toolkit' && args[0] === 'doctor') {
        return { code: 0, signal: null, stdout: sampleDoctorJson(true), stderr: '' };
      }
      if (file === 'opencode' && args[0] === 'models') {
        return { code: 0, signal: null, stdout: 'provider-a/main-1\nprovider-b/review-2\n', stderr: '' };
      }
      return { code: 1, signal: null, stdout: '', stderr: 'unexpected command' };
    };

    const srv = await startTestServer(mockExec);
    try {
      // Unauthenticated request rejected
      const unauth = await fetch(`${srv.baseUrl}/health`);
      expect(unauth.status).toBe(401);

      const headers = { authorization: `Bearer ${srv.token}`, 'content-type': 'application/json' };

      // Health
      const health = await fetch(`${srv.baseUrl}/health`, { headers });
      expect(health.status).toBe(200);
      expect(await health.json()).toEqual({ ok: true });

      // State + catalog
      const stateRes = await fetch(`${srv.baseUrl}/state`, { headers });
      expect(stateRes.status).toBe(200);
      const stateBody = await stateRes.json() as { toolkit: { agents: Array<{ id: string; model: string | null }> }; doctor: { ok: boolean } };
      expect(stateBody.doctor.ok).toBe(true);
      expect(stateBody.toolkit.agents.find((a) => a.id === 'reviewer')?.model).toBe('provider-a/review-1#high');

      const catRes = await fetch(`${srv.baseUrl}/catalog?refresh=1`, { headers });
      expect(catRes.status).toBe(200);
      const catBody = await catRes.json() as { models: string[] };
      expect(catBody.models).toEqual(['provider-a/main-1', 'provider-b/review-2']);

      // Set model
      const setRes = await fetch(`${srv.baseUrl}/model`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ target: 'reviewer', model: 'provider-b/review-2#medium' }),
      });
      expect(setRes.status).toBe(200);
      const setBody = await setRes.json() as { toolkit: { agents: Array<{ id: string; model: string | null }> } };
      expect(setBody.toolkit.agents.find((a) => a.id === 'reviewer')?.model).toBe('provider-b/review-2#medium');

      // Clear model (inherit)
      const clrRes = await fetch(`${srv.baseUrl}/model`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ target: 'reviewer', model: null }),
      });
      expect(clrRes.status).toBe(200);
      const clrBody = await clrRes.json() as { toolkit: { agents: Array<{ id: string; inherits: boolean }> } };
      expect(clrBody.toolkit.agents.find((a) => a.id === 'reviewer')?.inherits).toBe(true);

      // Invalid payloads rejected with 400 before invoking toolkit
      const badTarget = await fetch(`${srv.baseUrl}/model`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ target: '../bad', model: 'provider-a/main-1' }),
      });
      expect(badTarget.status).toBe(400);

      const extraField = await fetch(`${srv.baseUrl}/model`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ target: 'reviewer', model: null, extra: true }),
      });
      expect(extraField.status).toBe(400);

      // Oversized payload rejected with 413
      const huge = await fetch(`${srv.baseUrl}/model`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ target: 'reviewer', model: 'a/' + 'x'.repeat(10_000) }),
      });
      expect(huge.status).toBe(413);

      // Verify exact CLI invocations never used shell or unvalidated args
      expect(seenCalls.some((c) => c.file === 'toolkit' && c.args.join(' ') === 'model set reviewer provider-b/review-2#medium')).toBe(true);
      expect(seenCalls.some((c) => c.file === 'toolkit' && c.args.join(' ') === 'model clear reviewer')).toBe(true);
    } finally {
      await srv.close();
    }
  });

  test('returns structured doctor issues when toolkit doctor exits 1', async () => {
    const mockExec: ExecRunner = async (file, args) => {
      if (file === 'toolkit' && args[0] === 'model') {
        return { code: 0, signal: null, stdout: sampleToolkitJson(null), stderr: '' };
      }
      if (file === 'toolkit' && args[0] === 'doctor') {
        return { code: 1, signal: null, stdout: sampleDoctorJson(false), stderr: '' };
      }
      return { code: 0, signal: null, stdout: '', stderr: '' };
    };
    const srv = await startTestServer(mockExec);
    try {
      const resp = await fetch(`${srv.baseUrl}/state`, {
        headers: { authorization: `Bearer ${srv.token}` },
      });
      expect(resp.status).toBe(200);
      const data = await resp.json() as { doctor: { ok: boolean; issues: string[] } };
      expect(data.doctor.ok).toBe(false);
      expect(data.doctor.issues).toEqual(['Rendered config drifted']);
    } finally {
      await srv.close();
    }
  });

  test('skips eager opencode catalog spawn when GET /state requests lazy catalog', async () => {
    const seenCalls: Array<{ file: string; args: readonly string[] }> = [];
    const mockExec: ExecRunner = async (file, args) => {
      seenCalls.push({ file, args });
      if (file === 'toolkit' && args[0] === 'model') {
        return { code: 0, signal: null, stdout: sampleToolkitJson(null), stderr: '' };
      }
      if (file === 'toolkit' && args[0] === 'doctor') {
        return { code: 0, signal: null, stdout: sampleDoctorJson(true), stderr: '' };
      }
      if (file === 'opencode' && args[0] === 'models') {
        return { code: 0, signal: null, stdout: 'provider-a/main-1\n', stderr: '' };
      }
      return { code: 1, signal: null, stdout: '', stderr: 'unexpected' };
    };
    const srv = await startTestServer(mockExec);
    try {
      const headers = { authorization: `Bearer ${srv.token}` };
      const lazyRes = await fetch(`${srv.baseUrl}/state?catalog=lazy`, { headers });
      expect(lazyRes.status).toBe(200);
      const lazyBody = await lazyRes.json() as { catalog: { loading: boolean; fetchedAt: number | null; models: string[] } };
      expect(lazyBody.catalog.loading).toBe(false);
      expect(lazyBody.catalog.fetchedAt).toBeNull();
      expect(lazyBody.catalog.models).toEqual([]);
      expect(seenCalls.some((c) => c.file === 'opencode')).toBe(false);

      // Explicit on-demand catalog load still works when Custom ID or Refresh catalog is invoked.
      const catRes = await fetch(`${srv.baseUrl}/catalog`, { headers });
      expect(catRes.status).toBe(200);
      const catBody = await catRes.json() as { models: string[] };
      expect(catBody.models).toEqual(['provider-a/main-1']);
      expect(seenCalls.filter((c) => c.file === 'opencode')).toHaveLength(1);
    } finally {
      await srv.close();
    }
  });

  test('serves schema-valid Work Status GET /status, caches within TTL, and handles POST /status recheck', async () => {
    let nowMs = 1_000_000;
    let doctorOk = true;
    let issues: string[] = [];
    let warnings: string[] = [];
    let reviewerModel: string | null = 'provider-a/review-1#high';
    let toolkitListCalls = 0;

    const mockExec: ExecRunner = async (file, args) => {
      if (file === 'toolkit' && args[0] === 'model' && args[1] === 'list') {
        toolkitListCalls += 1;
        return {
          code: 0,
          signal: null,
          stdout: JSON.stringify({
            schema_version: 1,
            release_id: 'v1.3.0',
            overlay_path: '/home/secret-user/.config/agent-toolkit/machine.local.jsonc',
            default_model: 'provider-a/main-1#high',
            agents: [
              { id: 'architect', description: 'Escalation', mode: 'subagent', model: null, inherits: true },
              { id: 'reviewer', description: 'Reviewer', mode: 'subagent', model: reviewerModel, inherits: reviewerModel === null },
            ],
          }),
          stderr: '',
        };
      }
      if (file === 'toolkit' && args[0] === 'model' && args[1] === 'clear') {
        reviewerModel = null;
        return {
          code: 0,
          signal: null,
          stdout: JSON.stringify({
            schema_version: 1,
            release_id: 'v1.3.0',
            overlay_path: '/home/secret-user/.config/agent-toolkit/machine.local.jsonc',
            default_model: 'provider-a/main-1#high',
            agents: [
              { id: 'architect', description: 'Escalation', mode: 'subagent', model: null, inherits: true },
              { id: 'reviewer', description: 'Reviewer', mode: 'subagent', model: null, inherits: true },
            ],
          }),
          stderr: '',
        };
      }
      if (file === 'toolkit' && args[0] === 'doctor') {
        return {
          code: doctorOk ? 0 : 1,
          signal: null,
          stdout: JSON.stringify({
            ok: doctorOk,
            issues,
            warnings,
            info: { release_id: 'v1.3.0', effective_skills: [] },
          }),
          stderr: '',
        };
      }
      return { code: 0, signal: null, stdout: '', stderr: '' };
    };

    const runner = new CompanionRunner({
      execFn: mockExec,
      now: () => nowMs,
      env: { HOME: '/tmp/test', PATH: '/usr/bin' },
    });
    const server = createCompanionServer({ runner, token: 'status-token' });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('expected TCP address');
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const headers = { authorization: 'Bearer status-token', 'content-type': 'application/json' };

    try {
      const res1 = await fetch(`${baseUrl}/status`, { headers });
      expect(res1.status).toBe(200);
      const view1 = await res1.json() as GuestStatusView;
      expect(guestStatusViewSchema.safeParse(view1).success).toBe(true);
      expect(view1.summary).toBe('v1.3.0 · Healthy');
      expect(view1.controls).toEqual([{ kind: 'button', id: 'recheck', label: 'Recheck' }]);
      expect(JSON.stringify(view1)).not.toContain('secret-user');
      expect(JSON.stringify(view1)).not.toContain('machine.local.jsonc');
      expect(toolkitListCalls).toBe(1);

      // Cached read within TTL does not re-run toolkit.
      nowMs += 10_000;
      const res2 = await fetch(`${baseUrl}/status`, { headers });
      expect(res2.status).toBe(200);
      expect(toolkitListCalls).toBe(1);

      // Mutating a model updates cached status override count immediately.
      const clr = await fetch(`${baseUrl}/model`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ target: 'reviewer', model: null }),
      });
      expect(clr.status).toBe(200);
      const resAfterClear = await fetch(`${baseUrl}/status`, { headers });
      const viewAfterClear = await resAfterClear.json() as GuestStatusView;
      expect(guestStatusViewSchema.safeParse(viewAfterClear).success).toBe(true);
      const overridesRow = viewAfterClear.rows.find((row) => row.id === 'overrides');
      expect(overridesRow && overridesRow.kind === 'line' ? overridesRow.value : null).toBe('1 active');
      expect(toolkitListCalls).toBe(1);

      // POST /status with recheck bypasses cache and surfaces sanitized doctor issues.
      doctorOk = false;
      issues = [
        '/home/secret-user/.config/opencode/opencode.json mode is 0644',
        'Authorization: Bearer ghp_topsecretvalue12345',
      ];
      warnings = ['Global skill lockfile outdated'];

      const recheckRes = await fetch(`${baseUrl}/status`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ id: 'recheck' }),
      });
      expect(recheckRes.status).toBe(200);
      const recheckView = await recheckRes.json() as GuestStatusView;
      expect(guestStatusViewSchema.safeParse(recheckView).success).toBe(true);
      expect(recheckView.summary).toBe('2 doctor issues');
      expect(toolkitListCalls).toBe(2);
      const rawJson = JSON.stringify(recheckView);
      expect(rawJson).not.toContain('secret-user');
      expect(rawJson).not.toContain('ghp_topsecretvalue12345');
      expect(rawJson).toContain('opencode.json mode is 0644');
      expect(rawJson).toContain('Sensitive detail redacted');

      // Advancing beyond TTL refreshes again.
      nowMs += STATUS_TTL_MS + 1;
      const resAfterTtl = await fetch(`${baseUrl}/status`, { headers });
      expect(resAfterTtl.status).toBe(200);
      expect(toolkitListCalls).toBe(3);

      // Unknown action and unsupported methods are rejected.
      const badAction = await fetch(`${baseUrl}/status`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ id: 'unknown' }),
      });
      expect(badAction.status).toBe(400);

      const badFields = await fetch(`${baseUrl}/status`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ id: 'recheck', extra: true }),
      });
      expect(badFields.status).toBe(400);

      const badMethod = await fetch(`${baseUrl}/status`, { method: 'DELETE', headers });
      expect(badMethod.status).toBe(405);
    } finally {
      runner.stop();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test('reports and clears serviceHost.needsConfiguration on toolkit ENOENT and stays fail-safe without IPC env', async () => {
    // 1. Fail-safe when createServiceHost has no host IPC env vars.
    const enoentExec: ExecRunner = async () => ({
      code: null,
      signal: null,
      stdout: '',
      stderr: '',
      enoent: true,
    });
    const noEnvRunner = new CompanionRunner({
      execFn: enoentExec,
      serviceHost: createServiceHost({ env: {} }),
    });
    const fallbackView = await noEnvRunner.getStatusView();
    expect(guestStatusViewSchema.safeParse(fallbackView).success).toBe(true);
    expect(fallbackView.summary).toBe('Toolkit CLI not found');

    // 2. Real loopback callback listener + real createServiceHost verifies ENOENT -> clear lifecycle.
    const statusCalls: Array<string | null> = [];
    const callbackServer = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        if (req.url === SERVICE_HOST_PATH && req.headers.authorization === 'Bearer ipc-secret') {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
            method: string;
            input: { needsConfiguration: string | null };
          };
          if (parsed.method === 'status.set') {
            statusCalls.push(parsed.input.needsConfiguration);
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ result: { saved: true } }));
            return;
          }
          if (parsed.method === 'settings.read') {
            res.writeHead(200, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ result: { settings: {} } }));
            return;
          }
        }
        res.writeHead(404);
        res.end();
      });
    });
    await new Promise<void>((resolve) => callbackServer.listen(0, '127.0.0.1', resolve));
    const cbAddr = callbackServer.address();
    if (!cbAddr || typeof cbAddr === 'string') throw new Error('expected callback TCP address');

    let missingToolkit = true;
    let doctorOk = false;
    const toggleExec: ExecRunner = async (file, args) => {
      if (file === 'toolkit' && missingToolkit) {
        return { code: null, signal: null, stdout: '', stderr: '', enoent: true };
      }
      if (file === 'toolkit' && args[0] === 'model') {
        return { code: 0, signal: null, stdout: sampleToolkitJson(null), stderr: '' };
      }
      if (file === 'toolkit' && args[0] === 'doctor') {
        return { code: doctorOk ? 0 : 1, signal: null, stdout: sampleDoctorJson(doctorOk), stderr: '' };
      }
      return { code: 0, signal: null, stdout: '', stderr: '' };
    };

    const serviceHost = createServiceHost({
      env: {
        [OPENCHAMBER_HOST_CALLBACK_URL_ENV]: `http://127.0.0.1:${cbAddr.port}`,
        OPENCHAMBER_SERVICE_TOKEN: 'ipc-secret',
      },
    });
    const runner = new CompanionRunner({ execFn: toggleExec, serviceHost });

    try {
      // Parallel model + doctor ENOENT produces a single deduplicated needsConfiguration call.
      const missingView = await runner.getStatusView(true);
      await runner.flushNeedsConfiguration();
      expect(guestStatusViewSchema.safeParse(missingView).success).toBe(true);
      expect(statusCalls).toEqual([TOOLKIT_MISSING_CONFIG_MESSAGE]);

      // Repeated ENOENT recheck does not spam needsConfiguration.
      await runner.getStatusView(true);
      await runner.flushNeedsConfiguration();
      expect(statusCalls).toEqual([TOOLKIT_MISSING_CONFIG_MESSAGE]);

      // Once toolkit is installed (even if doctor exits 1 with JSON issues), needsConfiguration clears with null.
      missingToolkit = false;
      const unhealthyView = await runner.getStatusView(true);
      await runner.flushNeedsConfiguration();
      expect(guestStatusViewSchema.safeParse(unhealthyView).success).toBe(true);
      expect(unhealthyView.summary).toBe('1 doctor issue');
      expect(statusCalls).toEqual([TOOLKIT_MISSING_CONFIG_MESSAGE, null]);

      // Subsequent healthy check does not spam clear again.
      doctorOk = true;
      await runner.getStatusView(true);
      await runner.flushNeedsConfiguration();
      expect(statusCalls).toEqual([TOOLKIT_MISSING_CONFIG_MESSAGE, null]);
    } finally {
      runner.stop();
      await new Promise<void>((resolve) => callbackServer.close(() => resolve()));
    }
  });

  test('decouples needsConfiguration IPC from toolkit command completion when callback stalls', async () => {
    let releaseIpc!: () => void;
    const ipcStarted = new Promise<void>((resolve) => {
      releaseIpc = resolve;
    });
    let resolveStalled!: () => void;
    const stalledCall = new Promise<void>((resolve) => {
      resolveStalled = resolve;
    });
    const received: Array<string | null> = [];

    const mockExec: ExecRunner = async (file, args) => {
      if (file === 'toolkit' && args[0] === 'model') {
        return { code: 0, signal: null, stdout: sampleToolkitJson(null), stderr: '' };
      }
      if (file === 'toolkit' && args[0] === 'doctor') {
        return { code: 0, signal: null, stdout: sampleDoctorJson(true), stderr: '' };
      }
      return { code: 0, signal: null, stdout: '', stderr: '' };
    };

    const runner = new CompanionRunner({
      execFn: mockExec,
      serviceHost: {
        needsConfiguration: async (message) => {
          received.push(message);
          releaseIpc();
          await stalledCall;
          return { saved: true };
        },
      },
    });

    try {
      // Must return immediately without awaiting the stalled IPC callback.
      const state = await runner.getState({ eagerCatalog: false });
      expect(state.doctor.ok).toBe(true);
      const updated = await runner.setOrClearModel('reviewer', 'provider-a/review-2#high');
      expect(updated.changed.model).toBe('provider-a/review-2#high');
      await ipcStarted;
      expect(received).toEqual([null]);
      resolveStalled();
      await runner.flushNeedsConfiguration();
    } finally {
      resolveStalled();
      runner.stop();
    }
  });

  test('delivers superseding needsConfiguration targets after rejected IPC in both directions', async () => {
    // Direction 1: ENOENT IPC rejects while clear (null) supersedes it.
    let rejectFirst!: (err: Error) => void;
    let notifyAttempt = 0;
    const seen1: Array<string | null> = [];
    let markFirstStarted!: () => void;
    const firstStarted = new Promise<void>((resolve) => { markFirstStarted = resolve; });

    let missing1 = true;
    const exec1: ExecRunner = async (file, args) => {
      if (file === 'toolkit' && missing1) {
        return { code: null, signal: null, stdout: '', stderr: '', enoent: true };
      }
      if (file === 'toolkit' && args[0] === 'model') {
        return { code: 0, signal: null, stdout: sampleToolkitJson(null), stderr: '' };
      }
      return { code: 0, signal: null, stdout: sampleDoctorJson(true), stderr: '' };
    };

    const runner1 = new CompanionRunner({
      execFn: exec1,
      serviceHost: {
        needsConfiguration: (message) => {
          notifyAttempt += 1;
          seen1.push(message);
          if (notifyAttempt === 1) {
            markFirstStarted();
            return new Promise<never>((_, reject) => { rejectFirst = reject; });
          }
          return Promise.resolve({ saved: true });
        },
      },
    });

    await expect(runner1.getModels()).rejects.toThrow('toolkit');
    await firstStarted;
    missing1 = false;
    await runner1.getModels();
    rejectFirst(new Error('IPC failed'));
    await runner1.flushNeedsConfiguration();
    expect(seen1).toEqual([TOOLKIT_MISSING_CONFIG_MESSAGE, null]);
    runner1.stop();

    // Direction 2: clear (null) IPC rejects while ENOENT supersedes it.
    let rejectClear!: (err: Error) => void;
    let clearAttempt = 0;
    const seen2: Array<string | null> = [];
    let markClearStarted!: () => void;
    const clearStarted = new Promise<void>((resolve) => { markClearStarted = resolve; });

    let missing2 = false;
    const exec2: ExecRunner = async (file, args) => {
      if (file === 'toolkit' && missing2) {
        return { code: null, signal: null, stdout: '', stderr: '', enoent: true };
      }
      if (file === 'toolkit' && args[0] === 'model') {
        return { code: 0, signal: null, stdout: sampleToolkitJson(null), stderr: '' };
      }
      return { code: 0, signal: null, stdout: sampleDoctorJson(true), stderr: '' };
    };

    const runner2 = new CompanionRunner({
      execFn: exec2,
      serviceHost: {
        needsConfiguration: (message) => {
          clearAttempt += 1;
          seen2.push(message);
          if (clearAttempt === 1) {
            markClearStarted();
            return new Promise<never>((_, reject) => { rejectClear = reject; });
          }
          return Promise.resolve({ saved: true });
        },
      },
    });

    await runner2.getModels();
    await clearStarted;
    missing2 = true;
    await expect(runner2.getModels()).rejects.toThrow('toolkit');
    rejectClear(new Error('IPC failed'));
    await runner2.flushNeedsConfiguration();
    expect(seen2).toEqual([null, TOOLKIT_MISSING_CONFIG_MESSAGE]);
    runner2.stop();
  });

  test('prevents slow out-of-order getState from overwriting newer mutation or forced recheck status cache', async () => {
    // 1. Slow getState finishes after setOrClearModel completes.
    let releaseSlowList!: () => void;
    const slowListGate = new Promise<void>((resolve) => { releaseSlowList = resolve; });
    let slowListStarted!: () => void;
    const slowListReady = new Promise<void>((resolve) => { slowListStarted = resolve; });
    let listCalls = 0;
    let currentReviewer: string | null = 'provider-a/review-1#high';

    const execOrder1: ExecRunner = async (file, args) => {
      if (file === 'toolkit' && args[0] === 'model' && args[1] === 'list') {
        listCalls += 1;
        if (listCalls === 1) {
          slowListStarted();
          await slowListGate;
          // Returns stale pre-mutation snapshot with 2 active overrides.
          return { code: 0, signal: null, stdout: sampleToolkitJson('provider-a/review-1#high'), stderr: '' };
        }
        return { code: 0, signal: null, stdout: sampleToolkitJson(currentReviewer), stderr: '' };
      }
      if (file === 'toolkit' && args[0] === 'model' && args[1] === 'clear') {
        currentReviewer = null;
        return { code: 0, signal: null, stdout: sampleToolkitJson(null), stderr: '' };
      }
      if (file === 'toolkit' && args[0] === 'doctor') {
        return { code: 0, signal: null, stdout: sampleDoctorJson(true), stderr: '' };
      }
      return { code: 0, signal: null, stdout: '', stderr: '' };
    };

    const runner1 = new CompanionRunner({ execFn: execOrder1, now: () => 500_000 });
    const slowStatePromise = runner1.getState({ eagerCatalog: false });
    await slowListReady;

    // Mutation clears reviewer override (leaving 1 active override: default model).
    await runner1.setOrClearModel('reviewer', null);
    releaseSlowList();
    await slowStatePromise;

    const cachedView1 = await runner1.getStatusView(false);
    const overridesRow1 = cachedView1.rows.find((row) => row.id === 'overrides');
    expect(overridesRow1 && overridesRow1.kind === 'line' ? overridesRow1.value : null).toBe('1 active');
    runner1.stop();

    // 2. Slow getState finishes after forced recheck detects doctor failure.
    let releaseSlowDoctor!: () => void;
    const slowDoctorGate = new Promise<void>((resolve) => { releaseSlowDoctor = resolve; });
    let slowDoctorStarted!: () => void;
    const slowDoctorReady = new Promise<void>((resolve) => { slowDoctorStarted = resolve; });
    let doctorCalls = 0;

    const execOrder2: ExecRunner = async (file, args) => {
      if (file === 'toolkit' && args[0] === 'model') {
        return { code: 0, signal: null, stdout: sampleToolkitJson(null), stderr: '' };
      }
      if (file === 'toolkit' && args[0] === 'doctor') {
        doctorCalls += 1;
        if (doctorCalls === 1) {
          slowDoctorStarted();
          await slowDoctorGate;
          return { code: 0, signal: null, stdout: sampleDoctorJson(true), stderr: '' };
        }
        return { code: 1, signal: null, stdout: sampleDoctorJson(false), stderr: '' };
      }
      return { code: 0, signal: null, stdout: '', stderr: '' };
    };

    const runner2 = new CompanionRunner({ execFn: execOrder2, now: () => 500_000 });
    const slowState2 = runner2.getState({ eagerCatalog: false });
    await slowDoctorReady;

    const freshRecheck = await runner2.getStatusView(true);
    expect(freshRecheck.summary).toBe('1 doctor issue');

    releaseSlowDoctor();
    await slowState2;

    const cachedView2 = await runner2.getStatusView(false);
    expect(cachedView2.summary).toBe('1 doctor issue');
    runner2.stop();
  });
});

describe('host model picker and status view helpers', () => {
  test('converts model refs to and from OpenChamber GuestModelRef', () => {
    expect(toHostModelRef(null)).toBeNull();
    expect(toHostModelRef('no-slash')).toBeNull();
    expect(toHostModelRef('github-copilot/gpt-5#high')).toEqual({
      providerID: 'github-copilot',
      modelID: 'gpt-5',
    });
    expect(toHostModelRef('openrouter/~anthropic/claude-sonnet-latest#medium')).toEqual({
      providerID: 'openrouter',
      modelID: '~anthropic/claude-sonnet-latest',
    });

    expect(formatHostModelRef({ providerID: 'openai', modelID: 'gpt-5' })).toBe('openai/gpt-5');
    expect(formatHostModelRef({ providerID: 'openrouter', modelID: '~anthropic/claude-sonnet' }))
      .toBe('openrouter/~anthropic/claude-sonnet');
    expect(formatHostModelRef({ providerID: '', modelID: 'gpt-5' })).toBeNull();
    expect(formatHostModelRef({ providerID: 'openai', modelID: '../escape' })).toBeNull();
    expect(formatHostModelRef(null)).toBeNull();
  });

  test('sanitizes paths, file URLs, and quoted credentials and validates release IDs strictly', () => {
    expect(sanitizeStatusText('\x1b[31m/home/alice/.config/opencode/opencode.json drifted\x1b[0m'))
      .toBe('opencode.json drifted');
    expect(sanitizeStatusText('Check ~/.config/agent-toolkit/machine.local.jsonc permissions'))
      .toBe('Check machine.local.jsonc permissions');
    expect(sanitizeStatusText('C:\\Users\\alice\\AppData\\opencode.json missing'))
      .toBe('opencode.json missing');
    expect(sanitizeStatusText('C:/Users/alice/AppData/opencode.json missing'))
      .toBe('opencode.json missing');
    expect(sanitizeStatusText('\\\\fileserver\\private\\opencode.json unreadable'))
      .toBe('opencode.json unreadable');
    expect(sanitizeStatusText('file:///home/alice/config.json is stale'))
      .toBe('config.json is stale');
    expect(sanitizeStatusText('{"password":"private-value"}'))
      .toContain('Sensitive detail redacted');
    expect(sanitizeStatusText('{"apiKey": "my-secret-value"}'))
      .toContain('Sensitive detail redacted');
    expect(sanitizeStatusText('https://alice:hunter2@example.com/hook failed'))
      .toContain('Sensitive detail redacted');
    expect(sanitizeStatusText('token=supersecret123'))
      .toContain('Sensitive detail redacted');
    expect(sanitizeStatusText('Invalid ../secret/file reference'))
      .toContain('Toolkit diagnostic detail omitted');
    expect(sanitizeStatusText('Error reading /root'))
      .toContain('Toolkit diagnostic detail omitted');
    expect(sanitizeStatusText('Model github-copilot/gpt-5 is valid'))
      .toBe('Model github-copilot/gpt-5 is valid');

    // Release ID strict allowlist rejects paths, URLs, and secrets while keeping valid release labels.
    expect(sanitizeReleaseId('v1.3.0-daefc940c275')).toBe('v1.3.0-daefc940c275');
    expect(sanitizeReleaseId('file:///home/alice/v1.3.0')).toBeNull();
    expect(sanitizeReleaseId('/home/alice/release')).toBeNull();
    expect(sanitizeReleaseId('{"password":"private-value"}')).toBeNull();
    expect(sanitizeReleaseId('../escape')).toBeNull();

    const toolkit = parseToolkitModelsState(JSON.parse(sampleToolkitJson('provider-a/review-1#high')));
    expect(countActiveModelOverrides(toolkit)).toEqual({
      total: 2,
      defaultOverride: true,
      specialistOverrides: 1,
      specialistTotal: 2,
    });

    const longRelease = `v${'9'.repeat(90)}`;
    const longSummary = buildStatusSummary({
      releaseId: longRelease,
      doctor: { ok: true, issues: [], warnings: [], info: {} },
    });
    expect(longSummary.length).toBeLessThanOrEqual(STATUS_SUMMARY_MAX);
    expect(longSummary.endsWith(' · Healthy')).toBe(true);

    // Corrupted/sensitive release_id fails closed to Not installed and Healthy summary.
    const unsafeReleaseView = buildStatusView({
      toolkit: { ...toolkit, release_id: 'file:///home/alice/secret' },
      doctor: { ok: true, issues: [], warnings: [], info: {} },
    });
    expect(guestStatusViewSchema.safeParse(unsafeReleaseView).success).toBe(true);
    expect(unsafeReleaseView.summary).toBe('Healthy');
    const releaseRow = unsafeReleaseView.rows.find((row) => row.id === 'release');
    expect(releaseRow && releaseRow.kind === 'line' ? releaseRow.value : null).toBe('Not installed');
    expect(JSON.stringify(unsafeReleaseView)).not.toContain('alice');

    // CLI error path also sanitizes quoted credentials and file URLs.
    const errorView = buildStatusView({
      error: { message: 'Failed at file:///home/alice/config.json with {"password":"private-value"}' },
    });
    expect(guestStatusViewSchema.safeParse(errorView).success).toBe(true);
    expect(JSON.stringify(errorView)).not.toContain('alice');
    expect(JSON.stringify(errorView)).not.toContain('private-value');

    const overflowView = buildStatusView({
      toolkit: { ...toolkit, release_id: longRelease },
      doctor: {
        ok: false,
        issues: Array.from({ length: 8 }, (_, i) => `/home/alice/file-${i}.json issue ${i}`),
        warnings: Array.from({ length: 5 }, (_, i) => `Warning ${i}`),
        info: {},
      },
    });
    expect(guestStatusViewSchema.safeParse(overflowView).success).toBe(true);
    expect(overflowView.rows.some((row) => row.id === 'more-notes')).toBe(true);
    expect(JSON.stringify(overflowView)).not.toContain('/home/alice');
    expect(overflowView.summary).toBe('8 doctor issues');
  });
});

describe('native settings, toolkit-path validation, and scheduled doctor alerts', () => {
  test('validates package.json contributes.settings against OpenChamber settings-schemas rules', async () => {
    const raw = await fs.readFile(path.resolve(import.meta.dir, '../package.json'), 'utf8');
    const pkg = JSON.parse(raw) as {
      openchamber: {
        contributes: {
          capabilities?: string[];
          service?: { schedule?: Array<{ id: string; cron: string }> };
          settings?: Array<{
            title: string;
            fields: Array<{
              id: string;
              type: string;
              label: string;
              description?: string;
              default?: unknown;
              secret?: boolean;
              options?: Array<{ value: string; label: string }>;
            }>;
          }>;
        };
      };
    };
    const { contributes } = pkg.openchamber;
    expect(contributes.capabilities).toContain('notify');
    expect(contributes.service?.schedule).toEqual([
      { id: SCHEDULE_DOCTOR_CHECK_ID, cron: '0 14 * * *' },
    ]);
    expect(isServiceScheduleCron('0 14 * * *')).toBe(true);

    const sections = contributes.settings;
    expect(Array.isArray(sections)).toBe(true);
    expect(sections!.length).toBeGreaterThanOrEqual(1);
    expect(sections!.length).toBeLessThanOrEqual(8);

    const idRe = /^[a-z][a-z0-9-]*$/;
    const seenIds = new Set<string>();
    for (const section of sections!) {
      expect(Object.keys(section).sort()).toEqual(['fields', 'title']);
      expect(section.title.trim().length).toBeGreaterThanOrEqual(1);
      expect(section.title.trim().length).toBeLessThanOrEqual(120);
      expect(section.fields.length).toBeGreaterThanOrEqual(1);
      expect(section.fields.length).toBeLessThanOrEqual(32);
      for (const field of section.fields) {
        expect(idRe.test(field.id)).toBe(true);
        expect(field.id.length).toBeLessThanOrEqual(64);
        expect(field.id).not.toBe('constructor');
        expect(field.id).not.toBe('prototype');
        expect(seenIds.has(field.id)).toBe(false);
        seenIds.add(field.id);
        expect(field.label.trim().length).toBeGreaterThanOrEqual(1);
        expect(field.label.trim().length).toBeLessThanOrEqual(120);
        if (field.description !== undefined) {
          expect(field.description.trim().length).toBeGreaterThanOrEqual(1);
          expect(field.description.trim().length).toBeLessThanOrEqual(500);
        }
        if (field.type === 'text') {
          if (field.default !== undefined) {
            expect(typeof field.default).toBe('string');
            expect((field.default as string).length).toBeLessThanOrEqual(2000);
          }
          expect(!(field.secret && field.default !== undefined)).toBe(true);
        } else if (field.type === 'boolean') {
          if (field.default !== undefined) {
            expect(typeof field.default).toBe('boolean');
          }
        } else {
          throw new Error(`Unexpected field type ${field.type}`);
        }
      }
    }
    expect(seenIds.has(SETTING_TOOLKIT_PATH_ID)).toBe(true);
    expect(seenIds.has(SETTING_DOCTOR_ALERTS_ID)).toBe(true);
  });

  test('parses wire settings and strictly rejects unsafe toolkit-path values', () => {
    expect(parseCompanionSettings(undefined)).toEqual({
      toolkitPath: null,
      toolkitPathError: null,
      doctorAlerts: false,
    });
    expect(parseCompanionSettings({
      [SETTING_TOOLKIT_PATH_ID]: '  ',
      [SETTING_DOCTOR_ALERTS_ID]: 'false',
    })).toEqual({
      toolkitPath: null,
      toolkitPathError: null,
      doctorAlerts: false,
    });
    expect(parseCompanionSettings({
      [SETTING_TOOLKIT_PATH_ID]: '/usr/local/bin/toolkit',
      [SETTING_DOCTOR_ALERTS_ID]: 'true',
    })).toEqual({
      toolkitPath: '/usr/local/bin/toolkit',
      toolkitPathError: null,
      doctorAlerts: true,
    });

    const badPaths = [
      'toolkit',
      './toolkit',
      'bin/toolkit',
      '~/.local/bin/toolkit',
      '/usr/local/../bin/toolkit',
      '/usr/local/./bin/toolkit',
      '/usr/bin/toolkit;id',
      '/usr/bin/toolkit && rm -rf /',
      '/usr/bin/$(whoami)',
      '/usr/bin/`id`',
      '/usr/bin/toolkit|cat',
      '/usr/bin/toolkit\nid',
      '/usr/bin/toolkit\0',
      '/usr/bin/toolkit with space',
      '/usr/bin/',
      '//usr/bin/toolkit',
    ];
    for (const candidate of badPaths) {
      expect(validateToolkitPathSyntax(candidate).ok).toBe(false);
      const parsed = parseCompanionSettings({ [SETTING_TOOLKIT_PATH_ID]: candidate });
      expect(parsed.toolkitPath).toBeNull();
      expect(parsed.toolkitPathError).not.toBeNull();
    }
  });

  test('verifies executable files on disk and rejects directories, non-executables, and missing files', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'companion-path-test-'));
    try {
      const execFile = path.join(tmpDir, 'toolkit');
      const symlinkFile = path.join(tmpDir, 'toolkit-link');
      const nonExecFile = path.join(tmpDir, 'toolkit-noexec');
      const subDir = path.join(tmpDir, 'dir');

      await fs.writeFile(execFile, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
      await fs.chmod(execFile, 0o700);
      await fs.symlink(execFile, symlinkFile);
      await fs.writeFile(nonExecFile, '#!/bin/sh\nexit 0\n', { mode: 0o600 });
      await fs.chmod(nonExecFile, 0o600);
      await fs.mkdir(subDir, { mode: 0o700 });

      expect(await verifyExecutableToolkitPath(execFile)).toEqual({ ok: true, path: execFile });
      expect(await verifyExecutableToolkitPath(symlinkFile)).toEqual({ ok: true, path: symlinkFile });
      expect((await verifyExecutableToolkitPath(nonExecFile)).ok).toBe(false);
      expect((await verifyExecutableToolkitPath(subDir)).ok).toBe(false);
      expect((await verifyExecutableToolkitPath(path.join(tmpDir, 'missing'))).ok).toBe(false);
      expect((await verifyExecutableToolkitPath('../toolkit')).ok).toBe(false);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  test('uses validated toolkit-path from serviceHost.readSettings() and fails closed on invalid paths', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'companion-settings-runner-'));
    const validBinary = path.join(tmpDir, 'toolkit-custom');
    const nonExecBinary = path.join(tmpDir, 'toolkit-readonly');
    await fs.writeFile(validBinary, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    await fs.chmod(validBinary, 0o700);
    await fs.writeFile(nonExecBinary, '#!/bin/sh\nexit 0\n', { mode: 0o600 });
    await fs.chmod(nonExecBinary, 0o600);

    let currentSettings: Record<string, string> = { [SETTING_TOOLKIT_PATH_ID]: validBinary };
    const execFiles: string[] = [];
    const configNotices: Array<string | null> = [];

    const mockExec: ExecRunner = async (file, args) => {
      execFiles.push(file);
      if (args[0] === 'model') {
        return { code: 0, signal: null, stdout: sampleToolkitJson(null), stderr: '' };
      }
      return { code: 0, signal: null, stdout: sampleDoctorJson(true), stderr: '' };
    };

    const runner = new CompanionRunner({
      execFn: mockExec,
      serviceHost: {
        readSettings: async () => currentSettings,
        needsConfiguration: async (message) => {
          configNotices.push(message);
          return { saved: true };
        },
      },
    });

    try {
      // Valid executable toolkit-path is invoked directly.
      const models = await runner.getModels();
      await runner.flushNeedsConfiguration();
      expect(models.schema_version).toBe(1);
      expect(execFiles).toEqual([validBinary]);
      expect(configNotices).toEqual([null]);

      // Shell metacharacter path fails closed without invoking execFn.
      currentSettings = { [SETTING_TOOLKIT_PATH_ID]: `${validBinary};id` };
      await expect(runner.getModels()).rejects.toThrow('shell metacharacters');
      await runner.flushNeedsConfiguration();
      expect(execFiles).toEqual([validBinary]);
      expect(configNotices[configNotices.length - 1]).toContain('toolkit-path');

      // Non-executable file fails closed without invoking execFn.
      currentSettings = { [SETTING_TOOLKIT_PATH_ID]: nonExecBinary };
      await expect(runner.getModels()).rejects.toThrow('executable');
      await runner.flushNeedsConfiguration();
      expect(execFiles).toEqual([validBinary]);

      // Clearing toolkit-path falls back cleanly to PATH 'toolkit' and clears needsConfiguration.
      currentSettings = { [SETTING_TOOLKIT_PATH_ID]: '' };
      await runner.getModels();
      await runner.flushNeedsConfiguration();
      expect(execFiles).toEqual([validBinary, 'toolkit']);
      expect(configNotices[configNotices.length - 1]).toBeNull();
    } finally {
      runner.stop();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  test('handles POST /schedule with deduplicated 0600 persisted alerts and fails closed on I/O errors', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'companion-schedule-data-'));
    let settings: Record<string, string> = { [SETTING_DOCTOR_ALERTS_ID]: 'false' };
    let doctorOk = false;
    let doctorIssues = [
      '/home/secret-user/.config/opencode/opencode.json mode is 0644',
      '{"password":"private-value"}',
    ];
    let notifyDeliver = true;
    let doctorCalls = 0;
    const notifications: GuestNotifyRequest[] = [];

    const mockExec: ExecRunner = async (file, args) => {
      if (file === 'toolkit' && args[0] === 'doctor') {
        doctorCalls += 1;
        return {
          code: doctorOk ? 0 : 1,
          signal: null,
          stdout: JSON.stringify({
            ok: doctorOk,
            issues: doctorOk ? [] : doctorIssues,
            warnings: [],
            info: { release_id: 'v1.3.0' },
          }),
          stderr: '',
        };
      }
      return { code: 0, signal: null, stdout: sampleToolkitJson(null), stderr: '' };
    };

    const serviceHost = {
      readSettings: async () => settings,
      notify: async (input: GuestNotifyRequest) => {
        notifications.push(input);
        return notifyDeliver
          ? ({ delivered: true } as const)
          : ({ delivered: false, reason: 'extension-disabled' } as const);
      },
    };

    const runner = new CompanionRunner({
      execFn: mockExec,
      dataDir,
      now: () => 1_700_000_000_000,
      serviceHost,
    });
    const server = createCompanionServer({ runner, token: 'sched-token' });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('expected TCP address');
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const headers = { authorization: 'Bearer sched-token', 'content-type': 'application/json' };
    const schedulePayload = (id = SCHEDULE_DOCTOR_CHECK_ID) => JSON.stringify({
      v: SERVICE_SCHEDULE_WIRE_VERSION,
      requestId: 'req-1',
      id,
      at: 1_700_000_000_000,
    });

    try {
      // Auth, validation, and method enforcement.
      expect((await fetch(`${baseUrl}${SERVICE_SCHEDULE_PATH}`, { method: 'POST', body: schedulePayload() })).status).toBe(401);
      expect((await fetch(`${baseUrl}${SERVICE_SCHEDULE_PATH}`, { method: 'GET', headers })).status).toBe(405);
      expect((await fetch(`${baseUrl}${SERVICE_SCHEDULE_PATH}`, { method: 'POST', headers, body: '{}' })).status).toBe(400);
      expect((await fetch(`${baseUrl}${SERVICE_SCHEDULE_PATH}`, { method: 'POST', headers, body: schedulePayload('other') })).status).toBe(400);

      // Disabled setting skips toolkit doctor completely.
      const disabledRes = await fetch(`${baseUrl}${SERVICE_SCHEDULE_PATH}`, {
        method: 'POST',
        headers,
        body: schedulePayload(),
      });
      expect(disabledRes.status).toBe(200);
      expect(await disabledRes.json()).toEqual({ ok: true, status: 'disabled', notified: false });
      expect(doctorCalls).toBe(0);
      expect(notifications).toHaveLength(0);

      // Enable alerts: first unhealthy drift sends sanitized notification and writes 0600 dedupe state.
      settings = { [SETTING_DOCTOR_ALERTS_ID]: 'true' };
      const firstRes = await fetch(`${baseUrl}${SERVICE_SCHEDULE_PATH}`, {
        method: 'POST',
        headers,
        body: schedulePayload(),
      });
      expect(firstRes.status).toBe(200);
      expect(await firstRes.json()).toEqual({ ok: true, status: 'notified', notified: true });
      expect(doctorCalls).toBe(1);
      expect(notifications).toHaveLength(1);
      expect(guestNotifyRequestSchema.safeParse(notifications[0]).success).toBe(true);
      expect(notifications[0].tag).toBe(DOCTOR_ALERT_NOTIFICATION_TAG);
      expect(notifications[0].body).toContain('opencode.json mode is 0644');
      expect(notifications[0].body).not.toContain('secret-user');
      expect(notifications[0].body).not.toContain('private-value');

      const statePath = path.join(dataDir, DEDUPE_FILENAME);
      const st = await fs.stat(statePath);
      expect(st.mode & 0o777).toBe(0o600);
      const persistedRaw = await fs.readFile(statePath, 'utf8');
      expect(persistedRaw).not.toContain('opencode.json');
      expect(persistedRaw).not.toContain('secret-user');
      const persisted = JSON.parse(persistedRaw) as { v: number; lastAlertHash: string | null };
      expect(persisted.v).toBe(1);
      expect(persisted.lastAlertHash).toMatch(/^[a-f0-9]{64}$/);

      // Second trigger with identical drift is deduplicated (even across a fresh runner restart).
      const restartedRunner = new CompanionRunner({
        execFn: mockExec,
        dataDir,
        now: () => 1_700_000_086_400,
        serviceHost,
      });
      expect(await restartedRunner.runScheduledDoctorCheck()).toEqual({
        ok: true,
        status: 'deduplicated',
        notified: false,
      });
      restartedRunner.stop();
      expect(notifications).toHaveLength(1);

      // Changed drift sends a fresh notification replacing the same tag.
      doctorIssues = ['Rendered config drifted'];
      const changedRes = await fetch(`${baseUrl}${SERVICE_SCHEDULE_PATH}`, {
        method: 'POST',
        headers,
        body: schedulePayload(),
      });
      expect(changedRes.status).toBe(200);
      expect(await changedRes.json()).toEqual({ ok: true, status: 'notified', notified: true });
      expect(notifications).toHaveLength(2);
      expect(notifications[1].tag).toBe(DOCTOR_ALERT_NOTIFICATION_TAG);

      // Recovery clears dedupe state so a later recurrence alerts again.
      doctorOk = true;
      const healthyRes = await fetch(`${baseUrl}${SERVICE_SCHEDULE_PATH}`, {
        method: 'POST',
        headers,
        body: schedulePayload(),
      });
      expect(healthyRes.status).toBe(200);
      expect(await healthyRes.json()).toEqual({ ok: true, status: 'healthy', notified: false });
      const clearedState = JSON.parse(await fs.readFile(statePath, 'utf8')) as { lastAlertHash: string | null };
      expect(clearedState.lastAlertHash).toBeNull();

      // Muted extension notification rolls back dedupe state so unmuting delivers later.
      doctorOk = false;
      notifyDeliver = false;
      const mutedRes = await fetch(`${baseUrl}${SERVICE_SCHEDULE_PATH}`, {
        method: 'POST',
        headers,
        body: schedulePayload(),
      });
      expect(mutedRes.status).toBe(200);
      expect(await mutedRes.json()).toEqual({ ok: true, status: 'muted', notified: false });
      expect(notifications).toHaveLength(3);

      notifyDeliver = true;
      const unmutedRes = await fetch(`${baseUrl}${SERVICE_SCHEDULE_PATH}`, {
        method: 'POST',
        headers,
        body: schedulePayload(),
      });
      expect(unmutedRes.status).toBe(200);
      expect(await unmutedRes.json()).toEqual({ ok: true, status: 'notified', notified: true });
      expect(notifications).toHaveLength(4);

      // Fail-closed on corrupt dedupe file: no notification sent, HTTP 500 returned.
      await fs.writeFile(statePath, '{corrupt json', { mode: 0o600 });
      const corruptRes = await fetch(`${baseUrl}${SERVICE_SCHEDULE_PATH}`, {
        method: 'POST',
        headers,
        body: schedulePayload(),
      });
      expect(corruptRes.status).toBe(500);
      expect(await corruptRes.json()).toEqual({ ok: false, status: 'dedupe-io-error', notified: false });
      expect(notifications).toHaveLength(4);

      // Fail-closed on symlink at dedupe path.
      const decoy = path.join(dataDir, 'decoy.json');
      await fs.writeFile(decoy, JSON.stringify({ v: 1, lastAlertHash: null, updatedAt: null }), { mode: 0o600 });
      await fs.unlink(statePath);
      await fs.symlink(decoy, statePath);
      const symlinkRes = await fetch(`${baseUrl}${SERVICE_SCHEDULE_PATH}`, {
        method: 'POST',
        headers,
        body: schedulePayload(),
      });
      expect(symlinkRes.status).toBe(500);
      expect(notifications).toHaveLength(4);
      await fs.unlink(statePath);

      // Fail-closed when OPENCHAMBER_SERVICE_DATA_DIR is absent.
      const noDataDirRunner = new CompanionRunner({ execFn: mockExec, serviceHost });
      expect(await noDataDirRunner.runScheduledDoctorCheck()).toEqual({
        ok: false,
        status: 'dedupe-io-error',
        notified: false,
      });
      noDataDirRunner.stop();
      expect(notifications).toHaveLength(4);

      // Fail-closed when data dir is read-only (unwritable).
      const roDir = await fs.mkdtemp(path.join(os.tmpdir(), 'companion-ro-data-'));
      try {
        await fs.chmod(roDir, 0o500);
        const roRunner = new CompanionRunner({ execFn: mockExec, dataDir: roDir, serviceHost });
        const roResult = await roRunner.runScheduledDoctorCheck();
        roRunner.stop();
        expect(roResult).toEqual({ ok: false, status: 'dedupe-io-error', notified: false });
        expect(notifications).toHaveLength(4);
      } finally {
        await fs.chmod(roDir, 0o700).catch(() => undefined);
        await fs.rm(roDir, { recursive: true, force: true });
      }
    } finally {
      runner.stop();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await fs.rm(dataDir, { recursive: true, force: true });
    }
  });

  test('buildDoctorAlertNotification produces bounded, sanitized payloads', () => {
    const payload = buildDoctorAlertNotification({
      ok: false,
      issues: [
        '/home/alice/.config/opencode/opencode.json drifted',
        '{"apiKey":"top-secret"}',
        'Issue 3',
        'Issue 4',
      ],
      warnings: [],
      info: {},
    });
    expect(guestNotifyRequestSchema.safeParse(payload).success).toBe(true);
    expect(payload.tag).toBe(DOCTOR_ALERT_NOTIFICATION_TAG);
    expect(payload.title).toBe('Doctor found 4 configuration issues');
    expect(payload.body).toContain('opencode.json drifted');
    expect(payload.body).toContain('Sensitive detail redacted');
    expect(payload.body).toContain('+1 more');
    expect(payload.body).not.toContain('alice');
    expect(payload.body).not.toContain('top-secret');
  });

  test('fails closed on transient readSettings errors, allows UNSUPPORTED fallback, and reuses one settings snapshot per mutation', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'companion-settings-failclosed-'));
    const binA = path.join(tmpDir, 'toolkit-a');
    const binB = path.join(tmpDir, 'toolkit-b');
    await fs.writeFile(binA, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    await fs.writeFile(binB, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    await fs.chmod(binA, 0o700);
    await fs.chmod(binB, 0o700);

    let mode: 'transient-error' | 'unsupported' | 'switch-after-first' = 'transient-error';
    let readCount = 0;
    const execCalls: Array<{ file: string; args: readonly string[] }> = [];
    const configNotices: Array<string | null> = [];

    const mockExec: ExecRunner = async (file, args) => {
      execCalls.push({ file, args });
      if (args[0] === 'model') return { code: 0, signal: null, stdout: sampleToolkitJson('openai/gpt-5'), stderr: '' };
      return { code: 0, signal: null, stdout: sampleDoctorJson(true), stderr: '' };
    };

    const runner = new CompanionRunner({
      execFn: mockExec,
      serviceHost: {
        readSettings: async () => {
          readCount += 1;
          if (mode === 'transient-error') {
            throw new ServiceHostError('temporary IPC failure', 'HOST_UNAVAILABLE', 503);
          }
          if (mode === 'unsupported') {
            throw new ServiceHostError('method not supported', 'UNSUPPORTED', 501);
          }
          return { [SETTING_TOOLKIT_PATH_ID]: readCount === 3 ? binA : binB };
        },
        needsConfiguration: async (message) => {
          configNotices.push(message);
          return { saved: true };
        },
      },
    });

    try {
      // Transient host readSettings error must fail closed without falling back to PATH or clearing notices.
      await expect(runner.setOrClearModel('default', 'openai/gpt-5')).rejects.toThrow('extension settings');
      await runner.flushNeedsConfiguration();
      expect(execCalls).toHaveLength(0);
      expect(configNotices).toHaveLength(0);

      // UNSUPPORTED on an older host falls back cleanly to PATH 'toolkit'.
      mode = 'unsupported';
      await runner.getModels();
      await runner.flushNeedsConfiguration();
      expect(execCalls.map((c) => c.file)).toEqual(['toolkit']);

      // Mutation + follow-up doctor reuse a single readSettings() snapshot (binA for both, never mixing binA/binB).
      mode = 'switch-after-first';
      const readsBefore = readCount;
      await runner.setOrClearModel('default', 'openai/gpt-5');
      expect(readCount - readsBefore).toBe(1);
      expect(execCalls.slice(-2).map((c) => c.file)).toEqual([binA, binA]);

      // Once native settings support has been established, even UNSUPPORTED/501 must fail closed (never PATH fallback).
      mode = 'unsupported';
      const execBeforeClosed = execCalls.length;
      await expect(runner.setOrClearModel('default', 'openai/gpt-5')).rejects.toThrow('extension settings');
      expect(execCalls.length).toBe(execBeforeClosed);
    } finally {
      runner.stop();
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  test('persists pendingAlertHash before notify, retries interrupted deliveries, and surfaces persistence/rollback errors', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'companion-dedupe-twophase-'));
    const statePath = path.join(dataDir, DEDUPE_FILENAME);
    let sawPendingBeforeNotify = false;
    let notifyCalls = 0;
    let makeDirReadOnlyDuringNotify = false;
    let deliverResult = true;

    const mockExec: ExecRunner = async () => ({
      code: 1,
      signal: null,
      stdout: JSON.stringify({ ok: false, issues: ['Config drifted'], warnings: [], info: {} }),
      stderr: '',
    });

    const runner = new CompanionRunner({
      execFn: mockExec,
      dataDir,
      now: () => 1_700_000_000_000,
      serviceHost: {
        readSettings: async () => ({ [SETTING_DOCTOR_ALERTS_ID]: 'true' }),
        notify: async () => {
          notifyCalls += 1;
          const midRaw = JSON.parse(await fs.readFile(statePath, 'utf8')) as {
            lastAlertHash: string | null;
            pendingAlertHash: string | null;
          };
          if (midRaw.lastAlertHash === null && typeof midRaw.pendingAlertHash === 'string') {
            sawPendingBeforeNotify = true;
          }
          if (makeDirReadOnlyDuringNotify) {
            await fs.chmod(dataDir, 0o500);
          }
          return deliverResult
            ? ({ delivered: true } as const)
            : ({ delivered: false, reason: 'extension-disabled' } as const);
        },
      },
    });

    try {
      // Simulate an interrupted prior run that wrote pendingAlertHash before crashing (lastAlertHash still null).
      const pendingHash = 'a'.repeat(64);
      await fs.writeFile(
        statePath,
        JSON.stringify({ v: 1, lastAlertHash: null, pendingAlertHash: pendingHash, updatedAt: 1_699_999_000_000 }),
        { mode: 0o600 },
      );

      // Next run must NOT treat pending state as delivered; it must deliver and then commit lastAlertHash.
      const res = await runner.runScheduledDoctorCheck();
      expect(res).toEqual({ ok: true, status: 'notified', notified: true });
      expect(sawPendingBeforeNotify).toBe(true);
      expect(notifyCalls).toBe(1);
      const afterCommit = JSON.parse(await fs.readFile(statePath, 'utf8')) as {
        lastAlertHash: string | null;
        pendingAlertHash: string | null;
      };
      expect(afterCommit.lastAlertHash).toMatch(/^[a-f0-9]{64}$/);
      expect(afterCommit.pendingAlertHash).toBeNull();

      // Rollback persistence failure after a muted notification must surface dedupe-io-error (not silently swallow).
      await fs.unlink(statePath);
      deliverResult = false;
      makeDirReadOnlyDuringNotify = true;
      const rollbackErr = await runner.runScheduledDoctorCheck();
      expect(rollbackErr).toEqual({ ok: false, status: 'dedupe-io-error', notified: false });
      await fs.chmod(dataDir, 0o700);
      // Pending state left on disk still retries once delivery succeeds and directory is writable.
      deliverResult = true;
      makeDirReadOnlyDuringNotify = false;
      const retryRes = await runner.runScheduledDoctorCheck();
      expect(retryRes).toEqual({ ok: true, status: 'notified', notified: true });
    } finally {
      runner.stop();
      await fs.chmod(dataDir, 0o700).catch(() => undefined);
      await fs.rm(dataDir, { recursive: true, force: true });
    }
  });

  test('enforces end-to-end schedule deadline across stalled readSettings, stalled notify, and overlapping queued requests', async () => {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'companion-schedule-deadline-'));
    try {
      // 1. Stalled readSettings IPC returns deadline-exceeded promptly.
      const stalledSettingsRunner = new CompanionRunner({
        dataDir,
        scheduleDeadlineMs: 80,
        execFn: async () => ({ code: 0, signal: null, stdout: sampleDoctorJson(true), stderr: '' }),
        serviceHost: {
          readSettings: () => new Promise<Record<string, string>>(() => undefined),
        },
      });
      const t0 = Date.now();
      const stalledSettingsRes = await stalledSettingsRunner.runScheduledDoctorCheck();
      expect(stalledSettingsRes).toEqual({ ok: false, status: 'deadline-exceeded', notified: false });
      expect(Date.now() - t0).toBeLessThan(1_000);
      stalledSettingsRunner.stop();

      // 2. Stalled notify IPC returns deadline-exceeded promptly; late acceptance reconciles lastAlertHash so next run deduplicates.
      let resolveLateNotify!: (res: { delivered: true }) => void;
      let lateNotifyCalls = 0;
      const stalledNotifyRunner = new CompanionRunner({
        dataDir,
        scheduleDeadlineMs: 80,
        execFn: async () => ({
          code: 1,
          signal: null,
          stdout: JSON.stringify({ ok: false, issues: ['Drift detected'], warnings: [], info: {} }),
          stderr: '',
        }),
        serviceHost: {
          readSettings: async () => ({ [SETTING_DOCTOR_ALERTS_ID]: 'true' }),
          notify: () => {
            lateNotifyCalls += 1;
            return new Promise((resolve) => {
              resolveLateNotify = resolve;
            });
          },
        },
      });
      const t1 = Date.now();
      const stalledNotifyRes = await stalledNotifyRunner.runScheduledDoctorCheck();
      expect(stalledNotifyRes).toEqual({ ok: false, status: 'deadline-exceeded', notified: false });
      expect(Date.now() - t1).toBeLessThan(1_000);
      // Late notification succeeds after HTTP 504 returned -> reconciler commits lastAlertHash cleanly!
      resolveLateNotify({ delivered: true });
      await new Promise((r) => setTimeout(r, 40));
      const dedupedAfterLate = await stalledNotifyRunner.runScheduledDoctorCheck();
      expect(dedupedAfterLate).toEqual({ ok: true, status: 'deduplicated', notified: false });
      expect(lateNotifyCalls).toBe(1);
      stalledNotifyRunner.stop();

      // 3. Overlapping queued request respects end-to-end deadline while first run holds the queue.
      let releaseFirst!: () => void;
      const firstStarted = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      let holdFirst!: () => void;
      const firstHold = new Promise<void>((resolve) => {
        holdFirst = resolve;
      });
      let execCount = 0;
      const queuedRunner = new CompanionRunner({
        dataDir,
        scheduleDeadlineMs: 120,
        execFn: async () => {
          execCount += 1;
          if (execCount === 1) {
            releaseFirst();
            await firstHold;
          }
          return { code: 0, signal: null, stdout: sampleDoctorJson(true), stderr: '' };
        },
        serviceHost: {
          readSettings: async () => ({ [SETTING_DOCTOR_ALERTS_ID]: 'true' }),
        },
      });
      const run1 = queuedRunner.runScheduledDoctorCheck();
      await firstStarted;
      const run2 = queuedRunner.runScheduledDoctorCheck();
      const res2 = await run2;
      expect(res2).toEqual({ ok: false, status: 'deadline-exceeded', notified: false });
      holdFirst();
      await run1;
      // Second call timed out in the queue and must never execute stale doctor work after returning.
      expect(execCount).toBe(1);
      queuedRunner.stop();

      // 4. Slow verifyExecutableFn finishing after deadline must NOT spawn execFn, and distinct paths hash distinctly!
      let postDeadlineSpawns = 0;
      const slowVerifyRunner = new CompanionRunner({
        dataDir,
        scheduleDeadlineMs: 40,
        verifyExecutableFn: async (candidate) => {
          await new Promise((r) => setTimeout(r, 90));
          return { ok: true, path: candidate };
        },
        execFn: async () => {
          postDeadlineSpawns += 1;
          return { code: 0, signal: null, stdout: sampleDoctorJson(true), stderr: '' };
        },
        serviceHost: {
          readSettings: async () => ({
            [SETTING_DOCTOR_ALERTS_ID]: 'true',
            [SETTING_TOOLKIT_PATH_ID]: '/usr/local/bin/toolkit',
          }),
        },
      });
      const slowVerifyRes = await slowVerifyRunner.runScheduledDoctorCheck();
      expect(slowVerifyRes).toEqual({ ok: false, status: 'deadline-exceeded', notified: false });
      await new Promise((r) => setTimeout(r, 100));
      expect(postDeadlineSpawns).toBe(0);
      slowVerifyRunner.stop();

      // 5. Distinct full diagnostic paths that sanitize to the same basename produce distinct drift alerts,
      //    and overlapping attempt 1 failure does not erase attempt 2 or a confirmed late delivery.
      const distinctDir = await fs.mkdtemp(path.join(os.tmpdir(), 'companion-distinct-drift-'));
      try {
        let currentIssue = '/srv/a/opencode.json mode is 0644';
        let notifyCount = 0;
        const distinctRunner = new CompanionRunner({
          dataDir: distinctDir,
          execFn: async () => ({
            code: 1,
            signal: null,
            stdout: JSON.stringify({ ok: false, issues: [currentIssue], warnings: [], info: {} }),
            stderr: '',
          }),
          serviceHost: {
            readSettings: async () => ({ [SETTING_DOCTOR_ALERTS_ID]: 'true' }),
            notify: async () => {
              notifyCount += 1;
              return { delivered: true };
            },
          },
        });
        expect((await distinctRunner.runScheduledDoctorCheck()).status).toBe('notified');
        // Different full path with identical basename must NOT collide in dedupe hash.
        currentIssue = '/srv/b/opencode.json mode is 0644';
        expect((await distinctRunner.runScheduledDoctorCheck()).status).toBe('notified');
        expect(notifyCount).toBe(2);
        distinctRunner.stop();
      } finally {
        await fs.rm(distinctDir, { recursive: true, force: true });
      }
    } finally {
      await fs.rm(dataDir, { recursive: true, force: true });
    }
  });
});
