import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../src/css/main.css', import.meta.url), 'utf8');
const main = readFileSync(new URL('../src/js/main.js', import.meta.url), 'utf8');
test('chrome handles exist, default hidden, state remembered', () => {
  assert.match(html, /id="chrome-top-handle"/);
  assert.match(html, /id="chrome-bottom-handle"/);
  assert.match(html, /chrome-top-hidden/);
  assert.match(html, /tasktrunk\.chromeBottom/);
  assert.match(css, /html\.chrome-bottom-hidden #bottom-nav/);
  assert.match(css, /html\.chrome-top-hidden #tickets-top-bar/);
  assert.match(main, /bindChromeHandles/);
  assert.match(main, /localStorage\.setItem\(key/);
});
test('v1.7.29 bottom handle right-side, no blank strip when hidden', () => {
  assert.match(css, /\.chrome-handle--bottom\{left:auto;right:12px/);
  assert.match(css, /html\.chrome-bottom-hidden body\{padding-bottom:0\}/);
});
