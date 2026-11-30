// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "PlaceLabels",
    platforms: [.iOS(.v16), .macOS(.v13)],
    products: [.library(name: "PlaceLabels", targets: ["PlaceLabels"])],
    targets: [.target(name: "PlaceLabels"), .testTarget(name: "PlaceLabelsTests", dependencies: ["PlaceLabels"])]
)
