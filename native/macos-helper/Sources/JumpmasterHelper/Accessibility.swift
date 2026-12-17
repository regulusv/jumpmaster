import AppKit
import ApplicationServices
import Foundation

/// Flat accessibility summary of the frontmost app (plus the menu bar), with ids that stay stable
/// for as long as the AX element lives.
final class Accessibility {
    private var ids: [Int: [(AXUIElement, String)]] = [:]
    private var seq = 0
    private(set) var byId: [String: AXUIElement] = [:]

    static var trusted: Bool { AXIsProcessTrusted() }

    func id(for el: AXUIElement) -> String {
        // CFHash is unsigned; Int(_:) traps on values above Int.max.
        let h = Int(bitPattern: CFHash(el))
        if let hit = ids[h]?.first(where: { CFEqual($0.0, el) }) { return hit.1 }
        seq += 1
        let id = "a\(seq)"
        ids[h, default: []].append((el, id))
        byId[id] = el
        return id
    }

    static func attr<T>(_ el: AXUIElement, _ name: String) -> T? {
        var v: CFTypeRef?
        guard AXUIElementCopyAttributeValue(el, name as CFString, &v) == .success, let v else { return nil }
        return v as? T
    }

    static func frame(_ el: AXUIElement) -> CGRect? {
        var p = CGPoint.zero, s = CGSize.zero
        guard let pv: AXValue = attr(el, kAXPositionAttribute), let sv: AXValue = attr(el, kAXSizeAttribute),
              AXValueGetValue(pv, .cgPoint, &p), AXValueGetValue(sv, .cgSize, &s) else { return nil }
        return CGRect(origin: p, size: s)
    }

    static func isSecure(_ el: AXUIElement) -> Bool {
        let sub: String? = attr(el, kAXSubroleAttribute)
        return sub == (kAXSecureTextFieldSubrole as String)
    }

    static func pid(_ el: AXUIElement) -> pid_t? {
        var p: pid_t = 0
        return AXUIElementGetPid(el, &p) == .success ? p : nil
    }

    static func role(_ el: AXUIElement) -> String? {
        let r: String? = attr(el, kAXRoleAttribute)
        let sub: String? = attr(el, kAXSubroleAttribute)
        switch r {
        case "AXButton", "AXMenuButton", "AXDisclosureTriangle": return "button"
        case "AXTextField", "AXComboBox", "AXSearchField": return "textfield"
        case "AXTextArea": return "textarea"
        case "AXCheckBox": return sub == "AXSwitch" ? "switch" : "checkbox"
        case "AXRadioButton": return sub == "AXTabButton" ? "tab" : "radio"
        case "AXSlider": return "slider"
        case "AXMenuItem", "AXMenuBarItem": return "menuitem"
        case "AXLink": return "link"
        case "AXStaticText": return "statictext"
        case "AXPopUpButton": return "popupbutton"
        case "AXCell": return "cell"
        case "AXRow": return "listitem"
        case "AXList", "AXOutline", "AXTable": return "list"
        case "AXWindow": return "window"
        case "AXImage": return "image"
        case "AXHeading": return "heading"
        case "AXGroup", "AXScrollArea", "AXSplitGroup", "AXToolbar", "AXTabGroup": return "group"
        default: return nil
        }
    }

    static func label(_ el: AXUIElement) -> String {
        for name in [kAXTitleAttribute, kAXDescriptionAttribute, kAXHelpAttribute, "AXPlaceholderValue"] {
            if let s: String = attr(el, name), !s.isEmpty { return String(s.prefix(100)) }
        }
        if let titleEl: AXUIElement = attr(el, kAXTitleUIElementAttribute), let s: String = attr(titleEl, kAXValueAttribute), !s.isEmpty {
            return String(s.prefix(100))
        }
        if role(el) == "statictext", let s: String = attr(el, kAXValueAttribute) { return String(s.prefix(100)) }
        return ""
    }

    /// Walk the frontmost app's windows and the menu bar. Skips blocked apps entirely.
    func summary(max: Int, blocked: Set<String>, screen: CGRect) -> (elements: [[String: Any]], app: (name: String, id: String?)?) {
        guard Accessibility.trusted, let front = NSWorkspace.shared.frontmostApplication else { return ([], nil) }
        let appName = front.localizedName ?? "?"
        if Safety.matches(appName, front.bundleIdentifier, in: blocked) { return ([], (appName, front.bundleIdentifier)) }
        let app = AXUIElementCreateApplication(front.processIdentifier)
        var out: [[String: Any]] = []
        let focused: AXUIElement? = Accessibility.attr(app, kAXFocusedUIElementAttribute)

        func visit(_ el: AXUIElement, parent: String?, depth: Int) {
            if out.count >= max || depth > 40 { return }
            var myId = parent
            if let role = Accessibility.role(el), let f = Accessibility.frame(el), f.width >= 1, f.height >= 1, f.intersects(screen) {
                let label = Accessibility.label(el)
                if !(role == "group" && label.isEmpty) {
                    let elId = id(for: el)
                    myId = elId
                    var e: [String: Any] = [
                        "id": elId, "role": role, "label": label, "bounds": rect(f),
                        "enabled": (Accessibility.attr(el, kAXEnabledAttribute) as Bool?) ?? true,
                        "focused": focused.map { CFEqual($0, el) } ?? false,
                        "secure": Accessibility.isSecure(el),
                        "app": appName,
                    ]
                    if let parent { e["parent"] = parent }
                    if !Accessibility.isSecure(el) {
                        if let v: String = Accessibility.attr(el, kAXValueAttribute), role != "statictext" { e["value"] = String(v.prefix(500)) }
                        else if let n: NSNumber = Accessibility.attr(el, kAXValueAttribute) {
                            if role == "checkbox" || role == "switch" || role == "radio" { e["checked"] = n.intValue != 0 } else { e["value"] = n.stringValue }
                        }
                    } else {
                        e["value"] = "••••"
                    }
                    out.append(e)
                }
            }
            let children: [AXUIElement] = Accessibility.attr(el, kAXChildrenAttribute) ?? []
            for c in children { visit(c, parent: myId, depth: depth + 1) }
        }

        let windows: [AXUIElement] = Accessibility.attr(app, kAXWindowsAttribute) ?? []
        for w in windows { visit(w, parent: nil, depth: 0) }
        if let bar: AXUIElement = Accessibility.attr(app, kAXMenuBarAttribute) { visit(bar, parent: nil, depth: 0) }
        return (out, (appName, front.bundleIdentifier))
    }

    /// The element under a screen point (any app), or nil.
    func element(at p: CGPoint) -> AXUIElement? {
        var el: AXUIElement?
        let sys = AXUIElementCreateSystemWide()
        guard AXUIElementCopyElementAtPosition(sys, Float(p.x), Float(p.y), &el) == .success else { return nil }
        return el
    }

    func describe(_ el: AXUIElement) -> [String: Any]? {
        guard let f = Accessibility.frame(el) else { return nil }
        var app: String?
        if let pid = Accessibility.pid(el) { app = NSRunningApplication(processIdentifier: pid)?.localizedName }
        var e: [String: Any] = [
            "id": id(for: el), "role": Accessibility.role(el) ?? "group", "label": Accessibility.label(el), "bounds": rect(f),
            "enabled": (Accessibility.attr(el, kAXEnabledAttribute) as Bool?) ?? true, "focused": false, "secure": Accessibility.isSecure(el),
        ]
        if let app { e["app"] = app }
        return e
    }

    /// The system-wide focused element (where typing goes).
    static func focusedElement() -> AXUIElement? {
        attr(AXUIElementCreateSystemWide(), kAXFocusedUIElementAttribute)
    }
}
