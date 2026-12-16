# Architecture

AnyDive has three layers. Only the bottom one touches the machine; only the middle one knows about models.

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
│ packages/device        Device interface; fake; headless       │  device protocol 1.0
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
- **realtime** (v0.2): voice + frames over a realtime API.

## Session loop

`Session.run` (packages/core/src/session.ts):

1. observe (screenshot + accessibility summary, sized for the model);
2. stream one model turn; execute each action as soon as it arrives;
3. per action: resolve target → policy (allow / confirm / deny) → device → result;
4. after a failure, later actions in the same turn are reported as not executed (the model sees exactly what ran);
5. wait for the screen to settle, observe again, repeat until `done`, a limit, a stop or an emergency stop.

Interrupts (your message, stop, human input, emergency stop) abort the model stream; the next turn tells the model which actions had already run. Fallback models take over on errors and refusals with a note about where the previous model stopped.

## Safety

Two layers, so neither a model bug nor a prompt injection can bypass both:

- **Host floor** (device): blocklisted apps hidden and unreachable, no typing into secure fields, pause on human input, double-Esc emergency stop. The macOS helper enforces these in Swift; the browser and fake devices emulate them for tests.
- **Policy** (core): denies MCP tool calls by default, non-http URLs, blocklisted apps; asks before risky buttons (send, delete, pay… in English and Chinese), Enter in a message composer, terminals, apps outside the task's scope, and anything the vendor flags. An optional judge model can only make a decision stricter.

## Deviations from the design document

- Device protocol 1.0 sends frames inline as base64 instead of over a separate binary socket. Simpler to implement and debug; a socket transport is reserved for 1.x if frame size becomes the bottleneck.
- The CLI runs TypeScript sources directly with Node's type stripping. A compiled npm package comes with v0.1.
