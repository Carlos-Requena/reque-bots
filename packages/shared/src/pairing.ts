import { z } from "zod";
import { IsoTimestampSchema } from "./time.js";

export const MAX_PAIRED_DEVICES = 16;
export const MAX_DEVICE_NAME_LENGTH = 64;

/** 32 random bytes as unpadded base64url: tickets, poll tokens, and device bearer tokens. */
export const PairingSecretSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

/** The digits that the owner compares between the Mac and the phone. */
export const PairingCodeSchema = z.string().regex(/^\d{6}$/);

const PairingIdSchema = z.string().min(1).max(256);

export const DeviceNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(MAX_DEVICE_NAME_LENGTH)
  .regex(/^[^\p{C}\p{Zl}\p{Zp}]*$/u);

export const PairedDeviceSchema = z
  .object({
    id: PairingIdSchema,
    name: DeviceNameSchema,
    createdAt: IsoTimestampSchema,
    expiresAt: IsoTimestampSchema
  })
  .strict();
export type PairedDevice = z.infer<typeof PairedDeviceSchema>;

export const PairingStateSchema = z
  .object({
    devices: z.array(PairedDeviceSchema),
    pending: z
      .object({
        id: PairingIdSchema,
        expiresAt: IsoTimestampSchema,
        claim: z.object({ name: DeviceNameSchema, code: PairingCodeSchema }).strict().nullable()
      })
      .strict()
      .nullable()
  })
  .strict();
export type PairingState = z.infer<typeof PairingStateSchema>;

export const PairingStartRequestSchema = z.object({}).strict();

export const PairingStartResponseSchema = z
  .object({ id: PairingIdSchema, ticket: PairingSecretSchema, expiresAt: IsoTimestampSchema })
  .strict();
export type PairingStartResponse = z.infer<typeof PairingStartResponseSchema>;

export const PairingClaimRequestSchema = z
  .object({ ticket: PairingSecretSchema, name: DeviceNameSchema })
  .strict();

export const PairingClaimResponseSchema = z
  .object({
    pollToken: PairingSecretSchema,
    code: PairingCodeSchema,
    expiresAt: IsoTimestampSchema
  })
  .strict();
export type PairingClaimResponse = z.infer<typeof PairingClaimResponseSchema>;

export const PairingPollRequestSchema = z.object({ pollToken: PairingSecretSchema }).strict();

export const PairingPollResponseSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("pending") }).strict(),
  z
    .object({
      status: z.literal("approved"),
      token: PairingSecretSchema,
      expiresAt: IsoTimestampSchema
    })
    .strict()
]);
export type PairingPollResponse = z.infer<typeof PairingPollResponseSchema>;

export const PairingApproveRequestSchema = z
  .object({ id: PairingIdSchema, code: PairingCodeSchema })
  .strict();

/** Body of the cancel request, with a pending id, and of the revoke request, with a device id. */
export const PairingIdRequestSchema = z.object({ id: PairingIdSchema }).strict();

/** The canonical HTTPS origin of this Mac on its tailnet: lowercase, without port, path or trailing dot. */
export const TailscaleOriginSchema = z
  .string()
  .regex(/^https:\/\/(?=[^/]{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+ts\.net$/);

/**
 * `serve_inactive` means that nothing answers at the address yet, and `serve_wrong_target` that
 * something other than this daemon does. Only `ready` lets a phone reach the daemon.
 */
export const TailscaleStateSchema = z.enum([
  "ready",
  "serve_inactive",
  "serve_wrong_target",
  "https_disabled",
  "logged_out",
  "not_running",
  "not_installed",
  "error"
]);
export type TailscaleState = z.infer<typeof TailscaleStateSchema>;

/** A `foreground` proxy belongs to a running `tailscale serve` command and ends with it. */
export const TailscaleServeModeSchema = z.enum(["background", "foreground", "none"]);
export type TailscaleServeMode = z.infer<typeof TailscaleServeModeSchema>;

/**
 * `serving` tells whether Tailscale Serve publishes this daemon, so it is true only when `ready`.
 * `proxiedTarget` is what the address forwards to, and is absent for files and text.
 */
export const TailscaleStatusSchema = z
  .object({
    status: TailscaleStateSchema,
    installed: z.boolean(),
    running: z.boolean(),
    serving: z.boolean(),
    url: TailscaleOriginSchema.optional(),
    daemonPort: z.number().int().min(1).max(65_535),
    proxiedTarget: z.string().min(1).optional(),
    serveMode: TailscaleServeModeSchema,
    detail: z.string().min(1).optional()
  })
  .strict()
  .refine((value) => value.serving === (value.status === "ready"), {
    message: "Serve publishes the daemon exactly when the status is ready.",
    path: ["serving"]
  })
  .refine(
    (value) => value.status !== "ready" || (value.url !== undefined && value.serveMode !== "none"),
    { message: "A ready status needs its address and serve mode.", path: ["url"] }
  );
export type TailscaleStatus = z.infer<typeof TailscaleStatusSchema>;

/** Body of the enable and disable requests. The daemon picks the port and the address itself. */
export const TailscaleActionRequestSchema = z.object({}).strict();
