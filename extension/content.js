// Helper to parse VTT string into an array of cues
function parseVTT(vttString) {
  const lines = vttString.split('\n');
  const cues = [];
  let currentCue = null;

  const timePattern = /(\d{2}:)?\d{2}:\d{2}\.\d{3} --> (\d{2}:)?\d{2}:\d{2}\.\d{3}/;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();

    if (!line || line === 'WEBVTT') continue;

    if (line.match(timePattern)) {
      if (currentCue) {
        cues.push(currentCue);
      }
      const times = line.split(' --> ');
      currentCue = {
        start: parseTime(times[0]),
        end: parseTime(times[1]),
        text: '',
      };
    } else if (currentCue) {
      currentCue.text += (currentCue.text ? '\n' : '') + line;
    }
  }
  if (currentCue) cues.push(currentCue);

  return cues;
}

function parseTime(timeStr) {
  const parts = timeStr.split(':');
  let seconds = 0;
  if (parts.length === 3) {
    seconds += parseInt(parts[0]) * 3600;
    seconds += parseInt(parts[1]) * 60;
    seconds += parseFloat(parts[2]);
  } else {
    seconds += parseInt(parts[0]) * 60;
    seconds += parseFloat(parts[1]);
  }
  return seconds;
}

function getVideoId(url) {
  const match = url.match(/(?:v=|\/v\/|youtu\.be\/)([^&\s]+)/);
  return match ? match[1] : null;
}

// Helper to check if extension context is valid
function isExtensionContextInvalid() {
  try {
    return !chrome.runtime.id;
  } catch (e) {
    return true;
  }
}

// Read the transcript exposed by the current YouTube page.
async function readYouTubeTranscript() {
  const videoId = getVideoId(location.href);
  const readSegments = () => {
    const panels = [...document.querySelectorAll('ytd-engagement-panel-section-list-renderer')];
    const panel = panels.find((item) => item.getAttribute('visibility') === 'ENGAGEMENT_PANEL_VISIBILITY_EXPANDED' && item.querySelector('transcript-segment-view-model, ytd-transcript-segment-renderer'));
    if (!panel) return [];
    const nodes = [...panel.querySelectorAll('transcript-segment-view-model, ytd-transcript-segment-renderer')];
    return nodes.map((node) => {
      const time = node.querySelector('[class*=Timestamp]:not([class*=A11y]), .segment-timestamp')?.textContent?.trim();
      const text = node.querySelector('[role=text], .segment-text')?.textContent?.trim();
      if (!time || !text || !/^\d+:\d{2}(?::\d{2})?$/.test(time)) return null;
      return { start: time.split(':').reduce((total, part) => total * 60 + Number(part), 0), text };
    }).filter(Boolean).filter((item, index, all) => !index || item.start > all[index - 1].start);
  };
  let segments = readSegments();
  if (!segments.length) {
    const controls = [...document.querySelectorAll('button, [role=button], [role=tab]')].filter((node) => node.getClientRects().length && !node.disabled);
    let control = controls.find((node) => /^(mostrar transcrição|show transcript|show transcription|transcrição|transcript)$/i.test((node.getAttribute('aria-label') || node.innerText || '').trim()));
    if (!control) {
      const candidates = controls.slice(0, 150).map((node, index) => ({ index, label: (node.getAttribute('aria-label') || node.innerText || '').trim().slice(0, 150), html: node.outerHTML.slice(0, 500) }));
      const result = await chrome.runtime.sendMessage({ action: 'identify_transcript_element', candidates });
      if (result.error) throw new Error(result.error);
      control = controls[result.index];
    }
    if (!control) throw new Error('Could not find the YouTube transcript control.');
    control.click();
    for (let i = 0; i < 30; i++) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      if (getVideoId(location.href) !== videoId) throw new Error('The video changed while loading the transcript.');
      segments = readSegments();
      if (segments.length) break;
    }
  }
  if (!segments.length) {
    // If YouTube changes its element names, ask the selected model to identify
    // a representative timestamped row, then read its sibling rows as data.
    const timePattern = /^\d+:\d{2}(?::\d{2})?$/;
    const timestamps = [...document.querySelectorAll('ytd-engagement-panel-section-list-renderer *')]
      .filter((node) => node.children.length === 0 && timePattern.test(node.textContent.trim()) && node.getClientRects().length);
    const rows = [...new Set(timestamps.map((node) => node.parentElement))].filter((node) => node && node.textContent.trim().length > 15).slice(0, 30);
    if (rows.length) {
      const candidates = rows.map((node, index) => ({ index, html: node.outerHTML.slice(0, 1200) }));
      const choice = await chrome.runtime.sendMessage({ action: 'identify_transcript_element', kind: 'segment', candidates });
      if (!choice.error && rows[choice.index]) {
        const row = rows[choice.index];
        const siblings = [...row.parentElement.children].filter((node) => node.tagName === row.tagName);
        segments = siblings.map((node) => {
          const leaves = [...node.querySelectorAll('*')].filter((child) => child.children.length === 0);
          const time = leaves.find((child) => timePattern.test(child.textContent.trim()))?.textContent.trim();
          const text = leaves.map((child) => child.textContent.trim()).filter((text) => text.length > 5 && !timePattern.test(text)).sort((a, b) => b.length - a.length)[0];
          return time && text ? { start: time.split(':').reduce((total, part) => total * 60 + Number(part), 0), text } : null;
        }).filter(Boolean);
      }
    }
  }
  if (!segments.length) throw new Error('YouTube did not provide a transcript for this video.');
  return segments;
}

// Record the actual player audio when YouTube has no transcript. Recording is
// in real time; each independent WebM chunk stays below provider size limits.
async function transcribePlayerAudio() {
  const video = document.querySelector('video');
  const videoId = getVideoId(location.href);
  if (!video || !Number.isFinite(video.duration) || !video.captureStream || !window.MediaRecorder) {
    throw new Error('Audio transcription is unavailable for this video or browser.');
  }
  const originalTime = video.currentTime;
  const wasPaused = video.paused;
  const originalRate = video.playbackRate;
  const segments = [];
  let stream;
  try {
    video.pause();
    video.playbackRate = 1;
    video.currentTime = 0;
    if (video.seeking) await new Promise((resolve) => video.addEventListener('seeked', resolve, { once: true }));
    stream = video.captureStream();
    if (!stream.getAudioTracks().length) throw new Error('The YouTube player did not expose an audio track.');
    while (video.currentTime < video.duration - 0.1 && !video.ended) {
      const offset = video.currentTime;
      const recorder = new MediaRecorder(new MediaStream(stream.getAudioTracks()), { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 32000 });
      const parts = [];
      recorder.ondataavailable = (event) => { if (event.data.size) parts.push(event.data); };
      const recorded = new Promise((resolve, reject) => {
        recorder.onstop = () => resolve(new Blob(parts, { type: 'audio/webm' }));
        recorder.onerror = () => reject(new Error('Audio recording failed.'));
      });
      recorder.start();
      await video.play();
      await new Promise((resolve, reject) => {
        const timer = setInterval(() => {
          if (getVideoId(location.href) !== videoId) {
            clearInterval(timer);
            recorder.stop();
            reject(new Error('The video changed during transcription.'));
          } else if (video.ended || video.currentTime >= video.duration - 0.1 || video.currentTime >= offset + 180) {
            clearInterval(timer);
            video.pause();
            recorder.stop();
            resolve();
          } else {
            updateProgress('Recording audio in real time…', Math.min(80, Math.round(80 * video.currentTime / video.duration)), 'Keep the video playing until transcription finishes.');
          }
        }, 500);
      });
      const blob = await recorded;
      const audio = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.onerror = () => reject(new Error('Could not read recorded audio.'));
        reader.readAsDataURL(blob);
      });
      updateProgress('Transcribing audio…', Math.min(85, Math.round(80 * video.currentTime / video.duration)));
      const result = await chrome.runtime.sendMessage({ action: 'transcribe_audio_chunk', audio, offset });
      if (result.error) throw new Error(result.error);
      segments.push(...result.segments);
    }
    if (!segments.length) throw new Error('The transcription provider returned no speech.');
    return segments;
  } finally {
    stream?.getTracks().forEach((track) => track.stop());
    if (getVideoId(location.href) === videoId) {
      video.pause();
      video.currentTime = originalTime;
      video.playbackRate = originalRate;
      if (!wasPaused) video.play().catch(() => {});
    }
  }
}

async function getTranscript() {
  const videoId = getVideoId(location.href);
  const { forceAudioTranscription = false } = await chrome.storage.local.get('forceAudioTranscription');
  const cacheKey = `yt_transcript_cache_${videoId}${forceAudioTranscription ? '_stt' : ''}`;
  const cached = (await chrome.storage.local.get(cacheKey))[cacheKey];
  if (cached && Date.now() - cached.cachedAt < 7 * 86400000 && cached.segments?.length) return cached.segments;
  let segments;
  if (forceAudioTranscription) {
    segments = await transcribePlayerAudio();
  } else {
    try {
      segments = await readYouTubeTranscript();
    } catch (error) {
      console.warn('YouTube transcript unavailable; recording audio:', error.message);
      segments = await transcribePlayerAudio();
    }
  }
  if (videoId && getVideoId(location.href) === videoId) await chrome.storage.local.set({ [cacheKey]: { segments, cachedAt: Date.now() } });
  return segments;
}

// Progress bar overlay
function showProgress(stage, progress, details = '', customTitle = null) {
  let overlay = document.getElementById('ai-progress-overlay');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'ai-progress-overlay';
    const content = document.createElement('div'); content.id = 'ai-progress-content';
    const title = document.createElement('div'); title.id = 'ai-progress-title'; title.textContent = 'AI Processing...';
    const barContainer = document.createElement('div'); barContainer.id = 'ai-progress-bar-container';
    const bar = document.createElement('div'); bar.id = 'ai-progress-bar'; barContainer.appendChild(bar);
    const stageText = document.createElement('div'); stageText.id = 'ai-progress-stage'; stageText.textContent = 'Initializing...';
    const detailsText = document.createElement('div'); detailsText.id = 'ai-progress-details';
    content.append(title, barContainer, stageText, detailsText);
    overlay.appendChild(content);
    document.body.appendChild(overlay);
  }

  const bar = overlay.querySelector('#ai-progress-bar');
  const stageEl = overlay.querySelector('#ai-progress-stage');
  const detailsEl = overlay.querySelector('#ai-progress-details');
  const titleEl = overlay.querySelector('#ai-progress-title');

  bar.style.width = `${progress}%`;
  stageEl.textContent = stage;
  if (customTitle) {
    titleEl.textContent = customTitle;
  }
  if (details) {
    detailsEl.textContent = details;
    detailsEl.style.display = 'block';
  } else {
    detailsEl.style.display = 'none';
  }

  overlay.style.display = 'block';
}

function updateProgress(stage, progress, details = '', customTitle = null) {
  showProgress(stage, progress, details, customTitle);
}

function hideProgress() {
  const overlay = document.getElementById('ai-progress-overlay');
  if (overlay) {
    overlay.style.display = 'none';
  }
}

/**
 * Apply YouTube's theme CSS variables to the summary panel.
 * This ensures the panel matches YouTube's current theme (light/dark).
 */
function applyYouTubeThemeVariables(panel) {
  if (!panel) return;

  try {
    // Get the computed styles from the document element
    const rootStyles = getComputedStyle(document.documentElement);

    // Map of YouTube CSS variables to our custom properties
    const ytVariables = {
      '--yt-spec-general-background-a': '--panel-bg',
      '--yt-spec-general-background-b': '--panel-header-bg',
      '--yt-spec-text-primary': '--panel-text-primary',
      '--yt-spec-text-secondary': '--panel-text-secondary',
      '--yt-spec-10-percent-layer': '--panel-border',
    };

    // Apply YouTube variables to the panel
    for (const [ytVar, panelVar] of Object.entries(ytVariables)) {
      const value = rootStyles.getPropertyValue(ytVar).trim();
      if (value) {
        panel.style.setProperty(panelVar, value);
        console.log(`[AI Summary] Applied ${ytVar} = ${value} to ${panelVar}`);
      } else {
        console.log(`[AI Summary] YouTube variable ${ytVar} not found, using CSS fallback`);
      }
    }

    // Also try to get variables from ytd-app if available (more reliable)
    const ytdApp = document.querySelector('ytd-app');
    if (ytdApp) {
      const appStyles = getComputedStyle(ytdApp);
      for (const [ytVar, panelVar] of Object.entries(ytVariables)) {
        const value = appStyles.getPropertyValue(ytVar).trim();
        if (value && !panel.style.getPropertyValue(panelVar)) {
          panel.style.setProperty(panelVar, value);
          console.log(`[AI Summary] Applied ${ytVar} from ytd-app = ${value} to ${panelVar}`);
        }
      }
    }

    console.log('[AI Summary] YouTube theme variables applied successfully');
  } catch (error) {
    console.error('[AI Summary] Error applying YouTube theme variables:', error);
    // Fallback to CSS defaults will be used
  }
}

// Render a limited Markdown subset without inserting model-provided HTML.
function renderSummaryMarkdown(parent, text) {
  if (typeof marked === 'undefined' || typeof marked.lexer !== 'function') { parent.textContent = text; return; }
  const renderInline = (target, tokens) => {
    for (const token of tokens || []) {
      if (token.type === 'strong' || token.type === 'em' || token.type === 'codespan') {
        const node = document.createElement(token.type === 'strong' ? 'strong' : token.type === 'em' ? 'em' : 'code');
        if (token.tokens) renderInline(node, token.tokens); else node.textContent = token.text || '';
        target.appendChild(node);
      } else if (token.type === 'br') target.appendChild(document.createElement('br'));
      else if (token.tokens) renderInline(target, token.tokens);
      else target.appendChild(document.createTextNode(token.text || token.raw || ''));
    }
  };
  for (const token of marked.lexer(text)) {
    if (token.type === 'space') continue;
    if (token.type === 'list') {
      const list = document.createElement(token.ordered ? 'ol' : 'ul');
      for (const item of token.items) { const li = document.createElement('li'); renderInline(li, item.tokens); list.appendChild(li); }
      parent.appendChild(list); continue;
    }
    const block = document.createElement(token.type === 'heading' ? 'h3' : token.type === 'code' ? 'pre' : 'p');
    if (token.tokens) renderInline(block, token.tokens); else block.textContent = token.text || token.raw || '';
    parent.appendChild(block);
  }
}

function showSummary(data) {
  console.log('[AI Summary] showSummary called', data);

  const summaryText = typeof data === 'string' ? data : data.summary || '';
  const keyMoments = data.key_moments || [];
  console.log('[AI Summary] Data received:', {
    hasKeyMoments: keyMoments.length > 0,
    count: keyMoments.length,
  });

  let panel = document.getElementById('ai-summary-panel');
  console.log('[AI Summary] Panel exists:', !!panel);

  if (!panel) {
    console.log('[AI Summary] Creating new panel');
    panel = document.createElement('div');
    panel.id = 'ai-summary-panel';
    const header = document.createElement('div'); header.id = 'ai-summary-panel-header';
    const title = document.createElement('div'); title.className = 'ai-summary-title'; title.textContent = 'Video Summary';
    const actions = document.createElement('div'); actions.className = 'ai-summary-actions';
    for (const [action, label, tip] of [['copy', '⧉', 'Copy to clipboard'], ['font-decrease', 'A-', 'Decrease font size'], ['font-increase', 'A+', 'Increase font size'], ['collapse', '⌃', 'Collapse']]) {
      const button = document.createElement('button'); button.className = 'ai-summary-btn'; button.dataset.action = action; button.title = tip; button.textContent = label; actions.appendChild(button);
    }
    header.append(title, actions);
    const body = document.createElement('div'); body.id = 'ai-summary-content';
    panel.append(header, body);

    setupSummaryPanelEvents(panel);
    loadSummaryPreferences(panel);
  }

  const content = panel.querySelector('#ai-summary-content');

  content.replaceChildren();
  const summary = document.createElement('div'); summary.className = 'ai-summary-text';
  renderSummaryMarkdown(summary, summaryText);
  content.appendChild(summary);
  if (Array.isArray(keyMoments) && keyMoments.length) {
    const section = document.createElement('div'); section.className = 'ai-summary-moments';
    const title = document.createElement('h3'); title.textContent = 'Key Moments'; section.appendChild(title);
    const list = document.createElement('ul'); list.className = 'ai-moments-list';
    keyMoments.forEach((moment) => {
      const timestamp = String(moment.timestamp || '00:00');
      if (!/^\d{1,3}:\d{2}(?::\d{2})?$/.test(timestamp)) return;
      const item = document.createElement('li'); item.className = 'ai-moment-item'; item.dataset.timestamp = timestamp;
      const time = document.createElement('span'); time.className = 'ai-moment-time'; time.textContent = timestamp;
      const description = document.createElement('span'); description.className = 'ai-moment-desc'; description.textContent = String(moment.description || '');
      item.append(time, description); item.style.cursor = 'pointer'; item.title = 'Click to jump to this moment';
      item.addEventListener('click', () => seekToTimestamp(timestamp)); list.appendChild(item);
    });
    section.appendChild(list); content.appendChild(section);
  }

  applyYouTubeThemeVariables(panel);
  injectSummaryPanel(panel);

  requestAnimationFrame(() => {
    panel.classList.add('visible');
    panel.querySelector('#ai-summary-content').classList.remove('collapsed');

    updateCollapseIcon(panel);
    console.log('[AI Summary] Panel should now be visible');
    console.log('[AI Summary] Panel display:', window.getComputedStyle(panel).display);
    console.log('[AI Summary] Panel parent:', panel.parentNode);
  });
}

function seekToTimestamp(timestamp) {
  // Parse MM:SS or HH:MM:SS format
  const parts = timestamp.split(':').map(Number);
  let seconds = 0;

  if (parts.length === 2) {
    // MM:SS
    seconds = parts[0] * 60 + parts[1];
  } else if (parts.length === 3) {
    // HH:MM:SS
    seconds = parts[0] * 3600 + parts[1] * 60 + parts[2];
  }

  console.log('[AI Summary] Seeking to timestamp:', timestamp, '=', seconds, 'seconds');

  // Find YouTube video element and seek
  const video = document.querySelector('video.html5-main-video');
  if (video) {
    video.currentTime = seconds;
    video.play().catch(() => {});
    showSummaryToast(`Jumped to ${timestamp}`);
  } else {
    // Try alternative selectors
    const player = document.querySelector('.html5-video-player');
    if (player && player.seekTo) {
      player.seekTo(seconds);
      showSummaryToast(`Jumped to ${timestamp}`);
    } else {
      showSummaryToast('Could not find video player');
    }
  }
}

function loadSummaryPreferences(panel) {
  if (!chrome.storage || !chrome.storage.local) return;

  chrome.storage.local.get(['summary_font_size', 'summary_collapsed'], (result) => {
    const content = panel.querySelector('#ai-summary-content');

    if (result.summary_font_size) {
      content.style.fontSize = result.summary_font_size + 'px';
    }

    if (result.summary_collapsed) {
      content.classList.add('collapsed');
      updateCollapseIcon(panel);
    }
  });
}

function setupSummaryPanelEvents(panel) {
  const header = panel.querySelector('#ai-summary-panel-header');
  const actions = panel.querySelector('.ai-summary-actions');

  header.addEventListener('click', (e) => {
    if (actions.contains(e.target)) return;
  });

  actions.addEventListener('click', async (e) => {
    const btn = e.target.closest('.ai-summary-btn');
    if (!btn) return;

    const action = btn.dataset.action;
    const content = panel.querySelector('#ai-summary-content');

    switch (action) {
    case 'copy': {
      const textToCopy = content.innerText;
      try {
        await navigator.clipboard.writeText(textToCopy);
        showSummaryToast('Copied to clipboard!');
      } catch (err) {
        showSummaryToast('Failed to copy');
      }
      break;
    }

    case 'font-decrease':
      adjustSummaryFont(content, -1);
      break;

    case 'font-increase':
      adjustSummaryFont(content, 1);
      break;

    case 'collapse':
      toggleSummaryCollapse(panel, content);
      break;
    }
  });
}

function adjustSummaryFont(content, delta) {
  let currentSize = parseFloat(getComputedStyle(content).fontSize);
  const newSize = Math.max(12, Math.min(20, currentSize + delta));
  content.style.fontSize = newSize + 'px';

  if (chrome.storage && chrome.storage.local) {
    chrome.storage.local.set({ summary_font_size: newSize });
  }
}

function toggleSummaryCollapse(panel, content) {
  content.classList.toggle('collapsed');
  updateCollapseIcon(panel);

  if (chrome.storage && chrome.storage.local) {
    chrome.storage.local.set({ summary_collapsed: content.classList.contains('collapsed') });
  }
}

function updateCollapseIcon(panel) {
  const button = panel.querySelector('[data-action="collapse"]');
  button.textContent = panel.querySelector('#ai-summary-content').classList.contains('collapsed') ? '⌄' : '⌃';
}

function showSummaryToast(message) {
  let toast = document.getElementById('ai-summary-toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'ai-summary-toast';
    document.body.appendChild(toast);
  }

  toast.textContent = message;
  toast.classList.add('show');

  setTimeout(() => {
    toast.classList.remove('show');
  }, 2000);
}

function injectSummaryPanel(panel) {
  console.log('[AI Summary] injectSummaryPanel called');
  console.log('[AI Summary] Panel element:', panel);
  console.log('[AI Summary] Panel parent:', panel?.parentNode);
  console.log('[AI Summary] Panel isConnected:', panel?.isConnected);

  if (!panel) {
    console.log('[AI Summary] Panel not found');
    return;
  }

  // Find comments section
  const commentsSelectors = ['#comments', 'ytd-comments', '#comment-section-renderer'];

  let commentsElement = null;
  for (const selector of commentsSelectors) {
    commentsElement = document.querySelector(selector);
    if (commentsElement) break;
  }

  // Check if panel is already correctly positioned (has parent AND is before comments)
  // CRITICAL FIX: Only check this if panel is actually connected to the DOM
  if (panel.isConnected && panel.parentNode && commentsElement) {
    if (panel.compareDocumentPosition(commentsElement) & Node.DOCUMENT_POSITION_PRECEDING) {
      console.log('[AI Summary] Panel is already correctly positioned above comments');
      return;
    }
  }

  // Panel needs to be injected
  console.log('[AI Summary] Panel needs to be injected');

  const selectors = [
    '#comments',
    'ytd-comments',
    '#comment-section-renderer',
    '.ytd-watch-flexy #comments',
    '#columns #comments',
    '#primary + #secondary #comments',
    '.ytd-two-column-bolt #comments',
  ];

  let targetElement = null;
  for (const selector of selectors) {
    targetElement = document.querySelector(selector);
    if (targetElement) {
      console.log(`[AI Summary] Found target via selector "${selector}"`);
      break;
    }
  }

  if (targetElement) {
    console.log('[AI Summary] Found target, injecting panel');
    const parent = targetElement.parentNode;
    if (parent) {
      // Remove from current location if any (to be safe)
      if (panel.parentNode) {
        panel.parentNode.removeChild(panel);
      }
      parent.insertBefore(panel, targetElement);
      console.log('[AI Summary] Panel injected successfully before target');
      return;
    }
  }

  // Fallback: try to find any reasonable place
  console.log('[AI Summary] No target found, trying fallback locations');

  const fallbacks = ['#columns', '#primary', '#secondary', '.ytd-watch-flexy', 'body'];

  for (const selector of fallbacks) {
    const el = document.querySelector(selector);
    if (el) {
      console.log(`[AI Summary] Using fallback: ${selector}`);
      if (panel.parentNode) {
        panel.parentNode.removeChild(panel);
      }
      // If appending to #secondary or #columns, maybe prepend?
      // Usually comments are at bottom, but summary is better at top of the section?
      // Let's just append for now as per original logic, or prepend if it's #columns?
      // Original logic was appendChild.
      el.appendChild(panel);
      return;
    }
  }

  // Last resort: append to body
  console.log('[AI Summary] Appending to body');
  if (panel.parentNode) {
    panel.parentNode.removeChild(panel);
  }
  document.body.appendChild(panel);
}

function showOverlay(text, duration = 0) {
  let overlay = document.getElementById('ai-status-overlay');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'ai-status-overlay';
    document.body.appendChild(overlay);
  }
  overlay.textContent = text;
  overlay.style.display = 'block';

  if (duration > 0) {
    setTimeout(() => {
      overlay.style.display = 'none';
    }, duration);
  }
}

// Cache management
const CACHE_PREFIX = 'yt_subtitles_cache_';
const CACHE_EXPIRY_DAYS = 7;

async function getCachedSubtitles(videoId) {
  if (isExtensionContextInvalid()) return null;

  if (!chrome.storage || !chrome.storage.local) return null;
  try {
    const { targetLanguage = 'en', provider = 'groq', translationModel = '' } = await chrome.storage.local.get(['targetLanguage', 'provider', 'translationModel']);
    const cacheKey = CACHE_PREFIX + videoId + '_' + targetLanguage + '_' + provider + '_' + translationModel;
    const cached = await chrome.storage.local.get(cacheKey);
    if (cached[cacheKey]) {
      const data = cached[cacheKey];
      const now = Date.now();
      const ageDays = (now - data.cachedAt) / (1000 * 60 * 60 * 24);

      if (ageDays < CACHE_EXPIRY_DAYS) {
        console.log('AI Subtitles: Using cached subtitles for', videoId);
        return data.vtt;
      } else {
        console.log('AI Subtitles: Cache expired for', videoId);
        try {
          await chrome.storage.local.remove(cacheKey);
        } catch (e) {
          // Context invalidated, ignore
        }
      }
    }
  } catch (error) {
    if (error.message?.includes('Extension context invalidated') || isExtensionContextInvalid()) {
      console.log('AI Subtitles: Extension context invalidated, skipping cache read');
      return null;
    }
    console.warn('AI Subtitles: Cache read error:', error);
  }
  return null;
}

async function setCachedSubtitles(videoId, vtt) {
  if (!chrome.storage || !chrome.storage.local) return;
  try {
    const { targetLanguage = 'en', provider = 'groq', translationModel = '' } = await chrome.storage.local.get(['targetLanguage', 'provider', 'translationModel']);
    const cacheKey = CACHE_PREFIX + videoId + '_' + targetLanguage + '_' + provider + '_' + translationModel;
    await chrome.storage.local.set({
      [cacheKey]: {
        vtt: vtt,
        cachedAt: Date.now(),
      },
    });
    console.log('AI Subtitles: Subtitles cached for', videoId);
  } catch (error) {
    if (error.message?.includes('Extension context invalidated')) {
      return;
    }
    console.warn('AI Subtitles: Cache write error:', error);
  }
}

const SUMMARY_CACHE_PREFIX = 'yt_summary_cache_';
const SUMMARY_CACHE_EXPIRY_DAYS = 7;

async function getCachedSummary(videoId, lang) {
  if (isExtensionContextInvalid()) return null;

  if (!chrome.storage || !chrome.storage.local) return null;
  try {
    const { provider = 'groq', summarizationModel = '' } = await chrome.storage.local.get(['provider', 'summarizationModel']);
    const cacheKey = SUMMARY_CACHE_PREFIX + videoId + '_' + lang + '_' + provider + '_' + summarizationModel;
    const cached = await chrome.storage.local.get(cacheKey);
    if (cached[cacheKey]) {
      const data = cached[cacheKey];
      const now = Date.now();
      const ageDays = (now - data.cachedAt) / (1000 * 60 * 60 * 24);

      if (ageDays < SUMMARY_CACHE_EXPIRY_DAYS) {
        console.log('AI Summary: Using cached summary for', videoId, 'lang:', lang);
        return {
          summary: data.summary,
          key_moments: data.key_moments || [],
        };
      } else {
        console.log('AI Summary: Cache expired for', videoId);
        try {
          await chrome.storage.local.remove(cacheKey);
        } catch (e) {
          // Context invalidated, ignore
        }
      }
    }
  } catch (error) {
    if (error.message?.includes('Extension context invalidated') || isExtensionContextInvalid()) {
      console.log('AI Summary: Extension context invalidated, skipping cache read');
      return null;
    }
    console.warn('AI Summary: Cache read error:', error);
  }
  return null;
}

async function setCachedSummary(videoId, lang, data) {
  if (!chrome.storage || !chrome.storage.local) return;
  try {
    const { provider = 'groq', summarizationModel = '' } = await chrome.storage.local.get(['provider', 'summarizationModel']);
    const cacheKey = SUMMARY_CACHE_PREFIX + videoId + '_' + lang + '_' + provider + '_' + summarizationModel;
    await chrome.storage.local.set({
      [cacheKey]: {
        summary: data.summary,
        key_moments: data.key_moments || [],
        cachedAt: Date.now(),
      },
    });
    console.log('AI Summary: Summary cached for', videoId, 'lang:', lang);
  } catch (error) {
    if (error.message?.includes('Extension context invalidated')) {
      return;
    }
    console.warn('AI Summary: Cache write error:', error);
  }
}

async function clearExpiredCache() {
  if (!chrome.storage || !chrome.storage.local) return;
  try {
    const all = await chrome.storage.local.get(null);
    const now = Date.now();
    const subtitleExpiryMs = CACHE_EXPIRY_DAYS * 24 * 60 * 60 * 1000;
    const summaryExpiryMs = SUMMARY_CACHE_EXPIRY_DAYS * 24 * 60 * 60 * 1000;
    let removed = 0;

    for (const key of Object.keys(all)) {
      if (key.startsWith(CACHE_PREFIX)) {
        const data = all[key];
        if (data.cachedAt && now - data.cachedAt > subtitleExpiryMs) {
          await chrome.storage.local.remove(key);
          removed++;
        }
      } else if (key.startsWith(SUMMARY_CACHE_PREFIX)) {
        const data = all[key];
        if (data.cachedAt && now - data.cachedAt > summaryExpiryMs) {
          await chrome.storage.local.remove(key);
          removed++;
        }
      }
    }

    if (removed > 0) {
      console.log(`AI Cache: Removed ${removed} expired cache entries (subtitles + summaries)`);
    }
  } catch (error) {
    console.warn('AI Cache: Cleanup error:', error);
  }
}

// Global state for subtitle management
let cachedSubtitles = null;
let subtitlesVisible = false;
let subtitleInterval = null;
let currentVideoUrl = null;
let chatVideoId = null;
let chatHistory = [];
let chatPort = null;

function resetVideoChat() {
  chatVideoId = null;
  chatHistory = [];
  if (chatPort) { chatPort.disconnect(); chatPort = null; }
  document.getElementById('fala-chat-panel')?.remove();
}

function clearSubtitleState() {
  cachedSubtitles = null;
  subtitlesVisible = false;

  if (subtitleInterval) {
    clearInterval(subtitleInterval);
    subtitleInterval = null;
  }

  const container = document.getElementById('ai-subtitle-container');
  if (container) {
    container.style.display = 'none';
    container.textContent = '';
  }

  const btn = document.getElementById('ai-subtitle-btn');
  if (btn) {
    btn.style.opacity = 1;
    btn.title = 'Generate AI Subtitles';
  }
}

function checkVideoChange() {
  const newUrl = window.location.href;

  if (currentVideoUrl && currentVideoUrl !== newUrl) {
    console.log('AI Subtitles: Video changed, clearing state');
    clearSubtitleState();
    if (getVideoId(currentVideoUrl) !== getVideoId(newUrl)) resetVideoChat();
  }

  currentVideoUrl = newUrl;
}

// UI Injection
function injectButton() {
  if (document.getElementById('ai-subtitle-btn')) return;

  const controls =
    document.querySelector('.ytp-right-controls') ||
    document.querySelector('.ytp-chrome-controls') ||
    document.querySelector('.ytp-left-controls');

  if (!controls) {
    return;
  }

  console.log('AI Subtitles: Injecting buttons...');

  // Subtitles button
  const btn = document.createElement('button');
  btn.id = 'ai-subtitle-btn';
  btn.className = 'ytp-button';
  addPlayerIcon(btn, 'M19,9l1.25-2.75L23,5l-2.75-1.25L19,1l-1.25,2.75L15,5l2.75,1.25L19,9z M19,15l-1.25,2.75L15,19l2.75,1.25L19,23 l1.25-2.75L23,19l-2.75-1.25L19,15z M11.5,9.5L9,4L6.5,9.5L1,12l5.5,2.5L9,20l2.5-5.5L17,12L11.5,9.5z');
  btn.title = 'Generate AI Subtitles';
  btn.style.opacity = 1;
  btn.style.cursor = 'pointer';

  btn.style.display = 'inline-flex';
  btn.style.alignItems = 'center';
  btn.style.justifyContent = 'center';

  btn.style.verticalAlign = 'middle';
  btn.style.width = '48px';
  btn.style.padding = '0';

  btn.addEventListener('click', handleSubtitleButtonClick);

  // Summary button
  const summaryBtn = document.createElement('button');
  summaryBtn.id = 'ai-summary-btn';
  summaryBtn.className = 'ytp-button';
  addPlayerIcon(summaryBtn, 'M14,2H6A2,2 0 0,0 4,4V20A2,2 0 0,0 6,22H18A2,2 0 0,0 20,20V8L14,2M18,20H6V4H13V9H18V20M13,13V16H7V13H10V12H8V14H12V13H13M16,11V14H14V11H15V10H17V11H16Z');
  summaryBtn.title = 'Generate AI Summary';
  summaryBtn.style.opacity = 1;
  summaryBtn.style.cursor = 'pointer';

  summaryBtn.style.display = 'inline-flex';
  summaryBtn.style.alignItems = 'center';
  summaryBtn.style.justifyContent = 'center';

  summaryBtn.style.verticalAlign = 'middle';
  summaryBtn.style.width = '48px';
  summaryBtn.style.padding = '0';
  summaryBtn.style.marginLeft = '4px';

  summaryBtn.addEventListener('click', handleSummaryButtonClick);

  const chatBtn = document.createElement('button');
  chatBtn.id = 'fala-chat-btn';
  chatBtn.className = 'ytp-button';
  chatBtn.title = 'Chat with this video';
  chatBtn.setAttribute('aria-label', chatBtn.title);
  addPlayerIcon(chatBtn, 'M4 3h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 4v-4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zm2 5v2h12V8zm0 4v2h8v-2z');
  chatBtn.addEventListener('click', openVideoChat);

  const settingsBtn = document.querySelector('.ytp-settings-button');
  if (settingsBtn && settingsBtn.parentNode === controls) {
    controls.insertBefore(btn, settingsBtn);
    controls.insertBefore(summaryBtn, settingsBtn);
    controls.insertBefore(chatBtn, settingsBtn);
  } else {
    controls.insertBefore(btn, controls.firstChild);
    controls.insertBefore(summaryBtn, controls.firstChild);
    controls.insertBefore(chatBtn, controls.firstChild);
  }
  console.log('AI Subtitles: Buttons injected successfully');
}

function addPlayerIcon(button, pathData) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '24');
  svg.setAttribute('height', '24');
  svg.setAttribute('fill', 'currentColor');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', pathData);
  svg.appendChild(path);
  button.appendChild(svg);
}

function openVideoChat() {
  let panel = document.getElementById('fala-chat-panel');
  if (panel) { panel.hidden = !panel.hidden; return; }
  chatVideoId = getVideoId(location.href);
  panel = document.createElement('section');
  panel.id = 'fala-chat-panel';
  panel.setAttribute('aria-label', 'Chat with this video');
  const header = document.createElement('header');
  const heading = document.createElement('div');
  const title = document.createElement('strong');
  title.textContent = 'Chat with this video';
  const subtitle = document.createElement('span');
  subtitle.textContent = 'Ask about what you are watching';
  heading.append(title, subtitle);
  const close = document.createElement('button');
  close.type = 'button'; close.className = 'fala-chat-close'; close.setAttribute('aria-label', 'Close chat'); close.textContent = '×';
  header.append(heading, close);
  const messages = document.createElement('div');
  messages.className = 'fala-chat-messages'; messages.setAttribute('role', 'log'); messages.setAttribute('aria-live', 'polite');
  const hint = document.createElement('p'); hint.className = 'fala-chat-hint'; hint.textContent = 'Ask a question about the video. YouTalk uses its transcript to answer.'; messages.append(hint);
  const status = document.createElement('div'); status.className = 'fala-chat-status'; status.setAttribute('role', 'status');
  const form = document.createElement('form'); form.className = 'fala-chat-form';
  const label = document.createElement('label'); label.className = 'fala-chat-label'; label.htmlFor = 'fala-chat-input'; label.textContent = 'Your question';
  const input = document.createElement('textarea'); input.id = 'fala-chat-input'; input.rows = 2; input.maxLength = 8000; input.placeholder = 'What would you like to know?'; input.required = true;
  const submit = document.createElement('button'); submit.type = 'submit'; submit.textContent = 'Send';
  form.append(label, input, submit);
  panel.append(header, messages, status, form);
  const parent = document.querySelector('#secondary-inner') || document.querySelector('#below') || document.body;
  parent.prepend(panel);
  panel.querySelector('.fala-chat-close').addEventListener('click', () => { panel.hidden = true; });
  panel.querySelector('.fala-chat-form').addEventListener('submit', (event) => { event.preventDefault(); sendVideoChat(panel); });
  panel.querySelector('textarea').focus();
  panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

async function sendVideoChat(panel) {
  const input = panel.querySelector('textarea');
  const question = input.value.trim();
  if (!question || chatPort) return;
  const videoId = chatVideoId;
  const button = panel.querySelector('button[type=submit]');
  const status = panel.querySelector('.fala-chat-status');
  const messages = panel.querySelector('.fala-chat-messages');
  input.disabled = true;
  button.disabled = true;
  status.textContent = 'Preparing the video transcript…';
  const turn = document.createElement('p');
  turn.className = 'fala-chat-user';
  turn.textContent = question;
  messages.appendChild(turn);
  input.value = '';
  let activePort = null;
  try {
    const settings = await chrome.storage.local.get([
      'provider',
      'openaiApiKey',
      'geminiApiKey',
      'anthropicApiKey',
      'groqApiKey',
      'deepseekApiKey',
      'openrouterApiKey',
      'customApiKey',
      'baseUrl',
      'summarizationModel',
    ]);
    const provider = settings.provider || 'groq';
    const keyMap = {
      openai: settings.openaiApiKey,
      gemini: settings.geminiApiKey,
      anthropic: settings.anthropicApiKey,
      groq: settings.groqApiKey,
      deepseek: settings.deepseekApiKey,
      openrouter: settings.openrouterApiKey,
      custom: settings.customApiKey,
    };
    const apiKey = keyMap[provider] || '';
    if (!apiKey && provider !== 'custom') throw new Error('Add your API key in the extension settings.');
    const segments = await getTranscript();
    hideProgress();
    if (getVideoId(location.href) !== videoId || !panel.isConnected) return;
    status.textContent = 'Thinking…';
    const port = chrome.runtime.connect({ name: 'fala-chat-port' });
    activePort = port;
    chatPort = port;
    const response = await new Promise((resolve, reject) => {
      const keepAlive = setInterval(() => port.postMessage({ action: 'ping' }), 10000);
      port.onMessage.addListener((message) => {
        if (message.action !== 'chat_result' && message.action !== 'error') return;
        clearInterval(keepAlive);
        if (message.action === 'error') reject(new Error(message.error));
        else resolve(message.data);
      });
      port.onDisconnect.addListener(() => { clearInterval(keepAlive); reject(new Error('Connection lost. Try again.')); });
      if (!settings.summarizationModel) throw new Error('Choose a summary & chat model in the extension settings.');
      port.postMessage({ action: 'chat', data: { provider, api_key: apiKey, base_url: settings.baseUrl || '', model: settings.summarizationModel, segments, messages: [...chatHistory, { role: 'user', content: question }] } });
    });
    if (getVideoId(location.href) !== videoId || !panel.isConnected) return;
    chatHistory.push({ role: 'user', content: question }, { role: 'assistant', content: response.answer });
    const answer = document.createElement('p');
    answer.className = 'fala-chat-answer';
    answer.textContent = response.answer;
    messages.appendChild(answer);
    status.textContent = response.truncated ? 'Long video: answer uses selected transcript excerpts.' : '';
  } catch (error) {
    if (panel.isConnected) { status.textContent = error.message; input.value = question; turn.remove(); }
  } finally {
    hideProgress();
    if (activePort && chatPort === activePort) { activePort.disconnect(); chatPort = null; }
    input.disabled = false;
    button.disabled = false;
    if (panel.isConnected) messages.scrollTop = messages.scrollHeight;
  }
}

async function handleSubtitleButtonClick() {
  if (cachedSubtitles) {
    toggleSubtitleVisibility();
  } else {
    await generateSubtitles();
  }
}

async function handleSummaryButtonClick() {
  await generateSummary();
}

async function generateSummary() {
  const btn = document.getElementById('ai-summary-btn');
  if (btn) {
    btn.disabled = true;
    btn.style.opacity = 0.3;
  }

  updateProgress('Checking settings...', 5, '', 'Generating Summary');

  if (isExtensionContextInvalid() || !chrome.storage || !chrome.storage.local) {
    showOverlay('Extension updated. Please refresh the page.', 5000);
    return;
  }

  try {
    const {
      provider,
      openaiApiKey,
      geminiApiKey,
      anthropicApiKey,
      groqApiKey,
      deepseekApiKey,
      openrouterApiKey,
      customApiKey,
      baseUrl,
      summaryLanguage,
      summarizationModel,
    } = await chrome.storage.local.get([
      'provider',
      'openaiApiKey',
      'geminiApiKey',
      'anthropicApiKey',
      'groqApiKey',
      'deepseekApiKey',
      'openrouterApiKey',
      'customApiKey',
      'baseUrl',
      'summaryLanguage',
      'summarizationModel',
    ]);

    console.log('AI Summary: Settings loaded:', {
      provider,
      summaryLanguage,
      summarizationModel,
    });

    const summaryKeyMap = {
      openai: openaiApiKey,
      gemini: geminiApiKey,
      anthropic: anthropicApiKey,
      groq: groqApiKey,
      deepseek: deepseekApiKey,
      openrouter: openrouterApiKey,
      custom: customApiKey,
    };
    const apiKey = summaryKeyMap[provider || 'groq'] || '';

    if (!apiKey && provider !== 'custom') {
      hideProgress();
      showOverlay('Please set your API Key in the extension settings.', 5000);
      if (btn) {
        btn.disabled = false;
        btn.style.opacity = 1;
      }
      return;
    }

    const videoUrl = window.location.href;
    const videoId = getVideoId(videoUrl);

    // Check for cached summary
    if (videoId && summaryLanguage) {
      const cachedSummary = await getCachedSummary(videoId, summaryLanguage);
      if (cachedSummary) {
        hideProgress();
        showSummary(cachedSummary);
        showOverlay('Cached Summary Loaded!', 2000);
        if (btn) {
          btn.disabled = false;
          btn.style.opacity = 1;
        }
        return;
      }
    }

    updateProgress('Checking cache...', 8, '', 'Generating Summary');

    updateProgress('Loading YouTube transcript...', 10, '', 'Generating Summary');
    const segments = await getTranscript();
    const port = chrome.runtime.connect({ name: 'summary-port' });

    const keepAliveInterval = setInterval(() => {
      port.postMessage({ action: 'ping' });
    }, 10000);

    port.onMessage.addListener((response) => {
      if (response.action === 'progress') {
        const stageMessages = {
          initializing: 'Initializing...',
          cached: 'Using cached transcription...',
          downloading: 'Downloading...',
          transcribing: 'Transcribing for summary...',
          summarizing: 'Generating Summary...',
          complete: 'Complete!',
        };

        updateProgress(
          stageMessages[response.stage] || response.stage,
          response.progress,
          response.details || '',
          'Generating Summary'
        );
      } else if (response.action === 'summary_result') {
        clearInterval(keepAliveInterval);
        port.disconnect();

        if (!response.success) {
          hideProgress();
          console.error(response.error);
          showOverlay(`Error: ${response.error}`, 5000);
          if (btn) {
            btn.disabled = false;
            btn.style.opacity = 1;
          }
          return;
        }

        hideProgress();

        if (response.data.summary) {
          showSummary(response.data);

          // Cache the summary (fire and forget)
          if (videoId && summaryLanguage) {
            setCachedSummary(videoId, summaryLanguage, response.data).catch((err) => {
              console.warn('AI Summary: Failed to cache summary:', err);
            });
          }
        }

        showOverlay('Summary Ready!', 2000);

        if (btn) {
          btn.disabled = false;
          btn.style.opacity = 1;
        }
      } else if (response.action === 'error') {
        clearInterval(keepAliveInterval);
        port.disconnect();
        hideProgress();
        console.error(response.error);

        let errorMessage = response.error;
        if (errorMessage.includes('503') || errorMessage.includes('API connection')) {
          errorMessage =
            'API connection failed.\n\nPossible causes:\n• Invalid API key\n• Rate limit exceeded\n• Network issues';
        } else if (errorMessage.includes('400') || errorMessage.includes('validation')) {
          errorMessage = 'Invalid request configuration.\nCheck your settings and try again.';
        } else if (errorMessage.includes('401') || errorMessage.includes('authentication')) {
          errorMessage = 'Authentication failed.\n\nCheck your API key in extension settings.';
        }

        showOverlay(`Error: ${errorMessage}`, 8000);
        if (btn) {
          btn.disabled = false;
          btn.style.opacity = 1;
        }
      }
    });

    port.postMessage({
      action: 'summarize',
      data: {
        video_url: videoUrl,
        segments,
        duration: document.querySelector('video')?.duration || 0,
        api_key: apiKey,
        base_url: baseUrl || '',
        summary_language: summaryLanguage || 'en',
        summarization_model: summarizationModel || 'gpt-5-mini',
        provider: provider || 'openai',
      },
    });

    console.log('AI Subtitles: Sending summary request to AI provider');

    port.onDisconnect.addListener(() => {
      clearInterval(keepAliveInterval);
      if (chrome.runtime.lastError) {
        console.error('Port disconnected:', chrome.runtime.lastError);
        hideProgress();
        showOverlay('Connection lost. Please try again.', 5000);
        if (btn) {
          btn.disabled = false;
          btn.style.opacity = 1;
        }
      }
    });
  } catch (err) {
    hideProgress();
    console.error(err);
    let errorMessage = err.message;

    showOverlay(`Error: ${errorMessage}`, 5000);

    if (btn) {
      btn.disabled = false;
      btn.style.opacity = 1;
    }
  }
}

function toggleSubtitleVisibility() {
  const btn = document.getElementById('ai-subtitle-btn');
  const container = document.getElementById('ai-subtitle-container');

  if (!container) return;

  subtitlesVisible = !subtitlesVisible;

  if (subtitlesVisible) {
    startSubtitleDisplay(cachedSubtitles);
    if (btn) {
      btn.style.opacity = 1;
      btn.title = 'Hide AI Subtitles';
    }
    showOverlay('Subtitles Visible', 1000);
  } else {
    if (subtitleInterval) {
      clearInterval(subtitleInterval);
      subtitleInterval = null;
    }
    container.style.display = 'none';
    if (btn) {
      btn.style.opacity = 0.6;
      btn.title = 'Show AI Subtitles';
    }
    showOverlay('Subtitles Hidden', 1000);
  }
}

async function generateSubtitles() {
  const btn = document.getElementById('ai-subtitle-btn');
  if (btn) {
    btn.disabled = true;
    btn.style.opacity = 0.3;
  }

  // Check for cached subtitles
  const videoId = getVideoId(window.location.href);
  if (videoId) {
    const cachedVtt = await getCachedSubtitles(videoId);
    if (cachedVtt) {
      const cues = parseVTT(cachedVtt);
      cachedSubtitles = cues;
      subtitlesVisible = true;
      startSubtitleDisplay(cues);
      hideProgress();
      showOverlay('Cached Subtitles Loaded!', 2000);
      if (btn) {
        btn.disabled = false;
        btn.style.opacity = 1;
        btn.title = 'Hide AI Subtitles';
      }
      return;
    }
  }

  updateProgress('Checking settings...', 5, '', 'Generating Subtitles');

  if (isExtensionContextInvalid() || !chrome.storage || !chrome.storage.local) {
    showOverlay('Extension updated. Please refresh the page.', 5000);
    return;
  }

  try {
    const {
      provider,
      openaiApiKey,
      geminiApiKey,
      anthropicApiKey,
      groqApiKey,
      deepseekApiKey,
      openrouterApiKey,
      customApiKey,
      baseUrl,
      targetLanguage,
      transcriptionModel,
      translationModel,
    } = await chrome.storage.local.get([
      'provider',
      'openaiApiKey',
      'geminiApiKey',
      'anthropicApiKey',
      'groqApiKey',
      'deepseekApiKey',
      'openrouterApiKey',
      'customApiKey',
      'baseUrl',
      'targetLanguage',
      'transcriptionModel',
      'translationModel',
    ]);

    const subKeyMap = {
      openai: openaiApiKey,
      gemini: geminiApiKey,
      anthropic: anthropicApiKey,
      groq: groqApiKey,
      deepseek: deepseekApiKey,
      openrouter: openrouterApiKey,
      custom: customApiKey,
    };
    const apiKey = subKeyMap[provider || 'groq'] || '';

    console.log('AI Subtitles: Settings loaded:', {
      provider,
      apiKey: apiKey ? '***' : 'missing',
      baseUrl,
      targetLanguage,
      transcriptionModel,
      translationModel,
    });

    if (!apiKey && provider !== 'custom') {
      hideProgress();
      showOverlay('Please set your API Key in the extension settings.', 5000);
      if (btn) {
        btn.disabled = false;
        btn.style.opacity = 1;
      }
      return;
    }

    const videoUrl = window.location.href;

    updateProgress('Checking cache...', 8, '', 'Generating Subtitles');

    updateProgress('Loading YouTube transcript...', 10, '', 'Generating Subtitles');
    const segments = await getTranscript();
    const port = chrome.runtime.connect({ name: 'transcription-port' });

    const keepAliveInterval = setInterval(() => {
      port.postMessage({ action: 'ping' });
    }, 10000);

    let progressStage = 'downloading';
    let progressValue = 15;

    port.onMessage.addListener((response) => {
      if (response.action === 'progress') {
        progressValue = response.progress;
        progressStage = response.stage;

        const stageMessages = {
          initializing: 'Initializing...',
          cached: 'Using cached transcription...',
          downloading: 'Downloading...',
          transcribing: 'Transcribing with AI...',
          translating: 'Translating Subtitles...',
          summarizing: 'Generating Summary...',
          complete: 'Complete!',
        };

        updateProgress(
          stageMessages[progressStage] || progressStage,
          progressValue,
          response.details || '',
          'Generating Subtitles'
        );
      } else if (response.action === 'transcription_result') {
        clearInterval(keepAliveInterval);
        port.disconnect();

        if (!response.success) {
          hideProgress();
          console.error(response.error);
          showOverlay(`Error: ${response.error}`, 5000);
          if (btn) {
            btn.disabled = false;
            btn.style.opacity = 1;
          }
          return;
        }

        const cues = parseVTT(response.data.vtt);

        // Cache the subtitles
        if (videoId) {
          setCachedSubtitles(videoId, response.data.vtt);
        }

        cachedSubtitles = cues;
        subtitlesVisible = true;
        startSubtitleDisplay(cues);
        hideProgress();

        if (response.data.summary) {
          showSummary(response.data.summary);
        } else {
          showOverlay('Subtitles Ready!', 2000);
        }

        if (btn) {
          btn.disabled = false;
          btn.style.opacity = 1;
          btn.title = 'Hide AI Subtitles';
        }
      } else if (response.action === 'error') {
        clearInterval(keepAliveInterval);
        port.disconnect();
        hideProgress();
        console.error(response.error);

        let errorMessage = response.error;
        if (errorMessage.includes('503') || errorMessage.includes('API connection')) {
          errorMessage =
            'API connection failed.\n\nPossible causes:\n• Invalid API key\n• Rate limit exceeded\n• Network issues\n\nCheck your API key in extension settings.';
        } else if (errorMessage.includes('400') || errorMessage.includes('validation')) {
          errorMessage = 'Invalid request configuration.\n\nCheck your settings and try again.';
        } else if (errorMessage.includes('401') || errorMessage.includes('authentication')) {
          errorMessage = 'Authentication failed.\n\nCheck your API key in extension settings.';
        }

        showOverlay(`Error: ${errorMessage}`, 8000);
        if (btn) {
          btn.disabled = false;
          btn.style.opacity = 1;
        }
      }
    });

    port.postMessage({
      action: 'transcribe',
      data: {
        video_url: videoUrl,
        segments,
        duration: document.querySelector('video')?.duration || 0,
        api_key: apiKey,
        base_url: baseUrl || '',
        target_language: targetLanguage || 'en',
        transcription_model: transcriptionModel || 'whisper-1',
        translation_model: translationModel || 'gpt-5-nano',
        provider: provider || 'openai',
      },
    });

    console.log('AI Subtitles: Sending request to AI provider');

    port.onDisconnect.addListener(() => {
      clearInterval(keepAliveInterval);
      if (chrome.runtime.lastError) {
        console.error('Port disconnected:', chrome.runtime.lastError);
        hideProgress();
        showOverlay('Connection lost. Please try again.', 5000);
        if (btn) {
          btn.disabled = false;
          btn.style.opacity = 1;
        }
      }
    });
  } catch (err) {
    hideProgress();
    console.error(err);
    let errorMessage = err.message;

    showOverlay(`Error: ${errorMessage}`, 5000);

    if (btn) {
      btn.disabled = false;
      btn.style.opacity = 1;
    }
  }
}

function startSubtitleDisplay(cues) {
  const video = document.querySelector('video');
  if (!video) return;

  let container = document.getElementById('ai-subtitle-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'ai-subtitle-container';
    const videoContainer = document.querySelector('#movie_player');
    if (videoContainer) {
      videoContainer.appendChild(container);
    } else {
      document.body.appendChild(container);
    }
  }

  if (subtitleInterval) clearInterval(subtitleInterval);

  if (chrome.storage && chrome.storage.local) {
    chrome.storage.local.get(['subtitlePosition', 'subtitleSize'], (settings) => {
      const position = settings.subtitlePosition || 10;
      const size = settings.subtitleSize || 24;
      container.style.bottom = `${position}%`;
      container.style.fontSize = `${size}px`;
    });
  }

  subtitleInterval = setInterval(() => {
    const time = video.currentTime;
    const activeCue = cues.find((c) => time >= c.start && time <= c.end);

    if (activeCue) {
      container.textContent = activeCue.text;
      container.style.display = 'block';
    } else {
      container.style.display = 'none';
    }
  }, 100);
}

function cleanup() {
  clearSubtitleState();
  if (observer) {
    observer.disconnect();
    observer = null;
  }
  if (injectionInterval) {
    clearInterval(injectionInterval);
    injectionInterval = null;
  }
}

let observer = null;
let injectionInterval = null;

// Observer to handle navigation (SPA)
observer = new MutationObserver(() => {
  checkVideoChange();
  injectButton();
});

observer.observe(document.body, { childList: true, subtree: true });

// Robust injection interval
injectionInterval = setInterval(() => {
  checkVideoChange();
  injectButton();
}, 2000);

// Clean up on page hide (modern replacement for unload)
window.addEventListener('pagehide', cleanup);

// Initial check and cache cleanup
currentVideoUrl = window.location.href;
injectButton();

// Listen for messages from popup
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'clear-local-state') {
    console.log('AI Subtitles: Clearing local state as requested by popup');
    clearSubtitleState();
    showOverlay('Cache Cleared! Ready to regenerate.', 2000);
    sendResponse({ success: true });
  }
});

// Clean expired cache on startup (10% chance)
if (Math.random() < 0.1) {
  clearExpiredCache();
}
