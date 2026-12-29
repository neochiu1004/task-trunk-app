import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('favorite wording replaces pin wording in live UI sources', () => {
  for (const f of ['src/js/pages/ticketsPage.js', 'src/js/pages/addPage.js', 'src/js/main.js']) {
    const src = read(f);
    assert.ok(!src.includes('置頂'), `${f} still has 置頂`);
    assert.ok(!src.includes('fa-thumbtack'), `${f} still has thumbtack`);
    assert.ok(src.includes('最愛'), `${f} missing 最愛`);
  }
  const tickets = read('src/js/pages/ticketsPage.js');
  assert.ok(tickets.includes('ticket-favorite-btn--active'));
  assert.ok(!tickets.includes('ticket-favorite-center'), 'favorite must not replace whole card');
  assert.ok(tickets.includes('toggle-collapse'), 'card collapse (UI 01) present');
  assert.ok(tickets.includes("'fa-solid' : 'fa-regular'} fa-heart"));
  assert.ok(tickets.includes('批次最愛'));
});

test('settings sliders roll values and bg preview replicates real layer geometry', () => {
  const settings = read('src/js/pages/settingsPage.js');
  assert.ok(settings.includes('getBgPreviewGeometry'));
  assert.ok(settings.includes('max-width:220px'));
  assert.ok(!settings.includes('height:180px'));
  // 14 slider labels wired through rollSliderValue (+1 definition)
  assert.ok((settings.match(/rollSliderValue\(/g) || []).length >= 15);
});
