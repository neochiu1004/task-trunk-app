import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../src/css/main.css', import.meta.url), 'utf8');
const main = readFileSync(new URL('../src/js/main.js', import.meta.url), 'utf8');
test('v1.7.31 semicircle toggles, no edge swipe, state remembered', () => {
  assert.match(html, /chrome-toggle-top/);
  assert.match(html, /chrome-toggle-bottom/);
  assert.doesNotMatch(html, /chrome-gesture-hint/);
  assert.match(html, /tasktrunk\.chromeBottom/);
  assert.match(main, /bindChromeToggles/);
  assert.doesNotMatch(main, /bindChromeGestures|topEdge|bottomEdge|chromeGestureHint/);
  assert.match(css, /\.chrome-semicircle/);
  assert.match(css, /html\.chrome-bottom-hidden #bottom-nav/);
  assert.match(css, /html\.chrome-top-hidden #tickets-top-bar/);
});
test('background fills full screen, no blank strip', () => {
  assert.match(css, /\.ticket-view-bg-layer \{[^}]*100dvh \+ 120px/);
  assert.match(css, /html\.chrome-bottom-hidden body\{padding-bottom:0\}/);
});
