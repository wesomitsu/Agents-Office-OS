import Anthropic from '@anthropic-ai/sdk';

// Each provider takes { model, system, prompt } and returns { text, usage },
// where usage is { input, output } token counts (0 when the API doesn't say)
// and cutOff is true when the answer hit the max length and stopped mid-way.
// Keys come only from environment variables (your local .env file).

export const PROVIDERS = {
  anthropic: {
    label: 'Anthropic (Claude)',
    defaultModel: 'claude-opus-5-5',
    keyEnv: 'ANTHROPIC_API_KEY',
    configured: (env) => Boolean(env.ANTHROPIC_API_KEY),
  },
  openai: {
    label: 'OpenAI-compatible',
    defaultModel: 'gpt-5',
    keyEnv: 'OPENAI_API_KEY',
    // Point OPENAI_BASE_URL at any OpenAI-compatible API: OpenRouter, Groq,
    // Together, a local Ollama (http://localhost:11434/v1)...
    configured: (env) => Boolean(env.OPENAI_API_KEY || env.OPENAI_BASE_URL),
  },
  demo: {
    label: 'Demo (no key needed)',
    defaultModel: 'demo',
    keyEnv: null,
    configured: () => true,
  },
};

export function providerStatus(env = process.env) {
  return Object.entries(PROVIDERS).map(([id, p]) => ({
    id,
    label: p.label,
    defaultModel: p.defaultModel,
    keyEnv: p.keyEnv,
    configured: p.configured(env),
  }));
}

// history: earlier turns of the same task, [{ role: 'user' | 'assistant', content }].
// maxTokens: optional cap on the answer length.
export async function complete({ provider, model, system, prompt, history = [], maxTokens, signal }, { env = process.env, fetch = globalThis.fetch, anthropic } = {}) {
  const p = PROVIDERS[provider];
  if (!p) throw new Error(`Unknown provider "${provider}"`);
  if (!p.configured(env)) throw new Error(`${p.label} isn't set up: add ${p.keyEnv} to your .env file`);
  const useModel = model || p.defaultModel;

  if (provider === 'demo') {
    // A short pause so you can see the agent "working" in the office.
    await new Promise((r) => setTimeout(r, Number(env.DEMO_DELAY_MS ?? 2500)));
    return { text: demoReply(system, prompt), usage: { input: 0, output: 0 } };
  }

  if (provider === 'anthropic') {
    const client = anthropic ?? new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
    const res = await client.beta.messages.create({
      model: useModel,
      max_tokens: Number(maxTokens) || 16000,
      system,
      messages: [...history, { role: 'user', content: prompt }],
      // If a safety check declines the request, let the API retry it on its
      // recommended fallback model instead of failing the task.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
    }, { signal });
    if (res.stop_reason === 'refusal') throw new Error('The model declined this task');
    return {
      text: res.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim(),
      usage: { input: res.usage?.input_tokens ?? 0, output: res.usage?.output_tokens ?? 0 },
      // model_context_window_exceeded: the answer filled the rest of the model's context window.
      cutOff: res.stop_reason === 'max_tokens' || res.stop_reason === 'model_context_window_exceeded',
    };
  }

  // OpenAI-compatible chat completions
  const base = (env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
  // OpenAI's reasoning models (gpt-5, o-series) refuse max_tokens and take
  // max_completion_tokens; other compatible APIs (Ollama, Groq...) only know max_tokens.
  const host = new URL(base).hostname;
  // Azure OpenAI's v1 API (https://<resource>.openai.azure.com/openai/v1) takes the key in an
  // api-key header rather than as a Bearer token, and serves the same reasoning models as OpenAI.
  const azure = /\.(openai\.azure\.com|services\.ai\.azure\.com|cognitiveservices\.azure\.com)$/i.test(host);
  const capField = host === 'api.openai.com' || azure ? 'max_completion_tokens' : 'max_tokens';
  const res = await withRetries(() => fetch(`${base}/chat/completions`, {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      ...(env.OPENAI_API_KEY ? (azure ? { 'api-key': env.OPENAI_API_KEY } : { Authorization: `Bearer ${env.OPENAI_API_KEY}` }) : {}),
    },
    body: JSON.stringify({
      model: useModel,
      ...(Number(maxTokens) ? { [capField]: Number(maxTokens) } : {}),
      messages: [
        { role: 'system', content: system },
        ...history,
        { role: 'user', content: prompt },
      ],
    }),
  }), { wait: env.RETRY_WAIT_MS, signal });
  if (!res.ok) throw new Error(`${p.label} returned ${res.status}: ${errorText(await res.text()).slice(0, 300)}`);
  // A wrong OPENAI_BASE_URL (a web app like Open WebUI instead of its API, a login page in front) can answer 200 with HTML.
  const data = await res.json().catch(() => {
    throw new Error(`${p.label} didn't answer with JSON: check OPENAI_BASE_URL (it usually ends in /v1)`);
  });
  // Some gateways (OpenRouter, LiteLLM) answer 200 with { error: { message } } when the
  // upstream model fails: say what went wrong instead of reporting an empty answer.
  if (data?.error && !data.choices?.length) {
    const msg = typeof data.error === 'string' ? data.error : data.error.message ?? JSON.stringify(data.error);
    throw new Error(`${p.label} returned an error: ${String(msg).slice(0, 300)}`);
  }
  // A safety filter stopped the answer (OpenAI, Azure): fail like an Anthropic refusal
  // instead of passing on an empty or half-written answer.
  if (data.choices?.[0]?.finish_reason === 'content_filter') throw new Error('The model declined this task');
  // OpenAI models that refuse send the reason in message.refusal and no content.
  const refusal = data.choices?.[0]?.message?.refusal;
  if (refusal && !contentText(data.choices[0].message.content)) throw new Error(`The model declined this task: ${String(refusal).slice(0, 300)}`);
  return {
    text: contentText(data.choices?.[0]?.message?.content),
    usage: { input: data.usage?.prompt_tokens ?? 0, output: data.usage?.completion_tokens ?? 0 },
    cutOff: data.choices?.[0]?.finish_reason === 'length',
  };
}

// OpenAI-compatible APIs explain a failed request as JSON, like
// { "error": { "message": "Incorrect API key provided", ... } }: show just the message.
function errorText(body) {
  try {
    const err = JSON.parse(body)?.error;
    const msg = typeof err === 'string' ? err : err?.message;
    if (typeof msg === 'string' && msg.trim()) return msg.trim();
  } catch {}
  return body;
}

// Some OpenAI-compatible APIs (Mistral's reasoning models, some gateways) send
// content as parts, [{ type: 'thinking', ... }, { type: 'text', text }]: keep the text.
function contentText(content) {
  if (Array.isArray(content)) return content.filter((p) => p?.type === 'text').map((p) => p.text).join('\n').trim();
  return String(content ?? '').trim();
}

// A canned reply so the office can be tried before any key is added.
function demoReply(system, prompt) {
  const role = system.match(/^You are (.+?)\./)?.[1] ?? 'an agent';
  return `[demo reply from ${role}]\n\nI'd start on "${prompt.split('\n')[0].slice(0, 80)}" like this:\n1. Clarify the goal and audience\n2. Draft the work\n3. Review it and hand it back\n\nAdd an API key in .env and pick a real provider to get real answers.`;
}

// How long a response asks to wait before retrying, in ms, or null: OpenAI's
// retry-after-ms, then Retry-After in seconds or as an HTTP date (some proxies and
// gateways send "Wed, 21 Oct 2026 07:28:00 GMT").
export function retryAfterMs(headers, now = Date.now()) {
  const ms = Number(headers?.get?.('retry-after-ms'));
  if (headers?.get?.('retry-after-ms') && Number.isFinite(ms) && ms > 0) return ms;
  const raw = String(headers?.get?.('retry-after') ?? '').trim();
  if (!raw) return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds)) return seconds > 0 ? seconds * 1000 : null;
  const at = Date.parse(raw);
  return Number.isFinite(at) && at > now ? at - now : null;
}

// Retries a request when the API says it's busy (429), timed out (408), hit a conflict (409), is briefly down (5xx) or
// the connection fails (reset, refused, DNS), waiting 1s, 2s, then 4s, or as long
// as a Retry-After (or retry-after-ms) header asks (up to 30s), like the Anthropic SDK does on its own.
// A request aborted through signal (Stop, timeout) isn't retried.
export async function withRetries(send, { tries = 4, wait, signal } = {}) {
  const base = wait === undefined ? 1000 : Number(wait);
  for (let attempt = 1; ; attempt++) {
    let res;
    try {
      res = await send();
    } catch (err) {
      if (attempt >= tries || signal?.aborted) throw err;
      res = { status: 0 };
    }
    // 408 (the server gave up waiting for the request) and 409 (a conflicting request was
    // in flight) are passing too; the OpenAI and Anthropic SDKs retry them as well.
    const retryable = res.status === 0 || res.status === 408 || res.status === 409 || res.status === 429 || res.status >= 500;
    if (!retryable || attempt >= tries) return res;
    const asked = retryAfterMs(res.headers);
    const ms = asked !== null ? Math.min(asked, 30_000) : base * 2 ** (attempt - 1);
    await new Promise((r) => setTimeout(r, wait === undefined ? ms : base));
  }
}
