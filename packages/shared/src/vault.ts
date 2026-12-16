import { z } from "zod";
import { IdSchema, IsoTimestampSchema } from "./api.js";

/** Shorter secrets would make response scrubbing match ordinary text. */
export const MIN_VAULT_SECRET_CHARS = 8;
export const MAX_VAULT_SECRET_CHARS = 8192;

const FORBIDDEN_INJECTION_HEADERS = new Set([
  "connection",
  "content-length",
  "content-type",
  "expect",
  "host",
  "keep-alive",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade"
]);

const SecretNameSchema = z.string().trim().min(1).max(128);
const AllowedHostsSchema = z.array(z.string().max(253)).min(1).max(100);
const InjectionHeaderSchema = z
  .string()
  .max(128)
  .regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/, "Not a valid HTTP header name.")
  .transform((value) => value.toLowerCase())
  .refine((value) => !FORBIDDEN_INJECTION_HEADERS.has(value), {
    message: "This header cannot carry a credential."
  });
const InjectionPrefixSchema = z
  .string()
  .max(64)
  .regex(/^[\x20-\x7e]*$/, "The prefix must be printable ASCII.");

const SecretValueSchema = z
  .string()
  .min(MIN_VAULT_SECRET_CHARS)
  .max(MAX_VAULT_SECRET_CHARS)
  .regex(
    /^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/,
    "The secret must be printable ASCII without surrounding spaces or line breaks."
  );

/** Everything a client may ever learn about a stored secret. The value itself is write-only. */
export const VaultSecretMetadataSchema = z
  .object({
    id: IdSchema,
    name: SecretNameSchema,
    allowedHosts: AllowedHostsSchema,
    injectionHeader: InjectionHeaderSchema,
    injectionPrefix: InjectionPrefixSchema,
    createdAtIso: IsoTimestampSchema,
    rotatedAtIso: IsoTimestampSchema.optional(),
    lastUsedAtIso: IsoTimestampSchema.optional()
  })
  .strict();
export type VaultSecretMetadata = z.infer<typeof VaultSecretMetadataSchema>;

export const CreateVaultSecretRequestSchema = z
  .object({
    name: SecretNameSchema,
    value: SecretValueSchema,
    allowedHosts: AllowedHostsSchema,
    injectionHeader: InjectionHeaderSchema.default("authorization"),
    injectionPrefix: InjectionPrefixSchema.default("Bearer ")
  })
  .strict();
export type CreateVaultSecretRequest = z.input<typeof CreateVaultSecretRequestSchema>;

export const RotateVaultSecretRequestSchema = z.object({ value: SecretValueSchema }).strict();
export type RotateVaultSecretRequest = z.infer<typeof RotateVaultSecretRequestSchema>;
