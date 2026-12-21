export const BYTES_PER_TOKEN = 4;

/** Estimates tokens from UTF-8 bytes, which counts accented, CJK, and emoji text conservatively. */
export function estimateTokens(text: string): number {
  return Math.ceil(Buffer.byteLength(text, "utf8") / BYTES_PER_TOKEN);
}

function isContinuationByte(byte: number | undefined): boolean {
  return ((byte ?? 0) & 0xc0) === 0x80;
}

/** Truncates to at most `maxBytes` UTF-8 bytes, marker included, without splitting a character. */
export function truncateUtf8(text: string, maxBytes: number, marker = "…"): string {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= maxBytes) {
    return text;
  }
  let end = Math.max(0, maxBytes - Buffer.byteLength(marker, "utf8"));
  while (end > 0 && isContinuationByte(bytes[end])) {
    end -= 1;
  }
  return bytes.subarray(0, end).toString("utf8") + marker;
}

/** Cuts to at most `maxChars` characters, marker included, without splitting a surrogate pair. */
export function cutChars(text: string, maxChars: number, marker = "…"): string {
  return text.length <= maxChars
    ? text
    : text.slice(0, maxChars - marker.length).replace(/[\uD800-\uDBFF]$/, "") + marker;
}

/** The text of an MCP result, or its JSON if it holds anything but text. */
export function describeMcpResult(result: Readonly<Record<string, unknown>>): string {
  const { content, structuredContent } = result;
  const texts = Array.isArray(content)
    ? content.map((item: unknown) =>
        typeof item === "object" && item !== null && "text" in item && typeof item.text === "string"
          ? item.text
          : undefined
      )
    : [];
  const isPlainText =
    structuredContent === undefined && texts.length > 0 && !texts.includes(undefined);
  return isPlainText ? texts.join("\n") : JSON.stringify(result);
}

/** The largest count from 0 to `total` whose rendering fits `maxBytes`, and that rendering. */
export function fitCount(
  total: number,
  maxBytes: number,
  render: (count: number) => string
): { readonly count: number; readonly text: string } {
  let best = { count: 0, text: render(0) };
  let low = 1;
  let high = total;
  while (low <= high) {
    const count = Math.floor((low + high) / 2);
    const text = render(count);
    if (Buffer.byteLength(text, "utf8") <= maxBytes) {
      best = { count, text };
      low = count + 1;
    } else {
      high = count - 1;
    }
  }
  return best;
}

export interface BoundedText {
  readonly text: string;
  readonly omittedBytes: number;
}

const HEAD_SHARE = 0.75;
const OMISSION_MARKER_BYTES = 64;

/** Cuts the middle out of a text so that it fits `maxBytes`, marker included. */
export function boundMiddleUtf8(text: string, maxBytes: number): BoundedText {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= maxBytes) {
    return { text, omittedBytes: 0 };
  }
  const available = Math.max(0, maxBytes - OMISSION_MARKER_BYTES);
  let headEnd = Math.floor(available * HEAD_SHARE);
  let tailStart = bytes.length - (available - headEnd);
  while (headEnd > 0 && isContinuationByte(bytes[headEnd])) {
    headEnd -= 1;
  }
  while (tailStart < bytes.length && isContinuationByte(bytes[tailStart])) {
    tailStart += 1;
  }
  const omittedBytes = tailStart - headEnd;
  const head = bytes.subarray(0, headEnd).toString("utf8");
  const tail = bytes.subarray(tailStart).toString("utf8");
  return { text: `${head}\n[... ${omittedBytes} bytes omitted ...]\n${tail}`, omittedBytes };
}
