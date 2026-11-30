#if os(iOS)
import CoreLocation
import Network
import SwiftUI
import UIKit

@MainActor
public final class PlaceSharingController: NSObject, ObservableObject, @preconcurrency CLLocationManagerDelegate {
    public static let updated = Notification.Name("PlaceLabelsUpdated")
    @Published public private(set) var rules = PlaceRules()
    @Published public private(set) var ready = false
    @Published public private(set) var status = ""
    @Published public private(set) var regionError = ""
    @Published public private(set) var authorization: CLAuthorizationStatus = .notDetermined
    @Published public private(set) var precise = false

    private let manager = CLLocationManager()
    private var path: NWPathMonitor?
    private var offline = false
    private var needsRetry = false
    private var retry: Task<Void, Never>?
    private var deadline: Task<Void, Never>?
    private var upload: Task<Void, Never>?
    private var fixSince: Date?
    private var backgroundTime: UIBackgroundTaskIdentifier = .invalid

    private let scope: String
    private let transport: PlaceTransport
    private let regionPrefix: String
    private var stopped = false

    public init(scope: String, transport: PlaceTransport) {
        precondition(!scope.isEmpty)
        self.scope = scope
        self.transport = transport
        self.regionPrefix = "place-labels." + PlaceRules.scopeKey(scope) + "."
        super.init()
        manager.desiredAccuracy = kCLLocationAccuracyBest
        manager.delegate = self
    }

    public func start() {
        guard !stopped else { return }
        if !ready {
            do { rules = try PlaceRules.load(scope: scope); ready = true }
            catch { status = "地点设置暂时无法读取，请解锁后重试。"; return }
        }
        authorization = manager.authorizationStatus
        precise = manager.accuracyAuthorization == .fullAccuracy
        reconcileRegions()
        watchNetwork()
        if rules.withdrawalPending, upload == nil { publish(nil) }
    }

    public func foreground() {
        start()
        if ready && rules.sharing { refresh() }
    }

    private func persist(_ next: PlaceRules) throws {
        guard ready else { throw CocoaError(.fileReadNoPermission) }
        try next.save(scope: scope)
        rules = next
    }

    public func save(_ place: LocalPlace) throws {
        guard place.valid else { throw CocoaError(.validationMissingMandatoryProperty) }
        var next = rules
        if let index = next.places.firstIndex(where: { $0.id == place.id }) { next.places[index] = place }
        else {
            guard next.places.count < 20 else { throw CocoaError(.validationNumberTooLarge) }
            next.places.append(place)
        }
        try persist(next)
        rulesChanged()
    }

    public func remove(_ id: UUID) throws {
        var next = rules
        next.places.removeAll { $0.id == id }
        try persist(next)
        rulesChanged()
    }

    private func rulesChanged() {
        reconcileRegions()
        if rules.sharing {
            if !rules.places.isEmpty { publish(PlaceRules.unknown) }
            refresh()
        }
    }

    public func setSharing(_ on: Bool) {
        guard ready else { return }
        if on && rules.withdrawalPending {
            publish(nil)
            status = "请在撤回送达后再开启共享。"
            return
        }
        var next = rules
        next.sharing = on
        next.withdrawalPending = !on
        if !on { next.background = false }
        do { try persist(next) } catch {
            guard !on else { status = "共享设置保存失败。"; return }
            // Stop locally and attempt the withdrawal even if device storage is unavailable.
            rules = next
        }
        watchNetwork()
        reconcileRegions()
        if on {
            if authorization == .notDetermined { manager.requestWhenInUseAuthorization() }
            refresh()
        } else {
            stopFix()
            publish(nil)
        }
    }

    public func setBackground(_ on: Bool) {
        var next = rules
        next.background = on && next.sharing
        do { try persist(next) } catch { status = "后台设置保存失败。"; return }
        if next.background, authorization == .authorizedWhenInUse { manager.requestAlwaysAuthorization() }
        reconcileRegions()
        if rules.sharing { refresh() }
    }

    public func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        let previous = authorization
        authorization = manager.authorizationStatus
        precise = manager.accuracyAuthorization == .fullAccuracy
        guard ready else { return }
        if rules.background, previous == .notDetermined, authorization == .authorizedWhenInUse,
           UIApplication.shared.applicationState == .active { manager.requestAlwaysAuthorization() }
        reconcileRegions()
        if rules.sharing { refresh() }
    }

    private func reconcileRegions() {
        let available = CLLocationManager.isMonitoringAvailable(for: CLCircularRegion.self)
        let enabledModes = Bundle.main.object(forInfoDictionaryKey: "UIBackgroundModes") as? [String] ?? []
        let listen = rules.sharing && rules.background && authorization == .authorizedAlways && precise && available && enabledModes.contains("location")
        manager.allowsBackgroundLocationUpdates = listen
        let requested = listen ? rules.places : []
        regionError = rules.background && (!available || !enabledModes.contains("location")) ? "这台设备暂时无法监听地点进出。" : ""
        let regions = manager.monitoredRegions.compactMap { $0 as? CLCircularRegion }.filter { $0.identifier.hasPrefix(regionPrefix) }
        var installed = Set<String>()
        for region in regions {
            if let place = requested.first(where: { regionPrefix + $0.id.uuidString == region.identifier }),
               region.center.latitude == place.latitude, region.center.longitude == place.longitude,
               abs(region.radius - place.radius) < 0.1 {
                installed.insert(region.identifier)
            } else { manager.stopMonitoring(for: region) }
        }
        for place in requested where !installed.contains(regionPrefix + place.id.uuidString) {
            let region = CLCircularRegion(center: place.center, radius: place.radius, identifier: regionPrefix + place.id.uuidString)
            region.notifyOnEntry = true
            region.notifyOnExit = true
            manager.startMonitoring(for: region)
        }
    }

    public func locationManager(_ manager: CLLocationManager, monitoringDidFailFor region: CLRegion?, withError error: Error) {
        if rules.background { regionError = "系统暂时无法监听部分地点，回到应用时会重试。" }
    }

    public func locationManager(_ manager: CLLocationManager, didEnterRegion region: CLRegion) { boundary(region) }
    public func locationManager(_ manager: CLLocationManager, didExitRegion region: CLRegion) { boundary(region) }

    private func boundary(_ region: CLRegion) {
        guard rules.sharing, rules.background, rules.places.contains(where: { regionPrefix + $0.id.uuidString == region.identifier }) else { return }
        // An exit from one circle can still be inside another one. Recheck all
        // rules on the phone before replacing the visible label.
        stopFix()
        refresh()
    }

    public func refresh() {
        guard ready else { return }
        guard rules.sharing else { if rules.withdrawalPending, upload == nil { publish(nil) }; return }
        if rules.places.isEmpty { stopFix(); publish(nil); return }
        guard authorization == .authorizedAlways || authorization == .authorizedWhenInUse, precise else {
            stopFix()
            publish(PlaceRules.unknown)
            return
        }
        guard fixSince == nil else { return }
        holdBackgroundTime()
        fixSince = Date().addingTimeInterval(-5)
        manager.requestLocation()
        deadline = Task {
            try? await Task.sleep(nanoseconds: 16_000_000_000)
            if !Task.isCancelled, fixSince != nil { finishFix(PlaceRules.unknown) }
        }
    }

    public func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let since = fixSince, rules.sharing, let sample = locations.last else { return }
        if sample.timestamp < since { manager.requestLocation(); return }
        finishFix(rules.match(sample))
    }

    public func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        if fixSince != nil { finishFix(PlaceRules.unknown) }
    }

    private func stopFix() {
        deadline?.cancel()
        deadline = nil
        fixSince = nil
        manager.stopUpdatingLocation()
    }

    private func finishFix(_ label: String) {
        stopFix()
        publish(label)
    }

    // This is the only reporting path. An offline retry requests a new fix;
    // neither a sample nor a pending place label is written to a queue.
    private func publish(_ label: String?) {
        guard ready, !stopped else { return }
        upload?.cancel()
        retry?.cancel()
        holdBackgroundTime()
        upload = Task {
            do {
                if let label {
                    let ticket = try await transport.ticket()
                    try Task.checkCancellation()
                    try await transport.publish(label, ticket)
                } else {
                    try Task.checkCancellation()
                    try await transport.withdraw()
                }
                try Task.checkCancellation()
                if rules.withdrawalPending && label == nil {
                    var next = rules
                    next.withdrawalPending = false
                    try persist(next)
                }
                status = label.map { "已共享 · " + $0 } ?? (rules.sharing ? "请先添加地点。" : "已关闭共享。")
                needsRetry = false
                watchNetwork()
                NotificationCenter.default.post(name: Self.updated, object: self)
            } catch {
                guard !Task.isCancelled else { return }
                status = rules.withdrawalPending ? "等待联网撤回。" : "尚未送达，连接恢复后会重新确认。"
                needsRetry = true
                if UIApplication.shared.applicationState == .active {
                    retry = Task {
                        try? await Task.sleep(nanoseconds: 30_000_000_000)
                        if !Task.isCancelled, needsRetry { refresh() }
                    }
                }
            }
            upload = nil
            if fixSince == nil { releaseBackgroundTime() }
        }
    }

    private func watchNetwork() {
        if !rules.sharing && !rules.withdrawalPending {
            path?.pathUpdateHandler = nil
            path?.cancel(); path = nil; offline = false
            return
        }
        guard path == nil else { return }
        let monitor = NWPathMonitor()
        path = monitor
        monitor.pathUpdateHandler = { [weak self] state in
            Task { @MainActor in
                guard let self, self.path === monitor else { return }
                let reconnect = self.offline || self.needsRetry
                self.offline = state.status != .satisfied
                if !self.offline && reconnect { self.refresh() }
            }
        }
        monitor.start(queue: DispatchQueue(label: "place-labels.network"))
    }

    /// End the old account's callbacks before replacing its authenticated session.
    public func stop() {
        stopped = true
        ready = false
        upload?.cancel()
        retry?.cancel()
        stopFix()
        path?.pathUpdateHandler = nil
        path?.cancel()
        path = nil
        manager.delegate = nil
        for region in manager.monitoredRegions where region.identifier.hasPrefix(regionPrefix) {
            manager.stopMonitoring(for: region)
        }
        releaseBackgroundTime()
    }

    private func holdBackgroundTime() {
        guard UIApplication.shared.applicationState != .active, backgroundTime == .invalid else { return }
        backgroundTime = UIApplication.shared.beginBackgroundTask(withName: "Place label") { [weak self] in
            guard let self else { return }
            self.upload?.cancel()
            self.upload = nil
            self.stopFix()
            self.needsRetry = true
            self.releaseBackgroundTime()
        }
    }

    private func releaseBackgroundTime() {
        guard backgroundTime != .invalid else { return }
        UIApplication.shared.endBackgroundTask(backgroundTime)
        backgroundTime = .invalid
    }
}

#endif
