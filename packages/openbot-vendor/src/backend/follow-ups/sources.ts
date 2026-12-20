// T3-SHIM: OpenBot follow-ups sources cut (only types + validRepo used by email-operations.ts and github-rest.ts).
export type MailCheck =
  | {
      kind: "pending";
      text: string;
      sender?: string;
      recipients?: readonly string[];
      sentName?: string;
      sentSubject?: string;
      receivedAt?: string;
      truncated?: boolean;
    }
  | { kind: "answered" | "missing" };

export type PullCheck = { kind: "closed" | "clear" | "pending" } | { kind: "failed"; sha: string };

export function validRepo(repo: string): boolean {
  return (
    /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i.test(repo) &&
    !repo.endsWith("/..") &&
    !repo.endsWith("/.")
  );
}
