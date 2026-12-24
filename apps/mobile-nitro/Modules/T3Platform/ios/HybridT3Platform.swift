internal import CommonCrypto
internal import CoreMotion
internal import CoreText
internal import CryptoKit
internal import Foundation
internal import Network
internal import NitroModules
internal import os
internal import Security
internal import StoreKit
internal import UIKit
internal import UserNotifications

final class HybridT3Platform: HybridT3PlatformSpec {
  private static let launchLog = OSLog(subsystem: "com.t3tools.nitrotrial", category: .pointsOfInterest)

  func markStartupPhase(phase: String) throws {
    os_signpost(.event, log: Self.launchLog, name: "Startup phase", "%{public}@", phase)
  }

  func markLiveThreadShellSubmitted() throws {
    os_signpost(.event, log: Self.launchLog, name: "Live thread shell submitted")
  }

  func takePrefetchedGetSync(url: String) throws -> PrefetchedHttpResponse? {
    T3StartupPrefetch.shared.takeIfReady(url: url)
  }

  func takePrefetchedGet(url: String) throws -> any Promise<PrefetchedHttpResponse?> {
    return .async {
      await T3StartupPrefetch.shared.take(url: url)
    }
  }

  func getAppState() throws -> String { DeviceSignals.shared.appState }

  func getLastBackgroundDurationMs() throws -> Double? {
    DeviceSignals.shared.lastBackgroundDurationMs
  }

  func wasPhoneLockedSinceLastActive() throws -> Bool {
    DeviceSignals.shared.wasPhoneLockedSinceLastActive
  }

  func setAppStateListener(listener: (any Callback<(String), Void>)?) throws {
    DeviceSignals.shared.appStateListener = listener
  }

  func getNetworkPath() throws -> NetworkPath { DeviceSignals.shared.networkPath }

  func setNetworkPathListener(listener: (any Callback<(NetworkPath), Void>)?) throws {
    DeviceSignals.shared.networkPathListener = listener
  }

  private static let keychainService = "com.t3tools.nitrotrial.secure-store"

  func randomBytes(length: Double) throws -> ArrayBuffer {
    var bytes = Data(count: Int(length))
    let status = bytes.withUnsafeMutableBytes { pointer in
      SecRandomCopyBytes(kSecRandomDefault, Int(length), pointer.baseAddress!)
    }
    guard status == errSecSuccess else {
      throw RuntimeError("SecRandomCopyBytes failed with status \(status)")
    }
    return try ArrayBuffer.copy(data: bytes)
  }

  func digest(algorithm: String, data: ArrayBuffer) throws -> ArrayBuffer {
    let input = data.toData(copyIfNeeded: false)
    let output: Data
    switch algorithm {
    case "MD5": output = Data(Insecure.MD5.hash(data: input))
    case "SHA-1": output = Data(Insecure.SHA1.hash(data: input))
    case "SHA-256": output = Data(SHA256.hash(data: input))
    case "SHA-384": output = Data(SHA384.hash(data: input))
    case "SHA-512": output = Data(SHA512.hash(data: input))
    default: throw RuntimeError("Unsupported digest algorithm \(algorithm)")
    }
    return try ArrayBuffer.copy(data: output)
  }

  func pbkdf2Sha256(password: String, saltHex: String, iterations: Double) throws -> ArrayBuffer {
    let rounds = max(1, Int(iterations))
    let passwordBytes = Array(password.utf8)
    let saltBytes = Self.decodeHexBytes(saltHex)
    guard !saltBytes.isEmpty else {
      throw RuntimeError("Invalid PBKDF2 salt")
    }
    var derived = [UInt8](repeating: 0, count: 32)
    let status = derived.withUnsafeMutableBytes { derivedBuf in
      saltBytes.withUnsafeBytes { saltBuf in
        passwordBytes.withUnsafeBytes { passBuf in
          CCKeyDerivationPBKDF(
            CCPBKDFAlgorithm(kCCPBKDF2),
            passBuf.bindMemory(to: Int8.self).baseAddress,
            passwordBytes.count,
            saltBuf.bindMemory(to: UInt8.self).baseAddress,
            saltBytes.count,
            CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA256),
            UInt32(rounds),
            derivedBuf.bindMemory(to: UInt8.self).baseAddress,
            derived.count
          )
        }
      }
    }
    guard status == kCCSuccess else {
      throw RuntimeError("PBKDF2 derivation failed with status \(status)")
    }
    return try ArrayBuffer.copy(data: Data(derived))
  }

  private static func decodeHexBytes(_ hex: String) -> [UInt8] {
    let chars = Array(hex)
    guard chars.count % 2 == 0 else { return [] }
    var out: [UInt8] = []
    out.reserveCapacity(chars.count / 2)
    var index = 0
    while index < chars.count {
      guard let byte = UInt8(String(chars[index..<(index + 2)]), radix: 16) else { return [] }
      out.append(byte)
      index += 2
    }
    return out
  }

  func getSecureItem(key: String) throws -> String? {
    let cached = T3StartupPrefetch.shared.cachedSecureItem(for: key)
    if cached.hit { return cached.value }
    var query = Self.query(key)
    query[kSecReturnData as String] = true
    query[kSecMatchLimit as String] = kSecMatchLimitOne
    var result: AnyObject?
    let status = SecItemCopyMatching(query as CFDictionary, &result)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess, let data = result as? Data else {
      throw RuntimeError("Keychain read failed with status \(status)")
    }
    return String(decoding: data, as: UTF8.self)
  }

  func setSecureItem(key: String, value: String) throws {
    T3StartupPrefetch.shared.invalidateSecureItem(for: key)
    let data = Data(value.utf8)
    let update = [kSecValueData as String: data] as CFDictionary
    var status = SecItemUpdate(Self.query(key) as CFDictionary, update)
    if status == errSecItemNotFound {
      var insert = Self.query(key)
      insert[kSecValueData as String] = data
      insert[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
      status = SecItemAdd(insert as CFDictionary, nil)
    }
    guard status == errSecSuccess else {
      throw RuntimeError("Keychain write failed with status \(status)")
    }
  }

  func removeSecureItem(key: String) throws {
    T3StartupPrefetch.shared.invalidateSecureItem(for: key)
    let status = SecItemDelete(Self.query(key) as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else {
      throw RuntimeError("Keychain delete failed with status \(status)")
    }
  }

  func generateDpopKey() throws -> ArrayBuffer {
    let key = P256.Signing.PrivateKey()
    return try ArrayBuffer.copy(data: key.rawRepresentation + key.publicKey.x963Representation)
  }

  func dpopKeyMatches(privateKey: ArrayBuffer, publicKey: ArrayBuffer) throws -> Bool {
    let key = try P256.Signing.PrivateKey(rawRepresentation: privateKey.toData(copyIfNeeded: true))
    return key.publicKey.x963Representation == publicKey.toData(copyIfNeeded: true)
  }

  func signDpop(privateKey: ArrayBuffer, signingInput: ArrayBuffer) throws -> ArrayBuffer {
    let key = try P256.Signing.PrivateKey(rawRepresentation: privateKey.toData(copyIfNeeded: true))
    let signature = try key.signature(for: signingInput.toData(copyIfNeeded: true))
    return try ArrayBuffer.copy(data: signature.rawRepresentation)
  }

  func readCacheFile(path: String) throws -> any Promise<String?> {
    return .async {
      let url = try Self.cacheURL(path)
      guard FileManager.default.fileExists(atPath: url.path) else { return nil }
      let data = try Data(contentsOf: url)
      // LZFSE data starts with "bvx". A damaged compressed copy counts as missing; damaged plain
      // text is an error, because it can hold drafts.
      let packed = data.starts(with: "bvx".utf8)
      let unpacked = packed ? try? (data as NSData).decompressed(using: .lzfse) as Data : nil
      let text = String(bytes: unpacked ?? data, encoding: .utf8)
      if text == nil, !packed { throw RuntimeError("Invalid text in \(path)") }
      return text
    }
  }

  func readCacheFileSync(path: String) throws -> String? {
    try? String(contentsOf: try Self.cacheURL(path), encoding: .utf8)
  }

  func writeCacheFile(path: String, contents: String) throws -> any Promise<Void> {
    return .async { try Self.writeCacheData(path, Data(contents.utf8)) }
  }

  func writeCompressedCacheFile(path: String, contents: String) throws -> any Promise<Void> {
    return .async {
      try Self.writeCacheData(path, (Data(contents.utf8) as NSData).compressed(using: .lzfse) as Data)
    }
  }

  func writeCacheFileBytes(path: String, contents: ArrayBuffer) throws -> any Promise<Void> {
    let data = contents.toData(copyIfNeeded: true)
    return .async { try Self.writeCacheData(path, data) }
  }

  private static func writeCacheData(_ path: String, _ data: Data) throws {
    let url = try Self.cacheURL(path)
    try FileManager.default.createDirectory(
      at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    try data.write(to: url, options: .atomic)
  }

  func readCacheFileBytes(path: String) throws -> any Promise<ArrayBuffer> {
    return .async {
      try ArrayBuffer.copy(data: Data(contentsOf: try Self.cacheURL(path), options: .mappedIfSafe))
    }
  }

  func readCacheFilePart(path: String, offset: Double, length: Double) throws -> any Promise<ArrayBuffer> {
    return .async {
      guard let start = UInt64(exactly: offset), let count = Int(exactly: length),
            (1...8_388_608).contains(count) else { throw RuntimeError("Invalid file range") }
      let file = try FileHandle(forReadingFrom: Self.cacheURL(path))
      defer { try? file.close() }
      try file.seek(toOffset: start)
      guard let data = try file.read(upToCount: count), data.count == count else {
        throw RuntimeError("The file changed during upload")
      }
      return try ArrayBuffer.copy(data: data)
    }
  }

  func copyCacheFile(path: String, destination: String) throws -> any Promise<String> {
    return .async {
      let copy = try Self.cacheURL(destination)
      try FileManager.default.copyItem(at: Self.cacheURL(path), to: copy)
      return copy.absoluteString
    }
  }

  func uploadCacheFile(
    id: String, url: String, path: String, contentType: String,
    onProgress: any Callback<(Double), Void>
  ) throws -> any Promise<Double> {
    let file = try Self.cacheURL(path)
    guard let target = URL(string: url) else { throw RuntimeError("Invalid upload URL") }
    var request = URLRequest(url: target)
    request.httpMethod = "POST"
    request.setValue(contentType, forHTTPHeaderField: "Content-Type")
    // Streams the file from disk, so a large video never passes through JS.
    let task = Task { () throws -> Double in
      let (_, response) = try await URLSession.shared.upload(
        for: request, fromFile: file, delegate: UploadProgress(onProgress))
      return Double((response as? HTTPURLResponse)?.statusCode ?? 0)
    }
    Uploads.shared.set(id, task)
    return .async {
      defer { Uploads.shared.finish(id, task) }
      return try await task.value
    }
  }

  func cancelUpload(id: String) throws {
    Uploads.shared.cancel(id)
  }

  func cacheFilesSize(path: String) throws -> any Promise<Double> {
    return .async {
      let url = try Self.cacheURL(path)
      let keys: Set<URLResourceKey> = [.totalFileAllocatedSizeKey, .isRegularFileKey]
      guard let files = FileManager.default.enumerator(at: url, includingPropertiesForKeys: [.totalFileAllocatedSizeKey, .isRegularFileKey]) else {
        let values = try? url.resourceValues(forKeys: keys)
        return Double(values?.totalFileAllocatedSize ?? 0)
      }
      var total = 0
      for case let file as URL in files {
        let values = try? file.resourceValues(forKeys: keys)
        if values?.isRegularFile == true { total += values?.totalFileAllocatedSize ?? 0 }
      }
      return Double(total)
    }
  }

  func appVersion() throws -> String {
    let info = Bundle.main.infoDictionary
    let version = info?["CFBundleShortVersionString"] as? String ?? "0.0.0"
    guard let build = info?["CFBundleVersion"] as? String else { return version }
    return "\(version) (\(build))"
  }

  func removeCacheFiles(path: String) throws -> any Promise<Void> {
    return .async {
      let url = try Self.cacheURL(path)
      guard FileManager.default.fileExists(atPath: url.path) else { return }
      try FileManager.default.removeItem(at: url)
    }
  }

  func openURL(url: String) throws -> any Promise<Bool> {
    return .async { @MainActor in
      guard let target = URL(string: url), UIApplication.shared.canOpenURL(target) else { return false }
      return await UIApplication.shared.open(target)
    }
  }

  func openAppSettings() throws {
    DispatchQueue.main.async {
      guard let target = URL(string: UIApplication.openSettingsURLString) else { return }
      UIApplication.shared.open(target)
    }
  }

  func requestReview() throws -> any Promise<Void> {
    return .async { @MainActor in
      // TestFlight shows the sheet but cannot submit a rating from it.
      guard Bundle.main.appStoreReceiptURL?.lastPathComponent != "sandboxReceipt",
        let scene = UIApplication.shared.connectedScenes
          .compactMap({ $0 as? UIWindowScene })
          .first(where: { $0.activationState == .foregroundActive })
      else { return }
      AppStore.requestReview(in: scene)
    }
  }

  func readPlayStoreUpdate() throws -> any Promise<Double?> {
    return .async { nil }
  }

  func pastedText() throws -> any Promise<String?> {
    return .async { @MainActor in UIPasteboard.general.string }
  }

  func copyText(text: String) throws {
    DispatchQueue.main.async {
      UIPasteboard.general.string = text
      UINotificationFeedbackGenerator().notificationOccurred(.success)
    }
  }

  func getAppBuild() throws -> AppBuild {
    let info = Bundle.main.infoDictionary ?? [:]
    #if DEBUG
    let apsEnvironment = "sandbox"
    #else
    let apsEnvironment = "production"
    #endif
    return MainActor.assumeIsolated {
      AppBuild(
        bundleId: Bundle.main.bundleIdentifier ?? "",
        version: info["CFBundleShortVersionString"] as? String ?? "",
        systemVersion: UIDevice.current.systemVersion,
        deviceName: UIDevice.current.name,
        apsEnvironment: apsEnvironment)
    }
  }

  func setOpenURLListener(listener: (any Callback<(String), Void>)?) throws {
    T3AppEvents.shared.setOpenURLListener(listener)
  }

  func getNotificationPermission() throws -> any Promise<String> {
    return .async {
      Self.describe(await UNUserNotificationCenter.current().notificationSettings().authorizationStatus)
    }
  }

  func requestNotificationPermission() throws -> any Promise<String> {
    return .async {
      let center = UNUserNotificationCenter.current()
      if await center.notificationSettings().authorizationStatus == .notDetermined {
        _ = try? await center.requestAuthorization(options: [.alert, .badge, .sound])
      }
      return Self.describe(await center.notificationSettings().authorizationStatus)
    }
  }

  func registerForPushNotifications() throws -> any Promise<String> {
    return .async { try await T3AppEvents.shared.registerForPushNotifications() }
  }

  func setNotificationResponseListener(listener: (any Callback<(String), Void>)?) throws {
    T3AppEvents.shared.setNotificationResponseListener(listener)
  }

  func setForegroundSuppressedDeepLink(deepLink: String?) throws {
    T3AppEvents.shared.setForegroundSuppressedDeepLink(deepLink)
  }

  func setForegroundSuppressedOpenBotAgents(onlyMyAgents: Bool, suppressedAgentKeys: [String])
    throws
  {
    T3AppEvents.shared.setForegroundSuppressedOpenBotAgents(onlyMyAgents, suppressedAgentKeys)
  }

  func setAccelerometerListener(
    listener: (any Callback<(Double, Double, Double, Double), Void>)?
  ) throws {
    AccelerometerSignal.shared.setListener(listener)
  }

  func isSystemColorsAvailable() throws -> Bool { false }

  func getSystemColorPalettesJson() throws -> String { "" }

  func deviceManufacturer() throws -> String { "Apple" }

  private static let registeredFontAssetsLock = NSLock()
  private static var registeredFontAssets = Set<String>()

  func registerFontAsset(assetName: String) throws -> Bool {
    guard !assetName.isEmpty else { return false }
    let alreadyRegistered = Self.registeredFontAssetsLock.withLock {
      Self.registeredFontAssets.contains(assetName)
    }
    if alreadyRegistered { return true }
    guard let asset = NSDataAsset(name: assetName),
      let provider = CGDataProvider(data: asset.data as CFData),
      let font = CGFont(provider)
    else { return false }
    var error: Unmanaged<CFError>?
    let registered = CTFontManagerRegisterGraphicsFont(font, &error)
    if registered {
      Self.registeredFontAssetsLock.withLock { _ = Self.registeredFontAssets.insert(assetName) }
      return true
    }
    // Already registered under the same PostScript name is still usable.
    if let cfError = error?.takeRetainedValue(),
      CFErrorGetCode(cfError) == CTFontManagerError.alreadyRegistered.rawValue
    {
      Self.registeredFontAssetsLock.withLock { _ = Self.registeredFontAssets.insert(assetName) }
      return true
    }
    return false
  }

  func setWidgetSnapshot(kind: String, json: String, expiryTimestampsMs: [Double]) throws {
    T3AppGroupStore.setWidgetSnapshot(
      kind: kind, json: json, expiryTimestampsMs: expiryTimestampsMs)
  }

  func hasInstalledWidget(kind: String) throws -> any Promise<Bool> {
    return .async { await T3AppGroupStore.hasInstalledWidget(kind: kind) }
  }

  func areLiveActivitiesEnabled() throws -> Bool {
    T3LiveActivityManager.shared.areLiveActivitiesEnabled()
  }

  func startAgentLiveActivity(propsJson: String, staleDateMs: Double) throws
    -> any Promise<String?>
  {
    return .async {
      await T3LiveActivityManager.shared.start(propsJson: propsJson, staleDateMs: staleDateMs)
    }
  }

  func updateAgentLiveActivity(activityId: String, propsJson: String, staleDateMs: Double) throws
    -> any Promise<Void>
  {
    return .async {
      await T3LiveActivityManager.shared.update(
        activityId: activityId, propsJson: propsJson, staleDateMs: staleDateMs)
    }
  }

  func endAgentLiveActivity(activityId: String) throws -> any Promise<Void> {
    return .async {
      await T3LiveActivityManager.shared.end(activityId: activityId)
    }
  }

  func endAllAgentLiveActivities() throws -> any Promise<Void> {
    return .async {
      await T3LiveActivityManager.shared.endAll()
    }
  }

  func dismissEndedAgentLiveActivities() throws {
    T3LiveActivityManager.shared.dismissEnded()
  }

  func getActiveAgentLiveActivityIds() throws -> [String] {
    T3LiveActivityManager.shared.activeIds()
  }

  func getAgentLiveActivityPushToken(activityId: String) throws -> String? {
    T3LiveActivityManager.shared.pushToken(for: activityId)
  }

  func setLiveActivityPushTokenListener(
    listener: (any Callback<(String, String), Void>)?
  ) throws {
    T3LiveActivityManager.shared.setPushTokenListener(listener)
  }

  func configureAndroidAgentNotifications(
    deviceId: String, userId: String, scheme: String, ongoingEnabled: Bool
  ) throws {}

  func clearAndroidAgentNotifications() throws {}

  func openAndroidLiveUpdateSettings() throws -> Bool { false }

  func getIncomingSharePayloads() throws -> [IncomingSharePayload] {
    T3AppGroupStore.getIncomingSharePayloads()
  }

  func clearIncomingSharePayloads() throws {
    T3AppGroupStore.clearIncomingSharePayloads()
  }

  func setIncomingShareListener(listener: (any Callback<(), Void>)?) throws {
    T3AppEvents.shared.setIncomingShareListener(listener)
  }

  func removeFileAtUri(uri: String) throws -> any Promise<Void> {
    return .async {
      await T3AppGroupStore.removeFileAtUri(uri)
    }
  }

  func setAppShortcuts(items: [AppShortcutItem]) throws {
    T3AppShortcutsManager.setShortcuts(items)
  }

  func setAppShortcutListener(listener: (any Callback<(String), Void>)?) throws {
    T3AppEvents.shared.setAppShortcutListener(listener)
  }

  func setIntentCatalog(json: String) throws {
    T3AppEvents.shared.setIntentCatalog(json)
  }

  func setIntentListener(listener: (any Callback<(String), Void>)?) throws {
    T3AppEvents.shared.setIntentListener(listener)
  }

  func resolveIntent(id: String, replyJson: String) throws {
    T3AppEvents.shared.resolveIntent(id, replyJson)
  }

  func readHomeWidgetEdits() throws -> String {
    T3AppGroupStore.readHomeWidgetEdits()
  }

  func removeHomeWidgetEdits(keys: [String], revs: [Double]) throws {
    T3AppGroupStore.removeHomeWidgetEdits(keys, revs: revs)
  }

  func requestPinHomeWidget(key: String) throws -> Bool { false }

  func getCurrentLocation(mayAskPermission: Bool) throws -> any Promise<String> {
    return .async {
      await T3LocationBridge.shared.captureCurrentLocation(mayAskPermission: mayAskPermission)
    }
  }

  func readHealthData(optionsJson: String, mayAskPermission: Bool) throws -> any Promise<String> {
    return .async {
      await T3HealthBridge.read(optionsJson: optionsJson, mayAskPermission: mayAskPermission)
    }
  }

  func writeHealthData(samplesJson: String, mayAskPermission: Bool) throws -> any Promise<String> {
    return .async {
      await T3HealthBridge.write(samplesJson: samplesJson, mayAskPermission: mayAskPermission)
    }
  }

  func isLocationAvailable() throws -> Bool {
    true
  }

  func isHealthAvailable() throws -> Bool {
    T3HealthBridge.isAvailable()
  }

  func getBiometricType() throws -> String {
    T3BiometricAuth.biometricType()
  }

  func authenticateBiometric(reason: String) throws -> any Promise<String> {
    return .async {
      await T3BiometricAuth.authenticate(reason: reason)
    }
  }

  func setPrivacyCurtainEnabled(enabled: Bool) throws {
    DispatchQueue.main.async {
      MainActor.assumeIsolated {
        T3PrivacyCurtainManager.shared.setEnabled(enabled)
      }
    }
  }

  func setKeepAwake(enabled: Bool) throws {
    T3KeepAwakeManager.setEnabled(enabled)
  }

  func startRemoteViewerProxy(token: String) throws -> any Promise<Double> {
    return .async {
      try await T3RemoteViewerProxy.shared.start(token: token)
    }
  }

  func stopRemoteViewerProxy() throws -> any Promise<Void> {
    return .async {
      await T3RemoteViewerProxy.shared.stop()
    }
  }

  func respondRemoteViewerProxy(
    requestId: String, status: Double, headersJson: String, bodyBase64: String
  ) throws {
    T3RemoteViewerProxy.shared.respond(
      requestId: requestId, status: Int(status), headersJson: headersJson, bodyBase64: bodyBase64)
  }

  func sendRemoteViewerProxySocket(socketId: String, text: String?, binaryBase64: String?) throws {
    T3RemoteViewerProxy.shared.socketSend(
      socketId: socketId, text: text, binaryBase64: binaryBase64)
  }

  func closeRemoteViewerProxySocket(socketId: String, code: Double, reason: String) throws {
    T3RemoteViewerProxy.shared.socketClose(socketId: socketId, code: Int(code), reason: reason)
  }

  func setRemoteViewerProxyEventListener(
    listener: (any Callback<(String, String), Void>)?
  ) throws {
    T3RemoteViewerProxy.shared.setEventListener(listener)
  }

  func setOpenBotNotificationSound(sound: String) throws {
    T3OpenBotNotificationSound.shared.setSound(sound)
  }

  func previewNotificationSound(sound: String) throws -> any Promise<Void> {
    return .async {
      T3OpenBotNotificationSound.shared.preview(sound)
    }
  }

  func setBrowserHardwareKeyListener(
    listener: (any Callback<(String, String, Double), Void>)?
  ) throws {
    DispatchQueue.main.async {
      MainActor.assumeIsolated {
        T3BrowserHardwareKeys.shared.setListener(listener)
      }
    }
  }

  func getAppIcon() throws -> any Promise<String?> {
    return .async {
      await T3AppIconManager.shared.getIcon()
    }
  }

  func setAppIcon(id: String) throws -> any Promise<Void> {
    return .async {
      try await T3AppIconManager.shared.setIcon(id)
    }
  }

  func cropCacheImage(
    path: String,
    originX: Double,
    originY: Double,
    width: Double,
    height: Double,
    outputSize: Double,
    quality: Double
  ) throws -> any Promise<ArrayBuffer> {
    return .async {
      let url = try Self.cacheURL(path)
      guard let image = UIImage(contentsOfFile: url.path) else {
        throw RuntimeError("Could not decode cached image")
      }
      let imgWidth = image.size.width * image.scale
      let imgHeight = image.size.height * image.scale
      guard imgWidth > 0, imgHeight > 0 else {
        throw RuntimeError("Cached image has empty dimensions")
      }
      let cropW = max(1.0, min(width, imgWidth))
      let cropH = max(1.0, min(height, imgHeight))
      let cropX = max(0.0, min(originX, imgWidth - cropW))
      let cropY = max(0.0, min(originY, imgHeight - cropH))
      let maxEdge = max(cropW, cropH)
      let targetEdge = max(1.0, min(outputSize, maxEdge))
      let targetWidth = max(1.0, ((cropW / maxEdge) * targetEdge).rounded())
      let targetHeight = max(1.0, ((cropH / maxEdge) * targetEdge).rounded())
      let format = UIGraphicsImageRendererFormat()
      format.scale = 1.0
      format.opaque = true
      let renderer = UIGraphicsImageRenderer(
        size: CGSize(width: targetWidth, height: targetHeight),
        format: format)
      let rendered = renderer.image { _ in
        let scaleX = targetWidth / cropW
        let scaleY = targetHeight / cropH
        image.draw(
          in: CGRect(
            x: -cropX * scaleX,
            y: -cropY * scaleY,
            width: imgWidth * scaleX,
            height: imgHeight * scaleY))
      }
      let clampedQuality = max(0.1, min(1.0, quality))
      guard let jpeg = rendered.jpegData(compressionQuality: clampedQuality) else {
        throw RuntimeError("Could not encode cropped JPEG")
      }
      return ArrayBuffer.copy(data: jpeg)
    }
  }

  private static func describe(_ status: UNAuthorizationStatus) -> String {
    switch status {
    case .authorized, .provisional, .ephemeral: return "granted"
    case .denied: return "denied"
    default: return "undetermined"
    }
  }

  /// Caches/t3code/<path>. The system may purge it, which only costs a refetch.
  private static func cacheURL(_ path: String) throws -> URL {
    let components = path.split(separator: "/")
    guard !components.isEmpty, !components.contains(where: { $0 == ".." || $0 == "." }) else {
      throw RuntimeError("Invalid cache path \(path)")
    }
    let base = try FileManager.default
      .url(for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
      .appendingPathComponent("t3code", isDirectory: true)
    return components.reduce(base) { $0.appendingPathComponent(String($1)) }
  }

  private static func query(_ key: String) -> [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: keychainService,
      kSecAttrAccount as String: key,
    ]
  }
}

/// Running uploads by caller id, so JS can abort one.
private final class Uploads: @unchecked Sendable {
  static let shared = Uploads()
  private let lock = NSLock()
  private var tasks: [String: Task<Double, Error>] = [:]

  func set(_ id: String, _ task: Task<Double, Error>) {
    lock.withLock { tasks[id] = task }
  }

  func finish(_ id: String, _ task: Task<Double, Error>) {
    lock.withLock { if tasks[id] == task { tasks[id] = nil } }
  }

  func cancel(_ id: String) {
    lock.withLock { tasks.removeValue(forKey: id) }?.cancel()
  }
}

private final class UploadProgress: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
  private let onProgress: any Callback<(Double), Void>

  init(_ onProgress: any Callback<(Double), Void>) { self.onProgress = onProgress }

  func urlSession(
    _ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64,
    totalBytesSent: Int64, totalBytesExpectedToSend: Int64
  ) {
    guard totalBytesExpectedToSend > 0 else { return }
    onProgress.callAndForget(Double(totalBytesSent) / Double(totalBytesExpectedToSend))
  }
}

/// App lifecycle and network path, observed once for the process; HybridT3Platform instances read it.
private final class DeviceSignals: @unchecked Sendable {
  static let shared = DeviceSignals()

  private let lock = NSLock()
  private var state = "active"
  private var backgroundedAtMs: Double?
  private var completedBackgroundDurationMs: Double?
  private var phoneLockedWhileAway = false
  private var completedPhoneLocked = false
  private var path = NetworkPath(status: "unknown", kind: "none")
  private var onAppState: (any Callback<(String), Void>)?
  private var onNetworkPath: (any Callback<(NetworkPath), Void>)?
  private let monitor = NWPathMonitor()

  private init() {
    if Thread.isMainThread {
      let initial = MainActor.assumeIsolated { Self.describe(UIApplication.shared.applicationState) }
      self.state = initial
      if initial == "background" {
        self.backgroundedAtMs = Date().timeIntervalSince1970 * 1_000
      }
    } else {
      DispatchQueue.main.async {
        MainActor.assumeIsolated {
          self.update(state: Self.describe(UIApplication.shared.applicationState))
        }
      }
    }
    let center = NotificationCenter.default
    let notifications: [(Notification.Name, String)] = [
      (UIApplication.didBecomeActiveNotification, "active"),
      (UIApplication.willResignActiveNotification, "inactive"),
      (UIApplication.didEnterBackgroundNotification, "background"),
      (UIScene.didActivateNotification, "active"),
      (UIScene.willDeactivateNotification, "inactive"),
      (UIScene.didEnterBackgroundNotification, "background"),
    ]
    for (name, value) in notifications {
      center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
        self?.update(state: value)
      }
    }
    center.addObserver(
      forName: UIApplication.protectedDataWillBecomeUnavailableNotification,
      object: nil,
      queue: .main
    ) { [weak self] _ in
      self?.markPhoneLocked()
    }
    monitor.pathUpdateHandler = { [weak self] update in
      self?.update(path: Self.describe(update))
    }
    monitor.start(queue: DispatchQueue(label: "t3.platform.network-path"))
  }

  var appState: String { lock.withLock { state } }
  var lastBackgroundDurationMs: Double? { lock.withLock { completedBackgroundDurationMs } }
  var wasPhoneLockedSinceLastActive: Bool { lock.withLock { completedPhoneLocked } }
  var networkPath: NetworkPath { lock.withLock { path } }

  var appStateListener: (any Callback<(String), Void>)? {
    get { lock.withLock { onAppState } }
    set { lock.withLock { onAppState = newValue } }
  }

  var networkPathListener: (any Callback<(NetworkPath), Void>)? {
    get { lock.withLock { onNetworkPath } }
    set { lock.withLock { onNetworkPath = newValue } }
  }

  private func markPhoneLocked() {
    lock.withLock {
      phoneLockedWhileAway = true
    }
  }

  private func update(state next: String) {
    let nowMs = Date().timeIntervalSince1970 * 1_000
    let listener: (any Callback<(String), Void>)? = lock.withLock {
      guard state != next else { return nil }
      state = next
      if next == "background" {
        backgroundedAtMs = nowMs
        completedBackgroundDurationMs = nil
        completedPhoneLocked = false
      } else if next == "active" {
        if let started = backgroundedAtMs {
          completedBackgroundDurationMs = max(0, nowMs - started)
          backgroundedAtMs = nil
        } else {
          completedBackgroundDurationMs = nil
        }
        completedPhoneLocked = phoneLockedWhileAway
        phoneLockedWhileAway = false
      }
      return onAppState
    }
    listener?.callAndForget(next)
  }

  private func update(path next: NetworkPath) {
    let listener: (any Callback<(NetworkPath), Void>)? = lock.withLock {
      guard path.status != next.status || path.kind != next.kind else { return nil }
      path = next
      return onNetworkPath
    }
    listener?.callAndForget(next)
  }

  private static func describe(_ state: UIApplication.State) -> String {
    switch state {
    case .active: return "active"
    case .background: return "background"
    default: return "inactive"
    }
  }

  private static func describe(_ path: NWPath) -> NetworkPath {
    guard path.status == .satisfied else { return NetworkPath(status: "offline", kind: "none") }
    let kind =
      path.usesInterfaceType(.wifi)
      ? "wifi"
      : path.usesInterfaceType(.cellular)
        ? "cellular" : path.usesInterfaceType(.wiredEthernet) ? "wired" : "other"
    return NetworkPath(status: "online", kind: kind)
  }
}

/// Lazy CoreMotion accelerometer stream: allocated and running only while a listener is attached.
private final class AccelerometerSignal: @unchecked Sendable {
  static let shared = AccelerometerSignal()
  private let lock = NSLock()
  private var manager: CMMotionManager?
  private var queue: OperationQueue?
  private var listener: (any Callback<(Double, Double, Double, Double), Void>)?

  func setListener(_ next: (any Callback<(Double, Double, Double, Double), Void>)?) {
    lock.lock()
    defer { lock.unlock() }
    listener = next
    guard let next else {
      manager?.stopAccelerometerUpdates()
      manager = nil
      queue = nil
      return
    }
    let motion = manager ?? CMMotionManager()
    guard motion.isAccelerometerAvailable else { return }
    manager = motion
    motion.accelerometerUpdateInterval = 0.05
    let opQueue = queue ?? {
      let q = OperationQueue()
      q.name = "t3.platform.accelerometer"
      q.maxConcurrentOperationCount = 1
      return q
    }()
    queue = opQueue
    motion.stopAccelerometerUpdates()
    motion.startAccelerometerUpdates(to: opQueue) { data, _ in
      guard let data else { return }
      next.callAndForget(
        data.acceleration.x, data.acceleration.y, data.acceleration.z, data.timestamp * 1_000)
    }
  }
}

private final class T3AppIconManager: @unchecked Sendable {
  static let shared = T3AppIconManager()
  private let iconPrefix = "AppIcon"
  private let defaultIcon = "default"

  @MainActor
  func getIcon() -> String? {
    guard UIApplication.shared.supportsAlternateIcons else { return nil }
    guard let name = UIApplication.shared.alternateIconName, name.hasPrefix(iconPrefix) else {
      return defaultIcon
    }
    let suffix = name.dropFirst(iconPrefix.count)
    return suffix.prefix(1).lowercased() + suffix.dropFirst()
  }

  @MainActor
  func setIcon(_ id: String) async throws {
    let name: String? =
      id == defaultIcon ? nil : iconPrefix + id.prefix(1).uppercased() + id.dropFirst()
    guard UIApplication.shared.alternateIconName != name else { return }
    try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
      UIApplication.shared.setAlternateIconName(name) { error in
        if let error {
          continuation.resume(throwing: error)
        } else {
          continuation.resume(returning: ())
        }
      }
    }
  }
}
