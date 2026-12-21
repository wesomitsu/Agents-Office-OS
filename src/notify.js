// Posts a short message to Slack, Discord or Google Chat when a task finishes.
// Set NOTIFY_WEBHOOK_URL in .env to an incoming-webhook URL to turn it on.
export function createNotifier({ env = process.env, fetch = globalThis.fetch, log = console } = {}) {
  const url = env.NOTIFY_WEBHOOK_URL?.trim();
  if (!url) return async () => {};
  // OFFICE_URL (e.g. https://office.example.com) adds a link that opens the task.
  const office = env.OFFICE_URL?.trim().replace(/\/+$/, '');
  // NOTIFY_ON=failed: only post when a task fails, for busy offices.
  const onlyFailed = env.NOTIFY_ON?.trim().toLowerCase() === 'failed';
  // Discord also hands out webhook URLs on its canary and ptb hosts, and some with a /api/v10/ style version.
  const discord = /^https:\/\/(?:(?:canary|ptb)\.)?(?:discord|discordapp)\.com\/api\/(?:v\d+\/)?webhooks\//i.test(url);

  // Google Chat incoming webhooks take { text } too, but show it as written (no &lt; escaping).
  const googleChat = /^https:\/\/chat\.googleapis\.com\//i.test(url);

  return async function notify(task, agent) {
    if (onlyFailed && task.status !== 'failed') return;
    const who = agent ? `${agent.emoji ?? ''} ${agent.name} (${agent.role})`.trim() : 'An agent';
    const head = task.status === 'failed' ? `❌ ${who} couldn't finish "${task.title}": ${task.error}` : `✅ ${who} finished "${task.title}"`;
    const preview = task.status === 'done' && task.output ? `\n\n${task.output.slice(0, 1500)}${task.output.length > 1500 ? '…' : ''}` : '';
    const link = office && task.id ? `\n\n${office}/#task=${task.id}` : '';
    const text = head + preview + link;
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // Agent output is model text: never let an "@everyone" or "<!channel>" in it ping the whole channel.
        body: JSON.stringify(discord
          ? { content: link ? (head + preview).slice(0, 1990 - link.length) + link : text.slice(0, 1990), allowed_mentions: { parse: [] } }
          : googleChat
          ? { text: text.replace(/<users\/all>/gi, '@all') }
          : { text: text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') }),
      });
      if (!res.ok) log.warn(`Notification webhook returned ${res.status}`);
    } catch (err) {
      // A broken webhook should never break the office.
      log.warn(`Notification webhook failed: ${err.message}`);
    }
  };
}
