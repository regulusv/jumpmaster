import AppKit
import Carbon.HIToolbox
import CoreGraphics
import Foundation

/// The host's safety floor. These checks run here, below the model and below the core, so a bug
/// or a prompt injection upstream cannot bypass them:
/// - blocklisted apps are invisible (capture filter) and never receive input;
/// - typing into a secure field (or while Secure Event Input is on) is refused;
/// - real human input pauses the session; double Esc is an emergency stop.
final class Safety {
    var blocked: Set<String> = []
    private(set) var estopped = false
    private(set) var lastHumanInput: Double = 0
    var humanQuietMs: Double = 1500
    private var lastEscape: Double = 0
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

    /// Called before every effectful action.
    func gate(effect: String, at point: CGPoint?, ax: Accessibility) throws {
        if estopped { throw DeviceError(code: "estopped", message: "emergency stop is active; the user must clear it") }
        if nowMs() - lastHumanInput < humanQuietMs {
            throw DeviceError(code: "human_active", message: "the user is using the mouse or keyboard")
        }
        if let name = frontmostBlocked() { throw DeviceError(code: "blocked_app", message: "\(name) is on the blocklist") }
        if let p = point, let el = ax.element(at: p), appIsBlocked(pid: Accessibility.pid(el)) {
            throw DeviceError(code: "blocked_app", message: "the target belongs to a blocklisted app")
        }
        if effect == "type" {
            if IsSecureEventInputEnabled() { throw DeviceError(code: "secure_field", message: "secure input is on (a password field has focus)") }
            if let f = Accessibility.focusedElement(), Accessibility.isSecure(f) {
                throw DeviceError(code: "secure_field", message: "the focused field is a password field")
            }
        }
    }

    func clearEstop() {
        estopped = false
        emit?(["type": "emergency_stop_cleared", "at": nowMs()])
    }

    func triggerEstop(source: String) {
        guard !estopped else { return }
        estopped = true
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
        // Throttle: one human_input event per 250 ms is enough for the core to pause.
        if t - lastHumanInput > 250 {
            emit?(["type": "human_input", "kind": type == .keyDown ? "keyboard" : "mouse", "at": t])
        }
        lastHumanInput = t
    }
}
