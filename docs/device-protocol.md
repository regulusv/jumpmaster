# Device protocol 1.1

The core talks to a device host (the macOS helper, or any other host) over stdio: newline-delimited JSON-RPC 2.0. The schemas are in `packages/protocol/src/device.ts` and are the source of truth.

Hosts never call models and never use the network.

## Methods

| Method | Params | Result |
|---|---|---|
| `hello` | `{ protocolVersion }` | `{ protocolVersion, kind, platform, displays[], capabilities, permissions }` |
| `observe` | `ObserveOptions` (frame, region, maxLongEdge, maxPixels, format, accessibility, maxElements, marks) | `Observation` (frame as base64, elements, cursor, focusedApp, changed) |
| `perform` | a `DeviceAction` (all coordinates in screen points) | `{ ok, code?, message?, element? }` |
| `elementAt` | `{ x, y }` | `AxElement` or `null` |
| `waitForStable` | `{ timeoutMs, quietMs }` | `{ stable, waitedMs }` |
| `clearEmergencyStop` | `{}` | `null` (called only on the user's request) |
| `shutdown` | `{}` | `null`, then the host exits |

Notifications from the host: `{"jsonrpc":"2.0","method":"event","params":{…}}` with `human_input`, `emergency_stop`, `emergency_stop_cleared`, `screen_changed` or `log`.

1.1 adds one action, `{"type":"release_all"}`: let go of every key and mouse button this host is holding for the agent. The core sends it as soon as it sees `human_input`. A host must accept it while the user is active and during an emergency stop (it only ever releases). A host should not release a button the user is physically holding at that moment (that would end the user's own drag); the macOS helper checks the hardware button state and leaves such a button to the user. A 1.0 host answers `release_all` with an error; the core then reports the release as unconfirmed and the command line tells the user to check for a stuck key or button.

## Coordinates

Screen points in the global desktop space, origin top-left of the main display. A frame carries the `region` it shows, so `screen = region.origin + px * region.size / frame.size`. Model coordinate spaces (image pixels, 0–1000, 0–1) are converted in the core, never in the host.

## Refusal codes

`secure_field`, `blocked_app`, `estopped`, `human_active` are the safety floor and must be enforced by every host. `out_of_bounds`, `unsupported`, `not_found`, `permission_denied`, `internal` describe other failures. A refused action has no effect.

## Example

```
→ {"jsonrpc":"2.0","id":1,"method":"hello","params":{"protocolVersion":"1.1.0"}}
← {"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"1.0.0","kind":"macos",…}}
→ {"jsonrpc":"2.0","id":2,"method":"perform","params":{"type":"type","text":"hunter2"}}
← {"jsonrpc":"2.0","id":2,"result":{"ok":false,"code":"secure_field","message":"the focused field is a password field"}}
← {"jsonrpc":"2.0","method":"event","params":{"type":"emergency_stop","at":1797400000000,"source":"double_escape"}}
```

`jumpmaster device serve-fake` serves the fake device over this protocol, which is handy for testing a client. The 1.0 transport carries frames inline; a binary side channel is reserved for 1.x.
