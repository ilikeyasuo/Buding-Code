export {
  DASHBOARD_PAGES_FILE,
  DashboardPageChangeRefused,
  DashboardPagesStore,
  dashboardPageForSharing,
} from "./src/backend/dashboard-pages-store";
export {
  DashboardPagePublishUnavailable,
  DashboardPagesService,
  type DashboardPageListOptions,
  type DashboardPagePublishing,
  type DashboardPageRoutines,
} from "./src/main/dashboard-pages-service";
export {
  DASHBOARD_PAGE_TOOL_DESCRIPTION,
  dashboardPageToolSchema,
  runDashboardPageTool,
  type AgentDashboardPages,
  type DashboardPageRoutine,
  type DashboardPageSaved,
  type DashboardPageToolAccess,
} from "./src/backend/agent/dashboard-page-tools";
export {
  DASHBOARD_PAGE_PROTECTED_TITLE,
  createDashboardPageProtection,
  protectedContentHash,
  protectedDashboardPageHtml,
} from "./src/main/dashboard-page-protection";
export {
  publishedDashboardPage,
  withPageTheme,
  type DashboardPageLanguage,
  type PublishedDashboardPage,
} from "./src/main/dashboard-page-static";
export { sourceTranslateFor } from "@openbot/i18n/source";
export {
  type DashboardPage,
  type DashboardPageAction,
  type DashboardPageSummary,
  type DashboardPageList,
  type DashboardPageRead,
} from "./packages/contracts/src/ipc-dashboard-pages";
