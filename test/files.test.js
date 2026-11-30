import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFile } from '../public/files.js';

test('adds a text file under its name', () => {
  assert.equal(appendFile('', 'a.log', 'ERR\n\n'), '--- a.log ---\nERR\n');
  assert.equal(appendFile('Why?\n', 'b.md', '# B'), 'Why?\n\n--- b.md ---\n# B\n');
});

test('refuses binary files', () => {
  assert.equal(appendFile('x', 'pic.png', '\u0089PNG\u0000'), null);
});
