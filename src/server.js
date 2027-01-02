import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { readFile } from 'node:fs/promises';
import { createHash, timingSafeEqual } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENT_TEMPLATES } from './defaults.js';
import { createNotifier } from './notify.js';
import { providerStatus } from './providers.js';
import { buildPrompt, createRunner } from './runner.js';
import { costOf, createStore } from './store.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const PUBLIC = join(root, 'public');
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png' };

const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

export function createApp({ store, runner, env = process.env }) {
  // Wrong-password tracking per address: 10 misses within 15 minutes locks that
  // address out for 15 minutes, which makes guessing OFFICE_PASSWORD impractical.
  const misses = new Map();
  const LOCK_MS = 15 * 60_000;
  const MAX_MISSES = 10;
  // Saved profile wins; COMPANY_NAME / COMPANY_ABOUT in .env are the defaults.
  const company = () => companyFor(store, env);

  const routes = [
    ['GET', /^\/api\/office$/, () => ({ company: company(), providers: providerStatus(env), templates: AGENT_TEMPLATES, agents: store.agents(), ...spendAndStats(store), waiting: runner.waitingIds?.() ?? [], activity: store.activity().slice(0, 30), tasks: store.tasks() })],
    ['GET', /^\/api\/tasks\.csv$/, (_, __, url) => ({ raw: tasksCsv(store, taskFilter(url)), type: 'text/csv; charset=utf-8', filename: 'agents-office-tasks.csv' })],
    ['GET', /^\/api\/results\.md$/, (_, __, url) => ({ raw: resultsMarkdown(store, taskFilter(url)), type: 'text/markdown; charset=utf-8', filename: 'agents-office-results.md' })],
    ['PUT', /^\/api\/company$/, (_, body) => (store.setCompany(body), company())],
    ['GET', /^\/api\/export$/, () => ({ app: 'agents-office-os', version: 1, agents: store.agents() })],
    ['POST', /^\/api\/import$/, (_, body) => ({ agents: store.importAgents(body.agents) })],
    ['POST', /^\/api\/agents$/, (_, body) => [201, store.addAgent(body)]],
    ['PATCH', /^\/api\/agents\/([\w-]+)$/, ([id], body) => store.updateAgent(id, body)],
    ['POST', /^\/api\/agents\/([\w-]+)\/clone$/, ([id]) => {
      const copy = store.cloneAgent(id);
      return copy ? [201, copy] : null;
    }],
    [
      'POST',
      /^\/api\/agents\/([\w-]+)\/move$/,
      ([id], body) => {
        if (body.direction !== 'left' && body.direction !== 'right') throw new Error('direction must be left or right');
        const order = store.moveAgent(id, body.direction === 'left' ? -1 : 1);
        return order && { order };
      },
    ],
    ['DELETE', /^\/api\/agents\/([\w-]+)$/, ([id]) => (store.removeAgent(id) ? { ok: true } : null)],
    [
      'POST',
      /^\/api\/tasks$/,
      (_, body) => {
        const { run, ...fields } = body;
        const agent = store.agent(fields.agentId);
        if (run && agent?.offDuty === 'true') throw new Error(`${agent.name} is off duty. Put them back on duty to start this task.`);
        const task = store.addTask(fields);
        if (run) runner.run(task.id).catch(() => {});
        return [201, task];
      },
    ],
    [
      'GET',
      /^\/api\/tasks$/,
      (_, __, url) => {
        // Tasks for scripts, newest first, filtered like the board (see taskFilter).
        // ?limit=N keeps only the N newest matches, e.g. a dashboard's last 10 results.
        const limit = url.searchParams.get('limit');
        if (limit !== null && !/^[1-9]\d*$/.test(limit)) throw new Error('limit must be a whole number above 0');
        const waiting = runner.waitingIds?.() ?? [];
        const tasks = store
          .tasks()
          .filter(taskFilter(url))
          .slice(0, limit === null ? undefined : Number(limit))
          .map((t) => ({ ...t, waiting: waiting.includes(t.id), cost: t.usage ? costOf(store.agent(t.agentId), t.usage) : null }));
        return { tasks };
      },
    ],
    [
      'GET',
      /^\/api\/tasks\/([\w-]+)$/,
      async ([id], _, url) => {
        // One task, for scripts that create a task and wait for its result.
        // ?wait=N holds the answer up to N seconds (at most 60) while it runs.
        const until = Date.now() + Math.min(Number(url.searchParams.get('wait')) || 0, 60) * 1000;
        while (runner.isRunning(id) && Date.now() < until) await new Promise((r) => setTimeout(r, 200));
        const task = store.task(id);
        if (!task) return null;
        return { ...task, waiting: runner.waitingIds?.().includes(id) ?? false, cost: task.usage ? costOf(store.agent(task.agentId), task.usage) : null };
      },
    ],
    [
      'GET',
      /^\/api\/tasks\/([\w-]+)\/output\.md$/,
      ([id]) => {
        // Just one task's result as a Markdown file, e.g. `curl ... > post.md` in a script.
        const task = store.task(id);
        if (!task) return null;
        if (!task.output) throw new Error('this task has no result yet');
        return { raw: task.output.trim() + '\n', type: 'text/markdown; charset=utf-8', filename: `${id}.md` };
      },
    ],
    ['PATCH', /^\/api\/tasks\/([\w-]+)$/, ([id], body) => store.updateTask(id, body)],
    [
      'POST',
      /^\/api\/tasks\/broadcast$/,
      (_, body) => {
        // The same request for several agents at once (default: everyone on duty).
        if (!String(body.title ?? '').trim()) throw new Error('title is required');
        const ids = Array.isArray(body.agentIds) && body.agentIds.length
          ? body.agentIds
          : store.agents().filter((a) => a.offDuty !== 'true').map((a) => a.id);
        const { agentIds: _ignored, run: _run, ...fields } = body;
        const tasks = ids.map((agentId) => store.addTask({ ...fields, agentId }));
        if (body.run) for (const t of tasks) runner.run(t.id).catch(() => {});
        return [201, { tasks }];
      },
    ],
    [
      'POST',
      /^\/api\/tasks\/bulk$/,
      (_, body) => {
        // The same request over a list: one task per item, the item as its details.
        const items = (Array.isArray(body.items) ? body.items : []).map((x) => String(x ?? '').trim()).filter(Boolean);
        if (!items.length) throw new Error('add at least one item');
        if (items.length > 50) throw new Error('at most 50 items at once');
        const { items: _items, run: _run, details: _details, ...fields } = body;
        if (!String(fields.title ?? '').trim()) throw new Error('title is required');
        if (!store.agent(fields.agentId)) throw new Error(`unknown agent "${fields.agentId}"`);
        const tasks = items.map((details) => store.addTask({ ...fields, details }));
        if (body.run) for (const t of tasks) runner.run(t.id).catch(() => {});
        return [201, { tasks }];
      },
    ],
    [
      'POST',
      /^\/api\/tasks\/(start-all|retry-failed)$/,
      ([which], body) => {
        // Starts every waiting task, or retries every failed one (optionally one
        // agent's), skipping off-duty agents.
        const status = which === 'start-all' ? 'todo' : 'failed';
        const waiting = store.tasks().filter((t) => t.status === status && (!body.agentId || t.agentId === body.agentId));
        let started = 0;
        let skipped = 0;
        for (const t of waiting) {
          if (store.agent(t.agentId)?.offDuty === 'true' || runner.isRunning(t.id)) {
            skipped++;
            continue;
          }
          runner.run(t.id).catch(() => {});
          started++;
        }
        return { started, skipped };
      },
    ],
    // Stops every running or queued task (optionally one agent's), e.g. when a batch was a mistake.
    ['POST', /^\/api\/tasks\/stop-all$/, (_, body) => ({
      stopped: store.tasks().filter((t) => t.status === 'working' && (!body.agentId || t.agentId === body.agentId) && runner.stop(t.id)).length,
    })],
    ['POST', /^\/api\/tasks\/clear-done$/, (_, body) => ({ removed: store.clearDone(body.agentId || undefined) })],
    [
      'GET',
      /^\/api\/tasks\/([\w-]+)\/prompt$/,
      ([id]) => {
        // What the agent would receive for this task, without calling any model.
        const task = store.task(id);
        const agent = task && store.agent(task.agentId);
        if (!agent) return null;
        const built = buildPrompt(agent, task, company());
        // A rough size of what's sent (about 4 characters per token) and, with prices
        // set, what that input costs, plus the most the answer can add under Max answer length.
        const tokens = Math.ceil((built.system.length + built.prompt.length) / 4);
        const estimate = {
          tokens,
          cost: costOf(agent, { input: tokens }),
          maxCost: agent.maxTokens ? costOf(agent, { input: tokens, output: Number(agent.maxTokens) }) : null,
        };
        return { provider: agent.provider, model: task.model || agent.model || '', ...built, estimate };
      },
    ],
    ['POST', /^\/api\/tasks\/([\w-]+)\/restore$/, ([id]) => store.restoreTask(id)],
    ['DELETE', /^\/api\/tasks\/([\w-]+)$/, ([id]) => {
      // A deleted task that's still running would keep spending credit; stop it first.
      if (runner.stop(id)) store.updateTask(id, { status: 'failed', error: 'Stopped', finishedAt: new Date().toISOString() });
      return store.removeTask(id) ? { ok: true } : null;
    }],
    [
      'POST',
      /^\/api\/tasks\/([\w-]+)\/run$/,
      ([id]) => {
        const task = store.task(id);
        if (!task) return null;
        const agent = store.agent(task.agentId);
        if (agent?.offDuty === 'true') throw new Error(`${agent.name} is off duty. Put them back on duty to start this task.`);
        runner.run(id).catch(() => {}); // runs in the background; the UI polls for the result
        return [202, store.task(id)];
      },
    ],
    ['POST', /^\/api\/tasks\/([\w-]+)\/stop$/, ([id]) => {
      if (!store.task(id)) return null;
      if (!runner.stop(id)) throw new Error('this task is not running');
      return { ok: true };
    }],
    [
      'POST',
      /^\/api\/tasks\/([\w-]+)\/handoff$/,
      ([id], body) => {
        const created = store.handoff(id, body);
        if (!created) return null;
        if (body.run) runner.run(created.id).catch(() => {});
        return [201, created];
      },
    ],
    [
      'POST',
      /^\/api\/tasks\/([\w-]+)\/reply$/,
      ([id], body) => {
        const t = store.task(id);
        if (!t) return null;
        if (!String(body.message ?? '').trim()) throw new Error('message is required');
        if (t.status !== 'done' || !t.thread?.length) throw new Error('you can reply once the task is done');
        runner.reply(id, body.message).catch(() => {});
        return [202, store.task(id)];
      },
    ],
  ];

  return async function handle(req, res) {
    // The office can't be shown in another site's frame (no clickjacking the buttons).
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Agent results are model text shown on the page. Only the office's own
    // scripts may run, so a result that sneaks in markup can't run code or post
    // the office's data elsewhere. Links in results don't pass on the office's address.
    res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('Referrer-Policy', 'no-referrer');
    // Health check for Docker and uptime monitors. Says nothing about the office,
    // so it's safe to leave outside the password.
    if (req.method === 'GET' && req.url === '/api/health') return send(res, 200, { ok: true });
    // Without a password, a site can point its own domain name at 127.0.0.1
    // (DNS rebinding) and then read and use the office as "same origin". Only
    // localhost and plain IP addresses are answered until OFFICE_PASSWORD is set.
    if (!env.OFFICE_PASSWORD && !localHost(req.headers.host)) return send(res, 403, { error: 'set OFFICE_PASSWORD to open the office by a host name' });
    // Any website you visit could otherwise make your browser post to the office
    // (a plain form can send a JSON-looking body) and start tasks on your API
    // credit. Browsers say where a request came from; changes from another site
    // are refused. Scripts and curl send no Origin and are unaffected.
    if (!['GET', 'HEAD'].includes(req.method) && crossSite(req)) return send(res, 403, { error: 'cross-site request refused' });
    if (env.OFFICE_PASSWORD) {
      const ip = req.socket?.remoteAddress ?? '';
      const now = Date.now();
      const m = misses.get(ip);
      if (m && m.lockedUntil > now) {
        res.writeHead(429, { 'Retry-After': String(Math.ceil((m.lockedUntil - now) / 1000)) });
        return res.end('Too many wrong passwords. Try again later.');
      }
      if (!authorized(req, env.OFFICE_PASSWORD)) {
        // Browsers first ask without credentials; only count real wrong attempts.
        if (req.headers.authorization) {
          const rec = m && now - m.first < LOCK_MS ? m : { count: 0, first: now, lockedUntil: 0 };
          rec.count++;
          if (rec.count >= MAX_MISSES) rec.lockedUntil = now + LOCK_MS;
          misses.set(ip, rec);
        }
        res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Agents Office", charset="UTF-8"' });
        return res.end('Login required');
      }
      misses.delete(ip);
    }
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname.startsWith('/api/')) {
        for (const [method, pattern, fn] of routes) {
          const m = url.pathname.match(pattern);
          if (!m || req.method !== method) continue;
          const body = ['POST', 'PATCH', 'PUT'].includes(method) ? await readJson(req) : {};
          let result = await fn(m.slice(1), body, url);
          let status = 200;
          if (Array.isArray(result)) [status, result] = result;
          if (result === null) return send(res, 404, { error: 'not found' });
          if (result?.raw !== undefined) {
            return reply(res, status, { 'Content-Type': result.type, 'Content-Disposition': `attachment; filename="${result.filename}"` }, result.raw);
          }
          return send(res, status, result);
        }
        return send(res, 404, { error: 'not found' });
      }
      return serveStatic(url.pathname, res);
    } catch (err) {
      return send(res, 400, { error: err.message });
    }
  };
}

// Per-agent stats plus the office's estimated total spend (null until an agent has prices).
function spendAndStats(store) {
  const stats = store.stats();
  const costs = Object.values(stats).map((s) => s.cost).filter((c) => c !== null);
  return { stats, spend: costs.length ? Math.round(costs.reduce((a, b) => a + b, 0) * 10000) / 10000 : null };
}

export function companyFor(store, env = process.env) {
  const saved = store.company();
  return {
    name: saved.name ?? env.COMPANY_NAME ?? '',
    about: saved.about ?? env.COMPANY_ABOUT ?? '',
    brief: saved.brief ?? '',
  };
}

function localHost(host = '') {
  let name;
  try {
    name = new URL(`http://${host}`).hostname;
  } catch {
    return false;
  }
  return name === 'localhost' || name.endsWith('.localhost') || isIP(name.replace(/^\[|\]$/g, '')) !== 0;
}

function crossSite(req) {
  if (req.headers['sec-fetch-site'] === 'cross-site' || req.headers['sec-fetch-site'] === 'same-site') return true;
  const origin = req.headers.origin;
  if (!origin) return false;
  try {
    return new URL(origin).host !== req.headers.host;
  } catch {
    return true; // "null" from sandboxed frames and files
  }
}

// HTTP Basic auth: any username, the password must match OFFICE_PASSWORD.
function authorized(req, password) {
  const header = req.headers.authorization ?? '';
  if (!header.startsWith('Basic ')) return false;
  const given = Buffer.from(header.slice(6), 'base64').toString('utf8').split(':').slice(1).join(':');
  const a = Buffer.from(given);
  const b = Buffer.from(password);
  return a.length === b.length && timingSafeEqual(a, b);
}

// One row per task, for spreadsheets. Cells that start with = + - @ get a leading
// apostrophe so a spreadsheet never runs model output as a formula.
export function tasksCsv(store, keep = () => true) {
  const cell = (v) => {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = ['title', 'agent', 'role', 'status', 'priority', 'due', 'created', 'finished', 'tokens', 'details', 'result', 'error', 'cost_usd', 'tags'];
  const rows = store.tasks().filter(keep).map((t) => {
    const a = store.agent(t.agentId);
    return [t.title, a?.name ?? '', a?.role ?? '', t.status, t.priority ?? '', t.due ?? '', t.createdAt, t.finishedAt ?? '',
      (t.usage?.input ?? 0) + (t.usage?.output ?? 0), t.details, t.output, t.error, t.usage ? costOf(a, t.usage) : '', (t.tags ?? []).join(' ')];
  });
  return '\ufeff' + [head, ...rows].map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}

// ?due=overdue (waiting or working past its due date, as the board flags it),
// ?due=today, or ?due=YYYY-MM-DD. Dates are the office computer's local date, like the board's.
function dueMatches(t, due, today = new Date().toLocaleDateString('en-CA')) {
  const want = due.toLowerCase();
  if (want === 'overdue') return Boolean(t.due) && t.due < today && (t.status === 'todo' || t.status === 'working');
  return t.due === (want === 'today' ? today : want);
}

// ?since=YYYY-MM-DD and ?until=YYYY-MM-DD keep tasks created on or after / on or
// before that day (the office computer's local date), e.g. a week's work for a report.
function createdWithin(t, since, until) {
  const day = new Date(t.createdAt).toLocaleDateString('en-CA');
  return (!since || day >= since) && (!until || day <= until);
}

// The exports' filters, like the board's: ?status=, ?agentId=, ?priority=, ?tag=, ?due=, ?since=, ?until= and ?q= (text in the title, details, result or #tags, like the board's search).
function taskFilter(url) {
  const q = Object.fromEntries(url.searchParams);
  for (const key of ['since', 'until']) {
    if (q[key] && !/^\d{4}-\d{2}-\d{2}$/.test(q[key])) throw new Error(`${key} must be a date like 2025-06-30`);
  }
  const text = q.q?.toLowerCase();
  return (t) =>
    createdWithin(t, q.since, q.until) &&
    (!q.due || dueMatches(t, q.due)) &&
    (!q.status || t.status === q.status) &&
    (!q.agentId || t.agentId === q.agentId) &&
    (!q.priority || (t.priority || 'normal') === q.priority.toLowerCase()) &&
    (!q.tag || t.tags?.includes(q.tag.toLowerCase())) &&
    (!text || `${t.title}\n${t.details}\n${t.output ?? ''}\n${(t.tags ?? []).map((x) => `#${x}`).join(' ')}`.toLowerCase().includes(text));
}

// Every finished result in one Markdown file, newest first, to read or share.
export function resultsMarkdown(store, keep = () => true) {
  const done = store.tasks().filter((t) => t.status === 'done' && t.output && keep(t))
    .sort((a, b) => String(b.finishedAt ?? '').localeCompare(String(a.finishedAt ?? '')));
  const parts = done.map((t) => {
    const a = store.agent(t.agentId);
    const by = [a ? `${a.emoji ?? ''} ${a.name}`.trim() : '', t.finishedAt?.slice(0, 10)].filter(Boolean).join(', ');
    return `## ${t.title}\n\n${by ? `_${by}_\n\n` : ''}${t.output.trim()}\n`;
  });
  return `# Results\n\n${parts.length ? parts.join('\n---\n\n') : 'No finished tasks yet.\n'}`;
}

async function readJson(req) {
  // Join the bytes before decoding: a character like é or an emoji can be split
  // across two chunks, and decoding each chunk alone would turn it into �.
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1_000_000) throw new Error('request too large');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error('invalid JSON');
  }
}

function send(res, status, data) {
  reply(res, status, { 'Content-Type': 'application/json; charset=utf-8' }, JSON.stringify(data));
}

// The board asks for the whole office every 2 seconds, results included, so
// gzip bodies over 1 KB when the browser accepts it (often 5-10x smaller).
// Answers over 1 KB also carry an ETag, so when nothing changed between two
// refreshes the browser revalidates and gets an empty 304 instead of the body.
function reply(res, status, headers, body) {
  const accepts = /\bgzip\b/i.test(res.req?.headers?.['accept-encoding'] ?? '');
  const size = Buffer.byteLength(body);
  if (status === 200 && size > 1024 && ['GET', 'HEAD'].includes(res.req?.method)) {
    // Weak, because the gzipped and plain bodies carry the same tag.
    const etag = `W/"${createHash('sha1').update(body).digest('base64url')}"`;
    headers = { ...headers, ETag: etag };
    const match = String(res.req.headers['if-none-match'] ?? '').split(',').map((t) => t.trim().replace(/^W\//, ''));
    if (match.includes(etag.slice(2)) || match.includes('*')) {
      res.writeHead(304, { ETag: etag, Vary: 'Accept-Encoding' });
      return res.end();
    }
  }
  if (accepts && size > 1024) {
    res.writeHead(status, { ...headers, 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' });
    return res.end(gzipSync(body));
  }
  res.writeHead(status, size > 1024 ? { ...headers, Vary: 'Accept-Encoding' } : headers);
  res.end(body);
}

async function serveStatic(pathname, res) {
  const rel = normalize(pathname === '/' ? '/index.html' : pathname).replace(/^(\.\.[/\\])+/, '');
  const file = join(PUBLIC, rel);
  if (!file.startsWith(PUBLIC)) return send(res, 403, { error: 'forbidden' });
  try {
    const data = await readFile(file);
    const type = TYPES[extname(file)] ?? 'application/octet-stream';
    const headers = { 'Content-Type': `${type}; charset=utf-8` };
    if (type.startsWith('text/') || type === 'image/svg+xml') return reply(res, 200, headers, data);
    res.writeHead(200, headers);
    res.end(data);
  } catch {
    send(res, 404, { error: 'not found' });
  }
}

// Starts waiting tasks marked "Start on due date" once their day has come
// (skipping off-duty agents and tasks already running). Returns how many started.
export function startDueTasks(store, runner, today = new Date().toISOString().slice(0, 10)) {
  let started = 0;
  for (const t of store.tasks()) {
    if (t.status !== 'todo' || t.autoStart !== 'true' || !t.due || t.due > today) continue;
    if (store.agent(t.agentId)?.offDuty === 'true' || runner.isRunning(t.id)) continue;
    runner.run(t.id).catch(() => {});
    started++;
  }
  return started;
}

// BACKUP_PROVIDERS=openai,anthropic: ready providers to fall back to, in order.
export function backupProviders(env) {
  const ready = new Set(providerStatus(env).filter((p) => p.configured).map((p) => p.id));
  return String(env.BACKUP_PROVIDERS ?? '').split(',').map((s) => s.trim()).filter((id) => ready.has(id));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const store = createStore(process.env.OFFICE_DATA ?? join(root, 'data', 'office.json'), {
    backups: Number(process.env.OFFICE_BACKUPS ?? 7),
  });
  const runner = createRunner(store, {
    company: () => companyFor(store),
    notify: createNotifier(),
    maxConcurrent: Number(process.env.MAX_CONCURRENT_TASKS ?? 3),
    backups: backupProviders(process.env),
    timeoutMs: Number(process.env.TASK_TIMEOUT_SECONDS ?? 600) * 1000,
    officeBudget: Number(process.env.OFFICE_BUDGET) || 0,
  });
  startDueTasks(store, runner);
  setInterval(() => startDueTasks(store, runner), 60_000).unref();
  const port = Number(process.env.PORT ?? 3000);
  // Bind to localhost only: the office can spend your API credit, so it
  // shouldn't be reachable from your network unless you put auth in front.
  const host = process.env.HOST ?? '127.0.0.1';
  if (!['127.0.0.1', 'localhost', '::1'].includes(host) && !process.env.OFFICE_PASSWORD) {
    console.warn('Warning: the office is reachable from other machines without a password. Set OFFICE_PASSWORD.');
  }
  // In Docker the office runs as PID 1, which ignores SIGTERM unless it's handled,
  // so `docker stop` would wait 10 seconds and then kill it. The store saves on every
  // change, so exiting right away loses nothing; running tasks move to Needs attention
  // on the next start.
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => process.exit(0));
  createServer(createApp({ store, runner })).listen(port, host, () => {
    console.log(`Agents Office OS is open at http://${host === '127.0.0.1' ? 'localhost' : host}:${port}`);
  });
}
