import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import type { RemoteDeviceSummary } from "../../../../packages/contracts/src/remoteDesktop.ts";
import {
  discoverNetworkEndpoints,
  makeNativeRemoteDesktop,
  NATIVE_REMOTE_DESKTOP_FILE,
  type NativeRemoteDesktopComputerUseBridge,
} from "./NativeRemoteDesktop.ts";

const testLayer = Layer.merge(NodeServices.layer, SecureRandom.layerWebCrypto);

const sampleLanInterfaces = () => ({
  lo0: [
    {
      address: "127.0.0.1",
      netmask: "255.0.0.0",
      family: "IPv4" as const,
      mac: "00:00:00:00:00:00",
      internal: true,
      cidr: "127.0.0.1/8",
    },
  ],
  en0: [
    {
      address: "192.168.1.42",
      netmask: "255.255.255.0",
      family: "IPv4" as const,
      mac: "aa:bb:cc:dd:ee:ff",
      internal: false,
      cidr: "192.168.1.42/24",
    },
  ],
});

const sampleTailscaleInterfaces = () => ({
  ...sampleLanInterfaces(),
  utun4: [
    {
      address: "100.88.12.34",
      netmask: "255.192.0.0",
      family: "IPv4" as const,
      mac: "00:00:00:00:00:00",
      internal: false,
      cidr: "100.88.12.34/10",
    },
  ],
});

describe("NativeRemoteDesktop", () => {
  it.effect(
    "generates and rotates 9-digit codes, persists PBKDF2 hashes without plaintext, and enforces auth modes",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-native-rd-" });
          let nowMs = 1_700_000_000_000;

          const rd = yield* makeNativeRemoteDesktop({
            stateDir,
            now: () => nowMs,
            networkInterfaces: sampleLanInterfaces,
            detectDisplay: () => Effect.succeed("ready"),
          });

          const initial = yield* rd.snapshot();
          expect(initial.host.enabled).toBe(true);
          expect(initial.host.remoteCode).toMatch(/^\d{3} \d{3} \d{3}$/u);
          expect(initial.host.tempCode).toMatch(/^\d{6}$/u);
          expect(initial.host.hasPermanentPassword).toBe(false);
          expect(initial.host.desktopStatus).toBe("ready");

          // Rotate 9-digit code
          const rotatedRes = yield* rd.action({ _tag: "rotateRemoteCode" });
          expect(rotatedRes._tag).toBe("snapshot");
          const rotatedCode =
            rotatedRes._tag === "snapshot" ? rotatedRes.snapshot.host.remoteCode : "";
          expect(rotatedCode).toMatch(/^\d{3} \d{3} \d{3}$/u);
          expect(rotatedCode).not.toBe(initial.host.remoteCode);

          // Set permanent password and confirm plaintext is never written to disk.
          const secretPassword = "SuperSecret-RD-Password!2026";
          yield* rd.action({ _tag: "setPermanentPassword", password: secretPassword });
          const persistedRaw = yield* fs.readFileString(
            path.join(stateDir, NATIVE_REMOTE_DESKTOP_FILE),
          );
          expect(persistedRaw).not.toContain(secretPassword);
          expect(persistedRaw).toContain("saltHex");
          expect(persistedRaw).toContain("hashHex");

          // Switch to permanent_only: tempCode must fail, permanent password must succeed.
          yield* rd.action({ _tag: "setAuthMode", authMode: "permanent_only" });
          const snapPermOnly = yield* rd.snapshot();
          expect(snapPermOnly.host.hasPermanentPassword).toBe(true);

          const strippedCode = snapPermOnly.host.remoteCode.replace(/\s+/gu, "");
          const tempFail = yield* rd
            .action({
              _tag: "connectByCode",
              remoteCode: strippedCode,
              password: snapPermOnly.host.tempCode,
            })
            .pipe(Effect.flip);
          expect(tempFail.reason).toBe("invalid_password");

          const permOk = yield* rd.action({
            _tag: "connectByCode",
            remoteCode: strippedCode,
            password: secretPassword,
          });
          expect(permOk._tag).toBe("session");

          // Switch to temp_only: permanent password must fail, tempCode must succeed.
          yield* rd.action({ _tag: "setAuthMode", authMode: "temp_only" });
          const snapTempOnly = yield* rd.snapshot();
          const permFail = yield* rd
            .action({
              _tag: "connectByCode",
              remoteCode: snapTempOnly.host.remoteCode,
              password: secretPassword,
            })
            .pipe(Effect.flip);
          expect(permFail.reason).toBe("invalid_password");

          const tempOk = yield* rd.action({
            _tag: "connectByCode",
            remoteCode: snapTempOnly.host.remoteCode,
            password: snapTempOnly.host.tempCode,
          });
          expect(tempOk._tag).toBe("session");

          // Switch to temp_or_permanent: both work, and reload from disk preserves code & password hash.
          yield* rd.action({ _tag: "setAuthMode", authMode: "temp_or_permanent" });
          const beforeReload = yield* rd.snapshot();

          const reloaded = yield* makeNativeRemoteDesktop({
            stateDir,
            now: () => nowMs,
            networkInterfaces: sampleLanInterfaces,
            detectDisplay: () => Effect.succeed("ready"),
          });
          const afterReload = yield* reloaded.snapshot();
          expect(afterReload.host.remoteCode).toBe(beforeReload.host.remoteCode);
          expect(afterReload.host.hasPermanentPassword).toBe(true);

          const reloadPermOk = yield* reloaded.action({
            _tag: "connectByCode",
            remoteCode: afterReload.host.remoteCode,
            password: secretPassword,
          });
          expect(reloadPermOk._tag).toBe("session");

          // Clear permanent password.
          yield* reloaded.action({ _tag: "clearPermanentPassword" });
          const clearedSnap = yield* reloaded.snapshot();
          expect(clearedSnap.host.hasPermanentPassword).toBe(false);
          nowMs += 1_000;
        }).pipe(Effect.provide(testLayer)),
      ),
  );

  it.effect(
    "auto-rotates temp codes for after_each_connection, hourly, daily, and manual modes",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-native-rd-rot-" });
          let nowMs = 1_700_000_000_000;

          const rd = yield* makeNativeRemoteDesktop({
            stateDir,
            now: () => nowMs,
            networkInterfaces: sampleLanInterfaces,
            detectDisplay: () => Effect.succeed("ready"),
          });

          // Default is after_each_connection: successful auth rotates tempCode immediately.
          const s1 = yield* rd.snapshot();
          const originalTemp = s1.host.tempCode;
          yield* rd.action({
            _tag: "connectByCode",
            remoteCode: s1.host.remoteCode,
            password: originalTemp,
          });
          const s2 = yield* rd.snapshot();
          expect(s2.host.tempCode).not.toBe(originalTemp);

          // Hourly rotation: stays stable at 59m, rotates at 60m.
          yield* rd.action({ _tag: "setTempCodeRotation", rotation: "hourly" });
          const hourlyBefore = (yield* rd.snapshot()).host.tempCode;
          nowMs += 59 * 60_000;
          expect((yield* rd.snapshot()).host.tempCode).toBe(hourlyBefore);
          nowMs += 60_000;
          const hourlyAfter = (yield* rd.snapshot()).host.tempCode;
          expect(hourlyAfter).not.toBe(hourlyBefore);

          // Daily rotation: stays stable at 23h, rotates at 24h.
          yield* rd.action({ _tag: "setTempCodeRotation", rotation: "daily" });
          const dailyBefore = (yield* rd.snapshot()).host.tempCode;
          nowMs += 23 * 3_600_000;
          expect((yield* rd.snapshot()).host.tempCode).toBe(dailyBefore);
          nowMs += 3_600_000;
          const dailyAfter = (yield* rd.snapshot()).host.tempCode;
          expect(dailyAfter).not.toBe(dailyBefore);

          // Manual rotation: never rotates automatically even after 48h and successful connection.
          yield* rd.action({ _tag: "setTempCodeRotation", rotation: "manual" });
          const manualBefore = (yield* rd.snapshot()).host.tempCode;
          nowMs += 48 * 3_600_000;
          yield* rd.action({
            _tag: "connectByCode",
            remoteCode: s1.host.remoteCode,
            password: manualBefore,
          });
          expect((yield* rd.snapshot()).host.tempCode).toBe(manualBefore);
        }).pipe(Effect.provide(testLayer)),
      ),
  );

  it.effect("enforces anti-bruteforce 5-fail 60s lockout and unlocks after cooldown", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-native-rd-lock-" });
        let nowMs = 1_700_000_000_000;

        const rd = yield* makeNativeRemoteDesktop({
          stateDir,
          now: () => nowMs,
          networkInterfaces: sampleLanInterfaces,
          detectDisplay: () => Effect.succeed("ready"),
        });

        const snap = yield* rd.snapshot();
        const code = snap.host.remoteCode;
        const validTemp = snap.host.tempCode;
        const wrongPassword = validTemp === "000000" ? "999999" : "000000";

        // Attempts 1..4 fail with invalid_password
        for (let attempt = 1; attempt <= 4; attempt += 1) {
          nowMs += 1_000;
          const err = yield* rd
            .action({ _tag: "connectByCode", remoteCode: code, password: wrongPassword })
            .pipe(Effect.flip);
          expect(err.reason).toBe("invalid_password");
          const current = yield* rd.snapshot();
          expect(current.host.failedAttempts).toBe(attempt);
          expect(current.host.lockoutUntil).toBeNull();
        }

        // 5th attempt triggers 60s lockout
        nowMs += 1_000;
        const fifthErr = yield* rd
          .action({ _tag: "connectByCode", remoteCode: code, password: wrongPassword })
          .pipe(Effect.flip);
        expect(fifthErr.reason).toBe("locked_out");
        expect(fifthErr.lockoutUntil).toBeDefined();

        const lockedSnap = yield* rd.snapshot();
        expect(lockedSnap.host.failedAttempts).toBe(5);
        expect(lockedSnap.host.lockoutUntil).not.toBeNull();

        // Even the valid password is rejected during the 60s lockout!
        nowMs += 30_000;
        const blockedValid = yield* rd
          .action({ _tag: "connectByCode", remoteCode: code, password: validTemp })
          .pipe(Effect.flip);
        expect(blockedValid.reason).toBe("locked_out");

        // After 60s expires, valid password succeeds and resets failedAttempts!
        nowMs += 31_000;
        const unlocked = yield* rd.action({
          _tag: "connectByCode",
          remoteCode: code,
          password: validTemp,
        });
        expect(unlocked._tag).toBe("session");
        const recoveredSnap = yield* rd.snapshot();
        expect(recoveredSnap.host.failedAttempts).toBe(0);
        expect(recoveredSnap.host.lockoutUntil).toBeNull();
      }).pipe(Effect.provide(testLayer)),
    ),
  );

  it.effect(
    "isolates Quick Remote Code guests in a sandbox and relays signaling, control, and frame capture",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-native-rd-guest-" });
          const recordedEvents: string[] = [];

          const computerUse: NativeRemoteDesktopComputerUseBridge = {
            mouseMove: ({ x, y }) =>
              Effect.sync(() => {
                recordedEvents.push(`move:${x},${y}`);
                return { ok: true };
              }),
            mouseClick: ({ x, y, button, clicks }) =>
              Effect.sync(() => {
                recordedEvents.push(`click:${x},${y}:${button ?? "left"}:${clicks ?? 1}`);
                return { ok: true };
              }),
            mouseScroll: ({ x, y, deltaX, deltaY }) =>
              Effect.sync(() => {
                recordedEvents.push(`wheel:${x},${y}:${deltaX},${deltaY}`);
                return { ok: true };
              }),
            keyPress: ({ key, modifiers }) =>
              Effect.sync(() => {
                recordedEvents.push(`key:${key}:${(modifiers ?? []).join("+")}`);
                return { ok: true };
              }),
          };

          const rd = yield* makeNativeRemoteDesktop({
            stateDir,
            computerUse,
            networkInterfaces: sampleLanInterfaces,
            detectDisplay: () => Effect.succeed("ready"),
            captureNativeFrame: ({ maxWidth }) =>
              Effect.succeed({
                dataBase64: Buffer.from("fake-jpeg-frame").toString("base64"),
                width: maxWidth,
                height: 720,
              }),
            dispatchClipboardPaste: (text) =>
              Effect.sync(() => {
                recordedEvents.push(`paste:${text}`);
              }),
          });

          const snap = yield* rd.snapshot();
          const connected = yield* rd.action({
            _tag: "connectByCode",
            remoteCode: snap.host.remoteCode,
            password: snap.host.tempCode,
            guestLabel: "Alice Laptop",
          });
          expect(connected._tag).toBe("session");
          if (connected._tag !== "session") return;

          const guestSessionId = connected.session.sessionId;
          expect(guestSessionId.startsWith("guest-rd-")).toBe(true);
          expect(connected.session.guestSandbox).toBe(true);
          expect(rd.isGuestSession(guestSessionId)).toBe(true);
          expect(connected.snapshot.host.activeGuestSessions).toHaveLength(1);
          expect(connected.snapshot.host.activeGuestSessions[0]?.guestLabel).toBe("Alice Laptop");

          // Guest is strictly blocked from host settings, code rotation, or CLI access.
          const blockedRotate = yield* rd
            .action({ _tag: "rotateRemoteCode" }, { guestSessionId })
            .pipe(Effect.flip);
          expect(blockedRotate.reason).toBe("sandbox_forbidden");

          const blockedCli = yield* rd
            .action(
              { _tag: "openRemoteCli", deviceId: snap.devices[0]!.deviceId },
              { guestSessionId },
            )
            .pipe(Effect.flip);
          expect(blockedCli.reason).toBe("sandbox_forbidden");

          const blockedOtherSession = yield* rd
            .action({ _tag: "pollSignals", sessionId: "other-session" }, { guestSessionId })
            .pipe(Effect.flip);
          expect(blockedOtherSession.reason).toBe("sandbox_forbidden");

          // Guest CAN exchange WebRTC signals, dispatch input controls, capture fallback frames, and disconnect.
          yield* rd.action(
            {
              _tag: "sendSignal",
              sessionId: guestSessionId,
              signal: { _tag: "offer", sdp: "v=0\r\no=viewer..." },
            },
            { guestSessionId },
          );
          yield* rd.action({
            _tag: "sendSignal",
            sessionId: guestSessionId,
            sender: "host",
            signal: { _tag: "answer", sdp: "v=0\r\no=host..." },
          });
          yield* rd.action(
            {
              _tag: "sendSignal",
              sessionId: guestSessionId,
              signal: {
                _tag: "control",
                event: { _tag: "MouseClick", x: 120, y: 240, button: "left", clicks: 2 },
              },
            },
            { guestSessionId },
          );
          yield* rd.action(
            {
              _tag: "sendSignal",
              sessionId: guestSessionId,
              signal: {
                _tag: "control",
                event: { _tag: "ClipboardPaste", text: "hello from guest" },
              },
            },
            { guestSessionId },
          );

          const polled = yield* rd.action(
            { _tag: "pollSignals", sessionId: guestSessionId, sinceSeq: 0 },
            { guestSessionId },
          );
          expect(polled._tag).toBe("signals");
          if (polled._tag === "signals") {
            expect(polled.signals).toHaveLength(4);
            expect(polled.signals[0]?.signal._tag).toBe("offer");
            expect(polled.signals[1]?.signal._tag).toBe("answer");
          }

          expect(recordedEvents).toContain("click:120,240:left:2");
          expect(recordedEvents).toContain("paste:hello from guest");

          const frameRes = yield* rd.action(
            { _tag: "captureFrame", sessionId: guestSessionId, maxWidth: 1024, quality: 70 },
            { guestSessionId },
          );
          expect(frameRes._tag).toBe("frame");
          if (frameRes._tag === "frame") {
            expect(frameRes.frame.mimeType).toBe("image/jpeg");
            expect(frameRes.frame.width).toBe(1024);
            expect(frameRes.frame.seq).toBe(1);
          }

          // Disconnect cleans up the guest session.
          yield* rd.action(
            { _tag: "disconnectSession", sessionId: guestSessionId },
            { guestSessionId },
          );
          expect(rd.isGuestSession(guestSessionId)).toBe(false);
          const afterDisconnect = yield* rd.snapshot();
          expect(afterDisconnect.host.activeGuestSessions).toHaveLength(0);
        }).pipe(Effect.provide(testLayer)),
      ),
  );

  it.effect(
    "classifies P2P/Tailscale endpoints, honors force_relay preference, aggregates multi-device status, and supports headless no_display & remote CLI",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-native-rd-devices-" });

          const tailscaleInfo = discoverNetworkEndpoints(sampleTailscaleInterfaces(), "prefer_p2p");
          expect(tailscaleInfo.hasTailscale).toBe(true);
          expect(tailscaleInfo.connectionKind).toBe("tailscale");
          expect(tailscaleInfo.p2pEndpoints[0]).toBe("100.88.12.34");

          const forcedRelayInfo = discoverNetworkEndpoints(
            sampleTailscaleInterfaces(),
            "force_relay",
          );
          expect(forcedRelayInfo.connectionKind).toBe("relay");

          const peers: RemoteDeviceSummary[] = [
            {
              deviceId: "dev-linux-box",
              environmentId: "env-linux-1",
              name: "Build Server",
              platform: "linux",
              roleTag: "worker",
              isOwnDevice: false,
              online: true,
              desktopStatus: "no_display",
              cliStatus: "ready",
              connectionKind: "tailscale",
              transportPreference: "prefer_p2p",
              p2pEndpoints: ["100.90.1.5"],
              lastSeenAt: "2026-12-17T12:00:00.000Z",
            },
          ];

          const rd = yield* makeNativeRemoteDesktop({
            stateDir,
            deviceInfo: {
              deviceId: "dev-mac-studio",
              environmentId: "env-mac-1",
              name: "Mac Studio",
              platform: "darwin",
              roleTag: "primary",
              cliStatus: "ready",
            },
            peerDevices: () => peers,
            networkInterfaces: sampleTailscaleInterfaces,
            detectDisplay: () => Effect.succeed("no_display"),
          });

          const snap = yield* rd.snapshot();
          expect(snap.host.desktopStatus).toBe("no_display");
          expect(snap.devices).toHaveLength(2);
          expect(snap.devices[0]?.deviceId).toBe("dev-mac-studio");
          expect(snap.devices[0]?.connectionKind).toBe("tailscale");
          expect(snap.devices[1]?.deviceId).toBe("dev-linux-box");

          // Headless capture fails cleanly with no_display.
          const noDisplayErr = yield* rd.action({ _tag: "captureFrame" }).pipe(Effect.flip);
          expect(noDisplayErr.reason).toBe("no_display");

          // Persist force_relay preference for peer device and connect.
          yield* rd.action({
            _tag: "setDeviceTransportPreference",
            deviceId: "dev-linux-box",
            preference: "force_relay",
          });

          const peerSession = yield* rd.action({
            _tag: "connectToDevice",
            deviceId: "dev-linux-box",
          });
          expect(peerSession._tag).toBe("session");
          if (peerSession._tag === "session") {
            expect(peerSession.session.guestSandbox).toBe(false);
            expect(peerSession.session.transport).toBe("relay");
            expect(peerSession.p2pEndpoints).toEqual([]);
          }

          // Remote CLI opens cleanly even on a headless Linux box!
          const cliRes = yield* rd.action({
            _tag: "openRemoteCli",
            deviceId: "dev-linux-box",
          });
          expect(cliRes._tag).toBe("remoteCli");
          if (cliRes._tag === "remoteCli") {
            expect(cliRes.deviceId).toBe("dev-linux-box");
            expect(cliRes.environmentId).toBe("env-linux-1");
            expect(cliRes.transport).toBe("relay");
            expect(cliRes.launchHint).toBe("t3-cli://environment/env-linux-1");
          }
        }).pipe(Effect.provide(testLayer)),
      ),
  );

  it.effect("registers with relay and degrades gracefully when relay is unreachable", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-native-rd-relay-" });
        const requests: string[] = [];

        const mockFetch: typeof fetch = async (input) => {
          const url = typeof input === "string" ? input : input.toString();
          requests.push(url);
          if (url.endsWith("/v1/remote-desktop/register")) {
            return new Response(JSON.stringify({ registered: true, hostSecret: "sec-host-123" }), {
              status: 200,
              headers: { "content-type": "application/json" },
            });
          }
          if (url.endsWith("/v1/remote-desktop/lookup")) {
            return new Response(
              JSON.stringify({
                remoteCode: "555 666 777",
                p2pEndpoints: ["198.51.100.7"],
                sessionId: "rd-relay-remote-1",
                relayTicket: "ticket-xyz",
                transport: "p2p",
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            );
          }
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        };

        const rd = yield* makeNativeRemoteDesktop({
          stateDir,
          networkInterfaces: sampleLanInterfaces,
          detectDisplay: () => Effect.succeed("ready"),
          relayConfig: {
            relayUrl: "https://relay.example.test",
            fetchImpl: mockFetch,
          },
        });

        const registered = yield* rd.syncRelayRegistration();
        expect(registered).toBe(true);
        expect(requests).toContain("https://relay.example.test/v1/remote-desktop/register");

        const remoteConnect = yield* rd.action({
          _tag: "connectByCode",
          remoteCode: "555 666 777",
          password: "ignored-until-peer-verify",
        });
        expect(remoteConnect._tag).toBe("session");
        if (remoteConnect._tag === "session") {
          expect(remoteConnect.relayTicket).toBe("ticket-xyz");
          expect(remoteConnect.p2pEndpoints).toEqual(["198.51.100.7"]);
        }

        // Offline relay degrades gracefully without breaking local host operations.
        const offlineRd = yield* makeNativeRemoteDesktop({
          stateDir,
          networkInterfaces: sampleLanInterfaces,
          detectDisplay: () => Effect.succeed("ready"),
          relayConfig: {
            relayUrl: "https://offline.invalid",
            fetchImpl: () => Promise.reject(new Error("network down")),
          },
        });
        expect(yield* offlineRd.syncRelayRegistration()).toBe(false);
        const offlineSnap = yield* offlineRd.snapshot();
        expect(offlineSnap.host.enabled).toBe(true);
        const offlineLookupErr = yield* offlineRd
          .action({
            _tag: "connectByCode",
            remoteCode: "555 666 777",
            password: "test",
          })
          .pipe(Effect.flip);
        expect(offlineLookupErr.reason).toBe("relay_unavailable");
      }).pipe(Effect.provide(testLayer)),
    ),
  );
});
