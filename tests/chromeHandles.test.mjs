import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../src/css/main.css', import.meta.url), 'utf8');
const main = readFileSync(new URL('../src/js/main.js', import.meta.url), 'utf8');
test('v1.7.36 semicircle toggles, forced defaults top-open bottom-hidden', () => {
  assert.match(html, /chrome-toggle-top/);
  assert.match(html, /chrome-toggle-bottom/);
  assert.doesNotMatch(html, /chrome-gesture-hint/);
  // Forced every launch: no stored chrome state is read or written.
  assert.match(html, /'chrome-top-open','chrome-bottom-hidden'/);
  assert.doesNotMatch(html, /tasktrunk\.chrome(Top|Bottom)/);
  assert.match(main, /bindChromeToggles/);
  assert.doesNotMatch(main, /bindChromeGestures|topEdge|bottomEdge|chromeGestureHint/);
  assert.doesNotMatch(main, /tasktrunk\.chrome(Top|Bottom)/);
  assert.match(css, /\.chrome-semicircle\{display:block;position:fixed;right:0;z-index:60;width:20px;height:40px/);
  assert.match(css, /html\.chrome-bottom-hidden #bottom-nav/);
  assert.match(css, /html\.chrome-top-hidden #tickets-top-bar/);
  // Top-bar middle tap cycles view mode; mode class restored pre-paint.
  assert.match(html, /tasktrunk\.viewMode/);
  assert.match(css, /html\.view-mode-cards \.ticket-view-bg-layer/);
  assert.match(css, /html\.view-mode-bg #tickets-grid/);
});
test('background fills full screen, no blank strip', () => {
  assert.match(css, /\.ticket-view-bg-layer \{[^}]*100dvh \+ 120px/);
  assert.match(css, /html\.chrome-bottom-hidden body\{padding-bottom:0\}/);
});
