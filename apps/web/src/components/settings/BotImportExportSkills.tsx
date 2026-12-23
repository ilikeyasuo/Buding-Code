import { T, useGT, Var } from "gt-react";
import {
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  ExternalLinkIcon,
  FileTextIcon,
  FolderOpenIcon,
} from "lucide-react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { formatBytes } from "../../lib/formatBytes";
import { MemberAvatar } from "../channels/ChannelAvatar";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { toastManager } from "../ui/toast";

export type BotImportSource = "hermes-agent" | "grok-bot";
export type BotImportSetup = "folder" | "agent" | "command" | "skill";

export const GROK_BOT_EXPORT_URL = "https://x.ai/bot/pOUBH2kQK8CKvM7nW8stG";
export const HERMES_EXPORT_SKILL_ID = "openbot-hub/openbot/resources/agent-import/hermes-agent";
export const HERMES_SKILL_COMMAND = `/skills install ${HERMES_EXPORT_SKILL_ID}`;
export const AGENT_IMPORT_PROMPT = "Export my agents for OpenBot";
export const HERMES_EXPORT_PROMPT = "/openbot-export";
export const AGENT_IMPORT_EXPORT_AGENT_NAME = "OpenBot export";
export const EXPORT_SKILL_FILE = "SKILL.md";
export const EXPORT_SKILL_ID = "openbot-export";

const SETUP_STORAGE_KEYS: Record<BotImportSource, string> = {
  "grok-bot": "openbot.agent-import.setup",
  "hermes-agent": "openbot.agent-import.hermes-setup",
};

export function setupsForSource(
  source: BotImportSource,
  canReadFolder: boolean,
): readonly BotImportSetup[] {
  if (source === "grok-bot") return ["agent", "skill"];
  return canReadFolder ? ["folder", "command", "skill"] : ["command", "skill"];
}

export function readStoredImportSetup(
  source: BotImportSource,
  canReadFolder: boolean,
): BotImportSetup {
  const setups = setupsForSource(source, canReadFolder);
  const fallback = setups[0] ?? "skill";
  try {
    const stored = window.localStorage.getItem(SETUP_STORAGE_KEYS[source]);
    return setups.find((setup) => setup === stored) ?? fallback;
  } catch {
    return fallback;
  }
}

export function writeStoredImportSetup(source: BotImportSource, setup: BotImportSetup): void {
  try {
    window.localStorage.setItem(SETUP_STORAGE_KEYS[source], setup);
  } catch {}
}

export function openExternalLink(url: string): void {
  if (window.desktopBridge?.openExternal) {
    void window.desktopBridge.openExternal(url);
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

export function downloadSkillFile(content: string): void {
  const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = EXPORT_SKILL_FILE;
  anchor.click();
  URL.revokeObjectURL(url);
}

const HERMES_LOGO_PATH =
  "M520 106C512 106 503 106 502 107C496 107 491 108 488 108C482 109 466 111 462 112C461 112 459 113 457 113C455 114 452 114 451 114C450 115 447 115 446 116C438 117 424 120 421 121C420 122 419 122 418 122C418 122 417 122 416 122C415 123 413 123 411 124C407 125 406 125 402 126C400 127 398 127 397 127C394 128 391 130 386 131C384 132 381 133 380 133C379 133 378 134 378 134C377 134 375 135 373 136C371 136 369 137 369 137C368 138 366 138 364 139C363 139 361 140 360 141C359 141 354 143 350 145C331 153 295 171 285 178C285 178 282 180 279 182C272 187 265 191 262 193C261 194 259 195 257 196C254 199 239 210 237 212C226 221 219 227 211 236C204 242 196 251 194 254C194 255 192 257 191 258C188 263 181 273 177 280C171 291 160 314 157 320C157 321 156 323 156 323C156 323 156 323 156 324C156 324 155 326 154 329C153 332 151 340 149 346C148 347 147 352 146 355C145 360 143 367 143 368C143 369 143 369 143 370C143 370 142 372 142 374C142 375 141 379 141 383C140 388 140 390 140 405C140 420 140 423 142 432C143 439 145 446 147 453C148 454 148 455 148 455C148 455 150 458 152 462C154 468 156 470 159 475C161 478 166 484 171 489C174 492 177 494 177 494C177 495 179 496 181 497C188 503 202 511 209 512C209 513 211 513 213 514C219 516 224 517 224 517C225 517 225 516 224 516C222 515 217 511 214 509C212 507 210 504 209 502C206 498 201 489 200 486C199 485 199 483 198 482C198 481 197 480 197 480C197 479 195 474 194 471C193 468 193 467 194 467C194 467 195 468 196 471C201 480 208 489 217 497C223 502 231 509 232 509C233 509 233 510 233 510L235 511L234 516C234 521 233 528 232 542C232 546 231 552 231 555C231 557 230 561 230 563C230 566 229 571 229 575C229 579 228 584 228 587C227 589 227 592 227 593C227 594 227 598 227 601C226 610 225 616 224 621C224 627 223 636 222 639C222 643 221 652 220 656C220 662 219 670 219 671C218 671 218 673 218 675C217 681 217 685 216 690C216 693 215 697 215 699C215 700 214 702 214 702C214 703 214 704 214 706C213 708 213 711 211 718C211 720 211 722 210 724C210 725 210 727 209 729C209 731 208 733 208 734C206 745 200 758 196 764C190 771 184 775 178 777C174 778 162 777 158 776C151 774 148 772 142 766C135 759 132 751 129 738C129 733 129 718 130 713C131 705 132 702 136 694C138 691 139 688 139 688C138 688 130 697 127 701C125 703 124 705 124 706C123 707 120 712 120 712C120 712 119 713 119 713C117 716 114 725 113 731C111 740 111 741 111 753C111 765 111 768 112 774C114 781 115 783 118 790C122 798 128 805 134 811C139 815 141 816 146 819C152 822 154 822 162 824C169 825 177 825 188 823C192 822 202 817 207 814C211 812 211 812 213 811C226 802 237 790 244 776C247 772 248 768 250 766C250 765 251 764 251 764C252 764 252 764 251 768C250 774 248 784 247 785C247 785 246 786 246 786C246 787 246 788 246 788C245 789 245 790 245 791C243 794 238 804 236 807C232 813 230 815 224 821C214 832 205 837 193 840C189 841 176 841 172 840C168 839 158 836 157 836C157 835 156 835 156 835C155 835 146 831 143 829C138 826 135 824 130 819C123 812 119 807 115 799C113 796 113 794 111 789C109 784 108 779 107 773C107 771 107 769 106 768C106 768 106 766 106 765C106 765 106 764 106 763C106 763 105 763 105 763C105 765 105 786 105 789C106 790 106 792 106 793C106 798 109 807 111 814C112 819 118 831 120 834C123 837 128 843 130 846C137 853 149 861 159 866C161 867 163 868 163 868C163 868 164 868 166 869C167 870 171 871 174 872C177 873 180 874 180 874C180 875 181 875 181 875C182 875 183 875 184 875C184 875 186 876 187 876C191 877 191 877 191 882C192 887 192 891 194 895C198 906 206 915 217 921C220 923 221 923 223 923C223 923 224 924 225 924C226 925 228 925 231 926C234 927 235 927 245 927C255 927 255 927 259 926C264 925 266 924 271 922C284 916 296 903 302 890C305 885 306 884 305 888C305 892 303 899 302 903C301 908 297 919 295 924C287 944 280 974 268 1062C265 1066 261 1070 259 1071L258 1072L359 1072C362 1071 375 1064 379 1058C382 1050 383 1048 385 1052C385 1052 385 1054 385 1056C385 1057 384 1063 382 1065C380 1067 377 1070 377 1071L376 1072L380 1072L380 1071C381 1069 384 1066 386 1062C387 1055 387 1055 390 1054C392 1053 394 1052 394 1051C396 1050 396 1053 395 1060C394 1063 394 1066 392 1069L391 1072L405 1072L406 1070C407 1069 408 1067 409 1066C410 1065 411 1063 412 1060C418 996 430 944 435 940C440 935 443 933 443 935C443 938 442 938 441 941C438 946 431 965 416 1065L410 1072L434 1072L435 1070C438 1067 444 1055 450 994C452 975 456 955 458 950C465 942 468 939 472 935C477 931 480 929 481 929C482 929 482 930 482 931C482 933 481 934 480 936C479 937 478 939 478 939C477 941 475 943 476 944C476 944 476 944 476 943C496 930 517 918 538 907C548 901 559 895 569 889C575 885 589 874 597 877C596 878 594 880 592 881C586 886 562 910 558 915C554 920 550 925 549 927C542 937 534 947 525 968C517 1036 509 1066 507 1069L504 1072L526 1072L526 1072C529 1065 532 1037 535 978C542 943 549 930 559 918C571 903 588 891 605 883C623 874 642 869 661 866C642 869 623 881 608 893L590 910C581 920 573 928 567 940C560 952 555 1031 552 1070C551 1071 551 1071 551 1072C551 1072 550 1072 550 1072L571 1072C574 996 586 942 599 928C614 913 632 899 651 889C679 874 712 876 744 885C779 895 810 930 817 1057L819 1072L829 1072C829 1069 828 1064 828 1060C818 918 782 881 733 870C726 868 718 867 711 866C709 866 708 866 707 866C706 865 707 865 710 865C711 865 716 865 721 865C730 866 733 866 740 867C741 867 743 868 745 868C761 870 776 877 788 887C795 892 801 897 806 903C813 913 820 922 825 933C831 948 834 1028 836 1072L844 1072C843 1063 843 1008 848 955C854 944 864 938 872 931C881 924 889 915 894 904C900 894 908 871 910 853C912 843 912 833 913 822C913 809 913 799 912 784C910 765 907 746 903 727C899 710 895 691 890 674C890 673 889 672 889 672C889 671 889 670 889 669C889 668 888 666 888 665C887 663 887 661 886 660C886 659 886 657 885 657C885 656 885 653 884 651C883 649 882 646 882 645C882 643 881 642 881 641C881 641 880 639 880 638C880 636 879 633 878 631C878 629 877 627 877 627C877 626 877 625 876 624C876 624 876 622 875 621C875 619 874 617 874 616C874 615 873 614 873 613C873 612 872 610 872 609C872 608 871 606 871 604C870 603 870 601 870 600C869 598 867 589 866 587C866 586 866 585 865 583C864 578 863 577 862 570C861 566 860 563 860 562C860 562 860 561 860 560C859 559 859 557 858 555C858 553 858 551 857 551C857 550 857 549 857 548C856 547 856 545 856 543C854 538 854 536 853 533C853 532 853 531 853 530C852 530 852 528 852 527C851 523 850 519 849 517C849 513 847 508 847 506C847 505 846 503 846 502C846 501 845 498 845 497C844 495 844 493 844 491C843 490 843 488 842 486C842 485 842 483 841 482C841 481 841 479 840 477C840 475 839 472 839 469C838 466 837 463 837 462C837 462 837 460 836 458C835 451 835 448 834 447C834 446 834 442 832 437C832 435 832 432 831 430C831 428 830 426 830 425C830 425 830 423 830 423C830 422 829 420 829 419C827 412 827 412 827 411C827 410 827 409 827 407C826 405 826 403 825 401C825 399 825 397 824 395C824 394 823 391 823 389C822 385 821 381 821 380C821 379 821 378 821 378C821 377 820 376 820 375C820 374 819 372 819 370C818 369 818 367 818 366C817 366 817 364 817 363C816 361 812 346 811 343C811 343 811 342 810 341C810 340 809 337 808 334C807 331 806 329 806 328C805 327 804 323 802 318C800 313 799 310 798 308C798 308 797 305 796 303C794 298 792 293 791 290C791 289 790 288 790 288C790 288 790 287 789 286C789 285 788 283 787 281C785 276 784 274 779 264C774 253 772 250 767 240C764 237 762 233 762 232C761 231 758 226 756 224C756 223 755 222 755 221C753 219 745 209 742 205C740 203 737 199 735 197C730 192 717 179 708 172C701 166 692 159 690 158C689 157 687 156 684 154C673 146 660 140 647 134C642 131 640 131 636 129C633 128 631 127 630 127C629 127 627 126 625 125C623 124 621 124 620 124C620 123 615 122 606 119C596 116 594 116 587 114C579 112 576 111 568 110C567 110 564 109 562 109C560 109 558 108 557 108C557 108 554 108 553 108C544 106 535 106 520 106Z";

const GROK_LOGO_PATHS = [
  "M9.26905 15.284 17.2479 9.36086c.3912-.29039.9502-.17712 1.1366.27392.981 2.37872.5427 5.23732-1.409 7.20012-1.9517 1.9627-4.6673 2.3931-7.1494 1.4128L7.1146 19.5102c3.8891 2.6732 8.6117 2.0121 11.5628-.9577 2.3408-2.354 3.0658-5.5628 2.3879-8.4564l.0061.0062c-.983-4.25087.2417-5.94997 2.7504-9.424387L24 .428711l-3.3013 3.319949v-.0103L9.267 15.2861",
  "M7.62249 16.7237c-2.79136-2.6815-2.31009-6.8315.07168-9.22465 1.76124-1.77119 4.64683-2.49408 7.16583-1.43137l2.7053-1.2563c-.4874-.35424-1.112-.73525-1.8288-1.00299-3.2399-1.34075-7.1187-.67347-9.75237 1.97302-2.53332 2.54763-3.32998 6.46489-1.96194 9.80749 1.02193 2.4982-.6533 4.2652-2.34082 6.0488C1.08337 22.2699.483318 22.9022 0 23.5716l7.62045-6.8459",
] as const;

export function HermesLogo({ className }: { readonly className?: string }) {
  return (
    <svg viewBox="0 0 1024 1024" aria-hidden className={className}>
      <rect width="1024" height="1024" rx="245" className="fill-muted" />
      <path d={HERMES_LOGO_PATH} className="fill-foreground" />
    </svg>
  );
}

export function GrokLogo({ className }: { readonly className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className={className} fill="currentColor">
      {GROK_LOGO_PATHS.map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

export const GROK_BOT_EXPORT_SKILL_MARKDOWN = `---
name: openbot-export
description: Export the user's Grok Bot agents into one .zip file that OpenBot imports, with instructions, avatars, skills, routines, memories, group chats, and optional workspace files. Use when the user asks to export, move, or migrate their agents to OpenBot.
example-prompt: Export my agents for OpenBot
---

# Export agents for OpenBot

Make one \`.zip\` file that the user opens in OpenBot at **Server settings → Import**. OpenBot reads
it on the user's computer. Nothing is uploaded. The format is strict: OpenBot rejects the whole
file when the manifest is invalid, so follow the format below exactly.

## Workflow

1. **Find the agents.** List every agent the user has in Grok Bot. For each agent, collect:
   - name, one-line role (title), and full instructions or system prompt;
   - avatar image;
   - skills: each skill folder with its \`SKILL.md\` and the files it uses;
   - scheduled tasks: name, prompt, every schedule of the task, time zone, and whether it is on;
   - tasks that start on an event, such as a webhook, an email, or a new message: name, prompt, and
     what starts it (see Schedules);
   - chats: read them only to write memories (step 3);
   - workspace files, only if the user agrees (step 2).

   Do not export the agent that runs this skill. It exists only to make the export, so leave it out
   of the agent list and out of \`openbot-import.json\`, even when the user asks for all agents. Also
   leave this skill (\`openbot-export\`) out of every agent's skills.

   Also list every group chat, where several agents talk together. OpenBot imports a group chat as a
   channel. For each group chat, collect:
   - name, one-line topic (title), and its shared instructions;
   - the agents in it, and the lead agent if it has one;
   - scheduled tasks of the group chat, as for agents;
   - its messages: read them only to write memories (step 3).

   If you cannot read a part, tell the user what you could not export. Do not guess its contents.

2. **Ask about files.** Show the list of agents, the group chats, and the total size of the
   workspace files. Ask: "Include workspace files? (yes / no)". Also ask whether to export all agents
   and group chats or only some. Wait for the answer before you continue. Export every group chat,
   including one with only one other agent. Leave one out only when none of its agents are exported.

   Leave out folders that a tool makes again from the other files, and do not count them in the
   size: \`node_modules\`, \`.git\`, \`.venv\`, \`venv\`, \`__pycache__\`, \`.pytest_cache\`, \`.mypy_cache\`,
   \`.next\`, \`.nuxt\`, \`dist\`, \`build\`, \`target\`, \`.gradle\`, \`.cache\`, and \`coverage\`. Also leave out
   \`.DS_Store\` files. When a folder with one of these names holds the user's own work, ask before
   you leave it out.

3. **Write memories.** From each agent's chats, write at most 50 short facts that the agent must
   keep: user preferences, names, recurring tasks, decisions, and open work. One fact per memory,
   500 characters or fewer, written as a statement ("The user reports in EUR."). Do not copy
   whole messages. Do not include secrets. For each group chat, write at most 32 facts the same way.

4. **Remove secrets.** Do not export \`.env\` files, private keys, API keys, tokens, passwords, or
   cookies, in files or in instructions. Replace a secret in instructions with
   \`<ask the user for …>\`. OpenBot rejects the archive if it contains a file named \`.env*\` or
   \`*private*key*\`, or a nested archive (\`.zip\`, \`.tar\`, \`.gz\`, \`.7z\`, \`.rar\`), so leave those out.

5. **Build the folder** (see Format) and write \`openbot-import.json\` last.

   OpenBot puts the files of \`agents/<key>/files/\` in \`imported/\` in the agent's workspace. In
   instructions and routine instructions, change each absolute path to a file that you export to
   its new place: \`/workspace/notes/plan.md\` becomes \`imported/notes/plan.md\` when the file is at
   \`agents/<key>/files/notes/plan.md\`. Keep a path to a file that you do not export, and tell the
   user about it in step 7.

6. **Check it** with the checklist below. Then zip the folder contents into
   \`~/Downloads/.openbot-export-<YYYY-MM-DD>.zip.part\`. When the zip is complete, rename it to
   \`~/Downloads/openbot-export-<YYYY-MM-DD>.zip\`. The rename replaces an older export with the
   same name in one step, so OpenBot never reads a half-written file.

7. **Tell the user**, only after the rename, the path, the number of agents and group chats, and
   anything you left out or changed: each task that starts on an event, with what starts it, and
   each path that you kept. Tell them to open OpenBot, go to **Server settings → Import**, and choose
   the file.

## Format

\`\`\`
openbot-import.json
agents/<key>/avatar.png                 optional; PNG, JPEG, or WebP, 512 KB or less
agents/<key>/skills/<skill>/SKILL.md    one folder for each skill
agents/<key>/files/…                    optional workspace files
\`\`\`

\`<key>\` is a short unique ID for the agent: lowercase letters, digits, and hyphens, such as
\`research\` or \`sales-outbound\`. It has 64 characters or fewer, and it does not start or end with a
hyphen. When you make a key from a long agent name, keep only the first words. All paths for an
agent must start with \`agents/<key>/\`.

\`openbot-import.json\`:

\`\`\`json
{
  "format": "openbot-agent-import",
  "version": 1,
  "source": { "app": "grok-bot", "exportedAt": "2026-09-23T10:00:00Z" },
  "agents": [
    {
      "key": "research",
      "name": "Research",
      "title": "Market research analyst",
      "description": "You find sources, compare competitors, and write short cited briefs…",
      "avatar": "agents/research/avatar.png",
      "skills": ["agents/research/skills/web-brief"],
      "routines": [
        {
          "name": "Morning digest",
          "instruction": "Summarize yesterday's news about our competitors.",
          "active": true,
          "timezone": "Europe/Warsaw",
          "schedule": { "kind": "weekdays", "time": "08:30" }
        }
      ],
      "memories": ["The user reports in EUR.", "Competitors to watch: Acme, Globex."],
      "files": "agents/research/files"
    }
  ],
  "channels": [
    {
      "key": "market-desk",
      "name": "Market desk",
      "title": "Weekly competitor review",
      "instructions": "Research finds the news, Sales says what it means for open deals.",
      "members": ["research", "sales-outbound"],
      "lead": "research",
      "routines": [
        {
          "name": "Friday review",
          "instruction": "Review this week's competitor news and agree on three actions.",
          "active": true,
          "timezone": "Europe/Warsaw",
          "schedule": { "kind": "weekly", "weekday": 5, "time": "15:00" }
        }
      ],
      "memories": ["The user wants actions, not summaries."]
    }
  ]
}
\`\`\`

\`channels\` is optional. Leave it out, or use \`[]\`, when there are no group chats.

Field rules:

| Field | Rule |
| --- | --- |
| \`name\` | Required. 80 characters or fewer. |
| \`title\` | Optional. 120 characters or fewer. |
| \`description\` | Required. The agent's instructions, 2,000 characters or fewer. If they are longer, write the full text to \`agents/<key>/files/INSTRUCTIONS.md\`, set \`files\`, and put a summary here that tells the agent to read \`imported/INSTRUCTIONS.md\`. |
| \`avatar\` | Path or \`null\`. |
| \`skills\` | Up to 32 folder paths. Each folder has \`SKILL.md\` at its root, which starts with YAML frontmatter that has \`name\` (80 characters or fewer) and \`description\`. Each skill folder is 10 MB and 200 files or fewer. |
| \`routines\` | Up to 64. \`name\` is 80 characters or fewer. \`instruction\` is the prompt that runs. \`timezone\` is an IANA name, such as \`America/New_York\`. |
| \`memories\` | Up to 64 strings, 500 characters or fewer each. |
| \`files\` | Folder path or \`null\`. OpenBot copies it to \`imported/\` in the agent's workspace. |

Channel field rules:

| Field | Rule |
| --- | --- |
| \`key\` | Required. The same rules as an agent key, and unique among the channels. |
| \`name\` | Required. 80 characters or fewer. |
| \`title\` | Optional. 120 characters or fewer. |
| \`instructions\` | Optional. The group chat's shared instructions, 2,000 characters or fewer. |
| \`members\` | Required. The \`key\` of each agent in the group chat. Use only agents in this export, at least one. Count every agent in the group chat, including the agent it is named after. Never the agent that runs this skill. |
| \`lead\` | Optional. The \`key\` of one member, or \`null\`. |
| \`routines\` | Up to 64, in the same shape as agent routines. |
| \`memories\` | Up to 32 strings, 500 characters or fewer each. |

A channel has no folder in the archive. Up to 100 channels.

The whole archive must have 200,000 files or fewer. It has no size limit, but the computer that
imports it needs free disk space for the workspace files.

### Schedules

Use one of these shapes. Times are 24-hour \`HH:MM\` in the routine's time zone. Days of the week are
0 (Sunday) to 6 (Saturday). A schedule cannot run more often than every 3 minutes.

| Schedule | JSON |
| --- | --- |
| Every hour at minute 15 | \`{ "kind": "hourly", "minute": 15 }\` |
| Every day | \`{ "kind": "daily", "time": "09:00" }\` |
| Monday to Friday | \`{ "kind": "weekdays", "time": "09:00" }\` |
| Every week | \`{ "kind": "weekly", "weekday": 1, "time": "09:00" }\` |
| Every month | \`{ "kind": "monthly", "day": 1, "time": "09:00" }\` |
| Every N minutes, hours, or days | \`{ "kind": "interval", "amount": 30, "unit": "minutes" }\` |
| One time, on one date | \`{ "kind": "once", "date": "2026-12-24", "time": "09:00" }\` |
| Cron expression | \`{ "kind": "custom", "expression": "0 9 * * 1-5" }\` |

A task that runs only one time uses \`once\`, with its date as \`YYYY-MM-DD\`. Do not write it as a cron
expression: a cron expression with a fixed day and month runs again each year. Keep the task also
when its time has passed, and set \`"active": false\` on it: OpenBot does not import an active one-time
routine whose time has passed.

When a schedule does not fit a shape, use \`custom\` with a cron expression. OpenBot skips a routine
with an invalid schedule and tells the user; the rest of the agent still imports.

A routine has one schedule. When a task has more than one schedule, make one routine for each
schedule, with the same instruction, time zone, and on or off state. Add a number to each name,
such as \`Gmail check (1/3)\`, and shorten the name if necessary to keep it 80 characters or fewer. Do
not merge schedules into one, and do not leave one out.

A task that starts on an event, such as a webhook, an email, or a new message, has no schedule. Do
not put it in \`routines\`, and do not make up a schedule for it. For an agent, write each such task
to \`agents/<key>/files/EVENT-TASKS.md\`, with its name, what starts it, and its full prompt, and set
\`files\`. Do not write webhook addresses with keys, or other secrets. For a group chat, tell the user
about each such task in step 7.

## Checklist

- [ ] \`openbot-import.json\` is at the root of the zip, not inside a subfolder you added by mistake.
- [ ] \`format\` is \`openbot-agent-import\` and \`version\` is \`1\`.
- [ ] Each \`key\` is unique and 64 characters or fewer, and each path starts with \`agents/<key>/\`.
- [ ] Each skill folder has \`SKILL.md\` with frontmatter.
- [ ] The agent that runs this skill is not in \`openbot-import.json\`.
- [ ] No agent has an \`openbot-export\` skill folder.
- [ ] Every group chat is in \`channels\`, unless none of its agents are exported.
- [ ] Each channel has at least one \`members\` entry, each member is an agent \`key\` in this export, and
      \`lead\` is one of the members or \`null\`.
- [ ] Each schedule of each task is a routine, and no routine has a made-up schedule for a task
      that starts on an event.
- [ ] Each task that runs only one time uses \`once\`, not a cron expression, and has \`"active": false\`
      when its time has passed.
- [ ] No secrets, \`.env\` files, keys, or nested archives.
- [ ] No folders that a tool makes again, such as \`node_modules\`, \`.git\`, \`.venv\`, \`dist\`, or \`build\`.
- [ ] Workspace files are included only if the user said yes. \`INSTRUCTIONS.md\` and
      \`EVENT-TASKS.md\` are not workspace files.
`;

export const HERMES_AGENT_EXPORT_SKILL_MARKDOWN = `---
name: openbot-export
description: Export the user's Hermes Agent profiles into one .zip file that OpenBot imports, with each profile's persona, memories, skills, and cron jobs. Use when the user asks to export, move, or migrate their Hermes agents to OpenBot.
example-prompt: Export my agents for OpenBot
---

# Export Hermes profiles for OpenBot

Make one \`.zip\` file that the user opens in OpenBot at **Server settings → Import → Hermes Agent**.
OpenBot reads it on the user's computer. Nothing is uploaded. Each Hermes profile becomes one OpenBot
agent. The format is strict: OpenBot rejects the whole file when the manifest is invalid, so follow
the format below exactly.

## Workflow

1. **Find the profiles.** The Hermes folder is \`$HERMES_HOME\`, or \`~/.hermes\` when it is not set.
   When \`$HERMES_HOME\` ends in \`/profiles/<name>\`, the Hermes folder is two levels up.
   - The \`default\` profile is the Hermes folder itself.
   - Each named profile is a folder in \`<Hermes folder>/profiles/\`. Skip \`profiles/.deleted\`.
   - A folder is a profile when it has \`SOUL.md\` or \`config.yaml\`.

   \`hermes profile list\` shows the same list.

2. **Read each profile.** Read only these files:
   - \`SOUL.md\`: the persona. Ignore HTML comments. When only a heading is left, the profile has no
     persona of its own.
   - \`memories/MEMORY.md\` and \`memories/USER.md\`: entries are separated by a line with only \`§\`.
   - \`skills/\`: each folder with a \`SKILL.md\`, at \`skills/<name>/\` or \`skills/<category>/<name>/\`.
     Skip folders whose name starts with \`.\`. Skip each skill whose frontmatter \`name\` is in
     \`skills/.bundled_manifest\` (one \`name:hash\` per line): those come with Hermes. Skip this skill
     (\`openbot-export\`).
   - \`cron/jobs.json\`: \`{"jobs": [...]}\`. Each job has \`name\`, \`prompt\`, \`schedule\`, \`enabled\` and
     \`state\`.

   Do not read \`.env\`, \`auth.json\`, \`state.db\`, \`sessions/\`, \`mcp-tokens/\` or \`vault/\`. They hold
   keys and chat history, which OpenBot does not import from a file.

3. **Ask which profiles.** Show the profiles with their number of memories, skills and cron jobs.
   Ask: "Export all profiles, or only some?" Wait for the answer before you continue.

4. **Map each profile** to one agent in \`openbot-import.json\` (see Format):
   - \`key\`: the profile name, with \`_\` changed to \`-\`. The \`default\` profile has the key \`hermes\`.
   - \`name\`: \`Hermes\` for the \`default\` profile. For a named profile, its name as words with the
     first letter in capitals: \`research-desk\` becomes \`Research desk\`.
   - \`description\`: the persona. When it is longer than 2,000 characters, write the full text to
     \`agents/<key>/files/SOUL.md\`, set \`files\`, and write a short summary here that ends with
     "Read imported/SOUL.md before your first task." With no persona, write one sentence about what
     the profile does from its memories and skills.
   - \`memories\`: each entry, 500 characters or fewer. Split a longer entry into short facts. At most 64.
   - \`skills\`: copy each skill folder to \`agents/<key>/skills/<name>/\`.
   - \`routines\`: one for each cron job (see Schedules). Set \`active\` to \`false\` when \`enabled\` is
     \`false\` or \`state\` is \`paused\`. Skip a job that has a \`script\` or has \`no_agent\` set: it runs a
     script, not the agent. Tell the user which jobs you skipped.

5. **Remove secrets.** Do not copy \`.env\` files, private keys, API keys, tokens, passwords or
   cookies, in files or in text. Replace a secret in a persona or a memory with
   \`<ask the user for …>\`. OpenBot rejects the archive if it contains a file named \`.env*\` or
   \`*private*key*\`, or a nested archive (\`.zip\`, \`.tar\`, \`.gz\`, \`.7z\`, \`.rar\`). A skill that has one
   of these is left out: tell the user. Leave out \`.git\`, \`node_modules\`, \`.venv\`, \`venv\`, and
   \`__pycache__\` folders in a skill: a tool makes them again.

6. **Build the folder** in a new temporary folder outside the Hermes folder (see Format). Write
   \`openbot-import.json\` last.

7. **Check it** with the checklist below. Then zip the folder contents into
   \`~/Downloads/.openbot-export-hermes-<YYYY-MM-DD>.zip.part\`, with \`openbot-import.json\` at the
   root of the zip. Python works everywhere:
   \`python3 -c "import shutil,sys; shutil.make_archive(sys.argv[1], 'zip', sys.argv[2])" <base> <folder>\`
   writes \`<base>.zip\`, so rename it to the \`.zip.part\` name. When the zip is complete, rename it
   to \`~/Downloads/openbot-export-hermes-<YYYY-MM-DD>.zip\`. The rename replaces an older export with
   the same name in one step, so OpenBot never reads a half-written file. Then delete the
   temporary folder.

8. **Tell the user**, only after the rename: the path, the number of agents, and what you left
   out. MCP servers and keys stay in Hermes: to bring the MCP servers too, the user chooses
   **Read this computer** in OpenBot instead. Tell them to open OpenBot, go to
   **Server settings → Import → Hermes Agent**, and choose the file.

## Format

\`\`\`
openbot-import.json
agents/<key>/skills/<skill>/SKILL.md    one folder for each skill
agents/<key>/files/SOUL.md              only for a persona longer than 2,000 characters
\`\`\`

\`<key>\` is lowercase letters, digits and hyphens, 64 characters or fewer, and does not start or end
with a hyphen. Each key is unique. All paths for an agent start with \`agents/<key>/\`.

\`openbot-import.json\`:

\`\`\`json
{
  "format": "openbot-agent-import",
  "version": 1,
  "source": { "app": "hermes-agent", "exportedAt": "2026-10-21T10:00:00Z" },
  "agents": [
    {
      "key": "hermes",
      "name": "Hermes",
      "title": "",
      "description": "You are Hermes, a calm personal assistant. Keep answers short…",
      "avatar": null,
      "skills": ["agents/hermes/skills/daily-brief"],
      "routines": [
        {
          "name": "Morning brief",
          "instruction": "Write my morning brief.",
          "active": true,
          "timezone": "Europe/Warsaw",
          "schedule": { "kind": "custom", "expression": "30 7 * * *" }
        }
      ],
      "memories": ["The user keeps notes in Obsidian.", "The daily brief goes out at 07:30."],
      "files": null
    }
  ]
}
\`\`\`

Field rules:

| Field | Rule |
| --- | --- |
| \`name\` | Required. 80 characters or fewer. |
| \`title\` | Optional. 120 characters or fewer. |
| \`description\` | Required. 2,000 characters or fewer. |
| \`avatar\` | \`null\`. Hermes profiles have no avatar. |
| \`skills\` | Up to 32 folder paths. Each folder has \`SKILL.md\` at its root, which starts with YAML frontmatter that has \`name\` (80 characters or fewer) and \`description\`. Each skill folder is 10 MB and 200 files or fewer. |
| \`routines\` | Up to 64. \`name\` is 80 characters or fewer: the job's \`name\`, or the first words of its prompt. \`instruction\` is the job's \`prompt\`. \`timezone\` is the computer's IANA time zone, such as \`Europe/Warsaw\`. |
| \`memories\` | Up to 64 strings, 500 characters or fewer each. |
| \`files\` | \`agents/<key>/files\` or \`null\`. OpenBot copies it to \`imported/\` in the agent's workspace. |

The whole archive must have 200,000 files or fewer. It has no size limit, but the computer that
imports it needs free disk space for the workspace files.

### Schedules

A Hermes job's \`schedule\` has a \`kind\`:

| Hermes schedule | OpenBot schedule |
| --- | --- |
| \`{"kind": "cron", "expr": "0 9 * * 1-5"}\` | \`{ "kind": "custom", "expression": "0 9 * * 1-5" }\` |
| \`{"kind": "interval", "minutes": 30}\` | \`{ "kind": "interval", "amount": 30, "unit": "minutes" }\`. Use \`hours\` or \`days\` when the minutes divide evenly. |
| \`{"kind": "once", "run_at": "…"}\` | Skip it, and tell the user. |

A schedule cannot run more often than every 3 minutes. OpenBot skips a routine with an invalid
schedule and tells the user; the rest of the agent still imports.

## Checklist

- [ ] \`openbot-import.json\` is at the root of the zip, not inside a subfolder.
- [ ] \`format\` is \`openbot-agent-import\`, \`version\` is \`1\`, and \`source.app\` is \`hermes-agent\`.
- [ ] Each \`key\` is unique and 64 characters or fewer, and each path starts with \`agents/<key>/\`.
- [ ] Each skill folder has \`SKILL.md\` with frontmatter, and no skill is \`openbot-export\`.
- [ ] No skill that comes with Hermes is in the export.
- [ ] No secrets, \`.env\` files, \`auth.json\`, keys or nested archives.
- [ ] No \`.git\`, \`node_modules\`, \`.venv\`, \`venv\` or \`__pycache__\` folders.
`;

export function exportSkillTextFor(source: BotImportSource): string {
  return source === "hermes-agent"
    ? HERMES_AGENT_EXPORT_SKILL_MARKDOWN
    : GROK_BOT_EXPORT_SKILL_MARKDOWN;
}

const GROK_SKILL_BYTES = new TextEncoder().encode(GROK_BOT_EXPORT_SKILL_MARKDOWN).byteLength;
const HERMES_SKILL_BYTES = new TextEncoder().encode(HERMES_AGENT_EXPORT_SKILL_MARKDOWN).byteLength;

export function BotImportGuide({
  source,
  setup,
  onSetupChange,
  onReadFolder,
  folderOnServer,
  onChooseFile,
  error,
}: {
  readonly source: BotImportSource;
  readonly setup: BotImportSetup;
  readonly onSetupChange: (next: BotImportSetup) => void;
  readonly onReadFolder?: (() => void) | undefined;
  readonly folderOnServer: boolean;
  readonly onChooseFile: () => void;
  readonly error?: string | null;
}) {
  const gt = useGT();
  const isHermes = source === "hermes-agent";
  const usesExportZip = setup !== "folder";
  const skillText = exportSkillTextFor(source);
  const skillBytes = isHermes ? HERMES_SKILL_BYTES : GROK_SKILL_BYTES;
  const promptText = isHermes ? HERMES_EXPORT_PROMPT : AGENT_IMPORT_PROMPT;

  const { copyToClipboard: copyCommand, isCopied: commandCopied } = useCopyToClipboard({
    onCopy: () => toastManager.add({ type: "success", title: gt`Command copied` }),
  });
  const { copyToClipboard: copySkill, isCopied: skillCopied } = useCopyToClipboard({
    onCopy: () => toastManager.add({ type: "success", title: gt`Skill copied` }),
  });
  const { copyToClipboard: copyPrompt, isCopied: promptCopied } = useCopyToClipboard({
    onCopy: () => toastManager.add({ type: "success", title: gt`Message copied` }),
  });

  const availableSetups = setupsForSource(source, Boolean(onReadFolder));
  const activeSetup = availableSetups.includes(setup) ? setup : (availableSetups[0] ?? "skill");

  return (
    <section className="space-y-4">
      <header className="space-y-1">
        <div className="flex items-center gap-2">
          {isHermes ? (
            <HermesLogo className="size-5 shrink-0" />
          ) : (
            <GrokLogo className="size-5 shrink-0 text-foreground" />
          )}
          <h3 className="text-sm font-semibold">
            {isHermes ? (
              <T>Move your bots from Hermes Agent</T>
            ) : (
              <T>Move your bots from Grok Bot</T>
            )}
          </h3>
        </div>
        <p className="text-xs text-muted-foreground">
          {isHermes ? (
            !onReadFolder ? (
              <T>
                Each Hermes profile becomes a bot. The export skill in Hermes packs them into one
                .zip file.
              </T>
            ) : folderOnServer ? (
              <T>
                Each Hermes profile becomes a bot. Read the profiles on the server, or let the
                export skill in Hermes pack them into one .zip file.
              </T>
            ) : (
              <T>
                Each Hermes profile becomes a bot. Read the profiles on this computer, or let the
                export skill in Hermes pack them into one .zip file.
              </T>
            )
          ) : (
            <T>
              An export agent in Grok Bot packs names, instructions, avatars, skills, routines,
              memories, and the files you include into one .zip file.
            </T>
          )}
        </p>
      </header>

      {error ? (
        <Alert variant="error" size="compact">
          <AlertTitle>
            <T>The export could not be opened</T>
          </AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}

      <ol className="space-y-4">
        <li className="flex gap-3">
          <span
            aria-hidden
            className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-foreground"
          >
            1
          </span>
          <div className="min-w-0 flex-1 space-y-2.5">
            <p className="text-xs font-medium">
              {!isHermes ? (
                <T>Add the export agent to Grok Bot</T>
              ) : usesExportZip ? (
                <T>Add the export skill to Hermes</T>
              ) : (
                <T>Read the Hermes folder</T>
              )}
            </p>

            <ToggleGroup
              aria-label={
                isHermes ? gt`How to bring the profiles` : gt`How to add the export agent`
              }
              value={[activeSetup]}
              onValueChange={([value]) => {
                const next = availableSetups.find((candidate) => candidate === value);
                if (next && next !== activeSetup) onSetupChange(next);
              }}
            >
              {isHermes && onReadFolder ? (
                <ToggleGroupItem value="folder">
                  {folderOnServer ? <T>Read the server</T> : <T>Read this computer</T>}
                </ToggleGroupItem>
              ) : null}
              {isHermes ? (
                <ToggleGroupItem value="command">
                  <T>Install with a command</T>
                </ToggleGroupItem>
              ) : (
                <ToggleGroupItem value="agent">
                  <T>Install the agent</T>
                </ToggleGroupItem>
              )}
              <ToggleGroupItem value="skill">
                <T>Set it up yourself</T>
              </ToggleGroupItem>
            </ToggleGroup>

            {activeSetup === "folder" && isHermes && onReadFolder ? (
              <div className="space-y-1.5">
                <button
                  type="button"
                  onClick={onReadFolder}
                  className="flex w-full cursor-pointer items-center gap-3 rounded-lg border border-border bg-background px-3 py-2.5 text-left transition-colors hover:bg-accent/50"
                >
                  <FolderOpenIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block text-xs font-medium">
                      <T>Read the Hermes folder</T>
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      <T>
                        Reads <Var>{"~/.hermes"}</Var> and changes nothing in it.
                      </T>
                    </span>
                  </span>
                </button>
                <p className="text-xs text-muted-foreground">
                  <T>
                    You see every item of every profile before anything changes. MCP servers come
                    too, turned off.
                  </T>
                </p>
              </div>
            ) : null}

            {activeSetup === "agent" && !isHermes ? (
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-background px-3 py-2.5">
                  <MemberAvatar
                    id={EXPORT_SKILL_ID}
                    name={AGENT_IMPORT_EXPORT_AGENT_NAME}
                    className="size-8"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block text-xs font-medium">
                      {AGENT_IMPORT_EXPORT_AGENT_NAME}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      <T>Grok Bot agent · has the export skill</T>
                    </span>
                  </span>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => openExternalLink(GROK_BOT_EXPORT_URL)}
                  >
                    <ExternalLinkIcon className="size-3.5" aria-hidden />
                    <T>Open the export agent</T>
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  <T>Install the ready agent from its Grok Bot page. The export leaves it out.</T>
                </p>
              </div>
            ) : null}

            {activeSetup === "command" && isHermes ? (
              <div className="space-y-1.5">
                <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2">
                  <code className="min-w-0 flex-1 overflow-x-auto font-mono text-xs text-foreground">
                    {HERMES_SKILL_COMMAND}
                  </code>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label={commandCopied ? gt`Command copied` : gt`Copy command`}
                    onClick={() => copyCommand(HERMES_SKILL_COMMAND, undefined)}
                  >
                    {commandCopied ? (
                      <CheckIcon className="size-3.5" aria-hidden />
                    ) : (
                      <CopyIcon className="size-3.5" aria-hidden />
                    )}
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  <T>
                    Type it in a Hermes chat. In a terminal, run{" "}
                    <code>{"hermes skills install"}</code> with the same name. Hermes scans the
                    skill before it installs it.
                  </T>
                </p>
              </div>
            ) : null}

            {activeSetup === "skill" ? (
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2.5 rounded-lg border border-border bg-background px-3 py-2.5">
                  <FileTextIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block font-mono text-xs font-medium">{EXPORT_SKILL_FILE}</span>
                    <span className="block text-xs text-muted-foreground">
                      {`${EXPORT_SKILL_ID} · ${formatBytes(skillBytes)}`}
                    </span>
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => copySkill(skillText, undefined)}
                    >
                      {skillCopied ? (
                        <CheckIcon className="size-3.5" aria-hidden />
                      ) : (
                        <CopyIcon className="size-3.5" aria-hidden />
                      )}
                      {skillCopied ? <T>Skill copied</T> : <T>Copy</T>}
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => downloadSkillFile(skillText)}
                    >
                      <DownloadIcon className="size-3.5" aria-hidden />
                      <T>Save file…</T>
                    </Button>
                  </div>
                </div>
                <p className="text-xs text-muted-foreground">
                  {isHermes ? (
                    <T>
                      Save it as <code>{"~/.hermes/skills/openbot-export/SKILL.md"}</code>. Hermes
                      finds it in the next chat. The export leaves it out.
                    </T>
                  ) : (
                    <T>
                      Add this skill to a new agent in Grok Bot, used only for the export. The
                      export leaves it out.
                    </T>
                  )}
                </p>
              </div>
            ) : null}
          </div>
        </li>

        {usesExportZip ? (
          <>
            <li className="flex gap-3">
              <span
                aria-hidden
                className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-foreground"
              >
                2
              </span>
              <div className="min-w-0 flex-1 space-y-1.5">
                <p className="text-xs font-medium">
                  <T>Send it this message</T>
                </p>
                <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2">
                  <span className="min-w-0 flex-1 font-mono text-xs text-foreground">
                    {promptText}
                  </span>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label={promptCopied ? gt`Message copied` : gt`Copy message`}
                    onClick={() => copyPrompt(promptText, undefined)}
                  >
                    {promptCopied ? (
                      <CheckIcon className="size-3.5" aria-hidden />
                    ) : (
                      <CopyIcon className="size-3.5" aria-hidden />
                    )}
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  {isHermes ? (
                    <T>
                      It asks which profiles to export, then saves the .zip file to Downloads. Keys
                      and MCP servers stay in Hermes.
                    </T>
                  ) : (
                    <T>
                      It asks if it can include workspace files, then saves the .zip file to
                      Downloads.
                    </T>
                  )}
                </p>
              </div>
            </li>

            <li className="flex gap-3">
              <span
                aria-hidden
                className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-foreground"
              >
                3
              </span>
              <div className="min-w-0 flex-1 space-y-1.5">
                <p className="text-xs font-medium">
                  <T>Choose the .zip file</T>
                </p>
                <button
                  type="button"
                  onClick={onChooseFile}
                  className="flex w-full cursor-pointer items-center gap-3 rounded-lg border border-border bg-background px-3 py-2.5 text-left transition-colors hover:bg-accent/50"
                >
                  <FolderOpenIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block text-xs font-medium">
                      <T>Choose export file</T>
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      <T>You see its bots before anything changes.</T>
                    </span>
                  </span>
                </button>
              </div>
            </li>
          </>
        ) : null}
      </ol>
    </section>
  );
}
