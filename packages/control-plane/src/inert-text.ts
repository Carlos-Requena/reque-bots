import { isInertPageText } from "@requena-bots/shared";
import { redactSecrets } from "./observability.js";

const EMPTY_TEXT = "(no text)";
const CUT_MARKER = "\n(cut)";
const MAX_SOURCE_CHARS = 200_000;
const KEPT_CONTROL_CHARS = new Set(["\n", "\t"]);

const READABLE_REPLACEMENTS: readonly (readonly [RegExp, string])[] = [
  [/<[a-z!/?][^<>]*>/gi, " "],
  [/\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s<>()[\]]*/gi, "(link)"],
  [/\bwww\.[^\s<>()[\]]*/gi, "(link)"],
  [/\b(javascript|vbscript|livescript|file|blob|data|https?)(\s*):/gi, "$1 -"],
  [/<(?=[\n\t]*[a-z!/?])/gi, "("],
  [/!(?=[\n\t]*\[)/g, ""],
  [/:(?=[\n\t]*\/[\n\t]*\/)/g, " "]
];

function stripControlChars(text: string): string {
  return Array.from(text)
    .filter((char) => KEPT_CONTROL_CHARS.has(char) || (char >= " " && char !== "\u007f"))
    .join("");
}

function flatten(text: string): string {
  return text.replace(/[\s<>!:&\\[\]]+/g, " ").replace(/www\./gi, "www ");
}

/**
 * Turns text of any origin into text that `isInertPageText` accepts, always the same way. Secrets are
 * redacted before anything is cut. HTML tags, images, remote URLs, and active schemes are removed or
 * defused; if something still hides behind an escape, all markup characters go.
 */
export function toInertPageText(text: string, maxChars: number): string {
  const clean = redactSecrets(
    stripControlChars(redactSecrets(text).slice(0, MAX_SOURCE_CHARS)).replace(
      /\\(?=[!-/:-@[-`{-~])/g,
      ""
    )
  );
  const readable = READABLE_REPLACEMENTS.reduce(
    (current, [pattern, replacement]) => current.replace(pattern, replacement),
    clean
  );
  const inert = isInertPageText(readable) ? readable : flatten(readable);
  const trimmed = inert.trim();
  if (trimmed.length <= maxChars) {
    return trimmed.length === 0 ? EMPTY_TEXT : trimmed;
  }
  const cut = trimmed.slice(0, maxChars - CUT_MARKER.length).replace(/[\uD800-\uDBFF]$/, "");
  return `${cut}${CUT_MARKER}`;
}
