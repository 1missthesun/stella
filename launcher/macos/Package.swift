// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "StellaLauncher",
    platforms: [.macOS(.v12)],
    targets: [
        // The window's screens, shared with the Linux and Windows launchers
        // (symlinks into launcher/common).
        .target(
            name: "LauncherUI",
            path: "Sources/LauncherUI",
            publicHeadersPath: "include"
        ),
        .executableTarget(
            name: "StellaLauncher",
            dependencies: ["LauncherUI"],
            path: "Sources/StellaLauncher",
            linkerSettings: [
                .linkedFramework("AppKit"),
                .linkedFramework("CoreText"),
                .linkedFramework("CryptoKit"),
                .linkedFramework("Security"),
            ]
        ),
    ]
)
