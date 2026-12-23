import { describe, expect, it } from "vite-plus/test";

import {
  routeRequest,
  type MobileUpdatesEnv,
  type MobileUpdatesRuntime,
  type UpdateObject,
} from "./index.ts";
import {
  assetKey,
  pointerKey,
  rolloutBucket,
  updateKey,
  type StoredUpdate,
  type UpdatePointer,
} from "./protocol.ts";

const UPDATE_1 = "11111111-1111-4111-8111-111111111111";
const UPDATE_2 = "22222222-2222-4222-8222-222222222222";
const EMBEDDED_ID = "00000000-0000-4000-8000-000000000000";
const VALID_HASH = "A".repeat(43);

function makeMemoryBucket(
  initial: Record<string, { readonly text: string; readonly contentType?: string }>,
) {
  const objects = new Map(Object.entries(initial));
  let reads = 0;
  const env: MobileUpdatesEnv = {
    UPDATES: {
      get: async (key: string): Promise<UpdateObject | null> => {
        reads += 1;
        const entry = objects.get(key);
        if (!entry) return null;
        const bytes = new TextEncoder().encode(entry.text);
        return {
          body: new Blob([bytes]).stream(),
          size: bytes.byteLength,
          httpEtag: `"etag-${key}"`,
          httpMetadata: entry.contentType ? { contentType: entry.contentType } : undefined,
          text: async () => entry.text,
        };
      },
    },
  };
  return { env, objects, getReads: () => reads, resetReads: () => (reads = 0) };
}

function makeCacheRuntime() {
  const store = new Map<string, Response>();
  const pending: Promise<void>[] = [];
  const runtime: MobileUpdatesRuntime = {
    cache: {
      match: async (request) => store.get(request.url)?.clone(),
      put: async (request, response) => {
        store.set(request.url, response);
      },
    },
    schedule: (work) => {
      pending.push(work);
    },
  };
  return {
    runtime,
    flush: async () => {
      await Promise.all(pending.splice(0));
    },
  };
}

function manifestRequest(extra: Record<string, string> = {}, method = "GET") {
  return new Request("https://updates.openbot.run/manifest", {
    method,
    headers: {
      "expo-platform": "ios",
      "expo-runtime-version": "1.0.0",
      "expo-channel-name": "production",
      "expo-protocol-version": "1",
      "expo-embedded-update-id": EMBEDDED_ID,
      "expo-current-update-id": EMBEDDED_ID,
      "expo-expect-signature": 'sig, keyid="main", alg="rsa-v1_5-sha256"',
      ...extra,
    },
  });
}

describe("mobile-updates Expo Updates v1 worker", () => {
  it("validates methods and required protocol headers", async () => {
    const { env } = makeMemoryBucket({});
    const post = await routeRequest(manifestRequest({}, "POST"), env);
    expect(post.status).toBe(405);
    expect(post.headers.get("Allow")).toBe("GET, HEAD");

    const badPlatform = await routeRequest(manifestRequest({ "expo-platform": "web" }), env);
    expect(badPlatform.status).toBe(400);

    const badProtocol = await routeRequest(manifestRequest({ "expo-protocol-version": "0" }), env);
    expect(badProtocol.status).toBe(400);

    const missing = await routeRequest(manifestRequest(), env);
    expect(missing.status).toBe(204);
    expect(missing.headers.get("expo-protocol-version")).toBe("1");
  });

  it("serves signed multipart manifests, suppresses current/failed updates, and caches reads", async () => {
    const update: StoredUpdate = {
      version: 1,
      id: UPDATE_1,
      createdAt: "2026-12-23T00:00:00.000Z",
      platform: "ios",
      runtimeVersion: "1.0.0",
      channel: "production",
      manifest: JSON.stringify({ id: UPDATE_1, runtimeVersion: "1.0.0" }),
      signature: 'sig=":dGVzdA==:", keyid="main", alg="rsa-v1_5-sha256"',
      commit: "a".repeat(40),
      message: "initial",
      republishOf: null,
    };
    const pointer: UpdatePointer = {
      version: 1,
      updatedAt: "2026-12-23T00:00:00.000Z",
      target: { kind: "update", id: UPDATE_1, rollout: 100, baseId: null },
      history: [{ at: "2026-12-23T00:00:00.000Z", action: "publish", id: UPDATE_1 }],
    };
    const { env, getReads, resetReads } = makeMemoryBucket({
      [pointerKey("production", "ios", "1.0.0")]: { text: JSON.stringify(pointer) },
      [updateKey(UPDATE_1)]: { text: JSON.stringify(update) },
      [assetKey(VALID_HASH)]: { text: "bundle-bytes", contentType: "application/javascript" },
    });
    const { runtime, flush } = makeCacheRuntime();

    const first = await routeRequest(manifestRequest(), env, runtime);
    await flush();
    expect(first.status).toBe(200);
    expect(first.headers.get("content-type")).toContain("multipart/mixed");
    const body = await first.text();
    expect(body).toContain('name="manifest"');
    expect(body).toContain(`expo-signature: ${update.signature}`);
    expect(body).toContain(UPDATE_1);

    // Second hit should be served strictly from Cache API without touching bucket storage.
    resetReads();
    const cached = await routeRequest(manifestRequest(), env, runtime);
    expect(cached.status).toBe(200);
    expect(getReads()).toBe(0);

    // Same current update ID or failed update ID returns 204.
    const alreadyCurrent = await routeRequest(
      manifestRequest({ "expo-current-update-id": UPDATE_1 }),
      env,
    );
    expect(alreadyCurrent.status).toBe(204);
    const failed = await routeRequest(
      manifestRequest({ "expo-recent-failed-update-ids": `"${UPDATE_1}"` }),
      env,
    );
    expect(failed.status).toBe(204);

    // Asset endpoint validates SHA-256 hash format and serves immutable response.
    const badAsset = await routeRequest(
      new Request("https://updates.openbot.run/assets/..%2Fpointers"),
      env,
    );
    expect(badAsset.status).toBe(404);
    const asset = await routeRequest(
      new Request(`https://updates.openbot.run/assets/${VALID_HASH}`),
      env,
    );
    expect(asset.status).toBe(200);
    expect(asset.headers.get("cache-control")).toContain("immutable");
    expect(await asset.text()).toBe("bundle-bytes");
  });

  it("handles percentage rollouts deterministically and embedded rollback directives", async () => {
    const update1: StoredUpdate = {
      version: 1,
      id: UPDATE_1,
      createdAt: "2026-12-22T00:00:00.000Z",
      platform: "ios",
      runtimeVersion: "1.0.0",
      channel: "production",
      manifest: JSON.stringify({ id: UPDATE_1 }),
      signature: 'sig=":MQ==:", keyid="main", alg="rsa-v1_5-sha256"',
      commit: "1".repeat(40),
      message: "v1",
      republishOf: null,
    };
    const update2: StoredUpdate = {
      ...update1,
      id: UPDATE_2,
      createdAt: "2026-12-23T00:00:00.000Z",
      manifest: JSON.stringify({ id: UPDATE_2 }),
    };
    const pointer: UpdatePointer = {
      version: 1,
      updatedAt: "2026-12-23T00:00:00.000Z",
      target: { kind: "update", id: UPDATE_2, rollout: 25, baseId: UPDATE_1 },
      history: [],
    };
    const { env, objects } = makeMemoryBucket({
      [pointerKey("production", "ios", "1.0.0")]: { text: JSON.stringify(pointer) },
      [updateKey(UPDATE_1)]: { text: JSON.stringify(update1) },
      [updateKey(UPDATE_2)]: { text: JSON.stringify(update2) },
    });

    // Find one client in rollout (<25) and one outside (>=25).
    let insideClient = "";
    let outsideClient = "";
    for (let i = 0; i < 200 && (!insideClient || !outsideClient); i += 1) {
      const candidate = `install-${i}`;
      const bucket = await rolloutBucket(candidate, UPDATE_2);
      if (bucket < 25 && !insideClient) insideClient = candidate;
      if (bucket >= 25 && !outsideClient) outsideClient = candidate;
    }

    const resInside = await routeRequest(manifestRequest({ "eas-client-id": insideClient }), env);
    expect(await resInside.text()).toContain(UPDATE_2);

    const resOutside = await routeRequest(manifestRequest({ "eas-client-id": outsideClient }), env);
    expect(await resOutside.text()).toContain(UPDATE_1);

    // Embedded rollback directive.
    const rollback: UpdatePointer = {
      version: 1,
      updatedAt: "2026-12-23T01:00:00.000Z",
      target: {
        kind: "embedded",
        directive: {
          body: JSON.stringify({ type: "rollBackToEmbedded" }),
          signature: 'sig=":cmI=:", keyid="main", alg="rsa-v1_5-sha256"',
        },
      },
      history: [],
    };
    objects.set(pointerKey("production", "ios", "1.0.0"), { text: JSON.stringify(rollback) });
    const rolledBack = await routeRequest(
      manifestRequest({ "expo-current-update-id": UPDATE_2 }),
      env,
    );
    expect(rolledBack.status).toBe(200);
    expect(await rolledBack.text()).toContain('name="directive"');
  });
});
