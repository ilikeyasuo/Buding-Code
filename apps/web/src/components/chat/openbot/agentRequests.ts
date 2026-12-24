import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const AGENT_REQUESTS_STORAGE_KEY = "openbot:agent-requests";
export const AGENT_REQUEST_WINDOW_MS = 30 * 60_000;

const requestKey = (serverId: string, agentId: string) => `${serverId}\n${agentId}`;

const RequestsRecordSchema = Schema.Record(Schema.String, Schema.Finite);
const decodeRequests = Schema.decodeUnknownOption(Schema.fromJsonString(RequestsRecordSchema));

function readRequests(now: number): Map<string, number> {
  const requests = new Map<string, number>();
  if (typeof window === "undefined") return requests;
  try {
    const raw = window.localStorage.getItem(AGENT_REQUESTS_STORAGE_KEY);
    if (!raw) return requests;
    const stored = Option.getOrNull(decodeRequests(raw));
    if (!stored) return requests;
    for (const [key, sentAt] of Object.entries(stored)) {
      if (now - sentAt < AGENT_REQUEST_WINDOW_MS) {
        requests.set(key, sentAt);
      }
    }
  } catch {
    // Ignore storage access or parse failures.
  }
  return requests;
}

export function noteAgentRequest(serverId: string, agentId: string, now = Date.now()): void {
  const requests = readRequests(now);
  requests.set(requestKey(serverId, agentId), now);
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      AGENT_REQUESTS_STORAGE_KEY,
      JSON.stringify(Object.fromEntries(requests)),
    );
  } catch {
    // Ignore quota or storage restrictions.
  }
}

export function agentAskedHere(serverId: string, agentId: string, now = Date.now()): boolean {
  return readRequests(now).has(requestKey(serverId, agentId));
}

export function clearAgentRequests(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(AGENT_REQUESTS_STORAGE_KEY);
  } catch {
    // Ignore storage access failures.
  }
}
