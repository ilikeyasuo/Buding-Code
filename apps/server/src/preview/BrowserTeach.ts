// oxlint-disable effecttsgo/global-timers -- CDP reads run in the preview viewer's asynchronous input queue.
import {
  PREVIEW_TEACH_MAX_DURATION_MS,
  PREVIEW_TEACH_MAX_STEPS,
  type PreviewTeachStep,
} from "@t3tools/contracts/preview";
import type { CDPSession } from "playwright-core";

function stepText(value: string, limit = 80) {
  const text = value
    .replace(/\b(?:\d[ -]?){12,18}\d\b/gu, "••••")
    .replace(/\s+/gu, " ")
    .trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

function stepPlace(url: string) {
  const parsed = URL.parse(url);
  if (!parsed?.hostname || (parsed.protocol != "https:" && parsed.protocol != "http:")) return null;
  const path = parsed.pathname
    .split("/")
    .map((segment) => {
      if (segment.length >= 32) return ":id";
      if (!/\d/u.test(segment)) return segment;
      if (/^[0-9a-f-]{8,}$/iu.test(segment)) return ":id";
      if (segment.length >= 16 && /[a-z]/iu.test(segment) && !/[-.]/u.test(segment)) return ":id";
      return segment;
    })
    .join("/");
  return { host: stepText(parsed.hostname, 120), path: stepText(path, 120) };
}

// Read only control labels in an isolated world, before the press can navigate away.
// Preserve OpenBot's name precedence for ARIA, native labels and button text.
const CONTROL_LABEL = String.raw`function () {
  let target = null;
  for (let node = this; node && !target; node = node.getRootNode().host)
    target = node.closest("a[href],button,input,select,textarea,summary,label,[role],[contenteditable]");
  if (!target) return null;
  const field = target.tagName === "LABEL" ? target.control : target;
  if (field?.type === "password" || /password|one-time-code|cc-/i.test(field?.getAttribute("autocomplete"))) return null;
  const tag = target.tagName.toLowerCase();
  const type = target.getAttribute("type")?.toLowerCase();
  const inputRoles = { checkbox: "checkbox", radio: "radio", button: "button", submit: "button", reset: "button", image: "button", range: "slider", search: "searchbox" };
  const tagRoles = { a: "link", button: "button", select: "combobox", textarea: "textbox", summary: "button", label: "label" };
  const role = target.getAttribute("role") || (tag === "input" ? inputRoles[type] ?? "textbox" : tagRoles[tag] ?? tag);
  const line = text => text?.replace(/\s+/g, " ").trim();
  const label = element => {
    if (!element || element.isContentEditable || element.matches("input,textarea,select") ||
        element.querySelector("textarea,select,[contenteditable]")) return "";
    return line(element.innerText);
  };
  const tree = target.getRootNode();
  const labelled = target.getAttribute("aria-labelledby")?.split(/\s+/).map(id => label(tree.getElementById(id))).join(" ");
  const textRoles = ["link", "button", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "checkbox", "radio", "switch", "treeitem", "label"];
  const button = tag === "input" && ["button", "submit", "reset"].includes(type);
  const name = [
    line(target.getAttribute("aria-label")), line(labelled),
    line(Array.from(target.labels ?? [], label).join(" ")), line(target.getAttribute("placeholder")),
    button && line(target.getAttribute("value")), textRoles.includes(role) && label(target),
    line(target.getAttribute("title")), line(target.getAttribute("alt"))
  ].find(Boolean) ?? "";
  return { role: role.slice(0, 160), name: name.slice(0, 160) };
}`;

async function readControl(session: CDPSession, x: number, y: number) {
  const hit = await session.send("DOM.getNodeForLocation", { x: Math.round(x), y: Math.round(y) });
  const { executionContextId } = await session.send("Page.createIsolatedWorld", {
    frameId: hit.frameId,
    worldName: "t3-preview-teach",
  });
  const { object } = await session.send("DOM.resolveNode", {
    backendNodeId: hit.backendNodeId,
    executionContextId,
  });
  const { objectId } = object;
  if (!objectId) return null;
  try {
    const { result } = await session.send("Runtime.callFunctionOn", {
      objectId,
      functionDeclaration: CONTROL_LABEL,
      returnByValue: true,
    });
    return result.value as { role: string; name: string } | null;
  } finally {
    await session.send("Runtime.releaseObject", { objectId });
  }
}

export class BrowserTeach {
  readonly steps: PreviewTeachStep[] = [];
  private readonly startedAt: number;

  constructor(now: number) {
    this.startedAt = now;
  }

  private place(url: string, now: number) {
    if (
      this.steps.length >= PREVIEW_TEACH_MAX_STEPS ||
      now - this.startedAt > PREVIEW_TEACH_MAX_DURATION_MS
    )
      return null;
    return stepPlace(url);
  }

  page(url: string, title: string, now: number) {
    const place = this.place(url, now);
    if (!place) return;
    const name = stepText(title);
    const step = { kind: "page", ...place, ...(name ? { title: name } : {}) } as const;
    const last = this.steps.at(-1);
    if (last?.kind == "page" && last.host == step.host && last.path == step.path) {
      if (name) this.steps[this.steps.length - 1] = step;
    } else this.steps.push(step);
  }

  async press(session: CDPSession, url: string, x: number, y: number, now: number) {
    const place = this.place(url, now);
    if (!place) return;
    // A detached document or a blocked renderer must never swallow the actual mouse event.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), 1_000);
    });
    let target;
    try {
      target = await Promise.race([readControl(session, x, y), timeout]);
    } catch {
      return;
    } finally {
      clearTimeout(timer);
    }
    if (!target || this.steps.length >= PREVIEW_TEACH_MAX_STEPS) return;
    const role = stepText(target.role);
    const name = stepText(target.name);
    if (role) this.steps.push({ kind: "click", ...place, role, ...(name ? { name } : {}) });
  }
}
