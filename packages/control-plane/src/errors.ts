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

export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
