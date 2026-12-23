import { Notice, setIcon } from "obsidian";
import { authenticateServer, parseServerCredentialsInput, type SavedServer } from "./account.ts";
import { CHAT_ICON } from "./controls.ts";
import { t } from "./text.ts";

function showNotice(message: string): Notice {
  return new Notice(message);
}

export interface SignInOptions {
  readonly defaultServerUrl?: string;
  readonly onCancel?: () => void;
}

export function showSignIn(
  root: HTMLElement,
  signedIn: (server: SavedServer) => void,
  options?: SignInOptions,
): void {
  const form = root.createEl("form", { cls: "openbot-sign-in" });
  setIcon(form.createDiv({ cls: "openbot-mark" }), CHAT_ICON);
  form.createEl("strong", { text: t("account.login.signInTitle") });
  form.createDiv({ cls: "openbot-muted", text: t("extension.obsidian.serverNameHint") });

  const address = form.createEl("input", {
    attr: {
      type: "url",
      spellcheck: "false",
      placeholder: t("extension.obsidian.serverUrlPlaceholder"),
      "aria-label": t("extension.obsidian.serverUrl"),
    },
  });
  address.value = options?.defaultServerUrl ?? "";

  const token = form.createEl("input", {
    attr: {
      type: "password",
      autocomplete: "off",
      spellcheck: "false",
      placeholder: t("extension.obsidian.tokenPlaceholder"),
      "aria-label": t("extension.obsidian.token"),
    },
  });

  const details = form.createEl("details");
  details.createEl("summary", { text: t("extension.obsidian.serverName") });
  const label = details.createEl("input", {
    attr: {
      type: "text",
      placeholder: t("app.page.serverFallback"),
      "aria-label": t("extension.obsidian.serverName"),
    },
  });

  const submit = form.createEl("button", {
    cls: "mod-cta",
    text: t("extension.obsidian.connect"),
    attr: { type: "submit" },
  });

  if (options?.onCancel) {
    const cancel = form.createEl("button", {
      text: t("common.back"),
      attr: { type: "button" },
    });
    cancel.onclick = options.onCancel;
  }

  form.noValidate = true;
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    const parsed = parseServerCredentialsInput(address.value, token.value);
    if (!parsed) {
      address.focus();
      showNotice(t("extension.obsidian.invalidServerUrl"));
      return;
    }
    if (!parsed.token) {
      token.focus();
      showNotice(t("extension.obsidian.tokenRequired"));
      return;
    }

    submit.disabled = true;
    address.disabled = true;
    token.disabled = true;
    label.disabled = true;
    submit.setText(t("extension.obsidian.connecting"));

    try {
      const server = await authenticateServer(
        parsed.serverUrl,
        parsed.token,
        label.value.trim() || parsed.label,
      );
      if (!form.parentElement) return;
      if (!server) {
        showNotice(t("extension.obsidian.authFailed"));
        return;
      }
      signedIn(server);
    } catch {
      if (form.parentElement) showNotice(t("account.login.unavailableDescription"));
    } finally {
      submit.disabled = false;
      address.disabled = false;
      token.disabled = false;
      label.disabled = false;
      submit.setText(t("extension.obsidian.connect"));
    }
  };
}
