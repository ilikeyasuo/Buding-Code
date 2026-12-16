import { describe, expect, it } from "@effect/vitest";

import { classifyFrpcOutput, renderFrpcConfig } from "./FrpEndpointRuntime.ts";

// Lines captured from frpc 0.65.0 against a self-hosted relay's frps.
const ESC = "\u001b";

describe("classifyFrpcOutput", () => {
  it("reads connection state from frpc's log lines", () => {
    expect(
      classifyFrpcOutput(
        `${ESC}[1;34m2026-12-09 01:31:10.977 [I] [client/control.go:172] [1da1] [t3-tun-e2e] start proxy success`,
      ),
    ).toBe("connected");
    expect(
      classifyFrpcOutput(
        `${ESC}[1;33m2026-12-09 01:31:47.531 [W] [client/service.go:328] [1da1] connect to server error: unknown or revoked tunnel`,
      ),
    ).toBe("rejected");
    expect(
      classifyFrpcOutput(
        `${ESC}[1;33m2026-12-09 01:31:47.531 [W] [client/service.go:328] [1da1] connect to server error: dial tcp 127.0.0.1:17000: connect: connection refused`,
      ),
    ).toBe("disconnected");
    expect(classifyFrpcOutput("[I] [proxy/proxy_manager.go:177] proxy added: [t3]")).toBe("other");
  });
});

describe("renderFrpcConfig", () => {
  it("quotes token values so they cannot inject TOML", () => {
    const config = renderFrpcConfig({
      serverAddr: "relay.example.com",
      serverPort: 7000,
      subdomain: "t3-aaaa",
      hostname: "t3-aaaa.t.example.com",
      tunnelId: "tunnel-a",
      secret: 'evil"\nauth.token = "x',
      localHost: "127.0.0.1",
      localPort: 3773,
    });
    expect(config).toContain('metadatas.t3_secret = "evil\\"\\nauth.token = \\"x"');
    expect(config).not.toMatch(/^auth\.token/mu);
    expect(config).toContain("transport.heartbeatInterval = 30");
    expect(config).toContain('requestHeaders.set.x-forwarded-proto = "https"');
  });
});
