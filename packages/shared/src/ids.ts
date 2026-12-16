declare const brandSymbol: unique symbol;

export type Brand<TValue, TBrand extends string> = TValue & {
  readonly [brandSymbol]: TBrand;
};

export type BotId = Brand<string, "BotId">;
export type ConversationId = Brand<string, "ConversationId">;
export type TurnId = Brand<string, "TurnId">;
export type ToolCallId = Brand<string, "ToolCallId">;
export type DecisionId = Brand<string, "DecisionId">;
export type SecurityZoneId = Brand<string, "SecurityZoneId">;

function assertNonEmptyId(raw: string, label: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new Error(`${label} cannot be empty`);
  }
  return trimmed;
}

export const asBotId = (value: string): BotId => assertNonEmptyId(value, "BotId") as BotId;
export const asConversationId = (value: string): ConversationId =>
  assertNonEmptyId(value, "ConversationId") as ConversationId;
export const asTurnId = (value: string): TurnId => assertNonEmptyId(value, "TurnId") as TurnId;
export const asToolCallId = (value: string): ToolCallId =>
  assertNonEmptyId(value, "ToolCallId") as ToolCallId;
export const asDecisionId = (value: string): DecisionId =>
  assertNonEmptyId(value, "DecisionId") as DecisionId;
export const asSecurityZoneId = (value: string): SecurityZoneId =>
  assertNonEmptyId(value, "SecurityZoneId") as SecurityZoneId;
