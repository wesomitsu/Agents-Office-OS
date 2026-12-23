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
