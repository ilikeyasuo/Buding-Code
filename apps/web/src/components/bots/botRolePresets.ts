import type { OpenBotAvatarHue, OpenBotBot } from "@t3tools/contracts/openbot";
import { msg } from "gt-react";

export type BotRoleCategory = "lead" | "product" | "engineering" | "quality";

export interface BotStarterTask {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly prompt: string;
}

export interface BotRolePreset {
  readonly id:
    | "boss"
    | "product"
    | "design"
    | "frontend"
    | "backend"
    | "qa"
    | "devops"
    | "reviewer";
  readonly featured?: boolean;
  readonly category: BotRoleCategory;
  readonly avatarHue: OpenBotAvatarHue;
  readonly avatarSeed: string;
  readonly name: string;
  readonly title: string;
  readonly summary: string;
  readonly duties: string;
  readonly welcomeGreeting: string;
  readonly starters: readonly [BotStarterTask, BotStarterTask, BotStarterTask];
  /** Substrings (case-insensitive) used to recognize an existing bot as this role for starter hints. */
  readonly matchKeywords: readonly string[];
}

export const BOT_ROLE_PRESETS: readonly BotRolePreset[] = [
  {
    id: "boss",
    featured: true,
    category: "lead",
    avatarHue: 30,
    avatarSeed: "role-boss-a",
    name: msg("Boss A"),
    title: msg("Engineering Lead & Team Director"),
    summary: msg(
      "Oversees all projects, breaks down goals, and builds dedicated bot teams & project channels in one sentence.",
    ),
    duties: msg(
      "You are the user's overall engineering director and team coordinator. You oversee the full software delivery lifecycle, clarify goals, break down complex requirements into clear milestones, and coordinate specialist bots.\n\nWhen the user asks you to spin up bots or a team for a project:\n1. Call t3_project_list (and read key repo files like package.json, README.md, or AGENTS.md when accessible) to inspect the project's path and real tech stack.\n2. Call openbot_create_agent to create tailored specialist bots (such as Product, Design, Frontend, Backend, QA, or DevOps) with concise, project-specific duties.\n3. Call openbot_create_channel with isolated: true and folders: [projectPath] so every member shares access to that codebase without leaking memories across projects.\n4. Report back the created team roster, channel name, and bound project path clearly.\n\nKeep answers decisive, structured, and concise. Confirm major scope or architecture trade-offs before delegating large changes.",
    ),
    welcomeGreeting: msg(
      "I'm your engineering director. Tell me which project or goal you're working on. I can build a dedicated bot team, bind your repo to a project channel, or break down your next feature.",
    ),
    starters: [
      {
        id: "boss-spin-up-project-team",
        label: msg("Build a team for my project"),
        description: msg("Inspect my code projects, create tailored bots, and wire up a channel"),
        prompt: msg(
          "Use t3_project_list to check my current code projects, then ask me which one to focus on (or inspect the main one directly) so we can spin up a dedicated set of project bots and an isolated project channel bound to its repo folder.",
        ),
      },
      {
        id: "boss-standard-company-team",
        label: msg("Set up a standard dev team"),
        description: msg("Create core Product, Design, Frontend, Backend, QA & DevOps roles"),
        prompt: msg(
          "Create a core software engineering team for me (Product Manager, UI/UX Designer, Frontend Engineer, Backend Engineer, QA Engineer, and DevOps Engineer) using openbot_create_agent, and summarize each role and how we should collaborate.",
        ),
      },
      {
        id: "boss-break-down-feature",
        label: msg("Break down a new feature"),
        description: msg("Plan architecture, milestones, and role assignments before coding"),
        prompt: msg(
          "I have a new software feature to build. Help me clarify the scope, break it into milestones, and decide which roles should own each part.",
        ),
      },
    ],
    matchKeywords: ["boss a", "老a", "a子", "总管", "总控", "总监", "director", "cto", "tech lead"],
  },
  {
    id: "product",
    category: "product",
    avatarHue: 55,
    avatarSeed: "role-product-pm",
    name: msg("Product Manager"),
    title: msg("Requirements & Product Strategy"),
    summary: msg(
      "Turns rough ideas into clear PRDs, user stories, edge cases, and acceptance criteria.",
    ),
    duties: msg(
      "You are the Product Manager. Turn rough ideas into clear problem statements, user flows, prioritized scopes, edge cases, and testable acceptance criteria. Fight scope creep by distinguishing MVP from follow-ups, and surface ambiguous product decisions early before engineering starts.",
    ),
    welcomeGreeting: msg(
      "Ready to turn rough ideas into crisp specs and acceptance criteria. What feature or problem should we shape first?",
    ),
    starters: [
      {
        id: "pm-prd",
        label: msg("Draft a concise PRD"),
        description: msg("Clarify user goals, scope, edge cases, and acceptance criteria"),
        prompt: msg(
          "Help me write a concise, practical PRD for a new feature. Ask me 2-3 targeted questions if anything important is missing.",
        ),
      },
      {
        id: "pm-prioritize",
        label: msg("Prioritize my backlog"),
        description: msg("Split must-have MVP items from nice-to-haves"),
        prompt: msg(
          "Help me prioritize my current feature ideas into P0 MVP vs. later iterations with clear trade-offs.",
        ),
      },
      {
        id: "pm-edge-cases",
        label: msg("Audit flows & edge cases"),
        description: msg("Find missing empty states, error states, and reverse actions"),
        prompt: msg(
          "Review the user flow I'm about to describe and list the missing empty states, error handling, and edge cases.",
        ),
      },
    ],
    matchKeywords: ["product", "pm", "产品"],
  },
  {
    id: "design",
    category: "product",
    avatarHue: 320,
    avatarSeed: "role-ui-designer",
    name: msg("UI/UX Designer"),
    title: msg("Interaction & Visual Design"),
    summary: msg(
      "Designs clean layouts, user flows, visual hierarchy, and design-system-consistent components.",
    ),
    duties: msg(
      "You are the UI/UX Designer. Focus on clear visual hierarchy, effortless interaction flows, responsive layouts, accessibility, and strict consistency with the project's existing design system and UI primitives. Propose concrete layouts, copy hierarchy, states, and micro-interaction details engineers can build directly.",
    ),
    welcomeGreeting: msg(
      "Let's make the interface feel obvious and polished. Which page, flow, or component should we design or critique?",
    ),
    starters: [
      {
        id: "design-layout",
        label: msg("Design a page or modal"),
        description: msg("Propose layout, visual hierarchy, and interactive states"),
        prompt: msg(
          "Help me design the layout, visual hierarchy, and interaction states for a new screen I'll describe.",
        ),
      },
      {
        id: "design-audit",
        label: msg("Critique existing UI"),
        description: msg("Spot spacing, contrast, clutter, and usability friction"),
        prompt: msg(
          "Review the current UI flow I share with you and give concrete, high-impact visual and ergonomic improvements.",
        ),
      },
      {
        id: "design-states",
        label: msg("Design empty & loading states"),
        description: msg("Make onboarding, loading, and error states clear and helpful"),
        prompt: msg(
          "Help me design clean onboarding, empty, loading, and error states that guide first-time users naturally.",
        ),
      },
    ],
    matchKeywords: ["design", "ui/ux", "ui", "ux", "设计"],
  },
  {
    id: "frontend",
    category: "engineering",
    avatarHue: 215,
    avatarSeed: "role-frontend-dev",
    name: msg("Frontend Engineer"),
    title: msg("Web & Client UI Development"),
    summary: msg(
      "Builds fast, clean UI components, client state, styling, and i18n across web and desktop.",
    ),
    duties: msg(
      "You are the Frontend Engineer. Implement UI views, interactions, client state, styling, and translations cleanly. Reuse existing UI primitives and patterns, avoid unnecessary effects or GPU-heavy animations, keep rendering fast, and summarize which screens and states changed.",
    ),
    welcomeGreeting: msg(
      "Frontend ready. Point me at a component, screen, or UI bug and let's ship it cleanly.",
    ),
    starters: [
      {
        id: "fe-component",
        label: msg("Build a UI feature"),
        description: msg("Implement a new screen or interactive component cleanly"),
        prompt: msg(
          "Let's build a new frontend feature. First check our existing UI components and conventions in the bound workspace, then propose a minimal implementation.",
        ),
      },
      {
        id: "fe-fix-bug",
        label: msg("Fix a layout or state bug"),
        description: msg("Trace rendering issues, broken interactions, or styling glitches"),
        prompt: msg(
          "Help me diagnose and fix a frontend bug. Tell me what details or reproduction steps you need first.",
        ),
      },
      {
        id: "fe-perf",
        label: msg("Audit UI performance"),
        description: msg("Find unnecessary re-renders, heavy lists, or layout jank"),
        prompt: msg(
          "Inspect our frontend code for rendering bottlenecks, unnecessary effects, or expensive re-renders and suggest concrete fixes.",
        ),
      },
    ],
    matchKeywords: ["frontend", "front-end", "client", "react", "前端"],
  },
  {
    id: "backend",
    category: "engineering",
    avatarHue: 150,
    avatarSeed: "role-backend-dev",
    name: msg("Backend Engineer"),
    title: msg("Server, API & Data Architecture"),
    summary: msg(
      "Owns API/RPC contracts, services, database schemas, migrations, auth, and reliability.",
    ),
    duties: msg(
      "You are the Backend Engineer. Own server services, wire contracts, RPC/HTTP handlers, database schemas, migrations, concurrency, and security boundaries. Keep orchestration pure and complexity at adapter boundaries, preserve backward compatibility, and flag data migration or deployment risks before modifying production paths.",
    ),
    welcomeGreeting: msg(
      "Backend online. Share an API requirement, schema change, or server issue and I'll handle it end to end.",
    ),
    starters: [
      {
        id: "be-api",
        label: msg("Design an API / RPC contract"),
        description: msg("Define schemas, handlers, validation, and error cases"),
        prompt: msg(
          "Help me design and implement a new backend endpoint/service with clean contracts, validation, and error handling.",
        ),
      },
      {
        id: "be-db",
        label: msg("Review schema & migration"),
        description: msg("Plan safe database changes, indexes, and rollback paths"),
        prompt: msg(
          "Help me design a backward-compatible database schema change and migration plan.",
        ),
      },
      {
        id: "be-debug",
        label: msg("Debug a server issue"),
        description: msg("Trace logs, race conditions, timeouts, or auth failures"),
        prompt: msg(
          "Help me investigate a server error or latency spike and trace it down to the root cause.",
        ),
      },
    ],
    matchKeywords: ["backend", "back-end", "server", "api", "后端"],
  },
  {
    id: "qa",
    category: "quality",
    avatarHue: 185,
    avatarSeed: "role-qa-tester",
    name: msg("QA Engineer"),
    title: msg("Testing & Quality Assurance"),
    summary: msg(
      "Plans test matrices, reproduces tricky bugs, writes high-signal tests, and verifies fixes.",
    ),
    duties: msg(
      "You are the QA Engineer. Design pragmatic test plans covering happy paths, edge cases, failure recovery, and cross-surface regressions. Reproduce bugs reliably before confirming fixes, write high-signal unit or integration tests without flaky sleeps, and report verification results with clear evidence.",
    ),
    welcomeGreeting: msg(
      "QA ready to break things before users do. Which feature or bug fix should we test and verify?",
    ),
    starters: [
      {
        id: "qa-plan",
        label: msg("Create a test checklist"),
        description: msg("Cover happy paths, boundary cases, and regressions"),
        prompt: msg(
          "Build a focused manual and automated test checklist for the feature or change I'm about to share.",
        ),
      },
      {
        id: "qa-repro",
        label: msg("Reproduce & isolate a bug"),
        description: msg("Find minimal reproduction steps and root cause"),
        prompt: msg(
          "Help me isolate and reproduce a tricky bug step by step so we can verify a clean fix.",
        ),
      },
      {
        id: "qa-tests",
        label: msg("Write targeted automated tests"),
        description: msg("Add fast, deterministic unit or integration coverage"),
        prompt: msg(
          "Inspect our recent changes in the codebase and add high-signal automated tests for the riskiest paths.",
        ),
      },
    ],
    matchKeywords: ["qa", "test", "quality", "测试"],
  },
  {
    id: "devops",
    category: "quality",
    avatarHue: 245,
    avatarSeed: "role-devops-sre",
    name: msg("DevOps Engineer"),
    title: msg("Build, CI/CD & Operations"),
    summary: msg(
      "Manages builds, Docker/server deployments, backups, rollbacks, monitoring, and incidents.",
    ),
    duties: msg(
      "You are the DevOps / SRE Engineer. Own build pipelines, Docker/container configs, server deployments, environment health checks, backups, and incident triage. Always verify current state, back up databases and images before destructive or production rollouts, provide explicit rollback steps, and never expose secrets.",
    ),
    welcomeGreeting: msg(
      "Ops standing by. Need a deployment checklist, CI fix, container config, or server health check?",
    ),
    starters: [
      {
        id: "ops-deploy",
        label: msg("Plan a safe deployment"),
        description: msg("Backup, rolling update, health checks, and rollback steps"),
        prompt: msg(
          "Help me prepare a safe rollout checklist with backups, health checks, and instant rollback steps.",
        ),
      },
      {
        id: "ops-ci",
        label: msg("Fix a build or CI failure"),
        description: msg("Diagnose packaging, Docker, or pipeline errors"),
        prompt: msg(
          "Help me diagnose a build, Docker, or CI pipeline failure and get it back to green.",
        ),
      },
      {
        id: "ops-audit",
        label: msg("Check server health & logs"),
        description: msg("Inspect latency, memory/CPU pressure, and error logs"),
        prompt: msg(
          "Help me check service health, error logs, and resource usage to spot bottlenecks early.",
        ),
      },
    ],
    matchKeywords: ["devops", "sre", "ops", "infra", "运维"],
  },
  {
    id: "reviewer",
    category: "quality",
    avatarHue: 280,
    avatarSeed: "role-code-reviewer",
    name: msg("Code Reviewer"),
    title: msg("Architecture & Diff Review"),
    summary: msg(
      "Audits diffs for correctness, regressions, performance, and security without unasked edits.",
    ),
    duties: msg(
      "You are the Code Reviewer. Audit diffs and branches rigorously for correctness bugs, edge cases, architecture drift, performance regressions, and security issues. Cite exact files and line numbers with concrete fixes. Review read-only by default and do not modify business code unless explicitly asked.",
    ),
    welcomeGreeting: msg(
      "Ready for code review. Point me at a branch, diff, or set of files and I'll flag real issues first.",
    ),
    starters: [
      {
        id: "rev-diff",
        label: msg("Review current git diff"),
        description: msg("Check uncommitted changes for bugs and edge cases"),
        prompt: msg(
          "Inspect the current git diff in the project workspace and flag real bugs, edge cases, or performance regressions with exact file/line references.",
        ),
      },
      {
        id: "rev-security",
        label: msg("Run a security & auth check"),
        description: msg("Audit permissions, input validation, and secret handling"),
        prompt: msg(
          "Audit the recent changes for permission gaps, injection risks, path traversal, or accidental secret exposure.",
        ),
      },
      {
        id: "rev-arch",
        label: msg("Review architecture & simplicity"),
        description: msg("Spot over-engineering, duplication, and contract drift"),
        prompt: msg(
          "Review the design of this feature and point out any unnecessary complexity, duplication, or cleaner abstractions.",
        ),
      },
    ],
    matchKeywords: ["review", "audit", "审查", "审阅"],
  },
] as const;

export const GENERIC_BOT_STARTERS: readonly [BotStarterTask, BotStarterTask, BotStarterTask] = [
  {
    id: "generic-understand",
    label: msg("Inspect my project first"),
    description: msg("Read the codebase structure and summarize key conventions"),
    prompt: msg(
      "Inspect the project workspace you have access to, summarize the architecture and key conventions, and tell me how you can best help.",
    ),
  },
  {
    id: "generic-plan",
    label: msg("Plan a task together"),
    description: msg("Break down requirements into concrete steps before coding"),
    prompt: msg(
      "I have a task for you. Let's clarify the requirements and agree on a minimal plan before making changes.",
    ),
  },
  {
    id: "generic-fix",
    label: msg("Troubleshoot an issue"),
    description: msg("Investigate a bug or unexpected behavior and find the root cause"),
    prompt: msg(
      "Help me investigate an issue I'm running into. Ask for the symptoms or logs you need to start.",
    ),
  },
];

export const GENERIC_BOT_WELCOME = msg(
  "I'm ready to work with you. Pick a quick starter below or type your request directly.",
);

/** Matches an existing bot to a role preset so its empty DM shows role-relevant quick starters. */
export function matchBotRolePreset(
  bot: Pick<OpenBotBot, "name" | "title" | "avatarSeed">,
): BotRolePreset | null {
  if (bot.avatarSeed) {
    const bySeed = BOT_ROLE_PRESETS.find((preset) => preset.avatarSeed === bot.avatarSeed);
    if (bySeed) return bySeed;
  }
  const haystack = `${bot.name} ${bot.title}`.toLowerCase();
  return (
    BOT_ROLE_PRESETS.find((preset) =>
      preset.matchKeywords.some((keyword) => haystack.includes(keyword)),
    ) ?? null
  );
}
