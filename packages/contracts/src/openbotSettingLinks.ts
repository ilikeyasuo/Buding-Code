import * as Schema from "effect/Schema";

export const OPENBOT_SETTING_LINK_ITEM_TYPE_PREFIX = "setting-link:" as const;

export const OPENBOT_SETTING_LINK_SCOPES = {
  "general.send-shortcut": "app",
  "general.sort-chats": "app",
  "general.agent-steps": "app",
  "general.compact-message-actions": "app",
  "general.external-links": "app",
  "appearance.theme": "app",
  "appearance.language": "app",
  "appearance.interface-size": "app",
  "appearance.interface-font": "app",
  "appearance.code-font": "app",
  "appearance.chat-color": "app",
  "appearance.bubble-style": "app",
  "appearance.chat-background": "app",
  "appearance.chat-backdrop": "app",
  "appearance.logo-color": "app",
  "proactivity.enabled": "app",
  "notifications.desktop": "app",
  "notifications.preview": "app",
  "notifications.task-sound": "app",
  "notifications.action-sounds": "app",
  "voice.dictation": "app",
  "voice.dictation-language": "app",
  "voice.read-replies": "app",
  "voice.speech-voice": "app",
  "voice.speech-speed": "app",
  "voice.talk-key": "app",
  "voice.codex-live": "app",
  "voice.server": "app",
  "phones.devices": "app",
  "app.launch-at-login": "app",
  "app.restore-workspace": "app",
  "app.fast-server-connection": "app",
  "app.keep-awake": "app",
  "app.keep-awake-on-battery": "app",
  "island.show": "app",
  "dock.show": "app",
  "dock.agents": "app",
  "computer-use.permissions": "app",
  "updates.track": "app",
  "updates.auto-install": "app",
  "credits.explainer": "app",
  "agent.model": "agent",
  "agent.backup-models": "agent",
  "agent.chat-color": "agent",
  "agent.instructions": "agent",
  "agent.memories": "agent",
  "agent.skills": "agent",
  "agent.routines": "agent",
  "agent.notification-level": "agent",
  "agent.access": "agent",
  "agent.computer-use": "agent",
  "agent.local-scripts": "agent",
  "agent.folders": "agent",
  "agent.busy-message": "agent",
  "agent.browser-profile": "agent",
  "agent.new-chat": "agent",
  "agent.starts-new-chats": "agent",
  "agent.plan-card": "agent",
  "agent.builtin-memory": "agent",
} as const satisfies Record<string, "app" | "agent">;

export type OpenBotSettingLinkId = keyof typeof OPENBOT_SETTING_LINK_SCOPES;
export type OpenBotSettingLinkScope = (typeof OPENBOT_SETTING_LINK_SCOPES)[OpenBotSettingLinkId];

export const OPENBOT_SETTING_LINK_ROUTES: Readonly<Record<OpenBotSettingLinkId, string>> = {
  "general.send-shortcut": "/settings/chat#send-shortcut",
  "general.sort-chats": "/settings/general#project-order",
  "general.agent-steps": "/settings/chat#tool-call-visibility",
  "general.compact-message-actions": "/settings/chat",
  "general.external-links": "/settings/browser#browser-link-target",
  "appearance.theme": "/settings/appearance#appearance",
  "appearance.language": "/settings/general#language",
  "appearance.interface-size": "/settings/appearance",
  "appearance.interface-font": "/settings/appearance#interface-font",
  "appearance.code-font": "/settings/appearance#code-font",
  "appearance.chat-color": "/settings/appearance#appearance",
  "appearance.bubble-style": "/settings/appearance",
  "appearance.chat-background": "/settings/appearance",
  "appearance.chat-backdrop": "/settings/appearance",
  "appearance.logo-color": "/settings/appearance",
  "proactivity.enabled": "/settings/scheduled-tasks#follow-ups",
  "notifications.desktop": "/settings/general#thread-notifications",
  "notifications.preview": "/settings/general#in-app-notifications",
  "notifications.task-sound": "/settings/general#bot-notifications",
  "notifications.action-sounds": "/settings/general#bot-notifications",
  "voice.dictation": "/settings/voice#voice-transcription-destination",
  "voice.dictation-language": "/settings/voice#speech-language",
  "voice.read-replies": "/settings/voice#read-aloud",
  "voice.speech-voice": "/settings/voice#read-aloud",
  "voice.speech-speed": "/settings/voice#read-aloud",
  "voice.talk-key": "/settings/voice#dictation-shortcut-mode",
  "voice.codex-live": "/settings/voice",
  "voice.server": "/settings/voice#speech-models",
  "phones.devices": "/settings/devices#devices",
  "app.launch-at-login": "/settings/general",
  "app.restore-workspace": "/settings/maintenance#continue-threads-after-server-update",
  "app.fast-server-connection": "/settings/remote-control#remote-control",
  "app.keep-awake": "/settings/maintenance#keep-awake-while-agents-work",
  "app.keep-awake-on-battery": "/settings/maintenance#keep-awake-while-agents-work",
  "island.show": "/settings/appearance#dynamic-island",
  "dock.show": "/settings/appearance#agent-dock",
  "dock.agents": "/settings/appearance#agent-dock",
  "computer-use.permissions": "/settings/remote-control#remote-control",
  "updates.track": "/settings/about#update-track",
  "updates.auto-install": "/settings/about#update-track",
  "credits.explainer": "/settings/providers#usage-providers",
  "agent.model": "/settings/bots#bots",
  "agent.backup-models": "/settings/bots#bots",
  "agent.chat-color": "/settings/bots#bots",
  "agent.instructions": "/settings/bots#bots",
  "agent.memories": "/settings/bots#bots",
  "agent.skills": "/settings/skills#skills",
  "agent.routines": "/settings/scheduled-tasks#scheduled-tasks",
  "agent.notification-level": "/settings/general#bot-notifications",
  "agent.access": "/settings/platform#server-safe-mode",
  "agent.computer-use": "/settings/remote-control#remote-control",
  "agent.local-scripts": "/settings/bots#bots",
  "agent.folders": "/settings/bots#bots",
  "agent.busy-message": "/settings/channels#external-channels",
  "agent.browser-profile": "/settings/browser#browser-profiles",
  "agent.new-chat": "/settings/bots#bots",
  "agent.starts-new-chats": "/settings/bots#bots",
  "agent.plan-card": "/settings/bots#bots",
  "agent.builtin-memory": "/settings/bots#bots",
};

export const OPENBOT_SETTING_LINK_IDS = Object.keys(
  OPENBOT_SETTING_LINK_SCOPES,
) as readonly OpenBotSettingLinkId[];

export const OpenBotSettingLinkIdSchema = Schema.Literals(OPENBOT_SETTING_LINK_IDS);
export const OpenBotSettingLinkScopeSchema = Schema.Literals(["app", "agent"]);

export function isOpenBotSettingLinkId(value: string): value is OpenBotSettingLinkId {
  return Object.hasOwn(OPENBOT_SETTING_LINK_SCOPES, value);
}

export function openbotSettingLinkItemType(
  id: OpenBotSettingLinkId,
): `setting-link:${OpenBotSettingLinkId}` {
  return `${OPENBOT_SETTING_LINK_ITEM_TYPE_PREFIX}${id}`;
}

export const OpenBotSettingLinkChatCard = Schema.Struct({
  itemType: Schema.String,
  settingId: OpenBotSettingLinkIdSchema,
  scope: OpenBotSettingLinkScopeSchema,
  title: Schema.String,
  route: Schema.String,
  description: Schema.String,
});
export type OpenBotSettingLinkChatCard = typeof OpenBotSettingLinkChatCard.Type;
