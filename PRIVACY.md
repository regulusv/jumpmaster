# Privacy

Jumpmaster has no server and collects no telemetry.

- **Screenshots and the accessibility summary** of the screen go to the model provider you configured (Anthropic, OpenAI, Google, DeepSeek, …), under that provider's terms. With a local model (Ollama, LM Studio) nothing leaves your machine. Blocklisted apps never appear in screenshots.
- **API keys** are read from environment variables or the macOS Keychain. They are never written to config files or logs.
- **Logs** are JSONL files in `~/.jumpmaster/logs` (permissions 0600). They hold actions and model text, not images; typed text is replaced by its length. Set `[log] enabled = false` to turn them off.
- **Benchmark runs** write full records (including typed text and the final screenshot) to the folder you choose. Practice pages hold no personal data; check macOS task folders before publishing records.
