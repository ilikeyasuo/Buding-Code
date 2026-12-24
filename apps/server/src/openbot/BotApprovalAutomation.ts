import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { OpenBotChannelError } from "@t3tools/contracts/openbotChannels";
import type {
  OpenBotApprovalAutomationAction,
  OpenBotApprovalAutomationResult,
  OpenBotApprovalAutomationSnapshot,
} from "@t3tools/contracts/openbotRuntime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

const APPROVAL_AUTOMATION_FILE = "openbot-approval-automation-v1.json";
const DEFAULT_PLAN_CONTINUATION_LIMIT = 5;

const IDLE_TURN_LIMIT = 2;
const ORIGIN_COUNTS_KEPT = 200;
const NEXT_STEP_ANSWER_MAX = 400;
const UNDONE_WORK_ANSWER_MAX = 1_200;
const REQUEST_CHARACTERS = 2_000;
const CONTEXT_CHARACTERS = 600;
const ANSWER_CHARACTERS = 4_000;
const STEP_LINES = 40;
const STEP_CHARACTERS = 160;
const RESULT_CHARACTERS = 240;
const MISSING_CHARACTERS = 600;

const decodeUnknownJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeUnknownJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// ── Finish Check (ported 1:1 from upstream openbot/src/backend/agent/finish-check.ts) ──

export const FinishCheckResult = Schema.Struct({
  verdict: Schema.Literals(["done", "continue", "user", "blocked", "waiting"]),
  missing: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type FinishCheckResult = typeof FinishCheckResult.Type;

export interface FinishCheckPlanStep {
  readonly text: string;
  readonly status: "pending" | "in_progress" | "completed";
}

export interface FinishCheckPlan {
  readonly explanation: string | null;
  readonly steps: readonly FinishCheckPlanStep[];
}

export interface FinishCheckStep {
  readonly kind: string;
  readonly tool?: string | undefined;
  readonly command?: string | undefined;
  readonly text?: string | undefined;
  readonly failed?: boolean | undefined;
  readonly error?: string | undefined;
  readonly result?: string | undefined;
}

export interface FinishCheckChatLine {
  readonly author: string;
  readonly text: string;
}

export interface FinishCheckInput {
  readonly request: readonly string[];
  readonly context: readonly FinishCheckChatLine[];
  readonly steps: readonly FinishCheckStep[];
  readonly plan: FinishCheckPlan | null;
  readonly answer: string;
  readonly earlierAnswers?: readonly string[];
  readonly earlierGaps?: readonly string[];
  readonly continuations: number;
  readonly awaitsTeammate?: boolean;
}

const oneLine = (text: string) => text.replace(/\s+/gu, " ").trim();
const clip = (text: string, limit: number) =>
  text.length <= limit ? text : `${text.slice(0, limit)}… [${text.length - limit} more characters]`;
const MIDDLE_LEFT_OUT = "\n[… the middle of this answer is left out …]\n";

function answerPart(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const room = limit - MIDDLE_LEFT_OUT.length;
  const end = Math.floor((room * 2) / 5);
  return `${text.slice(0, room - end)}${MIDDLE_LEFT_OUT}${text.slice(-end)}`;
}

export function finishCheckPrompt(input: FinishCheckInput): string {
  const tools = input.steps.filter((step) => step.kind === "tool");
  const shownTools = tools.slice(-STEP_LINES);
  const plan = input.plan?.steps.map((step) => `- [${step.status}] ${oneLine(step.text)}`) ?? [];
  const answer = answerPart(input.answer.trim(), ANSWER_CHARACTERS);
  const stepLine = (step: FinishCheckStep) => {
    const named = [step.tool, step.command]
      .filter((part) => part !== undefined && part.trim() !== "")
      .join(": ");
    const what = oneLine(named || (step.text ?? "tool"));
    const outcome = step.failed
      ? clip(` (failed${step.error ? `: ${oneLine(step.error)}` : ""})`, RESULT_CHARACTERS)
      : step.result
        ? ` → ${clip(oneLine(step.result), RESULT_CHARACTERS)}`
        : "";
    return `- ${clip(what, STEP_CHARACTERS)}${outcome}`;
  };
  return [
    "OpenBot finish check. You check whether an AI agent finished the user's request. You do not do the work, and you do not talk to the user. Answer with one JSON object only.",
    "",
    "The user's request, oldest message first:",
    "<request>",
    ...input.request.map((text) => clip(text.trim(), REQUEST_CHARACTERS)),
    "</request>",
    ...(input.context.length > 0
      ? [
          "",
          "The chat before the request, only to understand it:",
          "<context>",
          ...input.context
            .slice(-6)
            .map(
              (message) => `${message.author}: ${clip(oneLine(message.text), CONTEXT_CHARACTERS)}`,
            ),
          "</context>",
        ]
      : []),
    ...(input.earlierGaps && input.earlierGaps.length > 0
      ? [
          "",
          "What earlier checks said was not done:",
          "<earlier-checks>",
          ...input.earlierGaps.map((gap) => `- ${clip(oneLine(gap), MISSING_CHARACTERS)}`),
          "</earlier-checks>",
        ]
      : []),
    "",
    ...(tools.length === 0
      ? ["The agent used no tools in its last turn."]
      : ["<tool-steps>", ...shownTools.map(stepLine), "</tool-steps>"]),
    ...(plan.length > 0 ? ["", "The agent's plan:", ...plan] : []),
    "",
    ...(input.answer.trim().length === 0
      ? [
          'The agent ended its last turn with no answer to the user. When the tool steps did the whole request, choose "continue" and tell the agent to give the user its answer.',
        ]
      : ["The agent's last answer to the user:", "<answer>", answer, "</answer>"]),
    "",
    `The request continued automatically ${input.continuations} times before this turn.`,
    "",
    "Choose one verdict:",
    '- "done": the answer completes the whole request, or the agent finished all possible work and showed why the remaining goal is impossible.',
    '- "continue": a part of the request is not done and the agent can do it now without the user.',
    '- "user": the agent needs something only the user can give (a choice, missing info, sign-in, approval of an external action).',
    '- "blocked": the agent tried the other ways it has and cannot go on for a reason the user must fix.',
    ...(input.awaitsTeammate
      ? ['- "waiting": the unfinished parts wait for teammate replies first.']
      : []),
    "",
    `JSON shape: {"verdict":"done"|"continue"|"user"|"blocked"${input.awaitsTeammate ? '|"waiting"' : ""},"missing":"for continue only: what is not done, as at most 3 short instructions to the agent"}`,
  ].join("\n");
}

export function finishCheckGap(result: FinishCheckResult): string | null {
  if (result.verdict !== "continue") return null;
  const missing = result.missing?.trim();
  return missing ? clip(missing, MISSING_CHARACTERS) : null;
}

const ROUTINE_ONLY_TOOL_NAME =
  /(?<![A-Za-z0-9])(?:routine_no_update|routine_report_failure)(?![A-Za-z0-9_])/u;

export function namesRoutineOnlyTool(gap: string): boolean {
  return ROUTINE_ONLY_TOOL_NAME.test(gap);
}

// ── Plan Continuation (ported from upstream openbot/src/backend/agent/plan-continuation.ts) ──

const CONTINUE_VERB = "(?:continue|keep going|go on|carry on|move on)";
const WORK_PARTS =
  "(?:steps|work|items|parts|ones|tasks|files|tests|changes|fixes|edits|checks|pages|sections|list|plan)";
const REST_OF_WORK = String.raw`(?:\s+(?:with|to|on)\s+(?:the\s+)?(?:next(?:\s+(?:steps?|ones?|parts?|phases?|items?))?|rest(?:\s+of\s+(?:it|them|the\s+${WORK_PARTS}))?|remaining(?:\s+${WORK_PARTS})?|steps?\s+\d+))?`;
const ASKS_TO_CONTINUE = new RegExp(
  String.raw`^(?:[^?？]*[.!]\s+)?(?:(?:(?:shall|should|can|may)\s+i|(?:do\s+you\s+)?want\s+me\s+to|would\s+you\s+like\s+me\s+to|ok(?:ay)?\s+(?:if\s+i|to))\s+)?${CONTINUE_VERB}${REST_OF_WORK}\s*\?+$`,
  "i",
);
const SENTENCE_CHAR = String.raw`(?:[^.!?\n]|\.(?=\S))`;
const NOT_WAITING = String.raw`(?!${SENTENCE_CHAR}*\b(?:(?:if|when|once|after|unless|until|as\s+soon\s+as)\s+(?:you|your)|get\s+back|once\s+approved|(?:your|the\s+user['’]s)\s+(?:approval|confirmation|permission)|later|tomorrow|next\s+(?:week|month|time)|back\s+in)\b)`;
const NAMES_NEXT_STEP = new RegExp(
  String.raw`(?:\blet me now\b|\bnow let me\b|\bi['’]ll now\b|\bi will now\b|\bnow i(?:['’]ll| will)\b|\bnext,?\s+i(?:['’]ll| will)\b)(?!\s+(?:wait|hold|pause|stop)\b)${NOT_WAITING}[^.!?\n]{0,100}[.:…]?\s*$`,
  "i",
);
const WORK_VERB = String.raw`(?:run|re-?run|check|test|fix|update|edit|write|create|add|build|install|open|read|look|search|inspect|review|verify|start|try|apply|implement|rename|move|refactor|debug|finish|continue|configure|set\s+up|generate|download|compile|patch|query|consult(?!\s+with\b)|fetch|retrieve|pull|call(?!\s+back\b|\s+(?:it|this|that)\s+(?!now\b)[a-z]))`;
const WORK_GERUND = String.raw`(?:(?:re-?)?running(?!\s+(?:late|low|out|behind|into)\b)|checking(?!\s+with\b)|testing|fixing|updating|editing|writing(?!\s+to\b)|creating|adding|building|installing|opening|reading|looking\s+(?:at|into|up|through|for(?!\s+your\b))|searching|inspecting|reviewing|verifying|trying(?!\s+(?:my|our)\b)|applying|implementing|refactoring|debugging|configuring|generating|downloading|compiling|patching|querying|consulting(?!\s+with\b)|fetching|retrieving|pulling)`;
const DASH_PUNCTUATION = String.fromCharCode(0x2013, 0x2014);
const SENTENCE_START = `(?:^|[.!:…${DASH_PUNCTUATION}]\\s+|\\s-\\s+|\\n\\s*)`;
const ANNOUNCES_WORK = new RegExp(
  String.raw`${SENTENCE_START}(?:(?:ok(?:ay)?|now|next|first|then|so)[,:]?\s+)*(?:let\s+me|i['’]ll|i\s+will|i['’]m\s+going\s+to|i\s+am\s+going\s+to)\s+(?:(?:now|first|next|then|also|quickly)\s+)?${WORK_VERB}\b(?!\s+you\b)${NOT_WAITING}${SENTENCE_CHAR}{0,120}[.:…]?\s*$`,
  "i",
);
const ACTION_GERUND = String.raw`(?:${WORK_GERUND}|calling(?!\s+(?:it|this|that)\s+(?!now\b)[a-z])|asking(?!\s+(?:you|your)\b)|retrying|starting(?!\s+to\b)|saving)`;
const ACTION_OBJECT =
  "(?:it|them|that|this|those|these|the|a|an|for|to|up|out|in|on|into|over|back|all|each|every|my|our)";
const RUNS_AS_STATE = String.raw`running\s+(?:as|on|in|under)\b`;
const STATES_WORK = new RegExp(
  String.raw`${SENTENCE_START}(?:(?:ok(?:ay)?|now|so)[,:]?\s+)*(?:(?:i['’]m|i\s+am)\s+(?:now\s+)?(?!${RUNS_AS_STATE})${WORK_GERUND}\b(?!\s+you\b)${NOT_WAITING}${SENTENCE_CHAR}{0,120}[.:…]?|${ACTION_GERUND}\b${NOT_WAITING}${SENTENCE_CHAR}{0,120}(?:…|\.{3}))\s*$`,
  "i",
);
const STATE_WORD =
  "(?:works?|worked|pass(?:es|ed)?|fails?|failed|is|are|was|were|be|been|succeed(?:s|ed)?|runs?|ran|loads?|loaded|shows?|showed|looks?|looked|returns?|returned|takes?|took|keeps?|kept|crash(?:es|ed)?|fix(?:es|ed)|solve[sd]?|resolve[sd]?|help(?:s|ed)|makes?|made|breaks?|broke|needs?|needed|gets?|got|causes?|caused|lets|allows?|allowed|stops?|stopped|gave|threw|hit|printed|produced|came|went|said|told|seems?|feels?|stays?|does|did|has|have|had|can|could|will|would|should|no|not|never|(?:does|did|is|are|was|were|can|won|has|have)n['’]t)";
const ACTION_WORD = String.raw`\s+(?!${STATE_WORD}(?![\w'’]))(?![^\s!?,;]*[^\s.!?,;s]s\s+(?!now\b)[^\s.!?,;])(?:[^\s.!?,;]|\.(?=\S))+`;
const DOES_WORK_NOW = new RegExp(
  String.raw`${SENTENCE_START}(?:(?:ok(?:ay)?|now|so)[,:]?\s+)*(?:(?!running\s+(?:on|in)\b)${ACTION_GERUND}\s+(?:now|${ACTION_OBJECT}\b${NOT_WAITING}(?:${ACTION_WORD}){0,6}\s+now)|(?:retrying|starting|restarting|trying\s+again)\s+(?:with|by)\b${NOT_WAITING}(?:${ACTION_WORD}){1,3})[\s.!…]*$`,
  "i",
);

const PT_WORK_VERBS = [
  "ver",
  "olhar",
  "dar uma olhada",
  "rodar",
  "executar",
  "verificar",
  "checar",
  "conferir",
  "testar",
  "corrigir",
  "consertar",
  "atualizar",
  "editar",
  "escrever",
  "criar",
  "adicionar",
  "compilar",
  "instalar",
  "abrir",
  "ler",
  "procurar",
  "buscar",
  "pesquisar",
  "inspecionar",
  "revisar",
  "analisar",
  "investigar",
  "consultar",
  "acessar",
  "baixar",
  "carregar",
  "listar",
  "obter",
  "puxar",
  "aplicar",
  "implementar",
  "renomear",
  "mover",
  "refatorar",
  "depurar",
  "validar",
  "tentar",
  "iniciar",
  "começar",
  "continuar",
  "terminar",
  "finalizar",
  "configurar",
  "gerar",
];
const ptPattern = (verbs: readonly string[]) =>
  `(?:${verbs.map((verb) => verb.replaceAll(" ", "\\s+")).join("|")})(?!\\p{L})`;
const PT_WORK_VERB = ptPattern(PT_WORK_VERBS);
const PT_WORK_GERUND = ptPattern(
  PT_WORK_VERBS.filter((verb) => verb !== "ver").map((verb) => verb.replace(/r(?=\s|$)/, "ndo")),
);
const PT_NOT_WAITING = String.raw`(?!${SENTENCE_CHAR}*(?:\b(?:se|quando|assim\s+que|depois\s+que|logo\s+que|caso)\s+(?:você|voce|vc|o\s+senhor|a\s+senhora)|\b(?:se|caso|quando)\s+(?:quiser|queira|preferir|prefira|desejar|deseje|puder|possa|achar|ache|precisar|precise)(?!\p{L})|\b(?:sua|tua)\s+(?:aprovação|aprovacao|confirmação|confirmacao|autorização|autorizacao|permissão|permissao|resposta)|\bmais\s+tarde|\bem\s+breve|\bdaqui\s+a\s+pouco|\bdepois(?=\s*[.!…]*\s*$)|\bamanh|\bpróxima\s+(?:semana|vez)|\bdepois\s+(?:te|lhe)\s+(?:aviso|falo)|\b(?:te|lhe)\s+(?:retorno|dou\s+(?:um\s+)?retorno)|\b(?:retorno|volto)\s+(?:em|mais|depois)))`;
const PT_RUNS_AS_STATE = String.raw`(?:rodando|executando)\s+(?:como|n[oa]s?|em|num|numa|sob)(?!\p{L})`;
const PT_ANNOUNCES_WORK = new RegExp(
  String.raw`${SENTENCE_START}(?:(?:ok(?:ay)?|certo|beleza|agora|então|primeiro|em\s+seguida)[,:]?\s+)*(?:(?:(?:eu\s+)?(?:vou|irei)\s+(?:agora\s+|já\s+|primeiro\s+)?|deix[ae](?:-me|\s+eu)\s+)${PT_WORK_VERB}${PT_NOT_WAITING}${SENTENCE_CHAR}{0,120}[.:…]?|(?:eu\s+)?(?:estou|tô)\s+(?:agora\s+)?(?!${PT_RUNS_AS_STATE})${PT_WORK_GERUND}${PT_NOT_WAITING}${SENTENCE_CHAR}{0,120}[.:…]?|${PT_WORK_GERUND}${PT_NOT_WAITING}${SENTENCE_CHAR}{0,120}(?:…|\.{3}))\s*$`,
  "iu",
);
const NOTHING_FROM_USER =
  /(?:(?<=[.!…])\s+|\s*\n\s*)(?:nothing\s+(?:else\s+)?(?:(?:needed|required)\s+)?(?:from\s+you|for\s+you\s+to\s+do)|no\s+action\s+(?:needed|required)\s+from\s+you|(?:de\s+(?:você|voce|vc)|da\s+sua\s+parte)[,:]?\s+nada|nada\s+(?:de\s+(?:você|voce|vc)|da\s+sua\s+parte|para\s+(?:você|voce|vc)\s+fazer)|(?:você|voce|vc)\s+não\s+precisa\s+fazer\s+nada)[.!]?\s*$/iu;
const FUTURE_CHECK_IN =
  /\b(?:i['’]ll|i will)\s+check (?:in|back)(?: with you)? (?=before\b|after\b|later\b|tomorrow\b|tonight\b|closer to\b|at \d|in \d)/gi;
const WAITS_FOR_USER =
  /\b(?:i['\u2019]ll|i will|i['\u2019]m going to|let me)\s+(?:now\s+)?(?:wait|hold|pause|stop)\b|\bwaiting\s+(?:for|on)\s+(?:you|your)\b/iu;
const PROMISES_WORK =
  /(?:^|[^\p{L}'’])(?<!(?:^|[^\p{L}])(?:não|nao|nunca)\s+)(?:i['’]ll|i\s+will|let\s+me|i['’]m\s+going\s+to|i\s+am\s+going\s+to|(?:eu\s+)?vou|(?:eu\s+)?irei|deix[ae](?:-me|\s+eu))\s+(?!(?:not|never|know|wait|hold|pause|stop|be\s+here|aguardar|esperar|ficar\s+(?:aguardando|esperando|no\s+aguardo))(?!\p{L}))\p{L}/iu;
const REPORTS_BLOCK =
  /\b(?:i(?:['’]m| am| remain) (?:still )?(?:blocked|stuck|unable to)|i (?:hit|ran into) (?:a |an )?(?:block(?:er)?|wall|roadblock)|i (?:can(?:not|['’]t)|could(?: not|n['’]t)) (?:access|reach|open|sign in|log in|continue|proceed|complete|finish)|(?:status\s*:\s*|^)blocked|(?:please|can you|could you|you (?:need|have) to|i need you to) (?:take over|sign in|log in))\b/imu;
const LIST_ITEM = /^\s*(?:[-*+•]|\d+[.)])\s+/u;
const WORK_DONE_VERB =
  "(?:applied|apply|changed|change|made|make|fixed|fix|run|ran|started|start|implemented|implement|edited|edit|updated|update|written|write|created|create|sent|send|done|do|executed|execute|touched|touch|finished|finish)";
const ADMITS_WORK_NOT_DONE = new RegExp(
  String.raw`(?:^|[^\p{L}'’])(?:i\s+(?:have|had|did)\s+not|i\s+(?:haven['’]?t|hadn['’]?t|didn['’]?t))\s+(?:yet\s+|actually\s+|really\s+)?${WORK_DONE_VERB}(?!\p{L})|(?:^|[^\p{L}])(?:not|nothing)\s+(?:(?:has|have|was|were)\s+)?(?:been\s+)?(?:applied|changed|fixed|implemented|done|sent|started|edited|updated)\s+yet(?!\p{L})|(?:^|[^\p{L}])(?:ainda\s+)?(?:não|nao)\s+(?:fiz|apliquei|corrigi|executei|rodei|enviei|alterei|implementei|mudei|editei|atualizei|criei|terminei|comecei)(?!\p{L})|(?:^|[^\p{L}])ainda\s+(?:não|nao)\s+(?:foi|foram|está|esta|estão|estao)\s+(?:feit|aplicad|corrigid|enviad|alterad|implementad)`,
  "iu",
);
const TALKS_ABOUT_WORK =
  /(?:i['’]ll|i\s+will|let\s+me|i['’]m\s+going\s+to|i\s+am\s+going\s+to)\s+(?:now\s+|first\s+|quickly\s+)?(?:explain|walk\s+you|summari[sz]e|recap|clarify|break\s+(?:it\s+|this\s+)?down|describe|outline|show\s+you|answer|be\s+(?:honest|brief|clear|direct))(?!\p{L})/iu;
const STILL_OPEN = /(?:^|[^\p{L}])(?:yet|ainda)(?!\p{L})/iu;

function lastLine(answer: string | undefined): string {
  return (answer?.trimEnd().split("\n").at(-1) ?? "").replace(/[*_`>#]/gu, "").trim();
}

export function waitsForUser(answer: string | undefined): boolean {
  const line = lastLine(answer);
  return (/[?？]/u.test(line) && !ASKS_TO_CONTINUE.test(line)) || WAITS_FOR_USER.test(line);
}

function nextStepTiming(answer: string | undefined): "now" | "unclear" | null {
  if (ASKS_TO_CONTINUE.test(lastLine(answer))) return "now";
  const text = answer?.trim() ?? "";
  if (text.length === 0 || text.length > NEXT_STEP_ANSWER_MAX) return null;
  const immediate = text.replace(FUTURE_CHECK_IN, "");
  if (NAMES_NEXT_STEP.test(immediate.slice(-160))) return "now";
  const plain = immediate
    .replace(/[*_`>#]/gu, "")
    .trimEnd()
    .replace(NOTHING_FROM_USER, "");
  const announcement = ANNOUNCES_WORK.exec(plain) ?? PT_ANNOUNCES_WORK.exec(plain);
  if (announcement) {
    const action = announcement[0].replace(
      /\b(?:from\s+now\s+on|a\s+partir\s+de\s+agora|de\s+agora\s+em\s+diante)\b/gi,
      "",
    );
    const futureAfterResult =
      (announcement.index > 0 || action !== announcement[0]) &&
      /\b(?:i(?:['’]ll|\s+will)|vou|irei)\b/i.test(action) &&
      !/\b(?:now|agora|já)(?!\p{L})/iu.test(action);
    return futureAfterResult ? "unclear" : "now";
  }
  return STATES_WORK.test(plain) || DOES_WORK_NOW.test(plain) ? "now" : null;
}

export function stoppedBeforeNextStep(answer: string | undefined): boolean {
  return nextStepTiming(answer) === "now";
}

function closingParts(plain: string): {
  earlier: string[];
  closing: string[];
  asksBeforeList: boolean;
} {
  const lines = plain.split("\n");
  const blank = (line: string | undefined) => (line ?? "").trim().length === 0;
  let end = lines.length;
  while (end > 0 && (LIST_ITEM.test(lines[end - 1] ?? "") || blank(lines[end - 1]))) end -= 1;
  let start = end;
  while (start > 0 && !blank(lines[start - 1])) start -= 1;
  const items = lines
    .slice(end)
    .filter((line) => LIST_ITEM.test(line))
    .map((line) => line.replace(LIST_ITEM, ""));
  const intro = lines[end - 1];
  const introduced =
    intro !== undefined && items[0] !== undefined
      ? [`${intro.replace(/:\s*$/u, "")} ${items[0]}`]
      : [];
  const sentences = lines
    .slice(start, end)
    .join("\n")
    .split(/(?<=[.!…])\s+|\n+/u)
    .filter((sentence) => !blank(sentence));
  return {
    earlier: sentences.slice(0, -1),
    closing: [...sentences.slice(-1), ...items, ...introduced],
    asksBeforeList: items.length > 0 && /[?？]/u.test(intro ?? ""),
  };
}

export function leavesWorkUndone(answer: string | undefined): boolean {
  const text = answer?.trim() ?? "";
  if (text.length === 0 || text.length > UNDONE_WORK_ANSWER_MAX) return false;
  const plain = text
    .replace(/^(\s*)\*\s+/gmu, "$1- ")
    .replace(/[*_`>#]/gu, "")
    .replace(FUTURE_CHECK_IN, "")
    .trimEnd()
    .replace(NOTHING_FROM_USER, "");
  if (REPORTS_BLOCK.test(plain)) return true;
  if (waitsForUser(answer)) return false;
  const { earlier, closing, asksBeforeList } = closingParts(plain);
  if (asksBeforeList) return false;
  const admitsOpenWork = (sentence: string) =>
    ADMITS_WORK_NOT_DONE.test(sentence) && STILL_OPEN.test(sentence);
  return (
    closing.some((sentence) => PROMISES_WORK.test(sentence) || admitsOpenWork(sentence)) ||
    earlier.some(
      (sentence) =>
        (PROMISES_WORK.test(sentence) && !TALKS_ABOUT_WORK.test(sentence)) ||
        admitsOpenWork(sentence),
    )
  );
}

export type FinishCheckMode = "no" | "allowed" | "only";
export type ContinuationKind = "plan" | "nextStep" | "finishCheck";

export interface ContinuationCount {
  readonly current: number;
  readonly limit: number;
  readonly last: boolean;
}

export type PlanContinuationDecision =
  | ({ readonly kind: ContinuationKind } & ContinuationCount)
  | {
      readonly kind: "check";
      readonly continuations: number;
      readonly earlierGaps: readonly string[];
    }
  | { readonly kind: "stopped" }
  | null;

interface ChainState {
  readonly deliveryIds: ReadonlySet<string>;
  readonly count: number;
  readonly kind: ContinuationKind;
  readonly shown: ContinuationCount;
  readonly idleTurns: number;
  readonly answer: string;
  readonly gap: string | null;
  readonly earlierGaps: readonly string[];
  readonly final?: true;
  readonly plan: FinishCheckPlan | null;
  readonly openSteps: string;
  readonly origin?: string | undefined;
  readonly request?: string | undefined;
}

const laneKey = (agentId: string, taskId: string | null): string =>
  taskId === null ? agentId : `${agentId}\u0000${taskId}`;

const stepKey = (step: FinishCheckPlanStep): string => JSON.stringify([step.text, step.status]);

function openStepsOf(plan: FinishCheckPlan): FinishCheckPlanStep[] {
  return plan.steps.filter((step) => step.status !== "completed");
}

function buildContinuationPrompt(
  kind: ContinuationKind,
  options: {
    readonly openSteps?: readonly FinishCheckPlanStep[];
    readonly gap?: string | null;
    readonly count: ContinuationCount;
  },
): string {
  const budgetNote = options.count.last
    ? " This is the final automatic continuation turn; finish cleanly and report the final result."
    : "";
  if (kind === "finishCheck" && options.gap) {
    return `Automatic continuation (${options.count.current}/${options.count.limit}): the previous response left part of the user's request unfinished:\n${options.gap}\n\nFinish the remaining work now without re-asking the user unless truly blocked.${budgetNote}`;
  }
  if (kind === "plan" && options.openSteps && options.openSteps.length > 0) {
    const list = options.openSteps.map((step) => `- [${step.status}] ${step.text}`).join("\n");
    return `Automatic continuation (${options.count.current}/${options.count.limit}): continue with the remaining steps of your plan:\n${list}\n\nComplete them and report the final result.${budgetNote}`;
  }
  return `Automatic continuation (${options.count.current}/${options.count.limit}): proceed directly with the next step you described and complete the user's request.${budgetNote}`;
}

export class PlanContinuation {
  #limit: number;
  readonly #chains = new Map<string, ChainState>();
  readonly #originCounts = new Map<string, number>();

  constructor(limit = DEFAULT_PLAN_CONTINUATION_LIMIT) {
    this.#limit = Math.max(0, limit);
  }

  get limit(): number {
    return this.#limit;
  }

  setLimit(limit: number): void {
    this.#limit = Math.max(0, Math.min(20, Math.floor(limit)));
  }

  consider(input: {
    readonly agentId: string;
    readonly taskId: string | null;
    readonly deliveryIds: readonly string[];
    readonly plan: FinishCheckPlan | null;
    readonly answer: string | undefined;
    readonly finishCheck?: FinishCheckMode;
    readonly worked: boolean;
    readonly origin?: string | undefined;
    readonly request?: string | undefined;
  }): PlanContinuationDecision {
    if (this.#limit === 0) return null;
    const key = laneKey(input.agentId, input.taskId);
    const previous = this.#chains.get(key);
    this.#chains.delete(key);
    const chained =
      previous !== undefined &&
      input.deliveryIds.length > 0 &&
      input.deliveryIds.some((id) => previous.deliveryIds.has(id));
    const plan = input.plan ?? (chained ? previous.plan : null);
    const count = chained ? previous.count : this.#originCount(key, input.origin);
    const open = plan ? openStepsOf(plan) : [];
    const openSignature = JSON.stringify(open.map(stepKey));
    const answer = input.answer?.trim() ?? "";
    const stepsMoved = chained && previous.openSteps !== openSignature;
    const progressed =
      stepsMoved || (input.worked && !(chained && answer.length > 0 && previous.answer === answer));
    const idleTurns = progressed ? 0 : (chained ? previous.idleTurns : 0) + 1;
    const mayRepeat = idleTurns <= IDLE_TURN_LIMIT;
    const earlierGaps = chained ? previous.earlierGaps : [];
    const request = chained ? (previous.request ?? input.request) : input.request;
    const waiting = waitsForUser(input.answer);
    const rawMode = input.finishCheck ?? "no";
    const mode: FinishCheckMode = waiting ? (rawMode === "no" ? "no" : "only") : rawMode;
    const timing = nextStepTiming(input.answer);

    if (count >= this.#limit) {
      return chained && open.length > 0 ? { kind: "stopped" } : null;
    }

    let kind: ContinuationKind;
    if (open.length > 0 && mode !== "only" && !waiting) {
      if (chained && previous.kind === "plan" && !progressed) return { kind: "stopped" };
      kind = "plan";
    } else if (
      mode !== "only" &&
      !waiting &&
      mayRepeat &&
      (timing === "now" || (timing === "unclear" && mode === "no"))
    ) {
      kind = "nextStep";
    } else if (mode !== "no" && mayRepeat) {
      this.#keep(key, {
        deliveryIds: new Set(input.deliveryIds),
        count,
        kind: "finishCheck",
        shown: this.#shown(count, idleTurns),
        idleTurns,
        answer,
        gap: null,
        earlierGaps,
        plan,
        openSteps: openSignature,
        origin: input.origin,
        request,
      });
      return { kind: "check", continuations: count, earlierGaps };
    } else {
      return null;
    }

    const shown = this.#shown(count, kind === "plan" ? 0 : idleTurns);
    this.#keep(key, {
      deliveryIds: new Set(input.deliveryIds),
      count: count + 1,
      kind,
      shown,
      idleTurns,
      answer,
      gap: null,
      earlierGaps,
      plan,
      openSteps: openSignature,
      origin: input.origin,
      request,
    });
    return { kind, ...shown };
  }

  chainRequest(agentId: string, taskId: string | null): string | undefined {
    return this.#chains.get(laneKey(agentId, taskId))?.request;
  }

  afterFinishCheck(
    agentId: string,
    taskId: string | null,
    gap: string,
  ): ({ readonly kind: "finishCheck" } & ContinuationCount) | null {
    const key = laneKey(agentId, taskId);
    const chain = this.#chains.get(key);
    if (!chain || chain.kind !== "finishCheck" || chain.gap !== null || chain.final) {
      this.#chains.delete(key);
      return null;
    }
    const shown = this.#shown(chain.count, chain.idleTurns);
    this.#keep(key, {
      ...chain,
      count: chain.count + 1,
      gap,
      earlierGaps: [...chain.earlierGaps, gap],
      shown,
    });
    return { kind: "finishCheck", ...shown };
  }

  claimPrompt(agentId: string, taskId: string | null, deliveryId: string): string | null {
    const key = laneKey(agentId, taskId);
    const chain = this.#chains.get(key);
    if (!chain || !chain.deliveryIds.has(deliveryId)) return null;
    return buildContinuationPrompt(chain.kind, {
      ...(chain.plan ? { openSteps: openStepsOf(chain.plan) } : {}),
      gap: chain.gap,
      count: chain.shown,
    });
  }

  cancel(agentId: string, taskId?: string | null): void {
    if (taskId !== undefined) {
      this.#chains.delete(laneKey(agentId, taskId));
      return;
    }
    for (const key of this.#chains.keys()) {
      if (key === agentId || key.startsWith(`${agentId}\u0000`)) {
        this.#chains.delete(key);
      }
    }
  }

  #shown(count: number, idleTurns: number): ContinuationCount {
    const current = count + 1;
    return {
      current,
      limit: this.#limit,
      last: current >= this.#limit || idleTurns >= IDLE_TURN_LIMIT,
    };
  }

  #originCount(key: string, origin: string | undefined): number {
    return origin === undefined ? 0 : (this.#originCounts.get(`${key}\u0000${origin}`) ?? 0);
  }

  #keep(key: string, chain: ChainState): void {
    this.#chains.set(key, chain);
    if (chain.origin === undefined) return;
    const originKey = `${key}\u0000${chain.origin}`;
    this.#originCounts.delete(originKey);
    this.#originCounts.set(originKey, chain.count);
    const oldest = this.#originCounts.keys().next().value;
    if (this.#originCounts.size > ORIGIN_COUNTS_KEPT && oldest !== undefined) {
      this.#originCounts.delete(oldest);
    }
  }
}

// ── Approval Automation Store (ported from upstream approval-automation-store.ts) ──

interface StoredApprovalAutomation {
  version: 3;
  defaultAutoApprove: boolean;
  autoApproveOverrides: Record<string, boolean>;
  finishCheckEnabled: boolean;
  planContinuationLimit: number;
}

const DEFAULT_PREFERENCE: StoredApprovalAutomation = {
  version: 3,
  defaultAutoApprove: true,
  autoApproveOverrides: {},
  finishCheckEnabled: true,
  planContinuationLimit: DEFAULT_PLAN_CONTINUATION_LIMIT,
};

function parseStoredPreference(raw: string): StoredApprovalAutomation {
  let parsed: unknown;
  try {
    parsed = decodeUnknownJson(raw);
  } catch {
    return { ...DEFAULT_PREFERENCE, autoApproveOverrides: {} };
  }
  if (!isRecord(parsed)) return { ...DEFAULT_PREFERENCE, autoApproveOverrides: {} };
  const overrides: Record<string, boolean> = {};
  if (isRecord(parsed.autoApproveOverrides)) {
    for (const [id, val] of Object.entries(parsed.autoApproveOverrides)) {
      if (typeof val === "boolean" && id.trim().length > 0) {
        overrides[id.trim()] = val;
      }
    }
  }
  const limit =
    typeof parsed.planContinuationLimit === "number" &&
    Number.isInteger(parsed.planContinuationLimit) &&
    parsed.planContinuationLimit >= 0 &&
    parsed.planContinuationLimit <= 20
      ? parsed.planContinuationLimit
      : DEFAULT_PLAN_CONTINUATION_LIMIT;
  return {
    version: 3,
    defaultAutoApprove:
      typeof parsed.defaultAutoApprove === "boolean"
        ? parsed.defaultAutoApprove
        : DEFAULT_PREFERENCE.defaultAutoApprove,
    autoApproveOverrides: overrides,
    finishCheckEnabled: parsed.finishCheckEnabled !== false,
    planContinuationLimit: limit,
  };
}

export const makeBotApprovalAutomation = Effect.fn("OpenBot.approvalAutomation")(function* (
  stateDir: string,
  knownAgentIds: () => Iterable<string>,
  changed: () => void,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const filePath = path.join(stateDir, APPROVAL_AUTOMATION_FILE);
  const lock = Semaphore.makeUnsafe(1);

  const raw = yield* fs.readFileString(filePath).pipe(Effect.orElseSucceed(() => ""));
  let state: StoredApprovalAutomation = raw
    ? parseStoredPreference(raw)
    : { ...DEFAULT_PREFERENCE, autoApproveOverrides: {} };
  const continuation = new PlanContinuation(state.planContinuationLimit);

  const persist = Effect.fn("BotApprovalAutomation.persist")(function* () {
    yield* fs.makeDirectory(stateDir, { recursive: true }).pipe(
      Effect.mapError(
        (cause) =>
          new OpenBotChannelError({
            reason: "failed",
            message: `Could not create directory for approval automation: ${String(cause)}`,
          }),
      ),
    );
    yield* writeFileStringAtomically({
      filePath,
      contents: `${encodeUnknownJson(state)}\n`,
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.mapError(
        (cause) =>
          new OpenBotChannelError({
            reason: "failed",
            message: `Could not write approval automation preference: ${String(cause)}`,
          }),
      ),
    );
  });

  const snapshot = (): OpenBotApprovalAutomationSnapshot => {
    const known = new Set(knownAgentIds());
    const filteredOverrides = Object.fromEntries(
      Object.entries(state.autoApproveOverrides).filter(
        ([id]) => known.size === 0 || known.has(id),
      ),
    );
    return {
      defaultAutoApprove: state.defaultAutoApprove,
      autoApproveOverrides: filteredOverrides,
      finishCheckEnabled: state.finishCheckEnabled,
      planContinuationLimit: state.planContinuationLimit,
    };
  };

  const autoApproves = (agentId: string): boolean => {
    const known = new Set(knownAgentIds());
    if (known.size > 0 && !known.has(agentId)) return false;
    if (Object.hasOwn(state.autoApproveOverrides, agentId)) {
      return state.autoApproveOverrides[agentId] === true;
    }
    return state.defaultAutoApprove;
  };

  const action = Effect.fn("BotApprovalAutomation.action")(function* (
    input: OpenBotApprovalAutomationAction,
  ): Effect.fn.Return<OpenBotApprovalAutomationResult, OpenBotChannelError> {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        switch (input._tag) {
          case "setDefault":
            state.defaultAutoApprove = input.defaultAutoApprove;
            break;
          case "setAgent":
            if (input.autoApprove === null) {
              delete state.autoApproveOverrides[input.agentId];
            } else {
              state.autoApproveOverrides[input.agentId] = input.autoApprove;
            }
            break;
          case "setFinishCheck":
            state.finishCheckEnabled = input.enabled;
            break;
          case "setPlanContinuationLimit":
            state.planContinuationLimit = input.limit;
            continuation.setLimit(input.limit);
            break;
        }
        yield* persist();
        changed();
        return { _tag: "snapshot" as const, snapshot: snapshot() };
      }),
    );
  });

  return {
    snapshot,
    autoApproves,
    finishCheckEnabled: () => state.finishCheckEnabled,
    continuation,
    action,
  };
});

export type BotApprovalAutomation = Effect.Success<ReturnType<typeof makeBotApprovalAutomation>>;
