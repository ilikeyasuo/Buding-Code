import { createContext, useContext, useState, type ReactNode } from "react";
import { create } from "zustand";

export type PromptMarkers = Readonly<Record<string, string | undefined>>;

const NO_MARKERS: PromptMarkers = {};

export function promptRequestKey(
  turnId: string | null | undefined,
  requestId: string | number | null | undefined,
): string | null {
  if (requestId === null || requestId === undefined) return null;
  if (turnId) return JSON.stringify([turnId, String(requestId)]);
  return String(requestId);
}

export function attentionScopeKey(agentId: string, threadId: string | null | undefined): string {
  return `${agentId}\u0000${threadId ?? ""}`;
}

export interface ServerPromptMarkers {
  readonly presentedPromptResolutions: PromptMarkers;
  readonly setPresentedPromptResolutions: (
    update: (current: PromptMarkers) => PromptMarkers,
  ) => void;
  readonly submittedPromptRequests: PromptMarkers;
  readonly setSubmittedPromptRequests: (update: (current: PromptMarkers) => PromptMarkers) => void;
}

export interface AnsweredPromptsValue {
  readonly promptMarkersFor: (serverId: string) => ServerPromptMarkers;
}

interface AnsweredPromptsStoreState {
  readonly presentedByServer: Readonly<Record<string, PromptMarkers | undefined>>;
  readonly submittedByServer: Readonly<Record<string, PromptMarkers | undefined>>;
  readonly setPresented: (
    serverId: string,
    update: (current: PromptMarkers) => PromptMarkers,
  ) => void;
  readonly setSubmitted: (
    serverId: string,
    update: (current: PromptMarkers) => PromptMarkers,
  ) => void;
  readonly reset: () => void;
}

export const useAnsweredPromptsStore = create<AnsweredPromptsStoreState>((set) => ({
  presentedByServer: {},
  submittedByServer: {},
  setPresented: (serverId, update) =>
    set((state) => ({
      presentedByServer: {
        ...state.presentedByServer,
        [serverId]: update(state.presentedByServer[serverId] ?? NO_MARKERS),
      },
    })),
  setSubmitted: (serverId, update) =>
    set((state) => ({
      submittedByServer: {
        ...state.submittedByServer,
        [serverId]: update(state.submittedByServer[serverId] ?? NO_MARKERS),
      },
    })),
  reset: () => set({ presentedByServer: {}, submittedByServer: {} }),
}));

const AnsweredPromptsContext = createContext<AnsweredPromptsValue | null>(null);

export function AnsweredPromptsProvider({ children }: { readonly children: ReactNode }) {
  const [presentedByServer, setPresentedByServer] = useState<
    Readonly<Record<string, PromptMarkers | undefined>>
  >({});
  const [submittedByServer, setSubmittedByServer] = useState<
    Readonly<Record<string, PromptMarkers | undefined>>
  >({});

  const value: AnsweredPromptsValue = {
    promptMarkersFor: (serverId: string): ServerPromptMarkers => ({
      presentedPromptResolutions: presentedByServer[serverId] ?? NO_MARKERS,
      setPresentedPromptResolutions: (update) =>
        setPresentedByServer((current) => ({
          ...current,
          [serverId]: update(current[serverId] ?? NO_MARKERS),
        })),
      submittedPromptRequests: submittedByServer[serverId] ?? NO_MARKERS,
      setSubmittedPromptRequests: (update) =>
        setSubmittedByServer((current) => ({
          ...current,
          [serverId]: update(current[serverId] ?? NO_MARKERS),
        })),
    }),
  };

  return (
    <AnsweredPromptsContext.Provider value={value}>{children}</AnsweredPromptsContext.Provider>
  );
}

export function useAnsweredPrompts(): AnsweredPromptsValue {
  const context = useContext(AnsweredPromptsContext);
  const presentedByServer = useAnsweredPromptsStore((state) => state.presentedByServer);
  const submittedByServer = useAnsweredPromptsStore((state) => state.submittedByServer);
  const setPresented = useAnsweredPromptsStore((state) => state.setPresented);
  const setSubmitted = useAnsweredPromptsStore((state) => state.setSubmitted);

  if (context) return context;
  return {
    promptMarkersFor: (serverId: string): ServerPromptMarkers => ({
      presentedPromptResolutions: presentedByServer[serverId] ?? NO_MARKERS,
      setPresentedPromptResolutions: (update) => setPresented(serverId, update),
      submittedPromptRequests: submittedByServer[serverId] ?? NO_MARKERS,
      setSubmittedPromptRequests: (update) => setSubmitted(serverId, update),
    }),
  };
}

export function useServerPromptMarkers(serverId: string): ServerPromptMarkers {
  return useAnsweredPrompts().promptMarkersFor(serverId);
}

export interface PromptDedupTarget {
  readonly agentId: string;
  readonly threadId?: string | null | undefined;
  readonly turnId?: string | null | undefined;
  readonly requestId: string | number;
}

export function isPromptAnswerInFlight(
  prompt: PromptDedupTarget,
  submittedRequests: PromptMarkers,
): boolean {
  const key = promptRequestKey(prompt.turnId, prompt.requestId);
  if (key === null) return false;
  return (
    key === submittedRequests[prompt.agentId] ||
    key === submittedRequests[attentionScopeKey(prompt.agentId, prompt.threadId)]
  );
}

export function isPromptResolutionPresented(
  prompt: PromptDedupTarget,
  presentedResolutions: PromptMarkers,
): boolean {
  const key = promptRequestKey(prompt.turnId, prompt.requestId);
  if (key === null) return false;
  return (
    key === presentedResolutions[prompt.agentId] ||
    key === presentedResolutions[attentionScopeKey(prompt.agentId, prompt.threadId)]
  );
}

export function isPromptSuppressed(
  prompt: PromptDedupTarget,
  markers: Pick<ServerPromptMarkers, "presentedPromptResolutions" | "submittedPromptRequests">,
): boolean {
  return (
    isPromptResolutionPresented(prompt, markers.presentedPromptResolutions) ||
    isPromptAnswerInFlight(prompt, markers.submittedPromptRequests)
  );
}

export function markPromptSubmitted(
  setSubmitted: ServerPromptMarkers["setSubmittedPromptRequests"],
  prompt: PromptDedupTarget,
): void {
  const key = promptRequestKey(prompt.turnId, prompt.requestId);
  if (key === null) return;
  const scopeKey = attentionScopeKey(prompt.agentId, prompt.threadId);
  setSubmitted((current) => ({
    ...current,
    [prompt.agentId]: key,
    [scopeKey]: key,
  }));
}

export function markPromptPresented(
  setPresented: ServerPromptMarkers["setPresentedPromptResolutions"],
  prompt: PromptDedupTarget,
): void {
  const key = promptRequestKey(prompt.turnId, prompt.requestId);
  if (key === null) return;
  const scopeKey = attentionScopeKey(prompt.agentId, prompt.threadId);
  setPresented((current) => ({
    ...current,
    [prompt.agentId]: key,
    [scopeKey]: key,
  }));
}

export function clearPromptSubmitted(
  setSubmitted: ServerPromptMarkers["setSubmittedPromptRequests"],
  prompt: PromptDedupTarget,
): void {
  const key = promptRequestKey(prompt.turnId, prompt.requestId);
  if (key === null) return;
  const scopeKey = attentionScopeKey(prompt.agentId, prompt.threadId);
  setSubmitted((current) => {
    const next = { ...current };
    if (next[prompt.agentId] === key) delete next[prompt.agentId];
    if (next[scopeKey] === key) delete next[scopeKey];
    return next;
  });
}

export function filterDedupedPrompts<T extends PromptDedupTarget>(
  prompts: ReadonlyArray<T>,
  markers: Pick<ServerPromptMarkers, "presentedPromptResolutions" | "submittedPromptRequests">,
): ReadonlyArray<T> {
  return prompts.filter((prompt) => !isPromptSuppressed(prompt, markers));
}
