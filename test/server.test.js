import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/server.js';
import { createRunner } from '../src/runner.js';
import { createStore } from '../src/store.js';

async function withServer(fn, env = { ANTHROPIC_API_KEY: 'secret-value' }) {
  const store = createStore(join(mkdtempSync(join(tmpdir(), 'office-')), 'office.json'));
  const runner = createRunner(store, { complete: async () => ({ text: 'All done', usage: { input: 10, output: 20 } }) });
  const server = createServer(createApp({ store, runner, env }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = async (method, path, body) => {
    const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: res.status, data: await res.json().catch(() => null) };
  };
  try {
    await fn(api, base);
  } finally {
    server.close();
  }
}

test('GET /api/office lists agents and providers but never keys', async () => {
  await withServer(async (api) => {
    const { status, data } = await api('GET', '/api/office');
    assert.equal(status, 200);
    assert.equal(data.agents.length, 5);
    assert.ok(data.templates.some((t) => t.role === 'SEO'));
    assert.equal(data.providers.find((p) => p.id === 'anthropic').configured, true);
    assert.ok(!JSON.stringify(data).includes('secret-value'));
  });
});

test('create, run and delete a task', async () => {
  await withServer(async (api) => {
    const created = await api('POST', '/api/tasks', { title: 'Write FAQ', agentId: 'support' });
    assert.equal(created.status, 201);
    const run = await api('POST', `/api/tasks/${created.data.id}/run`);
    assert.equal(run.status, 202);
    await new Promise((r) => setTimeout(r, 20));
    const office = await api('GET', '/api/office');
    assert.equal(office.data.tasks[0].output, 'All done');
    assert.equal((await api('DELETE', `/api/tasks/${created.data.id}`)).status, 200);
    assert.equal((await api('DELETE', `/api/tasks/${created.data.id}`)).status, 404);
  });
});

test('refuses changes sent from another website', async () => {
  await withServer(async (api, base) => {
    const post = (headers, body = '{"title":"spend","agentId":"support","run":true}') =>
      fetch(`${base}/api/tasks`, { method: 'POST', headers: { 'Content-Type': 'text/plain', ...headers }, body });
    assert.equal((await post({ Origin: 'https://evil.example' })).status, 403);
    assert.equal((await post({ Origin: 'null' })).status, 403);
    assert.equal((await post({ 'Sec-Fetch-Site': 'cross-site' })).status, 403);
    assert.equal((await api('GET', '/api/office')).data.tasks.length, 0);
    assert.equal((await post({ Origin: base })).status, 201);
    assert.equal((await post({})).status, 201);
    const page = await fetch(`${base}/`);
    assert.equal(page.headers.get('x-frame-options'), 'DENY');
    assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
  });
});

test('without a password, answers only localhost and IP addresses (DNS rebinding)', async () => {
  const { request } = await import('node:http');
  const get = (base, host) => new Promise((resolve, reject) => {
    request(`${base}/api/office`, { headers: { Host: host } }, (res) => (res.resume(), resolve(res.statusCode))).on('error', reject).end();
  });
  await withServer(async (_, base) => {
    assert.equal(await get(base, 'evil.example:3000'), 403);
    for (const host of ['localhost:3000', '127.0.0.1:3000', '[::1]:3000', '192.168.1.20']) assert.equal(await get(base, host), 200, host);
  });
  await withServer(async (_, base) => {
    assert.equal(await get(base, 'office.example.com'), 401);
  }, { OFFICE_PASSWORD: 'pw' });
});

test('edits agents and reports bad input', async () => {
  await withServer(async (api) => {
    const r = await api('PATCH', '/api/agents/web', { provider: 'anthropic', model: 'claude-opus-5-5' });
    assert.equal(r.data.provider, 'anthropic');
    assert.equal((await api('POST', '/api/agents', { name: 'x' })).status, 400);
    assert.equal((await api('POST', '/api/tasks', { title: 't', agentId: 'ghost' })).status, 400);
  });
});

test('static files cannot escape the public folder', async () => {
  await withServer(async (_, base) => {
    const res = await fetch(`${base}/..%2f..%2fpackage.json`);
    assert.notEqual(res.status, 200);
  });
});

test('OFFICE_PASSWORD puts the whole office behind a login', async () => {
  await withServer(async (_, base) => {
    assert.equal((await fetch(`${base}/api/office`)).status, 401);
    assert.equal((await fetch(`${base}/`)).status, 401);
    const bad = { Authorization: `Basic ${Buffer.from('me:nope').toString('base64')}` };
    assert.equal((await fetch(`${base}/api/office`, { headers: bad })).status, 401);
    const good = { Authorization: `Basic ${Buffer.from('me:s3cret:pw').toString('base64')}` };
    assert.equal((await fetch(`${base}/api/office`, { headers: good })).status, 200);
  }, { OFFICE_PASSWORD: 's3cret:pw' });
});

test('hands a finished task to another agent', async () => {
  await withServer(async (api) => {
    const t = (await api('POST', '/api/tasks', { title: 'Spring campaign', agentId: 'marketing' })).data;
    assert.equal((await api('POST', `/api/tasks/${t.id}/handoff`, { agentId: 'social' })).status, 400);
    await api('POST', `/api/tasks/${t.id}/run`);
    await new Promise((r) => setTimeout(r, 20));
    const h = await api('POST', `/api/tasks/${t.id}/handoff`, { agentId: 'social', note: 'Turn this into 3 posts' });
    assert.equal(h.status, 201);
    assert.equal(h.data.agentId, 'social');
    assert.match(h.data.details, /^Turn this into 3 posts\n\nWork from Max \(Marketing\):\n\nAll done$/);
    assert.equal((await api('POST', '/api/tasks/nope/handoff', { agentId: 'social' })).status, 404);
  });
});

test('exports the team and imports it back', async () => {
  await withServer(async (api) => {
    const exported = (await api('GET', '/api/export')).data;
    assert.equal(exported.agents.length, 5);
    assert.equal(exported.tasks, undefined);
    exported.agents.pop();
    assert.equal((await api('POST', '/api/import', exported)).data.agents.length, 4);
    assert.equal((await api('POST', '/api/import', { agents: 'nope' })).status, 400);
  });
});

test('clears finished tasks, optionally for one agent', async () => {
  await withServer(async (api) => {
    const ids = [];
    for (const agentId of ['social', 'social', 'bugs']) {
      const t = (await api('POST', '/api/tasks', { title: 'x', agentId })).data;
      await api('POST', `/api/tasks/${t.id}/run`);
      ids.push(t.id);
    }
    await api('POST', '/api/tasks', { title: 'still to do', agentId: 'social' });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal((await api('POST', '/api/tasks/clear-done', { agentId: 'bugs' })).data.removed, 1);
    assert.equal((await api('POST', '/api/tasks/clear-done', {})).data.removed, 2);
    const left = (await api('GET', '/api/office')).data.tasks;
    assert.deepEqual(left.map((t) => t.title), ['still to do']);
  });
});

test('health check answers without a login and leaks nothing', async () => {
  await withServer(async (_, base) => {
    const res = await fetch(`${base}/api/health`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
    assert.equal((await fetch(`${base}/api/office`)).status, 401);
  }, { OFFICE_PASSWORD: 'pw' });
});

test('an off-duty agent takes no new work', async () => {
  await withServer(async (api) => {
    await api('PATCH', '/api/agents/social', { offDuty: 'true' });
    const t = (await api('POST', '/api/tasks', { title: 'Post', agentId: 'social' })).data;
    const r = await api('POST', `/api/tasks/${t.id}/run`);
    assert.equal(r.status, 400);
    assert.match(r.data.error, /Sky is off duty/);
    await api('PATCH', '/api/agents/social', { offDuty: 'nonsense' });
    assert.equal((await api('POST', `/api/tasks/${t.id}/run`)).status, 202);
  });
});

test('exports tasks as CSV and neutralises formulas', async () => {
  await withServer(async (api, base) => {
    await api('POST', '/api/tasks', { title: '=HYPERLINK("http://x")', details: 'line1\nline2, "quoted"', agentId: 'support', tags: ['launch', 'q4'] });
    const res = await fetch(`${base}/api/tasks.csv`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/csv/);
    assert.match(res.headers.get('content-disposition'), /agents-office-tasks\.csv/);
    const text = (await res.text()).replace(/^﻿/, '');
    const lines = text.split('\r\n');
    assert.equal(lines[0], 'title,agent,role,status,priority,due,created,finished,tokens,details,result,error,cost_usd,tags');
    assert.ok(lines[1].startsWith(`"'=HYPERLINK(""http://x"")",Sage,Support,todo,normal`), lines[1]);
    assert.ok(text.includes('"line1\nline2, ""quoted"""'));
    assert.ok(lines[1].endsWith(',launch q4'), lines[1]);
  });
});

test('downloads finished results as one Markdown report', async () => {
  await withServer(async (api, base) => {
    const empty = await (await fetch(`${base}/api/results.md`)).text();
    assert.match(empty, /No finished tasks yet/);
    const t = (await api('POST', '/api/tasks', { title: 'Reply to Ana', agentId: 'support' })).data;
    await api('POST', '/api/tasks', { title: 'Not run yet', agentId: 'support' });
    await api('POST', `/api/tasks/${t.id}/run`);
    for (let i = 0; i < 50 && (await api('GET', '/api/office')).data.tasks.find((x) => x.id === t.id).status !== 'done'; i++) await new Promise((r) => setTimeout(r, 20));
    const res = await fetch(`${base}/api/results.md`);
    assert.match(res.headers.get('content-type'), /text\/markdown/);
    assert.match(res.headers.get('content-disposition'), /agents-office-results\.md/);
    const md = await res.text();
    assert.match(md, /^# Results\n\n## Reply to Ana\n\n_.*Sage, \d{4}-\d\d-\d\d_\n\nAll done\n/);
    assert.ok(!md.includes('Not run yet'));
  });
});

test('the results report takes the board filters', async () => {
  await withServer(async (api, base) => {
    for (const [title, agentId, tags] of [['Launch post', 'social', ['launch']], ['Launch reply', 'support', []], ['Other', 'support', []]]) {
      const t = (await api('POST', '/api/tasks', { title, agentId, tags })).data;
      await api('POST', `/api/tasks/${t.id}/run`);
    }
    for (let i = 0; i < 50 && (await api('GET', '/api/office')).data.tasks.some((x) => x.status !== 'done'); i++) await new Promise((r) => setTimeout(r, 20));
    const titles = async (query) => [...(await (await fetch(`${base}/api/results.md${query}`)).text()).matchAll(/^## (.*)$/gm)].map((m) => m[1]).sort();
    assert.deepEqual(await titles(''), ['Launch post', 'Launch reply', 'Other']);
    assert.deepEqual(await titles('?agentId=support'), ['Launch reply', 'Other']);
    assert.deepEqual(await titles('?q=launch'), ['Launch post', 'Launch reply']);
    assert.deepEqual(await titles('?q=%23launch'), ['Launch post']);
    assert.deepEqual(await titles('?agentId=support&q=launch'), ['Launch reply']);
    assert.match(await (await fetch(`${base}/api/results.md?q=nothing`)).text(), /No finished tasks yet/);
  });
});

test('starts all waiting tasks, skipping off-duty agents', async () => {
  await withServer(async (api) => {
    await api('POST', '/api/tasks', { title: 'a', agentId: 'support' });
    await api('POST', '/api/tasks', { title: 'b', agentId: 'bugs' });
    await api('POST', '/api/tasks', { title: 'c', agentId: 'web' });
    await api('PATCH', '/api/agents/web', { offDuty: 'true' });
    assert.deepEqual((await api('POST', '/api/tasks/start-all', { agentId: 'support' })).data, { started: 1, skipped: 0 });
    assert.deepEqual((await api('POST', '/api/tasks/start-all', {})).data, { started: 1, skipped: 1 });
    await new Promise((r) => setTimeout(r, 30));
    const statuses = (await api('GET', '/api/office')).data.tasks.map((t) => `${t.title}:${t.status}`).sort();
    assert.deepEqual(statuses, ['a:done', 'b:done', 'c:todo']);
  });
});

test('rearranges desks', async () => {
  await withServer(async (api) => {
    const r = await api('POST', '/api/agents/support/move', { direction: 'left' });
    assert.deepEqual(r.data.order, ['social', 'marketing', 'web', 'support', 'bugs']);
    assert.deepEqual((await api('POST', '/api/agents/social/move', { direction: 'left' })).data.order[0], 'social');
    assert.equal((await api('POST', '/api/agents/social/move', { direction: 'up' })).status, 400);
    assert.equal((await api('POST', '/api/agents/ghost/move', { direction: 'left' })).status, 404);
    const office = (await api('GET', '/api/office')).data;
    assert.equal(office.agents[3].id, 'support');
  });
});

test('copies an agent', async () => {
  await withServer(async (api) => {
    await api('PATCH', '/api/agents/bugs', { model: 'claude-opus-5-5', priceIn: '4' });
    const r = await api('POST', '/api/agents/bugs/clone');
    assert.equal(r.status, 201);
    assert.equal(r.data.name, 'Bolt (copy)');
    assert.equal(r.data.model, 'claude-opus-5-5');
    assert.equal(r.data.priceIn, '4');
    assert.notEqual(r.data.id, 'bugs');
    const ids = (await api('GET', '/api/office')).data.agents.map((a) => a.id);
    assert.equal(ids[ids.indexOf('bugs') + 1], r.data.id); // placed right after the original
    assert.equal((await api('POST', '/api/agents/ghost/clone')).status, 404);
  });
});

test('a deleted task can be restored', async () => {
  await withServer(async (api) => {
    const t = (await api('POST', '/api/tasks', { title: 'Oops', agentId: 'support' })).data;
    assert.equal((await api('DELETE', `/api/tasks/${t.id}`)).status, 200);
    assert.equal((await api('GET', '/api/office')).data.tasks.length, 0);
    const r = await api('POST', `/api/tasks/${t.id}/restore`);
    assert.equal(r.status, 200);
    assert.equal(r.data.title, 'Oops');
    assert.equal((await api('GET', '/api/office')).data.tasks.length, 1);
    assert.equal((await api('POST', `/api/tasks/${t.id}/restore`)).status, 404); // only once
  });
});

test('sends one task to every on-duty agent', async () => {
  await withServer(async (api) => {
    await api('PATCH', '/api/agents/bugs', { offDuty: 'true' });
    const r = await api('POST', '/api/tasks/broadcast', { title: 'Ideas for our launch?', priority: 'high' });
    assert.equal(r.status, 201);
    assert.equal(r.data.tasks.length, 4);
    assert.ok(!r.data.tasks.some((t) => t.agentId === 'bugs'));
    assert.ok(r.data.tasks.every((t) => t.title === 'Ideas for our launch?' && t.priority === 'high'));
    const some = await api('POST', '/api/tasks/broadcast', { title: 'x', agentIds: ['social', 'web'] });
    assert.deepEqual(some.data.tasks.map((t) => t.agentId), ['social', 'web']);
    assert.equal((await api('POST', '/api/tasks/broadcast', { title: '' })).status, 400);
  });
});

test('locks out an address after repeated wrong passwords', async () => {
  await withServer(async (_, base) => {
    const bad = { Authorization: `Basic ${Buffer.from('x:wrong').toString('base64')}` };
    const good = { Authorization: `Basic ${Buffer.from('x:pw').toString('base64')}` };
    for (let i = 0; i < 10; i++) assert.equal((await fetch(`${base}/api/office`, { headers: bad })).status, 401);
    const locked = await fetch(`${base}/api/office`, { headers: good });
    assert.equal(locked.status, 429);
    assert.ok(Number(locked.headers.get('retry-after')) > 0);
    assert.equal((await fetch(`${base}/api/health`)).status, 200);
  }, { OFFICE_PASSWORD: 'pw' });
});

test('a correct password clears earlier failures', async () => {
  await withServer(async (_, base) => {
    const bad = { Authorization: `Basic ${Buffer.from('x:wrong').toString('base64')}` };
    const good = { Authorization: `Basic ${Buffer.from('x:pw').toString('base64')}` };
    for (let i = 0; i < 9; i++) await fetch(`${base}/api/office`, { headers: bad });
    assert.equal((await fetch(`${base}/api/office`, { headers: good })).status, 200);
    for (let i = 0; i < 9; i++) await fetch(`${base}/api/office`, { headers: bad });
    assert.equal((await fetch(`${base}/api/office`, { headers: good })).status, 200);
  }, { OFFICE_PASSWORD: 'pw' });
});

test('the company profile can be edited and reaches the agents', async () => {
  await withServer(async (api) => {
    assert.equal((await api('GET', '/api/office')).data.company.name, '');
    const r = await api('PUT', '/api/company', { name: 'Acme', about: 'garden tools', brief: 'Tone: friendly. Never promise refunds.' });
    assert.equal(r.status, 200);
    assert.deepEqual((await api('GET', '/api/office')).data.company, { name: 'Acme', about: 'garden tools', brief: 'Tone: friendly. Never promise refunds.' });
    assert.equal((await api('PUT', '/api/company', { brief: 'x'.repeat(4001) })).status, 400);
  });
});

test('shows the exact prompt an agent will receive, without calling a model', async () => {
  await withServer(async (api) => {
    await api('PUT', '/api/company', { name: 'Acme', brief: 'Be brief.' });
    const t = (await api('POST', '/api/tasks', { title: 'Refund reply', details: 'Order #12', agentId: 'support' })).data;
    const r = await api('GET', `/api/tasks/${t.id}/prompt`);
    assert.equal(r.status, 200);
    assert.match(r.data.system, /^You are Sage, the Support agent at Acme\./);
    assert.match(r.data.system, /About the company:\nBe brief\.$/);
    assert.equal(r.data.prompt, 'Refund reply\n\nOrder #12');
    assert.equal(r.data.provider, 'demo');
    const tokens = Math.ceil((r.data.system.length + r.data.prompt.length) / 4);
    assert.deepEqual(r.data.estimate, { tokens, cost: null, maxCost: null });
    await api('PATCH', '/api/agents/support', { priceIn: 3, priceOut: 15, maxTokens: 1000 });
    const priced = (await api('GET', `/api/tasks/${t.id}/prompt`)).data.estimate;
    assert.equal(priced.cost, Math.round(((tokens * 3) / 1e6) * 10000) / 10000);
    assert.equal(priced.maxCost, Math.round(((tokens * 3 + 1000 * 15) / 1e6) * 10000) / 10000);
    assert.equal((await api('GET', '/api/tasks/nope/prompt')).status, 404);
    assert.equal((await api('GET', '/api/office')).data.tasks[0].status, 'todo');
  });
});

test('retries every failed task', async () => {
  await withServer(async (api) => {
    const ids = [];
    for (const title of ['a', 'b']) ids.push((await api('POST', '/api/tasks', { title, agentId: 'support' })).data.id);
    for (const id of ids) await api('PATCH', `/api/tasks/${id}`, { status: 'failed', error: 'timeout' });
    await api('POST', '/api/tasks', { title: 'c', agentId: 'support' });
    const r = await api('POST', '/api/tasks/retry-failed', {});
    assert.deepEqual(r.data, { started: 2, skipped: 0 });
    await new Promise((res) => setTimeout(res, 30));
    const statuses = (await api('GET', '/api/office')).data.tasks.map((t) => `${t.title}:${t.status}`).sort();
    assert.deepEqual(statuses, ['a:done', 'b:done', 'c:todo']);
  });
});

test('backupProviders keeps only ready, known providers in order', async () => {
  const { backupProviders } = await import('../src/server.js');
  assert.deepEqual(backupProviders({ BACKUP_PROVIDERS: 'openai, anthropic ,nope,demo', ANTHROPIC_API_KEY: 'x' }), ['anthropic', 'demo']);
  assert.deepEqual(backupProviders({}), []);
});

test('POST /api/tasks/bulk makes one task per item', async () => {
  await withServer(async (api) => {
    const { status, data } = await api('POST', '/api/tasks/bulk', { title: 'Reply', agentId: 'support', priority: 'high', items: ['Ticket 1', ' ', 'Ticket 2'] });
    assert.equal(status, 201);
    assert.deepEqual(data.tasks.map((t) => [t.title, t.details, t.priority]), [['Reply', 'Ticket 1', 'high'], ['Reply', 'Ticket 2', 'high']]);
    assert.equal((await api('POST', '/api/tasks/bulk', { title: 'Reply', agentId: 'support', items: [] })).status, 400);
    assert.equal((await api('POST', '/api/tasks/bulk', { title: 'Reply', agentId: 'support', items: Array(51).fill('x') })).status, 400);
    assert.equal((await api('POST', '/api/tasks/bulk', { title: 'Reply', agentId: 'ghost', items: ['a'] })).status, 400);
  });
});

test('POST /api/tasks/:id/stop only works on running tasks', async () => {
  await withServer(async (api) => {
    const { data: t } = await api('POST', '/api/tasks', { title: 'Hi', agentId: 'social' });
    assert.equal((await api('POST', `/api/tasks/${t.id}/stop`)).status, 400);
    assert.equal((await api('POST', '/api/tasks/ghost/stop')).status, 404);
  });
});

test('tasks marked to start on their due date start once the day comes', async () => {
  const { startDueTasks } = await import('../src/server.js');
  const store = createStore(join(mkdtempSync(join(tmpdir(), 'office-')), 'office.json'));
  const runner = createRunner(store, { complete: async () => ({ text: 'Done', usage: { input: 1, output: 1 } }) });
  assert.throws(() => store.addTask({ title: 'x', agentId: 'support', autoStart: true }), /pick a due date/);
  const due = store.addTask({ title: 'Due today', agentId: 'support', due: '2026-11-26', autoStart: true });
  const later = store.addTask({ title: 'Later', agentId: 'support', due: '2026-11-27', autoStart: true });
  const manual = store.addTask({ title: 'Manual', agentId: 'support', due: '2026-11-20' });
  store.updateAgent('marketing', { offDuty: 'true' });
  const off = store.addTask({ title: 'Off duty', agentId: 'marketing', due: '2026-11-20', autoStart: 'true' });
  assert.equal(startDueTasks(store, runner, '2026-11-26'), 1);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(store.task(due.id).status, 'done');
  for (const t of [later, manual, off]) assert.equal(store.task(t.id).status, 'todo');
  assert.equal(startDueTasks(store, runner, '2026-11-26'), 0);
  assert.throws(() => store.updateTask(later.id, { due: '' }), /pick a due date/);
  assert.equal(store.updateTask(later.id, { autoStart: false, due: '' }).autoStart, '');
});

test('GET /api/office totals the estimated spend of agents with prices', async () => {
  await withServer(async (api) => {
    assert.equal((await api('GET', '/api/office')).data.spend, null);
    await api('PATCH', '/api/agents/support', { priceIn: '3000', priceOut: '1000' });
    await api('PATCH', '/api/agents/bugs', { priceIn: '1000', priceOut: '1000' });
    for (const agentId of ['support', 'bugs']) {
      const t = await api('POST', '/api/tasks', { title: 'Go', agentId });
      await api('POST', `/api/tasks/${t.data.id}/run`);
    }
    await new Promise((r) => setTimeout(r, 30));
    // support: 10 in at $3000 + 20 out at $1000 = $0.05; bugs: 30 tokens at $1000 = $0.03 (per 1M)
    assert.equal((await api('GET', '/api/office')).data.spend, 0.08);
  });
});

test('GET /api/tasks/:id returns one task with its status and cost', async () => {
  await withServer(async (api) => {
    await api('PATCH', '/api/agents/support', { priceIn: '3', priceOut: '15' });
    const { data } = await api('POST', '/api/tasks', { title: 'Write FAQ', agentId: 'support' });
    assert.equal((await api('GET', `/api/tasks/${data.id}`)).data.status, 'todo');
    await api('POST', `/api/tasks/${data.id}/run`);
    await new Promise((r) => setTimeout(r, 20));
    const { status, data: task } = await api('GET', `/api/tasks/${data.id}`);
    assert.equal(status, 200);
    assert.equal(task.status, 'done');
    assert.equal(task.output, 'All done');
    assert.equal(task.waiting, false);
    assert.equal(task.cost, 0.0003);
    assert.equal((await api('GET', '/api/tasks/nope')).status, 404);
  });
});

test('POST /api/tasks with run: true starts the task right away', async () => {
  await withServer(async (api) => {
    const created = await api('POST', '/api/tasks', { title: 'Write FAQ', agentId: 'support', run: true });
    assert.equal(created.status, 201);
    await new Promise((r) => setTimeout(r, 20));
    const t = (await api('GET', `/api/tasks/${created.data.id}`)).data;
    assert.equal(t.status, 'done');
    assert.equal(t.output, 'All done');
    assert.equal('run' in t, false);

    await api('PATCH', '/api/agents/support', { offDuty: 'true' });
    const off = await api('POST', '/api/tasks', { title: 'Later', agentId: 'support', run: true });
    assert.equal(off.status, 400);
    assert.match(off.data.error, /off duty/);
    assert.equal((await api('GET', '/api/office')).data.tasks.length, 1);
  });
});

test('GET /api/tasks/:id?wait= answers once the task has finished', async () => {
  const store = createStore(join(mkdtempSync(join(tmpdir(), 'office-')), 'office.json'));
  const runner = createRunner(store, { complete: () => new Promise((r) => setTimeout(() => r({ text: 'Slow answer', usage: { input: 1, output: 1 } }), 300)) });
  const server = createServer(createApp({ store, runner, env: {} }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const t = store.addTask({ title: 'Slow', agentId: 'support' });
    runner.run(t.id).catch(() => {});
    assert.equal((await (await fetch(`${base}/api/tasks/${t.id}`)).json()).status, 'working');
    const waited = await (await fetch(`${base}/api/tasks/${t.id}?wait=5`)).json();
    assert.equal(waited.status, 'done');
    assert.equal(waited.output, 'Slow answer');
    assert.equal((await fetch(`${base}/api/tasks/nope?wait=1`)).status, 404);
  } finally {
    server.close();
  }
});

test('GET /api/tasks?due= finds overdue tasks and tasks due on a day', async () => {
  await withServer(async (api) => {
    const { data: office } = await api('GET', '/api/office');
    const agentId = office.agents[0].id;
    const day = (offset) => { const d = new Date(); d.setDate(d.getDate() + offset); return d.toLocaleDateString('en-CA'); };
    await api('POST', '/api/tasks', { title: 'Late', agentId, due: day(-2) });
    await api('POST', '/api/tasks', { title: 'Now', agentId, due: day(0) });
    await api('POST', '/api/tasks', { title: 'Later', agentId, due: day(5) });
    await api('POST', '/api/tasks', { title: 'Undated', agentId });
    const { data: old } = await api('POST', '/api/tasks', { title: 'Late but done', agentId, due: day(-1) });
    await api('GET', `/api/tasks/${(await api('POST', `/api/tasks/${old.id}/run`)).data.id}?wait=5`);
    const titles = async (q) => (await api('GET', `/api/tasks?due=${q}`)).data.tasks.map((t) => t.title);
    assert.deepEqual(await titles('overdue'), ['Late']);
    assert.deepEqual(await titles('Today'), ['Now']);
    assert.deepEqual(await titles(day(5)), ['Later']);
    assert.deepEqual(await titles('2001-01-01'), []);
  });
});

test('GET /api/tasks?since=&until= keep tasks created in a date range', async () => {
  await withServer(async (api) => {
    const { data: office } = await api('GET', '/api/office');
    await api('POST', '/api/tasks', { title: 'Fresh', agentId: office.agents[0].id });
    const day = (offset) => { const d = new Date(); d.setDate(d.getDate() + offset); return d.toLocaleDateString('en-CA'); };
    const titles = async (q) => (await api('GET', `/api/tasks?${q}`)).data.tasks.map((t) => t.title);
    assert.deepEqual(await titles(`since=${day(0)}`), ['Fresh']);
    assert.deepEqual(await titles(`since=${day(-7)}&until=${day(0)}`), ['Fresh']);
    assert.deepEqual(await titles(`since=${day(1)}`), []);
    assert.deepEqual(await titles(`until=${day(-1)}`), []);
    const bad = await api('GET', '/api/tasks?since=last-week');
    assert.equal(bad.status, 400);
    assert.match(bad.data.error, /since must be a date/);
  });
});

test('GET /api/tasks lists tasks with filters', async () => {
  await withServer(async (api) => {
    const { data: office } = await api('GET', '/api/office');
    const [a, b] = office.agents;
    await api('POST', '/api/tasks', { title: 'One', details: 'Zebra notes', agentId: a.id, tags: 'launch', priority: 'high' });
    const { data: two } = await api('POST', '/api/tasks', { title: 'Two', agentId: b.id });
    await api('GET', `/api/tasks/${(await api('POST', `/api/tasks/${two.id}/run`)).data.id}?wait=5`);
    const all = await api('GET', '/api/tasks');
    assert.equal(all.status, 200);
    assert.deepEqual(all.data.tasks.map((t) => t.title), ['Two', 'One']);
    assert.deepEqual((await api('GET', '/api/tasks?status=done')).data.tasks.map((t) => t.title), ['Two']);
    assert.deepEqual((await api('GET', `/api/tasks?agentId=${a.id}`)).data.tasks.map((t) => t.title), ['One']);
    assert.deepEqual((await api('GET', '/api/tasks?tag=Launch')).data.tasks.map((t) => t.title), ['One']);
    assert.equal((await api('GET', '/api/tasks?status=failed')).data.tasks.length, 0);
    assert.deepEqual((await api('GET', '/api/tasks?priority=High')).data.tasks.map((t) => t.title), ['One']);
    assert.deepEqual((await api('GET', '/api/tasks?priority=normal')).data.tasks.map((t) => t.title), ['Two']);
    assert.equal((await api('GET', '/api/tasks?priority=low')).data.tasks.length, 0);
    assert.deepEqual((await api('GET', '/api/tasks?q=ZEBRA')).data.tasks.map((t) => t.title), ['One']);
    const output = all.data.tasks[0].output.slice(0, 12);
    assert.deepEqual((await api('GET', `/api/tasks?q=${encodeURIComponent(output)}`)).data.tasks.map((t) => t.title), ['Two']);
    assert.equal((await api('GET', '/api/tasks?q=nothing-like-this')).data.tasks.length, 0);
    assert.equal(all.data.tasks[0].waiting, false);
  });
});

test('deleting a running task stops it', async () => {
  const store = createStore(join(mkdtempSync(join(tmpdir(), 'office-')), 'office.json'));
  let calls = 0;
  const runner = createRunner(store, { complete: () => (calls++, new Promise(() => {})) });
  const server = createServer(createApp({ store, runner, env: {} }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const t = store.addTask({ title: 'Long one', agentId: 'support' });
    runner.run(t.id).catch(() => {});
    assert.ok(runner.isRunning(t.id));
    assert.equal((await fetch(`${base}/api/tasks/${t.id}`, { method: 'DELETE' })).status, 200);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(runner.isRunning(t.id), false);
    const restored = await (await fetch(`${base}/api/tasks/${t.id}/restore`, { method: 'POST' })).json();
    assert.equal(restored.status, 'failed');
    assert.equal(restored.error, 'Stopped');
    assert.equal(calls, 1);
  } finally {
    server.close();
  }
});

test('the CSV export takes the board filters', async () => {
  await withServer(async (api, base) => {
    await api('POST', '/api/tasks', { title: 'Launch post', agentId: 'social', tags: ['launch'] });
    await api('POST', '/api/tasks', { title: 'Launch reply', agentId: 'support' });
    await api('POST', '/api/tasks', { title: 'Other', agentId: 'support' });
    const titles = async (query) => (await (await fetch(`${base}/api/tasks.csv${query}`)).text()).trim().split('\r\n').slice(1).map((l) => l.split(',')[0]).sort();
    assert.deepEqual(await titles(''), ['Launch post', 'Launch reply', 'Other']);
    assert.deepEqual(await titles('?agentId=support'), ['Launch reply', 'Other']);
    assert.deepEqual(await titles('?agentId=support&q=launch'), ['Launch reply']);
    assert.deepEqual(await titles('?tag=launch'), ['Launch post']);
    assert.deepEqual(await titles('?q=nothing'), []);
  });
});

test('stop-all stops running and queued tasks, optionally one agent\'s', async () => {
  const store = createStore(join(mkdtempSync(join(tmpdir(), 'office-')), 'office.json'));
  const runner = createRunner(store, { complete: () => new Promise(() => {}), maxConcurrent: 1 });
  const server = createServer(createApp({ store, runner, env: {} }));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const post = async (path, body) => (await fetch(`http://127.0.0.1:${server.address().port}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
  try {
    const [a, b, c] = ['support', 'bugs', 'support'].map((agentId, i) => store.addTask({ title: `t${i}`, agentId }));
    for (const t of [a, b, c]) runner.run(t.id).catch(() => {});
    assert.deepEqual(runner.waitingIds().sort(), [b.id, c.id].sort());
    assert.deepEqual(await post('/api/tasks/stop-all', { agentId: 'support' }), { stopped: 2 });
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual([a, b, c].map((t) => store.task(t.id).status), ['failed', 'working', 'failed']);
    assert.equal(store.task(a.id).error, 'Stopped');
    assert.deepEqual(await post('/api/tasks/stop-all', {}), { stopped: 1 });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(store.task(b.id).status, 'failed');
    assert.deepEqual(await post('/api/tasks/stop-all', {}), { stopped: 0 });
  } finally {
    server.close();
  }
});

test('keeps characters that arrive split across two chunks', async () => {
  await withServer(async (api, base) => {
    const { request } = await import('node:http');
    const body = Buffer.from(JSON.stringify({ title: 'Café ☕', agentId: 'support' }));
    const cut = body.indexOf(Buffer.from('☕')) + 1; // in the middle of the emoji's bytes
    const status = await new Promise((resolve, reject) => {
      const req = request(`${base}/api/tasks`, { method: 'POST', headers: { 'Content-Type': 'application/json' } }, (res) => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on('error', reject);
      req.write(body.subarray(0, cut));
      setTimeout(() => req.end(body.subarray(cut)), 50);
    });
    assert.equal(status, 201);
    assert.equal((await api('GET', '/api/tasks')).data.tasks[0].title, 'Café ☕');
  });
});

test('the server exits cleanly on SIGTERM (docker stop)', async () => {
  const { spawn } = await import('node:child_process');
  const dir = mkdtempSync(join(tmpdir(), 'office-'));
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: new URL('..', import.meta.url),
    env: { PATH: process.env.PATH, PORT: '0', OFFICE_DATA: join(dir, 'office.json') },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((r) => child.stdout.once('data', r));
  child.kill('SIGTERM');
  const [code, signal] = await new Promise((r) => child.once('exit', (c, s) => r([c, s])));
  assert.equal(signal, null);
  assert.equal(code, 0);
});

test('pages carry a Content-Security-Policy that only runs the office scripts', async () => {
  await withServer(async (_, base) => {
    const res = await fetch(`${base}/`);
    const csp = res.headers.get('content-security-policy');
    assert.match(csp, /script-src 'self'(;|$)/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /object-src 'none'/);
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
    // Inline scripts and handlers would be blocked by that policy, so the page has none.
    const html = await res.text();
    assert.doesNotMatch(html, /<script>|<script(?![^>]*\bsrc=)[^>]*>/);
    assert.doesNotMatch(html, /\son[a-z]+=/i);
  });
});

test('gzips large responses for clients that accept it', async () => {
  const { request } = await import('node:http');
  const { gunzipSync } = await import('node:zlib');
  const get = (url, headers) => new Promise((resolve, reject) => {
    request(url, { headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ headers: res.headers, body: Buffer.concat(chunks) }));
    }).on('error', reject).end();
  });
  await withServer(async (_, base) => {
    const zipped = await get(`${base}/api/office`, { 'accept-encoding': 'gzip, deflate, br' });
    assert.equal(zipped.headers['content-encoding'], 'gzip');
    assert.equal(zipped.headers.vary, 'Accept-Encoding');
    assert.equal(JSON.parse(gunzipSync(zipped.body)).agents.length, 5);

    const plain = await get(`${base}/api/office`, {});
    assert.equal(plain.headers['content-encoding'], undefined);
    assert.equal(JSON.parse(plain.body).agents.length, 5);

    // Small answers aren't worth compressing.
    const health = await get(`${base}/api/health`, { 'accept-encoding': 'gzip' });
    assert.equal(health.headers['content-encoding'], undefined);
    assert.deepEqual(JSON.parse(health.body), { ok: true });

    const page = await get(`${base}/app.js`, { 'accept-encoding': 'gzip' });
    assert.equal(page.headers['content-encoding'], 'gzip');
    assert.match(gunzipSync(page.body).toString(), /addEventListener/);
  });
});

test('GET /api/tasks?limit= keeps only the newest matches', async () => {
  await withServer(async (api) => {
    for (const title of ['One', 'Two', 'Three']) await api('POST', '/api/tasks', { title, agentId: 'support' });
    const all = (await api('GET', '/api/tasks')).data.tasks.map((t) => t.title);
    assert.equal(all.length, 3);
    assert.deepEqual((await api('GET', '/api/tasks?limit=2')).data.tasks.map((t) => t.title), all.slice(0, 2));
    assert.equal((await api('GET', '/api/tasks?limit=10')).data.tasks.length, 3);
    assert.deepEqual((await api('GET', '/api/tasks?limit=1&q=one')).data.tasks.map((t) => t.title), ['One']);
    for (const bad of ['0', '-1', 'two', '1.5']) assert.equal((await api('GET', `/api/tasks?limit=${bad}`)).status, 400);
  });
});

test('downloads one task result as Markdown', async () => {
  await withServer(async (api, base) => {
    const t = (await api('POST', '/api/tasks', { title: 'Post', agentId: 'social' })).data;
    assert.equal((await api('GET', `/api/tasks/${t.id}/output.md`)).status, 400);
    assert.equal((await api('GET', '/api/tasks/nope/output.md')).status, 404);
    await api('POST', `/api/tasks/${t.id}/run`);
    await api('GET', `/api/tasks/${t.id}?wait=5`);
    const res = await fetch(`${base}/api/tasks/${t.id}/output.md`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/markdown/);
    assert.match(res.headers.get('content-disposition'), new RegExp(`${t.id}\\.md`));
    assert.equal(await res.text(), 'All done\n');
  });
});

test('large answers carry an ETag and an unchanged one gets an empty 304', async () => {
  await withServer(async (api, base) => {
    const first = await fetch(`${base}/api/office`);
    const etag = first.headers.get('etag');
    assert.match(etag, /^W\/"[\w-]+"$/);
    await first.text();
    const same = await fetch(`${base}/api/office`, { headers: { 'if-none-match': etag } });
    assert.equal(same.status, 304);
    assert.equal(same.headers.get('etag'), etag);
    assert.equal(await same.text(), '');
    // A change in the office makes a new tag, so the board gets the new body.
    await api('POST', '/api/tasks', { title: 'Fresh', agentId: 'support' });
    const changed = await fetch(`${base}/api/office`, { headers: { 'if-none-match': etag } });
    assert.equal(changed.status, 200);
    assert.notEqual(changed.headers.get('etag'), etag);
    assert.equal((await changed.json()).tasks[0].title, 'Fresh');
    // Small answers aren't tagged.
    assert.equal((await fetch(`${base}/api/health`)).headers.get('etag'), null);
  });
});
