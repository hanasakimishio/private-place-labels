import CoreLocation
import Foundation
import CryptoKit

public struct LocalPlace: Identifiable, Codable, Equatable {
    public var id = UUID()
    public var name: String
    public var label: String
    public var latitude: Double
    public var longitude: Double
    public var radius: Double

    var center: CLLocationCoordinate2D { CLLocationCoordinate2D(latitude: latitude, longitude: longitude) }
    public init(id: UUID = UUID(), name: String, label: String, latitude: Double, longitude: Double, radius: Double) {
        self.id = id
        self.name = name
        self.label = label
        self.latitude = latitude
        self.longitude = longitude
        self.radius = radius
    }

    public var valid: Bool {
        CLLocationCoordinate2DIsValid(center) && (50...2000).contains(radius) && !name.isEmpty && name.count <= 80 &&
            label.utf16.count <= 32 && label.range(of: #"^[\p{L}\p{M}\p{N} ・-]+$"#, options: .regularExpression) != nil &&
            label.rangeOfCharacter(from: .letters) != nil &&
            ![PlaceRules.outside, PlaceRules.unknown, "位置未更新", "未共享位置"].contains(label)
    }
}

public struct PlaceRules: Codable {
    public static let outside = "在外面"
    public static let unknown = "位置待确认"
    public var places: [LocalPlace] = []
    public var sharing = false
    public var background = false
    public var withdrawalPending = false

    public init(places: [LocalPlace] = []) { self.places = places }

    public func match(_ sample: CLLocation, now: Date = Date()) -> String {
        let error = sample.horizontalAccuracy
        let age = now.timeIntervalSince(sample.timestamp)
        guard !places.isEmpty, places.count <= 20, places.allSatisfy({ $0.valid }), CLLocationCoordinate2DIsValid(sample.coordinate),
              (0...60).contains(age), (0...150).contains(error) else { return Self.unknown }
        var possible = Set<String>()
        var inside = false
        for place in places {
            let distance = sample.distance(from: CLLocation(latitude: place.latitude, longitude: place.longitude))
            if distance <= place.radius + error { possible.insert(place.label) }
            if distance + error <= place.radius { inside = true }
        }
        if possible.isEmpty { return Self.outside }
        if inside, possible.count == 1, let label = possible.first { return label }
        return Self.unknown
    }

    static func scopeKey(_ value: String) -> String {
        SHA256.hash(data: Data(value.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    private static func file(scope: String) throws -> URL {
        let fm = FileManager.default
        let support = try fm.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        var directory = support.appendingPathComponent("PrivatePlaceRules", isDirectory: true).appendingPathComponent(scopeKey(scope), isDirectory: true)
        try fm.createDirectory(at: directory, withIntermediateDirectories: true,
                               attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try directory.setResourceValues(values)
        return directory.appendingPathComponent("rules.json")
    }

    static func load(scope: String) throws -> Self {
        let url = try file(scope: scope)
        do { return try JSONDecoder().decode(Self.self, from: Data(contentsOf: url)) }
        catch let error as CocoaError where error.code == .fileReadNoSuchFile { return Self() }
    }

    func save(scope: String) throws {
        try JSONEncoder().encode(self).write(to: Self.file(scope: scope),
            options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
}
