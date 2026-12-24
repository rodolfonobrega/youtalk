/* global ModelCatalog */
document.addEventListener('DOMContentLoaded', () => {
  const byId = (id) => document.getElementById(id);
  const provider = byId('provider');
  const selects = ['transcriptionModel', 'translationModel', 'summarizationModel'];
  const customs = ['customTranscriptionModel', 'customTranslationModel', 'customSummarizationModel'];
  const keys = {
    openai: 'openaiApiKey',
    gemini: 'geminiApiKey',
    anthropic: 'anthropicApiKey',
    groq: 'groqApiKey',
    deepseek: 'deepseekApiKey',
    openrouter: 'openrouterApiKey',
    custom: 'customApiKey',
  };
  const keyValues = Object.values(keys);
  const baseUrlProviders = new Set(['openai', 'gemini', 'custom']);
  const MODEL_CACHE_TTL_MS = 60 * 60 * 1000;
  let requestId = 0;
  let initialized = false;

  async function readModelCache(cacheKey) {
    try {
      const store = await chrome.storage.local.get('modelCatalogCache');
      const entry = store?.modelCatalogCache?.[cacheKey];
      if (entry && Date.now() - entry.fetchedAt < MODEL_CACHE_TTL_MS && entry.data) {
        return entry.data;
      }
    } catch { /* ignore cache read error */ }
    return null;
  }

  async function writeModelCache(cacheKey, data) {
    try {
      const store = await chrome.storage.local.get('modelCatalogCache');
      const cache = { ...(store?.modelCatalogCache || {}), [cacheKey]: { fetchedAt: Date.now(), data } };
      await chrome.storage.local.set({ modelCatalogCache: cache });
    } catch { /* ignore cache write error */ }
  }

  function isLocalUrl(url) {
    try {
      const host = new URL(url).hostname;
      return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
    } catch {
      return false;
    }
  }

  function applyTheme(theme) {
    const value = ['light', 'dark', 'system'].includes(theme) ? theme : 'system';
    document.documentElement.setAttribute('data-theme', value);
    document.querySelectorAll('[data-theme-value]').forEach((btn) => {
      btn.setAttribute('aria-pressed', btn.dataset.themeValue === value ? 'true' : 'false');
    });
  }

  function updateProviderUI() {
    for (const name of Object.keys(keys)) {
      byId(`${name}ApiKeyGroup`).style.display = provider.value === name ? 'block' : 'none';
    }
    byId('baseUrlGroup').style.display = baseUrlProviders.has(provider.value) ? 'block' : 'none';
    byId('baseUrl').placeholder =
      provider.value === 'custom'
        ? 'http://localhost:11434/v1'
        : provider.value === 'gemini'
          ? 'Auto-detected (Google AI OpenAI endpoint)'
          : 'Auto-detected (https://api.openai.com/v1)';
  }

  function setStatus(text, kind = '') {
    const el = byId('status');
    el.textContent = text;
    el.className = kind ? `status ${kind}` : 'status';
  }

  function fillSelect(select, models, selected) {
    select.replaceChildren();
    const empty = document.createElement('option');
    empty.value = '';
    empty.textContent = models.length ? 'Choose a model' : 'No models available';
    select.appendChild(empty);
    for (const item of models) {
      const option = document.createElement('option');
      option.value = item.id;
      option.textContent = item.name === item.id ? item.id : `${item.name} (${item.id})`;
      select.appendChild(option);
    }
    if (selected && !models.some((item) => item.id === selected)) {
      const option = document.createElement('option');
      option.value = selected;
      option.textContent = `${selected} (saved; not in current list)`;
      select.appendChild(option);
    }
    select.value = selected || '';
  }

  async function refreshModels(selected = selects.map((id) => byId(id).value), force = false) {
    const generation = ++requestId;
    const status = byId('modelStatus');
    const name = provider.value;
    const apiKey = byId(keys[name]).value.trim();
    const baseUrl = baseUrlProviders.has(name) ? byId('baseUrl').value.trim() : '';
    const localCustom = name === 'custom' && isLocalUrl(baseUrl);
    if (!apiKey && name !== 'openrouter' && !localCustom) {
      status.textContent =
        name === 'custom'
          ? 'Enter a Base URL (and API key if required) to load models.'
          : 'Enter your API key to load the provider’s models.';
      selects.forEach((id, index) => fillSelect(byId(id), [], selected[index]));
      return;
    }
    const cacheKey = `${name}|${baseUrl}|${apiKey ? apiKey.slice(-4) : 'anon'}`;
    if (!force) {
      const cached = await readModelCache(cacheKey);
      if (generation !== requestId) return;
      if (cached) {
        const unknown = cached.unknown.map((item) => ({ ...item, name: `${item.name} [unclassified]` }));
        fillSelect(byId(selects[0]), [...cached.transcription, ...unknown], selected[0]);
        fillSelect(byId(selects[1]), [...cached.chat, ...unknown], selected[1]);
        fillSelect(byId(selects[2]), [...cached.chat, ...unknown], selected[2]);
        status.textContent = `Loaded ${cached.chat.length} text and ${cached.transcription.length} transcription models (cached).`;
        return;
      }
    }
    status.textContent = 'Loading models from the provider…';
    try {
      const data = await ModelCatalog.loadCatalog({ provider: name, apiKey, baseUrl });
      if (generation !== requestId) return;
      if (data.source === 'provider') await writeModelCache(cacheKey, data);
      const unknown = data.unknown.map((item) => ({ ...item, name: `${item.name} [unclassified]` }));
      fillSelect(byId(selects[0]), [...data.transcription, ...unknown], selected[0]);
      fillSelect(byId(selects[1]), [...data.chat, ...unknown], selected[1]);
      fillSelect(byId(selects[2]), [...data.chat, ...unknown], selected[2]);
      status.textContent =
        data.source === 'provider'
          ? `Loaded ${data.chat.length} text and ${data.transcription.length} transcription models.${unknown.length ? ` ${unknown.length} unclassified.` : ''}${data.speechUnavailable ? ' OpenRouter transcription list unavailable; retry or enter an ID.' : ''}`
          : 'Provider unavailable: showing LiteLLM catalog (unverified).';
    } catch (error) {
      if (generation !== requestId) return;
      selects.forEach((id, index) => fillSelect(byId(id), [], selected[index]));
      const safeMsg = apiKey && apiKey.length >= 4 ? String(error.message).split(apiKey).join('***') : error.message;
      status.textContent = `${safeMsg} You can still enter model IDs manually.`;
    }
  }

  document.querySelectorAll('[data-theme-value]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const theme = btn.dataset.themeValue;
      applyTheme(theme);
      chrome.storage.local.set({ theme });
    });
  });

  provider.addEventListener('change', () => {
    updateProviderUI();
    customs.forEach((id) => {
      byId(id).value = '';
    });
    selects.forEach((id) => fillSelect(byId(id), [], ''));
    refreshModels(['', '', '']);
  });
  byId('refreshModelsBtn').addEventListener('click', () => refreshModels(selects.map((id) => byId(id).value), true));
  for (const id of [...keyValues, 'baseUrl']) {
    byId(id).addEventListener('change', () => {
      if (initialized) refreshModels();
    });
  }
  for (const [rangeId, labelId, suffix] of [
    ['subtitlePosition', 'positionValue', '%'],
    ['subtitleSize', 'sizeValue', 'px'],
  ]) {
    byId(rangeId).addEventListener('input', () => {
      byId(labelId).textContent = byId(rangeId).value + suffix;
    });
  }

  chrome.storage.local.get(
    ['provider', 'theme', ...keyValues, 'baseUrl', 'targetLanguage', 'summaryLanguage', ...selects, 'subtitlePosition', 'subtitleSize', 'forceAudioTranscription'],
    (saved) => {
      applyTheme(saved.theme || 'system');
      provider.value = saved.provider && keys[saved.provider] ? saved.provider : 'groq';
      for (const id of keyValues) byId(id).value = saved[id] || '';
      for (const id of ['baseUrl', 'targetLanguage', 'summaryLanguage', 'subtitlePosition', 'subtitleSize']) {
        if (saved[id] !== undefined) byId(id).value = saved[id];
      }
      byId('forceAudioTranscription').checked = !!saved.forceAudioTranscription;
      byId('positionValue').textContent = `${byId('subtitlePosition').value}%`;
      byId('sizeValue').textContent = `${byId('subtitleSize').value}px`;
      updateProviderUI();
      const selected = selects.map((id) => saved[id] || '');
      selects.forEach((id, index) => fillSelect(byId(id), [], selected[index]));
      initialized = true;
      refreshModels(selected);
    },
  );

  byId('saveBtn').addEventListener('click', () => {
    const name = provider.value;
    for (const id of keyValues) byId(`${id}Error`).textContent = '';
    const apiKey = byId(keys[name]).value.trim();
    const baseUrl = byId('baseUrl').value.trim();
    if (name === 'custom' && !baseUrl) {
      byId(`${keys[name]}Error`).textContent = 'Enter a Base URL for your custom provider.';
      return;
    }
    if (!apiKey && !(name === 'custom' && isLocalUrl(baseUrl))) {
      byId(`${keys[name]}Error`).textContent = 'Enter your API key.';
      return;
    }
    const values = { provider: name, baseUrl, forceAudioTranscription: byId('forceAudioTranscription').checked };
    for (const id of keyValues) values[id] = byId(id).value.trim();
    for (const id of ['targetLanguage', 'summaryLanguage', 'subtitlePosition', 'subtitleSize']) {
      values[id] = byId(id).value;
    }
    selects.forEach((id, index) => {
      values[id] = byId(customs[index]).value.trim() || byId(id).value;
    });
    if (!values.translationModel || !values.summarizationModel) {
      setStatus('Choose or enter translation and summary models.', 'err');
      return;
    }
    chrome.storage.local.set(values, () => {
      setStatus('Settings saved.', 'ok');
    });
  });

  byId('clearCacheBtn').addEventListener('click', async () => {
    const button = byId('clearCacheBtn');
    button.disabled = true;
    try {
      const all = await chrome.storage.local.get(null);
      const remove = Object.keys(all).filter((key) =>
        key === 'modelCatalogCache' || ['yt_subtitles_cache_', 'yt_summary_cache_', 'yt_transcript_cache_'].some((prefix) => key.startsWith(prefix)),
      );
      await chrome.storage.local.remove(remove);
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab?.id) chrome.tabs.sendMessage(tab.id, { action: 'clear-local-state' }).catch(() => {});
      setStatus(`Removed ${remove.length} cached entries.`, 'ok');
    } catch {
      setStatus('Failed to clear cache.', 'err');
    } finally {
      button.disabled = false;
    }
  });
});
