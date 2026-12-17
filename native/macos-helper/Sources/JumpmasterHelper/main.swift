import AppKit
import Foundation

// jumpmaster-helper: device protocol 1.1 host for macOS.
// Usage: jumpmaster-helper [--blocked-apps "1Password,Keychain Access"] [--human-quiet-ms 1500]
// Requests arrive on stdin, one JSON-RPC object per line; responses and "event" notifications go
// to stdout. Logs go to stderr. See docs/device-protocol.md.

let PROTOCOL_VERSION = "1.1.0"
let HELPER_VERSION = "0.1.0-preview.1"

final class Host {
    let capture = Capture()
    let ax = Accessibility()
    let safety = Safety()
    let overlay = Overlay()
    private let outLock = NSLock()
    /// Guards obsSeq and lastPrint: observe runs concurrently (frame pump and turns).
    private let obsLock = NSLock()
    private var obsSeq = 0
    private var lastPrint: [UInt8]?
    private var tapRunning = false

    init(args: [String]) {
        var blocked: [String] = []
        var i = 1
        while i < args.count {
            if args[i] == "--blocked-apps", i + 1 < args.count {
                blocked = args[i + 1].split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
                i += 1
            } else if args[i] == "--human-quiet-ms", i + 1 < args.count, let n = Double(args[i + 1]) {
                safety.humanQuietMs = n
                i += 1
            }
            i += 1
        }
        safety.blocked = Set(blocked)
        capture.blockedApps = safety.blocked
        safety.emit = { [weak self] ev in self?.notify(ev) }
        tapRunning = safety.startTap()
        if !tapRunning { log("event tap unavailable (Input Monitoring permission?): pause-on-touch and double-Esc are off") }
    }

    // MARK: output

    func write(_ obj: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: obj, options: [.withoutEscapingSlashes]) else { return }
        outLock.lock()
        FileHandle.standardOutput.write(data)
        FileHandle.standardOutput.write(Data([0x0A]))
        outLock.unlock()
    }

    func notify(_ event: [String: Any]) { write(["jsonrpc": "2.0", "method": "event", "params": event]) }
    func log(_ s: String) { FileHandle.standardError.write(Data("[jumpmaster-helper] \(s)\n".utf8)) }

    func respond(_ id: Any, result: Any) { write(["jsonrpc": "2.0", "id": id, "result": result]) }
    func respond(_ id: Any, code: Int, message: String) { write(["jsonrpc": "2.0", "id": id, "error": ["code": code, "message": message]]) }

    // MARK: dispatch

    func handle(line: String) {
        guard let req = try? JSON.parse(line), let method = req["method"]?.string else {
            write(["jsonrpc": "2.0", "id": NSNull(), "error": ["code": -32700, "message": "parse error"]])
            return
        }
        let id: Any = req["id"]?.any ?? NSNull()
        let params = req["params"] ?? .object([:])
        Task {
            do {
                let result = try await self.call(method, params)
                self.respond(id, result: result)
            } catch let e as DeviceError {
                self.respond(id, code: -32000, message: "\(e.code): \(e.message)")
            } catch {
                self.respond(id, code: -32603, message: "internal: \(error)")
            }
        }
    }

    func call(_ method: String, _ p: JSON) async throws -> Any {
        switch method {
        case "hello": return hello()
        case "observe": return try await observe(p)
        case "perform": return await perform(p["action"] ?? p)
        case "elementAt":
            guard let pt = point(p["point"] ?? p) else { throw DeviceError(code: "internal", message: "point required") }
            let ax = self.ax
            // `?? NSNull()` across the two types does not compile; unwrap instead.
            let found: [String: Any]? = await MainActor.run { ax.element(at: pt).flatMap { ax.describe($0) } }
            if let found { return found }
            return NSNull()
        case "waitForStable": return await waitForStable(timeoutMs: p["timeoutMs"]?.double ?? 3000, quietMs: p["quietMs"]?.double ?? 150)
        case "clearEmergencyStop":
            safety.clearEstop()
            return NSNull()
        case "shutdown":
            // Never exit with a mouse button still pressed.
            inputQueue.sync { _ = Input.releaseAll() }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { exit(0) }
            return NSNull()
        default: throw DeviceError(code: "unsupported", message: "unknown method \(method)")
        }
    }

    func displayInfo() -> [String: Any] {
        let d = capture.mainDisplay()
        return ["id": String(d.id), "bounds": rect(d.bounds), "scaleFactor": d.scale, "primary": true]
    }

    func hello() -> [String: Any] {
        let v = ProcessInfo.processInfo.operatingSystemVersion
        return [
            "protocolVersion": PROTOCOL_VERSION,
            "kind": "macos",
            "platform": "macOS \(v.majorVersion).\(v.minorVersion).\(v.patchVersion) (helper \(HELPER_VERSION))",
            "displays": [displayInfo()],
            "capabilities": [
                "accessibilityTree": Accessibility.trusted, "ocr": false, "elementMarks": false,
                "secureFieldDetection": true, "humanInputDetection": tapRunning, "emergencyStop": tapRunning,
                "appBlocklist": true, "openApp": true, "openUrl": true, "annotations": true,
            ],
            "permissions": [
                "screenRecording": CGPreflightScreenCaptureAccess(),
                "accessibility": Accessibility.trusted,
                "inputMonitoring": CGPreflightListenEventAccess(),
            ],
        ]
    }

    func observe(_ p: JSON) async throws -> [String: Any] {
        let seq = obsLock.withLock { () -> Int in
            obsSeq += 1
            return obsSeq
        }
        let d = capture.mainDisplay()
        var obs: [String: Any] = [
            "id": "o\(seq)", "timestamp": nowMs(), "display": displayInfo(),
            "cursor": { () -> [String: Any] in
                let c = CGEvent(source: nil)?.location ?? .zero
                return ["x": Double(c.x), "y": Double(c.y)]
            }(),
        ]
        if p["frame"]?.bool ?? true {
            let shot = try await capture.capture(region: cgRect(p["region"]), maxLongEdge: p["maxLongEdge"]?.int ?? 1280, maxPixels: p["maxPixels"]?.int, jpeg: p["format"]?.string == "jpeg")
            obs["frame"] = ["mime": shot.mime, "data": shot.data.base64EncodedString(), "width": shot.width, "height": shot.height, "region": rect(shot.region), "marked": false]
        }
        if p["accessibility"]?.bool ?? true {
            let maxEl = p["maxElements"]?.int ?? 400
            let blocked = safety.blocked
            let ax = self.ax
            let s = await MainActor.run { ax.summary(max: maxEl, blocked: blocked, screen: d.bounds) }
            obs["elements"] = s.elements
            if let app = s.app { obs["focusedApp"] = appInfo(app.name, app.id) }
        } else if let f = NSWorkspace.shared.frontmostApplication {
            obs["focusedApp"] = appInfo(f.localizedName ?? "?", f.bundleIdentifier)
        }
        let print = await capture.fingerprint()
        obs["changed"] = obsLock.withLock { () -> Bool in
            defer { lastPrint = print }
            return print == nil || print != lastPrint
        }
        return obs
    }

    /// Synthetic input runs here, one action at a time, off the main thread: the main run loop
    /// carries the event tap, so double-Esc and pause-on-touch keep working while we type or hold
    /// a key, and they cut the running action short (Safety.checkInterrupt).
    let inputQueue = DispatchQueue(label: "dev.jumpmaster.helper.input", qos: .userInitiated)
    typealias Job = (Input.Check) throws -> Void

    func perform(_ a: JSON) async -> [String: Any] {
        if a["type"]?.string == "release_all" {
            // Allowed while the user is active and during an emergency stop: it only lets go.
            // Queued behind the running action, which stops within ~10 ms once the user is active.
            let r = await withCheckedContinuation { (c: CheckedContinuation<(released: [String], leftToUser: [String]), Never>) in
                inputQueue.async { c.resume(returning: Input.releaseAll()) }
            }
            var parts: [String] = []
            if !r.released.isEmpty { parts.append("released \(r.released.joined(separator: ", ")) mouse button") }
            if !r.leftToUser.isEmpty { parts.append("left \(r.leftToUser.joined(separator: ", ")) to the user, who is holding it") }
            return ["ok": true, "message": parts.isEmpty ? "nothing was held" : parts.joined(separator: "; ")]
        }
        do {
            // Checks and AppKit/AX work on the main actor; event posting on the input queue.
            let job = try await MainActor.run { try self.prepare(a) }
            if let job {
                let since = nowMs()
                let safety = self.safety
                try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
                    inputQueue.async {
                        do {
                            try job { try safety.checkInterrupt(since: since) }
                            c.resume()
                        } catch {
                            c.resume(throwing: error)
                        }
                    }
                }
            }
            if a["type"]?.string == "open_app" || a["type"]?.string == "open_url" { try await Task.sleep(nanoseconds: 300_000_000) }
            return ["ok": true]
        } catch let e as DeviceError {
            return ["ok": false, "code": e.code, "message": e.message]
        } catch {
            return ["ok": false, "code": "internal", "message": "\(error)"]
        }
    }

    /// Validates and gates an action. Returns the input work to run on the input queue, or nil
    /// when the action was done here (open_app, open_url, annotations).
    @MainActor
    func prepare(_ a: JSON) throws -> Job? {
        let type = a["type"]?.string ?? ""
        let mods = a["modifiers"]?.strings ?? []
        switch type {
        case "click":
            guard let p = point(a["at"]) else { throw DeviceError(code: "internal", message: "click needs at") }
            try inBounds(p)
            try safety.gate(effect: "click", at: p, ax: ax)
            let button = a["button"]?.string ?? "left", count = a["count"]?.int ?? 1
            return { check in try Input.click(p, button: button, count: count, mods: mods, check: check) }
        case "move":
            guard let p = point(a["at"]) else { throw DeviceError(code: "internal", message: "move needs at") }
            try inBounds(p)
            try safety.gate(effect: "move", at: nil, ax: ax)
            return { check in try check(); Input.move(p) }
        case "drag":
            guard let f = point(a["from"]), let t = point(a["to"]) else { throw DeviceError(code: "internal", message: "drag needs from/to") }
            try inBounds(f)
            try inBounds(t)
            try safety.gate(effect: "drag", at: f, ax: ax)
            try safety.gate(effect: "drag", at: t, ax: ax)
            let duration = a["durationMs"]?.int ?? 300
            return { check in try Input.drag(from: f, to: t, durationMs: duration, mods: mods, check: check) }
        case "mouse_down", "mouse_up":
            try safety.gate(effect: type, at: CGEvent(source: nil)?.location, ax: ax)
            let button = a["button"]?.string ?? "left"
            return { check in try check(); Input.mouse(down: type == "mouse_down", button: button) }
        case "scroll":
            guard let p = point(a["at"]) else { throw DeviceError(code: "internal", message: "scroll needs at") }
            try inBounds(p)
            try safety.gate(effect: "scroll", at: p, ax: ax)
            let dx = a["dx"]?.int ?? 0, dy = a["dy"]?.int ?? 0
            return { check in try check(); Input.scroll(at: p, dx: dx, dy: dy, mods: mods) }
        case "type":
            try safety.gate(effect: "type", at: nil, ax: ax)
            let text = a["text"]?.string ?? ""
            return { check in try Input.type(text, check: check) }
        case "key":
            let keys = a["keys"]?.strings ?? []
            try safety.gate(effect: "key", at: nil, keys: keys, ax: ax)
            let n = a["repeat"]?.int ?? 1
            return { check in try Input.key(keys, repeatCount: n, check: check) }
        case "hold_key":
            let keys = a["keys"]?.strings ?? []
            let ms = a["durationMs"]?.int ?? 0
            if ms > Input.maxHoldMs { throw DeviceError(code: "unsupported", message: "hold_key is limited to \(Input.maxHoldMs) ms") }
            try safety.gate(effect: "hold_key", at: nil, keys: keys, ax: ax)
            return { check in try Input.holdKey(keys, durationMs: ms, check: check) }
        case "open_app":
            try safety.gate(effect: "open_app", at: nil, ax: ax)
            try openApp(a["name"]?.string ?? "")
            return nil
        case "open_url":
            try safety.gate(effect: "open_url", at: nil, ax: ax)
            guard let s = a["url"]?.string, let u = URL(string: s), ["http", "https"].contains(u.scheme?.lowercased() ?? "") else {
                throw DeviceError(code: "unsupported", message: "only http(s) URLs can be opened")
            }
            NSWorkspace.shared.open(u)
            return nil
        case "annotate":
            guard let r = cgRect(a["rect"]) else { throw DeviceError(code: "internal", message: "annotate needs rect") }
            overlay.show(shape: a["shape"]?.string ?? "box", rect: r, text: a["text"]?.string, ttlMs: a["ttlMs"]?.int ?? 3000)
            return nil
        case "clear_annotations":
            overlay.clear()
            return nil
        default:
            throw DeviceError(code: "unsupported", message: "unknown action \(type)")
        }
    }

    func inBounds(_ p: CGPoint) throws {
        var count: UInt32 = 0
        CGGetActiveDisplayList(0, nil, &count)
        var ids = [CGDirectDisplayID](repeating: 0, count: Int(count))
        CGGetActiveDisplayList(count, &ids, &count)
        if !ids.contains(where: { CGDisplayBounds($0).contains(p) }) {
            throw DeviceError(code: "out_of_bounds", message: "(\(Int(p.x)), \(Int(p.y))) is off every screen")
        }
    }

    @MainActor
    func openApp(_ name: String) throws {
        if Safety.matches(name, name, in: safety.blocked) { throw DeviceError(code: "blocked_app", message: "\(name) is on the blocklist") }
        let fm = FileManager.default
        var url: URL? = name.contains(".") && !name.hasSuffix(".app") ? NSWorkspace.shared.urlForApplication(withBundleIdentifier: name) : nil
        if url == nil {
            let file = name.hasSuffix(".app") ? name : "\(name).app"
            for dir in ["/Applications", "/System/Applications", "/System/Applications/Utilities", "\(NSHomeDirectory())/Applications"] {
                let p = "\(dir)/\(file)"
                if fm.fileExists(atPath: p) { url = URL(fileURLWithPath: p); break }
            }
        }
        guard let url else { throw DeviceError(code: "not_found", message: "no app named \(name)") }
        let cfg = NSWorkspace.OpenConfiguration()
        cfg.activates = true
        NSWorkspace.shared.openApplication(at: url, configuration: cfg) { _, err in
            if let err { self.log("open_app \(name): \(err.localizedDescription)") }
        }
    }

    func waitForStable(timeoutMs: Double, quietMs: Double) async -> [String: Any] {
        let start = nowMs()
        var last = await capture.fingerprint()
        var since = nowMs()
        while nowMs() - start < timeoutMs {
            try? await Task.sleep(nanoseconds: 50_000_000)
            let cur = await capture.fingerprint()
            if cur != last { last = cur; since = nowMs() }
            else if nowMs() - since >= quietMs { return ["stable": true, "waitedMs": nowMs() - start] }
        }
        return ["stable": false, "waitedMs": nowMs() - start]
    }
}

/// Click-through overlay windows for guide mode. Excluded from capture (same process).
final class Overlay {
    private var windows: [NSWindow] = []

    @MainActor
    func show(shape: String, rect r: CGRect, text: String?, ttlMs: Int) {
        let screenH = NSScreen.screens.first?.frame.height ?? 0
        let frame = NSRect(x: r.minX - 6, y: screenH - r.maxY - 6, width: r.width + 12, height: r.height + 12 + (text == nil ? 0 : 28))
        let w = NSWindow(contentRect: frame, styleMask: .borderless, backing: .buffered, defer: false)
        w.isOpaque = false
        w.backgroundColor = .clear
        w.level = .screenSaver
        w.ignoresMouseEvents = true
        w.collectionBehavior = [.canJoinAllSpaces, .stationary]
        let v = NSView(frame: NSRect(origin: .zero, size: frame.size))
        v.wantsLayer = true
        let box = CALayer()
        box.frame = CGRect(x: 3, y: 3, width: r.width + 6, height: r.height + 6)
        box.borderColor = NSColor.systemOrange.cgColor
        box.borderWidth = 3
        box.cornerRadius = shape == "circle" ? min(r.width, r.height) / 2 + 3 : 6
        v.layer?.addSublayer(box)
        if let text {
            let label = NSTextField(labelWithString: text)
            label.textColor = .white
            label.backgroundColor = .systemOrange
            label.drawsBackground = true
            label.frame = NSRect(x: 3, y: r.height + 12, width: max(80, r.width), height: 22)
            v.addSubview(label)
        }
        w.contentView = v
        w.orderFrontRegardless()
        windows.append(w)
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(ttlMs)) { [weak self] in
            w.orderOut(nil)
            self?.windows.removeAll { $0 === w }
        }
    }

    @MainActor
    func clear() {
        for w in windows { w.orderOut(nil) }
        windows.removeAll()
    }
}

// MARK: entry

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let host = Host(args: CommandLine.arguments)

// Read stdin on a background thread; dispatch each line.
Thread.detachNewThread {
    while let line = readLine(strippingNewline: true) {
        if line.trimmingCharacters(in: .whitespaces).isEmpty { continue }
        host.handle(line: line)
    }
    exit(0) // parent closed stdin
}

app.run()
