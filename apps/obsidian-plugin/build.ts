// oxlint-disable effecttsgo/node-builtin-import -- Standalone Vite+ build script runs outside the Effect runtime.
import * as NodePath from "node:path";
import { build } from "vite-plus";

await build({
  configFile: NodePath.join(import.meta.dirname, "vite.config.ts"),
  root: import.meta.dirname,
});
