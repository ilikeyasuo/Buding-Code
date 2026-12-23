// oxlint-disable effecttsgo/global-timers -- Playwright CDP probes run outside the Effect runtime with bounded timeouts.
import type { CDPSession, Frame, Page } from "playwright-core";

export const USER_EDITS_WORLD = 1_020;
export const USER_EDITS_WORLD_NAME = "t3-openbot-user-edits";
export const UNSENT_TEXT_CHECK_MS = 2_000;

const HELD_TEXT_FUNCTION = `(element) => {
  const role = element.getAttribute("role") ?? "";
  if (role === "searchbox" || role === "combobox" || element.closest("[role=search], search")) return false;
  const text = element.isContentEditable
    ? element.textContent
    : element.localName === "textarea" || (element.localName === "input" && /^(?:text|email|url|tel|number)$/.test(element.type))
      ? element.value
      : "";
  return typeof text === "string" && text.replace(/[\\s\\u200b\\ufeff]/g, "") !== "";
}`;

export const WATCH_EDITS_SCRIPT = `(() => {
  if (globalThis.openbotUserEdits) return;
  const edited = new Set();
  globalThis.openbotUserEdits = edited;
  addEventListener("input", (event) => {
    if (event.isTrusted) edited.add(event.composedPath()[0]);
  }, true);
  addEventListener("keydown", (event) => {
    const target = event.composedPath()[0];
    if (event.isTrusted && event.key === "Enter" && target?.localName === "input") edited.delete(target);
  }, true);
  addEventListener("submit", (event) => {
    for (const element of edited) if (event.target.contains(element)) edited.delete(element);
  }, true);
})()`;

export const EDITED_TEXT_SCRIPT = `(() => {
  const heldText = ${HELD_TEXT_FUNCTION};
  const edited = globalThis.openbotUserEdits;
  if (!edited) return false;
  for (const element of edited) {
    if (!element.isConnected) {
      edited.delete(element);
      continue;
    }
    if (heldText(element)) return true;
  }
  return false;
})()`;

export const FRAME_TEXT_SCRIPT = `(() => {
  const heldText = ${HELD_TEXT_FUNCTION};
  for (const element of document.querySelectorAll("input, textarea")) {
    if (element.value !== element.defaultValue && heldText(element)) return true;
  }
  return document.body !== null && (document.designMode === "on" || document.body.isContentEditable) && heldText(document.body);
})()`;

export type UnsentTextCdpSession = Pick<CDPSession, "send">;

export interface UnsentTextFrame {
  readonly isDetached?: () => boolean;
  readonly evaluate: (expression: string) => Promise<unknown>;
}

export interface UnsentTextPage {
  readonly isClosed: () => boolean;
  readonly mainFrame: () => unknown;
  readonly frames: () => ReadonlyArray<UnsentTextFrame | Frame>;
}

async function evaluateInMainIsolatedWorld(
  cdp: UnsentTextCdpSession,
  expression: string,
): Promise<unknown> {
  const { frameTree } = await cdp.send("Page.getFrameTree");
  const { executionContextId } = await cdp.send("Page.createIsolatedWorld", {
    frameId: frameTree.frame.id,
    worldName: USER_EDITS_WORLD_NAME,
  });
  const { result } = await cdp.send("Runtime.evaluate", {
    contextId: executionContextId,
    expression,
    returnByValue: true,
  });
  return result?.value;
}

export async function installUserEditsWatcher(cdp: UnsentTextCdpSession): Promise<void> {
  await cdp
    .send("Page.addScriptToEvaluateOnNewDocument", {
      source: WATCH_EDITS_SCRIPT,
      worldName: USER_EDITS_WORLD_NAME,
      runImmediately: true,
    })
    .catch(() => undefined);
}

export async function watchUserEdits(target: {
  readonly cdp: UnsentTextCdpSession;
  readonly page?: Pick<Page, "isClosed"> | undefined;
}): Promise<void> {
  if (target.page?.isClosed()) return;
  await evaluateInMainIsolatedWorld(target.cdp, WATCH_EDITS_SCRIPT).catch(() => undefined);
}

export async function pageHoldsUnsentText(target: {
  readonly cdp: UnsentTextCdpSession;
  readonly page: UnsentTextPage;
  readonly timeoutMs?: number | undefined;
}): Promise<boolean | undefined> {
  if (target.page.isClosed()) return false;
  const mainFrame = target.page.mainFrame();
  const check = async (): Promise<boolean> => {
    const answers = await Promise.all([
      evaluateInMainIsolatedWorld(target.cdp, EDITED_TEXT_SCRIPT).then(
        (held) => held === true,
        () => false,
      ),
      ...target.page.frames().map((frame) => {
        if (frame === mainFrame) return false;
        if ("isDetached" in frame && typeof frame.isDetached === "function" && frame.isDetached()) {
          return false;
        }
        return Promise.resolve()
          .then(() => (frame as UnsentTextFrame).evaluate(FRAME_TEXT_SCRIPT))
          .then(
            (held) => held === true,
            () => false,
          );
      }),
    ]);
    return answers.includes(true);
  };

  const timeoutMs = target.timeoutMs;
  if (timeoutMs === undefined) {
    return check().catch(() => false);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    check().catch(() => false),
    new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), timeoutMs);
      timer.unref?.();
    }),
  ]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}
