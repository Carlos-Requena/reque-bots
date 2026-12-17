import type { BotFallbackTarget, BotProfile, SubscriptionProvider } from "@requena-bots/shared";

export type ProviderFailureKind =
  | "quota_or_rate_limit"
  | "unavailable"
  | "aborted"
  | "non_retryable";

export interface ProviderFailureContext {
  readonly aborted?: boolean;
  readonly statusCode?: number;
  readonly errorCode?: string;
}

export type ResolvedProviderTarget =
  | {
      readonly kind: "subscription";
      readonly provider: SubscriptionProvider;
      readonly modelHint?: string;
      readonly label: string;
      readonly key: string;
    }
  | {
      readonly kind: "endpoint";
      readonly endpointId: string;
      readonly modelHint?: string;
      readonly label: string;
      readonly key: string;
    };

const QUOTA_ERROR_CODE_RE =
  /(?:rate[_\s-]*limit|insufficient[_\s-]*(?:quota|balance|credits?)|quota|billing|resource[_\s-]*exhausted)/i;

const UNAVAILABLE_ERROR_CODE_RE =
  /(?:overloaded|server[_\s-]*error|service[_\s-]*unavailable|api[_\s-]*error|timeout|authentication[_\s-]*error|permission[_\s-]*error|invalid[_\s-]*api[_\s-]*key)/i;

const NON_RETRYABLE_ERROR_CODE_RE =
  /(?:content[_\s-]*policy|context[_\s-]*length|moderation|safety)/i;

const QUOTA_OR_RATE_LIMIT_RE =
  /(?:\b(?:http\s*(?:402|429)|(?:402|429)\b|too many requests|usage limit|session limit|monthly spend limit|5-hour limit|out of extra usage|insufficient[_\s-]*(?:quota|balance|credits?)|quota(?:\s+exceeded|\s+limit)?|credit balance|billing[_\s-]*(?:hard[_\s-]*)?limit|try again at|resource[_\s-]*exhausted)\b|hit your [^.\n]{0,40}limit|rate[_\s-]*limit\w*)/i;

const UNAVAILABLE_RE =
  /\b(?:(?:http|api\s+error:?)\s*(?:401|403|408|5\d\d)|overloaded(?:_error)?|service unavailable|bad gateway|gateway timeout|econnrefused|econnreset|etimedout|enotfound|eai_again|ehostunreach|enetunreach|epipe|socket hang up|command not found|enoent|not installed|not configured|is disabled|turns are disabled|unknown vault secret|unknown provider endpoint|credentialed egress request failed|egress host rejected|invalid[_\s-]*api[_\s-]*key|authentication[_\s-]*error|unauthorized|oauth token(?:[^.\n]{0,30})expired|not logged in|sign[- ]?in required|login required|timed out|finished without any reply text|stream ended without completing|is not valid json|unexpected end of json|unexpected token)\b/i;

const CALLER_CANCELLED_RE = /\b(?:cancelled by caller|turn was cancelled)\b/i;

/**
 * Classifies a provider error using structured HTTP status and error codes first, falling back to
 * CLI and transport message matching, to decide whether automatic failover is safe.
 */
export function classifyProviderFailure(
  message: string,
  context: boolean | ProviderFailureContext = false
): ProviderFailureKind {
  const { aborted = false, statusCode, errorCode } =
    typeof context === "boolean" ? { aborted: context } : context;
  if (aborted || CALLER_CANCELLED_RE.test(message)) {
    return "aborted";
  }
  if (errorCode !== undefined && errorCode.trim().length > 0) {
    if (QUOTA_ERROR_CODE_RE.test(errorCode)) {
      return "quota_or_rate_limit";
    }
    if (UNAVAILABLE_ERROR_CODE_RE.test(errorCode)) {
      return "unavailable";
    }
    if (NON_RETRYABLE_ERROR_CODE_RE.test(errorCode)) {
      return "non_retryable";
    }
  }
  if (statusCode !== undefined) {
    if (statusCode === 402 || statusCode === 429) {
      return "quota_or_rate_limit";
    }
    if (statusCode === 401 || statusCode === 403 || statusCode === 408 || statusCode >= 500) {
      return "unavailable";
    }
    if (statusCode >= 400 && statusCode < 500) {
      return QUOTA_OR_RATE_LIMIT_RE.test(message) ? "quota_or_rate_limit" : "non_retryable";
    }
  }
  if (QUOTA_OR_RATE_LIMIT_RE.test(message)) {
    return "quota_or_rate_limit";
  }
  if (UNAVAILABLE_RE.test(message)) {
    return "unavailable";
  }
  return "non_retryable";
}

export function isRetryableProviderFailure(kind: ProviderFailureKind): boolean {
  return kind === "quota_or_rate_limit" || kind === "unavailable";
}

function toTarget(entry: BotFallbackTarget): ResolvedProviderTarget {
  if (entry.endpointId !== undefined) {
    const modelSuffix = entry.modelHint === undefined ? "" : `:${entry.modelHint}`;
    return {
      kind: "endpoint",
      endpointId: entry.endpointId,
      ...(entry.modelHint === undefined ? {} : { modelHint: entry.modelHint }),
      label: `endpoint:${entry.endpointId}${modelSuffix}`,
      key: `endpoint:${entry.endpointId}:${entry.modelHint ?? ""}`
    };
  }
  const provider = entry.provider ?? "codex";
  const modelSuffix = entry.modelHint === undefined ? "" : `:${entry.modelHint}`;
  return {
    kind: "subscription",
    provider,
    ...(entry.modelHint === undefined ? {} : { modelHint: entry.modelHint }),
    label: `${provider}${modelSuffix}`,
    key: `subscription:${provider}:${entry.modelHint ?? ""}`
  };
}

/**
 * Builds a deduplicated, ordered list of provider targets for a bot: its primary target (endpoint
 * if configured, otherwise CLI subscription) followed by any configured fallback targets.
 */
export function buildProviderExecutionPlan(bot: BotProfile): readonly ResolvedProviderTarget[] {
  const primary: ResolvedProviderTarget =
    bot.providerEndpointId !== undefined
      ? toTarget({
          endpointId: bot.providerEndpointId,
          ...(bot.modelHint === undefined ? {} : { modelHint: bot.modelHint })
        })
      : toTarget({
          provider: bot.provider,
          ...(bot.modelHint === undefined ? {} : { modelHint: bot.modelHint })
        });
  const plan: ResolvedProviderTarget[] = [primary];
  const seen = new Set<string>([primary.key]);
  for (const fallback of bot.fallbackChain ?? []) {
    const resolved = toTarget(fallback);
    if (!seen.has(resolved.key)) {
      seen.add(resolved.key);
      plan.push(resolved);
    }
  }
  return plan;
}
