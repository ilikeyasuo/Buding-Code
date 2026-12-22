const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/u;
const SCHEME_PREFIX_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/u;

function expectedWsOriginFor(origin: string): string | null {
  try {
    const wsBase = new URL(origin);
    if (wsBase.protocol === "https:") {
      wsBase.protocol = "wss:";
    } else if (wsBase.protocol === "http:") {
      wsBase.protocol = "ws:";
    } else {
      return null;
    }
    return wsBase.origin;
  } catch {
    return null;
  }
}

/**
 * Strips the loopback `/<token>` prefix and resolves the target against `origin`, rejecting
 * protocol-relative (`//`), backslash (`/\` or `\`), scheme-prefixed, control-char, or
 * cross-origin targets to prevent SSRF / origin escape.
 */
export function resolveProxyUpstreamUrl(
  target: string,
  token: string,
  origin: string,
  protocol: "http" | "ws" = "http",
): string | null {
  if (!target || !token) return null;
  const prefix = `/${token}`;
  let relativeTarget: string;
  if (target.startsWith(`${prefix}/`)) {
    relativeTarget = target.slice(prefix.length);
  } else if (target === prefix) {
    relativeTarget = "/";
  } else {
    return null;
  }
  if (
    !relativeTarget.startsWith("/") ||
    relativeTarget.startsWith("//") ||
    relativeTarget.startsWith("/\\") ||
    relativeTarget.startsWith("\\") ||
    relativeTarget.includes("\\") ||
    CONTROL_CHAR_RE.test(relativeTarget) ||
    SCHEME_PREFIX_RE.test(relativeTarget)
  ) {
    return null;
  }
  let resolved: URL;
  try {
    resolved = new URL(relativeTarget, origin);
  } catch {
    return null;
  }
  if (resolved.origin !== origin) {
    return null;
  }
  if (protocol === "ws") {
    const expectedWsOrigin = expectedWsOriginFor(origin);
    if (!expectedWsOrigin) return null;
    resolved.protocol = resolved.protocol === "https:" ? "wss:" : "ws:";
    if (resolved.origin !== expectedWsOrigin) {
      return null;
    }
  }
  return resolved.toString();
}
