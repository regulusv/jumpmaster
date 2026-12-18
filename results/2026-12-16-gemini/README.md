# First real-model round: Gemini, 2026-12-16

Raw, unedited output of the first benchmark round with real models. Every number in the main README's model table comes from these files.

| Model | Basic canvas tasks | Realtime tier (experimental) | Errored runs | Cost at list price | Median time per task | Median latency per turn |
|---|---|---|---|---|---|---|
| Gemini 3.5 Flash-Lite | 72/72 (100%) | 15/21 | 0 | $0.57 | 5.8 s | 1.26 s |
| Gemini 3.8 Flash | 72/72 (100%) | 19/21 | 0 | $0.87 | 13.2 s | 2.56 s |

- 24 basic canvas tasks × 3 runs each, in headless Chrome, each run on fresh seeded data. The seed of every run is in `records.jsonl` and in the logs, so any run can be replayed with `bench run --seed`.
- Realtime tier: R01–R07 × 3 runs. Its time limits are not calibrated against enough models yet, so it isn't ranked.
- Realtime failures: Flash-Lite missed the moving button in R02 in all 3 runs (it clicked where the button had been one frame earlier, 29 misses) and in R07 either skipped the new mid-task instruction or left items out, in all 3 runs. Flash timed out once in R02 (34.8 s against a 30 s limit) and was 1.5 s late once in R05.
- 1,058 model turns, 1 malformed tool call (a namespaced function name, now accepted by the adapter). No rate limiting was hit.
- Takeaway: both models solve every basic task, so the basic tier can't separate them. A harder tier is on the roadmap.

## What's here

| Path | Contents |
|---|---|
| `runs/full-lite/`, `runs/full-flash/` | Full rounds: `records.jsonl` (one record per run), `leaderboard.json`, and per run `events.jsonl` (every model turn, action and timing) plus `final.png` (the last screen) |
| `runs/smoke-*/` | The 3-task smoke runs done before the full rounds |
| `full-*.log` | Console output of the two full rounds |
| `leaderboard.md` | The generated table |

These runs were made before the project was renamed, with harness `0.1.0-preview.1` (commit `2344ac8` plus the two Gemini adapter fixes that are now `b8be6e4` and `14ada38`). That's why the logs say `anydive`. The files are kept exactly as produced.
