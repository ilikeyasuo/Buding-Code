import { describe, expect, it } from "@effect/vitest";

import { resolveProxyUpstreamUrl } from "./remoteViewerProxyUrl.ts";

describe("resolveProxyUpstreamUrl", () => {
  const token = "AbCdEfGhIjKlMnOpQrStUvWxYz012345";
  const origin = "https://viewer.example.test:8443";

  it("allows normal same-origin paths and query strings", () => {
    expect(resolveProxyUpstreamUrl(`/${token}/index.html?a=1`, token, origin, "http")).toBe(
      `${origin}/index.html?a=1`,
    );
    expect(resolveProxyUpstreamUrl(`/${token}`, token, origin, "http")).toBe(`${origin}/`);
    expect(resolveProxyUpstreamUrl(`/${token}/ws?session=42`, token, origin, "ws")).toBe(
      "wss://viewer.example.test:8443/ws?session=42",
    );
  });

  it("rejects protocol-relative and backslash origin-escape targets", () => {
    expect(
      resolveProxyUpstreamUrl(`/${token}//169.254.169.254/latest/meta-data`, token, origin, "http"),
    ).toBeNull();
    expect(
      resolveProxyUpstreamUrl(`/${token}//169.254.169.254/latest/meta-data`, token, origin, "ws"),
    ).toBeNull();
    expect(
      resolveProxyUpstreamUrl(`/${token}/\\127.0.0.1:9999/secret`, token, origin, "http"),
    ).toBeNull();
    expect(
      resolveProxyUpstreamUrl(`/${token}/\\127.0.0.1:9999/secret`, token, origin, "ws"),
    ).toBeNull();
    expect(
      resolveProxyUpstreamUrl(`/${token}\\127.0.0.1:9999/secret`, token, origin, "http"),
    ).toBeNull();
    expect(
      resolveProxyUpstreamUrl("https://evil.example/secret", token, origin, "http"),
    ).toBeNull();
    expect(
      resolveProxyUpstreamUrl(`/${token}/\t/169.254.169.254/`, token, origin, "http"),
    ).toBeNull();
  });
});
