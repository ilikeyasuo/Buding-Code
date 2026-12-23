import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { describe, expect } from "vite-plus/test";
import {
  createHttpGitHubRelayAccount,
  GitHubRelay,
  type GitHubIngressHandler,
  receiveGitHubDelivery,
} from "./githubRelay.ts";

describe("GitHubRelay", () => {
  it.effect(
    "deduplicates/sorts repositories, acquires/reconnects/releases ingress, and issues routes",
    () =>
      Effect.gen(function* () {
        let acquired = 0;
        let released = 0;
        let reconnected = 0;
        let ready = false;
        let activeHandler: GitHubIngressHandler | null = null;

        const relay = new GitHubRelay({
          account: {
            issueGitHubRoute: (_hostId, _tokens, repos) =>
              Effect.succeed({
                ticket: "gh-ticket-1",
                repositories: repos.map((fullName, idx) => ({
                  fullName,
                  installationId: 100 + idx,
                  active: true,
                })),
              }),
          },
          githubTokens: () => Effect.succeed(["ghp_test_token"]),
          ingress: () => ({
            acquireGitHub: () => {
              acquired += 1;
              ready = true;
              return () => {
                released += 1;
                ready = false;
              };
            },
            reconnect: () => {
              reconnected += 1;
            },
            githubReady: () => ready,
            handleGitHub: (handler) => {
              activeHandler = handler;
            },
          }),
        });

        relay.setRepositories(["Org/Repo-B", "org/repo-a", "ORG/REPO-B"]);
        expect(relay.repositories()).toEqual(["org/repo-a", "org/repo-b"]);
        expect(acquired).toBe(1);
        expect(relay.connected()).toBe(true);

        relay.setRepositories(["org/repo-a", "ORG/REPO-B"]);
        expect(reconnected).toBe(0);

        relay.setRepositories(["org/repo-a", "org/repo-b", "org/repo-c"]);
        expect(reconnected).toBe(1);

        const issued = yield* relay.issueRoute("host-1");
        expect(issued).toEqual({ ticket: "gh-ticket-1", complete: true });
        expect(relay.routed("ORG/REPO-A")?.installationId).toBe(100);

        const handler: GitHubIngressHandler = () => Effect.succeed({ status: 202 });
        relay.handle(handler);
        expect(activeHandler).toBe(handler);

        relay.stop();
        expect(released).toBe(1);
        expect(relay.connected()).toBe(false);
        expect(relay.routed("org/repo-a")).toBeNull();
        expect(activeHandler).toBeNull();
      }),
  );

  it.effect("fails issueRoute when no GitHub tokens are connected", () =>
    Effect.gen(function* () {
      const relay = new GitHubRelay({
        account: {
          issueGitHubRoute: () => Effect.succeed({ ticket: "unused", repositories: [] }),
        },
        githubTokens: () => Effect.succeed([]),
        ingress: () => ({
          acquireGitHub: () => () => {},
          reconnect: () => {},
          githubReady: () => false,
          handleGitHub: () => {},
        }),
      });
      const error = yield* Effect.flip(relay.issueRoute("host-1"));
      expect(error._tag).toBe("GitHubRelayError");
    }),
  );

  it.effect("routes valid/unwatched/invalid deliveries via receiveGitHubDelivery", () =>
    Effect.gen(function* () {
      const workflows = {
        receiveGitHub: (input: { event: string; deliveryId: string; body: unknown }) =>
          Effect.succeed({
            kind: input.event === "push" ? ("saved" as const) : ("unwatched" as const),
          }),
      };

      const ok = yield* receiveGitHubDelivery(workflows, {
        event: "push",
        deliveryId: "del-1",
        body: new TextEncoder().encode(JSON.stringify({ ref: "refs/heads/main" })),
      });
      expect(ok).toEqual({ status: 202 });

      const unwatched = yield* receiveGitHubDelivery(workflows, {
        event: "star",
        deliveryId: "del-2",
        body: new TextEncoder().encode(JSON.stringify({ action: "created" })),
      });
      expect(unwatched).toEqual({ status: 404 });

      const invalid = yield* receiveGitHubDelivery(workflows, {
        event: "push",
        deliveryId: "del-3",
        body: new TextEncoder().encode("{not-json"),
      });
      expect(invalid).toEqual({ status: 400 });
    }),
  );

  it.effect("issues GitHub route ticket over HTTP via createHttpGitHubRelayAccount", () =>
    Effect.gen(function* () {
      let seenUrl = "";
      let seenHeaders: Record<string, string> | undefined;
      const account = createHttpGitHubRelayAccount({
        relayOrigin: "https://relay.example.test",
        machineToken: () => "host-tok-123",
        httpFetch: async (input, init) => {
          seenUrl = String(input);
          seenHeaders = init?.headers as Record<string, string> | undefined;
          return new Response(
            JSON.stringify({
              ticket: "route-ticket-99",
              signalUrl: "wss://signal.example.test",
              repositories: [{ fullName: "acme/app", installationId: 42, active: true }],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        },
      });
      const result = yield* account.issueGitHubRoute("host-abc", ["ghp_1"], ["acme/app"]);
      expect(seenUrl).toBe("https://relay.example.test/v2/remote/hosts/host-abc/github-route");
      expect(seenHeaders?.["OpenBot-Host-Token"]).toBe("host-tok-123");
      expect(result.ticket).toBe("route-ticket-99");
      expect(result.repositories).toEqual([
        { fullName: "acme/app", installationId: 42, active: true },
      ]);
    }),
  );
});
