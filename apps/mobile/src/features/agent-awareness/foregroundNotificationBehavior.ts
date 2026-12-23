import type { Notification, NotificationBehavior } from "expo-notifications";

import {
  isKnownHiddenOpenBotAgent,
  shouldNotifyForOpenBotAgent,
} from "../openbot/openbotNotificationFilter";
import {
  extractAgentNotificationDeepLink,
  extractAgentNotificationOpenBotAgent,
} from "./notificationPayload";

const SHOW: NotificationBehavior = {
  shouldShowBanner: true,
  shouldShowList: true,
  shouldPlaySound: true,
  shouldSetBadge: false,
};

const SUPPRESS: NotificationBehavior = {
  shouldShowBanner: false,
  shouldShowList: false,
  shouldPlaySound: false,
  shouldSetBadge: false,
};

const SOUND_PREVIEW: NotificationBehavior = {
  shouldShowBanner: false,
  shouldShowList: false,
  shouldPlaySound: true,
  shouldSetBadge: false,
};

export function foregroundNotificationBehavior(
  notification: Notification,
  deepLinkOnScreen: string | null,
): NotificationBehavior {
  const data = notification.request?.content?.data as Record<string, unknown> | undefined;
  if (data?.openbotSoundPreview === true) {
    return SOUND_PREVIEW;
  }
  const target = extractAgentNotificationDeepLink({ notification });
  if (target !== null && target === deepLinkOnScreen) {
    return SUPPRESS;
  }
  const agent = extractAgentNotificationOpenBotAgent({ notification });
  if (agent !== null) {
    const hidden = agent.hidden ?? isKnownHiddenOpenBotAgent(agent.environmentId, agent.botId);
    if (!shouldNotifyForOpenBotAgent(agent.environmentId, agent.botId, hidden)) {
      return SUPPRESS;
    }
  }
  return SHOW;
}
