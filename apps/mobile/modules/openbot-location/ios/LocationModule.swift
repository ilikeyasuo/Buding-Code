import CoreLocation
import ExpoModulesCore

struct NativeLocationFix: Record {
  @Field var latitude: Double = 0
  @Field var longitude: Double = 0
  @Field var accuracyMeters: Double? = nil
  @Field var timestampMs: Double = 0
}

private final class OneShotLocationDelegate: NSObject, CLLocationManagerDelegate {
  private let manager = CLLocationManager()
  private var permissionContinuation: CheckedContinuation<String, Never>?
  private var fixContinuation: CheckedContinuation<NativeLocationFix?, Never>?
  private var timeoutItem: DispatchWorkItem?

  override init() {
    super.init()
    manager.delegate = self
    manager.desiredAccuracy = kCLLocationAccuracyHundredMeters
  }

  func permissionStatus() -> String {
    switch manager.authorizationStatus {
    case .authorizedAlways, .authorizedWhenInUse:
      return "granted"
    case .notDetermined:
      return "undetermined"
    case .denied, .restricted:
      return "blocked"
    @unknown default:
      return "blocked"
    }
  }

  func requestPermission() async -> String {
    let current = permissionStatus()
    if current != "undetermined" { return current }
    return await withCheckedContinuation { continuation in
      self.permissionContinuation = continuation
      self.manager.requestWhenInUseAuthorization()
    }
  }

  func getCurrentLocation(maxAgeMs: Double, timeoutMs: Double) async -> NativeLocationFix? {
    guard permissionStatus() == "granted" else { return nil }
    if let cached = manager.location {
      let ageMs = Date().timeIntervalSince(cached.timestamp) * 1000
      if ageMs >= 0, ageMs <= maxAgeMs, cached.horizontalAccuracy >= 0, cached.horizontalAccuracy <= 1000 {
        return makeFix(cached)
      }
    }
    return await withCheckedContinuation { continuation in
      self.fixContinuation = continuation
      let item = DispatchWorkItem { [weak self] in
        guard let self, let pending = self.fixContinuation else { return }
        self.fixContinuation = nil
        pending.resume(returning: nil)
      }
      self.timeoutItem = item
      DispatchQueue.main.asyncAfter(deadline: .now() + timeoutMs / 1000.0, execute: item)
      self.manager.requestLocation()
    }
  }

  private func makeFix(_ location: CLLocation) -> NativeLocationFix {
    let fix = NativeLocationFix()
    fix.latitude = location.coordinate.latitude
    fix.longitude = location.coordinate.longitude
    fix.accuracyMeters = location.horizontalAccuracy >= 0 ? location.horizontalAccuracy : nil
    fix.timestampMs = location.timestamp.timeIntervalSince1970 * 1000
    return fix
  }

  func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
    let status = permissionStatus()
    guard status != "undetermined", let pending = permissionContinuation else { return }
    permissionContinuation = nil
    pending.resume(returning: status)
  }

  func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
    timeoutItem?.cancel()
    timeoutItem = nil
    guard let pending = fixContinuation else { return }
    fixContinuation = nil
    pending.resume(returning: locations.last.map(makeFix))
  }

  func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
    timeoutItem?.cancel()
    timeoutItem = nil
    guard let pending = fixContinuation else { return }
    fixContinuation = nil
    pending.resume(returning: nil)
  }
}

public class LocationModule: Module {
  private lazy var delegate = OneShotLocationDelegate()

  public func definition() -> ModuleDefinition {
    Name("OpenBotLocation")

    Function("isAvailable") { () -> Bool in
      true
    }

    AsyncFunction("getForegroundPermissionStatus") { () -> String in
      self.delegate.permissionStatus()
    }.runOnQueue(.main)

    AsyncFunction("requestForegroundPermission") { () async -> String in
      await self.delegate.requestPermission()
    }.runOnQueue(.main)

    AsyncFunction("getCurrentLocation") { (maxAgeMs: Double, timeoutMs: Double) async -> NativeLocationFix? in
      await self.delegate.getCurrentLocation(maxAgeMs: maxAgeMs, timeoutMs: timeoutMs)
    }.runOnQueue(.main)
  }
}
