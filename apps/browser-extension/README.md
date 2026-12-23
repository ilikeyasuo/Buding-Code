# Buding-Code Chrome Browser Extension

Manifest V3 Chrome / Chromium extension ported from OpenBot's browser extension and wired directly to Buding-Code's authenticated `/api/openbot/client-browser/*`, `/api/openbot/browser-extension/x-rules`, and `/ws` RPC endpoints.

It provides:

- **Side Panel & Popout Window (`sidepanel.html` + `panel-window.ts`)**: Clicking the toolbar icon opens Chrome's side panel directly (or a standalone popout window on non-normal windows / via the popout button). Browse pinned items, OpenBot channels, and agents, switch across multiple saved servers, send/stream messages, approve browser requests, and customize language (18 locales) and icon animations.
- **X (Twitter) Integration (`x-content.js` + `x-content.css`)**: Mention `@openbot_` in any reply box on `x.com` / `twitter.com` to arm the reply button, capture thread context, queue offline replies with automatic retry in the outbox, and route them to your OpenBot X Desk agent.
- **Chrome Browser Bridge (`background.js`)**: Scoped MV3 permissions (`host_permissions` limited to Buding-Code/loopback + `x.com`/`twitter.com`, with `optional_host_permissions` requested per custom server origin at runtime) letting OpenBot agents inspect and interact with shared Chrome tabs with per-site approval prompts, sensitive field guards, and a "Take over" control overlay.

## Build

From the repository root:

```bash
vp run --filter @t3tools/browser-extension build
```

Or inside `apps/browser-extension`:

```bash
vp build
```

This outputs the unpacked MV3 bundle into `apps/browser-extension/dist/` (including `manifest.json`, `background.js`, `sidepanel.html`, `offscreen.html`, `microphone.html`, assets, and icons).

For live rebuilds during development:

```bash
vp run --filter @t3tools/browser-extension dev
```

## Load Unpacked in Chrome / Chromium

1. Build the extension (`apps/browser-extension/dist/`).
2. Open `chrome://extensions` (or `brave://extensions`, `edge://extensions`).
3. Enable **Developer mode** (top-right toggle).
4. Click **Load unpacked** and select `apps/browser-extension/dist`.
5. Pin **Buding-Code Browser Bridge** to your toolbar and click its icon.

## Connect to Buding-Code

1. **Server URL**: Enter your Buding-Code server origin (for example `http://localhost:3773` or your remote Tailscale/T3 Connect URL).
2. **Auth Token**: Use either:
   - A dedicated per-extension connection token (`obcb_...`) minted from an authenticated Buding-Code session:
     ```bash
     curl -X POST http://localhost:3773/api/openbot/client-browser/token \
       -H "Authorization: Bearer <your-buding-code-session-token>" \
       -H "Content-Type: application/json" \
       -d '{"label":"My Chrome"}'
     ```
   - Or a write-scoped Buding-Code Bearer session token directly.
3. Click **Save & Connect**. The badge switches to `ON` and your active `http`/`https` tabs appear in the popup and become available to agents via `client_browser_list_tabs`.

## Supported Agent Commands

- `list_tabs` — list shared `http`/`https` tabs
- `open` / `open_tab` — open a URL in a new tab in the `OpenBot` tab group
- `navigate` — go to URL, `back`, `forward`, or `reload`
- `close_tab` — close a shared tab
- `snapshot` — interactive DOM element inventory (`[e1]`, `[e2]`, ...), iframe inspection, and page text
- `screenshot` — adaptive JPEG screenshot of the visible viewport (overlay hidden during capture)
- `click` — click by element `ref`, `css` selector, `text`, or `(x, y)` coordinates (piercing shadow DOM)
- `type` — type text into an input/textarea/contenteditable field with optional `submit` (Enter)
- `press` / `press_key` — dispatch keystrokes and modifier shortcuts (`Ctrl`, `Cmd`, `Alt`, `Shift`)
- `scroll` — wheel scroll by `deltaX` / `deltaY` and wait for scroll settle
- `wait_for` — wait for text on the page or for a fixed delay (`ms`)
- `evaluate` — evaluate JavaScript in the tab via `chrome.debugger` `Runtime.evaluate`

## Safety & Controls

- Every `/api/openbot/client-browser/*` endpoint requires authentication (`Authorization: Bearer <token>` or authenticated Buding-Code session with write scope).
- First access to each origin prompts in the side panel (**Allow once**, **Always allow**, or **Deny**).
- Password fields, payment/card inputs, OAuth grant URLs, and downloads always require explicit approval.
- Clicking **Take over** on the page overlay (or clicking anywhere on the page while an agent is acting) pauses agent input until you click **Done**.
- Click **Pause** or **Disconnect** in Settings at any time to immediately detach `chrome.debugger` and stop sharing tabs.
