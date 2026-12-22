import Constants from "expo-constants";

/** Default registered URL scheme matching `app.config.ts` production config. */
export const REGISTERED_APP_SCHEME = "budcode";

/** The URL scheme this build registers; self-built copies may override the variant's. */
export function appScheme(): string {
  const scheme = Constants.expoConfig?.scheme;
  return (Array.isArray(scheme) ? scheme[0] : scheme) ?? REGISTERED_APP_SCHEME;
}
