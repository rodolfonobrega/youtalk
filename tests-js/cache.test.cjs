const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('subtitle and summary caches follow the selected model and language', async () => {
  const values = { targetLanguage: 'pt', provider: 'groq', translationModel: 'model-a', summarizationModel: 'summary-a' };
  const storage = { async get(keys) { if (typeof keys === 'string') return { [keys]: values[keys] }; return Object.fromEntries(keys.map(k => [k, values[k]])); }, async set(data) { Object.assign(values, data); }, async remove(key) { delete values[key]; } };
  const source = fs.readFileSync('extension/content.js', 'utf8');
  const functions = source.slice(source.indexOf('async function getCachedSubtitles('), source.indexOf('async function clearExpiredCache('));
  const context = { chrome: { storage: { local: storage } }, isExtensionContextInvalid: () => false, console, Date, CACHE_PREFIX: 'yt_subtitles_cache_', CACHE_EXPIRY_DAYS: 7 };
  vm.createContext(context);
  vm.runInContext(functions, context);
  await context.setCachedSubtitles('video', 'WEBVTT');
  assert.equal(await context.getCachedSubtitles('video'), 'WEBVTT');
  await context.setCachedSummary('video', 'pt', { summary: 'Hello', key_moments: [] });
  assert.equal((await context.getCachedSummary('video', 'pt')).summary, 'Hello');
  values.translationModel = 'model-b';
  values.summarizationModel = 'summary-b';
  assert.equal(await context.getCachedSubtitles('video'), null);
  assert.equal(await context.getCachedSummary('video', 'pt'), null);
});
