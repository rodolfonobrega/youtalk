/* global module */
/* Helpers shared by the extension worker and tests. */
const BrowserCore = (() => {
  function timestamp(seconds) {
    const ms = Math.round(Math.max(0, seconds) * 1000);
    const h = String(Math.floor(ms / 3600000)).padStart(2, '0');
    const m = String(Math.floor(ms / 60000) % 60).padStart(2, '0');
    const s = String(Math.floor(ms / 1000) % 60).padStart(2, '0');
    return `${h}:${m}:${s}.${String(ms % 1000).padStart(3, '0')}`;
  }
  function toVtt(segments, duration) {
    return `WEBVTT\n\n${segments.map((segment, index) => {
      const end = segments[index + 1]?.start ?? (duration > segment.start ? duration : segment.start + 5);
      return `${timestamp(segment.start)} --> ${timestamp(end)}\n${segment.text.replace(/\n/g, ' ')}\n`;
    }).join('\n')}`;
  }
  function parseTranslations(content, length) {
    const data = JSON.parse(content.replace(/^```(?:json)?\s*|\s*```$/g, ''));
    if (!Array.isArray(data.translations) || data.translations.length !== length || data.translations.some((x) => typeof x !== 'string' || !x.trim())) throw new Error('Invalid translation response');
    return data.translations;
  }
  return { toVtt, parseTranslations };
})();
if (typeof module !== 'undefined') module.exports = BrowserCore;
