import AppIntents
import ExpoModulesCore
import Foundation

// MARK: - Catalog

public struct OpenBotIntentCatalog: Codable, Sendable {
  public struct OpenBotBot: Codable, Sendable {
    public var environmentId: String
    public var botId: String
    public var name: String
    public var environmentLabel: String
  }

  public struct OpenBotChannel: Codable, Sendable {
    public var environmentId: String
    public var channelId: String
    public var name: String
    public var title: String
    public var environmentLabel: String
  }

  public var updatedAt: String?
  public var openbotBots: [OpenBotBot] = []
  public var openbotChannels: [OpenBotChannel] = []

  public init() {}

  private static let storageKey = "openbot.intents.catalog"

  private static func defaults() -> UserDefaults {
    if let group = Bundle.main.object(forInfoDictionaryKey: "OpenBotAppGroupIdentifier") as? String,
      !group.isEmpty,
      let suite = UserDefaults(suiteName: group)
    {
      return suite
    }
    if let bundleId = Bundle.main.bundleIdentifier,
      !bundleId.isEmpty,
      let suite = UserDefaults(suiteName: "group.\(bundleId)")
    {
      return suite
    }
    return .standard
  }

  public static func save(_ rawJson: String) {
    defaults().set(rawJson, forKey: storageKey)
  }

  public static func load() -> OpenBotIntentCatalog {
    guard
      let raw = defaults().string(forKey: storageKey),
      let data = raw.data(using: .utf8),
      let catalog = try? JSONDecoder().decode(OpenBotIntentCatalog.self, from: data)
    else { return OpenBotIntentCatalog() }
    return catalog
  }
}

private enum OpenBotEntityID {
  static func make(_ environmentId: String, _ recordId: String) -> String {
    "\(environmentId)\u{1F}\(recordId)"
  }

  static func split(_ id: String) -> (environmentId: String, recordId: String)? {
    let parts = id.split(separator: "\u{1F}", maxSplits: 1).map(String.init)
    return parts.count == 2 ? (parts[0], parts[1]) : nil
  }

  static func resolve<Entity: Identifiable>(
    _ identifiers: [String],
    known: [Entity],
    fallback: (String, String) -> Entity
  ) -> [Entity] where Entity.ID == String {
    let byId = Dictionary(known.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
    return identifiers.compactMap { id in
      if let entity = byId[id] { return entity }
      return split(id).map { fallback($0.environmentId, $0.recordId) }
    }
  }
}

private func openbotMatches(_ query: String, _ fields: String?...) -> Bool {
  let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
  if needle.isEmpty { return true }
  return fields.contains { $0?.localizedCaseInsensitiveContains(needle) == true }
}

// MARK: - Entities

public struct OpenBotBotEntity: AppEntity, Sendable {
  public static let typeDisplayRepresentation: TypeDisplayRepresentation = "OpenBot Agent"
  public static let defaultQuery = OpenBotBotEntityQuery()

  public let id: String
  public let environmentId: String
  public let botId: String
  public let name: String
  public let environmentLabel: String

  public init(_ bot: OpenBotIntentCatalog.OpenBotBot) {
    id = OpenBotEntityID.make(bot.environmentId, bot.botId)
    environmentId = bot.environmentId
    botId = bot.botId
    name = bot.name
    environmentLabel = bot.environmentLabel
  }

  public var displayRepresentation: DisplayRepresentation {
    DisplayRepresentation(title: "\(name)", subtitle: "\(environmentLabel)")
  }
}

public struct OpenBotBotEntityQuery: EntityStringQuery, Sendable {
  public init() {}

  private func all() -> [OpenBotBotEntity] {
    OpenBotIntentCatalog.load().openbotBots.map(OpenBotBotEntity.init)
  }

  public func entities(for identifiers: [OpenBotBotEntity.ID]) async throws -> [OpenBotBotEntity] {
    OpenBotEntityID.resolve(identifiers, known: all()) {
      OpenBotBotEntity(
        OpenBotIntentCatalog.OpenBotBot(
          environmentId: $0, botId: $1, name: "Bot", environmentLabel: ""))
    }
  }

  public func entities(matching string: String) async throws -> [OpenBotBotEntity] {
    all().filter { openbotMatches(string, $0.name, $0.environmentLabel) }
  }

  public func suggestedEntities() async throws -> [OpenBotBotEntity] { all() }
}

public struct OpenBotChannelEntity: AppEntity, Sendable {
  public static let typeDisplayRepresentation: TypeDisplayRepresentation = "OpenBot Channel"
  public static let defaultQuery = OpenBotChannelEntityQuery()

  public let id: String
  public let environmentId: String
  public let channelId: String
  public let name: String
  public let detail: String

  public init(_ channel: OpenBotIntentCatalog.OpenBotChannel) {
    id = OpenBotEntityID.make(channel.environmentId, channel.channelId)
    environmentId = channel.environmentId
    channelId = channel.channelId
    name = "#\(channel.name)"
    detail = [channel.title.isEmpty ? nil : channel.title, channel.environmentLabel]
      .compactMap { $0 }
      .joined(separator: " · ")
  }

  public var displayRepresentation: DisplayRepresentation {
    DisplayRepresentation(title: "\(name)", subtitle: "\(detail)")
  }
}

public struct OpenBotChannelEntityQuery: EntityStringQuery, Sendable {
  public init() {}

  private func all() -> [OpenBotChannelEntity] {
    OpenBotIntentCatalog.load().openbotChannels.map(OpenBotChannelEntity.init)
  }

  public func entities(for identifiers: [OpenBotChannelEntity.ID]) async throws -> [OpenBotChannelEntity] {
    OpenBotEntityID.resolve(identifiers, known: all()) {
      OpenBotChannelEntity(
        OpenBotIntentCatalog.OpenBotChannel(
          environmentId: $0, channelId: $1, name: "channel", title: "", environmentLabel: ""))
    }
  }

  public func entities(matching string: String) async throws -> [OpenBotChannelEntity] {
    all().filter { openbotMatches(string, $0.name, $0.detail) }
  }

  public func suggestedEntities() async throws -> [OpenBotChannelEntity] { all() }
}

// MARK: - Dispatch Bridge

public enum OpenBotIntentError: Error, CustomLocalizedStringResourceConvertible {
  case appUnavailable
  case timedOut
  case failed(String?)

  public var localizedStringResource: LocalizedStringResource {
    switch self {
    case .appUnavailable: "Open Bud Code and try again."
    case .timedOut: "Bud Code didn't answer in time. Check that your environment is connected."
    case .failed(let message?): "\(message)"
    case .failed(nil): "Bud Code couldn't do that."
    }
  }
}

final class OpenBotIntentDispatch: @unchecked Sendable {
  static let shared = OpenBotIntentDispatch()

  private struct Reply: Decodable {
    var ok: Bool
    var message: String?
  }

  private struct PendingEnvelope {
    let id: String
    let envelopeJson: String
    let expiresAt: Date
  }

  private let lock = NSLock()
  private var listener: ((String) -> Void)?
  private var queued: [PendingEnvelope] = []
  private var continuations: [String: CheckedContinuation<String, Error>] = [:]
  private let timeoutSeconds: TimeInterval = 20

  func setListener(_ next: ((String) -> Void)?) {
    var toFlush: [PendingEnvelope] = []
    lock.lock()
    listener = next
    if next != nil {
      let now = Date()
      toFlush = queued.filter { $0.expiresAt > now }
      queued.removeAll()
    }
    lock.unlock()
    if let next {
      for item in toFlush {
        next(item.envelopeJson)
      }
    }
  }

  func resolve(id: String, replyJson: String) {
    lock.lock()
    let continuation = continuations.removeValue(forKey: id)
    lock.unlock()
    continuation?.resume(returning: replyJson)
  }

  func perform(_ request: [String: Any]) async throws -> String? {
    let id = UUID().uuidString
    let expiresAt = Date().addingTimeInterval(timeoutSeconds)
    let envelope: [String: Any] = [
      "id": id,
      "expiresAt": Int64(expiresAt.timeIntervalSince1970 * 1000),
      "request": request,
    ]
    let data = try JSONSerialization.data(withJSONObject: envelope)
    let envelopeJson = String(decoding: data, as: UTF8.self)

    let replyJson: String = try await withCheckedThrowingContinuation { continuation in
      lock.lock()
      continuations[id] = continuation
      let activeListener = listener
      if activeListener == nil {
        queued.append(PendingEnvelope(id: id, envelopeJson: envelopeJson, expiresAt: expiresAt))
      }
      lock.unlock()

      activeListener?(envelopeJson)

      DispatchQueue.global().asyncAfter(deadline: .now() + timeoutSeconds) { [weak self] in
        guard let self else { return }
        self.lock.lock()
        let expired = self.continuations.removeValue(forKey: id)
        self.queued.removeAll { $0.id == id }
        self.lock.unlock()
        expired?.resume(throwing: OpenBotIntentError.timedOut)
      }
    }

    guard let reply = try? JSONDecoder().decode(Reply.self, from: Data(replyJson.utf8)) else {
      throw OpenBotIntentError.failed(nil)
    }
    guard reply.ok else {
      throw OpenBotIntentError.failed(reply.message)
    }
    return reply.message
  }
}

// MARK: - App Intents

public struct OpenOpenBotChannelIntent: OpenIntent {
  public static let title: LocalizedStringResource = "Open OpenBot Channel"
  public static let openAppWhenRun = true

  @Parameter(title: "Channel")
  public var target: OpenBotChannelEntity

  public init() {}

  public func perform() async throws -> some IntentResult {
    _ = try await OpenBotIntentDispatch.shared.perform([
      "action": "openChannel",
      "environmentId": target.environmentId,
      "channelId": target.channelId,
    ])
    return .result()
  }
}

public struct OpenOpenBotBotIntent: OpenIntent {
  public static let title: LocalizedStringResource = "Open OpenBot Agent"
  public static let openAppWhenRun = true

  @Parameter(title: "Agent")
  public var target: OpenBotBotEntity

  public init() {}

  public func perform() async throws -> some IntentResult {
    _ = try await OpenBotIntentDispatch.shared.perform([
      "action": "openBot",
      "environmentId": target.environmentId,
      "botId": target.botId,
    ])
    return .result()
  }
}

public struct SendOpenBotChannelMessageIntent: AppIntent {
  public static let title: LocalizedStringResource = "Send OpenBot Channel Message"
  public static let description = IntentDescription("Post a message to an OpenBot channel in Bud Code.")
  public static let openAppWhenRun = true
  public static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

  @Parameter(title: "Channel")
  public var channel: OpenBotChannelEntity

  @Parameter(title: "Message", inputOptions: String.IntentInputOptions(multiline: true))
  public var message: String

  @Parameter(title: "Recipient Agent")
  public var recipient: OpenBotBotEntity?

  public static var parameterSummary: some ParameterSummary {
    Summary("Post \(\.$message) to \(\.$channel)") {
      \.$recipient
    }
  }

  public init() {}

  public init(channel: OpenBotChannelEntity, message: String, recipient: OpenBotBotEntity? = nil) {
    self.channel = channel
    self.message = message
    self.recipient = recipient
  }

  public func perform() async throws -> some IntentResult & ProvidesDialog {
    var payload: [String: Any] = [
      "action": "sendChannelMessage",
      "environmentId": channel.environmentId,
      "channelId": channel.channelId,
      "text": message,
    ]
    if let recipient, recipient.environmentId == channel.environmentId {
      payload["recipientAgentId"] = recipient.botId
    }
    let reply = try await OpenBotIntentDispatch.shared.perform(payload)
    return .result(dialog: "\(reply ?? "Sent.")")
  }
}

public struct StartOpenBotVoiceIntent: AppIntent {
  public static let title: LocalizedStringResource = "Start OpenBot Voice"
  public static let description = IntentDescription(
    "Start a voice conversation in an OpenBot channel or with an OpenBot agent.")
  public static let openAppWhenRun = true
  public static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

  @Parameter(title: "Channel")
  public var channel: OpenBotChannelEntity?

  @Parameter(title: "Agent")
  public var bot: OpenBotBotEntity?

  public static var parameterSummary: some ParameterSummary {
    Summary("Start OpenBot voice in \(\.$channel)") {
      \.$bot
    }
  }

  public init() {}

  public init(channel: OpenBotChannelEntity? = nil, bot: OpenBotBotEntity? = nil) {
    self.channel = channel
    self.bot = bot
  }

  public func perform() async throws -> some IntentResult & ProvidesDialog {
    var payload: [String: Any] = ["action": "startVoice"]
    if let channel {
      payload["environmentId"] = channel.environmentId
      payload["channelId"] = channel.channelId
    } else if let bot {
      payload["environmentId"] = bot.environmentId
      payload["botId"] = bot.botId
    } else if let firstChannel = OpenBotIntentCatalog.load().openbotChannels.first {
      payload["environmentId"] = firstChannel.environmentId
      payload["channelId"] = firstChannel.channelId
    } else if let firstBot = OpenBotIntentCatalog.load().openbotBots.first {
      payload["environmentId"] = firstBot.environmentId
      payload["botId"] = firstBot.botId
    } else {
      return .result(dialog: "No OpenBot channels or agents are available.")
    }
    let reply = try await OpenBotIntentDispatch.shared.perform(payload)
    return .result(dialog: "\(reply ?? "Starting OpenBot voice.")")
  }
}

public struct OpenBotAppShortcuts: AppShortcutsProvider {
  public static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: SendOpenBotChannelMessageIntent(),
      phrases: [
        "Post to \(\.$channel) in \(.applicationName)",
        "Message \(\.$channel) in \(.applicationName)",
      ],
      shortTitle: "Message Channel",
      systemImageName: "bubble.left.and.text.bubble.right"
    )
    AppShortcut(
      intent: StartOpenBotVoiceIntent(),
      phrases: [
        "Start OpenBot voice in \(.applicationName)",
        "Talk to OpenBot in \(.applicationName)",
      ],
      shortTitle: "OpenBot Voice",
      systemImageName: "waveform"
    )
  }
}

public struct OpenBotIntentsPackage: AppIntentsPackage {}

// MARK: - Expo Module

public class OpenBotIntentsModule: Module {
  public func definition() -> ModuleDefinition {
    Name("OpenBotIntents")

    Events("onIntentRequest")

    Function("setCatalog") { (catalogJson: String) in
      OpenBotIntentCatalog.save(catalogJson)
      OpenBotAppShortcuts.updateAppShortcutParameters()
    }

    Function("resolveIntent") { (id: String, replyJson: String) in
      OpenBotIntentDispatch.shared.resolve(id: id, replyJson: replyJson)
    }

    Function("updateAppShortcutParameters") {
      OpenBotAppShortcuts.updateAppShortcutParameters()
    }

    OnStartObserving { [weak self] in
      OpenBotIntentDispatch.shared.setListener { envelopeJson in
        self?.sendEvent("onIntentRequest", ["envelopeJson": envelopeJson])
      }
    }

    OnStopObserving {
      OpenBotIntentDispatch.shared.setListener(nil)
    }

    OnDestroy {
      OpenBotIntentDispatch.shared.setListener(nil)
    }
  }
}
