/* global module */
const ModelCatalog = (() => {
  const catalogUrl = 'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';
  const bases = {
    openai: 'https://api.openai.com/v1',
    gemini: 'https://generativelanguage.googleapis.com/v1beta/openai',
    anthropic: 'https://api.anthropic.com/v1',
    groq: 'https://api.groq.com/openai/v1',
    deepseek: 'https://api.deepseek.com/v1',
    openrouter: 'https://openrouter.ai/api/v1',
    custom: ''
  };
  const localHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
  const validId = id => typeof id === 'string' && /^~?[a-zA-Z0-9][a-zA-Z0-9._:/+-]{0,199}$/.test(id) && !id.startsWith('ft:');

  function isLocal(url) {
    try { return localHosts.has(new URL(url).hostname); } catch { return false; }
  }

  async function readJson(fetcher, url, headers) {
    const response = await fetcher(url, { headers, redirect: 'error', signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.json();
  }

  function metadataFor(index, provider, id) {
    return index[`${provider}/${id}`] || (provider === 'openai' ? index[id] : undefined);
  }

  function classify(item, metadata) {
    const architecture = item.architecture || {};
    const input = architecture.input_modalities || [];
    const output = architecture.output_modalities || [];
    const mode = metadata?.mode;
    if (mode === 'audio_transcription' || output.includes('transcription')) return 'transcription';
    if (mode === 'chat' || (input.includes('text') && output.includes('text'))) return 'chat';
    if (/whisper|transcrib/i.test(item.id)) return 'transcription';
    return 'unknown';
  }

  function extractEntries(payload, requireGenerateContent = false) {
    const raw = Array.isArray(payload?.data) ? payload.data : Array.isArray(payload?.models) ? payload.models : null;
    if (!raw) return null;
    const entries = [];
    for (const item of raw) {
      if (requireGenerateContent && Array.isArray(item?.supportedGenerationMethods) && !item.supportedGenerationMethods.includes('generateContent')) {
        continue;
      }
      const rawId = typeof item === 'string' ? item : item?.id || item?.name || '';
      const id = String(rawId).replace(/^models\//, '').trim();
      if (validId(id)) entries.push({ ...item, id, name: item?.name || item?.displayName || id });
    }
    return entries;
  }

  function requestFor(provider, base, apiKey) {
    const clean = base.href.replace(/\/+$/, '');
    const parsed = new URL(clean);
    if (provider === 'anthropic' || parsed.hostname === 'api.anthropic.com') {
      return {
        endpoint: `${clean}/models?limit=100`,
        headers: apiKey ? { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' } : {}
      };
    }
    if (provider === 'gemini' || parsed.hostname === 'generativelanguage.googleapis.com') {
      const openAiCompat = /\/openai(?:\/|$)/.test(parsed.pathname);
      return {
        endpoint: `${clean}/models`,
        headers: apiKey ? (openAiCompat ? { Authorization: `Bearer ${apiKey}` } : { 'x-goog-api-key': apiKey }) : {}
      };
    }
    return {
      endpoint: `${clean}/models`,
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {}
    };
  }

  async function loadCatalog({ provider, apiKey = '', baseUrl = '' }, fetcher = fetch) {
    if (!(provider in bases)) throw new Error('Unknown provider.');
    const customBase = (provider === 'openai' || provider === 'gemini' || provider === 'custom') && !!baseUrl;
    const targetUrl = customBase ? baseUrl : bases[provider];
    if (!targetUrl) throw new Error('Enter a base URL for this provider.');
    const base = new URL(targetUrl);
    const local = isLocal(base.href);
    if ((base.protocol !== 'https:' && !(local && base.protocol === 'http:')) || base.username || base.password) {
      throw new Error('Model endpoint must be an HTTPS URL (or local HTTP URL) without credentials.');
    }
    const { endpoint, headers } = requestFor(provider, base, apiKey);
    const providerPromise = readJson(fetcher, endpoint, headers);
    const metadataPromise = readJson(fetcher, catalogUrl, {});
    const speechPromise = provider === 'openrouter' ? readJson(fetcher, `${endpoint}?output_modalities=transcription`, headers) : Promise.resolve(null);
    const [remote, metadata, speech] = await Promise.allSettled([providerPromise, metadataPromise, speechPromise]);
    const index = metadata.status === 'fulfilled' ? metadata.value : {};
    let source = 'provider';
    const remoteEntries = remote.status === 'fulfilled'
      ? extractEntries(remote.value, Array.isArray(remote.value?.models) && !Array.isArray(remote.value?.data))
      : null;
    let entries;
    if (remoteEntries) {
      entries = remoteEntries;
    } else {
      if (customBase || local || metadata.status !== 'fulfilled' || provider === 'openrouter' || provider === 'custom') {
        throw new Error('Could not load the provider model list. Check your API key and connection.');
      }
      source = 'litellm';
      entries = Object.entries(index)
        .filter(([id, value]) => value?.litellm_provider === provider && (provider === 'openai' ? !id.includes('/') : id.startsWith(`${provider}/`)))
        .map(([id]) => ({ id: provider === 'openai' ? id : id.slice(provider.length + 1) }));
    }
    const speechEntries = provider === 'openrouter' && speech.status === 'fulfilled' ? (extractEntries(speech.value) || []) : [];
    const speechIds = new Set(speechEntries.map((item) => item.id));
    const existingIds = new Set(entries.map((item) => item.id));
    entries.push(...speechEntries.filter((item) => !existingIds.has(item.id)));
    const result = { transcription: [], chat: [], unknown: [], source, speechUnavailable: provider === 'openrouter' && speech.status !== 'fulfilled' };
    for (const entry of entries) {
      const type = speechIds.has(entry.id) ? 'transcription' : classify(entry, metadataFor(index, provider, entry.id));
      result[type].push({ id: entry.id, name: entry.name || entry.id });
    }
    for (const list of [result.transcription, result.chat, result.unknown]) list.sort((a, b) => a.id.localeCompare(b.id));
    return result;
  }
  return { loadCatalog, bases };
})();
if (typeof module !== 'undefined') module.exports = ModelCatalog;
