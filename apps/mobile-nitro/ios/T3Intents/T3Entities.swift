import AppIntents
import Foundation

nonisolated struct ThreadEntity: AppEntity {
  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Thread"
  static let defaultQuery = ThreadEntityQuery()

  let id: String
  let environmentId: String
  let threadId: String
  let title: String
  let detail: String

  init(_ thread: T3IntentCatalog.Thread) {
    id = T3EntityID.make(thread.environmentId, thread.threadId)
    environmentId = thread.environmentId
    threadId = thread.threadId
    detail = [thread.projectTitle, thread.environmentLabel].compactMap { $0 }.joined(separator: " · ")
    title = thread.title
  }

  /// For a widget button, which knows the thread but not its picker details.
  init(environmentId: String, threadId: String, title: String) {
    self.init(
      T3IntentCatalog.Thread(
        environmentId: environmentId, threadId: threadId, title: title, projectTitle: nil,
        environmentLabel: ""))
  }

  var displayRepresentation: DisplayRepresentation {
    DisplayRepresentation(title: "\(title)", subtitle: "\(detail)")
  }
}

nonisolated struct ThreadEntityQuery: EntityStringQuery {
  private func all() -> [ThreadEntity] { T3IntentCatalog.load().threads.map(ThreadEntity.init) }

  func entities(for identifiers: [ThreadEntity.ID]) async throws -> [ThreadEntity] {
    T3EntityID.resolve(identifiers, known: all()) {
      ThreadEntity(
        T3IntentCatalog.Thread(environmentId: $0, threadId: $1, title: "Thread", environmentLabel: ""))
    }
  }

  func entities(matching string: String) async throws -> [ThreadEntity] {
    all().filter { t3Matches(string, $0.title, $0.detail) }
  }

  func suggestedEntities() async throws -> [ThreadEntity] { all() }
}

@available(iOS 18.0, *)
extension ThreadEntity: IndexedEntity {}

nonisolated struct ProjectEntity: AppEntity {
  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Project"
  static let defaultQuery = ProjectEntityQuery()

  let id: String
  let environmentId: String
  let projectId: String
  let title: String
  let environmentLabel: String

  init(_ project: T3IntentCatalog.Project) {
    id = T3EntityID.make(project.environmentId, project.projectId)
    environmentId = project.environmentId
    projectId = project.projectId
    title = project.title
    environmentLabel = project.environmentLabel
  }

  var displayRepresentation: DisplayRepresentation {
    DisplayRepresentation(title: "\(title)", subtitle: "\(environmentLabel)")
  }
}

nonisolated struct ProjectEntityQuery: EntityStringQuery {
  private func all() -> [ProjectEntity] { T3IntentCatalog.load().projects.map(ProjectEntity.init) }

  func entities(for identifiers: [ProjectEntity.ID]) async throws -> [ProjectEntity] {
    T3EntityID.resolve(identifiers, known: all()) {
      ProjectEntity(
        T3IntentCatalog.Project(environmentId: $0, projectId: $1, title: "Project", environmentLabel: ""))
    }
  }

  func entities(matching string: String) async throws -> [ProjectEntity] {
    all().filter { t3Matches(string, $0.title, $0.environmentLabel) }
  }

  func suggestedEntities() async throws -> [ProjectEntity] { all() }
}

nonisolated struct ScheduledTaskEntity: AppEntity {
  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Scheduled Task"
  static let defaultQuery = ScheduledTaskEntityQuery()

  let id: String
  let environmentId: String
  let taskId: String
  let title: String
  let environmentLabel: String

  init(_ task: T3IntentCatalog.ScheduledTask) {
    id = T3EntityID.make(task.environmentId, task.taskId)
    environmentId = task.environmentId
    taskId = task.taskId
    title = task.title
    environmentLabel = task.environmentLabel
  }

  init(environmentId: String, taskId: String, title: String) {
    self.init(
      T3IntentCatalog.ScheduledTask(
        environmentId: environmentId, taskId: taskId, title: title, environmentLabel: ""))
  }

  var displayRepresentation: DisplayRepresentation {
    DisplayRepresentation(title: "\(title)", subtitle: "\(environmentLabel)")
  }
}

nonisolated struct ScheduledTaskEntityQuery: EntityStringQuery {
  private func all() -> [ScheduledTaskEntity] {
    T3IntentCatalog.load().scheduledTasks.map(ScheduledTaskEntity.init)
  }

  func entities(for identifiers: [ScheduledTaskEntity.ID]) async throws -> [ScheduledTaskEntity] {
    T3EntityID.resolve(identifiers, known: all()) {
      ScheduledTaskEntity(
        T3IntentCatalog.ScheduledTask(environmentId: $0, taskId: $1, title: "Scheduled task", environmentLabel: ""))
    }
  }

  func entities(matching string: String) async throws -> [ScheduledTaskEntity] {
    all().filter { t3Matches(string, $0.title, $0.environmentLabel) }
  }

  func suggestedEntities() async throws -> [ScheduledTaskEntity] { all() }
}

nonisolated struct OpenBotBotEntity: AppEntity {
  static let typeDisplayRepresentation: TypeDisplayRepresentation = "OpenBot Agent"
  static let defaultQuery = OpenBotBotEntityQuery()

  let id: String
  let environmentId: String
  let botId: String
  let name: String
  let environmentLabel: String

  init(_ bot: T3IntentCatalog.OpenBotBot) {
    id = T3EntityID.make(bot.environmentId, bot.botId)
    environmentId = bot.environmentId
    botId = bot.botId
    name = bot.name
    environmentLabel = bot.environmentLabel
  }

  var displayRepresentation: DisplayRepresentation {
    DisplayRepresentation(title: "\(name)", subtitle: "\(environmentLabel)")
  }
}

nonisolated struct OpenBotBotEntityQuery: EntityStringQuery {
  private func all() -> [OpenBotBotEntity] {
    T3IntentCatalog.load().openbotBots.map(OpenBotBotEntity.init)
  }

  func entities(for identifiers: [OpenBotBotEntity.ID]) async throws -> [OpenBotBotEntity] {
    T3EntityID.resolve(identifiers, known: all()) {
      OpenBotBotEntity(
        T3IntentCatalog.OpenBotBot(environmentId: $0, botId: $1, name: "Bot", environmentLabel: ""))
    }
  }

  func entities(matching string: String) async throws -> [OpenBotBotEntity] {
    all().filter { t3Matches(string, $0.name, $0.environmentLabel) }
  }

  func suggestedEntities() async throws -> [OpenBotBotEntity] { all() }
}

nonisolated struct OpenBotChannelEntity: AppEntity {
  static let typeDisplayRepresentation: TypeDisplayRepresentation = "OpenBot Channel"
  static let defaultQuery = OpenBotChannelEntityQuery()

  let id: String
  let environmentId: String
  let channelId: String
  let name: String
  let detail: String

  init(_ channel: T3IntentCatalog.OpenBotChannel) {
    id = T3EntityID.make(channel.environmentId, channel.channelId)
    environmentId = channel.environmentId
    channelId = channel.channelId
    name = "#\(channel.name)"
    detail = [channel.title.isEmpty ? nil : channel.title, channel.environmentLabel]
      .compactMap { $0 }
      .joined(separator: " · ")
  }

  var displayRepresentation: DisplayRepresentation {
    DisplayRepresentation(title: "\(name)", subtitle: "\(detail)")
  }
}

nonisolated struct OpenBotChannelEntityQuery: EntityStringQuery {
  private func all() -> [OpenBotChannelEntity] {
    T3IntentCatalog.load().openbotChannels.map(OpenBotChannelEntity.init)
  }

  func entities(for identifiers: [OpenBotChannelEntity.ID]) async throws -> [OpenBotChannelEntity] {
    T3EntityID.resolve(identifiers, known: all()) {
      OpenBotChannelEntity(
        T3IntentCatalog.OpenBotChannel(
          environmentId: $0, channelId: $1, name: "channel", title: "", environmentLabel: ""))
    }
  }

  func entities(matching string: String) async throws -> [OpenBotChannelEntity] {
    all().filter { t3Matches(string, $0.name, $0.detail) }
  }

  func suggestedEntities() async throws -> [OpenBotChannelEntity] { all() }
}
