import {
  CameoArtifactSchema,
  MAX_DELEGATED_TOOL_ROUNDS,
  type AskBotAction,
  type BotAction,
  type BotProfile,
  type CameoArtifact,
  type DelegateToBotAction,
  type SkillRecord
} from "@requena-bots/shared";
import { parseInput } from "./errors.js";
import { describeSkill } from "./routines.js";
import { truncateUtf8 } from "./text.js";

export const DELEGATED_ACTION_REFUSED =
  "A bot that works for another bot cannot write, run commands, ask for approval, or involve more bots. Describe the change as a proposal in your answer, so that the main agent can ask the owner.";

const MAX_CAMEO_PROMPT_BYTES = 6 * 1024;
const MAX_SKILL_BYTES = 8 * 1024;
const CUT_MARKER = "…[truncated]";

export type CollaborationAction = AskBotAction | DelegateToBotAction;

export interface CollaborationResult {
  readonly reply: string;
  readonly fileIds: readonly string[];
}

export function isCollaborationAction(action: BotAction): action is CollaborationAction {
  return action.kind === "ask_bot" || action.kind === "delegate_to_bot";
}

export function describeRequest(action: CollaborationAction): string {
  if (action.kind === "ask_bot") {
    return action.question;
  }
  return action.context === undefined || action.context.length === 0
    ? action.task
    : `${action.task}\n\nContext:\n${action.context}`;
}

/** The message that opens the work of a bot for another one. It states what that bot may do. */
export function buildBrief(
  from: BotProfile,
  action: CollaborationAction,
  skills: readonly SkillRecord[]
): string {
  const rules =
    action.kind === "ask_bot"
      ? `${from.name} (${from.roleTitle}) asks you a question. This is read-only: you cannot run any action. Answer in plain text for ${from.name} to use.`
      : `${from.name} (${from.roleTitle}) delegates a task to you. You may run at most ${MAX_DELEGATED_TOOL_ROUNDS} of the listed actions, which only read, draw, or create files. ${DELEGATED_ACTION_REFUSED} Finish with a plain-text result for ${from.name}.`;
  return [
    rules,
    ...(skills.length === 0
      ? []
      : [`Your skills:\n${truncateUtf8(skills.map(describeSkill).join("\n\n"), MAX_SKILL_BYTES)}`]),
    `${action.kind === "ask_bot" ? "Question" : "Task"}:\n${describeRequest(action)}`
  ].join("\n\n");
}

const jsonBytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value), "utf8");

function fitJson(text: string, maxBytes: number): string {
  if (jsonBytes(text) <= maxBytes) {
    return text;
  }
  let low = 0;
  let high = text.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (jsonBytes(text.slice(0, middle) + CUT_MARKER) <= maxBytes) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  return text.slice(0, low).replace(/[\uD800-\uDBFF]$/, "") + CUT_MARKER;
}

/**
 * Serializes a cameo into at most `maxBytes` of valid JSON. A long prompt is cut first, then the reply
 * takes the room that is left. Its texts must already be scrubbed.
 */
export function serializeCameo(cameo: CameoArtifact, maxBytes: number): string {
  const framed = { ...cameo, prompt: fitJson(cameo.prompt, MAX_CAMEO_PROMPT_BYTES), reply: "" };
  const reply = fitJson(cameo.reply, maxBytes - jsonBytes(framed) + jsonBytes(""));
  return JSON.stringify(parseInput(CameoArtifactSchema, { ...framed, reply }));
}
