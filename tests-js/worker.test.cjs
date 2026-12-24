const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const BrowserCore = require('../extension/browser-core.js');

test('translates transcript through the selected provider without a local server', async () => {
  const calls = [];
  const outputs = [];
  const context = { BrowserCore, URL, importScripts() {}, chrome: { runtime: { onMessage: { addListener() {} }, onConnect: { addListener() {} } } }, fetch: async (url, options) => {
    calls.push({ url, options });
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ translations: ['Olá'] }) } }] }) };
  } };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync('extension/background.js', 'utf8'), context);
  await context.processTranscript({ provider: 'groq', api_key: 'test-key', target_language: 'pt', translation_model: 'test-model', segments: [{ start: 0, text: 'Hello' }], duration: 3 }, 'transcribe', { postMessage: (message) => outputs.push(message) });
  assert.equal(calls[0].url, 'https://api.groq.com/openai/v1/chat/completions');
  assert.equal(JSON.parse(calls[0].options.body).model, 'test-model');
  assert.match(outputs.at(-1).data.vtt, /Olá/);
});

test('sends recorded browser audio to the provider and offsets timestamps', async () => {
  const outputs = [];
  const calls = [];
  const context = { BrowserCore, URL, Blob, FormData, atob, importScripts() {}, chrome: { runtime: { onMessage: { addListener() {} }, onConnect: { addListener() {} } } }, fetch: async (url, options) => {
    calls.push({ url, options });
    return { ok: true, json: async () => ({ segments: [{ start: 1, end: 3, text: ' Hello ' }] }) };
  } };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync('extension/background.js', 'utf8'), context);
  const segments = await context.transcribeAudioChunk({ provider: 'openai', api_key: 'x', transcription_model: 'whisper-1', audio: 'AQID', offset: 120 }, { postMessage: x => outputs.push(x) });
  assert.equal(calls[0].url, 'https://api.openai.com/v1/audio/transcriptions');
  assert.equal(calls[0].options.body.get('model'), 'whisper-1');
  assert.equal(segments[0].start, 121);
  assert.equal(segments[0].text, 'Hello');
});

test('chat sends the transcript and conversation history to the selected model', async () => {
  let request;
  const output = [];
  const context = { BrowserCore, URL, importScripts() {}, chrome: { runtime: { onMessage: { addListener() {} }, onConnect: { addListener() {} } } }, fetch: async (url, options) => {
    request = { url, body: JSON.parse(options.body) };
    return { ok: true, json: async () => ({ choices: [{ message: { content: 'The speaker discusses gravity.' } }] }) };
  } };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync('extension/background.js', 'utf8'), context);
  await context.chatWithTranscript({ provider: 'groq', api_key: 'key', model: 'my-model', segments: [{ start: 12, text: 'Gravity is discussed.' }], messages: [{ role: 'user', content: 'What is this about?' }, { role: 'assistant', content: 'Physics.' }, { role: 'user', content: 'Which topic?' }] }, { postMessage: x => output.push(x) });
  assert.equal(request.body.model, 'my-model');
  assert.ok(request.body.messages.some(m => m.content.includes('Gravity is discussed.')));
  assert.equal(request.body.messages.at(-1).content, 'Which topic?');
  assert.equal(output.at(-1).data.answer, 'The speaker discusses gravity.');
});

test('chat reports when a long transcript is reduced to excerpts', async () => {
  let request;
  const output = [];
  const context = { BrowserCore, URL, importScripts() {}, chrome: { runtime: { onMessage: { addListener() {} }, onConnect: { addListener() {} } } }, fetch: async (url, options) => {
    request = JSON.parse(options.body);
    return { ok: true, json: async () => ({ choices: [{ message: { content: 'An answer.' } }] }) };
  } };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync('extension/background.js', 'utf8'), context);
  const segments = Array.from({ length: 1000 }, (_, i) => ({ start: i, text: 'ordinary '.repeat(20) + (i === 900 ? 'nebula' : '') }));
  await context.chatWithTranscript({ provider: 'groq', api_key: 'key', model: 'model', segments, messages: [{ role: 'user', content: 'What about the nebula?' }] }, { postMessage: x => output.push(x) });
  assert.equal(output.at(-1).data.truncated, true);
  assert.match(request.messages[1].content, /nebula/);
  assert.ok(request.messages[1].content.length < 61000);
});

test('OpenRouter transcription uses its endpoint and JSON for non-Whisper models', async () => {
  let request;
  const context = { BrowserCore, URL, Blob, FormData, atob, importScripts() {}, chrome: { runtime: { onMessage: { addListener() {} }, onConnect: { addListener() {} } } }, fetch: async (url, options) => {
    request = { url, options };
    return { ok: true, json: async () => ({ text: 'Speech' }) };
  } };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync('extension/background.js', 'utf8'), context);
  const result = await context.transcribeAudioChunk({ provider: 'openrouter', api_key: 'test', transcription_model: 'openai/gpt-4o-transcribe', audio: 'AQID', offset: 10 });
  assert.equal(request.url, 'https://openrouter.ai/api/v1/audio/transcriptions');
  assert.equal(request.options.body.get('response_format'), 'json');
  assert.equal(result[0].start, 10);
  assert.equal(result[0].text, 'Speech');
});

test('supports Gemini, Anthropic, DeepSeek, and local custom completion endpoints', async () => {
  const seen = [];
  const context = { BrowserCore, URL, importScripts() {}, chrome: { runtime: { onMessage: { addListener() {} }, onConnect: { addListener() {} } } }, fetch: async (url, options) => {
    seen.push({ url, headers: options.headers, body: JSON.parse(options.body) });
    if (url.includes('anthropic.com')) return { ok: true, json: async () => ({ content: [{ type: 'text', text: 'From Claude' }] }) };
    return { ok: true, json: async () => ({ choices: [{ message: { content: 'From OpenAI-compat' } }] }) };
  } };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync('extension/background.js', 'utf8'), context);

  assert.equal(await context.completion({ provider: 'gemini', api_key: 'g-key' }, 'Hi', 'gemini-2.5-flash'), 'From OpenAI-compat');
  assert.equal(seen[0].url, 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
  assert.equal(seen[0].headers.Authorization, 'Bearer g-key');

  assert.equal(await context.completion({ provider: 'deepseek', api_key: 'd-key' }, 'Hi', 'deepseek-chat'), 'From OpenAI-compat');
  assert.equal(seen[1].url, 'https://api.deepseek.com/v1/chat/completions');

  assert.equal(await context.completion({ provider: 'anthropic', api_key: 'a-key' }, [{ role: 'system', content: 'Be brief' }, { role: 'user', content: 'Hi' }], 'claude-haiku-4-5'), 'From Claude');
  assert.equal(seen[2].url, 'https://api.anthropic.com/v1/messages');
  assert.equal(seen[2].headers['x-api-key'], 'a-key');
  assert.equal(seen[2].body.system, 'Be brief');

  assert.equal(await context.completion({ provider: 'custom', base_url: 'http://localhost:11434/v1', api_key: '' }, 'Hi', 'llama3.3'), 'From OpenAI-compat');
  assert.equal(seen[3].url, 'http://localhost:11434/v1/chat/completions');
  assert.equal(seen[3].headers.Authorization, undefined);
});
