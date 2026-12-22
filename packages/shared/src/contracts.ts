import type { AttachmentMimeType } from "./attachments.js";
import type { Effort, SubscriptionSnapshot } from "./subscription.js";
import { z } from "zod";
import type { BotProfile, SubscriptionProvider } from "./bot.js";
import type { ConversationId, SecurityZoneId, TurnId } from "./ids.js";

/** Structural subset of the platform AbortSignal, so this package needs neither DOM nor Node types. */
export interface TurnAbortSignal {
  readonly aborted: boolean;
  addEventListener(type: "abort", listener: () => void): void;
  removeEventListener(type: "abort", listener: () => void): void;
}

/**
 * A verified attachment of the turn. HTTP endpoints receive `dataBase64`. Local CLIs receive
 * `filePath`, a path relative to their working directory that holds a private copy of the file.
 */
export interface ProviderAttachment {
  readonly id: string;
  readonly name: string;
  readonly mimeType: AttachmentMimeType;
  readonly sizeBytes: number;
  readonly filePath?: string;
  readonly dataBase64?: string;
  readonly textExcerpt?: string;
}

/** A tool that a model may call through the API of its provider. `inputSchema` is a JSON Schema. */
export interface ProviderToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

/**
 * Only HTTP endpoints receive `tools`. Local CLIs ask for actions in the text of their reply.
 * `webSearch` lets a local CLI search the web, but not open an address that a message chose.
 */
export interface ProviderTurnRequest {
  readonly bot: BotProfile;
  readonly conversationId: ConversationId;
  readonly turnId: TurnId;
  readonly prompt: string;
  readonly effort?: Effort | undefined;
  readonly workingDirectory?: string;
  readonly webSearch?: boolean;
  readonly signal?: TurnAbortSignal;
  readonly attachments?: readonly ProviderAttachment[];
  readonly tools?: readonly ProviderToolDefinition[];
}

/** A `status` with `isRead` means that the provider reads something by itself, such as a web search. */
export type ProviderStreamChunk =
  | { readonly type: "text_delta"; readonly text: string }
  | { readonly type: "status"; readonly message: string; readonly isRead?: true }
  | {
      readonly type: "tool_call";
      readonly callId: string;
      readonly name: string;
      readonly arguments: Readonly<Record<string, unknown>>;
    }
  | {
      readonly type: "completed";
      readonly estimatedInputTokens: number;
      readonly estimatedOutputTokens: number;
    }
  | {
      readonly type: "error";
      readonly message: string;
      readonly statusCode?: number;
      readonly errorCode?: string;
    };

export interface ProviderHealthStatus {
  readonly provider: SubscriptionProvider;
  readonly available: boolean;
  readonly binaryOrSdk: string;
  readonly detail: string;
}

export interface AgentProviderAdapter {
  readonly provider: SubscriptionProvider;
  subscription?(): Promise<SubscriptionSnapshot>;
  checkHealth(): Promise<ProviderHealthStatus>;
  runTurn(request: ProviderTurnRequest): AsyncIterable<ProviderStreamChunk>;
}

export const SandboxZoneSpecSchema = z
  .object({
    zoneId: z.string().trim().min(1).max(128),
    label: z.string().trim().min(1).max(128),
    networkPolicy: z.enum(["deny_all", "allowlist_only"]),
    allowedHosts: z.array(z.string()),
    idleHibernateSeconds: z.number().int().min(60).max(86_400)
  })
  .strict()
  .refine(
    (spec) => spec.networkPolicy !== "deny_all" || spec.allowedHosts.length === 0,
    {
      message: "Sandbox zones with networkPolicy 'deny_all' must have an empty allowedHosts list."
    }
  );

export interface SandboxZoneSpec {
  readonly zoneId: SecurityZoneId;
  readonly label: string;
  readonly networkPolicy: "deny_all" | "allowlist_only";
  readonly allowedHosts: readonly string[];
  readonly idleHibernateSeconds: number;
}

export interface SandboxRuntimeState {
  readonly zoneId: SecurityZoneId;
  readonly status: "hibernated" | "running" | "stopped" | "degraded";
  readonly containerId?: string;
  readonly lastActivityAtIso?: string;
  readonly activeLocksCleared?: number;
  readonly lastError?: string;
}

export interface SandboxDriver {
  ensureZoneRunning(spec: SandboxZoneSpec): Promise<SandboxRuntimeState>;
  hibernateZone(zoneId: SecurityZoneId): Promise<SandboxRuntimeState>;
  getZoneState(zoneId: SecurityZoneId): Promise<SandboxRuntimeState>;
}

export type ClientSurfaceTarget = "macos-tauri" | "ios-tauri" | "ios-pwa";
