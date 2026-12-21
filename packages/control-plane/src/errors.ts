export type ControlPlaneErrorCode =
  | "invalid"
  | "unauthorized"
  | "not_found"
  | "conflict"
  | "forbidden"
  | "rate_limited"
  | "upstream_failed";

export class ControlPlaneError extends Error {
  constructor(
    readonly code: ControlPlaneErrorCode,
    message: string,
    readonly issues: readonly string[] = []
  ) {
    super(message);
    this.name = "ControlPlaneError";
  }
}

interface SchemaIssue {
  readonly path: readonly (string | number)[];
  readonly message: string;
}

/** Structural view of a Zod schema, so callers outside `shared` need no direct Zod dependency. */
export interface InputSchema<T> {
  safeParse(
    value: unknown
  ):
    | { readonly success: true; readonly data: T }
    | { readonly success: false; readonly error: { readonly issues: readonly SchemaIssue[] } };
}

/** Parses untrusted input and converts schema failures into an `invalid` ControlPlaneError. */
export function parseInput<T>(schema: InputSchema<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (result.success) {
    return result.data;
  }
  const issues = result.error.issues.map((issue) =>
    issue.path.length === 0 ? issue.message : `${issue.path.join(".")}: ${issue.message}`
  );
  throw new ControlPlaneError("invalid", `Invalid input: ${issues.join("; ")}`, issues);
}

/** Throws a `conflict` when `signal` already aborted, so a cancelled turn causes no more effects. */
export function assertNotAborted(signal: AbortSignal | undefined, message: string): void {
  if (signal?.aborted === true) {
    throw new ControlPlaneError("conflict", message);
  }
}

export function describeError(error: unknown): string {
  if (error instanceof AggregateError) {
    if (error.message.trim().length > 0) {
      return error.message;
    }
    const nested = error.errors
      .map((entry) => describeError(entry))
      .filter((text) => text.trim().length > 0);
    if (nested.length > 0) {
      return nested.join("; ");
    }
  }
  if (error instanceof ControlPlaneError) {
    return error.message;
  }
  if (error instanceof Error) {
    const code = (error as { readonly code?: unknown }).code;
    const codeText = typeof code === "string" && code.trim().length > 0 ? code.trim() : undefined;
    if (error.message.trim().length > 0) {
      return codeText !== undefined && !error.message.includes(codeText)
        ? `${codeText}: ${error.message}`
        : error.message;
    }
    if (codeText !== undefined) {
      return codeText;
    }
    if (error.cause !== undefined) {
      const causeText = describeError(error.cause);
      if (causeText.trim().length > 0) {
        return causeText;
      }
    }
    return error.name;
  }
  return String(error);
}
