import type { Notification, NotificationBehavior } from "expo-notifications";

import { shouldNotifyForOpenBotAgent } from "../openbot/openbotNotificationFilter";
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

export function foregroundNotificationBehavior(
  notification: Notification,
  deepLinkOnScreen: string | null,
): NotificationBehavior {
  const target = extractAgentNotificationDeepLink({ notification });
  if (target !== null && target === deepLinkOnScreen) {
    return SUPPRESS;
  }
  const agent = extractAgentNotificationOpenBotAgent({ notification });
  if (agent !== null && !shouldNotifyForOpenBotAgent(agent.environmentId, agent.botId)) {
    return SUPPRESS;
  }
  return SHOW;
}
