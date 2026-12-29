import test from 'node:test';
import assert from 'node:assert/strict';
import { reorderIds, sortByCustomOrder, isFavorite, parseCollapsedIds, toggleCollapsedId } from '../src/js/animations.js';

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

test('isFavorite is icon-only state from pinned, independent of collapse', () => {
  assert.equal(isFavorite({ pinned: true }), true);
  assert.equal(isFavorite({ pinned: false }), false);
  assert.equal(isFavorite({}), false);
  assert.equal(isFavorite({ pinned: true, completed: true }), false);
  assert.equal(isFavorite({ pinned: true, isDeleted: true }), false);
  assert.equal(isFavorite(null), false);
});

test('collapsed ids parse/toggle round-trip, bad data safe', () => {
  assert.deepEqual([...parseCollapsedIds('["a","b",3]')], ['a', 'b']);
  assert.deepEqual([...parseCollapsedIds('oops')], []);
  assert.deepEqual([...parseCollapsedIds(null)], []);
  assert.deepEqual([...toggleCollapsedId(new Set(['a']), 'b')], ['a', 'b']);
  assert.deepEqual([...toggleCollapsedId(new Set(['a', 'b']), 'a')], ['b']);
});
