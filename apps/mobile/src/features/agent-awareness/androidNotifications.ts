import { requireOptionalNativeModule } from "expo";
import { Linking, Platform } from "react-native";
import { appScheme } from "../../lib/appScheme";

interface AndroidAgentNotifications {
  configure(deviceId: string, userId: string, scheme: string, ongoingEnabled: boolean): void;
  clear(): void;
  setThreadOnScreen?(path: string | null): void;
  openLiveUpdateSettings?(): boolean;
  showShowcaseActivity?(scheme: string, data: Record<string, string>): void;
  publishLocalActivity?(scheme: string, propsJson: string, staleDateMs: number): void;
  endLocalActivity?(): void;
  setAlertSound?(sound: string): void;
}

const native =
  Platform.OS === "android"
    ? requireOptionalNativeModule<AndroidAgentNotifications>("T3AgentNotifications")
    : null;

export function supportsAndroidAgentNotifications(): boolean {
  return typeof native?.configure === "function" && typeof native?.clear === "function";
}

export function configureAndroidAgentNotifications(
  deviceId: string,
  userId: string,
  ongoingEnabled: boolean,
): void {
  native?.configure?.(deviceId, userId, appScheme(), ongoingEnabled);
}

export function showAndroidShowcaseAgentActivity(data: Record<string, string>): boolean {
  if (!native?.showShowcaseActivity) return false;
  native.showShowcaseActivity(appScheme(), data);
  return true;
}

export function publishAndroidLocalAgentActivity(propsJson: string, staleDateMs: number): boolean {
  if (!native?.publishLocalActivity) return false;
  native.publishLocalActivity(appScheme(), propsJson, staleDateMs);
  return true;
}

export function endAndroidLocalAgentActivity(): void {
  native?.endLocalActivity?.();
}

export function clearAndroidAgentNotifications(): void {
  native?.clear?.();
}

export function setAndroidThreadOnScreen(path: string | null): void {
  native?.setThreadOnScreen?.(path);
}

export function setAndroidAlertNotificationSound(sound: string): void {
  native?.setAlertSound?.(sound);
}

export function supportsAndroidLiveUpdateSettings(): boolean {
  return Platform.OS === "android" && Number(Platform.Version) >= 36;
}

export async function openAndroidLiveUpdateSettings(): Promise<void> {
  if (!native?.openLiveUpdateSettings?.()) {
    await Linking.openSettings();
  }
}
