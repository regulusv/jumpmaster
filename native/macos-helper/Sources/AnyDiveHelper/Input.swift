import Carbon.HIToolbox
import CoreGraphics
import Foundation

/// Synthetic input. Every event we post carries MAGIC in eventSourceUserData, so the event tap
/// can tell our input from the human's.
enum Input {
    static let MAGIC: Int64 = 0x416E_7944_6976 // "AnyDiv"
    static let source = CGEventSource(stateID: .privateState)

    static func post(_ e: CGEvent?) {
        guard let e else { return }
        e.setIntegerValueField(.eventSourceUserData, value: MAGIC)
        e.post(tap: .cghidEventTap)
    }

    static func flags(_ mods: [String]) -> CGEventFlags {
        var f: CGEventFlags = []
        for m in mods {
            switch m {
            case "cmd": f.insert(.maskCommand)
            case "ctrl": f.insert(.maskControl)
            case "alt": f.insert(.maskAlternate)
            case "shift": f.insert(.maskShift)
            case "fn": f.insert(.maskSecondaryFn)
            default: break
            }
        }
        return f
    }

    static func buttonTypes(_ b: String) -> (CGMouseButton, CGEventType, CGEventType, CGEventType) {
        switch b {
        case "right": return (.right, .rightMouseDown, .rightMouseUp, .rightMouseDragged)
        case "middle": return (.center, .otherMouseDown, .otherMouseUp, .otherMouseDragged)
        default: return (.left, .leftMouseDown, .leftMouseUp, .leftMouseDragged)
        }
    }

    /// Every function below runs on Host.inputQueue, never on the main thread, and takes `check`,
    /// which throws on emergency stop or human input. Sleeps go through `nap` so a stop lands
    /// within ~10 ms; anything pressed is released on the way out.
    typealias Check = () throws -> Void

    static func nap(_ ms: Int, _ check: Check) throws {
        var left = max(0, ms)
        try check()
        while left > 0 {
            let step = min(10, left)
            usleep(useconds_t(step * 1000))
            left -= step
            try check()
        }
    }

    static func move(_ p: CGPoint) {
        post(CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: .left))
    }

    static func click(_ p: CGPoint, button: String, count: Int, mods: [String], check: Check) throws {
        let (b, down, up, _) = buttonTypes(button)
        move(p)
        try nap(30, check)
        for n in 1...max(1, count) {
            try check()
            for type in [down, up] {
                let e = CGEvent(mouseEventSource: source, mouseType: type, mouseCursorPosition: p, mouseButton: b)
                e?.setIntegerValueField(.mouseEventClickState, value: Int64(n))
                e?.flags = flags(mods)
                post(e)
                usleep(15_000) // never stop between down and up
            }
            try nap(40, check)
        }
    }

    /// Buttons we pressed with mouse_down and have not let go yet. The only input that stays
    /// pressed between actions (click, drag, key and hold_key always let go on the way out).
    /// Touched only on Host.inputQueue.
    static var heldButtons = Set<String>()

    static func mouse(down: Bool, button: String) {
        let (b, d, u, _) = buttonTypes(button)
        let p = CGEvent(source: nil)?.location ?? .zero
        post(CGEvent(mouseEventSource: source, mouseType: down ? d : u, mouseCursorPosition: p, mouseButton: b))
        if down { heldButtons.insert(button) } else { heldButtons.remove(button) }
    }

    /// release_all (device protocol 1.1): let go of every button we still hold. A button the user
    /// is physically holding right now is left alone: posting its "up" would end the user's own
    /// drag, and the user's release ends ours too. Returns the buttons released and those left to
    /// the user. Runs on Host.inputQueue after the running action, which stops within ~10 ms of
    /// human input and releases its own keys and buttons.
    static func releaseAll() -> (released: [String], leftToUser: [String]) {
        var released: [String] = [], left: [String] = []
        for name in heldButtons.sorted() {
            let (b, _, u, _) = buttonTypes(name)
            if CGEventSource.buttonState(.hidSystemState, button: b) {
                left.append(name)
            } else {
                let p = CGEvent(source: nil)?.location ?? .zero
                post(CGEvent(mouseEventSource: source, mouseType: u, mouseCursorPosition: p, mouseButton: b))
                released.append(name)
            }
        }
        heldButtons.removeAll()
        return (released, left)
    }

    static func drag(from: CGPoint, to: CGPoint, durationMs: Int, mods: [String], check: Check) throws {
        let (b, down, up, dragged) = buttonTypes("left")
        move(from)
        try nap(50, check)
        let d = CGEvent(mouseEventSource: source, mouseType: down, mouseCursorPosition: from, mouseButton: b)
        d?.flags = flags(mods)
        post(d)
        var last = from
        // Always let go of the button, also when stopped halfway (drop where the pointer is).
        defer {
            let u = CGEvent(mouseEventSource: source, mouseType: up, mouseCursorPosition: last, mouseButton: b)
            u?.flags = flags(mods)
            post(u)
        }
        let duration = min(max(1, durationMs), 5_000)
        let steps = max(8, duration / 16)
        for i in 1...steps {
            let t = Double(i) / Double(steps)
            last = CGPoint(x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t)
            let e = CGEvent(mouseEventSource: source, mouseType: dragged, mouseCursorPosition: last, mouseButton: b)
            e?.flags = flags(mods)
            post(e)
            try nap(duration / steps, check)
        }
        try nap(50, check)
    }

    static func scroll(at p: CGPoint, dx: Int, dy: Int, mods: [String]) {
        move(p)
        let e = CGEvent(scrollWheelEvent2Source: source, units: .line, wheelCount: 2, wheel1: Int32(-dy), wheel2: Int32(-dx), wheel3: 0)
        e?.flags = flags(mods)
        post(e)
    }

    /// Type Unicode text in small chunks (CGEvent carries at most ~20 UTF-16 units per event).
    /// Stops between chunks on e-stop or human input; what was typed so far stays typed.
    static func type(_ text: String, check: Check) throws {
        var units = Array(text.utf16)[...]
        while !units.isEmpty {
            try check()
            let chunk = Array(units.prefix(16))
            units = units.dropFirst(chunk.count)
            for down in [true, false] {
                let e = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: down)
                chunk.withUnsafeBufferPointer { e?.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: $0.baseAddress) }
                post(e)
            }
            try nap(8, check)
        }
    }

    static func key(_ keys: [String], repeatCount: Int, check: Check) throws {
        let mods = keys.filter { ["cmd", "ctrl", "alt", "shift", "fn"].contains($0) }
        let main = keys.filter { !mods.contains($0) }
        guard main.count <= 1 else { throw DeviceError(code: "unsupported", message: "one non-modifier key per chord") }
        let code: CGKeyCode
        if let k = main.first {
            guard let c = KEYCODES[k] else { throw DeviceError(code: "unsupported", message: "unknown key \(k)") }
            code = c
        } else {
            // Modifier-only chord: press the last modifier itself.
            code = KEYCODES[mods.last ?? "shift"] ?? CGKeyCode(kVK_Shift)
        }
        for _ in 0..<max(1, repeatCount) {
            try check()
            for down in [true, false] {
                let e = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: down)
                e?.flags = flags(mods)
                post(e)
            }
            try nap(20, check)
        }
    }

    /// Longest hold, the same as MAX_HOLD_KEY_MS in packages/protocol/src/actions.ts.
    static let maxHoldMs = 5_000

    static func holdKey(_ keys: [String], durationMs: Int, check: Check) throws {
        guard durationMs <= maxHoldMs else {
            throw DeviceError(code: "unsupported", message: "hold_key is limited to \(maxHoldMs) ms")
        }
        let codes = try keys.map { k -> CGKeyCode in
            guard let c = KEYCODES[k] else { throw DeviceError(code: "unsupported", message: "unknown key \(k)") }
            return c
        }
        for c in codes { post(CGEvent(keyboardEventSource: source, virtualKey: c, keyDown: true)) }
        // Keys always come back up, also when the hold is cut short.
        defer { for c in codes.reversed() { post(CGEvent(keyboardEventSource: source, virtualKey: c, keyDown: false)) } }
        try nap(durationMs, check)
    }

    /// Canonical key names (packages/protocol/src/keys.ts) -> macOS virtual key codes (ANSI layout).
    static let KEYCODES: [String: CGKeyCode] = {
        var m: [String: Int] = [
            "enter": kVK_Return, "tab": kVK_Tab, "space": kVK_Space, "backspace": kVK_Delete, "delete": kVK_ForwardDelete,
            "escape": kVK_Escape, "up": kVK_UpArrow, "down": kVK_DownArrow, "left": kVK_LeftArrow, "right": kVK_RightArrow,
            "home": kVK_Home, "end": kVK_End, "pageup": kVK_PageUp, "pagedown": kVK_PageDown,
            "cmd": kVK_Command, "ctrl": kVK_Control, "alt": kVK_Option, "shift": kVK_Shift, "fn": kVK_Function, "capslock": kVK_CapsLock,
            "f1": kVK_F1, "f2": kVK_F2, "f3": kVK_F3, "f4": kVK_F4, "f5": kVK_F5, "f6": kVK_F6, "f7": kVK_F7, "f8": kVK_F8,
            "f9": kVK_F9, "f10": kVK_F10, "f11": kVK_F11, "f12": kVK_F12,
            "a": kVK_ANSI_A, "b": kVK_ANSI_B, "c": kVK_ANSI_C, "d": kVK_ANSI_D, "e": kVK_ANSI_E, "f": kVK_ANSI_F, "g": kVK_ANSI_G,
            "h": kVK_ANSI_H, "i": kVK_ANSI_I, "j": kVK_ANSI_J, "k": kVK_ANSI_K, "l": kVK_ANSI_L, "m": kVK_ANSI_M, "n": kVK_ANSI_N,
            "o": kVK_ANSI_O, "p": kVK_ANSI_P, "q": kVK_ANSI_Q, "r": kVK_ANSI_R, "s": kVK_ANSI_S, "t": kVK_ANSI_T, "u": kVK_ANSI_U,
            "v": kVK_ANSI_V, "w": kVK_ANSI_W, "x": kVK_ANSI_X, "y": kVK_ANSI_Y, "z": kVK_ANSI_Z,
            "0": kVK_ANSI_0, "1": kVK_ANSI_1, "2": kVK_ANSI_2, "3": kVK_ANSI_3, "4": kVK_ANSI_4, "5": kVK_ANSI_5,
            "6": kVK_ANSI_6, "7": kVK_ANSI_7, "8": kVK_ANSI_8, "9": kVK_ANSI_9,
            "-": kVK_ANSI_Minus, "=": kVK_ANSI_Equal, "[": kVK_ANSI_LeftBracket, "]": kVK_ANSI_RightBracket, "\\": kVK_ANSI_Backslash,
            ";": kVK_ANSI_Semicolon, "'": kVK_ANSI_Quote, ",": kVK_ANSI_Comma, ".": kVK_ANSI_Period, "/": kVK_ANSI_Slash, "`": kVK_ANSI_Grave,
        ]
        m["return"] = kVK_Return
        return m.mapValues { CGKeyCode($0) }
    }()
}
