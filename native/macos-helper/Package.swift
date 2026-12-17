// swift-tools-version:5.10
// Jumpmaster macOS helper: the only part of Jumpmaster that touches the screen, the accessibility tree
// and input. It speaks the device protocol (JSON-RPC 2.0, one JSON object per line, over stdio)
// and never talks to the network or to a model.
import PackageDescription

let package = Package(
    name: "jumpmaster-helper",
    platforms: [.macOS(.v14)],
    targets: [
        .executableTarget(
            name: "jumpmaster-helper",
            path: "Sources/JumpmasterHelper",
            linkerSettings: [
                .linkedFramework("ScreenCaptureKit"),
                .linkedFramework("ApplicationServices"),
                .linkedFramework("AppKit"),
                .linkedFramework("Carbon"),
            ]
        ),
    ]
)
