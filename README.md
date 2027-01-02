# Agents Office OS

**An office for your AI team.** Each agent has a desk and a job: social media,
marketing, website editing, bug fixes or customer support. Give them tasks, watch
them work, and read what they hand back.

![Agents at work in the office](docs/office.gif)

| Sales zone | Approvals |
|---|---|
| ![Sales agents working a deal](docs/sales-zone.gif) | ![Reviewing and approving agent work](docs/approvals.gif) |

- **Five agents ready to go**, each with its own instructions, and you can hire more
- **Bring any AI**: Anthropic (Claude), any OpenAI-compatible API (OpenAI, Azure OpenAI, OpenRouter, Groq, Together, a local Ollama), or the built-in demo
- **One model per agent**: put your support agent on a fast, cheap model and your bug fixer on a strong one
- **Task board**: to do, working, done and needs attention, updated live, with high-priority tasks on top and overdue tasks flagged
- **Readable results**: formatted output (headings from `#` to `######`, or a line underlined with `===`, lists (`-`, `*` or `+` bullets; indented items nest under the one above; a numbered list broken up by a paragraph keeps counting), checklists (`- [ ]` and `- [x]` show as ☐ and ☑), ~~strikethrough~~ (like a crossed-out old price), `__bold__` and `_italic_` as some models write them (an underscore inside a word, like `max_retries`, stays as it is), backslash escapes (`5 \* 3` shows as 5 * 3), quotes, dividers, code (fenced with ``` or `~~~`; a ```` ```diff ```` block, like a bug fix, shows added lines in green and removed ones in red), tables, and links, including bare addresses like `https://example.com/pricing` and ones in angle brackets like `<https://example.com/pricing>` that open in a new tab, email addresses like `help@example.com` as `mailto:` links, and images (`![chart](https://...)`) as a 🖼 link to the picture, so a content calendar or a comparison reads as a grid) you can download as Markdown or copy (it pastes with its formatting into docs and email, and as clean text without `**` or `#` into a social post or form field), export the tasks as CSV (with each task's estimated cost and tags), or download every finished result in one Markdown report (both exports hold only the agent and search the board is showing, when it's filtered)
- **Length**: each result shows how many characters and words it has, so you can tell at a glance whether a post or ad fits its limit
- **Edit**: change a waiting task's title, details, agent, priority, due date or repeat before it runs
- **Restart-safe**: tasks cut off by a restart or crash move to Needs attention instead of looking busy forever
- **Stop**: ■ Stop on a working task cancels it (it moves to Needs attention, ready to retry); **Stop all** on the Working column stops every running or queued task at once (only the shown agent's when filtered)
- **Undo**: deleted a task by mistake? Click Undo in the bar that appears
- **Duplicate**: copy any task into the new-task form to tweak and reuse it
- **Remembers your view**: the board's search and agent filter stay put when you reload
- **Tags**: label tasks (`launch`, `q4`...) and click a tag to see every task with it
- **Prompt preview**: 👁 on a waiting task shows exactly what the agent will be sent, about how many tokens that is, and (with prices set on the desk) roughly what it will cost, including the most it can cost with Max answer length
- **Knows the date**: every agent is told today's date (from the computer running the office), so "posts for this week" or a campaign for next month land on the right days
- **Per-task model**: use a stronger (or cheaper) model for one task without changing the agent
- **Text files**: 📎 in the task form (or dropping files on Details) adds text files, like a log, a ticket export or a page's HTML, to the task's details, each under its file name
- **Task lists**: tick "One task per line" and each line of Details becomes its own task (e.g. one support reply per ticket)
- **Ask everyone**: pick "📢 Everyone on duty" to give the same task to every agent and compare their answers
- **Repeating tasks**: set a task to repeat daily, on weekdays, weekly or monthly and the next one is queued when it's done; set **Until** to stop after a date (e.g. daily posts for a two-week campaign)
- **Start on the due date**: tick "Start automatically on the due date" and the task starts by itself once that day comes (checked every minute while the office is open); with a repeat, every copy does the same, so a daily digest runs hands-free
- **Links to results**: 🔗 Link in a result copies an address (`/#task=<id>`) that opens that result, to bookmark or send to a teammate
- **Earlier answers**: ↻ Redo keeps the previous result; the 5 most recent are under "Earlier answers" in the result view, so a worse redo never loses a good answer
- **Ratings**: 👍 or 👎 a result; each desk shows the totals, so you can see which agent (or model) works best
- **Tab badge**: while you're in another tab, the tab title counts tasks that finished or failed, e.g. `(2) Agents Office OS`, until you look
- **Activity feed**: the last 100 things that happened (tasks created, finished, failed, deleted, and follow-ups answered or failed)
- **Follow-ups**: reply to a finished task ("make it shorter") and the agent revises it, keeping the conversation
- **Hand-offs**: pass a result to another agent, e.g. Marketing's campaign to Social Media for posts
- **Chains**: pick "When done, hand off to" on a task and its result goes to that agent, who starts on it right away (works with repeats, so a weekly campaign can turn into posts by itself)
- **Your keys stay yours**: keys are read from your local `.env` file only, never saved in the office data or sent to the browser
- Light and dark mode (follows your system, or pick one with 🌓), works on phones, no build step, runs on Node 22+

| Light | Dark |
|---|---|
| ![Office in light mode](docs/office-light.png) | ![Office in dark mode](docs/office-dark.png) |

## Quick start

```sh
git clone https://github.com/wesomitsu/Agents-Office-OS.git
cd Agents-Office-OS
npm install
npm start
```

Open http://localhost:3000. Every agent starts on the **Demo** provider, so you
can try the office before adding any keys.

### With Docker

```sh
docker build -t agents-office .
docker run -p 3000:3000 --env-file .env -e OFFICE_PASSWORD=change-me -v office-data:/data agents-office
```

Your agents and tasks are kept in the `office-data` volume. Keys come from your
`.env` file at run time and are never baked into the image.

## Add your AI providers

```sh
cp .env.example .env
```

Fill in the providers you use, restart `npm start`, then click an agent's desk to
switch its provider and model.

| Provider | In `.env` | Default model |
|---|---|---|
| Anthropic (Claude) | `ANTHROPIC_API_KEY` | `claude-opus-5-5` |
| OpenAI | `OPENAI_API_KEY` | `gpt-5` |
| OpenRouter, Groq, Together... | `OPENAI_API_KEY` + `OPENAI_BASE_URL` | set the model on the agent |
| Azure OpenAI | `OPENAI_API_KEY` + `OPENAI_BASE_URL=https://<resource>.openai.azure.com/openai/v1` | set the model to your deployment's name |
| Ollama (local) | `OPENAI_BASE_URL=http://localhost:11434/v1` | set the model on the agent, e.g. `llama3.1` |

If `OPENAI_BASE_URL` points at a web page instead of the API (say, a chat app's
address without `/v1`), tasks fail with "didn't answer with JSON: check OPENAI_BASE_URL".
When a gateway like OpenRouter answers with an error in place of a reply (the
upstream model failed), the task fails with that error's message, and backup providers are tried.
A rejected request (a wrong key, an unknown model) shows the API's own explanation,
like "returned 401: Incorrect API key provided", rather than the raw JSON it came in.

At most 3 tasks call a model at the same time (`MAX_CONCURRENT_TASKS`, `0` for
no limit); the rest show "Waiting for a free slot" and start as soon as one
finishes.

If an OpenAI-compatible API is busy (429), times out (408), reports a conflict (409), is briefly down (5xx) or the connection drops, the request is
retried up to 3 times, waiting as long as its `Retry-After` (in seconds or as a date) or `retry-after-ms` header asks, up to 30 seconds. The Anthropic SDK has its own retries.
An answer stopped by the provider's content filter fails the task with "The model
declined this task", as an Anthropic refusal does, rather than showing a half-written answer.
An OpenAI model that refuses (and says why in its `refusal` field) fails the task the same way, with its reason.

A task that takes longer than 10 minutes fails with "Timed out" so a hung
provider can't hold a slot forever (`TASK_TIMEOUT_SECONDS`, `0` for no limit).
A timeout or ■ Stop also cancels the request to the provider, so it stops
writing (and billing) the answer, and no backup provider is tried.

Set `BACKUP_PROVIDERS` to an ordered list of your other providers, e.g.
`BACKUP_PROVIDERS=openai,anthropic`. If an agent's provider fails (down,
rate-limited, out of credit), the task is retried on each backup in turn with
that provider's default model, and the activity feed notes which one answered.
Providers without a key are skipped.

The header shows which providers are ready (●) and which still need a key (○).

## The team

| Agent | Responsible for |
|---|---|
| 📣 Sky | Social media posts, hooks and hashtags |
| 📈 Max | Marketing: campaigns, emails, landing page copy |
| 🖥️ Wren | Website editing: copy, structure, HTML/CSS changes |
| 🐞 Bolt | Bug fixes: likely cause first, then a minimal diff |
| 💬 Sage | Customer support replies |

Click a desk to rename an agent, change its emoji, job, provider, model or
instructions. Set **Max answer length** to cap how many tokens one answer can use (a simple
way to keep costs predictable). An answer that runs into the cap (or the model's own limit, or fills its context window) is marked as cut off on its card, so you can raise it or reply "continue". An answer that comes back empty (a reasoning model can spend the whole cap thinking) fails the task instead, or the follow-up, keeping the earlier answer. Add the model's input and output prices ($ per 1M tokens, from your
provider's pricing page) and the desk shows an estimate of what that agent has
spent, based on the tokens its tasks used (deleting or clearing tasks doesn't lower it); each task card shows its own estimate (and how long the task took), and the header adds these up into the office's total spend. With prices set, a **Budget** (in $) stops that agent's
tasks and follow-ups from starting once the estimate reaches it; they fail with "reached their budget"
until you raise it. Set `OFFICE_BUDGET` in `.env` (in $) to do the same for the whole office: once the
header's total reaches it, no agent starts new tasks or follow-ups until you raise it. Use ◀ ▶ in a desk's dialog to rearrange the office, and **Copy** to hire another
agent with the same setup (for example a second support agent on a cheaper model).

Tick **Off duty** on a desk to stop an agent taking new tasks (they can't be
started until you turn it off again).

Click **+ Hire an agent** to add someone new, blank or from a template: SEO,
Sales, Content Writer, Data Analyst or HR & Hiring.

Use **Export team** to save your agents (names, jobs, providers, models and
instructions; never keys) to a file, and **Import team** to load them on another
machine or share a setup.

Click the line under the title to edit the **company profile**: name, what you
do, and a brief (tone of voice, products, things to never say) that's added to
every agent's instructions. `COMPANY_NAME` and `COMPANY_ABOUT` in `.env` are only
the starting values.

Set `NOTIFY_WEBHOOK_URL` to a Slack, Discord or Google Chat incoming-webhook URL (Discord's canary and ptb addresses work too), or a Microsoft Teams Workflows webhook URL (from the "Post to a channel when a webhook request is received" workflow; the message is sent as the Adaptive Card it expects), or several separated by commas to post to each, and the
office posts a message (with a preview of the result) whenever a task finishes
or fails, and when an agent answers a follow-up (or can't). Set `OFFICE_URL` (the address you open the office at) and each
message ends with a link that opens that task's result. Set `NOTIFY_ON=failed`
to only hear about tasks that fail, when a busy office would flood the channel. An `@everyone`, `@here`, `<!channel>` or Google Chat `<users/all>` in a task or its result is posted as plain text, so an agent's draft can't ping the whole channel.

Set `COMPANY_NAME` and `COMPANY_ABOUT` in `.env` and every agent knows who they
work for.

## Keyboard shortcuts

| Key | Does |
|---|---|
| `n` | New task |
| `h` | Hire an agent |
| `f` | Jump to the board filter |
| `/` | Search tasks (title, details and results) |
| `1`–`9` | Show one agent's tasks (`0` for everyone) |
| `Ctrl`/`⌘` + `Enter` | Submit the open form (create, save, send a follow-up) |
| `?` | Show the shortcuts |

## How it works

- `src/server.js`: a small HTTP server for the page and a JSON API (answers over 1 KB are gzipped when the client accepts it and carry an `ETag`, so a refresh where nothing changed gets an empty `304`; both keep the board's refresh light on a remote office)
- `src/store.js`: agents and tasks, saved to `data/office.json` (git-ignored), with a
  daily copy in `data/backups/` (the last 7 are kept; `OFFICE_BACKUPS` changes that, `0` turns it off).
  To restore, stop the server and copy a backup over `data/office.json`. If that file is damaged
  (say, a bad hand edit), the office won't start and says which file to fix or replace, rather than starting empty.
- `src/providers.js`: calls Anthropic through the official SDK, or any OpenAI-compatible `/chat/completions` endpoint
- `src/runner.js`: builds each agent's prompt and records the result on the task
- `public/`: the office page, plain HTML, CSS and JavaScript

### API

| Method | Path | What it does |
|---|---|---|
| `GET` | `/api/health` | `{ ok: true }` for Docker and uptime monitors (no login needed) |
| `GET` | `/api/office` | Agents, tasks, provider status and estimated total `spend` (`null` until an agent has prices) |
| `POST` | `/api/tasks` | Create a task `{ title, details, agentId, priority, due, repeat, until, autoStart, then }` (`high`/`normal`/`low`, due as `YYYY-MM-DD`, repeat `daily`/`weekdays`/`weekly`/`monthly`, `until` as `YYYY-MM-DD` is the last day a repeat may be due, `autoStart: true` starts it on its due date, `then` is the agent id that gets the result when it's done, `run: true` starts it right away) |
| `GET` | `/api/tasks` | `{ tasks }`: every task, newest first, with `waiting` and `cost`; filter with `?status=done`, `?agentId=<id>`, `?priority=high`, `?tag=launch`, `?due=overdue` (waiting or working past its due date), `?due=today` or `?due=2025-06-30`, `?since=2025-06-01` and `?until=2025-06-30` (created on or between those days), and `?q=pricing` (text in the title, details, result or `#tags`, like the board's search); `?limit=10` keeps only the 10 newest matches |
| `GET` | `/api/tasks/:id` | One task: its `status` (`todo`/`working`/`done`/`failed`), `output`, `error`, `waiting` (queued for a free slot) and estimated `cost`; poll it after creating a task from a script, or add `?wait=60` to get the answer once the task stops running (up to 60 seconds) |
| `GET` | `/api/tasks/:id/output.md` | Just that task's result as a Markdown file (`400` until it has one) |
| `POST` | `/api/tasks/:id/run` | Start (or redo) a task |
| `POST` | `/api/tasks/:id/stop` | Stop a running or queued task (it fails with "Stopped") |
| `POST` | `/api/tasks/:id/handoff` | Pass a finished result to another agent `{ agentId, note, run }` |
| `POST` | `/api/tasks/:id/reply` | Send a follow-up `{ message }` on a finished task |
| `PATCH`/`DELETE` | `/api/tasks/:id` | Edit or delete a task (deleting a running task stops it first) |
| `GET` | `/api/tasks/:id/prompt` | The exact instructions and task text the agent will receive (no model call), with an `estimate` of `{ tokens, cost, maxCost }` (costs `null` without prices) |
| `POST` | `/api/tasks/:id/restore` | Undo a delete (the last 20 deleted tasks are kept) |
| `POST` | `/api/tasks/broadcast` | One task per agent `{ title, ..., agentIds?, run? }` (default: everyone on duty) |
| `POST` | `/api/tasks/bulk` | One task per item `{ title, items, agentId, ..., run? }`, each item as the details (at most 50) |
| `POST` | `/api/tasks/retry-failed` | Retry every failed task `{ agentId? }` |
| `POST` | `/api/tasks/start-all` | Start every waiting task `{ agentId? }` (off-duty agents are skipped) |
| `POST` | `/api/tasks/stop-all` | Stop every running or queued task `{ agentId? }`, returns `{ stopped }` |
| `POST` | `/api/tasks/clear-done` | Delete finished tasks `{ agentId? }` |
| `GET` | `/api/tasks.csv` | Download every task as a spreadsheet; narrow it with `?status=`, `?agentId=`, `?priority=`, `?tag=`, `?due=`, `?since=`, `?until=` and `?q=` like `/api/tasks` |
| `GET` | `/api/results.md` | Download every finished result, newest first, as one Markdown file; narrow it with `?agentId=`, `?tag=`, `?due=`, `?since=`, `?until=` and `?q=` like `/api/tasks` |
| `PUT` | `/api/company` | Save the company profile `{ name, about, brief }` |
| `GET`/`POST` | `/api/export`, `/api/import` | Save or load the team `{ agents }` |
| `POST` | `/api/agents` | Hire an agent |
| `PATCH`/`DELETE` | `/api/agents/:id` | Edit or remove an agent |

## Safety notes

- The server listens on `localhost` only by default. Anyone who can open the
  office can spend your API credit, so set `OFFICE_PASSWORD` (the browser asks
  for it, any username works) before setting `HOST=0.0.0.0` or deploying, and
  serve it over HTTPS. Ten wrong passwords from one address within 15 minutes
  lock that address out for 15 minutes. Behind a proxy every visitor shares the
  proxy's address, so put the proxy's own login or rate limit in front too.
- Without `OFFICE_PASSWORD` the office only answers at `localhost` or an IP
  address, so a website can't reach it through a domain name pointed at your
  machine (DNS rebinding). To open it by a host name, set a password.
- Changes (`POST`, `PATCH`, `PUT`, `DELETE`) sent by a browser from another
  website are refused, so a page you visit can't start tasks on your credit,
  and the office can't be shown inside another site's frame. Scripts and `curl`
  (no `Origin` header) work as before.
- Agent results are model text, so the page is served with a Content-Security-Policy
  that only runs the office's own scripts: markup slipped into a result can't run
  code or send your data elsewhere. Links in results open without telling the
  other site the office's address (`Referrer-Policy: no-referrer`).
- Agents write drafts. They don't post, send emails or change your website by
  themselves; you review the result and use it.

## Development

```sh
npm test
```

## License

MIT
