"use strict";

const { copyFileSync, mkdirSync, writeFileSync } = require("node:fs");
const { basename, join, parse, resolve } = require("node:path");
const { withDangerousMod, withXcodeProject } = require("expo/config-plugins");
const { setNotificationSounds } = require("expo-notifications/plugin/build/withNotificationsIOS");

// Adds the OpenBot notification sounds to the app. `expo-notifications` would copy hyphens into
// Android res/raw (which rejects `-`), so iOS keeps `-` filenames while Android gets `_` copies
// plus a `tools:keep` file so release resource shrinking preserves them.

/** @type {import('expo/config-plugins').ConfigPlugin<{ sounds: string[] }>} */
module.exports = function withOpenBotNotificationSounds(config, { sounds }) {
  config = withXcodeProject(config, (cfg) => {
    cfg.modResults = setNotificationSounds(cfg.modRequest.projectRoot, {
      sounds,
      project: cfg.modResults,
      projectName: cfg.modRequest.projectName,
    });
    return cfg;
  });
  return withDangerousMod(config, [
    "android",
    (cfg) => {
      const { projectRoot, platformProjectRoot } = cfg.modRequest;
      const raw = join(platformProjectRoot, "app", "src", "main", "res", "raw");
      mkdirSync(raw, { recursive: true });
      const resources = [];
      for (const sound of sounds) {
        const { name, ext } = parse(basename(sound));
        const resource = name.replaceAll("-", "_");
        copyFileSync(resolve(projectRoot, sound), join(raw, `${resource}${ext}`));
        resources.push(`@raw/${resource}`);
      }
      writeFileSync(
        join(raw, "keep_openbot_notification_sounds.xml"),
        `<?xml version="1.0" encoding="utf-8"?>\n<resources xmlns:tools="http://schemas.android.com/tools" tools:keep="${resources.join(",")}" />\n`,
      );
      return cfg;
    },
  ]);
};
