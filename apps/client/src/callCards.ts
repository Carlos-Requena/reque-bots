import type { LucideIcon } from "lucide-react";
import type { BotProfile } from "@requena-bots/shared";
import { artifactFor, isToolSetup, toolInfo, toolPresentation } from "./ChatBlocks.js";
import type { Conversation } from "./conversation.js";
import { expenseDeed } from "./ExpenseCard.js";
import { CHANGES } from "./RoutineCard.js";
import { shapeOf } from "./resultShapes.js";
import { stepLabel } from "./steps.js";

type Message = Conversation["messages"][number];

export interface CallCard {
  readonly id: string;
  readonly message: Message;
  readonly label: string;
  readonly Icon: LucideIcon;
  readonly failed: boolean;
}

/** What the bots brought during the call, oldest first. Tool lookups that only prepare a step stay out. */
export function callCards(messages: Conversation["messages"]): readonly CallCard[] {
  return messages.flatMap((message) => {
    if (message.role !== "tool" || isToolSetup(message)) return [];
    const info = toolInfo(message);
    const artifact = artifactFor(message);
    const { label, Icon } = toolPresentation(info.title, artifact);
    return [{ id: message.id, message, label, Icon, failed: info.status === "blocked" || !!info.failure }];
  });
}

/** The bot that joined to help: the one being asked now, the one that just answered, or the one that took over. */
export function guestOf(talk: Conversation | null, hostId: string, bots: readonly BotProfile[]): string | undefined {
  if (!talk) return undefined;
  if (talk.speaker && talk.speaker !== hostId && bots.some((bot) => bot.id === talk.speaker)) return talk.speaker;
  const asked = /^(?:Consulting|Delegating to) (.+?)\.*$/.exec(talk.status)?.[1];
  const asking = asked && bots.find((bot) => bot.name === asked)?.id;
  if (asking) return asking;
  const lastUser = talk.messages.findLastIndex((message) => message.role === "user");
  for (const message of talk.messages.slice(lastUser + 1).toReversed()) {
    const artifact = artifactFor(message);
    if (artifact?.kind === "cameo") return artifact.targetBotId;
  }
  return undefined;
}

export interface Outcome {
  readonly text: string;
  readonly ok: boolean;
}

/** What is left of the call when it ends: what was done, and what still waits for a decision. */
export function callOutcomes(cards: readonly CallCard[], waiting: readonly string[]): readonly Outcome[] {
  const done = cards.flatMap(({ message, label, failed }): Outcome[] => {
    if (failed) return [];
    const artifact = artifactFor(message);
    switch (artifact?.kind) {
      case "page": return [{ text: "Panel «" + artifact.title + "»", ok: true }];
      case "routine_change": return [{ text: "Rutina «" + artifact.name + "»: " + CHANGES[artifact.change].done.toLowerCase(), ok: true }];
      case "memory": return [{ text: (artifact.isSaved ? "Recordará: " : "Propone recordar: ") + artifact.content, ok: true }];
      case "watch": return [{ text: "Vigila «" + artifact.title + "»", ok: true }];
      case "expenses": return artifact.did === "read" ? [] : [{ text: expenseDeed(artifact), ok: true }];
      case "routine": return [{ text: "Rutina «" + artifact.name + "»", ok: true }];
      case "file": return [{ text: "Archivo «" + artifact.file.title + "»", ok: true }];
      case "app": return shapeOf(artifact, undefined).kind === "change" ? [{ text: label + ": " + (artifact.items[0]?.title ?? "hecho"), ok: true }] : [];
      default: return [];
    }
  });
  return [...done, ...waiting.map((text) => ({ text, ok: false }))];
}

export function workLabel(talk: Conversation | null) {
  return stepLabel(talk?.status ?? "");
}
