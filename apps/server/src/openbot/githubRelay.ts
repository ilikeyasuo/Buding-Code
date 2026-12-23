import type { WorkflowsHandle } from "@t3tools/openbot-vendor";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

export type GitHubDeliveryStatus = 202 | 400 | 404;

export interface GitHubRouteTicketRepository {
  readonly fullName: string;
  readonly installationId?: number | null;
  readonly active?: boolean;
}

export interface GitHubRouteTicket {
  readonly ticket: string;
  readonly signalUrl?: string;
  readonly repositories: readonly GitHubRouteTicketRepository[];
}

export interface GitHubIngressDelivery {
  readonly event: string;
  readonly deliveryId: string;
  readonly body: Uint8Array;
}

export type GitHubIngressHandler = (
  delivery: GitHubIngressDelivery,
) => Effect.Effect<{ readonly status: GitHubDeliveryStatus }>;

export interface GitHubRouteIssue {
  readonly ticket: string;
  readonly complete: boolean;
}

export interface GitHubRelayIngress {
  acquireGitHub(): () => void;
  reconnect(): void;
  githubReady(): boolean;
  handleGitHub(handler: GitHubIngressHandler | null): void;
}

export class GitHubRelayError extends Schema.TaggedError<GitHubRelayError>()("GitHubRelayError", {
  cause: Schema.Defect(),
}) {}

export interface GitHubRelayAccount {
  issueGitHubRoute(
    hostId: string,
    githubTokens: readonly string[],
    repositories: readonly string[],
  ): Effect.Effect<GitHubRouteTicket, GitHubRelayError>;
}

export interface GitHubRelayOptions {
  readonly account: GitHubRelayAccount;
  githubTokens(): Effect.Effect<readonly string[], Error>;
  ingress(): GitHubRelayIngress;
}

const decodeUnknownJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeUnknownJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export class GitHubRelay {
  readonly #options: GitHubRelayOptions;
  #repositories: readonly string[] = [];
  #release: (() => void) | null = null;
  #routed = new Map<string, GitHubRouteTicketRepository>();

  constructor(options: GitHubRelayOptions) {
    this.#options = options;
  }

  repositories(): readonly string[] {
    return this.#repositories;
  }

  setRepositories(names: readonly string[]): void {
    const next = [
      ...new Set(names.map((name) => name.trim().toLowerCase()).filter(Boolean)),
    ].sort();
    const changed = next.join("\n") !== this.#repositories.join("\n");
    this.#repositories = next;
    const ingress = this.#options.ingress();
    if (next.length === 0) {
      this.#release?.();
      this.#release = null;
      this.#routed = new Map();
      return;
    }
    if (!this.#release) this.#release = ingress.acquireGitHub();
    else if (changed) ingress.reconnect();
  }

  connected(): boolean {
    return this.#options.ingress().githubReady();
  }

  routed(fullName: string): GitHubRouteTicketRepository | null {
    return this.#routed.get(fullName.toLowerCase()) ?? null;
  }

  handle(handler: GitHubIngressHandler | null): void {
    this.#options.ingress().handleGitHub(handler);
  }

  stop(): void {
    this.setRepositories([]);
    this.handle(null);
  }

  readonly issueRoute = Effect.fn("GitHubRelay.issueRoute")(function* (
    this: GitHubRelay,
    hostId: string,
  ): Effect.fn.Return<GitHubRouteIssue, GitHubRelayError> {
    const repositories = this.#repositories;
    const tokens = yield* this.#options
      .githubTokens()
      .pipe(Effect.mapError((cause) => new GitHubRelayError({ cause })));
    if (tokens.length === 0) {
      return yield* new GitHubRelayError({ cause: new Error("GitHub is not connected.") });
    }
    const issued = yield* this.#options.account.issueGitHubRoute(hostId, tokens, repositories);
    const routed = new Map(
      issued.repositories.map((repository) => [repository.fullName.toLowerCase(), repository]),
    );
    this.#routed = routed;
    return {
      ticket: issued.ticket,
      complete: repositories.every((name) => routed.has(name)),
    };
  }).bind(this);
}

export const receiveGitHubDelivery = Effect.fn("GitHubRelay.receiveDelivery")(function* (
  workflows: Pick<WorkflowsHandle, "receiveGitHub">,
  delivery: GitHubIngressDelivery,
) {
  const answer = (status: GitHubDeliveryStatus) => ({ status });
  const body = yield* Effect.try({
    try: (): unknown => decodeUnknownJson(new TextDecoder().decode(delivery.body)),
    catch: () => "invalid",
  }).pipe(Effect.result);
  if (Result.isFailure(body)) return answer(400);
  const result = yield* workflows.receiveGitHub({
    event: delivery.event,
    deliveryId: delivery.deliveryId,
    body: body.success,
  });
  return answer(result.kind === "saved" ? 202 : 404);
});

export function createHttpGitHubRelayAccount(options: {
  readonly relayOrigin: string;
  readonly machineToken: () => string | null;
  readonly httpFetch?: typeof fetch;
}): GitHubRelayAccount {
  const httpFetch = options.httpFetch ?? globalThis.fetch;
  const origin = options.relayOrigin.replace(/\/+$/u, "");
  return {
    issueGitHubRoute: Effect.fn("GitHubRelayAccount.issueGitHubRoute")(function* (
      hostId: string,
      githubTokens: readonly string[],
      repositories: readonly string[],
    ): Effect.fn.Return<GitHubRouteTicket, GitHubRelayError> {
      const machineToken = options.machineToken();
      if (!machineToken) {
        return yield* new GitHubRelayError({
          cause: new Error("Host relay credential is unavailable."),
        });
      }
      const response = yield* Effect.tryPromise({
        try: (signal) =>
          httpFetch(`${origin}/v2/remote/hosts/${encodeURIComponent(hostId)}/github-route`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json",
              "OpenBot-Host-Id": hostId,
              "OpenBot-Host-Token": machineToken,
            },
            body: encodeUnknownJson({
              machineToken,
              githubTokens: [...githubTokens],
              repositories: [...repositories],
            }),
            redirect: "error",
            signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
          }),
        catch: (cause) => new GitHubRelayError({ cause }),
      });
      if (!response.ok) {
        return yield* new GitHubRelayError({
          cause: new Error(`GitHub relay route request failed (HTTP ${response.status}).`),
        });
      }
      const raw = (yield* Effect.tryPromise({
        try: () => response.json(),
        catch: (cause) => new GitHubRelayError({ cause }),
      })) as Record<string, unknown>;
      if (typeof raw?.ticket !== "string" || raw.ticket.trim().length === 0) {
        return yield* new GitHubRelayError({
          cause: new Error("GitHub relay route response did not include a ticket."),
        });
      }
      const rawRepos = Array.isArray(raw.repositories) ? raw.repositories : [];
      const repos: GitHubRouteTicketRepository[] = [];
      for (const entry of rawRepos) {
        if (entry && typeof entry === "object" && !Array.isArray(entry)) {
          const rec = entry as Record<string, unknown>;
          if (typeof rec.fullName === "string" && rec.fullName.trim().length > 0) {
            repos.push({
              fullName: rec.fullName.trim(),
              ...(typeof rec.installationId === "number"
                ? { installationId: rec.installationId }
                : {}),
              ...(typeof rec.active === "boolean" ? { active: rec.active } : {}),
            });
          }
        }
      }
      return {
        ticket: raw.ticket,
        ...(typeof raw.signalUrl === "string" ? { signalUrl: raw.signalUrl } : {}),
        repositories: repos,
      };
    }),
  };
}
