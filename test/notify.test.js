import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createNotifier } from '../src/notify.js';

const agent = { name: 'Sky', role: 'Social Media', emoji: '📣' };
const capture = () => {
  const calls = [];
  return { calls, fetch: async (url, init) => (calls.push({ url, body: JSON.parse(init.body) }), { ok: true }) };
};

test('does nothing without a webhook URL', async () => {
  const { calls, fetch } = capture();
  await createNotifier({ env: {}, fetch })({ status: 'done', title: 't', output: 'x' }, agent);
  assert.equal(calls.length, 0);
});

test('sends Slack-style text with a preview', async () => {
  const { calls, fetch } = capture();
  await createNotifier({ env: { NOTIFY_WEBHOOK_URL: 'https://hooks.slack.com/services/T/B/X' }, fetch })(
    { status: 'done', title: 'Launch post', output: 'Hello world' },
    agent,
  );
  assert.equal(calls[0].body.text, '✅ 📣 Sky (Social Media) finished "Launch post"\n\nHello world');
});

test('uses Discord content and reports failures', async () => {
  const { calls, fetch } = capture();
  await createNotifier({ env: { NOTIFY_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/abc' }, fetch })(
    { status: 'failed', title: 'Fix bug', error: 'rate limited' },
    agent,
  );
  assert.equal(calls[0].body.content, '❌ 📣 Sky (Social Media) couldn\'t finish "Fix bug": rate limited');
});

test('NOTIFY_ON=failed only posts failures', async () => {
  const { calls, fetch } = capture();
  const notify = createNotifier({ env: { NOTIFY_WEBHOOK_URL: 'https://hooks.slack.com/x', NOTIFY_ON: 'failed' }, fetch });
  await notify({ status: 'done', title: 'Launch post', output: 'Hello' }, agent);
  await notify({ status: 'failed', title: 'Fix bug', error: 'rate limited' }, agent);
  assert.deepEqual(calls.map((c) => c.body.text), ['❌ 📣 Sky (Social Media) couldn\'t finish "Fix bug": rate limited']);
});

test('a failing webhook never throws', async () => {
  const warnings = [];
  const notify = createNotifier({
    env: { NOTIFY_WEBHOOK_URL: 'https://hooks.slack.com/x' },
    fetch: async () => { throw new Error('offline'); },
    log: { warn: (m) => warnings.push(m) },
  });
  await notify({ status: 'done', title: 't', output: '' }, agent);
  assert.match(warnings[0], /offline/);
});

test('links to the task when OFFICE_URL is set', async () => {
  const { calls, fetch } = capture();
  const env = { NOTIFY_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/abc', OFFICE_URL: 'https://office.example.com/' };
  await createNotifier({ env, fetch })({ id: 'abc-1', status: 'done', title: 'Post', output: 'x'.repeat(3000) }, agent);
  const text = calls[0].body.content;
  assert.ok(text.length <= 1990);
  assert.ok(text.endsWith('\n\nhttps://office.example.com/#task=abc-1'));
});

test('task text cannot ping a whole channel', async () => {
  const task = { status: 'done', title: 'Post <!channel>', output: '@everyone a & b <!here>' };
  const slack = capture();
  await createNotifier({ env: { NOTIFY_WEBHOOK_URL: 'https://hooks.slack.com/x' }, fetch: slack.fetch })(task, agent);
  assert.equal(slack.calls[0].body.text, '✅ 📣 Sky (Social Media) finished "Post &lt;!channel&gt;"\n\n@everyone a &amp; b &lt;!here&gt;');
  const discord = capture();
  await createNotifier({ env: { NOTIFY_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/abc' }, fetch: discord.fetch })(task, agent);
  assert.deepEqual(discord.calls[0].body.allowed_mentions, { parse: [] });
});

test('recognises Discord webhooks on canary and ptb hosts and versioned paths', async () => {
  for (const url of [
    'https://canary.discord.com/api/webhooks/1/abc',
    'https://ptb.discord.com/api/webhooks/1/abc',
    'https://discordapp.com/api/webhooks/1/abc',
    'https://discord.com/api/v10/webhooks/1/abc',
  ]) {
    const { calls, fetch } = capture();
    await createNotifier({ env: { NOTIFY_WEBHOOK_URL: url }, fetch })({ status: 'done', title: 'Post', output: 'Hi' }, agent);
    assert.equal(calls[0].body.content, '✅ 📣 Sky (Social Media) finished "Post"\n\nHi', url);
    assert.equal(calls[0].body.text, undefined);
  }
  const { calls, fetch } = capture();
  await createNotifier({ env: { NOTIFY_WEBHOOK_URL: 'https://discord.com.example.org/api/webhooks/1/abc' }, fetch })({ status: 'done', title: 'Post', output: 'Hi' }, agent);
  assert.equal(calls[0].body.content, undefined);
});

test('sends Google Chat text as written, without pinging the whole space', async () => {
  const { calls, fetch } = capture();
  await createNotifier({ env: { NOTIFY_WEBHOOK_URL: 'https://chat.googleapis.com/v1/spaces/AAA/messages?key=k&token=t' }, fetch })(
    { status: 'done', title: 'Q&A', output: 'Use <b> & ask <users/all>' },
    agent,
  );
  assert.equal(calls[0].body.text, '✅ 📣 Sky (Social Media) finished "Q&A"\n\nUse <b> & ask @all');
});

test('posts to every webhook in a comma-separated list, each in its own format', async () => {
  const calls = [];
  const warnings = [];
  const fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    if (url.includes('slack')) throw new Error('connection refused');
    return { ok: true };
  };
  const env = { NOTIFY_WEBHOOK_URL: 'https://hooks.slack.com/services/T/B/X, https://discord.com/api/webhooks/1/abc,https://hooks.slack.com/services/T/B/X' };
  await createNotifier({ env, fetch, log: { warn: (m) => warnings.push(m) } })({ status: 'done', title: 'Launch post', output: 'a < b' }, agent);
  assert.deepEqual(calls.map((c) => c.url), ['https://hooks.slack.com/services/T/B/X', 'https://discord.com/api/webhooks/1/abc']);
  assert.equal(calls[0].body.text, '✅ 📣 Sky (Social Media) finished "Launch post"\n\na &lt; b');
  assert.equal(calls[1].body.content, '✅ 📣 Sky (Social Media) finished "Launch post"\n\na < b');
  // The Slack hook failing is logged and doesn't stop the Discord post.
  assert.deepEqual(warnings, ['Notification webhook failed: connection refused']);
});

test('sends Microsoft Teams Workflows webhooks an Adaptive Card', async () => {
  const { calls, fetch } = capture();
  const urls = [
    'https://prod-12.westus.logic.azure.com:443/workflows/abc/triggers/manual/paths/invoke?api-version=2016-06-01&sig=x',
    'https://default1.environment.api.powerplatform.com/powerautomate/automations/direct/workflows/abc/triggers/manual/paths/invoke',
  ];
  await createNotifier({ env: { NOTIFY_WEBHOOK_URL: urls.join(','), OFFICE_URL: 'https://office.example.com' }, fetch })(
    { id: 't1', status: 'done', title: 'Launch post', output: 'Hello <team> & @everyone' },
    agent,
  );
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.equal(call.body.type, 'message');
    const [attachment] = call.body.attachments;
    assert.equal(attachment.contentType, 'application/vnd.microsoft.card.adaptive');
    assert.equal(attachment.content.type, 'AdaptiveCard');
    assert.deepEqual(attachment.content.body, [{ type: 'TextBlock', wrap: true,
      text: '✅ 📣 Sky (Social Media) finished "Launch post"\n\nHello <team> & @everyone\n\nhttps://office.example.com/#task=t1' }]);
  }
});

test('keeps Slack-style text for other Azure addresses', async () => {
  const { calls, fetch } = capture();
  await createNotifier({ env: { NOTIFY_WEBHOOK_URL: 'https://example.logic.azure.com.evil.test/workflows/x' }, fetch })({ status: 'failed', title: 't', error: 'e' }, agent);
  assert.equal(calls[0].body.attachments, undefined);
  assert.equal(typeof calls[0].body.text, 'string');
});
