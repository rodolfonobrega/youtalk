<p align="center"><img src="docs/images/youtalk-youtube-cover.png" alt="YouTalk — Chat with YouTube videos" /></p>

# YouTalk

**Tired of YouTube's stiff auto-translate and scrubbing through hour-long videos?**

YouTalk drops directly into YouTube as a lightweight browser extension — **no backend, no Python, no Docker, no server to run**. Plug in your own API key (or a local model) and get LLM-quality translated subtitles, clickable summaries, and a chat panel right beside the player.

![YouTalk dual subtitles, clickable summary, and video chat](docs/images/workflow.gif)

YouTalk pulls the video's transcript when available (and falls back to recording and transcribing the player's audio with your speech model when it is not). From there, **your chosen LLM** translates the subtitles naturally, builds a summary with clickable timestamps, and answers follow-up questions grounded in the video.

![YouTalk settings in the browser](docs/images/settings.png)

## What you can do

- **Subtitles translated by a real LLM — not YouTube auto-translate.** Context-aware translations in your language using Claude, GPT, Gemini, Groq, DeepSeek, OpenRouter, or a local model, instead of robotic word-by-word captions.
- **Ask the video instead of rewinding.** Open the chat panel beside the player to ask questions, check details, and follow up using the transcript as context.
- **Skip the fluff with clickable summaries.** Turn a long talk or tutorial into a concise Markdown summary and jump straight to the timestamps that matter.
- **Generate cleaner transcripts than YouTube's auto-captions.** No captions — or tired of YouTube mangling technical terms? Turn on **Always transcribe with my STT model** and YouTalk captures the player audio in short chunks for Whisper, GPT-4o Transcribe, or your chosen speech-to-text model (runs in real time).
- **Your models, your key, zero lock-in.** Browse live model lists from 7 providers — Groq, OpenAI, Google Gemini, Anthropic, DeepSeek, OpenRouter, or any OpenAI-compatible local/custom server — with no hardcoded lists and no middleman server.
- **Built to get out of the way.** 100% browser extension with Light, Dark, and Auto themes, adjustable subtitle size/position, and local caching so you never pay twice for the same video.

## Install

1. [Download the repository as a ZIP](https://github.com/rodolfonobrega/youtalk/archive/refs/heads/master.zip) and extract it, or clone it with Git.
2. Open `brave://extensions` in Brave or `chrome://extensions` in Chrome.
3. Enable **Developer mode**.
4. Click **Load unpacked** and select the **`extension`** folder inside the extracted repository. The `manifest.json` file is in that folder, not in the outer project folder.
5. Pin YouTalk to the toolbar so its settings are easy to find. After updating the files, reload YouTalk on the extensions page and refresh any open YouTube tabs.

You need a Chromium-based browser, an internet connection, and an API key for a supported provider. Provider usage may incur charges.

## Configure

![Choose an AI provider and add a key](docs/images/provider-settings.png)

1. Open YouTalk from the browser toolbar.
2. Choose **Groq**, **OpenAI**, **Google Gemini**, **Anthropic**, **DeepSeek**, **OpenRouter**, or **Custom / Local (OpenAI-compatible)**, then enter that provider's API key (optional for `localhost` / `127.0.0.1`). For OpenAI, Gemini, or custom endpoints, you can also override the Base URL.
3. The extension loads model lists from the provider. Select transcription, translation, and summary models, or enter an exact model ID in the corresponding field; the typed ID takes precedence over the dropdown. Use **Refresh model lists** to reload them.
4. Choose the subtitle and summary languages, switch between **Light**, **Dark**, or **Auto** theme in the header, and adjust subtitle size and position.
5. Click **Save Settings**.

The speech model must support audio transcription and the other models must support chat completions. Compatibility, model availability, rate limits, and prices depend on the provider.

OpenAI and Groq model lists are associated with the configured API key. OpenRouter's catalog is public; a listed model may still require additional account access. LiteLLM's public catalog supplies capability metadata and, if OpenAI or Groq is unavailable, an explicitly marked fallback list whose availability has not been verified. Models whose capabilities cannot be determined appear as unclassified.

## Use YouTalk

![Chat panel on YouTube](docs/images/chat-panel.png)

Open a YouTube video and use the YouTalk subtitle or summary button in the player controls. The first request retrieves the transcript, then translates or summarizes it with your selected model. Click the subtitle button again to hide or show the subtitles. Use the chat button to ask questions and follow up; the conversation is kept for the current video while the page is open. Chat uses your summary model. For very long transcripts, YouTalk selects excerpts and marks the answer as based on partial context.

If YouTube does not expose a transcript — or if you enable **Always transcribe with my STT model** in settings — YouTalk records the video's audio from the player. **Recording happens in real time**: keep the tab open and the video playing while it runs. YouTalk returns the player to its previous position afterward. Long videos therefore take at least as long as their playback duration, plus the time needed by the provider. Live streams and videos whose audio cannot be captured by the browser are not supported by this fallback.

Open settings and choose **Clear Cache** to discard saved transcripts, subtitles, and summaries.

## Privacy and costs

Your API key and cached results are stored in the browser's local extension storage. They are not encrypted by YouTalk. YouTalk sends transcript text to your chosen provider for translation, summaries, or chat; if audio capture is needed, it also sends recorded audio to that provider. When the YouTube interface changes, YouTalk may send a limited set of page element descriptions to the selected text model to locate the transcript controls. YouTube and your AI provider each have their own privacy policies and usage charges.

## Development

```bash
npm ci
npm run lint
node --test tests-js/*.test.cjs
```

## License

[MIT](LICENSE)
