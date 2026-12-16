import { describe, expect, it } from "vitest";
import { ModelRegistry } from "../src/index.ts";

describe("model registry", () => {
  it("accepts a config-only OpenAI-compatible model with nested snake_case tables", () => {
    // What smol-toml produces for the [models."myprovider:my-vision-model"] table in docs/adding-a-model.md.
    const raw = {
      adapter: "openai-compatible",
      base_url: "https://api.example.com/v1",
      api_key_env: "MYPROVIDER_API_KEY",
      input_modalities: ["text", "image"],
      action_interfaces: ["function-calling"],
      coordinate_space: "normalized-1000",
      image: { max_long_edge: 1920, preferred_long_edge: 1280 },
      pricing: { input_per_m_tok: 0.5, output_per_m_tok: 1.5, as_of: "2026-12-16" },
    };
    const reg = new ModelRegistry();
    reg.applyUserEntry("myprovider:my-vision-model", raw);
    const m = reg.resolve("myprovider:my-vision-model");
    expect(m).toMatchObject({ baseUrl: "https://api.example.com/v1", apiKeyEnv: "MYPROVIDER_API_KEY", coordinateSpace: "normalized-1000", status: "user" });
    expect(m.image).toMatchObject({ maxLongEdge: 1920, preferredLongEdge: 1280 });
    expect(m.pricing).toMatchObject({ inputPerMTok: 0.5, outputPerMTok: 1.5 });
  });

  it("lets an unknown model of a known provider inherit its endpoint, marked unverified", () => {
    const m = new ModelRegistry().resolve("qwen:qwen3-vl-max");
    expect(m).toMatchObject({ provider: "qwen", status: "unverified" });
    expect(m.baseUrl).toContain("dashscope");
    expect(m.pricing).toBeUndefined();
  });
});
