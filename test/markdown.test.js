import { test } from 'node:test';
import assert from 'node:assert/strict';
import { plainText, renderMarkdown } from '../public/markdown.js';

test('renders headings, lists, emphasis, code and links', () => {
  const html = renderMarkdown('## Plan\n\n1. Draft **post**\n2. Use `#launch`\n\n- one\n- *two*\n\nSee [docs](https://example.com).\n\n```js\nconst a = 1 < 2;\n```');
  assert.match(html, /<h4>Plan<\/h4>/);
  assert.match(html, /<ol><li>Draft <strong>post<\/strong><\/li><li>Use <code>#launch<\/code><\/li><\/ol>/);
  assert.match(html, /<ul><li>one<\/li><li><em>two<\/em><\/li><\/ul>/);
  assert.match(html, /<a href="https:\/\/example.com" target="_blank" rel="noopener noreferrer">docs<\/a>/);
  assert.match(html, /<pre><code>const a = 1 &lt; 2;<\/code><\/pre>/);
});

test('never lets output inject HTML or script links', () => {
  const html = renderMarkdown('<img src=x onerror=alert(1)> [x](javascript:alert(1)) `<b>`');
  assert.ok(!html.includes('<img'));
  assert.ok(!html.includes('href="javascript'));
  assert.match(html, /<code>&lt;b&gt;<\/code>/);
});

test('plainText drops Markdown marks but keeps the words and links', () => {
  const md = '## Plan\n\n* Draft **post** with `#launch`\n1. *Soon*\n\nSee [docs](https://example.com).\n\n```\nkeep **this**\n```';
  assert.equal(plainText(md), 'Plan\n\n- Draft post with #launch\n1. Soon\n\nSee docs (https://example.com).\n\nkeep **this**');
});

test('renders tables with alignment, inline marks and escaped pipes', () => {
  const md = 'Plan:\n\n| Channel | Posts | Note |\n|:--|--:|:-:|\n| **X** | 3 | a \\| b |\n| LinkedIn | 1 |\n\nAfter';
  const html = renderMarkdown(md);
  assert.match(html, /<p>Plan:<\/p>\n<table><thead><tr><th style="text-align:left">Channel<\/th><th style="text-align:right">Posts<\/th><th style="text-align:center">Note<\/th><\/tr><\/thead>/);
  assert.match(html, /<tr><td style="text-align:left"><strong>X<\/strong><\/td><td style="text-align:right">3<\/td><td style="text-align:center">a \| b<\/td><\/tr>/);
  // A short row is padded to the header's width.
  assert.match(html, /<td style="text-align:left">LinkedIn<\/td><td style="text-align:right">1<\/td><td style="text-align:center"><\/td><\/tr><\/tbody><\/table>\n<p>After<\/p>/);
});

test('leaves pipes that are not a table as text', () => {
  assert.equal(renderMarkdown('a | b\nc | d'), '<p>a | b<br>c | d</p>');
  assert.equal(renderMarkdown('| a | b |\n|---|'), '<p>| a | b |<br>|---|</p>');
  assert.ok(!renderMarkdown('| <img src=x> |\n|---|').includes('<img'));
});

test('renders dividers and quotes', () => {
  const html = renderMarkdown('Intro\n\n---\n\n> Hi, my **order** is late\n> - item one\n\nReply\n* * *\nEnd');
  assert.equal(html, '<p>Intro</p>\n<hr>\n<blockquote><p>Hi, my <strong>order</strong> is late</p>\n<ul><li>item one</li></ul></blockquote>\n<p>Reply</p>\n<hr>\n<p>End</p>');
  assert.ok(!renderMarkdown('> <script>x</script>').includes('<script'));
  assert.equal(renderMarkdown('- a\n- b'), '<ul><li>a</li><li>b</li></ul>');
});

test('plainText drops quote marks', () => {
  assert.equal(plainText('> Hi there\n> **Thanks**'), 'Hi there\nThanks');
});

test('a numbered list split by text keeps counting from its first number', () => {
  const html = renderMarkdown('1. Write the post\n\nIt should be short.\n\n2. Pick a time\n3. Schedule it');
  assert.match(html, /<ol><li>Write the post<\/li><\/ol>\n<p>It should be short.<\/p>\n<ol start="2"><li>Pick a time<\/li><li>Schedule it<\/li><\/ol>/);
  assert.match(renderMarkdown('0. Zero\n1. One'), /^<ol start="0"><li>Zero/);
  assert.match(renderMarkdown('1. One'), /^<ol><li>One/);
});

test('shows checklists with boxes, in HTML and plain text', () => {
  const md = '- [ ] Book the venue\n- [x] Draft **the post**\n- Plain item';
  assert.equal(renderMarkdown(md), '<ul><li class="check">☐ Book the venue</li><li class="check done">☑ Draft <strong>the post</strong></li><li>Plain item</li></ul>');
  assert.equal(plainText(md), '☐ Book the venue\n☑ Draft the post\n- Plain item');
  assert.equal(renderMarkdown('- [link](https://example.com)'), '<ul><li><a href="https://example.com" target="_blank" rel="noopener noreferrer">link</a></li></ul>');
});

test('strikes through ~~text~~, in HTML and plain text', () => {
  assert.equal(renderMarkdown('Now ~~$49~~ $39'), '<p>Now <del>$49</del> $39</p>');
  assert.equal(plainText('Now ~~$49~~ $39'), 'Now $\u03364\u03369\u0336 $39');
  assert.equal(renderMarkdown('a ~~ b ~~ c and ~x~'), '<p>a ~~ b ~~ c and ~x~</p>');
  assert.equal(renderMarkdown('`~~a~~`'), '<p><code>~~a~~</code></p>');
});

test('nests indented list items under the item above them', () => {
  const md = '1. Launch week\n   - Email on Monday\n   - [ ] Post on X\n2. Follow-up\n\t* Survey\n\t\t1. Ask about price\n- Separate list';
  assert.equal(
    renderMarkdown(md),
    '<ol><li>Launch week<ul><li>Email on Monday</li><li class="check">☐ Post on X</li></ul></li>' +
      '<li>Follow-up<ul><li>Survey<ol><li>Ask about price</li></ol></li></ul></li></ol><ul><li>Separate list</li></ul>',
  );
  assert.equal(renderMarkdown('- a\n- b'), '<ul><li>a</li><li>b</li></ul>');
  assert.equal(renderMarkdown('  - a\n- b'), '<ul><li>a</li><li>b</li></ul>');
});

test('links bare web addresses, leaving trailing punctuation outside', () => {
  const a = (url) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`;
  assert.equal(renderMarkdown('See https://example.com/pricing.'), `<p>See ${a('https://example.com/pricing')}.</p>`);
  assert.equal(renderMarkdown('(docs: https://example.com/a_(b))'), `<p>(docs: ${a('https://example.com/a_(b)')})</p>`);
  assert.equal(renderMarkdown('https://example.com/?a=1&b=2, then'), `<p>${a('https://example.com/?a=1&amp;b=2')}, then</p>`);
  assert.equal(renderMarkdown('**Live:** https://example.com/*draft*'), `<p><strong>Live:</strong> ${a('https://example.com/*draft')}*</p>`);
});

test('does not link addresses twice, in code, or outside http(s)', () => {
  assert.equal(
    renderMarkdown('[**docs**](https://example.com)'),
    '<p><a href="https://example.com" target="_blank" rel="noopener noreferrer"><strong>docs</strong></a></p>',
  );
  assert.equal(renderMarkdown('`curl https://example.com`'), '<p><code>curl https://example.com</code></p>');
  assert.equal(renderMarkdown('javascript:alert(1) and ftp://x.com'), '<p>javascript:alert(1) and ftp://x.com</p>');
  assert.ok(!renderMarkdown('https://x.com/"onmouseover="alert(1)').includes('"onmouseover'));
});

test('reads __bold__ and _italic_, but not underscores inside words or code', () => {
  assert.equal(renderMarkdown('__Launch__ is _next week_.'), '<p><strong>Launch</strong> is <em>next week</em>.</p>');
  assert.equal(renderMarkdown('Set max_retries in config_file.yml'), '<p>Set max_retries in config_file.yml</p>');
  assert.equal(renderMarkdown('`__init__` runs _first_'), '<p><code>__init__</code> runs <em>first</em></p>');
  assert.equal(renderMarkdown('_ spaced _'), '<p>_ spaced _</p>');
  assert.equal(plainText('__Launch__ is _next week_, see `__init__` and max_retries'), 'Launch is next week, see __init__ and max_retries');
  assert.equal(plainText('https://example.com/_a_ ok'), 'https://example.com/_a_ ok');
});

test('links <https://...> addresses without their angle brackets', () => {
  const link = (u) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`;
  assert.equal(renderMarkdown('See <https://example.com/a?x=1&y=2>.'), `<p>See ${link('https://example.com/a?x=1&amp;y=2')}.</p>`);
  assert.equal(renderMarkdown('Docs: <https://example.com/a_b_>'), `<p>Docs: ${link('https://example.com/a_b_')}</p>`);
  assert.equal(renderMarkdown('`<https://example.com>`'), '<p><code>&lt;https://example.com&gt;</code></p>');
  assert.equal(renderMarkdown('<https://>'), '<p>&lt;https://&gt;</p>');
  assert.equal(plainText('See <https://example.com/a>.'), 'See https://example.com/a.');
});

test('shows backslash-escaped marks as themselves', () => {
  assert.equal(renderMarkdown('5 \\* 3 \\* 2 and \\_draft\\_'), '<p>5 * 3 * 2 and _draft_</p>');
  assert.equal(renderMarkdown('\\# not a heading, \\[not a link\\](https://example.com)'), '<p># not a heading, [not a link](<a href="https://example.com" target="_blank" rel="noopener noreferrer">https://example.com</a>)</p>');
  assert.equal(renderMarkdown('\\<b\\>'), '<p>&lt;b&gt;</p>');
  assert.equal(renderMarkdown('`a\\*b` and C:\\Users'), '<p><code>a\\*b</code> and C:\\Users</p>');
  assert.equal(plainText('5 \\* 3 and \\*\\*not bold\\*\\* in `a\\*b`'), '5 * 3 and **not bold** in a\\*b');
  assert.equal(plainText('| a \\| b |'), '| a \\| b |');
});

test('shows ![images](address) as links to the picture', () => {
  const link = (label) => `<a href="https://example.com/c.png" target="_blank" rel="noopener noreferrer">${label}</a>`;
  assert.equal(renderMarkdown('See ![Q4 *chart*](https://example.com/c.png) now'), `<p>See ${link('🖼 Q4 <em>chart</em>')} now</p>`);
  assert.equal(renderMarkdown('![](https://example.com/c.png)'), `<p>${link('🖼 image')}</p>`);
  assert.equal(renderMarkdown('[not an image](https://example.com/c.png)'), `<p>${link('not an image')}</p>`);
  assert.equal(plainText('See ![Q4 chart](https://example.com/c.png) now'), 'See Q4 chart (https://example.com/c.png) now');
  assert.equal(plainText('![](https://example.com/c.png)'), 'https://example.com/c.png');
});

test('reads ##### and ###### headings', () => {
  assert.equal(renderMarkdown('##### Fine print'), '<h6>Fine print</h6>');
  assert.equal(renderMarkdown('###### Notes'), '<h6>Notes</h6>');
  assert.equal(renderMarkdown('####### Too deep'), '<p>####### Too deep</p>');
  assert.equal(plainText('###### Notes'), 'Notes');
});

test('reads ~~~ fenced code blocks', () => {
  assert.equal(renderMarkdown('~~~html\n<b>hi</b>\n```\n~~~\nafter'), '<pre><code>&lt;b&gt;hi&lt;/b&gt;\n```</code></pre>\n<p>after</p>');
  assert.equal(plainText('~~~\n**kept**\n```\n~~~\n**bold**'), '**kept**\n```\nbold');
  assert.equal(plainText('```\n~~~\n```'), '~~~');
});

test('reads + bullets like - and *', () => {
  assert.equal(renderMarkdown('+ one\n+ [x] two\n  + three'), '<ul><li>one</li><li class="check done">☑ two<ul><li>three</li></ul></li></ul>');
  assert.equal(plainText('+ one\n+ [ ] two'), '- one\n☐ two');
  assert.equal(renderMarkdown('1 + 2 = 3'), '<p>1 + 2 = 3</p>');
});

test('links bare email addresses with mailto:', () => {
  assert.equal(renderMarkdown('Write to jo.smith+help@example.co.uk.'), '<p>Write to <a href="mailto:jo.smith+help@example.co.uk">jo.smith+help@example.co.uk</a>.</p>');
  assert.equal(renderMarkdown('**sales_team@example.com**'), '<p><strong><a href="mailto:sales_team@example.com">sales_team@example.com</a></strong></p>');
  // Not an address: a handle, a version pin, an address inside a link or code.
  assert.equal(renderMarkdown('@team and pkg@1.2'), '<p>@team and pkg@1.2</p>');
  assert.equal(renderMarkdown('https://x.com/a@b.com `a@b.com`'), '<p><a href="https://x.com/a@b.com" target="_blank" rel="noopener noreferrer">https://x.com/a@b.com</a> <code>a@b.com</code></p>');
  assert.ok(!renderMarkdown('"x@y.com"onclick=1').includes('onclick=1"'));
});

test('reads a line underlined with === as a top heading', () => {
  assert.equal(renderMarkdown('Launch **plan**\n=====\nBody'), '<h3>Launch <strong>plan</strong></h3>\n<p>Body</p>');
  // Only a single line of text above, and --- stays a divider.
  assert.equal(renderMarkdown('a\nb\n==='), '<p>a<br>b<br>===</p>');
  assert.equal(renderMarkdown('Intro\n---'), '<p>Intro</p>\n<hr>');
  assert.equal(plainText('Launch plan\n=====\nBody'), 'Launch plan\nBody');
  assert.equal(renderMarkdown('==='), '<p>===</p>');
});

test('colours added and removed lines in a diff block', () => {
  assert.equal(
    renderMarkdown('```diff\n--- a/app.js\n+++ b/app.js\n@@ -1,2 +1,2 @@\n-if (a < b)\n+if (a <= b)\n keep\n```'),
    '<pre><code>--- a/app.js\n+++ b/app.js\n<span class="diff-hunk">@@ -1,2 +1,2 @@</span>\n<span class="diff-del">-if (a &lt; b)</span>\n<span class="diff-add">+if (a &lt;= b)</span>\n keep</code></pre>',
  );
  assert.equal(renderMarkdown('~~~patch\n+x\n~~~'), '<pre><code><span class="diff-add">+x</span></code></pre>');
  // Other code keeps + and - lines plain.
  assert.equal(renderMarkdown('```\n+x\n```'), '<pre><code>+x</code></pre>');
});
