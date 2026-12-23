# OpenBot Mobile Update Server (Self-Hosted Expo Updates OTA)

This Cloudflare Worker serves over-the-air updates implementing the
[Expo Updates protocol v1](https://docs.expo.dev/technical-specs/expo-updates-1/) for the
`expo-updates` client in mobile binaries. It replaces EAS Update: binaries point `updates.url` in
`apps/mobile/app.json` at this server's `/manifest` endpoint.

## Routes

| Route                | Response                                                                                                                                      |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /manifest`      | `multipart/mixed` with a signed `manifest` part, a signed `directive` rollback part, or `204` when the client should keep its current bundle. |
| `GET /assets/<hash>` | Immutable bundle or asset keyed by SHA-256 base64url hash (`max-age=31536000, immutable`).                                                    |
| `GET /`              | Health banner (`200`).                                                                                                                        |

## R2 Bucket Schema (`UPDATES`)

| Key                                                    | Content                                                                                                    |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `assets/<sha256-base64url>`                            | Individual bundle or asset file.                                                                           |
| `updates/<update-id>.json`                             | Immutable manifest body and RSA-SHA256 signature.                                                          |
| `pointers/<channel>/<platform>/<runtime-version>.json` | Active target (`update` with rollout % + `baseId`, or `embedded` rollback directive) plus pointer history. |

## Security & Privacy

- Read-only Worker: no signing private key and no write routes.
- Clients verify signatures against the embedded certificate and verify every asset hash.
- Request headers (`EAS-Client-ID`, `Expo-Fatal-Error`) are never logged; Wrangler observability is disabled.

## Checks

```bash
vp test run apps/mobile-updates/src/index.test.ts
vp run check apps/mobile-updates
```
