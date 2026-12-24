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
  let requestId = 0;
  let initialized = false;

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

  async function refreshModels(selected = selects.map((id) => byId(id).value)) {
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
    status.textContent = 'Loading models from the provider…';
    try {
      const data = await ModelCatalog.loadCatalog({ provider: name, apiKey, baseUrl });
      if (generation !== requestId) return;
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
      status.textContent = `${error.message} You can still enter model IDs manually.`;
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
  byId('refreshModelsBtn').addEventListener('click', () => refreshModels());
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
    ['provider', 'theme', ...keyValues, 'baseUrl', 'targetLanguage', 'summaryLanguage', ...selects, 'subtitlePosition', 'subtitleSize'],
    (saved) => {
      applyTheme(saved.theme || 'system');
      provider.value = saved.provider && keys[saved.provider] ? saved.provider : 'groq';
      for (const id of keyValues) byId(id).value = saved[id] || '';
      for (const id of ['baseUrl', 'targetLanguage', 'summaryLanguage', 'subtitlePosition', 'subtitleSize']) {
        if (saved[id] !== undefined) byId(id).value = saved[id];
      }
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
    const values = { provider: name, baseUrl };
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
        ['yt_subtitles_cache_', 'yt_summary_cache_', 'yt_transcript_cache_'].some((prefix) => key.startsWith(prefix)),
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
