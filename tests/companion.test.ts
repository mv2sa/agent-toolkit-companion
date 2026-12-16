import { describe, expect, test } from 'bun:test';
import http from 'node:http';
import {
  INHERIT_OPTION_ID,
  PAGE_DIRTY_REASON_MAX,
  isValidModelRef,
  isValidTarget,
  joinModelRef,
  parseToolkitDoctorState,
  parseToolkitModelsState,
  splitModelRef,
  summarizePageDirty,
} from '../contract.ts';
import {
  CompanionRunner,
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
});
