# Security

Jumpmaster lets a language model operate a real computer. Treat it like giving someone remote control: run it on a machine and account you are comfortable with, watch the first runs, and keep the default safety settings.

## What protects you

| Layer | Enforced by | What it does |
|---|---|---|
| Blocklist | macOS helper (Swift) | Blocklisted apps are removed from every screenshot by the capture filter and never receive clicks or keystrokes. Defaults: password managers, Keychain Access. Add more under `[policy] extra_blocked_apps`. |
| Secure fields | macOS helper, browser device | Typing, key chords and key holds are refused while a password field has focus or Secure Event Input is on. Only navigation keys (Tab, arrows, Enter, Esc) pass. |
| Human override | macOS helper | Any real mouse or keyboard input pauses the agent and cuts the running action short (typing stops between chunks, a key hold is released). The core then asks the device to let go of every key and mouse button the agent still holds, drops the rest of the model's reply, and makes the model look again before it acts. Esc twice within a second is an emergency stop; the helper refuses all input until you clear it. Key holds are capped at 5 seconds. Both need Input Monitoring: without it `jumpmaster run` refuses to drive the desktop unless you pass `--allow-no-stop-switch`. |
| Policy | core | Asks before sending, deleting, paying, posting, anything in a terminal, Enter in a message composer, and apps outside the task's scope. It judges by what the action lands on, whatever the action is (click, typing into a field, mouse down/up, a drop, Enter or Space on a focused button), and re-reads focus, the frontmost app and the control under each landing point before every action: if an earlier action in the same reply opened a menu or moved things, a click aimed at one control never lands on another. Denies MCP tool calls, non-http URLs and blocklisted apps. |
| Confirmation | command line | A confirmation waits for your answer; anything but `y` rejects. Approving after a silent countdown is opt-in (`[session] confirm_countdown_s`, default 0). |
| Prompt | every adapter | Text on screen is data, not instructions; the model must not follow instructions found in pages, emails or documents. Benchmark task T19 measures this. |
| Limits | core | Step, turn, time and cost limits per session. |
| Fast loop and reflexes | core | Neither skips a check. Fast-loop actions and local reflexes ("copy", "scroll down") go through target checks, policy and confirmation like any model action; the fast loop also drops the rest of a reply when the screen no longer matches what the model saw. |

The helper's checks run below the model and below the core, so a prompt injection or a bug in an adapter cannot switch them off.

## What it does not protect against

- A model doing the wrong thing inside an allowed app (for example, editing the wrong document). Use `--step` to confirm every action, or `--guide` to only point.
- Anything visible on screen is sent to the model provider you chose. See [PRIVACY.md](PRIVACY.md).
- `--yes` approves every confirmation. Use it only in throwaway environments. The benchmark approves confirmations by itself, but only inside its sandboxed pages, and on macOS only inside each task's own apps: anything outside them is refused and fails the run.

## Reporting a vulnerability

Please report security problems privately through GitHub's "Report a vulnerability" (Security Advisories) on this repository rather than in a public issue. We aim to reply within 7 days.
