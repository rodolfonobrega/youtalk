/* global ModelCatalog */
document.addEventListener('DOMContentLoaded', () => {
  const byId = (id) => document.getElementById(id);
  const provider = byId('provider');
  const selects = ['transcriptionModel', 'translationModel', 'summarizationModel'];
  const customs = ['customTranscriptionModel', 'customTranslationModel', 'customSummarizationModel'];
  const keys = { openai: 'openaiApiKey', groq: 'groqApiKey', openrouter: 'openrouterApiKey' };
  let requestId = 0;
  let initialized = false;

  function updateProviderUI() {
    for (const name of Object.keys(keys)) byId(`${name}ApiKeyGroup`).style.display = provider.value === name ? 'block' : 'none';
    byId('baseUrl').closest('.form-group').style.display = provider.value === 'openai' ? 'block' : 'none';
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
    const baseUrl = name === 'openai' ? byId('baseUrl').value.trim() : '';
    if (!apiKey && name !== 'openrouter') {
      status.textContent = 'Enter your API key to load the provider’s models.';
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
      status.textContent = data.source === 'provider' ? `Provider list loaded: ${data.chat.length} text and ${data.transcription.length} transcription models.${unknown.length ? ` ${unknown.length} unclassified models are marked.` : ''}${data.speechUnavailable ? ' Could not load OpenRouter transcription models; retry or enter an ID.' : ''}` : 'Provider unavailable: showing LiteLLM catalog; availability is not verified.';
    } catch (error) {
      if (generation !== requestId) return;
      selects.forEach((id, index) => fillSelect(byId(id), [], selected[index]));
      status.textContent = `${error.message} You can still enter model IDs manually.`;
    }
  }

  provider.addEventListener('change', () => {
    updateProviderUI();
    customs.forEach((id) => { byId(id).value = ''; });
    selects.forEach((id) => fillSelect(byId(id), [], ''));
    refreshModels(['', '', '']);
  });
  byId('refreshModelsBtn').addEventListener('click', () => refreshModels());
  for (const id of [...Object.values(keys), 'baseUrl']) byId(id).addEventListener('change', () => { if (initialized) refreshModels(); });
  for (const [rangeId, labelId, suffix] of [['subtitlePosition', 'positionValue', '%'], ['subtitleSize', 'sizeValue', 'px']]) {
    byId(rangeId).addEventListener('input', () => { byId(labelId).textContent = byId(rangeId).value + suffix; });
  }

  chrome.storage.local.get(['provider', ...Object.values(keys), 'baseUrl', 'targetLanguage', 'summaryLanguage', ...selects, 'subtitlePosition', 'subtitleSize'], (saved) => {
    provider.value = saved.provider || 'groq';
    for (const id of Object.values(keys)) byId(id).value = saved[id] || '';
    for (const id of ['baseUrl', 'targetLanguage', 'summaryLanguage', 'subtitlePosition', 'subtitleSize']) if (saved[id] !== undefined) byId(id).value = saved[id];
    byId('positionValue').textContent = `${byId('subtitlePosition').value}%`;
    byId('sizeValue').textContent = `${byId('subtitleSize').value}px`;
    updateProviderUI();
    const selected = selects.map((id) => saved[id] || '');
    selects.forEach((id, index) => fillSelect(byId(id), [], selected[index]));
    initialized = true;
    refreshModels(selected);
  });

  byId('saveBtn').addEventListener('click', () => {
    const name = provider.value;
    for (const id of Object.values(keys)) byId(`${id}Error`).textContent = '';
    if (!byId(keys[name]).value.trim()) {
      byId(`${keys[name]}Error`).textContent = 'Enter your API key.';
      return;
    }
    const values = { provider: name, baseUrl: byId('baseUrl').value.trim() };
    for (const id of Object.values(keys)) values[id] = byId(id).value.trim();
    for (const id of ['targetLanguage', 'summaryLanguage', 'subtitlePosition', 'subtitleSize']) values[id] = byId(id).value;
    selects.forEach((id, index) => { values[id] = byId(customs[index]).value.trim() || byId(id).value; });
    if (!values.translationModel || !values.summarizationModel) {
      byId('status').textContent = 'Choose or enter translation and summary models.';
      return;
    }
    chrome.storage.local.set(values, () => { byId('status').textContent = 'Settings saved!'; });
  });

  byId('clearCacheBtn').addEventListener('click', async () => {
    const button = byId('clearCacheBtn');
    button.disabled = true;
    try {
      const all = await chrome.storage.local.get(null);
      const remove = Object.keys(all).filter((key) => ['yt_subtitles_cache_', 'yt_summary_cache_', 'yt_transcript_cache_'].some((prefix) => key.startsWith(prefix)));
      await chrome.storage.local.remove(remove);
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab?.id) chrome.tabs.sendMessage(tab.id, { action: 'clear-local-state' }).catch(() => {});
      byId('status').textContent = `Removed ${remove.length} cached entries.`;
    } catch { byId('status').textContent = 'Failed to clear cache.'; }
    finally { button.disabled = false; }
  });
});
