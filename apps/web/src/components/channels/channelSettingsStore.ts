import { create } from "zustand";

/** Which channel's settings sheet is open; the channel page reads it for its own channel. */
const useChannelSettings = create<{ open: string | null }>(() => ({ open: null }));

const keyOf = (environmentId: string, channelId: string) => `${environmentId}:${channelId}`;

export function openChannelSettings(environmentId: string, channelId: string) {
  useChannelSettings.setState({ open: keyOf(environmentId, channelId) });
}

export function closeChannelSettings() {
  useChannelSettings.setState({ open: null });
}

export function useChannelSettingsOpen(environmentId: string, channelId: string) {
  return useChannelSettings((state) => state.open === keyOf(environmentId, channelId));
}
