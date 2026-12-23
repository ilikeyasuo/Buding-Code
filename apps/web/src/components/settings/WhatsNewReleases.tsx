export type WhatsNewGroupType = "added" | "changed" | "fixed";

export interface WhatsNewGroup {
  readonly type: WhatsNewGroupType;
  readonly items: readonly string[];
}

export interface WhatsNewRelease {
  readonly version: string;
  readonly date: string;
  readonly notices: readonly string[];
  readonly groups: readonly WhatsNewGroup[];
}

export type WhatsNewNotes =
  | { readonly status: "loading" }
  | { readonly status: "failed" }
  | { readonly status: "ready"; readonly releases: readonly WhatsNewRelease[] };

export interface WhatsNewSummary {
  readonly notices: readonly string[];
  readonly groups: readonly WhatsNewGroup[];
}

export interface WhatsNewEntry {
  readonly headline: string;
  readonly detail: string;
}

export interface VersionStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const WHATS_NEW_CHANGELOG_URL = "https://openbot.run/changelog";

const WHATS_NEW_VERSION_KEY = "t3code:openbot:whats-new-version";
const LEGACY_VERSION_KEY = "openbot:whats-new-version";
const GROUP_ORDER: readonly WhatsNewGroupType[] = ["added", "changed", "fixed"];

const FIRST_SENTENCE =
  /^(.+?(?:[.!?؟]["“”»]?(?=\s+["“„«¿¡]?[\p{Lu}\p{Lo}])|[。！？][”」』]?(?=\s*\S)|(?=\n\s*\S)))\s*(.+)$/su;

export function releaseVersion(value: string | null): string | null {
  return value !== null && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(value) ? value : null;
}

export function compareReleaseVersions(left: string, right: string): number {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let index = 0; index < 3; index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

export function selectWhatsNewReleases(
  releases: readonly WhatsNewRelease[],
  current: string,
  previous: string | null,
): WhatsNewRelease[] {
  return releases
    .filter((release) =>
      previous === null
        ? release.version === current
        : compareReleaseVersions(release.version, previous) > 0 &&
          compareReleaseVersions(release.version, current) <= 0,
    )
    .toSorted((a, b) => compareReleaseVersions(b.version, a.version));
}

export function readWhatsNewVersion(storage: VersionStorage): string | null {
  try {
    return releaseVersion(
      storage.getItem(WHATS_NEW_VERSION_KEY) ?? storage.getItem(LEGACY_VERSION_KEY),
    );
  } catch {
    return null;
  }
}

export function claimWhatsNewVersion(storage: VersionStorage, current: string): boolean {
  try {
    const saved = releaseVersion(storage.getItem(WHATS_NEW_VERSION_KEY));
    if (saved !== null && compareReleaseVersions(saved, current) >= 0) return false;
    storage.setItem(WHATS_NEW_VERSION_KEY, current);
    return true;
  } catch {
    return false;
  }
}

export function summarizeWhatsNew(releases: readonly WhatsNewRelease[]): WhatsNewSummary {
  const notices = releases.flatMap((release) => release.notices);
  const groups = GROUP_ORDER.map((type) => ({
    type,
    items: releases
      .flatMap((release) => release.groups.filter((group) => group.type === type))
      .flatMap((group) => group.items),
  })).filter((group) => group.items.length > 0);
  return { notices, groups };
}

export function whatsNewEntry(text: string): WhatsNewEntry {
  const trimmed = text.trim();
  const match = FIRST_SENTENCE.exec(trimmed);
  if (!match?.[1] || !match[2]) return { headline: trimmed, detail: "" };
  return { headline: match[1], detail: match[2] };
}

export const WHATS_NEW_RELEASES: readonly WhatsNewRelease[] = [
  {
    version: "0.92.0",
    date: "2026-12-17",
    notices: [
      "Update your joined server to 0.92.0 to use the new server features.",
      "To let agents manage Discord forum posts in a Discord server that you connected before, give the OpenBot role the Manage Threads permission.",
    ],
    groups: [
      {
        type: "added",
        items: [
          "OpenBot can check in before a deadline that you mention in a main chat. Choose the servers and topics in Settings > Proactivity.",
          "Connect more than one GitHub account in Connectors > GitHub. Agents use the account that can reach each repository.",
          "Email has All Inboxes. It shows the new mail of every mailbox in one list.",
          'An approval card for an app tool has "Allow for this request". The agent then does not ask again until its reply ends.',
          "Settings > Appearance has new text settings: Text weight, Letter spacing, Chat text size and Chat line spacing.",
          'On macOS, turn off "Show in Dock" in Settings > General to keep the app only in the menu bar.',
        ],
      },
      {
        type: "changed",
        items: [
          "Email shows each recipient as a chip, and the Cc and Bcc rows always show.",
          "Long chats, large channels and workflows with a long run history open and update faster.",
          "Disconnect in Settings > Providers signs out only your own account. The other accounts of that provider keep running.",
        ],
      },
      {
        type: "fixed",
        items: [
          "Sign in to an MCP server of a joined server without copying an address.",
          'Stop ends an agent turn that stays "working" after its provider stopped.',
          "Gemini sign-in works again on macOS, Linux and Windows.",
          "An email conversation shows only its real replies.",
        ],
      },
    ],
  },
  {
    version: "0.91.0",
    date: "2026-12-16",
    notices: [
      "Update your joined server to 0.91.0 to use the new server features.",
      "If you saved an SSH private key in the Vault before, paste it again.",
    ],
    groups: [
      {
        type: "added",
        items: [
          "Connect trusted apps and other OpenBot servers in MCP access. You choose the agents and actions for each key.",
          "Workflow runs of one trigger can run at the same time or wait in a queue. The Runs drawer on the canvas shows the open runs and the queued events.",
          "Agents can design Home Screen widgets for the phone app, with text, icons, charts and a background picture.",
          'You can let an agent send email without asking each time. Each email shows a short countdown, and "Don\'t send" stops it.',
          "Turn on automatic retries in channel settings. When an agent gives no reply, the server tries again up to three times.",
          'Email has Bcc recipients, and a reply can have Cc recipients without "Reply all".',
        ],
      },
      {
        type: "changed",
        items: [
          '"Agent starts new chats" is on by default. When a chat gets long, the agent saves notes and starts a new chat.',
          "Settings fit narrow windows.",
          "Permissions shows roles on the left and the agents of the selected role on the right.",
        ],
      },
      {
        type: "fixed",
        items: [
          "The app opens cleanly on Windows with Smart App Control on.",
          "The app no longer freezes for seconds at a time when agents have run a routine many times.",
          "Cursor connects again with Cursor CLI 2026.12.14 and later.",
        ],
      },
    ],
  },
  {
    version: "0.90.0",
    date: "2026-12-15",
    notices: [
      "Update your joined server to 0.90.0 to use the new server features.",
      "If you connected Meta Ads before, connect it again.",
    ],
    groups: [
      {
        type: "added",
        items: [
          "Agents can work with mail on the Email page. They find, read, sort and answer mail, and you press Send before an email goes out.",
          'Workflows can start on a new email and answer it. The "Answer new email" template saves each reply as a draft for you to check.',
          'Agents on a joined server can use your own computer. Turn on "Share this computer with agents" in settings.',
          'Turn on "Check in on its own" in an agent\'s settings. The agent looks four times a day for what needs you, and writes only when it finds something.',
          "In a voice conversation, your recording can be sent directly to a model that hears audio.",
        ],
      },
      {
        type: "changed",
        items: [
          "Agents keep background work in their own threads. The answer of a thread shows in the main chat at once.",
          "A chat and each thread tab keep your reading place when you switch away and come back.",
          "An agent can use Computer Use in a task thread and in a branch, as it does in its own chat.",
        ],
      },
      {
        type: "fixed",
        items: [
          "Computer Use leaves your windows where they are, and the agent cursor moves more naturally.",
          "A reply streams smoothly in a long chat in the web client.",
          "On Windows, the app no longer freezes when you have many Gemini accounts.",
        ],
      },
    ],
  },
];

export async function loadWhatsNewReleases(
  signal?: AbortSignal,
): Promise<readonly WhatsNewRelease[]> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException("Aborted", "AbortError"));
  }
  return WHATS_NEW_RELEASES;
}
