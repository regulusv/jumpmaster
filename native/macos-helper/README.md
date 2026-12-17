# jumpmaster-helper (macOS)

The only part of Jumpmaster that sees the screen and moves the mouse. It speaks [device protocol 1.1](../../docs/device-protocol.md) on stdio and never uses the network.

## Build

Requires macOS 14+ and the Xcode command line tools.

```sh
swift build -c release
.build/release/jumpmaster-helper --blocked-apps "1Password,Keychain Access"   # the CLI starts it for you
```

## Permissions

Grant these to the app that runs the helper (your terminal, or the Jumpmaster app later) in System Settings → Privacy & Security:

| Permission | Needed for |
|---|---|
| Screen Recording | screenshots (ScreenCaptureKit) |
| Accessibility | element list, clicking and typing |
| Input Monitoring | pausing when you touch the mouse or keyboard, double-Esc emergency stop |

`jumpmaster doctor` shows which are missing.

## What it enforces

- Blocklisted apps (by name or bundle id) are excluded from capture and never receive input.
- Typing is refused into secure text fields and while Secure Event Input is on.
- Synthetic events carry a marker; any other input counts as the human and is reported as `human_input`.
- Two Esc presses within a second trigger an emergency stop; input is refused until `clearEmergencyStop`.
- When you take over, the core sends `release_all`: the helper lets go of any mouse button the agent pressed with `mouse_down` and still holds (clicks, drags and key presses always let go by themselves). A button you are physically holding at that moment is left alone, so your own drag is not cut; your release ends it. Not tested on a Mac yet.

## Status

This preview's Swift code has not been compiled in CI yet (the M1 work was done on Linux). Expect small fixes on the first build; the TypeScript side of the protocol is covered by tests against the fake device.
