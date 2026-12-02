import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pageWindow } from '../src/lib/pagination';
test('catalog pagination window stays bounded at both ends and in the middle', () => {
  assert.deepEqual(pageWindow(1, 100), [1, 2, 3, 4, 5]);
  assert.deepEqual(pageWindow(50, 100), [48, 49, 50, 51, 52]);
  assert.deepEqual(pageWindow(100, 100), [96, 97, 98, 99, 100]);
  assert.deepEqual(pageWindow(1, 2), [1, 2]);
  assert.deepEqual(pageWindow(1, 0), []);
});
