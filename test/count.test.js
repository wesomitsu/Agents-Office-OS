import { test } from 'node:test';
import assert from 'node:assert/strict';
import { textCount } from '../public/count.js';

test('counts characters and words', () => {
  assert.equal(textCount('Launch day!\n\nTry it now.'), '24 characters · 5 words');
  assert.equal(textCount('  hi  '), '2 characters · 1 word');
});

test('counts an emoji as one character', () => {
  assert.equal(textCount('Go 👍🏽 🇫🇷'), '6 characters · 3 words');
});

test('is empty for no text', () => {
  assert.equal(textCount(''), '');
  assert.equal(textCount(undefined), '');
});
