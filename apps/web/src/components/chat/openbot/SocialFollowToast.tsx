import * as Schema from "effect/Schema";
import { Option } from "effect";
import { T, Var, useGT } from "gt-react";
import { HeartIcon, Share2Icon, XIcon } from "lucide-react";
import { useId, useState } from "react";

import { readOpenBotDesktopBridge } from "../../../openbotDesktopBridge";
import { Button } from "../../ui/button";
import { toastManager } from "../../ui/toast";

export const SOCIAL_NETWORK_IDS = [
  "x",
  "threads",
  "linkedin",
  "reddit",
  "instagram",
  "tiktok",
  "facebook",
] as const;

export type SocialNetworkId = (typeof SOCIAL_NETWORK_IDS)[number];

export interface SocialNetwork {
  readonly id: SocialNetworkId;
  readonly name: string;
  readonly handle: string;
  readonly kind: "profile" | "community";
  readonly compose: "text" | "link" | "copy";
}

export const SOCIAL_NETWORKS: Record<SocialNetworkId, SocialNetwork> = {
  x: { id: "x", name: "X", handle: "@OpenBot_", kind: "profile", compose: "text" },
  threads: {
    id: "threads",
    name: "Threads",
    handle: "@openbot.run",
    kind: "profile",
    compose: "text",
  },
  linkedin: {
    id: "linkedin",
    name: "LinkedIn",
    handle: "OpenBot",
    kind: "profile",
    compose: "link",
  },
  reddit: {
    id: "reddit",
    name: "Reddit",
    handle: "r/OpenBot_",
    kind: "community",
    compose: "text",
  },
  instagram: {
    id: "instagram",
    name: "Instagram",
    handle: "@openbot.run",
    kind: "profile",
    compose: "copy",
  },
  tiktok: {
    id: "tiktok",
    name: "TikTok",
    handle: "@openbot.run",
    kind: "profile",
    compose: "copy",
  },
  facebook: {
    id: "facebook",
    name: "Facebook",
    handle: "OpenBot",
    kind: "profile",
    compose: "link",
  },
};

const OPENBOT_SITE = "https://openbot.run";

const NETWORK_PROFILE_URLS: Record<SocialNetworkId, string> = {
  x: "https://x.com/OpenBot_",
  threads: "https://www.threads.com/@openbot.run",
  linkedin: "https://www.linkedin.com/company/openbot-si/",
  reddit: "https://www.reddit.com/r/OpenBot_/",
  instagram: "https://www.instagram.com/openbot.run/",
  tiktok: "https://www.tiktok.com/@openbot.run",
  facebook: "https://www.facebook.com/profile.php?id=61595425259628",
};

const MARK_PATHS: Record<SocialNetworkId, string> = {
  x: "M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z",
  threads:
    "M12.186 24h-.007c-3.581-.024-6.334-1.205-8.184-3.509C2.35 18.44 1.5 15.586 1.472 12.01v-.017c.03-3.579.879-6.43 2.525-8.482C5.845 1.205 8.6.024 12.18 0h.014c2.746.02 5.043.725 6.826 2.098 1.677 1.29 2.858 3.13 3.509 5.467l-2.04.569c-1.104-3.96-3.898-5.984-8.304-6.015-2.91.022-5.11.936-6.54 2.717C4.307 6.504 3.616 8.914 3.589 12c.027 3.086.718 5.496 2.057 7.164 1.43 1.783 3.631 2.698 6.54 2.717 2.623-.02 4.358-.631 5.8-2.045 1.647-1.613 1.618-3.593 1.09-4.798-.31-.71-.873-1.3-1.634-1.75-.192 1.352-.622 2.446-1.284 3.272-.886 1.102-2.14 1.704-3.73 1.79-1.202.065-2.361-.218-3.259-.801-1.063-.689-1.685-1.74-1.752-2.964-.065-1.19.408-2.285 1.33-3.082.88-.76 2.119-1.207 3.583-1.291a13.853 13.853 0 0 1 3.02.142c-.126-.742-.375-1.332-.75-1.757-.513-.586-1.308-.883-2.359-.89h-.029c-.844 0-1.992.232-2.721 1.32L7.734 7.847c.98-1.454 2.568-2.256 4.478-2.256h.044c3.194.02 5.097 1.975 5.287 5.388.108.046.216.094.321.142 1.49.7 2.58 1.761 3.154 3.07.797 1.82.871 4.79-1.548 7.158-1.85 1.81-4.094 2.628-7.277 2.65Zm1.003-11.69c-.242 0-.487.007-.739.021-1.836.103-2.98.946-2.916 2.143.067 1.256 1.452 1.839 2.784 1.767 1.224-.065 2.818-.543 3.086-3.71a10.5 10.5 0 0 0-2.215-.221z",
  instagram:
    "M7.0301.084c-1.2768.0602-2.1487.264-2.911.5634-.7888.3075-1.4575.72-2.1228 1.3877-.6652.6677-1.075 1.3368-1.3802 2.127-.2954.7638-.4956 1.6365-.552 2.914-.0564 1.2775-.0689 1.6882-.0626 4.947.0062 3.2586.0206 3.6671.0825 4.9473.061 1.2765.264 2.1482.5635 2.9107.308.7889.72 1.4573 1.388 2.1228.6679.6655 1.3365 1.0743 2.1285 1.38.7632.295 1.6361.4961 2.9134.552 1.2773.056 1.6884.069 4.9462.0627 3.2578-.0062 3.668-.0207 4.9478-.0814 1.28-.0607 2.147-.2652 2.9098-.5633.7889-.3086 1.4578-.72 2.1228-1.3881.665-.6682 1.0745-1.3378 1.3795-2.1284.2957-.7632.4966-1.636.552-2.9124.056-1.2809.0692-1.6898.063-4.948-.0063-3.2583-.021-3.6668-.0817-4.9465-.0607-1.2797-.264-2.1487-.5633-2.9117-.3084-.7889-.72-1.4568-1.3876-2.1228C21.2982 1.33 20.628.9208 19.8378.6165 19.074.321 18.2017.1197 16.9244.0645 15.6471.0093 15.236-.005 11.977.0014 8.718.0076 8.31.0215 7.0301.0839m.1402 21.6932c-1.17-.0509-1.8053-.2453-2.2287-.408-.5606-.216-.96-.4771-1.3819-.895-.422-.4178-.6811-.8186-.9-1.378-.1644-.4234-.3624-1.058-.4171-2.228-.0595-1.2645-.072-1.6442-.079-4.848-.007-3.2037.0053-3.583.0607-4.848.05-1.169.2456-1.805.408-2.2282.216-.5613.4762-.96.895-1.3816.4188-.4217.8184-.6814 1.3783-.9003.423-.1651 1.0575-.3614 2.227-.4171 1.2655-.06 1.6447-.072 4.848-.079 3.2033-.007 3.5835.005 4.8495.0608 1.169.0508 1.8053.2445 2.228.408.5608.216.96.4754 1.3816.895.4217.4194.6816.8176.9005 1.3787.1653.4217.3617 1.056.4169 2.2263.0602 1.2655.0739 1.645.0796 4.848.0058 3.203-.0055 3.5834-.061 4.848-.051 1.17-.245 1.8055-.408 2.2294-.216.5604-.4763.96-.8954 1.3814-.419.4215-.8181.6811-1.3783.9-.4224.1649-1.0577.3617-2.2262.4174-1.2656.0595-1.6448.072-4.8493.079-3.2045.007-3.5825-.006-4.848-.0608M16.953 5.5864A1.44 1.44 0 1 0 18.39 4.144a1.44 1.44 0 0 0-1.437 1.4424M5.8385 12.012c.0067 3.4032 2.7706 6.1557 6.173 6.1493 3.4026-.0065 6.157-2.7701 6.1506-6.1733-.0065-3.4032-2.771-6.1565-6.174-6.1498-3.403.0067-6.156 2.771-6.1496 6.1738M8 12.0077a4 4 0 1 1 4.008 3.9921A3.9996 3.9996 0 0 1 8 12.0077",
  tiktok:
    "M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-.93-.01 2.92.01 5.84-.02 8.75-.08 1.4-.54 2.79-1.35 3.94-1.31 1.92-3.58 3.17-5.91 3.21-1.43.08-2.86-.31-4.08-1.03-2.02-1.19-3.44-3.37-3.65-5.71-.02-.5-.03-1-.01-1.49.18-1.9 1.12-3.72 2.58-4.96 1.66-1.44 3.98-2.13 6.15-1.72.02 1.48-.04 2.96-.04 4.44-.99-.32-2.15-.23-3.02.37-.63.41-1.11 1.04-1.36 1.75-.21.51-.15 1.07-.14 1.61.24 1.64 1.82 3.02 3.5 2.87 1.12-.01 2.19-.66 2.77-1.61.19-.33.4-.67.41-1.06.1-1.79.06-3.57.07-5.36.01-4.03-.01-8.05.02-12.07z",
  facebook:
    "M9.101 23.691v-7.98H6.627v-3.667h2.474v-1.58c0-4.085 1.848-5.978 5.858-5.978.401 0 .955.042 1.468.103a8.68 8.68 0 0 1 1.141.195v3.325a8.623 8.623 0 0 0-.653-.036 26.805 26.805 0 0 0-.733-.009c-.707 0-1.259.096-1.675.309a1.686 1.686 0 0 0-.679.622c-.258.42-.374.995-.374 1.752v1.297h3.919l-.386 2.103-.287 1.564h-3.246v8.245C19.396 23.238 24 18.179 24 12.044c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.628 3.874 10.35 9.101 11.647Z",
  linkedin:
    "M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433c-1.144 0-2.063-.926-2.063-2.065 0-1.138.92-2.063 2.063-2.063 1.14 0 2.064.925 2.064 2.063 0 1.139-.925 2.065-2.064 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z",
  reddit:
    "M12 0C5.373 0 0 5.373 0 12c0 3.314 1.343 6.314 3.515 8.485l-2.286 2.286C.775 23.225 1.097 24 1.738 24H12c6.627 0 12-5.373 12-12S18.627 0 12 0Zm4.388 3.199c1.104 0 1.999.895 1.999 1.999 0 1.105-.895 2-1.999 2-.946 0-1.739-.657-1.947-1.539v.002c-1.147.162-2.032 1.15-2.032 2.341v.007c1.776.067 3.4.567 4.686 1.363.473-.363 1.064-.58 1.707-.58 1.547 0 2.802 1.254 2.802 2.802 0 1.117-.655 2.081-1.601 2.531-.088 3.256-3.637 5.876-7.997 5.876-4.361 0-7.905-2.617-7.998-5.87-.954-.447-1.614-1.415-1.614-2.538 0-1.548 1.255-2.802 2.803-2.802.645 0 1.239.218 1.712.585 1.275-.79 2.881-1.291 4.64-1.365v-.01c0-1.663 1.263-3.034 2.88-3.207.188-.911.993-1.595 1.959-1.595Zm-8.085 8.376c-.784 0-1.459.78-1.506 1.797-.047 1.016.64 1.429 1.426 1.429.786 0 1.371-.369 1.418-1.385.047-1.017-.553-1.841-1.338-1.841Zm7.406 0c-.786 0-1.385.824-1.338 1.841.047 1.017.634 1.385 1.418 1.385.785 0 1.473-.413 1.426-1.429-.046-1.017-.721-1.797-1.506-1.797Zm-3.703 4.013c-.974 0-1.907.048-2.77.135-.147.015-.241.168-.183.305.483 1.154 1.622 1.964 2.953 1.964 1.33 0 2.47-.81 2.953-1.964.057-.137-.037-.29-.184-.305-.863-.087-1.795-.135-2.769-.135Z",
};

export function SocialNetworkMark({
  network,
  className,
}: {
  readonly network: SocialNetworkId;
  readonly className?: string;
}) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
      <path d={MARK_PATHS[network]} />
    </svg>
  );
}

export type SocialFollowStep =
  | { readonly kind: "ask" }
  | {
      readonly kind: "posted";
      readonly network: SocialNetwork;
      readonly result: "text" | "link" | "copied" | "opened";
    }
  | { readonly kind: "followed"; readonly network: SocialNetwork };

export interface SocialFollowToastProps {
  readonly step: SocialFollowStep;
  readonly onPost: (network: SocialNetwork) => void;
  readonly onFollow: (network: SocialNetwork) => void;
  readonly onClose: () => void;
}

export function SocialFollowToast({ step, onPost, onFollow, onClose }: SocialFollowToastProps) {
  const gt = useGT();
  const titleId = useId();

  const postLabel = (network: SocialNetwork) => {
    if (network.compose === "copy") {
      return gt`Copy a post and open ${{ name: network.name }}`;
    }
    if (network.kind === "community") {
      return gt`Post in ${{ name: network.handle }}`;
    }
    return gt`Post on ${{ name: network.name }}`;
  };

  const postedLabel = (network: SocialNetwork, result: "text" | "link" | "copied" | "opened") => {
    if (result === "copied") {
      return gt`We copied a post for you. Paste it in ${{ name: network.name }}.`;
    }
    if (result === "link") {
      return gt`${{ name: network.name }} is open with the OpenBot link.`;
    }
    if (result === "text") {
      return gt`${{ name: network.name }} is open with a first post. Make it yours.`;
    }
    return gt`${{ name: network.name }} is open. Write a few words about OpenBot.`;
  };

  const followLabel = (network: SocialNetwork) => {
    if (network.kind === "community") {
      return gt`Join ${{ handle: network.handle }}`;
    }
    if (network.handle.startsWith("@")) {
      return gt`Follow ${{ handle: network.handle }}`;
    }
    return gt`Follow OpenBot on ${{ name: network.name }}`;
  };

  const networkList = (
    <ul aria-label={gt`Post about OpenBot on`} className="flex flex-wrap items-center gap-1 pt-1">
      {SOCIAL_NETWORK_IDS.map((id) => {
        const network = SOCIAL_NETWORKS[id];
        return (
          <li key={id}>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={postLabel(network)}
              onClick={() => onPost(network)}
            >
              <SocialNetworkMark network={id} className="size-3.5" />
            </Button>
          </li>
        );
      })}
    </ul>
  );

  return (
    <section
      aria-labelledby={titleId}
      className="flex w-full items-start gap-2.5 text-sm text-foreground"
    >
      <span
        aria-hidden
        className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/12 text-primary"
      >
        {step.kind === "ask" ? <Share2Icon className="size-4" /> : <HeartIcon className="size-4" />}
      </span>

      <div className="min-w-0 flex-1 space-y-1.5">
        {step.kind === "posted" ? (
          <>
            <div className="space-y-0.5">
              <strong id={titleId} className="block text-xs font-semibold text-foreground">
                <T>Thank you!</T>
              </strong>
              <p role="status" className="text-xs text-muted-foreground">
                {postedLabel(step.network, step.result)}
              </p>
            </div>
            <div>
              <Button type="button" size="sm" onClick={() => onFollow(step.network)}>
                <SocialNetworkMark network={step.network.id} className="size-3.5" />
                {followLabel(step.network)}
              </Button>
            </div>
            {networkList}
          </>
        ) : step.kind === "followed" ? (
          <div className="space-y-0.5">
            <strong id={titleId} className="block text-xs font-semibold text-foreground">
              <T>
                See you on <Var>{step.network.name}</Var>!
              </T>
            </strong>
            <p role="status" className="text-xs text-muted-foreground">
              <T>You get our news there first.</T>
            </p>
          </div>
        ) : (
          <>
            <div className="space-y-0.5">
              <strong id={titleId} className="block text-xs font-semibold text-foreground">
                <T>Enjoying OpenBot?</T>
              </strong>
              <p className="text-xs text-muted-foreground">
                <T>Tell a friend in one post. It helps us more than any ad.</T>
              </p>
            </div>
            {networkList}
          </>
        )}
      </div>

      <Button type="button" size="icon-xs" variant="ghost" aria-label={gt`Close`} onClick={onClose}>
        <XIcon className="size-3.5" aria-hidden />
      </Button>
    </section>
  );
}

const STORAGE_KEY = "openbot:social-follow-prompt";
const DAY_MS = 24 * 60 * 60 * 1000;
const FIRST_SHOW_DAYS = 2;
const FIRST_SHOW_MESSAGES = 10;
const RETRY_DAYS = [7, 30] as const;
const MAX_SHOWS = RETRY_DAYS.length + 1;
const FOLLOWED_CLOSE_MS = 4_000;

const SocialFollowStateSchema = Schema.Struct({
  shows: Schema.Finite,
  lastShownAt: Schema.NullOr(Schema.Finite),
  done: Schema.Boolean,
  localFirstSentAt: Schema.NullOr(Schema.Finite),
  localSent: Schema.Finite,
});

type SocialFollowState = typeof SocialFollowStateSchema.Type;

const decodeSocialFollowState = Schema.decodeUnknownOption(
  Schema.fromJsonString(SocialFollowStateSchema),
);

const EMPTY_STATE: SocialFollowState = {
  shows: 0,
  lastShownAt: null,
  done: false,
  localFirstSentAt: null,
  localSent: 0,
};

function readState(): SocialFollowState {
  if (typeof window === "undefined") return EMPTY_STATE;
  try {
    const saved = window.localStorage.getItem(STORAGE_KEY);
    return saved === null
      ? EMPTY_STATE
      : Option.getOrElse(decodeSocialFollowState(saved), () => EMPTY_STATE);
  } catch {
    return EMPTY_STATE;
  }
}

function writeState(state: SocialFollowState): boolean {
  if (typeof window === "undefined") return false;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

function updateState(
  change: (state: SocialFollowState) => SocialFollowState,
): SocialFollowState | null {
  const next = change(readState());
  return writeState(next) ? next : null;
}

function retryDue(state: SocialFollowState, now: number): boolean {
  if (state.done || state.shows >= MAX_SHOWS) return false;
  if (state.shows === 0) return true;
  const days = RETRY_DAYS[state.shows - 1];
  return (
    days !== undefined && state.lastShownAt !== null && now - state.lastShownAt >= days * DAY_MS
  );
}

export interface SentMessageStats {
  readonly firstSentAt: string | null;
  readonly sentCount: number;
}

function usedEnough(
  state: SocialFollowState,
  stats: SentMessageStats | null,
  now: number,
): boolean {
  const databaseFirst = stats?.firstSentAt ? Date.parse(stats.firstSentAt) : Number.NaN;
  const firsts = [
    state.localFirstSentAt,
    Number.isFinite(databaseFirst) ? databaseFirst : null,
  ].filter((value): value is number => value !== null);
  if (firsts.length === 0) return false;
  const sent = Math.max(state.localSent, stats?.sentCount ?? 0);
  return now - Math.min(...firsts) >= FIRST_SHOW_DAYS * DAY_MS && sent >= FIRST_SHOW_MESSAGES;
}

function openExternalUrl(url: string): void {
  const externalLinks = readOpenBotDesktopBridge()?.externalLinks;
  if (externalLinks) {
    void externalLinks.open(url).catch(() => undefined);
    return;
  }
  if (typeof window !== "undefined" && window.desktopBridge?.openExternal) {
    void window.desktopBridge.openExternal(url).catch(() => undefined);
    return;
  }
  if (typeof window !== "undefined") {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

function buildPostUrl(network: SocialNetwork, draftPost: string, redditTitle: string): string {
  const encodedDraft = encodeURIComponent(draftPost);
  const encodedSite = encodeURIComponent(OPENBOT_SITE);
  switch (network.id) {
    case "x":
      return `https://x.com/intent/post?text=${encodedDraft}`;
    case "threads":
      return `https://www.threads.com/intent/post?text=${encodedDraft}`;
    case "linkedin":
      return `https://www.linkedin.com/sharing/share-offsite/?url=${encodedSite}`;
    case "reddit":
      return `https://www.reddit.com/r/OpenBot_/submit?type=TEXT&title=${encodeURIComponent(redditTitle)}&text=${encodedDraft}`;
    case "facebook":
      return `https://www.facebook.com/sharer/sharer.php?u=${encodedSite}`;
    case "instagram":
      return "https://www.instagram.com/";
    case "tiktok":
      return "https://www.tiktok.com/upload";
  }
}

function closeAfterSeen(close: () => void): void {
  if (typeof document === "undefined") {
    setTimeout(close, FOLLOWED_CLOSE_MS);
    return;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const done = () => {
    document.removeEventListener("visibilitychange", restart);
    close();
  };
  function restart() {
    if (timer !== undefined) clearTimeout(timer);
    timer =
      document.visibilityState === "visible" ? setTimeout(done, FOLLOWED_CLOSE_MS) : undefined;
  }
  document.addEventListener("visibilitychange", restart);
  restart();
}

function SocialFollowToastHost({
  onClose,
  onDone,
}: {
  readonly onClose: () => void;
  readonly onDone: () => void;
}) {
  const gt = useGT();
  const [step, setStep] = useState<SocialFollowStep>({ kind: "ask" });
  const [posted] = useState(() => new Set<SocialNetworkId>());
  const [copying, setCopying] = useState(false);
  const [following, setFollowing] = useState(false);

  const draftPost = gt`My AI agents now work on my own computer with OpenBot. My chats and files stay with me. Try it: ${{ site: "openbot.run" }}`;
  const redditTitle = gt`How I use OpenBot`;

  const handlePost = async (network: SocialNetwork) => {
    if (copying || posted.has(network.id)) return;
    posted.add(network.id);
    onDone();
    let result: "text" | "link" | "copied" | "opened" =
      network.compose === "copy" ? "opened" : network.compose;
    if (network.compose === "copy") {
      setCopying(true);
      try {
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(draftPost);
          result = "copied";
        }
      } catch {
        result = "opened";
      }
      setCopying(false);
    }
    setStep({ kind: "posted", network, result });
    openExternalUrl(buildPostUrl(network, draftPost, redditTitle));
  };

  const handleFollow = (network: SocialNetwork) => {
    if (following) return;
    setFollowing(true);
    onDone();
    setStep({ kind: "followed", network });
    openExternalUrl(NETWORK_PROFILE_URLS[network.id]);
    closeAfterSeen(onClose);
  };

  return (
    <SocialFollowToast
      step={step}
      onPost={(network) => void handlePost(network)}
      onFollow={handleFollow}
      onClose={onClose}
    />
  );
}

let sentThisSession = false;
let activeToastId: ReturnType<typeof toastManager.add> | null = null;

export function noteSocialFollowMessageSent(now = Date.now()): void {
  const state = updateState((saved) => ({
    ...saved,
    localFirstSentAt: saved.localFirstSentAt ?? now,
    localSent: saved.localSent + 1,
  }));
  if (state) sentThisSession = true;
}

export function showSocialFollowToast(now = Date.now()): void {
  if (activeToastId !== null) return;
  const saved = updateState((state) => ({
    ...state,
    shows: state.shows + 1,
    lastShownAt: now,
  }));
  if (!saved) return;

  const finish = () => {
    updateState((state) => ({ ...state, done: true }));
  };

  const close = () => {
    if (activeToastId === null) return;
    const id = activeToastId;
    activeToastId = null;
    toastManager.close(id);
  };

  activeToastId = toastManager.add({
    timeout: 0,
    description: <SocialFollowToastHost onClose={close} onDone={finish} />,
    data: {
      hideCopyButton: true,
      fullDescription: true,
      onClose: () => {
        activeToastId = null;
      },
    },
  });
}

export function noteSocialFollowReplyCompleted(
  stats: SentMessageStats | null = null,
  now = Date.now(),
): boolean {
  if (!sentThisSession) return false;
  const state = readState();
  if (!retryDue(state, now)) return false;
  if (state.shows > 0 || usedEnough(state, stats, now)) {
    showSocialFollowToast(now);
    return true;
  }
  return false;
}

export function shouldShowSocialFollowPrompt(
  stats: SentMessageStats | null = null,
  now = Date.now(),
): boolean {
  const state = readState();
  if (!retryDue(state, now)) return false;
  return state.shows > 0 || usedEnough(state, stats, now);
}
