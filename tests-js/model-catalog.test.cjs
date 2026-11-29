const test = require('node:test');
const assert = require('node:assert/strict');
const { loadCatalog } = require('../extension/model-catalog.js');

test('classifies only models returned by the provider using LiteLLM metadata', async () => {
  const calls = [];
  const fetcher = async (url, options) => {
    calls.push({ url, options });
    if (url.includes('raw.githubusercontent.com')) return { ok: true, json: async () => ({ 'groq/whisper-large': { mode: 'audio_transcription', litellm_provider: 'groq' }, 'groq/llama': { mode: 'chat', litellm_provider: 'groq' }, 'groq/removed': { mode: 'chat', litellm_provider: 'groq' } }) };
    return { ok: true, json: async () => ({ data: [{ id: 'whisper-large' }, { id: 'llama' }] }) };
  };
  const result = await loadCatalog({ provider: 'groq', apiKey: 'secret' }, fetcher);
  assert.deepEqual(result.transcription.map(x => x.id), ['whisper-large']);
  assert.deepEqual(result.chat.map(x => x.id), ['llama']);
  assert.equal(calls[0].options.headers.Authorization, 'Bearer secret');
  assert.equal(calls[1].options.headers.Authorization, undefined);
  assert.equal(result.source, 'provider');
});

test('uses unverified LiteLLM catalogue when provider is unavailable', async () => {
  const fetcher = async url => url.includes('raw.githubusercontent.com') ? { ok: true, json: async () => ({ 'groq/llama': { mode: 'chat', litellm_provider: 'groq' } }) } : { ok: false, status: 503 };
  const result = await loadCatalog({ provider: 'groq', apiKey: 'secret' }, fetcher);
  assert.equal(result.source, 'litellm');
  assert.equal(result.chat[0].id, 'llama');
});

test('keeps OpenRouter model ids and filters by advertised modalities', async () => {
  const calls = [];
  const fetcher = async url => { calls.push(url); return url.includes('raw.githubusercontent.com') ? { ok: true, json: async () => ({}) } : { ok: true, json: async () => ({ data: url.includes('output_modalities=transcription') ? [{ id: 'acme/stt' }] : [{ id: 'acme/text', architecture: { input_modalities: ['text'], output_modalities: ['text'] } }] }) }; };
  const result = await loadCatalog({ provider: 'openrouter' }, fetcher);
  assert.equal(result.chat[0].id, 'acme/text');
  assert.equal(result.transcription[0].id, 'acme/stt');
  assert.ok(calls.some(url => url.includes('output_modalities=transcription')));
});
