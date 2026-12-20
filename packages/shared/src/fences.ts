export interface FencedBlock {
  readonly info: string;
  readonly content: string;
}

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*(.*?)[ \t]*$/;

/**
 * Splits Markdown into its top-level fenced code blocks and the text around them. A fence inside a
 * longer fence belongs to the outer block, so quoted syntax never counts as a block of its own. A
 * fence without an end is text.
 */
export function splitFencedBlocks(markdown: string): {
  readonly blocks: readonly FencedBlock[];
  readonly text: string;
} {
  const blocks: FencedBlock[] = [];
  const text: string[] = [];
  let open: { readonly fence: string; readonly info: string; readonly lines: string[] } | undefined;
  for (const line of markdown.split(/\r?\n/)) {
    const [, fence = "", info = ""] = FENCE_RE.exec(line) ?? [];
    if (open === undefined) {
      const isOpening = fence.length > 0 && !(fence.startsWith("`") && info.includes("`"));
      if (isOpening) {
        open = { fence, info, lines: [line] };
      } else {
        text.push(line);
      }
      continue;
    }
    open.lines.push(line);
    if (info.length === 0 && fence.startsWith(open.fence)) {
      blocks.push({ info: open.info, content: open.lines.slice(1, -1).join("\n") });
      open = undefined;
    }
  }
  return { blocks, text: [...text, ...(open?.lines ?? [])].join("\n").trim() };
}
