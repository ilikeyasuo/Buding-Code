import Constants from "expo-constants";

/** The URL scheme this build registers; self-built copies may override the variant's. */
export function appScheme(): string {
  const scheme = Constants.expoConfig?.scheme;
  return (Array.isArray(scheme) ? scheme[0] : scheme) ?? "t3code";
}
