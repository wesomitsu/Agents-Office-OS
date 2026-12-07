import { test } from 'node:test';
import assert from 'node:assert/strict';
import { duration } from '../public/duration.js';

test('formats how long a task ran', () => {
  const at = (s) => new Date(Date.UTC(2026, 0, 1) + s * 1000).toISOString();
  assert.equal(duration(at(0), at(42.4)), '42s');
  assert.equal(duration(at(0), at(185)), '3m 05s');
  assert.equal(duration(at(0), at(3 * 3600 + 7 * 60)), '3h 07m');
});

test('is empty without both times', () => {
  assert.equal(duration('', '2026-01-01T00:00:00Z'), '');
  assert.equal(duration('2026-01-01T00:00:00Z', ''), '');
  assert.equal(duration(undefined, undefined), '');
});
