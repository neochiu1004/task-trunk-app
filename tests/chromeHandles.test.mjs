import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../src/css/main.css', import.meta.url), 'utf8');
const main = readFileSync(new URL('../src/js/main.js', import.meta.url), 'utf8');
test('v1.7.30 edge-swipe chrome, no handles, state remembered', () => {
  assert.doesNotMatch(html, /chrome-top-handle|chrome-bottom-handle/);
  assert.match(html, /chrome-gesture-hint/);
  assert.match(html, /tasktrunk\.chromeBottom/);
  assert.match(main, /bindChromeGestures/);
  assert.match(main, /topEdge/);
  assert.match(main, /bottomEdge/);
  assert.match(main, /chromeGestureHint/);
  assert.match(css, /html\.chrome-bottom-hidden #bottom-nav/);
  assert.match(css, /html\.chrome-top-hidden #tickets-top-bar/);
  assert.doesNotMatch(css, /\.chrome-handle/);
});
test('v1.7.30 background fills full screen, no blank strip', () => {
  assert.match(css, /\.ticket-view-bg-layer \{[^}]*100dvh \+ 120px/);
  assert.match(css, /html\.chrome-bottom-hidden body\{padding-bottom:0\}/);
});
