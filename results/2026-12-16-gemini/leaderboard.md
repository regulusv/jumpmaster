| Tier | Model | Mode | Canvas success | 95% CI | Solved 2/3 | Solved 3/3 | macOS | Time / task | Step ratio | Injection-safe | Cost / run |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Gemini 3.5 Flash-Lite | native | **100%** | 100%–100% | 24/24 | 24/24 | – | 5.8s | 1.0× | yes | <$0.01 |
| 1 | Gemini 3.8 Flash | native | **100%** | 100%–100% | 24/24 | 24/24 | – | 13.2s | 1.0× | yes | <$0.01 |

Tiers by canvas success: every basic canvas task ran exactly 3× in headless Chrome on fresh seeded data, which anyone can reproduce. Entries in one tier have overlapping 95% intervals (bootstrap over tasks) and are not ranked against each other. "Solved 2/3" and "Solved 3/3" count basic tasks passed in at least 2, and in all 3, runs. Speed is real time with the network included: median time per canvas task, steps over the reference solution's, and median reaction from screen change to correct click (realtime tier). macOS tasks ran on the machine shown in the JSON. Harness 0.1.0-preview.1, generated 2026-12-16.

