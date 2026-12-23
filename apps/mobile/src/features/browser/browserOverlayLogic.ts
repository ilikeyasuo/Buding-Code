export const BROWSER_HTTP_SIGN_IN_USERNAME_LIMIT = 1024;
export const BROWSER_HTTP_SIGN_IN_PASSWORD_LIMIT = 4096;

export interface ParsedAuthDialog {
  readonly site: string;
  readonly realm: string | null;
}

/**
 * Extracts the host and optional realm from `ServerBrowser.ts`'s auth challenge message
 * (`"[The proxy ]<origin> asks you to sign in.[ It says: <realm>]"`), or a raw origin URL.
 */
export function parseAuthDialogMessage(message: string): ParsedAuthDialog {
  const trimmed = message.trim();
  const originMatch =
    /^(?:The proxy\s+)?(\S+?)\s+asks you to sign in\.(?:\s+It says:\s*(.+))?$/u.exec(trimmed);
  const candidate = originMatch?.[1] ?? trimmed;
  const realm = originMatch?.[2]?.trim() || null;
  try {
    const parsed = new URL(candidate);
    return { site: parsed.host || candidate, realm };
  } catch {
    return { site: candidate, realm };
  }
}

export function browserPermissionSite(origin: string): string {
  try {
    return new URL(origin).host || origin;
  } catch {
    return origin;
  }
}
