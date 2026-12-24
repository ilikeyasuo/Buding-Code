export const PICK_FOLDER_CHANNEL = "desktop:pick-folder";
export const TO_LOCAL_BACKEND_PATH_CHANNEL = "desktop:to-local-backend-path";
export const SET_NOTIFICATION_BADGE_CHANNEL = "desktop:set-notification-badge";
export const PICK_PROJECT_FAVICON_CHANNEL = "desktop:pick-project-favicon";
export const PICK_THEME_FILES_CHANNEL = "desktop:pick-theme-files";
export const SET_THEME_CHANNEL = "desktop:set-theme";
export const CONTEXT_MENU_CHANNEL = "desktop:context-menu";
export const OPEN_EXTERNAL_CHANNEL = "desktop:open-external";
export const READ_MEDIA_CHANNEL = "desktop:read-media";
export const TAKE_WSL_IMAGE_PASTE_CHANNEL = "desktop:take-wsl-image-paste";
export const WRITE_CLIPBOARD_PNG_CHANNEL = "desktop:write-clipboard-png";
export const COPY_FILE_CHANNEL = "desktop:copy-file";
export const OPEN_SYSTEM_SETTINGS_CHANNEL = "desktop:open-system-settings";
export const PROBE_REMOTE_EDITORS_CHANNEL = "desktop:probe-remote-editors";
export const MENU_ACTION_CHANNEL = "desktop:menu-action";
export const PASTE_AS_TEXT_CHANNEL = "desktop:paste-as-text";
export const REVEAL_WINDOW_CHANNEL = "desktop:reveal-window";
export const ALLOW_THREAD_POPOUT_CHANNEL = "desktop:allow-thread-popout";
export const REVEAL_THREAD_POPOUT_CHANNEL = "desktop:reveal-thread-popout";
export const BOT_PANEL_DISPLAYS_CHANNEL = "desktop:bot-panel-displays";
export const BOT_PANEL_COMMAND_CHANNEL = "desktop:bot-panel-command";
export const BOT_PANEL_XWAYLAND_CHANNEL = "desktop:bot-panel-xwayland";
export const SNAP_SHOT_EVENT_CHANNEL = "desktop:snap-shot-event";
export const WEB_LINK_OPEN_CHANNEL = "desktop:web-link-open";
export const WEB_LINK_READY_CHANNEL = "desktop:web-link-ready";
export const QUIT_SHORTCUT_CHANNEL = "desktop:quit-shortcut";
export const SYSTEM_RESUME_CHANNEL = "desktop:system-resume";
export const TRACKPAD_SCROLL_BEGIN_CHANNEL = "desktop:trackpad-scroll-begin";
export const TRACKPAD_SCROLL_END_CHANNEL = "desktop:trackpad-scroll-end";
export const GET_WINDOW_FULLSCREEN_STATE_CHANNEL = "desktop:get-window-fullscreen-state";
export const WINDOW_FULLSCREEN_STATE_CHANNEL = "desktop:window-fullscreen-state";
export const WINDOW_HIDDEN_STATE_CHANNEL = "desktop:window-hidden-state";
export const SYNC_HTML_FULLSCREEN_CHANNEL = "desktop:sync-html-fullscreen";
export const DESKTOP_APP_ACTIVATION_READY_CHANNEL = "desktop:app-activation-ready";
export const DESKTOP_APP_ACTIVATION_COMPLETE_CHANNEL = "desktop:app-activation-complete";
export const DESKTOP_APP_ACTIVATION_REQUEST_CHANNEL = "desktop:app-activation-request";
export const UPDATE_STATE_CHANNEL = "desktop:update-state";
export const UPDATE_GET_STATE_CHANNEL = "desktop:update-get-state";
export const UPDATE_SET_CHANNEL_CHANNEL = "desktop:update-set-channel";
export const UPDATE_DOWNLOAD_CHANNEL = "desktop:update-download";
export const UPDATE_INSTALL_CHANNEL = "desktop:update-install";
export const UPDATE_CHECK_CHANNEL = "desktop:update-check";
export const CLI_COMMAND_GET_STATE_CHANNEL = "desktop:cli-command-get-state";
export const CLI_COMMAND_INSTALL_CHANNEL = "desktop:cli-command-install";
export const CLI_COMMAND_UNINSTALL_CHANNEL = "desktop:cli-command-uninstall";
export const CLI_COMMAND_ADD_TO_PATH_CHANNEL = "desktop:cli-command-add-to-path";
export const GET_APP_BRANDING_CHANNEL = "desktop:get-app-branding";
export const GET_DATABASE_MIGRATION_PROGRESS_CHANNEL = "desktop:get-database-migration-progress";
export const GET_RELAY_TELEMETRY_ENABLED_CHANNEL = "desktop:get-relay-telemetry-enabled";
export const GET_SYSTEM_LOCALE_CHANNEL = "desktop:get-system-locale";
export const GET_PREFERRED_SYSTEM_LANGUAGES_CHANNEL = "desktop:get-preferred-system-languages";
export const GET_PRIMARY_PASTE_ENABLED_CHANNEL = "desktop:get-primary-paste-enabled";
export const GET_LOCAL_ENVIRONMENT_BOOTSTRAPS_CHANNEL = "desktop:get-local-environment-bootstraps";
export const GET_LOCAL_ENVIRONMENT_ENABLED_CHANNEL = "desktop:get-local-environment-enabled";
export const SET_LOCAL_ENVIRONMENT_ENABLED_CHANNEL = "desktop:set-local-environment-enabled";
export const GET_HOST_ENVIRONMENT_ID_CHANNEL = "desktop:get-host-environment-id";
export const GET_LOCAL_ENVIRONMENT_BEARER_TOKEN_CHANNEL =
  "desktop:get-local-environment-bearer-token";
export const GET_CLIENT_SETTINGS_CHANNEL = "desktop:get-client-settings";
export const SET_CLIENT_SETTINGS_CHANNEL = "desktop:set-client-settings";
export const SETUP_SNAP_SHOT_CHANNEL = "desktop:setup-snap-shot";
export const PREVIEW_SNAP_SHOT_CONFIG_CHANNEL = "desktop:preview-snap-shot-config";
export const APPLY_SNAP_SHOT_CONFIG_CHANNEL = "desktop:apply-snap-shot-config";
export const REQUEST_SNAP_SHOT_PERMISSIONS_CHANNEL = "desktop:request-snap-shot-permissions";
export const GET_SNAP_SHOT_STATE_CHANNEL = "desktop:get-snap-shot-state";
export const CHECK_SNAP_SHOT_SHORTCUT_CHANNEL = "desktop:check-snap-shot-shortcut";
export const SET_SNAP_SHOT_SHORTCUT_SUPPRESSED_CHANNEL =
  "desktop:set-snap-shot-shortcut-suppressed";
export const LIST_PENDING_SNAP_SHOTS_CHANNEL = "desktop:list-pending-snap-shots";
export const READ_SNAP_SHOT_CHANNEL = "desktop:read-snap-shot";
export const SET_SNAP_SHOT_ANIMATION_DESTINATION_CHANNEL =
  "desktop:set-snap-shot-animation-destination";
export const DISMISS_SNAP_SHOT_ANIMATION_CHANNEL = "desktop:dismiss-snap-shot-animation";
export const ACKNOWLEDGE_SNAP_SHOT_CHANNEL = "desktop:acknowledge-snap-shot";
export const GET_CONNECTION_CATALOG_CHANNEL = "desktop:get-connection-catalog";
export const SET_CONNECTION_CATALOG_CHANNEL = "desktop:set-connection-catalog";
export const DISCOVER_SSH_HOSTS_CHANNEL = "desktop:discover-ssh-hosts";
export const RESOLVE_SSH_HOST_CHANNEL = "desktop:resolve-ssh-host";
export const RELEASE_SSH_TUNNEL_CLAIM_CHANNEL = "desktop:release-ssh-tunnel-claim";
export const ENSURE_SSH_ENVIRONMENT_CHANNEL = "desktop:ensure-ssh-environment";
export const DISCONNECT_SSH_ENVIRONMENT_CHANNEL = "desktop:disconnect-ssh-environment";
export const FETCH_SSH_ENVIRONMENT_DESCRIPTOR_CHANNEL = "desktop:fetch-ssh-environment-descriptor";
export const BOOTSTRAP_SSH_BEARER_SESSION_CHANNEL = "desktop:bootstrap-ssh-bearer-session";
export const FETCH_SSH_SESSION_STATE_CHANNEL = "desktop:fetch-ssh-session-state";
export const SSH_PASSWORD_PROMPT_CHANNEL = "desktop:ssh-password-prompt";
export const RESOLVE_SSH_PASSWORD_PROMPT_CHANNEL = "desktop:resolve-ssh-password-prompt";
export const SSH_PASSWORD_PROMPT_SETTLED_CHANNEL = "desktop:ssh-password-prompt-settled";
export const GET_SERVER_EXPOSURE_STATE_CHANNEL = "desktop:get-server-exposure-state";
export const SET_SERVER_EXPOSURE_MODE_CHANNEL = "desktop:set-server-exposure-mode";
export const SET_TAILSCALE_SERVE_ENABLED_CHANNEL = "desktop:set-tailscale-serve-enabled";
export const GET_ADVERTISED_ENDPOINTS_CHANNEL = "desktop:get-advertised-endpoints";
export const GET_WSL_STATE_CHANNEL = "desktop:get-wsl-state";
export const SET_WSL_BACKEND_ENABLED_CHANNEL = "desktop:set-wsl-backend-enabled";
export const SET_WSL_DISTRO_CHANNEL = "desktop:set-wsl-distro";
export const SET_WSL_ONLY_CHANNEL = "desktop:set-wsl-only";
export const SSH_PASSWORD_PROMPT_CANCELLED_RESULT = "ssh-password-prompt-cancelled";
export const PREVIEW_SET_FORWARDED_SHORTCUTS_CHANNEL = "desktop:preview-set-forwarded-shortcuts";
export const PREVIEW_CREATE_TAB_CHANNEL = "desktop:preview-create-tab";
export const PREVIEW_CLOSE_TAB_CHANNEL = "desktop:preview-close-tab";
export const PREVIEW_REGISTER_WEBVIEW_CHANNEL = "desktop:preview-register-webview";
export const PREVIEW_NAVIGATE_CHANNEL = "desktop:preview-navigate";
export const PREVIEW_GO_BACK_CHANNEL = "desktop:preview-go-back";
export const PREVIEW_GO_FORWARD_CHANNEL = "desktop:preview-go-forward";
export const PREVIEW_STOP_LOADING_CHANNEL = "desktop:preview-stop-loading";
export const PREVIEW_REFRESH_CHANNEL = "desktop:preview-refresh";
export const PREVIEW_ZOOM_IN_CHANNEL = "desktop:preview-zoom-in";
export const PREVIEW_ZOOM_OUT_CHANNEL = "desktop:preview-zoom-out";
export const PREVIEW_RESET_ZOOM_CHANNEL = "desktop:preview-reset-zoom";
export const PREVIEW_SET_ZOOM_FACTOR_CHANNEL = "desktop:preview-set-zoom-factor";
export const PREVIEW_HARD_RELOAD_CHANNEL = "desktop:preview-hard-reload";
export const PREVIEW_SET_COLOR_SCHEME_CHANNEL = "desktop:preview-set-color-scheme";
export const PREVIEW_SET_AUDIO_MUTED_CHANNEL = "desktop:preview-set-audio-muted";
export const PREVIEW_FIND_IN_PAGE_CHANNEL = "desktop:preview-find-in-page";
export const PREVIEW_STOP_FIND_IN_PAGE_CHANNEL = "desktop:preview-stop-find-in-page";
export const PREVIEW_SET_SHOWN_CHANNEL = "desktop:preview-set-shown";
export const PREVIEW_SET_CAPTURE_DRAWN_CHANNEL = "desktop:preview-set-capture-drawn";
export const PREVIEW_OPEN_DEVTOOLS_CHANNEL = "desktop:preview-open-devtools";
export const PREVIEW_CLOSE_DEVTOOLS_CHANNEL = "desktop:preview-close-devtools";
export const PREVIEW_CLEAR_COOKIES_CHANNEL = "desktop:preview-clear-cookies";
export const PREVIEW_CLEAR_CACHE_CHANNEL = "desktop:preview-clear-cache";
export const PREVIEW_GET_CONFIG_CHANNEL = "desktop:preview-get-config";
export const PREVIEW_IMPORT_SOURCES_CHANNEL = "desktop:preview-import-sources";
export const PREVIEW_IMPORT_COOKIES_CHANNEL = "desktop:preview-import-cookies";
export const PREVIEW_SET_ANNOTATION_THEME_CHANNEL = "desktop:preview-set-annotation-theme";
export const PREVIEW_SET_ANNOTATION_SEND_ENABLED_CHANNEL =
  "desktop:preview-set-annotation-send-enabled";
export const PREVIEW_PICK_ELEMENT_CHANNEL = "desktop:preview-pick-element";
export const PREVIEW_CANCEL_PICK_ELEMENT_CHANNEL = "desktop:preview-cancel-pick-element";
export const PREVIEW_CAPTURE_SCREENSHOT_CHANNEL = "desktop:preview-capture-screenshot";
export const PREVIEW_REVEAL_ARTIFACT_CHANNEL = "desktop:preview-reveal-artifact";
export const PREVIEW_COPY_ARTIFACT_CHANNEL = "desktop:preview-copy-artifact";
export const PREVIEW_READ_ARTIFACT_CHANNEL = "desktop:preview-read-artifact";
export const PREVIEW_PICTURE_IN_PICTURE_OPEN_CHANNEL = "desktop:preview-pip-open";
export const PREVIEW_PICTURE_IN_PICTURE_CLOSE_CHANNEL = "desktop:preview-pip-close";
export const PREVIEW_PICTURE_IN_PICTURE_FRAME_CHANNEL = "desktop:preview-pip-frame";
export const PREVIEW_RECORDING_START_CHANNEL = "desktop:preview-recording-start";
export const PREVIEW_RECORDING_STOP_CHANNEL = "desktop:preview-recording-stop";
export const PREVIEW_RECORDING_SAVE_CHANNEL = "desktop:preview-recording-save";
export const PREVIEW_STATE_CHANGE_CHANNEL = "desktop:preview-state-change";
export const PREVIEW_POINTER_EVENT_CHANNEL = "desktop:preview-pointer-event";
export const PREVIEW_OPEN_LINK_CHANNEL = "desktop:preview-open-link";
export const PREVIEW_FIND_RESULT_CHANNEL = "desktop:preview-find-result";
export const PREVIEW_TUNNEL_ACCESS_REQUEST_CHANNEL = "desktop:preview-tunnel-access-request";
export const PREVIEW_TUNNEL_ACCESS_RESOLVE_CHANNEL = "desktop:preview-tunnel-access-resolve";
export const PORT_FORWARD_START_CHANNEL = "desktop:port-forward-start";
export const PORT_FORWARD_STOP_CHANNEL = "desktop:port-forward-stop";
export const PORT_FORWARD_LIST_CHANNEL = "desktop:port-forward-list";
export const PORT_FORWARD_CHANGE_CHANNEL = "desktop:port-forward-change";
export const PORT_FORWARD_SHARES_LOOPBACK_CHANNEL = "desktop:port-forward-shares-loopback";

export const MAC_PERMISSION_HELPER_CHANNEL = "desktop:mac-permission-helper";

export const CHECK_SYSTEM_PERMISSION_CHANNEL = "desktop:check-system-permission";
export const REQUEST_MAC_AUTOMATION_CHANNEL = "desktop:request-mac-automation";
export const REMOTE_DESKTOP_LIST_DISPLAYS_CHANNEL = "desktop:remote-desktop-list-displays";
export const REMOTE_DESKTOP_GET_DISPLAY_STATUS_CHANNEL =
  "desktop:remote-desktop-get-display-status";
export const REMOTE_DESKTOP_GET_STREAM_SOURCE_CHANNEL = "desktop:remote-desktop-get-stream-source";
export const REMOTE_DESKTOP_CAPTURE_FRAME_CHANNEL = "desktop:remote-desktop-capture-frame";
export const REMOTE_DESKTOP_DISPLAYS_CHANGED_CHANNEL = "desktop:remote-desktop-displays-changed";
export const REMOTE_DESKTOP_SET_ACTIVE_SESSIONS_CHANNEL =
  "desktop:remote-desktop-set-active-sessions";
export const APPLE_SPEECH_AVAILABLE_CHANNEL = "desktop:apple-speech-available";
export const APPLE_SPEECH_PREPARE_CHANNEL = "desktop:apple-speech-prepare";
export const APPLE_SPEECH_TRANSCRIBE_CHANNEL = "desktop:apple-speech-transcribe";

export const PREVIEW_RECORDING_INPUT_CHANNEL = "desktop:preview-recording-input";

export const PREVIEW_ANNOTATION_VOICE_EVENT_CHANNEL = "desktop:preview-annotation-voice-event";
export const PREVIEW_ANNOTATION_VOICE_STATE_CHANNEL = "desktop:preview-annotation-voice-state";

export const RECEIVE_PROVIDER_AUTH_CALLBACK_CHANNEL = "desktop:receive-provider-auth-callback";
export const CANCEL_PROVIDER_AUTH_CALLBACK_CHANNEL = "desktop:cancel-provider-auth-callback";
export const OIDC_SIGN_IN_CHANNEL = "desktop:oidc-sign-in";
export const OIDC_REFRESH_CHANNEL = "desktop:oidc-refresh";
export const TAKE_LEGACY_LOCAL_STORAGE_CHANNEL = "desktop:take-legacy-local-storage";
export const COMPLETE_LEGACY_LOCAL_STORAGE_CHANNEL = "desktop:complete-legacy-local-storage";

export const RESTART_AUDIO_SERVICE_CHANNEL = "desktop:restart-audio-service";

export const START_FILE_DRAG_CHANNEL = "desktop:start-file-drag";
export const IS_CUSTOM_FRONTEND_CHANNEL = "desktop:is-custom-frontend";
export const RESTORE_BUNDLED_FRONTEND_CHANNEL = "desktop:restore-bundled-frontend";
export const CHOOSE_CUSTOM_FRONTEND_CHANNEL = "desktop:choose-custom-frontend";
export const OPENBOT_CLIENT_COMPUTER_EXECUTE_CHANNEL = "desktop:openbot-client-computer-execute";
export const OPENBOT_CLIENT_COMPUTER_APPROVE_CHANNEL = "desktop:openbot-client-computer-approve";
export const OPENBOT_CLIENT_COMPUTER_CANCEL_APPROVAL_CHANNEL =
  "desktop:openbot-client-computer-cancel-approval";
export const OPENBOT_CLIENT_COMPUTER_MACHINE_INFO_CHANNEL =
  "desktop:openbot-client-computer-machine-info";
export const OPENBOT_SCREEN_ASK_OPEN_OVERLAY_CHANNEL = "desktop:openbot-screen-ask-open-overlay";
export const OPENBOT_SCREEN_ASK_SET_SHORTCUT_CHANNEL = "desktop:openbot-screen-ask-set-shortcut";
export const OPENBOT_SCREEN_ASK_CAPTURE_REGION_CHANNEL =
  "desktop:openbot-screen-ask-capture-region";
export const OPENBOT_SCREEN_ASK_TRIGGER_CHANNEL = "desktop:openbot-screen-ask-trigger";
export const OPENBOT_SCREEN_ASK_REMEMBER_DRAFT_CHANNEL =
  "desktop:openbot-screen-ask-remember-draft";
export const OPENBOT_SCREEN_ASK_GET_DRAFT_CHANNEL = "desktop:openbot-screen-ask-get-draft";
export const OPENBOT_SCREEN_ASK_CLEAR_DRAFT_CHANNEL = "desktop:openbot-screen-ask-clear-draft";
export const OPENBOT_SCREEN_ASK_SHOW_FLOATING_REPLY_CHANNEL =
  "desktop:openbot-screen-ask-show-floating-reply";
export const OPENBOT_SCREEN_ASK_PUBLISH_REPLIES_CHANNEL =
  "desktop:openbot-screen-ask-publish-replies";
export const OPENBOT_SCREEN_ASK_CLOSE_FLOATING_REPLY_CHANNEL =
  "desktop:openbot-screen-ask-close-floating-reply";
export const OPENBOT_SCREEN_ASK_OVERLAY_ACTION_CHANNEL =
  "desktop:openbot-screen-ask-overlay-action";
export const OPENBOT_SCREEN_ASK_OVERLAY_FREEZE_CHANNEL =
  "desktop:openbot-screen-ask-overlay-freeze";
export const OPENBOT_SCREEN_ASK_FLOATING_ACTION_CHANNEL =
  "desktop:openbot-screen-ask-floating-action";
export const OPENBOT_SCREEN_ASK_FLOATING_REPLIES_CHANNEL =
  "desktop:openbot-screen-ask-floating-replies";
export const OPENBOT_SCREEN_ASK_ROUTE_TO_DOCK_CHANNEL = "desktop:openbot-screen-ask-route-to-dock";
export const OPENBOT_WEB_LINK_CALLBACKS_READY_CHANNEL = "desktop:openbot-web-link-callbacks-ready";
export const OPENBOT_LOGIN_ITEM_GET_CHANNEL = "desktop:openbot-login-item-get";
export const OPENBOT_LOGIN_ITEM_SET_CHANNEL = "desktop:openbot-login-item-set";
export const OPENBOT_KEEP_AWAKE_GET_CHANNEL = "desktop:openbot-keep-awake-get";
export const OPENBOT_KEEP_AWAKE_SET_CHANNEL = "desktop:openbot-keep-awake-set";
export const OPENBOT_EXTERNAL_LINK_GET_CHANNEL = "desktop:openbot-external-link-get";
export const OPENBOT_EXTERNAL_LINK_SET_CHANNEL = "desktop:openbot-external-link-set";
export const OPENBOT_EXTERNAL_LINK_LIST_BROWSERS_CHANNEL =
  "desktop:openbot-external-link-list-browsers";
export const OPENBOT_EXTERNAL_LINK_CHOOSE_APP_CHANNEL = "desktop:openbot-external-link-choose-app";
export const OPENBOT_EXTERNAL_LINK_FALLBACK_CHANNEL = "desktop:openbot-external-link-fallback";
export const OPENBOT_EXTERNAL_LINK_OPEN_CHANNEL = "desktop:openbot-external-link-open";
export const OPENBOT_WINDOW_APPEARANCE_GET_CHANNEL = "desktop:openbot-window-appearance-get";
export const OPENBOT_WINDOW_APPEARANCE_SET_CHANNEL = "desktop:openbot-window-appearance-set";
export const OPENBOT_NOTIFICATION_SEND_CHANNEL = "desktop:openbot-notification-send";
export const OPENBOT_NOTIFICATION_TEST_CHANNEL = "desktop:openbot-notification-test";
export const OPENBOT_NOTIFICATION_CLEAR_HISTORY_CHANNEL =
  "desktop:openbot-notification-clear-history";
export const OPENBOT_NOTIFICATION_OPEN_SETTINGS_CHANNEL =
  "desktop:openbot-notification-open-settings";
export const OPENBOT_NOTIFICATION_CLICKED_CHANNEL = "desktop:openbot-notification-clicked";
export const OPENBOT_BACKGROUND_TRAY_GET_CHANNEL = "desktop:openbot-background-tray-get";
export const OPENBOT_BACKGROUND_TRAY_SET_CHANNEL = "desktop:openbot-background-tray-set";
export const OPENBOT_BACKGROUND_TRAY_CHANGED_CHANNEL = "desktop:openbot-background-tray-changed";
export const OPENBOT_SHOW_IN_DOCK_GET_CHANNEL = "desktop:openbot-show-in-dock-get";
export const OPENBOT_SHOW_IN_DOCK_SET_CHANNEL = "desktop:openbot-show-in-dock-set";
export const OPENBOT_SHOW_IN_DOCK_CHANGED_CHANNEL = "desktop:openbot-show-in-dock-changed";
export const OPENBOT_SELECTION_SPEECH_GET_CHANNEL = "desktop:openbot-selection-speech-get";
export const OPENBOT_SELECTION_SPEECH_SET_CHANNEL = "desktop:openbot-selection-speech-set";
export const OPENBOT_SELECTION_SPEECH_TRIGGER_CHANNEL = "desktop:openbot-selection-speech-trigger";
export const OPENBOT_SELECTION_SPEECH_NOTIFY_FINISHED_CHANNEL =
  "desktop:openbot-selection-speech-notify-finished";
export const OPENBOT_SELECTION_SPEECH_POPUP_ACTION_CHANNEL =
  "desktop:openbot-selection-speech-popup-action";
export const OPENBOT_SELECTION_SPEECH_POPUP_STATE_CHANNEL =
  "desktop:openbot-selection-speech-popup-state";
export const OPENBOT_BROWSER_PIP_OPEN_CHANNEL = "desktop:openbot-browser-pip-open";
export const OPENBOT_BROWSER_PIP_DOCK_CHANNEL = "desktop:openbot-browser-pip-dock";
export const OPENBOT_BROWSER_PIP_CLOSE_CHANNEL = "desktop:openbot-browser-pip-close";
export const OPENBOT_BROWSER_WINDOW_OPEN_CHANNEL = "desktop:openbot-browser-window-open";
export const OPENBOT_BROWSER_WINDOW_FOCUS_CHANNEL = "desktop:openbot-browser-window-focus";
export const OPENBOT_BROWSER_WINDOW_CLOSE_CHANNEL = "desktop:openbot-browser-window-close";
export const OPENBOT_BROWSER_WINDOW_NAVIGATE_CHANNEL = "desktop:openbot-browser-window-navigate";
export const OPENBOT_BROWSER_WINDOW_UPDATE_CHANNEL = "desktop:openbot-browser-window-update";
export const OPENBOT_BROWSER_WINDOW_GET_STATE_CHANNEL = "desktop:openbot-browser-window-get-state";
export const OPENBOT_BROWSER_WINDOW_EVENT_CHANNEL = "desktop:openbot-browser-window-event";
export const OPENBOT_BROWSER_CHROME_ACTION_CHANNEL = "desktop:openbot-browser-chrome-action";
export const OPENBOT_BROWSER_CHROME_STATE_CHANNEL = "desktop:openbot-browser-chrome-state";
export const OPENBOT_COMPUTER_USE_PERMISSION_HELP_SHOW_CHANNEL =
  "desktop:openbot-computer-use-permission-help-show";
export const OPENBOT_COMPUTER_USE_PERMISSION_APP_GET_CHANNEL =
  "desktop:openbot-computer-use-permission-app-get";
export const OPENBOT_COMPUTER_USE_PERMISSION_APP_REVEAL_CHANNEL =
  "desktop:openbot-computer-use-permission-app-reveal";
export const OPENBOT_COMPUTER_USE_PERMISSION_APP_DRAG_CHANNEL =
  "desktop:openbot-computer-use-permission-app-drag";
export const OPENBOT_COMPUTER_USE_PERMISSION_GUIDE_VISIBLE_CHANNEL =
  "desktop:openbot-computer-use-permission-guide-visible";
