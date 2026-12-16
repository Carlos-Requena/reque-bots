export type SandboxErrorCode = "invalid" | "not_found" | "conflict" | "unavailable";

export class SandboxZoneError extends Error {
  constructor(
    readonly code: SandboxErrorCode,
    message: string
  ) {
    super(message);
    this.name = "SandboxZoneError";
  }
}

export function describeFailure(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface StrictSchema<T> {
  safeParse(
    value: unknown
  ):
    | { readonly success: true; readonly data: T }
    | { readonly success: false; readonly error: { readonly issues: readonly SchemaIssue[] } };
}

interface SchemaIssue {
  readonly path: readonly (string | number)[];
  readonly message: string;
}

export function parseStrict<T>(schema: StrictSchema<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (result.success) {
    return result.data;
  }
  const issues = result.error.issues.map(({ path, message }) =>
    path.length === 0 ? message : `${path.join(".")}: ${message}`
  );
  throw new SandboxZoneError("invalid", `Invalid sandbox input: ${issues.join("; ")}`);
}
