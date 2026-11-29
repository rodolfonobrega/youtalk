# Contributing to YouTalk

For a bug report, describe the browser and operating system, the steps to reproduce, and what you expected to happen. Remove API keys and other private information from logs and screenshots.

To contribute a change:

1. Fork the repository and create a branch.
2. Install development dependencies with `npm ci`.
3. Load the `extension/` folder as an unpacked extension in Chrome or Brave.
4. Run `npm run lint` and `node --test tests-js/*.test.cjs`.
5. Open a pull request describing the change and how you tested it.

See the [README](../README.md) for installation and configuration. The extension runs in the browser and sends requests directly to the configured AI provider.
