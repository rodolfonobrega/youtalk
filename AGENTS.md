# YouTalk development guidance

<!-- CODEGRAPH_START -->
## CodeGraph

If `.codegraph/` exists, use `codegraph_explore` (or `codegraph explore`) before text search when locating or understanding code. Do not create an index unless asked.
<!-- CODEGRAPH_END -->

YouTalk is a browser extension for YouTube transcripts, translated subtitles, summaries, and chat. It uses browser APIs and calls the user's configured AI provider directly; no backend is required.

## Development

- Load `extension/` as an unpacked extension in Chrome or Brave.
- Run `npm ci`, `npm run lint`, and `node --test tests-js/*.test.cjs` for development checks.
- `extension/content.js` handles the YouTube page, transcript extraction, audio capture, and player UI.
- `extension/background.js` calls AI providers; `browser-core.js` contains shared helpers.
- `extension/popup.html` and `popup.js` provide settings; store configuration in `chrome.storage.local`.

Use ES2021, two-space indentation, single quotes, and semicolons. Keep provider credentials out of logs and repository files. Treat video transcripts, page content, and model responses as untrusted data. Clean up media streams, timers, and ports. Preserve support for subtitle translation, audio fallback, summaries, and chat when making changes.
