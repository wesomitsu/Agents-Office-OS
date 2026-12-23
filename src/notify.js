// Posts a short message to Slack, Discord, Google Chat or Microsoft Teams when a task finishes.
// Set NOTIFY_WEBHOOK_URL in .env to an incoming-webhook URL to turn it on, or to
// several separated by commas or spaces to post to each (say, Slack and Discord).
export function createNotifier({ env = process.env, fetch = globalThis.fetch, log = console } = {}) {
  const urls = [...new Set((env.NOTIFY_WEBHOOK_URL ?? '').split(/[\s,]+/).filter(Boolean))];
  if (!urls.length) return async () => {};
  // OFFICE_URL (e.g. https://office.example.com) adds a link that opens the task.
  const office = env.OFFICE_URL?.trim().replace(/\/+$/, '');
  // NOTIFY_ON=failed: only post when a task fails, for busy offices.
  const onlyFailed = env.NOTIFY_ON?.trim().toLowerCase() === 'failed';
  // Discord also hands out webhook URLs on its canary and ptb hosts, and some with a /api/v10/ style version.
  const isDiscord = (url) => /^https:\/\/(?:(?:canary|ptb)\.)?(?:discord|discordapp)\.com\/api\/(?:v\d+\/)?webhooks\//i.test(url);

  // Google Chat incoming webhooks take { text } too, but show it as written (no &lt; escaping).
  const isGoogleChat = (url) => /^https:\/\/chat\.googleapis\.com\//i.test(url);

  // Microsoft Teams Workflows webhooks (Power Automate's "when a Teams webhook request is
  // received") only accept an Adaptive Card; plain { text } is rejected.
  const isTeamsWorkflow = (url) =>
    /^https:\/\/[^/]+\.logic\.azure\.com(?::443)?\/workflows\//i.test(url) || /^https:\/\/[^/]+\.api\.powerplatform\.com(?::443)?\/powerautomate\//i.test(url);

  return async function notify(task, agent) {
    if (onlyFailed && task.status !== 'failed') return;
    const who = agent ? `${agent.emoji ?? ''} ${agent.name} (${agent.role})`.trim() : 'An agent';
    const head = task.status === 'failed' ? `❌ ${who} couldn't finish "${task.title}": ${task.error}` : `✅ ${who} finished "${task.title}"`;
    const preview = task.status === 'done' && task.output ? `\n\n${task.output.slice(0, 1500)}${task.output.length > 1500 ? '…' : ''}` : '';
    const link = office && task.id ? `\n\n${office}/#task=${task.id}` : '';
    // Each webhook is posted to on its own, so one that's down doesn't stop the others.
    await Promise.all(urls.map((url) => post(url, head, preview, link)));
  };

  async function post(url, head, preview, link) {
    const text = head + preview + link;
    const discord = isDiscord(url);
    const googleChat = isGoogleChat(url);
    const teams = isTeamsWorkflow(url);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // Agent output is model text: never let an "@everyone" or "<!channel>" in it ping the whole channel.
        body: JSON.stringify(discord
          ? { content: link ? (head + preview).slice(0, 1990 - link.length) + link : text.slice(0, 1990), allowed_mentions: { parse: [] } }
          : teams
          ? { type: 'message', attachments: [{ contentType: 'application/vnd.microsoft.card.adaptive', content: {
              type: 'AdaptiveCard', $schema: 'http://adaptivecards.io/schemas/adaptive-card.json', version: '1.4',
              // A card's text only mentions someone through an explicit msteams entity, so model text can't ping anyone.
              body: [{ type: 'TextBlock', text, wrap: true }],
            } }] }
          : googleChat
          ? { text: text.replace(/<users\/all>/gi, '@all') }
          : { text: text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') }),
      });
      if (!res.ok) log.warn(`Notification webhook returned ${res.status}`);
    } catch (err) {
      // A broken webhook should never break the office.
      log.warn(`Notification webhook failed: ${err.message}`);
    }
  }
}
