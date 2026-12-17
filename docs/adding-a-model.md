# Adding a model

## OpenAI-compatible services: config only

Most providers (DeepSeek, Qwen/DashScope, Doubao/Ark, Kimi, GLM, OpenRouter, Ollama, LM Studio, vLLM…) speak the Chat Completions API. Add an entry to `~/.jumpmaster/config.toml`:

```toml
[models."myprovider:my-vision-model"]
adapter = "openai-compatible"
base_url = "https://api.example.com/v1"
api_key_env = "MYPROVIDER_API_KEY"
input_modalities = ["text", "image"]        # drop "image" for text-only models (text mode)
action_interfaces = ["function-calling"]    # or ["json-in-text"] for models without tool calling
coordinate_space = "image-pixels"           # or "normalized-1000" / "normalized-1"
image = { max_long_edge = 1920, preferred_long_edge = 1280 }
pricing = { input_per_m_tok = 0.5, output_per_m_tok = 1.5, as_of = "2026-12-16" }
```

Then `jumpmaster models` lists it, `jumpmaster run -m myprovider:my-vision-model "…"` uses it, and `jumpmaster bench run -m myprovider:my-vision-model` scores it. A model of a provider that is already built in only needs the ref: `jumpmaster run -m qwen:qwen3-vl-max` inherits the endpoint and is marked unverified.

Get the coordinate space right: it is the most common reason a vision model "misses". Run T01 and look at the final screenshot in the run folder.

## A new protocol: an adapter

Only when a vendor has its own computer-use protocol. An adapter implements `Pilot` (`packages/protocol/src/pilot.ts`): one streamed turn in, canonical actions out. Rules:

- import only `@jumpmaster/protocol` and the vendor's SDK;
- emit each action as soon as its arguments are complete;
- report usage and refusals; never execute anything;
- keep vendor history append-only if the vendor requires it.

Add a capability descriptor in `packages/providers/src/registry.ts` with `status: "unverified"`, and replay tests in `packages/providers/test` with recorded responses. The status becomes `verified` after the conformance tests pass against the live API and the recordings are refreshed from real traffic.
