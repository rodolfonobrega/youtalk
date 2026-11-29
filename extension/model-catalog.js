/* global module */
const ModelCatalog = (() => {
  const catalogUrl = 'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';
  const bases = { openai: 'https://api.openai.com/v1', groq: 'https://api.groq.com/openai/v1', openrouter: 'https://openrouter.ai/api/v1' };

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

  async function loadCatalog({ provider, apiKey = '', baseUrl = '' }, fetcher = fetch) {
    if (!bases[provider]) throw new Error('Unknown provider.');
    const customBase = provider === 'openai' && !!baseUrl;
    const base = new URL(customBase ? baseUrl : bases[provider]);
    if (base.protocol !== 'https:' || base.username || base.password) throw new Error('Model endpoint must be an HTTPS URL without credentials.');
    const endpoint = `${base.href.replace(/\/+$/, '')}/models`;
    const providerPromise = readJson(fetcher, endpoint, apiKey ? { Authorization: `Bearer ${apiKey}` } : {});
    const metadataPromise = readJson(fetcher, catalogUrl, {});
    const speechPromise = provider === 'openrouter' ? readJson(fetcher, `${endpoint}?output_modalities=transcription`, apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) : Promise.resolve(null);
    const [remote, metadata, speech] = await Promise.allSettled([providerPromise, metadataPromise, speechPromise]);
    const index = metadata.status === 'fulfilled' ? metadata.value : {};
    let source = 'provider';
    let entries;
    if (remote.status === 'fulfilled' && Array.isArray(remote.value?.data)) {
      entries = remote.value.data.filter((item) => typeof item.id === 'string' && item.id);
    } else {
      if (customBase || metadata.status !== 'fulfilled' || provider === 'openrouter') throw new Error('Could not load the provider model list. Check your API key and connection.');
      source = 'litellm';
      entries = Object.entries(index).filter(([id, value]) => value?.litellm_provider === provider && (provider === 'openai' ? !id.includes('/') : id.startsWith(`${provider}/`))).map(([id]) => ({ id: provider === 'openai' ? id : id.slice(provider.length + 1) }));
    }
    const speechEntries = provider === 'openrouter' && speech.status === 'fulfilled' && Array.isArray(speech.value?.data) ? speech.value.data.filter((item) => typeof item.id === 'string') : [];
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
  return { loadCatalog };
})();
if (typeof module !== 'undefined') module.exports = ModelCatalog;
