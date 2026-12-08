import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "./lib/storage";

interface ProjectSpaceUiState {
  /** Per device, like folder collapse in the sidebar. */
  collapsedSpaceKeys: string[];
  toggleSpaceCollapsed: (spaceKey: string) => void;
}

export const useProjectSpaceUiStore = create<ProjectSpaceUiState>()(
  persist(
    (set) => ({
      collapsedSpaceKeys: [],
      toggleSpaceCollapsed: (spaceKey) =>
        set((state) => ({
          collapsedSpaceKeys: state.collapsedSpaceKeys.includes(spaceKey)
            ? state.collapsedSpaceKeys.filter((key) => key !== spaceKey)
            : [...state.collapsedSpaceKeys, spaceKey],
        })),
    }),
    {
      name: "t3code:project-spaces-ui:v1",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: (state) => ({ collapsedSpaceKeys: state.collapsedSpaceKeys }),
      merge: (persisted, current) => {
        const keys = (persisted as Partial<ProjectSpaceUiState> | null)?.collapsedSpaceKeys;
        return {
          ...current,
          collapsedSpaceKeys: Array.isArray(keys)
            ? keys.filter((key): key is string => typeof key === "string")
            : [],
        };
      },
    },
  ),
);
