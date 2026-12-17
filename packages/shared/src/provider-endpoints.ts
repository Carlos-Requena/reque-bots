import { z } from "zod";
import { IdSchema, IsoTimestampSchema } from "./api.js";

export const ProviderEndpointKindSchema = z.enum(["openai_compatible", "anthropic_api"]);
export type ProviderEndpointKind = z.infer<typeof ProviderEndpointKindSchema>;

export const ProviderPresetIdSchema = z.enum([
  "ollama",
  "lmstudio",
  "openai",
  "anthropic",
  "gemini",
  "grok",
  "openrouter",
  "deepseek",
  "custom"
]);
export type ProviderPresetId = z.infer<typeof ProviderPresetIdSchema>;

export const ProviderModelIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:/@[\]-]*$/, "Model names must be plain model identifiers.");

const EndpointNameSchema = z.string().trim().min(1).max(128);
const EndpointBaseUrlSchema = z.string().trim().min(1).max(512);

/** Curated connection template for a local or cloud model provider. */
export interface ProviderEndpointPreset {
  readonly preset: ProviderPresetId;
  readonly label: string;
  readonly kind: ProviderEndpointKind;
  readonly baseUrl: string;
  readonly defaultModel: string;
  readonly allowLoopback: boolean;
  readonly requiresApiKey: boolean;
  readonly vaultHost?: string;
  readonly vaultHeader?: string;
  readonly vaultPrefix?: string;
  readonly description: string;
}

export const PROVIDER_ENDPOINT_PRESETS: readonly ProviderEndpointPreset[] = Object.freeze([
  Object.freeze({
    preset: "ollama",
    label: "Ollama (Local)",
    kind: "openai_compatible",
    baseUrl: "http://127.0.0.1:11434/v1",
    defaultModel: "llama3.2",
    allowLoopback: true,
    requiresApiKey: false,
    description: "Run open-weight models locally through Ollama's OpenAI-compatible API."
  }),
  Object.freeze({
    preset: "lmstudio",
    label: "LM Studio (Local)",
    kind: "openai_compatible",
    baseUrl: "http://127.0.0.1:1234/v1",
    defaultModel: "local-model",
    allowLoopback: true,
    requiresApiKey: false,
    description: "Connect to LM Studio's local OpenAI-compatible server on 127.0.0.1."
  }),
  Object.freeze({
    preset: "openai",
    label: "OpenAI API",
    kind: "openai_compatible",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4.1",
    allowLoopback: false,
    requiresApiKey: true,
    vaultHost: "api.openai.com",
    vaultHeader: "authorization",
    vaultPrefix: "Bearer ",
    description: "Official OpenAI Chat Completions API authenticated via Write-Only Vault."
  }),
  Object.freeze({
    preset: "anthropic",
    label: "Anthropic API",
    kind: "anthropic_api",
    baseUrl: "https://api.anthropic.com",
    defaultModel: "claude-sonnet-4-5",
    allowLoopback: false,
    requiresApiKey: true,
    vaultHost: "api.anthropic.com",
    vaultHeader: "x-api-key",
    vaultPrefix: "",
    description: "Official Anthropic Messages API authenticated via Write-Only Vault."
  }),
  Object.freeze({
    preset: "gemini",
    label: "Google Gemini",
    kind: "openai_compatible",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    defaultModel: "gemini-2.5-flash",
    allowLoopback: false,
    requiresApiKey: true,
    vaultHost: "generativelanguage.googleapis.com",
    vaultHeader: "authorization",
    vaultPrefix: "Bearer ",
    description: "Google AI Studio Gemini models over the OpenAI-compatible endpoint."
  }),
  Object.freeze({
    preset: "grok",
    label: "xAI Grok",
    kind: "openai_compatible",
    baseUrl: "https://api.x.ai/v1",
    defaultModel: "grok-3",
    allowLoopback: false,
    requiresApiKey: true,
    vaultHost: "api.x.ai",
    vaultHeader: "authorization",
    vaultPrefix: "Bearer ",
    description: "xAI Grok models via the OpenAI-compatible API."
  }),
  Object.freeze({
    preset: "openrouter",
    label: "OpenRouter",
    kind: "openai_compatible",
    baseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "openrouter/auto",
    allowLoopback: false,
    requiresApiKey: true,
    vaultHost: "openrouter.ai",
    vaultHeader: "authorization",
    vaultPrefix: "Bearer ",
    description: "Multi-model router across OpenAI, Anthropic, Google, Meta, and DeepSeek."
  }),
  Object.freeze({
    preset: "deepseek",
    label: "DeepSeek",
    kind: "openai_compatible",
    baseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-chat",
    allowLoopback: false,
    requiresApiKey: true,
    vaultHost: "api.deepseek.com",
    vaultHeader: "authorization",
    vaultPrefix: "Bearer ",
    description: "DeepSeek Chat and Reasoner models over the OpenAI-compatible API."
  }),
  Object.freeze({
    preset: "custom",
    label: "Custom Endpoint",
    kind: "openai_compatible",
    baseUrl: "https://api.example.com/v1",
    defaultModel: "default",
    allowLoopback: false,
    requiresApiKey: true,
    vaultHeader: "authorization",
    vaultPrefix: "Bearer ",
    description: "Any custom HTTPS OpenAI-compatible or Anthropic-compatible model endpoint."
  })
]);

/** Stored provider endpoint configuration. Credentials live only in the Write-Only Vault. */
export const ProviderEndpointRecordSchema = z
  .object({
    id: IdSchema,
    name: EndpointNameSchema,
    preset: ProviderPresetIdSchema,
    kind: ProviderEndpointKindSchema,
    baseUrl: EndpointBaseUrlSchema,
    defaultModel: ProviderModelIdSchema,
    vaultSecretId: IdSchema.optional(),
    allowLoopback: z.boolean().default(false),
    enabled: z.boolean().default(true),
    createdAtIso: IsoTimestampSchema,
    updatedAtIso: IsoTimestampSchema
  })
  .strict();
export type ProviderEndpointRecord = z.infer<typeof ProviderEndpointRecordSchema>;

export const CreateProviderEndpointRequestSchema = z
  .object({
    id: IdSchema.optional(),
    name: EndpointNameSchema,
    preset: ProviderPresetIdSchema.default("custom"),
    kind: ProviderEndpointKindSchema.default("openai_compatible"),
    baseUrl: EndpointBaseUrlSchema,
    defaultModel: ProviderModelIdSchema,
    vaultSecretId: IdSchema.optional(),
    allowLoopback: z.boolean().default(false),
    enabled: z.boolean().default(true)
  })
  .strict();
export type CreateProviderEndpointRequest = z.input<typeof CreateProviderEndpointRequestSchema>;

export const PatchProviderEndpointRequestSchema = z
  .object({
    name: EndpointNameSchema.optional(),
    preset: ProviderPresetIdSchema.optional(),
    kind: ProviderEndpointKindSchema.optional(),
    baseUrl: EndpointBaseUrlSchema.optional(),
    defaultModel: ProviderModelIdSchema.optional(),
    vaultSecretId: IdSchema.nullable().optional(),
    allowLoopback: z.boolean().optional(),
    enabled: z.boolean().optional()
  })
  .strict()
  .refine((patch) => Object.values(patch).some((value) => value !== undefined), {
    message: "A provider endpoint patch must change at least one field."
  });
export type PatchProviderEndpointRequest = z.infer<typeof PatchProviderEndpointRequestSchema>;

export const ProviderEndpointTestResultSchema = z
  .object({
    endpointId: IdSchema,
    ok: z.boolean(),
    statusCode: z.number().int().min(100).max(599).optional(),
    detail: z.string().min(1),
    discoveredModels: z.array(z.string()).default([]),
    latencyMs: z.number().int().nonnegative()
  })
  .strict();
export type ProviderEndpointTestResult = z.infer<typeof ProviderEndpointTestResultSchema>;
