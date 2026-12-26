import { appendFile } from './files.js';
import { duration } from './duration.js';
import { textCount } from './count.js';
import { plainText, renderMarkdown } from './markdown.js';

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

let office = { agents: [], tasks: [], providers: [], company: {} };
let editingAgent = null;
let editingTask = null;

// Opens the task form empty (new task) or filled in from a waiting task (edit).
function openTaskForm(task) {
  const f = $('#task-form');
  editingTask = task?.id ?? null;
  f.reset();
  $('#task-form h3').textContent = task ? 'Edit task' : 'New task';
  f.querySelector('button[value=ok]').textContent = task ? 'Save' : 'Create';
  f.elements.run.closest('label').hidden = Boolean(task);
  f.elements.bulk.closest('label').hidden = Boolean(task);
  $('#task-dialog').showModal();
  if (task) {
    for (const k of ['title', 'details', 'agentId', 'priority', 'due', 'repeat', 'until', 'model', 'then']) f.elements[k].value = task[k] ?? '';
    f.elements.tags.value = (task.tags ?? []).join(', ');
    f.elements.autoStart.checked = task.autoStart === 'true';
  }
}
// Text files (a log, a ticket export, a page's HTML) go into Details, each under
// its own name, so the agent sees their contents. Binary files are refused.
async function addFiles(files) {
  const box = $('#task-form').elements.details;
  for (const file of files) {
    if (file.size > 200_000) return alert(`${file.name} is too big (at most 200 KB per file).`);
    const next = appendFile(box.value, file.name, await file.text());
    if (next === null) return alert(`${file.name} isn't a text file.`);
    box.value = next;
  }
}
$('#task-file').addEventListener('change', async (e) => {
  await addFiles(e.target.files);
  e.target.value = '';
});
$('#task-form').elements.details.addEventListener('dragover', (e) => e.preventDefault());
$('#task-form').elements.details.addEventListener('drop', (e) => {
  if (!e.dataTransfer.files.length) return;
  e.preventDefault();
  addFiles(e.dataTransfer.files);
});

let lastJson = '';
// The board's filter and search survive a reload (kept in this browser only).
const saved = (() => { try { return JSON.parse(localStorage.getItem('board') ?? '{}'); } catch { return {}; } })();
let filter = String(saved.filter ?? '');
let search = String(saved.search ?? '');
$('#search').value = search;
const matches = (t) => !search || `${t.title}\n${t.details}\n${t.output}\n${(t.tags ?? []).map((x) => `#${x}`).join(' ')}`.toLowerCase().includes(search);

async function api(method, path, body) {
  const res = await fetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

async function refresh() {
  const next = await api('GET', '/api/office');
  const json = JSON.stringify(next);
  if (json === lastJson) return; // nothing changed: don't redraw (keeps animations smooth)
  lastJson = json;
  announceChanges(office.tasks, next.tasks);
  office = next;
  render();
}

function render() {
  const { company, providers, agents, tasks } = office;
  $('#company').textContent = company.name ? `${company.name} · AI team` : 'Your AI team';
  $('#providers').innerHTML = providers
    .map((p) => `<span class="pill ${p.configured ? 'on' : 'off'}" title="${p.keyEnv ? (p.configured ? `${p.keyEnv} is set` : `Add ${p.keyEnv} to .env`) : 'Works without a key'}">${esc(p.label)}</span>`)
    .join('') + (office.spend !== null && office.spend !== undefined ? `<span class="pill spend" title="Estimated spend of every agent with prices set">Spent ~$${office.spend > 0 && office.spend < 0.01 ? '<0.01' : office.spend.toFixed(2)}</span>` : '');

  const busy = new Set(tasks.filter((t) => t.status === 'working').map((t) => t.agentId));
  $('#desks').innerHTML =
    agents
      .map((a, i) => {
        const open = tasks.filter((t) => t.agentId === a.id && (t.status === 'todo' || t.status === 'working')).length;
        const st = office.stats?.[a.id];
        const spent = st?.cost !== null && st?.cost !== undefined ? ` · ~$${st.cost > 0 && st.cost < 0.01 ? '<0.01' : st.cost.toFixed(2)}` : '';
        const rated = st?.up || st?.down ? ` · 👍${st.up} 👎${st.down}` : '';
        const record = st?.done ? `${st.done} done${st.avgSeconds !== null ? ` · ~${st.avgSeconds < 60 ? `${Math.round(st.avgSeconds)}s` : `${Math.round(st.avgSeconds / 60)}m`}` : ''}${spent}${rated}` : 'No tasks yet';
        const provider = providers.find((p) => p.id === a.provider);
        return `<article class="desk ${busy.has(a.id) ? 'working' : a.offDuty === 'true' ? 'off' : 'idle'}" data-agent="${esc(a.id)}" style="animation-delay:${i * 60}ms" tabindex="0" aria-label="${esc(a.name)}, ${esc(a.role)}">
          <span class="status" title="${busy.has(a.id) ? 'Working' : 'Available'}"></span>
          <div class="station">
            <div class="monitor"><div class="lines"><span></span><span></span><span></span></div></div>
            <div class="avatar">${esc(a.emoji || '🤖')}</div>
            <div class="table"></div>
            <div class="bubble"><b>•</b><b>•</b><b>•</b></div>
          </div>
          <h3>${esc(a.name)}</h3>
          <div class="role">${esc(a.role)}${a.offDuty === 'true' ? ' · 😴 Off duty' : ''}</div>
          <div class="record">${esc(record)}</div>
          <div class="meta"><span class="tag">${esc(provider?.label.split(' ')[0] ?? a.provider)}${a.model ? ` · ${esc(a.model)}` : ''}</span><span>${open} open</span></div>
        </article>`;
      })
      .join('') + `<button class="desk add" id="add-agent">+ Hire an agent</button>`;

  for (const col of document.querySelectorAll('.col')) {
    const list = tasks
      .filter((t) => t.status === col.dataset.status && (!filter || t.agentId === filter) && matches(t))
      .sort((a, b) => (RANK[a.priority] ?? 1) - (RANK[b.priority] ?? 1) || (a.due || '9999').localeCompare(b.due || '9999'));
    $('.count', col).textContent = list.length || '';
    $('.list', col).innerHTML = list.length
      ? list.map(card).join('')
      : `<div class="empty">${{ todo: 'Nothing waiting', working: 'Everyone is free', done: 'No finished work yet', failed: 'All good' }[col.dataset.status]}</div>`;
  }

  const f = $('#filter');
  f.innerHTML = '<option value="">Everyone</option>' + agents.map((a) => `<option value="${esc(a.id)}">${esc(a.emoji)} ${esc(a.name)}</option>`).join('');
  if (!agents.some((a) => a.id === filter)) filter = '';
  f.value = filter;
  try { localStorage.setItem('board', JSON.stringify({ filter, search })); } catch {}
  // The exports hold what the board shows: this agent's and this search's tasks.
  const only = new URLSearchParams(Object.entries({ agentId: filter, q: search }).filter(([, v]) => v));
  $('#results-md').href = `/api/results.md${only.size ? `?${only}` : ''}`;
  $('#tasks-csv').href = `/api/tasks.csv${only.size ? `?${only}` : ''}`;

  $('#activity').innerHTML = (office.activity ?? [])
    .map((e) => `<li><time datetime="${esc(e.at)}">${esc(new Date(e.at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }))}</time> ${esc(e.text)}</li>`)
    .join('') || '<li class="empty">Nothing yet</li>';

  // Don't touch the form lists while someone is filling a form in.
  if (document.querySelector('dialog[open]')) return;
  $('#task-agent').innerHTML = agents.map((a) => `<option value="${esc(a.id)}">${esc(a.emoji)} ${esc(a.name)} · ${esc(a.role)}</option>`).join('') + '<option value="__all__">📢 Everyone on duty (one task each)</option>';
  $('#task-then').innerHTML = '<option value="">Nobody</option>' + agents.map((a) => `<option value="${esc(a.id)}">${esc(a.emoji)} ${esc(a.name)} · ${esc(a.role)}</option>`).join('');
  $('#agent-provider').innerHTML = providers.map((p) => `<option value="${esc(p.id)}">${esc(p.label)}${p.configured ? '' : ' (no key yet)'}</option>`).join('');
}

// Tells screen-reader users when a task finishes or fails, since the board
// updates on its own without a page reload.
function announceChanges(before, after) {
  if (!before.length) return;
  const old = new Map(before.map((t) => [t.id, t.status]));
  const notes = [];
  for (const t of after) {
    const was = old.get(t.id);
    if (was === 'working' && t.status === 'done') notes.push(`${agentName(t.agentId)} finished "${t.title}".`);
    if (was === 'working' && t.status === 'failed') notes.push(`${agentName(t.agentId)} couldn't finish "${t.title}".`);
  }
  if (notes.length) $('#announcer').textContent = notes.join(' ');
  // While you're in another tab, the tab title counts what finished: "(2) Agents Office OS".
  if (document.hidden && notes.length) {
    unseen += notes.length;
    document.title = `(${unseen}) ${TITLE}`;
  }
}
const TITLE = document.title;
let unseen = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  unseen = 0;
  document.title = TITLE;
});
const agentName = (id) => office.agents.find((a) => a.id === id)?.name ?? 'An agent';

const RANK = { high: 0, normal: 1, low: 2 };
const today = () => new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD in local time
function dueLabel(t) {
  if (!t.due) return '';
  const open = t.status === 'todo' || t.status === 'working';
  const late = open && t.due < today();
  const when = t.due === today() ? 'today' : new Date(`${t.due}T00:00`).toLocaleDateString([], { month: 'short', day: 'numeric' });
  return `<div class="due${late ? ' late' : ''}">${late ? 'Overdue · ' : 'Due '}${esc(when)}</div>`;
}
const fmtTokens = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));
// Estimated cost of one task at its agent's prices ($ per 1M tokens), e.g. " · ~$0.03".
function taskCost(a, usage) {
  if (!a?.priceIn && !a?.priceOut) return '';
  const c = (usage.input * Number(a.priceIn || 0) + usage.output * Number(a.priceOut || 0)) / 1e6;
  return ` · ~$${c > 0 && c < 0.01 ? '<0.01' : c.toFixed(2)}`;
}

// "1.2k tokens · ~$0.03 · took 42s" under a task; the time only once it has stopped.
function taskStats(t, a) {
  const took = t.status === 'done' || t.status === 'failed' ? duration(t.startedAt, t.finishedAt) : '';
  const tokens = t.usage && t.usage.input + t.usage.output ? `${fmtTokens(t.usage.input + t.usage.output)} tokens${taskCost(a, t.usage)}` : '';
  const line = [tokens, took && `took ${took}`].filter(Boolean).join(' · ');
  return line ? `<div class="tokens">${line}</div>` : '';
}

function card(t) {
  const a = office.agents.find((x) => x.id === t.agentId);
  const buttons = {
    todo: `<button class="btn small" data-run="${t.id}">▶ Start</button><button class="btn small" data-preview="${t.id}" title="See exactly what the agent will receive">👁</button><button class="btn small" data-edit="${t.id}" title="Edit">✎</button>`,
    working: `<span class="who">${office.waiting?.includes(t.id) ? 'Waiting for a free slot…' : 'Working on it…'}</span><button class="btn small" data-stop="${t.id}" title="Stop this task">■ Stop</button>`,
    done: `<button class="btn small" data-view="${t.id}">View result</button><button class="btn small" data-run="${t.id}">↻ Redo</button>`,
    failed: `<button class="btn small" data-run="${t.id}">↻ Retry</button>`,
  }[t.status];
  return `<div class="card">
    <div class="who">${esc(a?.emoji ?? '❔')} ${esc(a?.name ?? 'Removed agent')}${t.priority === 'high' ? ' <span class="prio high">High</span>' : t.priority === 'low' ? ' <span class="prio low">Low</span>' : ''}</div>
    <div class="title">${esc(t.title)}</div>
    ${t.tags?.length ? `<div class="tags">${t.tags.map((x) => `<button class="tag-chip" data-tag="${esc(x)}">#${esc(x)}</button>`).join('')}</div>` : ''}
    ${dueLabel(t)}${t.model ? `<div class="due">Model: ${esc(t.model)}</div>` : ''}${t.repeat ? `<div class="due">↻ Repeats ${esc(t.repeat)}${t.until ? ` until ${esc(t.until)}` : ''}</div>` : ''}${t.then && t.status !== 'done' ? `<div class="due">→ Then to ${esc(office.agents.find((a) => a.id === t.then)?.name ?? 'a removed agent')}</div>` : ''}${t.autoStart === 'true' && t.status === 'todo' ? '<div class="due">⏰ Starts on its due date</div>' : ''}
    ${taskStats(t, a)}
    ${t.error ? `<div class="err">${esc(t.error)}</div>` : ''}
    <div class="buttons">${buttons}<button class="btn small" data-dup="${t.id}" title="Make a copy to edit">⧉</button>${t.status !== 'working' ? `<button class="btn small" data-delete="${t.id}" title="Delete">✕</button>` : ''}</div>
  </div>`;
}

// Shows a finished task's result. Its address (#task=<id>) can be shared or bookmarked.
function openResult(id) {
  const task = office.tasks.find((x) => x.id === id && x.status === 'done');
  if (!task) return;
  $('#output-title').textContent = task.title;
  $('#output-count').textContent = textCount(task.output);
  const turns = task.thread?.length > 2 ? task.thread.slice(1) : [{ role: 'assistant', content: task.output }];
  $('#output-body').innerHTML = turns
    .map((m) => (m.role === 'user' ? `<div class="you">You: ${esc(m.content)}</div>` : renderMarkdown(m.content)))
    .join('<hr>');
  $('#output-body').dataset.id = task.id;
  const prev = task.previous ?? [];
  $('#output-previous').hidden = !prev.length;
  $('#output-previous').open = false;
  $('#output-previous summary').textContent = `Earlier answers (${prev.length})`;
  $('#output-previous .output').innerHTML = prev
    .map((p) => `<div class="you">${p.finishedAt ? esc(new Date(p.finishedAt).toLocaleString()) : 'Earlier'}</div>${renderMarkdown(p.output)}`)
    .join('<hr>');
  showRating(task.rating);
  $('#reply-text').value = '';
  $('#handoff-note').value = '';
  $('#handoff-agent').innerHTML = office.agents
    .filter((a) => a.id !== task.agentId)
    .map((a) => `<option value="${esc(a.id)}">${esc(a.emoji)} ${esc(a.name)} · ${esc(a.role)}</option>`)
    .join('');
  $('#output-body').dataset.raw = task.output;
  $('#output-body').dataset.title = task.title;
  if (location.hash !== `#task=${id}`) history.replaceState(null, '', `#task=${id}`);
  $('#output-dialog').showModal();
}

function openAgent(agent) {
  editingAgent = agent;
  const f = $('#agent-form');
  $('#agent-title').textContent = agent ? `${agent.name}'s desk` : 'Hire an agent';
  $('#agent-delete').hidden = !agent;
  $('#move-left').hidden = !agent;
  $('#move-right').hidden = !agent;
  $('#clone-agent').hidden = !agent;
  $('#template-row').hidden = Boolean(agent);
  $('#agent-template').innerHTML =
    '<option value="">Blank agent</option>' +
    (office.templates ?? []).map((t, i) => `<option value="${i}">${esc(t.emoji)} ${esc(t.role)}</option>`).join('');
  const values = agent ?? { emoji: '🤖', name: '', role: '', provider: 'demo', model: '', instructions: '', priceIn: '', priceOut: '', maxTokens: '', budget: '' };
  for (const k of ['emoji', 'name', 'role', 'provider', 'model', 'instructions', 'priceIn', 'priceOut', 'maxTokens', 'budget']) f.elements[k].value = values[k] ?? '';
  f.elements.offDuty.checked = values.offDuty === 'true';
  $('#agent-dialog').showModal();
}

document.addEventListener('click', async (e) => {
  const chip = e.target.closest('[data-tag]');
  if (chip) {
    // Clicking a tag searches for it.
    $('#search').value = `#${chip.dataset.tag}`;
    search = $('#search').value.toLowerCase();
    return render();
  }
  const t = e.target.closest('[data-run],[data-stop],[data-view],[data-delete],[data-dup],[data-edit],[data-preview],[data-agent],#add-agent,#new-task');
  if (!t) return;
  try {
    if (t.id === 'new-task') return openTaskForm(null);
    if (t.id === 'add-agent') return openAgent(null);
    if (t.dataset.preview) {
      const p = await api('GET', `/api/tasks/${t.dataset.preview}/prompt`);
      const e = p.estimate;
      const size = e ? ` · about ${e.tokens.toLocaleString()} tokens in${e.cost != null ? ` (≈ $${e.cost.toFixed(4)}${e.maxCost != null ? `, at most ≈ $${e.maxCost.toFixed(4)} with the answer` : ''})` : ''}` : '';
      $('#prompt-meta').textContent = `Provider: ${p.provider}${p.model ? ` · model: ${p.model}` : ' · default model'}${size}`;
      $('#prompt-system').textContent = p.system;
      $('#prompt-task').textContent = p.prompt;
      return $('#prompt-dialog').showModal();
    }
    if (t.dataset.edit) return openTaskForm(office.tasks.find((x) => x.id === t.dataset.edit));
    if (t.dataset.dup) {
      // Opens the new-task form pre-filled from this task, so it can be tweaked first.
      const src = office.tasks.find((x) => x.id === t.dataset.dup);
      const f = $('#task-form');
      f.elements.title.value = src.title;
      f.elements.details.value = src.details;
      f.elements.priority.value = src.priority || 'normal';
      f.elements.due.value = '';
      f.elements.repeat.value = '';
      f.elements.until.value = '';
      $('#task-dialog').showModal();
      f.elements.agentId.value = src.agentId;
      return;
    }
    if (t.dataset.agent) return openAgent(office.agents.find((a) => a.id === t.dataset.agent));
    if (t.dataset.run) await api('POST', `/api/tasks/${t.dataset.run}/run`);
    if (t.dataset.stop) await api('POST', `/api/tasks/${t.dataset.stop}/stop`);
    if (t.dataset.delete) {
      const gone = office.tasks.find((x) => x.id === t.dataset.delete);
      await api('DELETE', `/api/tasks/${t.dataset.delete}`);
      showUndo(gone);
    }
    if (t.dataset.view) return openResult(t.dataset.view);
    await refresh();
  } catch (err) {
    alert(err.message);
  }
});

// Ctrl+Enter / Cmd+Enter submits the open form (handy while typing in a textarea).
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey)) return;
  const form = document.querySelector('dialog[open] form');
  const ok = form?.querySelector('button[value=ok]') ?? form?.querySelector('#send-reply');
  if (!ok) return;
  e.preventDefault();
  form.requestSubmit(ok);
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.dataset?.agent) return openAgent(office.agents.find((a) => a.id === e.target.dataset.agent));
  // Single-key shortcuts, ignored while typing or when a dialog is open.
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
  if (typing || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('dialog[open]')) return;
  if (e.key === 'n') {
    e.preventDefault();
    openTaskForm(null);
  } else if (e.key === 'h') {
    e.preventDefault();
    openAgent(null);
  } else if (e.key === '/') {
    e.preventDefault();
    $('#search').focus();
  } else if (e.key === 'f') {
    e.preventDefault();
    $('#filter').focus();
  } else if (/^[1-9]$/.test(e.key) && office.agents[Number(e.key) - 1]) {
    // 1-9: show only that agent's tasks (press 0 for everyone)
    filter = office.agents[Number(e.key) - 1].id;
    render();
  } else if (e.key === '0') {
    filter = '';
    render();
  } else if (e.key === '?') {
    $('#keys').hidden = !$('#keys').hidden;
  }
});

$('#keys-toggle').addEventListener('click', () => {
  $('#keys').hidden = !$('#keys').hidden;
});

$('#task-dialog').addEventListener('close', async () => {
  const d = $('#task-dialog');
  const f = $('#task-form');
  if (d.returnValue !== 'ok') editingTask = null;
  if (d.returnValue === 'ok') {
    try {
      const fields = { title: f.elements.title.value, details: f.elements.details.value, agentId: f.elements.agentId.value, priority: f.elements.priority.value, due: f.elements.due.value, repeat: f.elements.repeat.value, until: f.elements.until.value, model: f.elements.model.value, tags: f.elements.tags.value, autoStart: f.elements.autoStart.checked, then: f.elements.then.value };
      if (editingTask) {
        await api('PATCH', `/api/tasks/${editingTask}`, fields);
        editingTask = null;
        f.reset();
        await refresh();
        return;
      }
      if (f.elements.bulk.checked) {
        if (fields.agentId === '__all__') throw new Error('Pick one agent for a list of tasks.');
        const { details, ...rest } = fields;
        await api('POST', '/api/tasks/bulk', { ...rest, items: details.split('\n'), run: f.elements.run.checked });
        f.reset();
        await refresh();
        return;
      }
      if (fields.agentId === '__all__') {
        const { agentId: _a, ...rest } = fields;
        await api('POST', '/api/tasks/broadcast', { ...rest, run: f.elements.run.checked });
        f.reset();
        await refresh();
        return;
      }
      const task = await api('POST', '/api/tasks', fields);
      if (f.elements.run.checked) await api('POST', `/api/tasks/${task.id}/run`);
      f.reset();
      await refresh();
    } catch (err) {
      alert(err.message);
    }
  }
});

$('#agent-dialog').addEventListener('close', async () => {
  const d = $('#agent-dialog');
  const f = $('#agent-form');
  const body = Object.fromEntries(['emoji', 'name', 'role', 'provider', 'model', 'instructions', 'priceIn', 'priceOut', 'maxTokens', 'budget'].map((k) => [k, f.elements[k].value]));
  body.offDuty = f.elements.offDuty.checked ? 'true' : '';
  try {
    if (d.returnValue === 'ok') await (editingAgent ? api('PATCH', `/api/agents/${editingAgent.id}`, body) : api('POST', '/api/agents', body));
    if (d.returnValue === 'delete' && confirm(`Remove ${editingAgent.name} from the office?`)) await api('DELETE', `/api/agents/${editingAgent.id}`);
    await refresh();
  } catch (err) {
    alert(err.message);
  }
});

$('#export-team').addEventListener('click', async () => {
  const data = await api('GET', '/api/export');
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  Object.assign(document.createElement('a'), { href: url, download: 'agents-office-team.json' }).click();
  URL.revokeObjectURL(url);
});

$('#import-team').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!confirm(`Replace your current agents with the ${data.agents?.length ?? 0} in this file? Tasks are kept.`)) return;
    await api('POST', '/api/import', data);
    await refresh();
  } catch (err) {
    alert(`Couldn't import: ${err.message}`);
  }
});

$('#retry-failed').addEventListener('click', async () => {
  try {
    const r = await api('POST', '/api/tasks/retry-failed', { agentId: filter });
    if (r.skipped) alert(`Retried ${r.started}. ${r.skipped} skipped because their agent is off duty.`);
    await refresh();
  } catch (err) {
    alert(err.message);
  }
});

$('#stop-all').addEventListener('click', async () => {
  if (!confirm('Stop every running task? They move to Needs attention, ready to retry.')) return;
  try {
    await api('POST', '/api/tasks/stop-all', { agentId: filter });
    await refresh();
  } catch (err) {
    alert(err.message);
  }
});

$('#start-all').addEventListener('click', async () => {
  try {
    const r = await api('POST', '/api/tasks/start-all', { agentId: filter });
    if (r.skipped) alert(`Started ${r.started}. ${r.skipped} skipped because their agent is off duty.`);
    await refresh();
  } catch (err) {
    alert(err.message);
  }
});

for (const [btn, direction] of [['#move-left', 'left'], ['#move-right', 'right']]) {
  $(btn).addEventListener('click', async () => {
    if (!editingAgent) return;
    try {
      await api('POST', `/api/agents/${editingAgent.id}/move`, { direction });
      await refresh();
    } catch (err) {
      alert(err.message);
    }
  });
}

$('#clone-agent').addEventListener('click', async () => {
  if (!editingAgent) return;
  try {
    const copy = await api('POST', `/api/agents/${editingAgent.id}/clone`);
    $('#agent-dialog').close('cancel');
    await refresh();
    openAgent(office.agents.find((a) => a.id === copy.id)); // straight into editing the copy
  } catch (err) {
    alert(err.message);
  }
});

// Cycles system → light → dark → system; remembered in this browser only.
$('#theme').addEventListener('click', () => {
  const order = ['', 'light', 'dark'];
  const next = order[(order.indexOf(document.documentElement.dataset.theme ?? '') + 1) % order.length];
  if (next) document.documentElement.dataset.theme = next;
  else delete document.documentElement.dataset.theme;
  try {
    if (next) localStorage.setItem('theme', next);
    else localStorage.removeItem('theme');
  } catch {}
  $('#theme').title = `Theme: ${next || 'system'} (click to switch)`;
});

// A short "Task deleted · Undo" bar after deleting a task.
let undoTimer;
let undoId = null;
function showUndo(task) {
  if (!task) return;
  undoId = task.id;
  $('#toast-text').textContent = `Deleted "${task.title}"`;
  $('#toast').hidden = false;
  clearTimeout(undoTimer);
  undoTimer = setTimeout(() => ($('#toast').hidden = true), 8000);
}
$('#toast-undo').addEventListener('click', async () => {
  $('#toast').hidden = true;
  if (!undoId) return;
  try {
    await api('POST', `/api/tasks/${undoId}/restore`);
    await refresh();
  } catch (err) {
    alert(err.message);
  }
});

$('#company').addEventListener('click', () => {
  const f = $('#company-form');
  for (const k of ['name', 'about', 'brief']) f.elements[k].value = office.company?.[k] ?? '';
  $('#company-dialog').showModal();
});
$('#company-dialog').addEventListener('close', async () => {
  if ($('#company-dialog').returnValue !== 'ok') return;
  const f = $('#company-form');
  try {
    await api('PUT', '/api/company', Object.fromEntries(['name', 'about', 'brief'].map((k) => [k, f.elements[k].value])));
    await refresh();
  } catch (err) {
    alert(err.message);
  }
});

// 👍 / 👎 on a result: click again to clear. Totals show on each desk.
function showRating(rating) {
  $('#rate-up').setAttribute('aria-pressed', String(rating === 'up'));
  $('#rate-down').setAttribute('aria-pressed', String(rating === 'down'));
}
for (const [btn, value] of [['#rate-up', 'up'], ['#rate-down', 'down']]) {
  $(btn).addEventListener('click', async () => {
    const id = $('#output-body').dataset.id;
    const current = office.tasks.find((t) => t.id === id)?.rating ?? '';
    const rating = current === value ? '' : value;
    try {
      await api('PATCH', `/api/tasks/${id}`, { rating });
      showRating(rating);
      await refresh();
    } catch (err) {
      alert(err.message);
    }
  });
}

$('#clear-done').addEventListener('click', async () => {
  const who = filter ? office.agents.find((a) => a.id === filter)?.name : null;
  const count = office.tasks.filter((t) => t.status === 'done' && (!filter || t.agentId === filter)).length;
  if (!count || !confirm(`Delete ${count} finished task${count === 1 ? '' : 's'}${who ? ` for ${who}` : ''}? Download anything you want to keep first.`)) return;
  try {
    await api('POST', '/api/tasks/clear-done', { agentId: filter });
    await refresh();
  } catch (err) {
    alert(err.message);
  }
});

$('#search').addEventListener('input', (e) => {
  search = e.target.value.trim().toLowerCase();
  render();
});

$('#filter').addEventListener('change', (e) => {
  filter = e.target.value;
  render();
});

$('#agent-template').addEventListener('change', (e) => {
  const t = office.templates?.[e.target.value];
  const f = $('#agent-form');
  for (const k of ['emoji', 'name', 'role', 'instructions']) f.elements[k].value = t ? t[k] : k === 'emoji' ? '🤖' : '';
});

$('#download-output').addEventListener('click', () => {
  const body = $('#output-body');
  const name = (body.dataset.title || 'result').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'result';
  const url = URL.createObjectURL(new Blob([`# ${body.dataset.title}\n\n${body.dataset.raw}\n`], { type: 'text/markdown' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: `${name}.md` });
  a.click();
  URL.revokeObjectURL(url);
});

$('#handoff-btn').addEventListener('click', async () => {
  try {
    await api('POST', `/api/tasks/${$('#output-body').dataset.id}/handoff`, { agentId: $('#handoff-agent').value, note: $('#handoff-note').value, run: true });
    $('#output-dialog').close('handoff');
    await refresh();
  } catch (err) {
    alert(err.message);
  }
});

$('#output-dialog').addEventListener('close', async () => {
  if (location.hash.startsWith('#task=')) history.replaceState(null, '', location.pathname + location.search);
  const message = $('#reply-text').value.trim();
  if ($('#output-dialog').returnValue !== 'reply' || !message) return;
  try {
    await api('POST', `/api/tasks/${$('#output-body').dataset.id}/reply`, { message });
    await refresh();
  } catch (err) {
    alert(err.message);
  }
});

$('#copy-link').addEventListener('click', () => navigator.clipboard?.writeText(location.href));
// Opens the result a #task=<id> link points to (on load and when the hash changes).
const openFromHash = () => {
  const id = location.hash.match(/^#task=([\w-]+)$/)?.[1];
  if (id && !$('#output-dialog').open) openResult(id);
};
addEventListener('hashchange', openFromHash);

// Formatted for docs and email, plain text (no ** or #) for social posts and form fields.
$('#copy-output').addEventListener('click', () => {
  const raw = $('#output-body').dataset.raw ?? '';
  const types = { 'text/html': renderMarkdown(raw), 'text/plain': plainText(raw) };
  if (!window.ClipboardItem) return navigator.clipboard?.writeText(types['text/plain']);
  navigator.clipboard?.write([new ClipboardItem(Object.fromEntries(Object.entries(types).map(([k, v]) => [k, new Blob([v], { type: k })])))]);
});

const tick = () => ($('#clock').textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
tick();
setInterval(tick, 10_000);
// Poll so finished work shows up without a reload.
setInterval(() => refresh().catch(() => {}), 2000);
refresh().then(openFromHash, (err) => ($('#desks').textContent = `Can't reach the office server: ${err.message}`));
