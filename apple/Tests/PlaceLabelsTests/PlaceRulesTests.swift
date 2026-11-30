import XCTest
import CoreLocation
@testable import PlaceLabels

final class PlaceRulesTests: XCTestCase {
    let instant = Date(timeIntervalSince1970: 0)
    func point(_ longitude: Double, error: Double = 10, age: Double = 0) -> CLLocation {
        CLLocation(coordinate: .init(latitude: 0, longitude: longitude), altitude: 0, horizontalAccuracy: error,
                   verticalAccuracy: -1, timestamp: instant.addingTimeInterval(-age))
    }
    func place(_ label: String) -> LocalPlace {
        LocalPlace(name: "Synthetic", label: label, latitude: 0, longitude: 0, radius: 100)
    }
    func testMatchingAndPermissionDefaults() {
        let rules = PlaceRules(places: [place("在看展"), place("在看展")])
        XCTAssertFalse(rules.sharing)
        XCTAssertFalse(rules.background)
        XCTAssertEqual(rules.match(point(0), now: instant), "在看展")
        XCTAssertEqual(rules.match(point(1), now: instant), PlaceRules.outside)
        XCTAssertEqual(rules.match(point(0.0009), now: instant), PlaceRules.unknown)
        XCTAssertEqual(rules.match(point(0, error: 151), now: instant), PlaceRules.unknown)
        XCTAssertEqual(rules.match(point(0, age: 61), now: instant), PlaceRules.unknown)
        let conflict = PlaceRules(places: [place("Museum"), place("Library")])
        XCTAssertEqual(conflict.match(point(0), now: instant), PlaceRules.unknown)
        XCTAssertFalse(place(PlaceRules.outside).valid)
    }
    func testAccountDirectoriesAreDistinct() {
        XCTAssertNotEqual(PlaceRules.scopeKey("example-first"), PlaceRules.scopeKey("example-second"))
    }
}
