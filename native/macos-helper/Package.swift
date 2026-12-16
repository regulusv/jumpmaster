// swift-tools-version:5.10
// AnyDive macOS helper: the only part of AnyDive that touches the screen, the accessibility tree
// and input. It speaks the device protocol (JSON-RPC 2.0, one JSON object per line, over stdio)
// and never talks to the network or to a model.
import PackageDescription

let package = Package(
    name: "anydive-helper",
    platforms: [.macOS(.v14)],
    targets: [
        .executableTarget(
            name: "anydive-helper",
            path: "Sources/AnyDiveHelper",
            linkerSettings: [
                .linkedFramework("ScreenCaptureKit"),
                .linkedFramework("ApplicationServices"),
                .linkedFramework("AppKit"),
                .linkedFramework("Carbon"),
            ]
        ),
    ]
)
