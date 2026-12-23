const path = require("node:path");

const TARGET_LOADERS = {
  "watch-complication": () => require("../targets/watch-complication/expo-target.config.js"),
  watch: () => require("../targets/watch/expo-target.config.js"),
};

/** @type {import('expo/config-plugins').ConfigPlugin} */
module.exports = (config) => {
  const projectRoot = config._internal?.projectRoot;
  if (!projectRoot) throw new Error("The watch targets need the project root.");
  const withWidget = require("@bacons/apple-targets/build/with-widget").default;
  const {
    withPodTargetExtension,
  } = require("@bacons/apple-targets/build/with-pod-target-extension");
  const { withXcodeProjectBetaBaseMod } = require("@bacons/apple-targets/build/with-bacons-xcode");
  const appleTeamId = config.ios?.appleTeamId;
  for (const [folder, loadTarget] of Object.entries(TARGET_LOADERS)) {
    const configPath = path.join(projectRoot, "targets", folder, "expo-target.config.js");
    const loaded = loadTarget();
    const target = typeof loaded === "function" ? loaded(config) : loaded;
    if (!target?.type) throw new Error(`${configPath} has no target type.`);
    config = withWidget(config, {
      appleTeamId,
      ...target,
      directory: path.relative(projectRoot, path.dirname(configPath)),
      configPath,
    });
  }
  withPodTargetExtension(config);
  withXcodeProjectBetaBaseMod(config);
  return config;
};
