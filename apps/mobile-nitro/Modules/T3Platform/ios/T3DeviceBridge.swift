internal import CoreLocation
internal import Foundation
#if canImport(HealthKit)
internal import HealthKit
#endif
internal import LocalAuthentication
internal import UIKit

// MARK: - Privacy Curtain & Keep Awake

@MainActor
final class T3PrivacyCurtainManager {
  static let shared = T3PrivacyCurtainManager()

  private var enabled = false
  private var observers: [NSObjectProtocol] = []
  private var curtainTag = 0x5433_4355

  func setEnabled(_ next: Bool) {
    enabled = next
    if next {
      installObservers()
      if UIApplication.shared.applicationState != .active {
        showCurtain()
      }
    } else {
      removeObservers()
      hideCurtain()
    }
  }

  private func installObservers() {
    guard observers.isEmpty else { return }
    let center = NotificationCenter.default
    observers = [
      center.addObserver(
        forName: UIApplication.willResignActiveNotification, object: nil, queue: .main
      ) { [weak self] _ in
        MainActor.assumeIsolated { self?.showCurtain() }
      },
      center.addObserver(
        forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main
      ) { [weak self] _ in
        MainActor.assumeIsolated { self?.showCurtain() }
      },
      center.addObserver(
        forName: UIScene.willDeactivateNotification, object: nil, queue: .main
      ) { [weak self] _ in
        MainActor.assumeIsolated { self?.showCurtain() }
      },
      center.addObserver(
        forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main
      ) { [weak self] _ in
        MainActor.assumeIsolated { self?.hideCurtain() }
      },
      center.addObserver(
        forName: UIScene.didActivateNotification, object: nil, queue: .main
      ) { [weak self] _ in
        MainActor.assumeIsolated { self?.hideCurtain() }
      },
    ]
  }

  private func removeObservers() {
    for observer in observers { NotificationCenter.default.removeObserver(observer) }
    observers.removeAll()
  }

  private func activeWindows() -> [UIWindow] {
    UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .flatMap(\.windows)
  }

  private func showCurtain() {
    guard enabled else { return }
    for window in activeWindows() {
      if window.viewWithTag(curtainTag) != nil { continue }
      let blur = UIVisualEffectView(effect: UIBlurEffect(style: .systemChromeMaterial))
      blur.tag = curtainTag
      blur.frame = window.bounds
      blur.autoresizingMask = [.flexibleWidth, .flexibleHeight]
      blur.isUserInteractionEnabled = false
      window.addSubview(blur)
    }
  }

  private func hideCurtain() {
    for window in activeWindows() {
      window.viewWithTag(curtainTag)?.removeFromSuperview()
    }
  }
}

enum T3KeepAwakeManager {
  static func setEnabled(_ enabled: Bool) {
    DispatchQueue.main.async {
      UIApplication.shared.isIdleTimerDisabled = enabled
    }
  }
}

// MARK: - Biometrics (LocalAuthentication)

enum T3BiometricAuth {
  static func biometricType() -> String {
    let context = LAContext()
    var error: NSError?
    if context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &error) {
      switch context.biometryType {
      case .faceID:
        return "faceId"
      case .touchID:
        return "touchId"
      default:
        return "biometric"
      }
    }
    var fallbackError: NSError?
    if context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &fallbackError) {
      return "passcode"
    }
    return "none"
  }

  static func authenticate(reason: String) async -> String {
    let context = LAContext()
    var error: NSError?
    guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else {
      return "unavailable"
    }
    let prompt = reason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      ? "Authenticate to continue"
      : reason
    do {
      let ok = try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: prompt)
      return ok ? "authenticated" : "failed"
    } catch let authError as LAError {
      switch authError.code {
      case .userCancel, .systemCancel, .appCancel:
        return "cancelled"
      case .biometryNotAvailable, .biometryNotEnrolled, .passcodeNotSet:
        return "unavailable"
      default:
        return "failed"
      }
    } catch {
      return "failed"
    }
  }
}

// MARK: - CoreLocation Bridge

@MainActor
final class T3LocationBridge: NSObject, CLLocationManagerDelegate {
  static let shared = T3LocationBridge()

  private var manager: CLLocationManager?
  private var continuation: CheckedContinuation<String, Never>?
  private var timeoutTask: Task<Void, Never>?

  func captureCurrentLocation(mayAskPermission: Bool) async -> String {
    if continuation != nil {
      return Self.jsonString(["ok": false, "error": "A location request is already in progress."])
    }
    guard CLLocationManager.locationServicesEnabled() else {
      return Self.jsonString([
        "ok": false,
        "permissionDenied": true,
        "error": "Location Services are turned off on this device.",
      ])
    }
    let manager = self.manager ?? CLLocationManager()
    self.manager = manager
    manager.delegate = self
    manager.desiredAccuracy = kCLLocationAccuracyHundredMeters

    let status = manager.authorizationStatus
    if status == .denied || status == .restricted {
      return Self.jsonString([
        "ok": false,
        "permissionDenied": true,
        "error": "Location permission was denied. Enable Location access in iOS Settings.",
      ])
    }
    if status == .notDetermined && !mayAskPermission {
      return Self.jsonString([
        "ok": false,
        "permissionDenied": true,
        "error": "Location permission has not been granted yet.",
      ])
    }

    return await withCheckedContinuation { cont in
      self.continuation = cont
      self.timeoutTask?.cancel()
      self.timeoutTask = Task { [weak self] in
        try? await Task.sleep(nanoseconds: 15_000_000_000)
        guard let self, self.continuation != nil else { return }
        self.finish(
          Self.jsonString([
            "ok": false,
            "error": "Timed out waiting for a GPS fix.",
          ])
        )
      }
      if status == .notDetermined {
        manager.requestWhenInUseAuthorization()
      } else {
        manager.requestLocation()
      }
    }
  }

  nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
    Task { @MainActor in
      guard self.continuation != nil else { return }
      switch manager.authorizationStatus {
      case .authorizedWhenInUse, .authorizedAlways:
        manager.requestLocation()
      case .denied, .restricted:
        self.finish(
          Self.jsonString([
            "ok": false,
            "permissionDenied": true,
            "error": "Location permission was denied. Enable Location access in iOS Settings.",
          ])
        )
      case .notDetermined:
        break
      @unknown default:
        break
      }
    }
  }

  nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
    guard let location = locations.last else { return }
    Task { @MainActor in
      guard self.continuation != nil else { return }
      let place = await Self.reverseGeocode(location)
      var payload: [String: Any] = [
        "ok": true,
        "latitude": location.coordinate.latitude,
        "longitude": location.coordinate.longitude,
        "capturedAt": ISO8601DateFormatter().string(from: location.timestamp),
      ]
      if location.horizontalAccuracy >= 0 {
        payload["accuracyMeters"] = location.horizontalAccuracy
      }
      if let place, !place.isEmpty {
        payload["place"] = place
      }
      self.finish(Self.jsonString(payload))
    }
  }

  nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
    Task { @MainActor in
      guard self.continuation != nil else { return }
      let clError = error as? CLError
      let denied = clError?.code == .denied
      self.finish(
        Self.jsonString([
          "ok": false,
          "permissionDenied": denied,
          "error": denied
            ? "Location permission was denied. Enable Location access in iOS Settings."
            : error.localizedDescription,
        ])
      )
    }
  }

  private func finish(_ result: String) {
    timeoutTask?.cancel()
    timeoutTask = nil
    let cont = continuation
    continuation = nil
    cont?.resume(returning: result)
  }

  private static func reverseGeocode(_ location: CLLocation) async -> String? {
    await withCheckedContinuation { cont in
      CLGeocoder().reverseGeocodeLocation(location) { placemarks, _ in
        guard let mark = placemarks?.first else {
          cont.resume(returning: nil)
          return
        }
        let parts = [mark.locality, mark.administrativeArea, mark.country]
          .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
          .filter { !$0.isEmpty }
        cont.resume(returning: parts.isEmpty ? nil : parts.joined(separator: ", "))
      }
    }
  }

  fileprivate static func jsonString(_ object: [String: Any]) -> String {
    guard let data = try? JSONSerialization.data(withJSONObject: object),
      let text = String(data: data, encoding: .utf8)
    else { return "{\"ok\":false,\"error\":\"Serialization failed\"}" }
    return text
  }
}

// MARK: - HealthKit Bridge

#if canImport(HealthKit)
private struct T3HealthQuantity {
  let identifier: HKQuantityTypeIdentifier
  let unit: HKUnit
  let total: Bool
  let scale: Double
  let decimals: Int

  var type: HKQuantityType { HKQuantityType(identifier) }
}

private enum T3HealthCatalog {
  static let bpm = HKUnit.count().unitDivided(by: .minute())

  static let quantities: [String: T3HealthQuantity] = [
    "steps": T3HealthQuantity(identifier: .stepCount, unit: .count(), total: true, scale: 1, decimals: 0),
    "distance": T3HealthQuantity(identifier: .distanceWalkingRunning, unit: .meter(), total: true, scale: 1, decimals: 0),
    "activeEnergy": T3HealthQuantity(identifier: .activeEnergyBurned, unit: .kilocalorie(), total: true, scale: 1, decimals: 0),
    "dietaryEnergy": T3HealthQuantity(identifier: .dietaryEnergyConsumed, unit: .kilocalorie(), total: true, scale: 1, decimals: 0),
    "heartRate": T3HealthQuantity(identifier: .heartRate, unit: bpm, total: false, scale: 1, decimals: 1),
    "restingHeartRate": T3HealthQuantity(identifier: .restingHeartRate, unit: bpm, total: false, scale: 1, decimals: 1),
    "heartRateVariability": T3HealthQuantity(identifier: .heartRateVariabilitySDNN, unit: .secondUnit(with: .milli), total: false, scale: 1, decimals: 1),
    "weight": T3HealthQuantity(identifier: .bodyMass, unit: .gramUnit(with: .kilo), total: false, scale: 1, decimals: 1),
    "bodyFat": T3HealthQuantity(identifier: .bodyFatPercentage, unit: .percent(), total: false, scale: 100, decimals: 1),
    "water": T3HealthQuantity(identifier: .dietaryWater, unit: .literUnit(with: .milli), total: true, scale: 1, decimals: 0),
    "caffeine": T3HealthQuantity(identifier: .dietaryCaffeine, unit: .gramUnit(with: .milli), total: true, scale: 1, decimals: 0),
    "protein": T3HealthQuantity(identifier: .dietaryProtein, unit: .gram(), total: true, scale: 1, decimals: 1),
    "carbohydrates": T3HealthQuantity(identifier: .dietaryCarbohydrates, unit: .gram(), total: true, scale: 1, decimals: 1),
    "fat": T3HealthQuantity(identifier: .dietaryFatTotal, unit: .gram(), total: true, scale: 1, decimals: 1),
  ]

  static let writableQuantities: Set<String> = [
    "steps", "distance", "activeEnergy", "heartRate", "weight", "bodyFat",
    "water", "caffeine", "dietaryEnergy", "protein", "carbohydrates", "fat",
  ]

  static let workoutDistances: [HKQuantityTypeIdentifier] = [
    .distanceWalkingRunning, .distanceCycling, .distanceSwimming,
  ]

  static let activities: [String: HKWorkoutActivityType] = [
    "running": .running,
    "walking": .walking,
    "cycling": .cycling,
    "swimming": .swimming,
    "hiking": .hiking,
    "yoga": .yoga,
    "strengthTraining": .traditionalStrengthTraining,
    "hiit": .highIntensityIntervalTraining,
    "elliptical": .elliptical,
    "rowing": .rowing,
    "dance": .cardioDance,
    "pilates": .pilates,
    "tennis": .tennis,
    "soccer": .soccer,
    "basketball": .basketball,
    "climbing": .climbing,
    "crossTraining": .crossTraining,
    "stairs": .stairClimbing,
    "coreTraining": .coreTraining,
    "mindAndBody": .mindAndBody,
    "other": .other,
  ]

  static let readActivityNames: [HKWorkoutActivityType: String] = {
    var names: [HKWorkoutActivityType: String] = [:]
    for (name, type) in activities { names[type] = name }
    names[.functionalStrengthTraining] = "strengthTraining"
    names[.socialDance] = "dance"
    names[.stairs] = "stairs"
    return names
  }()

  static func workoutDistance(for activity: HKWorkoutActivityType) -> HKQuantityTypeIdentifier {
    switch activity {
    case .cycling: return .distanceCycling
    case .swimming: return .distanceSwimming
    default: return .distanceWalkingRunning
    }
  }

  static func readTypes(_ names: [String]) -> Set<HKObjectType> {
    var types = Set<HKObjectType>()
    for name in names {
      if let quantity = quantities[name] { types.insert(quantity.type) }
      switch name {
      case "sleep": types.insert(HKCategoryType(.sleepAnalysis))
      case "mindfulMinutes": types.insert(HKCategoryType(.mindfulSession))
      case "workouts":
        types.insert(HKWorkoutType.workoutType())
        types.insert(HKQuantityType(.activeEnergyBurned))
        for distance in workoutDistances { types.insert(HKQuantityType(distance)) }
      default: break
      }
    }
    return types
  }

  static func shareTypes(_ names: [String]) -> Set<HKSampleType> {
    var types = Set<HKSampleType>()
    for name in names {
      if writableQuantities.contains(name), let quantity = quantities[name] {
        types.insert(quantity.type)
      }
      switch name {
      case "sleep": types.insert(HKCategoryType(.sleepAnalysis))
      case "mindfulMinutes": types.insert(HKCategoryType(.mindfulSession))
      case "workouts":
        types.insert(HKWorkoutType.workoutType())
        types.insert(HKQuantityType(.activeEnergyBurned))
        for distance in workoutDistances { types.insert(HKQuantityType(distance)) }
      default: break
      }
    }
    return types
  }

  static func parseDate(_ raw: String?) -> Date? {
    guard let raw, !raw.isEmpty else { return nil }
    let fractional = ISO8601DateFormatter()
    fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    if let d = fractional.date(from: raw) { return d }
    if let d = ISO8601DateFormatter().date(from: raw) { return d }
    let day = DateFormatter()
    day.dateFormat = "yyyy-MM-dd"
    day.timeZone = TimeZone.current
    return day.date(from: raw)
  }

  static func rounded(_ value: Double, _ decimals: Int) -> Double {
    let factor = pow(10.0, Double(decimals))
    return (value * factor).rounded() / factor
  }
}
#endif

enum T3HealthBridge {
  static func isAvailable() -> Bool {
    #if canImport(HealthKit)
    return HKHealthStore.isHealthDataAvailable()
    #else
    return false
    #endif
  }

  static func read(optionsJson: String, mayAskPermission: Bool) async -> String {
    #if canImport(HealthKit)
    guard HKHealthStore.isHealthDataAvailable() else {
      return T3LocationBridge.jsonString([
        "ok": false,
        "error": "Apple Health is not available on this device.",
      ])
    }
    guard let data = optionsJson.data(using: .utf8),
      let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      let types = json["types"] as? [String], !types.isEmpty
    else {
      return T3LocationBridge.jsonString(["ok": false, "error": "Invalid health read options."])
    }
    guard let start = T3HealthCatalog.parseDate(json["startDate"] as? String),
      let end = T3HealthCatalog.parseDate(json["endDate"] as? String),
      end >= start
    else {
      return T3LocationBridge.jsonString([
        "ok": false,
        "error": "Invalid or missing startDate/endDate in health read options.",
      ])
    }
    let groupBy: String
    if let rawGroupBy = json["groupBy"], !(rawGroupBy is NSNull) {
      guard let rawGroupByString = rawGroupBy as? String else {
        return T3LocationBridge.jsonString([
          "ok": false,
          "error": "Invalid groupBy in health read options (expected day, week, or total).",
        ])
      }
      let trimmedGroupBy = rawGroupByString.trimmingCharacters(in: .whitespacesAndNewlines)
      if trimmedGroupBy.isEmpty {
        groupBy = "day"
      } else if trimmedGroupBy == "day" || trimmedGroupBy == "week" || trimmedGroupBy == "total" {
        groupBy = trimmedGroupBy
      } else {
        return T3LocationBridge.jsonString([
          "ok": false,
          "error": "Invalid groupBy '\(trimmedGroupBy)' in health read options (expected day, week, or total).",
        ])
      }
    } else {
      groupBy = "day"
    }
    let store = HKHealthStore()
    let readSet = T3HealthCatalog.readTypes(types)
    if readSet.isEmpty {
      return T3LocationBridge.jsonString([
        "ok": false,
        "error": "None of the requested health metrics are supported by Apple Health.",
      ])
    }

    do {
      let authStatus = try await withCheckedThrowingContinuation {
        (cont: CheckedContinuation<HKAuthorizationRequestStatus, Error>) in
        store.getRequestStatusForAuthorization(toShare: [], read: readSet) { status, error in
          if let error { cont.resume(throwing: error) } else { cont.resume(returning: status) }
        }
      }
      if authStatus == .shouldRequest {
        if !mayAskPermission {
          return T3LocationBridge.jsonString([
            "ok": false,
            "permissionDenied": true,
            "error": "Apple Health authorization has not been granted yet.",
          ])
        }
        try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
          store.requestAuthorization(toShare: [], read: readSet) { _, error in
            if let error { cont.resume(throwing: error) } else { cont.resume() }
          }
        }
      }
    } catch {
      return T3LocationBridge.jsonString([
        "ok": false,
        "permissionDenied": true,
        "error": error.localizedDescription,
      ])
    }

    let calendar = Calendar.current
    let component: Calendar.Component = groupBy == "week" ? .weekOfYear : .day
    var buckets: [DateInterval] = []
    if groupBy == "total" {
      buckets = [DateInterval(start: start, end: end)]
    } else if var cursor = calendar.dateInterval(of: component, for: start)?.start {
      while cursor < end, buckets.count < 400 {
        guard let next = calendar.date(byAdding: component, value: 1, to: cursor) else { break }
        buckets.append(DateInterval(start: cursor, end: next))
        cursor = next
      }
      if buckets.isEmpty { buckets = [DateInterval(start: start, end: end)] }
    } else {
      buckets = [DateInterval(start: start, end: end)]
    }

    let bucketLabels = buckets.map { interval -> String in
      let parts = calendar.dateComponents([.year, .month, .day], from: interval.start)
      return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }

    var totals: [String: Any] = [:]
    var ranges: [String: Any] = [:]
    var latest: [String: Any] = [:]
    var noData: [String] = []
    var answer: [String: Any] = [
      "v": 1,
      "timeZone": TimeZone.current.identifier,
      "buckets": bucketLabels,
    ]
    let predicate = HKQuery.predicateForSamples(withStart: start, end: end, options: [])
    let intervalComponents = groupBy == "week" ? DateComponents(day: 7) : DateComponents(day: 1)

    for metric in types {
      if let quantity = T3HealthCatalog.quantities[metric] {
        let samplePred = HKSamplePredicate.quantitySample(type: quantity.type, predicate: predicate)
        if quantity.total {
          let values: [Any]
          if groupBy == "total" {
            let stats = try? await HKStatisticsQueryDescriptor(predicate: samplePred, options: .cumulativeSum).result(for: store)
            let sum = stats?.sumQuantity()?.doubleValue(for: quantity.unit)
            values = [sum.map { T3HealthCatalog.rounded($0 * quantity.scale, quantity.decimals) } ?? NSNull()]
          } else {
            let col = try? await HKStatisticsCollectionQueryDescriptor(
              predicate: samplePred,
              options: .cumulativeSum,
              anchorDate: buckets.first?.start ?? start,
              intervalComponents: intervalComponents
            ).result(for: store)
            values = buckets.map { bucket -> Any in
              let sum = col?.statistics(for: bucket.start)?.sumQuantity()?.doubleValue(for: quantity.unit)
              return sum.map { T3HealthCatalog.rounded($0 * quantity.scale, quantity.decimals) } ?? NSNull()
            }
          }
          if values.allSatisfy({ $0 is NSNull }) { noData.append(metric) }
          totals[metric] = values
        } else {
          let opts: HKStatisticsOptions = [.discreteAverage, .discreteMin, .discreteMax]
          let values: [Any]
          if groupBy == "total" {
            let stats = try? await HKStatisticsQueryDescriptor(predicate: samplePred, options: opts).result(for: store)
            values = [Self.rangeJson(stats, quantity)]
          } else {
            let col = try? await HKStatisticsCollectionQueryDescriptor(
              predicate: samplePred,
              options: opts,
              anchorDate: buckets.first?.start ?? start,
              intervalComponents: intervalComponents
            ).result(for: store)
            values = buckets.map { Self.rangeJson(col?.statistics(for: $0.start), quantity) }
          }
          if values.allSatisfy({ $0 is NSNull }) { noData.append(metric) }
          ranges[metric] = values
          if let newest = try? await HKSampleQueryDescriptor(
            predicates: [.quantitySample(type: quantity.type, predicate: predicate)],
            sortDescriptors: [SortDescriptor(\.endDate, order: .reverse)],
            limit: 1
          ).result(for: store).first {
            let v = newest.quantity.doubleValue(for: quantity.unit) * quantity.scale
            latest[metric] = [
              T3HealthCatalog.rounded(v, quantity.decimals),
              ISO8601DateFormatter().string(from: newest.endDate),
            ]
          }
        }
      } else if metric == "sleep" {
        let samples = (try? await HKSampleQueryDescriptor(
          predicates: [.categorySample(type: HKCategoryType(.sleepAnalysis), predicate: predicate)],
          sortDescriptors: [SortDescriptor(\.startDate)],
          limit: nil
        ).result(for: store)) ?? []
        if samples.isEmpty { noData.append(metric) }
        let totalMinutes = Int((samples.reduce(0.0) { $0 + $1.endDate.timeIntervalSince($1.startDate) } / 60.0).rounded())
        answer["sleep"] = samples.isEmpty ? [] : [["minutes": totalMinutes, "samples": samples.count]]
      } else if metric == "mindfulMinutes" {
        let samples = (try? await HKSampleQueryDescriptor(
          predicates: [.categorySample(type: HKCategoryType(.mindfulSession), predicate: predicate)],
          sortDescriptors: [SortDescriptor(\.startDate)],
          limit: nil
        ).result(for: store)) ?? []
        if samples.isEmpty { noData.append(metric) }
        let totalMinutes = Int((samples.reduce(0.0) { $0 + $1.endDate.timeIntervalSince($1.startDate) } / 60.0).rounded())
        totals[metric] = [samples.isEmpty ? NSNull() : totalMinutes]
      } else if metric == "workouts" {
        let workouts = (try? await HKSampleQueryDescriptor(
          predicates: [.workout(predicate)],
          sortDescriptors: [SortDescriptor(\.startDate, order: .reverse)],
          limit: 30
        ).result(for: store)) ?? []
        if workouts.isEmpty { noData.append(metric) }
        let fmt = ISO8601DateFormatter()
        answer["workouts"] = workouts.map { workout -> [Any] in
          [
            T3HealthCatalog.readActivityNames[workout.workoutActivityType]
              ?? String(workout.workoutActivityType.rawValue),
            fmt.string(from: workout.startDate),
            Int((workout.duration / 60.0).rounded()),
          ]
        }
      } else {
        noData.append(metric)
      }
    }

    answer["totals"] = totals
    answer["ranges"] = ranges
    answer["latest"] = latest
    return T3LocationBridge.jsonString([
      "ok": true,
      "healthData": answer,
      "noData": noData,
    ])
    #else
    return T3LocationBridge.jsonString([
      "ok": false,
      "error": "HealthKit is not linked in this iOS build.",
    ])
    #endif
  }

  static func write(samplesJson: String, mayAskPermission: Bool) async -> String {
    #if canImport(HealthKit)
    guard HKHealthStore.isHealthDataAvailable() else {
      return T3LocationBridge.jsonString([
        "ok": false,
        "error": "Apple Health is not available on this device.",
      ])
    }
    guard let data = samplesJson.data(using: .utf8),
      let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      let samples = json["samples"] as? [[String: Any]], !samples.isEmpty
    else {
      return T3LocationBridge.jsonString(["ok": false, "error": "No health samples to write."])
    }

    let names = samples.compactMap { $0["type"] as? String }
    let shareSet = T3HealthCatalog.shareTypes(names)
    guard !shareSet.isEmpty else {
      return T3LocationBridge.jsonString([
        "ok": false,
        "error": "Requested health metric types are not writable in Apple Health.",
      ])
    }

    for sample in samples {
      if let rawEnd = sample["endDate"], !(rawEnd is NSNull) {
        guard let rawEndString = rawEnd as? String else {
          return T3LocationBridge.jsonString([
            "ok": false,
            "savedCount": 0,
            "error": "Invalid endDate in health write sample.",
          ])
        }
        let trimmedEnd = rawEndString.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmedEnd.isEmpty, T3HealthCatalog.parseDate(trimmedEnd) == nil {
          return T3LocationBridge.jsonString([
            "ok": false,
            "savedCount": 0,
            "error": "Invalid endDate '\(trimmedEnd)' in health write sample.",
          ])
        }
      }
    }

    let store = HKHealthStore()
    do {
      let authStatus = try await withCheckedThrowingContinuation {
        (cont: CheckedContinuation<HKAuthorizationRequestStatus, Error>) in
        store.getRequestStatusForAuthorization(toShare: shareSet, read: []) { status, error in
          if let error { cont.resume(throwing: error) } else { cont.resume(returning: status) }
        }
      }
      if authStatus == .shouldRequest {
        if !mayAskPermission {
          return T3LocationBridge.jsonString([
            "ok": false,
            "permissionDenied": true,
            "error": "Apple Health authorization has not been granted yet.",
          ])
        }
        try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
          store.requestAuthorization(toShare: shareSet, read: []) { _, error in
            if let error { cont.resume(throwing: error) } else { cont.resume() }
          }
        }
      }
    } catch {
      return T3LocationBridge.jsonString([
        "ok": false,
        "permissionDenied": true,
        "error": error.localizedDescription,
      ])
    }

    var savedCount = 0
    var deniedCount = 0
    var results: [String] = []
    for sample in samples {
      guard let typeName = sample["type"] as? String,
        let start = T3HealthCatalog.parseDate(sample["startDate"] as? String)
      else {
        results.append("failed")
        continue
      }
      let end: Date
      if let rawEnd = sample["endDate"], !(rawEnd is NSNull) {
        guard let rawEndString = rawEnd as? String else {
          return T3LocationBridge.jsonString([
            "ok": false,
            "savedCount": savedCount,
            "results": results + ["failed"],
            "error": "Invalid endDate in health write sample.",
          ])
        }
        let trimmedEnd = rawEndString.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmedEnd.isEmpty {
          end = start
        } else if let parsedEnd = T3HealthCatalog.parseDate(trimmedEnd) {
          end = parsedEnd
        } else {
          return T3LocationBridge.jsonString([
            "ok": false,
            "savedCount": savedCount,
            "results": results + ["failed"],
            "error": "Invalid endDate '\(trimmedEnd)' in health write sample.",
          ])
        }
      } else {
        end = start
      }
      guard end >= start else {
        results.append("failed")
        continue
      }
      let required: HKObjectType? =
        typeName == "workouts"
        ? HKWorkoutType.workoutType()
        : T3HealthCatalog.shareTypes([typeName]).first
      guard let required else {
        results.append("unsupported")
        continue
      }
      guard store.authorizationStatus(for: required) == .sharingAuthorized else {
        deniedCount += 1
        results.append("denied")
        continue
      }

      if typeName == "workouts" {
        let rawActivity = (sample["activity"] as? String ?? sample["note"] as? String)?
          .trimmingCharacters(in: .whitespacesAndNewlines)
        guard let rawActivity, !rawActivity.isEmpty,
          let activity = T3HealthCatalog.activities[rawActivity]
            ?? UInt(rawActivity).flatMap(HKWorkoutActivityType.init(rawValue:))
        else {
          results.append("unsupported")
          continue
        }
        let energyKcal = (sample["energyKcal"] as? NSNumber)?.doubleValue
        let distanceMeters = (sample["distanceMeters"] as? NSNumber)?.doubleValue
        if energyKcal != nil,
          store.authorizationStatus(for: HKQuantityType(.activeEnergyBurned)) != .sharingAuthorized
        {
          deniedCount += 1
          results.append("denied")
          continue
        }
        let distanceType = HKQuantityType(T3HealthCatalog.workoutDistance(for: activity))
        if distanceMeters != nil, store.authorizationStatus(for: distanceType) != .sharingAuthorized {
          deniedCount += 1
          results.append("denied")
          continue
        }
        do {
          try await Self.saveWorkout(
            store: store,
            activity: activity,
            start: start,
            end: end,
            energyKcal: energyKcal,
            distanceMeters: distanceMeters
          )
          savedCount += 1
          results.append("saved")
        } catch {
          if (error as? HKError)?.code == .errorAuthorizationDenied {
            deniedCount += 1
            results.append("denied")
          } else {
            results.append("failed")
          }
        }
        continue
      }

      let object: HKObject?
      if T3HealthCatalog.writableQuantities.contains(typeName),
        let quantity = T3HealthCatalog.quantities[typeName],
        let value = (sample["value"] as? NSNumber)?.doubleValue
      {
        object = HKQuantitySample(
          type: quantity.type,
          quantity: HKQuantity(unit: quantity.unit, doubleValue: value / quantity.scale),
          start: start,
          end: end
        )
      } else if typeName == "sleep" {
        object = HKCategorySample(
          type: HKCategoryType(.sleepAnalysis),
          value: HKCategoryValueSleepAnalysis.asleepUnspecified.rawValue,
          start: start,
          end: end
        )
      } else if typeName == "mindfulMinutes" {
        object = HKCategorySample(
          type: HKCategoryType(.mindfulSession),
          value: HKCategoryValue.notApplicable.rawValue,
          start: start,
          end: end
        )
      } else {
        object = nil
      }

      guard let object else {
        results.append("unsupported")
        continue
      }

      do {
        try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
          store.save(object) { success, error in
            if let error {
              cont.resume(throwing: error)
            } else if success {
              cont.resume()
            } else {
              cont.resume(throwing: NSError(domain: "T3HealthBridge", code: 1))
            }
          }
        }
        savedCount += 1
        results.append("saved")
      } catch {
        if (error as? HKError)?.code == .errorAuthorizationDenied {
          deniedCount += 1
          results.append("denied")
        } else {
          results.append("failed")
        }
      }
    }

    if savedCount == 0 {
      return T3LocationBridge.jsonString([
        "ok": false,
        "permissionDenied": deniedCount > 0,
        "savedCount": 0,
        "results": results,
        "error": deniedCount > 0
          ? "Apple Health write permission was denied. Enable Health write access in Settings."
          : "Could not save health samples to Apple Health.",
      ])
    }

    return T3LocationBridge.jsonString([
      "ok": true,
      "savedCount": savedCount,
      "results": results,
    ])
    #else
    return T3LocationBridge.jsonString([
      "ok": false,
      "error": "HealthKit is not linked in this iOS build.",
    ])
    #endif
  }

  #if canImport(HealthKit)
  private static func saveWorkout(
    store: HKHealthStore,
    activity: HKWorkoutActivityType,
    start: Date,
    end: Date,
    energyKcal: Double?,
    distanceMeters: Double?
  ) async throws {
    let configuration = HKWorkoutConfiguration()
    configuration.activityType = activity
    let builder = HKWorkoutBuilder(healthStore: store, configuration: configuration, device: .local())
    try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
      builder.beginCollection(withStart: start) { _, error in
        if let error { cont.resume(throwing: error) } else { cont.resume() }
      }
    }
    var extraSamples: [HKSample] = []
    if let kcal = energyKcal {
      extraSamples.append(
        HKQuantitySample(
          type: HKQuantityType(.activeEnergyBurned),
          quantity: HKQuantity(unit: .kilocalorie(), doubleValue: kcal),
          start: start,
          end: end
        )
      )
    }
    if let meters = distanceMeters {
      extraSamples.append(
        HKQuantitySample(
          type: HKQuantityType(T3HealthCatalog.workoutDistance(for: activity)),
          quantity: HKQuantity(unit: .meter(), doubleValue: meters),
          start: start,
          end: end
        )
      )
    }
    if !extraSamples.isEmpty {
      try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
        builder.add(extraSamples) { _, error in
          if let error { cont.resume(throwing: error) } else { cont.resume() }
        }
      }
    }
    try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
      builder.endCollection(withEnd: end) { _, error in
        if let error { cont.resume(throwing: error) } else { cont.resume() }
      }
    }
    try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
      builder.finishWorkout { _, error in
        if let error { cont.resume(throwing: error) } else { cont.resume() }
      }
    }
  }

  private static func rangeJson(_ stats: HKStatistics?, _ quantity: T3HealthQuantity) -> Any {
    guard let stats,
      let avg = stats.averageQuantity()?.doubleValue(for: quantity.unit),
      let min = stats.minimumQuantity()?.doubleValue(for: quantity.unit),
      let max = stats.maximumQuantity()?.doubleValue(for: quantity.unit)
    else { return NSNull() }
    return [avg, min, max].map { T3HealthCatalog.rounded($0 * quantity.scale, quantity.decimals) }
  }
  #endif
}
