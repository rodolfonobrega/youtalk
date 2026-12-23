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

test('supports Gemini, Anthropic, DeepSeek, local servers, and OpenRouter ~ aliases', async () => {
  const gemini = await loadCatalog({ provider: 'gemini', apiKey: 'g-key' }, async (url, opts) => {
    if (url.includes('raw.githubusercontent.com')) return { ok: true, json: async () => ({}) };
    assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/openai/models');
    assert.equal(opts.headers.Authorization, 'Bearer g-key');
    return { ok: true, json: async () => ({ data: [{ id: 'models/gemini-2.5-flash' }] }) };
  });
  assert.equal(gemini.unknown[0].id, 'gemini-2.5-flash');

  const anthropic = await loadCatalog({ provider: 'anthropic', apiKey: 'a-key' }, async (url, opts) => {
    if (url.includes('raw.githubusercontent.com')) return { ok: true, json: async () => ({}) };
    assert.equal(url, 'https://api.anthropic.com/v1/models?limit=100');
    assert.equal(opts.headers['x-api-key'], 'a-key');
    assert.equal(opts.headers['anthropic-dangerous-direct-browser-access'], 'true');
    return { ok: true, json: async () => ({ data: [{ id: 'claude-haiku-4-5' }] }) };
  });
  assert.equal(anthropic.unknown[0].id, 'claude-haiku-4-5');

  const local = await loadCatalog({ provider: 'custom', baseUrl: 'http://localhost:11434/v1' }, async (url, opts) => {
    if (url.includes('raw.githubusercontent.com')) return { ok: true, json: async () => ({}) };
    assert.equal(url, 'http://localhost:11434/v1/models');
    assert.equal(opts.headers.Authorization, undefined);
    return { ok: true, json: async () => ({ data: [{ id: 'llama3.3' }] }) };
  });
  assert.equal(local.unknown[0].id, 'llama3.3');

  const orAliases = await loadCatalog({ provider: 'openrouter' }, async url => {
    if (url.includes('raw.githubusercontent.com')) return { ok: true, json: async () => ({}) };
    if (url.includes('transcription')) return { ok: true, json: async () => ({ data: [] }) };
    return { ok: true, json: async () => ({ data: [{ id: '~typesafe/jev-latest', architecture: { input_modalities: ['text'], output_modalities: ['text'] } }] }) };
  });
  assert.equal(orAliases.chat[0].id, '~typesafe/jev-latest');
});
