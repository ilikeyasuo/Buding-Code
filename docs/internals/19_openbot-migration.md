# OpenBot 功能迁移说明与排除清单

本仓库的 Channels 与 Bots 能力基于 [OpenBot](https://github.com/nightly-labs/openbot) 移植（详见 [AGENTS.md](../../AGENTS.md#openbot-port-this-fork)）。本文档用于记录 OpenBot 功能迁移中的范围边界、**明确不需要迁移的功能**及相关代码现状备注，避免后续迭代重复对齐或误接入。

## 明确不需要迁移的功能

### 1. 所有 OpenBot 计费、积分与额度体系（Billing, Credits, Quotas & Referrals）

- **结论**：**所有** OpenBot 计费/积分相关功能均不迁移，原版涉及计费或积分限制的能力全部改为**无限制**，计费逻辑彻底移除。
- **原因**：本产品以自托管 / 自带模型订阅与 API Key 为核心形态，不引入 OpenBot 官方托管的积分计费、订阅套餐、充值结账、存储档位付费或推荐返积分体系。
- **已移除 / 改为无限制的范围**：
  - **账户积分、账单与推荐邀请面板**：已删除前端面板 `AccountCreditsBillingPanel.tsx` 并从 [UsagePage.tsx](../../apps/web/src/components/usage/UsagePage.tsx) 移除。
  - **Google Apps 月度额度与付费积分**：[BotGoogleApps.ts](../../apps/server/src/openbot/BotGoogleApps.ts) 移除每月 `5,000` 免费调用 + `50` 次/额度的计费拦截与 `paidCredits` 计数，月调用改为**无限制**（仅保留按日调用统计与安全上限）；同步清理了 Web（[BotGoogleAppsPanel.tsx](../../apps/web/src/components/sidebar/BotGoogleAppsPanel.tsx)、[GoogleAppsStopChatCard.tsx](../../apps/web/src/components/chat/openbot/GoogleAppsStopChatCard.tsx)）和移动端（[apps/mobile/.../BotGoogleApps.tsx](../../apps/mobile/src/features/openbot/BotGoogleApps.tsx)、[apps/mobile-nitro/.../BotGoogleApps.tsx](../../apps/mobile-nitro/src/features/openbot/BotGoogleApps.tsx)）的月度额度/购买积分 UI。
  - **媒体生成积分策略与积分暂停卡（Credits Hold）**：[BotAdminPolicies.ts](../../apps/server/src/openbot/BotAdminPolicies.ts) 将媒体积分策略固定为允许且不拦截（`registerPendingCreditsHold` 直接自动放行），[OpenBotServerPolicySections.tsx](../../apps/web/src/components/settings/OpenBotServerPolicySections.tsx) 仅保留默认图片/视频模型选择；删除了 `CreditsHoldCard.tsx` 并移除 Web、Mobile 与 Mobile-Nitro 中的积分暂停卡及媒体审批积分报价显示。
  - **Workflow OpenBot 云端积分媒体桥接与积分估价**：移除 [OpenBotChannels.ts](../../apps/server/src/openbot/OpenBotChannels.ts) 与 [WorkflowServices.ts](../../apps/server/src/openbot/WorkflowServices.ts) 中的 `openbotCreditMedia`（`/v1/media/*` 云端积分接口），并移除 Web（[WorkflowInspector.tsx](../../apps/web/src/components/sidebar/WorkflowInspector.tsx)、[WorkflowMediaComposer.tsx](../../apps/web/src/components/sidebar/WorkflowMediaComposer.tsx)）及移动端（[apps/mobile/.../BotWorkflows.tsx](../../apps/mobile/src/features/openbot/BotWorkflows.tsx)、[apps/mobile-nitro/.../BotWorkflows.tsx](../../apps/mobile-nitro/src/features/openbot/BotWorkflows.tsx)）中的积分估价与余额展示。
- **约束**：后续迭代**不要**为任何 OpenBot 功能补齐计费 RPC、支付/充值接口、云端积分余额同步或基于积分的拦截逻辑。
