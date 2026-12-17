import AppKit
import Carbon.HIToolbox
import CoreGraphics
import Foundation

/// The host's safety floor. These checks run here, below the model and below the core, so a bug
/// or a prompt injection upstream cannot bypass them:
/// - blocklisted apps are invisible (capture filter) and never receive input;
/// - typing into a secure field (or while Secure Event Input is on) is refused;
/// - real human input pauses the session; double Esc is an emergency stop.
/// - input runs on a background queue and stops between chunks on e-stop or human input, so the
///   event tap on the main run loop keeps working during long typing or a key hold.
final class Safety {
    var blocked: Set<String> = []
    var humanQuietMs: Double = 1500
    private var lastEscape: Double = 0
    /// When the last human_input event went out (event tap, main thread only).
    private var lastReported: Double = 0
    // Written by the event tap (main thread), read by the input queue: guarded by `lock`.
    private let lock = NSLock()
    private var _estopped = false
    private var _lastHumanInput: Double = 0
    var estopped: Bool { locked { _estopped } }
    var lastHumanInput: Double { locked { _lastHumanInput } }

    private func locked<T>(_ f: () -> T) -> T {
        lock.lock()
        defer { lock.unlock() }
        return f()
    }

    /// Keys that only move focus or the caret. The same list as keysAllowedInSecureField in
    /// packages/protocol/src/keys.ts: anything else (letters, shift+a, cmd+v, space) is input.
    static let fieldSafeKeys: Set<String> = ["tab", "escape", "enter", "return", "up", "down", "left", "right", "home", "end", "pageup", "pagedown"]
    static let modifiers: Set<String> = ["cmd", "ctrl", "alt", "shift", "fn"]
    static func keysAllowedInSecureField(_ keys: [String]) -> Bool {
        keys.allSatisfy { modifiers.contains($0) || fieldSafeKeys.contains($0) }
    }

    /// Called by the input queue between chunks and sleeps. Throws as soon as the user hits the
    /// emergency stop or touches the mouse or keyboard after `since` (the action's start).
    func checkInterrupt(since: Double) throws {
        let (stop, human) = locked { (_estopped, _lastHumanInput) }
        if stop { throw DeviceError(code: "estopped", message: "emergency stop: input stopped") }
        if human > since { throw DeviceError(code: "human_active", message: "the user took over: input stopped") }
    }
    private var tap: CFMachPort?
    var emit: (([String: Any]) -> Void)?

    static func matches(_ name: String?, _ bundle: String?, in set: Set<String>) -> Bool {
        let lower = Set(set.map { $0.lowercased() })
        if let n = name?.lowercased(), lower.contains(n) { return true }
        if let b = bundle?.lowercased(), lower.contains(b) { return true }
        return false
    }

    func appIsBlocked(pid: pid_t?) -> Bool {
        guard let pid, let app = NSRunningApplication(processIdentifier: pid) else { return false }
        return Safety.matches(app.localizedName, app.bundleIdentifier, in: blocked)
    }

    func frontmostBlocked() -> String? {
        guard let f = NSWorkspace.shared.frontmostApplication else { return nil }
        return Safety.matches(f.localizedName, f.bundleIdentifier, in: blocked) ? (f.localizedName ?? f.bundleIdentifier) : nil
    }

    /// Called before every effectful action. `keys` is set for key and hold_key.
    func gate(effect: String, at point: CGPoint?, keys: [String] = [], ax: Accessibility) throws {
        if estopped { throw DeviceError(code: "estopped", message: "emergency stop is active; the user must clear it") }
        if nowMs() - lastHumanInput < humanQuietMs {
            throw DeviceError(code: "human_active", message: "the user is using the mouse or keyboard")
        }
        if let name = frontmostBlocked() { throw DeviceError(code: "blocked_app", message: "\(name) is on the blocklist") }
        if let p = point, let el = ax.element(at: p), appIsBlocked(pid: Accessibility.pid(el)) {
            throw DeviceError(code: "blocked_app", message: "the target belongs to a blocklisted app")
        }
        // Every keyboard action gets the same secure-field check; key chords pass only if they
        // are navigation keys (tab, arrows, enter...) that cannot put characters into the field.
        if effect == "type" || ((effect == "key" || effect == "hold_key") && !Safety.keysAllowedInSecureField(keys)) {
            if IsSecureEventInputEnabled() { throw DeviceError(code: "secure_field", message: "secure input is on (a password field has focus)") }
            if let f = Accessibility.focusedElement(), Accessibility.isSecure(f) {
                throw DeviceError(code: "secure_field", message: "the focused field is a password field")
            }
        }
    }

    func clearEstop() {
        locked { _estopped = false }
        emit?(["type": "emergency_stop_cleared", "at": nowMs()])
    }

    func triggerEstop(source: String) {
        let already = locked { () -> Bool in
            defer { _estopped = true }
            return _estopped
        }
        guard !already else { return }
        emit?(["type": "emergency_stop", "at": nowMs(), "source": source])
    }

    /// Listen-only event tap. Needs Input Monitoring permission; without it, pause-on-touch and
    /// double-Esc are unavailable and hello() reports that.
    func startTap() -> Bool {
        let types: [CGEventType] = [.keyDown, .leftMouseDown, .rightMouseDown, .otherMouseDown, .mouseMoved, .scrollWheel, .leftMouseDragged]
        let mask = types.reduce(CGEventMask(0)) { $0 | (CGEventMask(1) << $1.rawValue) }
        let me = Unmanaged.passUnretained(self).toOpaque()
        guard let tap = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap, options: .listenOnly, eventsOfInterest: mask, callback: { _, type, event, ctx in
            guard let ctx else { return Unmanaged.passUnretained(event) }
            let s = Unmanaged<Safety>.fromOpaque(ctx).takeUnretainedValue()
            s.observe(type: type, event: event)
            return Unmanaged.passUnretained(event)
        }, userInfo: me) else { return false }
        self.tap = tap
        let src = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
        CFRunLoopAddSource(CFRunLoopGetMain(), src, .commonModes)
        CGEvent.tapEnable(tap: tap, enable: true)
        return true
    }

    private func observe(type: CGEventType, event: CGEvent) {
        if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
            if let tap { CGEvent.tapEnable(tap: tap, enable: true) }
            return
        }
        if event.getIntegerValueField(.eventSourceUserData) == Input.MAGIC { return }
        let t = nowMs()
        if type == .keyDown && event.getIntegerValueField(.keyboardEventKeycode) == Int64(kVK_Escape) {
            if t - lastEscape < 1000 { triggerEstop(source: "double_escape") }
            lastEscape = t
        }
        locked { _lastHumanInput = t }
        // Throttle: one human_input event per 250 ms is enough for the core to pause. Measured
        // from the last event sent, not the last input, so steady mouse movement keeps reporting
        // (review S6: comparing with the last input reported only the first of a continuous move).
        if t - lastReported > 250 {
            lastReported = t
            emit?(["type": "human_input", "kind": type == .keyDown ? "keyboard" : "mouse", "at": t])
        }
    }
}
