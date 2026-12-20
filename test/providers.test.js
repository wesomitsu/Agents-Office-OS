import { test } from 'node:test';
import assert from 'node:assert/strict';
import { complete, providerStatus, retryAfterMs, withRetries } from '../src/providers.js';

const ask = { system: 'You are Sky, the Social Media agent.', prompt: 'Write a launch post' };

test('reports which providers are configured, without exposing keys', () => {
  const status = providerStatus({ ANTHROPIC_API_KEY: 'k' });
  assert.deepEqual(status.map((s) => [s.id, s.configured]), [['anthropic', true], ['openai', false], ['demo', true]]);
  assert.ok(!JSON.stringify(status).includes('"k"'));
});

test('demo provider answers without a key', async () => {
  const { text } = await complete({ provider: 'demo', ...ask }, { env: { DEMO_DELAY_MS: '0' } });
  assert.match(text, /demo reply from Sky, the Social Media agent/);
});

test('refuses to call a provider that has no key', async () => {
  await assert.rejects(complete({ provider: 'anthropic', ...ask }, { env: {} }), /add ANTHROPIC_API_KEY/);
  await assert.rejects(complete({ provider: 'nope', ...ask }, { env: {} }), /Unknown provider/);
});

test('anthropic: sends system + prompt with fallbacks and joins text blocks', async () => {
  let sent;
  const anthropic = {
    beta: {
      messages: {
        create: async (body) => {
          sent = body;
          return { stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: 'Hello' }], usage: { input_tokens: 12, output_tokens: 34 } };
        },
      },
    },
  };
  const { text, usage } = await complete({ provider: 'anthropic', model: '', ...ask }, { env: { ANTHROPIC_API_KEY: 'k' }, anthropic });
  assert.equal(text, 'Hello');
  assert.deepEqual(usage, { input: 12, output: 34 });
  assert.equal(sent.model, 'claude-opus-5-5');
  assert.equal(sent.system, ask.system);
  assert.equal(sent.fallbacks, 'default');
});

test('anthropic: a refusal fails the task', async () => {
  const anthropic = { beta: { messages: { create: async () => ({ stop_reason: 'refusal', content: [] }) } } };
  await assert.rejects(complete({ provider: 'anthropic', ...ask }, { env: { ANTHROPIC_API_KEY: 'k' }, anthropic }), /declined/);
});

test('openai-compatible: uses the base URL and bearer key', async () => {
  let url, init;
  const fetch = async (u, i) => {
    url = u;
    init = i;
    return { ok: true, json: async () => ({ choices: [{ message: { content: ' Hi there ' } }], usage: { prompt_tokens: 5, completion_tokens: 7 } }) };
  };
  const env = { OPENAI_API_KEY: 'sk-test', OPENAI_BASE_URL: 'https://openrouter.ai/api/v1/' };
  const { text, usage } = await complete({ provider: 'openai', model: 'some/model', ...ask }, { env, fetch });
  assert.equal(text, 'Hi there');
  assert.deepEqual(usage, { input: 5, output: 7 });
  assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(init.headers.Authorization, 'Bearer sk-test');
  assert.equal(JSON.parse(init.body).messages[0].role, 'system');
});

test('openai-compatible: surfaces API errors', async () => {
  const fetch = async () => ({ ok: false, status: 401, text: async () => 'bad key' });
  await assert.rejects(complete({ provider: 'openai', ...ask }, { env: { OPENAI_API_KEY: 'x' }, fetch }), /returned 401: bad key/);
});

test('openai-compatible: shows the message of a JSON error', async () => {
  const env = { OPENAI_API_KEY: 'x' };
  const body = JSON.stringify({ error: { message: 'Incorrect API key provided: sk-...', type: 'invalid_request_error', code: 'invalid_api_key' } });
  const fetch = async () => ({ ok: false, status: 401, text: async () => body });
  await assert.rejects(complete({ provider: 'openai', ...ask }, { env, fetch }), { message: 'OpenAI-compatible returned 401: Incorrect API key provided: sk-...' });
  const plain = async () => ({ ok: false, status: 404, text: async () => '{"error":"model \\"x\\" not found"}' });
  await assert.rejects(complete({ provider: 'openai', ...ask }, { env, fetch: plain }), { message: 'OpenAI-compatible returned 404: model "x" not found' });
  const other = async () => ({ ok: false, status: 400, text: async () => '{"detail":"bad"}' });
  await assert.rejects(complete({ provider: 'openai', ...ask }, { env, fetch: other }), /returned 400: \{"detail":"bad"\}/);
});

test('openai-compatible: reports an error sent with a 200 status', async () => {
  const env = { OPENAI_API_KEY: 'x' };
  const fetch = async () => ({ ok: true, status: 200, json: async () => ({ error: { message: 'Provider returned error', code: 502 } }) });
  await assert.rejects(complete({ provider: 'openai', ...ask }, { env, fetch }), /returned an error: Provider returned error/);
  const plain = async () => ({ ok: true, status: 200, json: async () => ({ error: 'model not found' }) });
  await assert.rejects(complete({ provider: 'openai', ...ask }, { env, fetch: plain }), /returned an error: model not found/);
});

test('openai-compatible: a refusal fails the task with its reason', async () => {
  const fetch = async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: null, refusal: "I can't help with that." }, finish_reason: 'stop' }] }) });
  await assert.rejects(complete({ provider: 'openai', ...ask }, { env: { OPENAI_API_KEY: 'x' }, fetch }), /declined this task: I can't help with that/);
});

test('both providers say when an answer hit the max length', async () => {
  const anthropic = { beta: { messages: { create: async () => ({ stop_reason: 'max_tokens', content: [{ type: 'text', text: 'Part' }] }) } } };
  assert.equal((await complete({ provider: 'anthropic', ...ask }, { env: { ANTHROPIC_API_KEY: 'k' }, anthropic })).cutOff, true);
  const full = { beta: { messages: { create: async () => ({ stop_reason: 'model_context_window_exceeded', content: [{ type: 'text', text: 'Part' }] }) } } };
  assert.equal((await complete({ provider: 'anthropic', ...ask }, { env: { ANTHROPIC_API_KEY: 'k' }, anthropic: full })).cutOff, true);
  const fetch = async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: 'Part' }, finish_reason: 'length' }] }) });
  assert.equal((await complete({ provider: 'openai', ...ask }, { env: { OPENAI_API_KEY: 'x' }, fetch })).cutOff, true);
});

test('passes earlier turns to both providers', async () => {
  const history = [{ role: 'user', content: 'Q1' }, { role: 'assistant', content: 'A1' }];
  let sent;
  const anthropic = { beta: { messages: { create: async (b) => ((sent = b), { stop_reason: 'end_turn', content: [] }) } } };
  await complete({ provider: 'anthropic', ...ask, history }, { env: { ANTHROPIC_API_KEY: 'k' }, anthropic });
  assert.deepEqual(sent.messages.map((m) => m.content), ['Q1', 'A1', ask.prompt]);
  let body;
  const fetch = async (_, i) => ((body = JSON.parse(i.body)), { ok: true, json: async () => ({ choices: [] }) });
  await complete({ provider: 'openai', ...ask, history }, { env: { OPENAI_API_KEY: 'x' }, fetch });
  assert.deepEqual(body.messages.map((m) => m.role), ['system', 'user', 'assistant', 'user']);
});

test('openai-compatible: retries busy responses, then gives up', async () => {
  let calls = 0;
  const flaky = async () => {
    calls++;
    if (calls < 3) return { ok: false, status: 429, headers: new Map(), text: async () => 'slow down' };
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'done' } }] }) };
  };
  const env = { OPENAI_API_KEY: 'x', RETRY_WAIT_MS: '0' };
  const { text } = await complete({ provider: 'openai', ...ask }, { env, fetch: flaky });
  assert.equal(text, 'done');
  assert.equal(calls, 3);

  let down = 0;
  const alwaysDown = async () => (down++, { ok: false, status: 503, headers: new Map(), text: async () => 'down' });
  await assert.rejects(complete({ provider: 'openai', ...ask }, { env, fetch: alwaysDown }), /returned 503/);
  assert.equal(down, 4);

  let bad = 0;
  const badKey = async () => (bad++, { ok: false, status: 401, headers: new Map(), text: async () => 'bad key' });
  await assert.rejects(complete({ provider: 'openai', ...ask }, { env, fetch: badKey }), /returned 401/);
  assert.equal(bad, 1); // client errors are not retried
});

test('openai-compatible: retries a dropped connection, then gives up', async () => {
  const env = { OPENAI_API_KEY: 'x', RETRY_WAIT_MS: '0' };
  let calls = 0;
  const dropsOnce = async () => {
    if (++calls === 1) throw new TypeError('fetch failed');
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'done' } }] }) };
  };
  assert.equal((await complete({ provider: 'openai', ...ask }, { env, fetch: dropsOnce })).text, 'done');
  let tries = 0;
  const offline = async () => { tries++; throw new TypeError('fetch failed'); };
  await assert.rejects(complete({ provider: 'openai', ...ask }, { env, fetch: offline }), /fetch failed/);
  assert.equal(tries, 4);
});

test('passes an output cap to both providers', async () => {
  let sent;
  const anthropic = { beta: { messages: { create: async (b) => ((sent = b), { stop_reason: 'end_turn', content: [] }) } } };
  await complete({ provider: 'anthropic', ...ask, maxTokens: 800 }, { env: { ANTHROPIC_API_KEY: 'k' }, anthropic });
  assert.equal(sent.max_tokens, 800);
  await complete({ provider: 'anthropic', ...ask }, { env: { ANTHROPIC_API_KEY: 'k' }, anthropic });
  assert.equal(sent.max_tokens, 16000);
  let body;
  const fetch = async (_, i) => ((body = JSON.parse(i.body)), { ok: true, json: async () => ({ choices: [] }) });
  await complete({ provider: 'openai', ...ask, maxTokens: 500 }, { env: { OPENAI_API_KEY: 'x' }, fetch });
  assert.equal(body.max_completion_tokens, 500);
  assert.equal('max_tokens' in body, false);
  await complete({ provider: 'openai', ...ask, maxTokens: 500 }, { env: { OPENAI_BASE_URL: 'http://localhost:11434/v1' }, fetch });
  assert.equal(body.max_tokens, 500);
  assert.equal('max_completion_tokens' in body, false);
  await complete({ provider: 'openai', ...ask }, { env: { OPENAI_API_KEY: 'x' }, fetch });
  assert.equal('max_tokens' in body || 'max_completion_tokens' in body, false);
});

test('openai-compatible: reads content sent as parts', async () => {
  const content = [{ type: 'thinking', thinking: [{ type: 'text', text: 'hmm' }] }, { type: 'text', text: 'Hello' }, { type: 'text', text: 'world' }];
  const fetch = async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content } }] }) });
  const { text } = await complete({ provider: 'openai', ...ask }, { env: { OPENAI_API_KEY: 'x' }, fetch });
  assert.equal(text, 'Hello\nworld');
});

test('passes the abort signal to the API and does not retry an aborted request', async () => {
  const controller = new AbortController();
  let seen;
  const fetch = async (url, init) => {
    seen = init.signal;
    return new Response(JSON.stringify({ choices: [{ message: { content: 'hi' } }] }));
  };
  await complete({ provider: 'openai', model: 'm', system: 's', prompt: 'p', signal: controller.signal }, { env: { OPENAI_API_KEY: 'x' }, fetch });
  assert.equal(seen, controller.signal);

  controller.abort();
  let tries = 0;
  await assert.rejects(withRetries(async () => { tries++; throw new Error('aborted'); }, { wait: 0, signal: controller.signal }), /aborted/);
  assert.equal(tries, 1);
});

test('openai-compatible: a content filter stop fails the task', async () => {
  const fetch = async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: 'Here is how' }, finish_reason: 'content_filter' }] }) });
  await assert.rejects(complete({ provider: 'openai', ...ask }, { env: { OPENAI_API_KEY: 'x' }, fetch }), /declined/);
});

test('openai-compatible: says to check the base URL when the answer is not JSON', async () => {
  const fetch = async () => ({ ok: true, json: async () => JSON.parse('<!doctype html>') });
  await assert.rejects(
    complete({ provider: 'openai', ...ask }, { env: { OPENAI_BASE_URL: 'http://localhost:11434' }, fetch }),
    /didn't answer with JSON: check OPENAI_BASE_URL/,
  );
});

test('reads how long to wait from retry-after-ms and Retry-After seconds or dates', () => {
  const h = (o) => new Map(Object.entries(o));
  const now = Date.parse('2026-10-21T07:28:00Z');
  assert.equal(retryAfterMs(h({ 'retry-after-ms': '1500', 'retry-after': '9' }), now), 1500);
  assert.equal(retryAfterMs(h({ 'retry-after': '2' }), now), 2000);
  assert.equal(retryAfterMs(h({ 'retry-after': 'Wed, 21 Oct 2026 07:28:05 GMT' }), now), 5000);
  assert.equal(retryAfterMs(h({ 'retry-after': 'Wed, 21 Oct 2026 07:27:00 GMT' }), now), null);
  assert.equal(retryAfterMs(h({ 'retry-after': 'soon' }), now), null);
  assert.equal(retryAfterMs(h({ 'retry-after': '0' }), now), null);
  assert.equal(retryAfterMs(h({}), now), null);
  assert.equal(retryAfterMs(undefined, now), null);
});

test('openai-compatible: sends Azure OpenAI its api-key header', async () => {
  let url, init;
  const fetch = async (u, i) => ((url = u), (init = i), { ok: true, json: async () => ({ choices: [{ message: { content: 'Hi' } }] }) });
  const env = { OPENAI_API_KEY: 'az-key', OPENAI_BASE_URL: 'https://my-res.openai.azure.com/openai/v1/' };
  const { text } = await complete({ provider: 'openai', model: 'my-gpt5', ...ask, maxTokens: 400 }, { env, fetch });
  assert.equal(text, 'Hi');
  assert.equal(url, 'https://my-res.openai.azure.com/openai/v1/chat/completions');
  assert.equal(init.headers['api-key'], 'az-key');
  assert.equal(init.headers.Authorization, undefined);
  assert.equal(JSON.parse(init.body).max_completion_tokens, 400);
  await complete({ provider: 'openai', ...ask }, { env: { OPENAI_API_KEY: 'k', OPENAI_BASE_URL: 'https://x.services.ai.azure.com/openai/v1' }, fetch });
  assert.equal(init.headers['api-key'], 'k');
  // A look-alike host is not Azure.
  await complete({ provider: 'openai', ...ask }, { env: { OPENAI_API_KEY: 'k', OPENAI_BASE_URL: 'https://openai.azure.com.example.org/v1' }, fetch });
  assert.equal(init.headers.Authorization, 'Bearer k');
});

test('retries 408 and 409 but not other 4xx', async () => {
  for (const status of [408, 409]) {
    const seen = [];
    const res = await withRetries(async () => (seen.push(status), seen.length < 3 ? { status } : { status: 200, ok: true }), { wait: 0 });
    assert.equal(res.status, 200);
    assert.equal(seen.length, 3);
  }
  let tries = 0;
  const res = await withRetries(async () => (tries++, { status: 400 }), { wait: 0 });
  assert.equal(res.status, 400);
  assert.equal(tries, 1);
});
