import { createElement, Fragment, memo, type ReactNode } from "react";
import { BOT_ACTION_FENCE, MAX_MESSAGE_CHARS } from "@requena-bots/shared";
import MarkdownIt, { type Token } from "markdown-it";
import { ChatLink } from "./ChatLink.js";

export function MentionText({ text }: { text: string }) {
  if (!text.includes("@")) return text;
  return text.split(/(?<![\p{L}\d._-])(@[\p{L}\d_-]+(?: Bot)?)/giu).map((part, i) =>
    i % 2 === 1 ? (
      <span className="mention" key={i}>
        {part}
      </span>
    ) : (
      part
    )
  );
}

const parser = new MarkdownIt({ html: false, linkify: false });

export function markdownSnippet(text: string) {
  const maxLength = 200;
  const head = text.slice(0, maxLength * 2);
  const [, marker, info] = /^\s*(`{3,}|~{3,})[ \t]*([^\r\n]*)/.exec(head) ?? [];
  let snippet = head;
  if (marker && info?.trim() === BOT_ACTION_FENCE) {
    const source = text.slice(0, MAX_MESSAGE_CHARS);
    const end = /^ {0,3}(`{3,}|~{3,})[ \t]*$/gm;
    for (const match of source.matchAll(end)) {
      if (!match[1]?.startsWith(marker)) continue;
      const start = match.index + match[0].length;
      snippet = source.slice(start).trimStart().slice(0, maxLength * 2);
      break;
    }
  }
  return parser.parse(snippet, {}).map((token) => {
    if (token.type === "inline") return token.children?.map((t) =>
      t.type === "softbreak" || t.type === "hardbreak" ? " " : t.content
    ).join("");
    return token.type === "fence" && token.info.trim() !== BOT_ACTION_FENCE ? token.content : "";
  }).filter(Boolean).join(" ").slice(0, maxLength);
}

const tags = new Set([
  "p", "strong", "em", "s", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "ul", "li",
  "thead", "tbody", "tr", "th", "td"
]);

function renderTokens(tokens: Token[]) {
  let index = 0;
  function group(): ReactNode[] {
    const nodes: ReactNode[] = [];
    while (index < tokens.length) {
      const key = index;
      const token = tokens[index++];
      if (!token || token.nesting === -1) break;
      if (token.nesting === 1) {
        const children = group();
        if (token.hidden) nodes.push(<Fragment key={key}>{children}</Fragment>);
        else if (token.tag === "a") nodes.push(<ChatLink key={key} href={String(token.attrGet("href") ?? "")}>{children}</ChatLink>);
        else if (token.tag === "ol") nodes.push(<ol key={key} start={Number(token.attrGet("start") ?? 1)}>{children}</ol>);
        else if (token.tag === "table") nodes.push(
          <div className="chat-table" key={key} tabIndex={0} role="region" aria-label="Tabla">
            <table>{children}</table>
          </div>
        );
        else if (tags.has(token.tag)) nodes.push(createElement(token.tag, { key }, children));
        continue;
      }
      switch (token.type) {
        case "inline": {
          const children = token.children ?? [];
          nodes.push(children.some((child) => child.level > 64) ? token.content :
            <Fragment key={key}>{renderTokens(children)}</Fragment>);
          break;
        }
        case "text": nodes.push(<MentionText key={key} text={token.content} />); break;
        case "image": nodes.push(token.content); break;
        case "softbreak":
        case "hardbreak": nodes.push(<br key={key} />); break;
        case "hr": nodes.push(<hr key={key} />); break;
        case "code_inline": nodes.push(<code key={key}>{token.content}</code>); break;
        case "code_block":
        case "fence": nodes.push(<pre key={key} tabIndex={0}><code>{token.content}</code></pre>); break;
      }
    }
    return nodes;
  }
  return group();
}

export const ChatMarkdown = memo(function ChatMarkdown({ text }: { text: string }) {
  return <div className="chat-markdown">{renderTokens(parser.parse(text, {}))}</div>;
});
