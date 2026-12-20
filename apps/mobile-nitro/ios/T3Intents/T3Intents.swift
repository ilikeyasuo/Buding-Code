import AppIntents
import Foundation

// Intents that act on an environment open the app: only its JS runtime holds the connection.

struct OpenThreadIntent: OpenIntent {
  static let title: LocalizedStringResource = "Open Thread"
  static let openAppWhenRun = true

  @Parameter(title: "Thread") var target: ThreadEntity

  func perform() async throws -> some IntentResult {
    _ = try await T3IntentDispatch.perform([
      "action": "openThread",
      "environmentId": target.environmentId,
      "threadId": target.threadId,
    ])
    return .result()
  }
}

struct SendMessageIntent: AppIntent {
  static let title: LocalizedStringResource = "Send Message to Agent"
  static let description = IntentDescription("Send a message to an agent's thread in Bud Code.")
  static let openAppWhenRun = true
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

  @Parameter(title: "Thread") var thread: ThreadEntity
  @Parameter(title: "Message", inputOptions: String.IntentInputOptions(multiline: true))
  var message: String

  static var parameterSummary: some ParameterSummary {
    Summary("Send \(\.$message) to \(\.$thread)")
  }

  init() {}

  init(thread: ThreadEntity, message: String) {
    self.thread = thread
    self.message = message
  }

  func perform() async throws -> some IntentResult & ProvidesDialog {
    let reply = try await T3IntentDispatch.perform([
      "action": "sendMessage",
      "environmentId": thread.environmentId,
      "threadId": thread.threadId,
      "text": message,
    ])
    return .result(dialog: "\(reply ?? "Sent.")")
  }
}

struct NewChatIntent: AppIntent {
  static let title: LocalizedStringResource = "Start Chat"
  static let description = IntentDescription("Start a new agent chat in a Bud Code project.")
  static let openAppWhenRun = true
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

  @Parameter(title: "Project") var project: ProjectEntity
  @Parameter(title: "Message", inputOptions: String.IntentInputOptions(multiline: true))
  var message: String

  static var parameterSummary: some ParameterSummary {
    Summary("Start a chat in \(\.$project) with \(\.$message)")
  }

  func perform() async throws -> some IntentResult & ProvidesDialog {
    let reply = try await T3IntentDispatch.perform([
      "action": "newChat",
      "environmentId": project.environmentId,
      "projectId": project.projectId,
      "text": message,
    ])
    return .result(dialog: "\(reply ?? "Started.")")
  }
}

struct RunScheduledTaskIntent: AppIntent {
  static let title: LocalizedStringResource = "Run Scheduled Task"
  static let description = IntentDescription("Run a Bud Code scheduled task now.")
  static let openAppWhenRun = true
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

  @Parameter(title: "Task") var task: ScheduledTaskEntity

  static var parameterSummary: some ParameterSummary {
    Summary("Run \(\.$task)")
  }

  init() {}

  init(task: ScheduledTaskEntity) {
    self.task = task
  }

  func perform() async throws -> some IntentResult & ProvidesDialog {
    let reply = try await T3IntentDispatch.perform([
      "action": "runScheduledTask",
      "environmentId": task.environmentId,
      "taskId": task.taskId,
    ])
    return .result(dialog: "\(reply ?? "Started.")")
  }
}

struct OpenOpenBotChannelIntent: OpenIntent {
  static let title: LocalizedStringResource = "Open OpenBot Channel"
  static let openAppWhenRun = true

  @Parameter(title: "Channel") var target: OpenBotChannelEntity

  func perform() async throws -> some IntentResult {
    _ = try await T3IntentDispatch.perform([
      "action": "openOpenBotChannel",
      "environmentId": target.environmentId,
      "channelId": target.channelId,
    ])
    return .result()
  }
}

struct OpenOpenBotBotIntent: OpenIntent {
  static let title: LocalizedStringResource = "Open OpenBot Agent"
  static let openAppWhenRun = true

  @Parameter(title: "Agent") var target: OpenBotBotEntity

  func perform() async throws -> some IntentResult {
    _ = try await T3IntentDispatch.perform([
      "action": "openOpenBotBot",
      "environmentId": target.environmentId,
      "botId": target.botId,
    ])
    return .result()
  }
}

struct SendOpenBotChannelMessageIntent: AppIntent {
  static let title: LocalizedStringResource = "Send OpenBot Channel Message"
  static let description = IntentDescription("Post a message to an OpenBot channel in Bud Code.")
  static let openAppWhenRun = true
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

  @Parameter(title: "Channel") var channel: OpenBotChannelEntity
  @Parameter(title: "Message", inputOptions: String.IntentInputOptions(multiline: true))
  var message: String
  @Parameter(title: "Recipient Agent") var recipient: OpenBotBotEntity?

  static var parameterSummary: some ParameterSummary {
    Summary("Post \(\.$message) to \(\.$channel)") {
      \.$recipient
    }
  }

  init() {}

  init(channel: OpenBotChannelEntity, message: String, recipient: OpenBotBotEntity? = nil) {
    self.channel = channel
    self.message = message
    self.recipient = recipient
  }

  func perform() async throws -> some IntentResult & ProvidesDialog {
    var payload: [String: Any] = [
      "action": "sendOpenBotChannelMessage",
      "environmentId": channel.environmentId,
      "channelId": channel.channelId,
      "text": message,
    ]
    if let recipient, recipient.environmentId == channel.environmentId {
      payload["recipientAgentId"] = recipient.botId
    }
    let reply = try await T3IntentDispatch.perform(payload)
    return .result(dialog: "\(reply ?? "Sent.")")
  }
}

struct StartOpenBotVoiceIntent: AppIntent {
  static let title: LocalizedStringResource = "Start OpenBot Voice"
  static let description = IntentDescription("Start a voice conversation in an OpenBot channel or with an OpenBot agent.")
  static let openAppWhenRun = true
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

  @Parameter(title: "Channel") var channel: OpenBotChannelEntity?
  @Parameter(title: "Agent") var bot: OpenBotBotEntity?

  static var parameterSummary: some ParameterSummary {
    Summary("Start OpenBot voice in \(\.$channel)") {
      \.$bot
    }
  }

  init() {}

  init(channel: OpenBotChannelEntity? = nil, bot: OpenBotBotEntity? = nil) {
    self.channel = channel
    self.bot = bot
  }

  func perform() async throws -> some IntentResult & ProvidesDialog {
    var payload: [String: Any] = ["action": "startOpenBotVoice"]
    if let channel {
      payload["environmentId"] = channel.environmentId
      payload["channelId"] = channel.channelId
    } else if let bot {
      payload["environmentId"] = bot.environmentId
      payload["botId"] = bot.botId
    } else if let firstChannel = T3IntentCatalog.load().openbotChannels.first {
      payload["environmentId"] = firstChannel.environmentId
      payload["channelId"] = firstChannel.channelId
    } else if let firstBot = T3IntentCatalog.load().openbotBots.first {
      payload["environmentId"] = firstBot.environmentId
      payload["botId"] = firstBot.botId
    } else {
      return .result(dialog: "No OpenBot channels or agents are available.")
    }
    let reply = try await T3IntentDispatch.perform(payload)
    return .result(dialog: "\(reply ?? "Starting OpenBot voice.")")
  }
}

/// Answers from the catalog the app last published, so it works without opening the app.
struct CheckAgentsIntent: AppIntent {
  static let title: LocalizedStringResource = "Check Agents"
  static let description = IntentDescription("Hear what your Bud Code agents are doing.")
  // The summary names threads, so it is not read out on a locked device.
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

  func perform() async throws -> some IntentResult & ProvidesDialog & ReturnsValue<String> {
    let catalog = T3IntentCatalog.load()
    let summary = Self.summary(catalog.agents, updatedAt: catalog.updatedAt)
    return .result(value: summary, dialog: "\(summary)")
  }

  static func summary(_ agents: T3IntentCatalog.Agents, updatedAt: String?) -> String {
    var parts: [String] = []
    if !agents.needYou.isEmpty {
      parts.append("\(agents.needYou.count) need you: \(agents.needYou.joined(separator: ", "))")
    }
    if agents.running > 0 { parts.append("\(agents.running) running") }
    if agents.failed > 0 { parts.append("\(agents.failed) failed") }
    var text = parts.isEmpty ? "No agents are running." : parts.joined(separator: ". ") + "."
    // The app republishes only on change, so this is when the status last changed while it ran.
    if let updatedAt, let date = ISO8601DateFormatter.t3.date(from: updatedAt),
      Date().timeIntervalSince(date) > 600
    {
      let day: Date.FormatStyle.DateStyle = Calendar.current.isDateInToday(date) ? .omitted : .abbreviated
      text += " As of \(date.formatted(date: day, time: .shortened))."
    }
    return text
  }
}

extension ISO8601DateFormatter {
  nonisolated(unsafe) static let t3: ISO8601DateFormatter = {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter
  }()
}
