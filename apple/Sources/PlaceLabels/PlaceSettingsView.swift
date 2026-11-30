#if os(iOS)
import CoreLocation
import SwiftUI
import UIKit

public struct PlaceSettingsView: View {
    @Environment(\.dismiss) private var dismiss
    @ObservedObject private var sharing: PlaceSharingController
    public init(sharing: PlaceSharingController) { self.sharing = sharing }
    @State private var edit: LocalPlace?

    public var body: some View {
        NavigationView {
            List {
                Section {
                    Toggle("共享位置标签", isOn: Binding(get: { sharing.rules.sharing }, set: sharing.setSharing))
                    if sharing.rules.sharing {
                        Toggle("锁屏时自动更新", isOn: Binding(get: { sharing.rules.background }, set: sharing.setBackground))
                        if sharing.authorization == .denied || !sharing.precise ||
                            (sharing.rules.background && sharing.authorization != .authorizedAlways) {
                            Text("请在 iOS 设置中开启「精确位置」。锁屏自动更新还需要把本应用的定位权限设为「始终」。").font(.footnote)
                            Button("打开 iOS 设置") {
                                if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                            }
                        }
                        Button("立即更新", action: sharing.refresh)
                    }
                    if !sharing.status.isEmpty { Text(sharing.status).font(.footnote) }
                    if !sharing.regionError.isEmpty { Text(sharing.regionError).font(.footnote) }
                } header: { Text("地点共享") } footer: {
                    Text("定位只在这台 iPhone 上判定。服务端只收到你选择的共享文字。")
                }
                Section {
                    ForEach(sharing.rules.places) { place in
                        Button {
                            edit = place
                        } label: {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(place.name).foregroundColor(.primary)
                                Text("\(place.label) · \(Int(place.radius)) 米").font(.caption).foregroundColor(.secondary)
                            }
                        }
                    }
                    Button("添加地点") {
                        edit = LocalPlace(name: "", label: "", latitude: .nan, longitude: .nan, radius: 200)
                    }.disabled(sharing.rules.places.count >= 20)
                } header: { Text("我的地点 · \(sharing.rules.places.count)/20") } footer: {
                    Text("可以把多个地点设为同一个标签。定位明确处于所有地点之外时，显示「在外面」。")
                }
            }
            .disabled(!sharing.ready)
            .navigationTitle("地点共享")
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("完成") { dismiss() } } }
            .onAppear { sharing.start() }
            .sheet(item: $edit) { place in PlaceEditor(original: place, sharing: sharing) }
        }.navigationViewStyle(.stack)
    }
}

@MainActor
private final class PlaceCenterPicker: NSObject, ObservableObject, @preconcurrency CLLocationManagerDelegate {
    @Published private(set) var waiting = false
    @Published private(set) var message = ""
    private let manager = CLLocationManager()
    private var receive: ((CLLocationCoordinate2D) -> Void)?
    private var timeout: Task<Void, Never>?

    override init() {
        super.init()
        manager.desiredAccuracy = kCLLocationAccuracyBest
        manager.delegate = self
    }

    func pick(_ receive: @escaping (CLLocationCoordinate2D) -> Void) {
        self.receive = receive
        waiting = true
        message = ""
        if manager.authorizationStatus == .notDetermined { manager.requestWhenInUseAuthorization() }
        else { request() }
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        if waiting, manager.authorizationStatus != .notDetermined { request() }
    }
    private func request() {
        guard manager.authorizationStatus == .authorizedAlways || manager.authorizationStatus == .authorizedWhenInUse,
              manager.accuracyAuthorization == .fullAccuracy else {
            message = "请允许精确定位，或粘贴地点坐标。"; cancel(); return
        }
        manager.requestLocation()
        timeout?.cancel()
        timeout = Task {
            try? await Task.sleep(nanoseconds: 20_000_000_000)
            if !Task.isCancelled { message = "未取得定位，请重试或粘贴坐标。"; cancel() }
        }
    }
    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard waiting else { return }
        if let point = locations.last, (0...100).contains(point.horizontalAccuracy),
           abs(point.timestamp.timeIntervalSinceNow) <= 30 {
            receive?(point.coordinate)
        } else { message = "精度不足，请重试或粘贴坐标。" }
        cancel()
    }
    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        if waiting { message = "取不到当前位置，请重试或粘贴坐标。"; cancel() }
    }
    func cancel() { timeout?.cancel(); timeout = nil; manager.stopUpdatingLocation(); receive = nil; waiting = false }
}

private struct PlaceEditor: View {
    let original: LocalPlace
    @ObservedObject var sharing: PlaceSharingController
    @Environment(\.dismiss) private var dismiss
    @StateObject private var picker = PlaceCenterPicker()
    @State private var name: String
    @State private var label: String
    @State private var center: String
    @State private var radius: Double
    @State private var failed = false
    @State private var confirmRemoval = false

    init(original: LocalPlace, sharing: PlaceSharingController) {
        self.original = original
        self.sharing = sharing
        _name = State(initialValue: original.name)
        _label = State(initialValue: original.label)
        _center = State(initialValue: original.latitude.isFinite ? "\(original.latitude), \(original.longitude)" : "")
        _radius = State(initialValue: original.radius)
    }

    private var draft: LocalPlace? {
        let parts = center.split { $0 == "," || $0 == "，" || $0.isWhitespace }
        guard parts.count == 2, let lat = Double(parts[0]), let lon = Double(parts[1]) else { return nil }
        let value = LocalPlace(id: original.id, name: name.trimmingCharacters(in: .whitespacesAndNewlines),
                              label: label.trimmingCharacters(in: .whitespacesAndNewlines).precomposedStringWithCanonicalMapping,
                              latitude: lat, longitude: lon, radius: radius)
        return value.valid ? value : nil
    }

    var body: some View {
        NavigationView {
            Form {
                Section("地点名称") { TextField("仅自己可见，例如「本次远征的酒店」", text: $name) }
                Section {
                    TextField("例如「在家」「在酒店」「在剧场」", text: $label)
                } header: { Text("对外共享的文字") } footer: { Text("最多 32 个字符，可使用文字、数字、空格、・和短横线。") }
                Section {
                    Button(picker.waiting ? "正在定位…" : "使用当前位置") {
                        picker.pick { center = "\($0.latitude), \($0.longitude)" }
                    }.disabled(picker.waiting)
                    TextField("纬度, 经度", text: $center).keyboardType(.numbersAndPunctuation)
                        .disableAutocorrection(true).textInputAutocapitalization(.never)
                    if !picker.message.isEmpty { Text(picker.message).font(.footnote) }
                    Stepper("覆盖半径 · \(Int(radius)) 米", value: $radius, in: 50...2000, step: 50)
                } header: { Text("地点范围") } footer: { Text("也可以提前粘贴坐标。地点名称、中心和半径只存在这台手机。") }
                if !original.name.isEmpty {
                    Button("删除地点", role: .destructive) { confirmRemoval = true }
                }
                if failed { Text("无法保存地点变更，请重试。").foregroundColor(.red) }
            }
            .navigationTitle(original.name.isEmpty ? "添加地点" : "编辑地点")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("取消") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存") {
                        guard let draft else { return }
                        do { try sharing.save(draft); dismiss() } catch { failed = true }
                    }.disabled(draft == nil || picker.waiting)
                }
            }
            .alert("删除这个地点？", isPresented: $confirmRemoval) {
                Button("删除", role: .destructive) {
                    do { try sharing.remove(original.id); dismiss() } catch { failed = true }
                }
                Button("取消", role: .cancel) {}
            }.onDisappear { picker.cancel() }
        }.navigationViewStyle(.stack)
    }
}

#endif
