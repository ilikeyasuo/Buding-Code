import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

export interface PendingChannelMessageJump {
  readonly environmentId: EnvironmentId;
  readonly channelId: string;
  readonly messageId: string;
  readonly createdAt: number;
}

const JUMP_TTL_MS = 30_000;

let pendingJump: PendingChannelMessageJump | null = null;
const listeners = new Set<() => void>();

function notifyListeners() {
  for (const listener of listeners) {
    listener();
  }
}

export function requestChannelMessageJump(
  environmentId: EnvironmentId,
  channelId: string,
  messageId: string,
): void {
  pendingJump = {
    environmentId,
    channelId,
    messageId,
    createdAt: Date.now(),
  };
  notifyListeners();
}

export function peekChannelMessageJump(
  environmentId: EnvironmentId,
  channelId: string,
): PendingChannelMessageJump | null {
  if (!pendingJump) return null;
  if (Date.now() - pendingJump.createdAt > JUMP_TTL_MS) {
    pendingJump = null;
    return null;
  }
  if (pendingJump.environmentId !== environmentId || pendingJump.channelId !== channelId) {
    return null;
  }
  return pendingJump;
}

export function clearChannelMessageJump(
  environmentId: EnvironmentId,
  channelId: string,
  messageId?: string,
): void {
  if (!pendingJump) return;
  if (pendingJump.environmentId !== environmentId || pendingJump.channelId !== channelId) {
    return;
  }
  if (messageId !== undefined && pendingJump.messageId !== messageId) {
    return;
  }
  pendingJump = null;
}

export function subscribeChannelMessageJump(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
