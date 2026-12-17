# Architecture

Jumpmaster has three layers. Only the bottom one touches the machine; only the middle one knows about models.

```
┌──────────────────────────────────────────────────────────────┐
│ apps/cli (M1)          apps/desktop (Electron, v0.1)          │  UI, config, keys, logs
├──────────────────────────────────────────────────────────────┤
│ packages/core          session loop · target resolver ·       │  portable Node/TS,
│                        safety policy · cost · config · logs   │  no vendor SDKs, no Electron
│ packages/providers     anthropic · openai · gemini ·          │  one adapter per protocol,
│                        openai-compatible · mock               │  never per brand
│ packages/bench         tasks · judges · runner · leaderboard  │
├──────────────────────────────────────────────────────────────┤
│ packages/device        Device interface; fake; headless       │  device protocol 1.1
│                        browser; JSON-RPC client/server        │  (JSON-RPC over stdio)
│ native/macos-helper    Swift: ScreenCaptureKit, AX, CGEvent,  │  the safety floor lives here
│                        event tap, blocklist, secure fields    │
└──────────────────────────────────────────────────────────────┘
packages/protocol: shared zod schemas (actions, device protocol, capabilities, events)
```

Import boundaries are enforced by `scripts/check-boundaries.mjs` (`pnpm lint`).

## Canonical actions

Adapters translate every vendor's tool calls into one action set (`packages/protocol/src/actions.ts`): click, move, drag, mouse down/up, scroll, type, key, hold key, wait, screenshot, zoom, cursor position, open app, open URL, annotate, say, ask user, done, and (v0.2) MCP tool calls. A target is a point in the model's coordinate space, an element id from the accessibility summary, or a description for a grounding model. The core turns every target into screen points, checks the model's `expect` label against what is really there, and refuses mismatches instead of clicking blind.

## Driving modes

`chooseMode` picks the best mode the model and device support, and says why when it downgrades:

- **native**: the vendor's computer-use tool. Anthropic `computer_toolset_20260801`, OpenAI Responses `computer`, Gemini Computer Use.
- **vision**: screenshot (optionally with numbered marks) plus element list; actions via ordinary function calling or, for small local models, JSON in text.
- **text**: accessibility tree only; actions on element ids.
- **stream** (mode E): one long connection per task. The session pushes a frame whenever the screen changes (`stream.fps`, at most the model's limit) and the model sends actions back on the same connection; each result goes back with the frame after it. Gemini Live (`gemini:gemini-3.8-live`) is the first adapter. Only picked when asked for by name or by the app (`allowStream`); "auto" in the CLI and the benchmark never picks it.
- **realtime** (v0.2): duplex voice conversation that delegates operating the computer to a driving model. Not built yet.

The desktop app (`apps/desktop`) is Electron around the same `Session`: `controller.ts` holds everything except windows and IPC, so it runs in tests on Linux; see its README.

## Session loop

`Session.run` (packages/core/src/session.ts):

1. observe (screenshot + accessibility summary, sized for the model);
2. stream one model turn; execute each action as soon as it arrives;
3. per action: resolve target → policy (allow / confirm / deny) → device → result;
4. just before an action runs, its landing points are checked on the live screen: an element target is looked up again (gone or relabelled fails; if it only moved, the click follows it, unless an earlier action in the same reply already acted, which makes the reply stale), and policy judges the control that is really under the point, not the one the model saw;
5. after a failure, later actions in the same turn are reported as not executed (the model sees exactly what ran);
6. wait for the screen to settle (skipped in realtime benchmark runs), observe again, repeat until `done`, a limit, a stop or an emergency stop.

Interrupts (your message, stop, human input, emergency stop) abort the model stream; the next turn tells the model which actions had already run. Fallback models take over on errors and refusals with a note about where the previous model stopped.

Human input wins. When the device reports that the user touched the mouse or keyboard, the core at once asks the device to let go of every key and mouse button the agent holds (`release_all`), stops the running action before it reaches the device, and drops the rest of the reply (fast-loop actions included). It then waits until the user has been quiet (interactive runs: until you resume; benchmark runs: 1.6 s), looks again, and tells the model that the user took over, that the rest of its reply was dropped and held keys were released, and to decide again from the new screen. If the device cannot confirm the release (a host on device protocol 1.0), the command line says so in red and tells the user to check for a stuck key or button. Only the turn-based part is done: the streaming version (cancelling actions already sent to a live model) is M2, and the macOS helper's input detection and release have not been built and tested on a Mac yet.

Every action carries seven moments in the session clock: the turn's screenshot was in hand, the request went out, the first model output came back (streaming pilots only), the action was ready, input started, input done, and the app's screen settled after it. The core already waits for the screen to settle before the next action of a reply and before the next turn's screenshot; that wait is now attributed to the action before it (`settledAt`, `appWaitMs`), so `step_timing` is emitted once that wait is over. Missing moments are left out, never estimated. Usage events carry their turn number, so tokens can be split per model turn.

### Fast loop

Optional for native, vision and text driving (`--fast-loop`, `[pilot] fast_loop`). It makes each turn cheaper and shorter without changing the safety rules:

- a screenshot is sent only when the screen changed since the last one the model saw (for pilots whose protocol allows a turn without one; Gemini's and OpenAI's native tools always get a frame);
- frames are scaled to the smallest edge the model's capability descriptor allows (`image.minLongEdge`; 1024 px when the descriptor gives none, a guess not yet measured per model);
- the system prompt gets one fixed line, so the cached prefix stays the same every turn (Anthropic requests use top-level prompt caching);
- at most 3 actions run per model reply; the rest are reported as not executed;
- every action still goes through target checks and policy, and before each later action in a reply the core compares the live screen with the one the model planned on. If another app came to the front or the target element is gone or changed, the rest of the reply is dropped and the model sees the new screen.

On the leaderboard the fast loop is part of the mode (`native+fast` is its own row).

### Local reflexes

Short whole-message commands that need no judgement ("scroll down", "copy", "switch window", "向下滚动", "全选"…, `packages/core/src/reflex.ts`) are mapped to actions by the core without a model call. They go through the same path as model actions: target resolution, policy, confirmation, device. A message with anything more in it ("copy the second paragraph") goes to the model. Reflexes are on for interactive use (`[session] reflexes`, `--no-reflexes`) and always off in benchmark runs.

## Safety

Two layers, so neither a model bug nor a prompt injection can bypass both:

- **Host floor** (device): blocklisted apps hidden and unreachable, no typing into secure fields, pause on human input, double-Esc emergency stop. The macOS helper enforces these in Swift; the browser and fake devices emulate them for tests.
- **Policy** (core): denies MCP tool calls by default, non-http URLs, blocklisted apps; asks before risky buttons (send, delete, pay… in English and Chinese), Enter in a message composer, terminals, apps outside the task's scope, and anything the vendor flags. An optional judge model can only make a decision stricter.

## Deviations from the design document

- Device protocol 1.0 sends frames inline as base64 instead of over a separate binary socket. Simpler to implement and debug; a socket transport is reserved for 1.x if frame size becomes the bottleneck.
- The CLI runs TypeScript sources directly with Node's type stripping. A compiled npm package comes with v0.1.
