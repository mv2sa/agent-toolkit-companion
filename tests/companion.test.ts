import { describe, expect, test } from 'bun:test';
import http from 'node:http';
import {
  createServiceHost,
  OPENCHAMBER_HOST_CALLBACK_URL_ENV,
  SERVICE_HOST_PATH,
  type GuestStatusView,
} from '@openchamber/sdk';
import { guestStatusViewSchema } from '@openchamber/sdk/schemas';
import {
  INHERIT_OPTION_ID,
  PAGE_DIRTY_REASON_MAX,
  STATUS_SUMMARY_MAX,
  buildStatusSummary,
  buildStatusView,
  countActiveModelOverrides,
  formatHostModelRef,
  isValidModelRef,
  isValidTarget,
  joinModelRef,
  parseToolkitDoctorState,
  parseToolkitModelsState,
  sanitizeReleaseId,
  sanitizeStatusText,
  splitModelRef,
  summarizePageDirty,
  toHostModelRef,
} from '../contract.ts';
import {
  CompanionRunner,
  STATUS_TTL_MS,
  TOOLKIT_MISSING_CONFIG_MESSAGE,
  buildChildEnv,
  parseModelCatalogStdout,
  sanitizeCliError,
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
