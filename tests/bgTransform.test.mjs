import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeBgTransform, getBackgroundLayerStyle } from '../src/js/utils.js';

test('normalizeBgTransform defaults and clamps', () => {
  assert.deepEqual(normalizeBgTransform({}), { bgFit: 'cover', bgScale: 100, bgPosX: 50, bgPosY: 50 });
  assert.deepEqual(
    normalizeBgTransform({ bgFit: 'contain', bgScale: 300, bgPosX: -5, bgPosY: 150 }),
    { bgFit: 'contain', bgScale: 200, bgPosX: 0, bgPosY: 100 },
  );
  assert.equal(normalizeBgTransform({ bgFit: 'bogus' }).bgFit, 'cover');
});

test('getBackgroundLayerStyle cover/contain/zoom', () => {
  assert.deepEqual(getBackgroundLayerStyle({}), { size: 'cover', position: '50% 50%' });
  assert.deepEqual(
    getBackgroundLayerStyle({ bgFit: 'contain' }),
    { size: 'contain', position: '50% 50%' },
  );
  assert.deepEqual(
    getBackgroundLayerStyle({ bgFit: 'contain', bgScale: 80, bgPosX: 50, bgPosY: 20 }),
    { size: '80% auto', position: '50% 20%' },
  );
  assert.deepEqual(
    getBackgroundLayerStyle({ bgFit: 'cover', bgScale: 150, bgPosX: 30, bgPosY: 70 }),
    { size: '150% auto', position: '30% 70%' },
  );
});
