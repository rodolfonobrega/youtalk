const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../extension/browser-core.js');

test('builds VTT cues from YouTube transcript timestamps', () => {
  const vtt = core.toVtt([{ start: 0, text: 'Olá' }, { start: 8, text: 'Mundo' }], 12);
  assert.match(vtt, /00:00:00\.000 --> 00:00:08\.000\nOlá/);
  assert.match(vtt, /00:00:08\.000 --> 00:00:12\.000\nMundo/);
});

test('rejects invalid AI translations instead of silently losing transcript', () => {
  assert.throws(() => core.parseTranslations('{"translations":["a"]}', 2), /translation/i);
});
