"use strict";

const { withInfoPlist } = require("expo/config-plugins");

/**
 * Records the app group identifier in Info.plist so the OpenBotIntents Swift module
 * shares its Siri Shortcuts entity catalog with the app's configured variant group.
 */
module.exports = function withOpenBotAppIntents(config, options = {}) {
  return withInfoPlist(config, (cfg) => {
    const bundleId = cfg.ios?.bundleIdentifier;
    const groupIdentifier = options.groupIdentifier ?? (bundleId ? `group.${bundleId}` : undefined);
    if (groupIdentifier) {
      cfg.modResults.OpenBotAppGroupIdentifier = groupIdentifier;
    }
    return cfg;
  });
};
