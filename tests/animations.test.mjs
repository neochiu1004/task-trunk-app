import test from 'node:test';
import assert from 'node:assert/strict';
import { reorderIds, sortByCustomOrder, isFavoriteCollapsed } from '../src/js/animations.js';

test('reorderIds moves item and clamps target', () => {
  assert.deepEqual(reorderIds(['a','b','c','d'], 0, 2), ['b','c','a','d']);
  assert.deepEqual(reorderIds(['a','b','c'], 2, 99), ['a','b','c']);
  assert.deepEqual(reorderIds(['a','b','c'], -1, 1), ['a','b','c']);
});

test('sortByCustomOrder follows saved order, new tickets last by newest', () => {
  const tickets = [
    { id: 'x', createdAt: 1 }, { id: 'y', createdAt: 3 },
    { id: 'z', createdAt: 2 }, { id: 'n', createdAt: 9 },
  ];
  assert.deepEqual(sortByCustomOrder(tickets, ['z','x']).map(t => t.id), ['z','x','n','y']);
  assert.deepEqual(sortByCustomOrder(tickets, []).map(t => t.id), ['n','y','z','x']);
});

test('isFavoriteCollapsed derives collapsed big-heart state from pinned only', () => {
  assert.equal(isFavoriteCollapsed({ pinned: true }), true);
  assert.equal(isFavoriteCollapsed({ pinned: false }), false);
  assert.equal(isFavoriteCollapsed({}), false);
  assert.equal(isFavoriteCollapsed({ pinned: true, completed: true }), false);
  assert.equal(isFavoriteCollapsed({ pinned: true, isDeleted: true }), false);
  assert.equal(isFavoriteCollapsed(null), false);
});
