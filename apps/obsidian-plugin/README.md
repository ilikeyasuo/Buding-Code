# OpenBot for Obsidian

Chat with your OpenBot agents in the right sidebar of your vault. You can send a question
by itself or include text from the current Markdown note. You do not need Obsidian Sync,
a vault API plugin, or a copy of the vault on the server.

## Requirements

- Obsidian 1.11.4 or later (desktop or mobile).
- A Buding-Code server with OpenBot agents you can access (local network, Tailscale, or
  remote HTTPS URL).
- A Buding-Code session Bearer token, pairing code, or pairing URL.

## Install from a build

1. Build the plugin (see [Build](#build)).
2. Extract `apps/obsidian-plugin/dist/openbot.zip` (or copy `apps/obsidian-plugin/dist/openbot/`)
   into `.obsidian/plugins/` in your vault. If you changed the vault configuration folder,
   use that folder in place of `.obsidian`.
3. Check that `main.js`, `manifest.json`, and `styles.css` are directly inside
   `.obsidian/plugins/openbot/`.
4. Restart Obsidian. In **Settings → Community plugins**, enable community plugins and
   turn on **OpenBot**.

For a manual update, disable OpenBot, replace the three files, and enable it again.

## Connect

1. Select the chat icon in the ribbon or run **OpenBot: Open chat** from the command palette.
2. Enter your Buding-Code **Server URL** (for example `http://localhost:3773` or your remote
   HTTPS URL) and an **Access token or pairing code** — or paste a full Buding-Code pairing URL
   (with `#token=...`) directly into the Server URL field.
3. Optionally expand **Server name (optional)** to set a label for this server.
4. Select **Connect**.
5. Choose an agent. The panel selects the only available agent automatically.
6. To switch between multiple servers, choose **Add server…** from the server dropdown and
   connect another Buding-Code server.

If the server is offline, start Buding-Code on the host and select **Retry** or **Refresh servers**.

## Ask about a note

- **Attach note** copies the open Markdown note, including unsaved changes in the editor.
- **Attach selection** copies only the selected text. You can also select text and run
  **OpenBot: Ask about selected text**. An empty selection clears a previous attachment.
- Open the attachment to review its contents. **Remove** clears it. If you change notes,
  the preview keeps the text you attached. Attach the new note to replace it.
- Enter a question and select **Send**. On desktop, Enter sends and Shift+Enter adds a line.
  On mobile, Enter adds a line and Ctrl/Cmd+Enter sends. If the message is too long, select
  a shorter passage.

The plugin does not modify any note. Changing agents or servers clears the draft.

## Privacy and sign-out

A message can include the file name and quoted text. The plugin masks recognized secrets
and saved session tokens, but you should still check for private information before sending.
Only **Copy message** writes a message to the clipboard. The plugin does not read the
clipboard and does not collect analytics.

Select **Sign out** before disabling or removing the plugin to remove the active server
session from Obsidian secret storage. Closing the panel keeps you signed in.

## Build

From the repository root:

```sh
vp run --filter @t3tools/obsidian-plugin build
```

Or inside `apps/obsidian-plugin`:

```sh
vp build
```

The build writes `apps/obsidian-plugin/dist/openbot.zip` and the three release files
(`main.js`, `manifest.json`, `styles.css`) in `apps/obsidian-plugin/dist/openbot/`.
The [plugin manifest](manifest.json) is the source of the plugin version.

The `adapters/` directory mirrors OpenBot's Obsidian platform adapters (`client-runtime.ts`
for window timers and `reaction-pattern.ts` for message reaction emoji matching).
