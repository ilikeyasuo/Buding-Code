const NO_TOOL_FEATURES = {
  shell_tool: false,
  unified_exec: false,
  apply_patch_freeform: false,
  apps: false,
  plugins: false,
  hooks: false,
  codex_hooks: false,
  multi_agent: false,
  js_repl: false,
  browser_use: false,
  computer_use: false,
  image_generation: false,
  memories: false,
  memory_tool: false,
  view_image: false,
  code_mode: false,
  code_mode_host: false,
  in_app_browser: false,
  in_app_local_automation: false,
  remote_plugin: false,
  collab: false,
  multi_agent_v2: false,
  goals: false,
  tool_search: false,
  tool_suggest: false,
  search_tool: false,
  sleep_tool: false,
};

export const TOOLLESS_FEATURES = {
  ...NO_TOOL_FEATURES,
  web_search: false,
  standalone_web_search: false,
};

export const NO_AGENTS = { enabled: false };
