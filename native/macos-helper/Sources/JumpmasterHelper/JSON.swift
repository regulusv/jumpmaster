import Foundation

/// Minimal JSON value. The protocol is small, so we parse into this instead of many Codable types.
enum JSON: Equatable {
    case null, bool(Bool), number(Double), string(String), array([JSON]), object([String: JSON])

    init(any: Any?) {
        switch any {
        case nil, is NSNull: self = .null
        case let n as NSNumber where CFGetTypeID(n) == CFBooleanGetTypeID(): self = .bool(n.boolValue)
        case let n as NSNumber: self = .number(n.doubleValue)
        case let s as String: self = .string(s)
        case let a as [Any]: self = .array(a.map { JSON(any: $0) })
        case let d as [String: Any]: self = .object(d.mapValues { JSON(any: $0) })
        default: self = .null
        }
    }

    var any: Any {
        switch self {
        case .null: return NSNull()
        case .bool(let b): return b
        case .number(let n): return n
        case .string(let s): return s
        case .array(let a): return a.map { $0.any }
        case .object(let o): return o.mapValues { $0.any }
        }
    }

    subscript(key: String) -> JSON? {
        if case .object(let o) = self { return o[key] }
        return nil
    }

    var string: String? { if case .string(let s) = self { return s }; return nil }
    var double: Double? { if case .number(let n) = self { return n }; return nil }
    var int: Int? { double.map { Int($0) } }
    var bool: Bool? { if case .bool(let b) = self { return b }; return nil }
    var array: [JSON]? { if case .array(let a) = self { return a }; return nil }
    var strings: [String] { array?.compactMap { $0.string } ?? [] }

    static func parse(_ line: String) throws -> JSON {
        let obj = try JSONSerialization.jsonObject(with: Data(line.utf8), options: [.fragmentsAllowed])
        return JSON(any: obj)
    }

    func serialized() -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: any, options: [.fragmentsAllowed, .withoutEscapingSlashes]) else { return "null" }
        return String(decoding: data, as: UTF8.self)
    }
}

/// Builders for protocol objects.
func rect(_ r: CGRect) -> [String: Any] {
    ["x": r.origin.x.rounded(), "y": r.origin.y.rounded(), "width": r.size.width.rounded(), "height": r.size.height.rounded()]
}

func point(_ j: JSON?) -> CGPoint? {
    guard let x = j?["x"]?.double, let y = j?["y"]?.double else { return nil }
    return CGPoint(x: x, y: y)
}

func cgRect(_ j: JSON?) -> CGRect? {
    guard let x = j?["x"]?.double, let y = j?["y"]?.double, let w = j?["width"]?.double, let h = j?["height"]?.double else { return nil }
    return CGRect(x: x, y: y, width: w, height: h)
}

/// {name, id?}: optional fields are omitted, never null (the protocol schema has no nulls there).
func appInfo(_ name: String, _ id: String?) -> [String: Any] {
    var o: [String: Any] = ["name": name]
    if let id { o["id"] = id }
    return o
}

func nowMs() -> Double { (Date().timeIntervalSince1970 * 1000).rounded() }

/// A refusal or failure that maps to a DeviceErrorCode.
struct DeviceError: Error {
    let code: String
    let message: String
}
