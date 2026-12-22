import CoreLocation
import ExpoModulesCore

struct NativeLocationFix: Record {
  @Field var latitude: Double = 0
  @Field var longitude: Double = 0
  @Field var accuracyMeters: Double? = nil
  @Field var timestampMs: Double = 0
  @Field var place: String? = nil
}

private final class OneShotLocationDelegate: NSObject, CLLocationManagerDelegate {
  private let manager = CLLocationManager()
  private var permissionPromises: [Promise] = []
  private var fixPromises: [Promise] = []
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

  func requestPermission(promise: Promise) {
    let current = permissionStatus()
    if current != "undetermined" {
      promise.resolve(current)
      return
    }
    let shouldStart = permissionPromises.isEmpty
    permissionPromises.append(promise)
    if shouldStart {
      manager.requestWhenInUseAuthorization()
    }
  }

  func getCurrentLocation(maxAgeMs: Double, timeoutMs: Double, promise: Promise) {
    guard permissionStatus() == "granted" else {
      promise.resolve(nil)
      return
    }
    if let cached = manager.location {
      let ageMs = Date().timeIntervalSince(cached.timestamp) * 1000
      if ageMs >= 0, ageMs <= maxAgeMs, cached.horizontalAccuracy >= 0, cached.horizontalAccuracy <= 1000 {
        resolveWithGeocode(location: cached, promises: [promise])
        return
      }
    }
    let shouldStart = fixPromises.isEmpty
    fixPromises.append(promise)
    if shouldStart {
      let item = DispatchWorkItem { [weak self] in
        guard let self else { return }
        self.resolvePendingFixes(with: nil)
      }
      timeoutItem = item
      DispatchQueue.main.asyncAfter(deadline: .now() + timeoutMs / 1000.0, execute: item)
      manager.requestLocation()
    }
  }

  private func makeFix(_ location: CLLocation, place: String?) -> NativeLocationFix {
    let fix = NativeLocationFix()
    fix.latitude = location.coordinate.latitude
    fix.longitude = location.coordinate.longitude
    fix.accuracyMeters = location.horizontalAccuracy >= 0 ? location.horizontalAccuracy : nil
    fix.timestampMs = location.timestamp.timeIntervalSince1970 * 1000
    fix.place = place
    return fix
  }

  private func resolveWithGeocode(location: CLLocation, promises: [Promise]) {
    CLGeocoder().reverseGeocodeLocation(location) { [weak self] placemarks, _ in
      guard let self else { return }
      let place: String? = placemarks?.first.flatMap { mark in
        let parts = [mark.locality, mark.administrativeArea, mark.country]
          .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
          .filter { !$0.isEmpty }
        return parts.isEmpty ? nil : parts.joined(separator: ", ")
      }
      let fix = self.makeFix(location, place: place)
      for promise in promises {
        promise.resolve(fix)
      }
    }
  }

  private func resolvePendingFixes(with location: CLLocation?) {
    timeoutItem?.cancel()
    timeoutItem = nil
    let pending = fixPromises
    fixPromises = []
    if let location {
      resolveWithGeocode(location: location, promises: pending)
    } else {
      for promise in pending {
        promise.resolve(nil)
      }
    }
  }

  func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
    let status = permissionStatus()
    guard status != "undetermined", !permissionPromises.isEmpty else { return }
    let pending = permissionPromises
    permissionPromises = []
    for promise in pending {
      promise.resolve(status)
    }
  }

  func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
    resolvePendingFixes(with: locations.last)
  }

  func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
    resolvePendingFixes(with: nil)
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

    AsyncFunction("requestForegroundPermission") { (promise: Promise) in
      self.delegate.requestPermission(promise: promise)
    }.runOnQueue(.main)

    AsyncFunction("getCurrentLocation") { (maxAgeMs: Double, timeoutMs: Double, promise: Promise) in
      self.delegate.getCurrentLocation(maxAgeMs: maxAgeMs, timeoutMs: timeoutMs, promise: promise)
    }.runOnQueue(.main)
  }
}
