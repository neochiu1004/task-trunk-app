import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeBgTransform, getBackgroundLayerStyle, getBgPreviewGeometry } from '../src/js/utils.js';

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

test('getBgPreviewGeometry replicates real layer aspect incl overscan', () => {
  // phone 390x844, preview 220 wide: layer aspect must equal real
  // layer (390 x 964), visible preview aspect equals screen (390x844)
  const g = getBgPreviewGeometry({ viewportW: 390, viewportH: 844, previewW: 220 });
  assert.ok(Math.abs(g.previewH - 844 * 220 / 390) < 1e-9);
  assert.ok(Math.abs(g.layerH - 964 * 220 / 390) < 1e-9);
  assert.ok(Math.abs(g.layerTop - (-60 * 220 / 390)) < 1e-9);
  // image vertical fraction identical in preview layer and real layer
  const imgH = (boxW) => 1.15 * boxW * 1.5; // 115% width, ratio 1.5
  assert.ok(Math.abs(imgH(220) / g.layerH - imgH(390) / 964) < 1e-9);
  const s = getBgPreviewGeometry({ viewportW: 390, viewportH: 844, previewW: 220, safeTop: 47, safeBottom: 34 });
  assert.ok(Math.abs(s.layerH - (844 + 120 + 81) * 220 / 390) < 1e-9);
  assert.ok(Math.abs(s.layerTop - (-107 * 220 / 390)) < 1e-9);
});
