import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const ROOTS = ["packages", "apps"];
const ALWAYS_IGNORED_DIRS = new Set(["node_modules", "src-tauri"]);
const WORKSPACE_ROOT_IGNORED_DIRS = new Set(["dist", "dist-types", "build", "coverage"]);
const SOURCE_EXTENSIONS = /\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts)$/;

const ALLOWED_SINGLE_LINE_PATTERNS = [
  /^\/\/\/\s*<reference\b.+\/>\s*$/,
  /^\/\/\s*SPDX-License-Identifier:\s*\S+/,
  /^\/\/\s*prettier-ignore\s*$/,
  /^\/\/\s*@ts-expect-error(?:\s+--|\s*:)\s*\S+/,
  /^\/\/\s*(?:See\s+)?https?:\/\/\S+\s*$/i
];

function collectSourceFiles(dir, repoRoot, result = []) {
  for (const entry of readdirSync(dir)) {
    if (ALWAYS_IGNORED_DIRS.has(entry)) {
      continue;
    }
    const full = join(dir, entry);
    const relSegments = relative(repoRoot, full).split(sep);
    if (relSegments.length === 3 && WORKSPACE_ROOT_IGNORED_DIRS.has(entry)) {
      continue;
    }
    const stat = statSync(full);
    if (stat.isDirectory()) {
      collectSourceFiles(full, repoRoot, result);
    } else if (SOURCE_EXTENSIONS.test(entry) && !entry.endsWith(".d.ts")) {
      result.push(full);
    }
  }
  return result;
}

function getScriptKind(filePath) {
  if (filePath.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (filePath.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (/\.(?:js|mjs|cjs)$/.test(filePath)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function isExportContractJSDoc(content, commentEnd) {
  const after = content.slice(commentEnd).trimStart();
  return /^export\s+(?:async\s+)?(?:function|class|const|interface|type|enum)\b/.test(after);
}

export function findDisallowedComments(content, filePath, repoRoot = process.cwd()) {
  const sourceFile = ts.createSourceFile(
    filePath,
    content,
    ts.ScriptTarget.Latest,
    true,
    getScriptKind(filePath)
  );

  const jsxTextSpans = [];
  const seen = new Map();

  function collectJsxTextSpans(node) {
    if (ts.isJsxText(node)) {
      jsxTextSpans.push({ pos: node.pos, end: node.end });
    }
    for (const child of node.getChildren(sourceFile)) {
      collectJsxTextSpans(child);
    }
  }

  function isInsideJsxText(pos) {
    return jsxTextSpans.some((span) => pos >= span.pos && pos < span.end);
  }

  function recordRanges(ranges) {
    if (ranges === undefined) {
      return;
    }
    for (const range of ranges) {
      if (isInsideJsxText(range.pos)) {
        continue;
      }
      const key = `${range.pos}:${range.end}`;
      if (!seen.has(key)) {
        seen.set(key, range);
      }
    }
  }

  function visit(node) {
    if (!ts.isJsxText(node)) {
      recordRanges(ts.getLeadingCommentRanges(content, node.pos));
      recordRanges(ts.getTrailingCommentRanges(content, node.end));
    }
    for (const child of node.getChildren(sourceFile)) {
      visit(child);
    }
  }

  collectJsxTextSpans(sourceFile);
  visit(sourceFile);

  const violations = [];
  const sortedRanges = Array.from(seen.values()).sort((a, b) => a.pos - b.pos);

  for (const range of sortedRanges) {
    const text = content.slice(range.pos, range.end);
    const line = sourceFile.getLineAndCharacterOfPosition(range.pos).line + 1;

    if (range.kind === ts.SyntaxKind.SingleLineCommentTrivia) {
      const isAllowed = ALLOWED_SINGLE_LINE_PATTERNS.some((pattern) => pattern.test(text));
      if (!isAllowed) {
        violations.push({
          file: relative(repoRoot, filePath),
          line,
          text
        });
      }
    } else {
      const isJSDoc = text.startsWith("/**") && !text.startsWith("/***");
      const isSpdx = /^\/\*\s*SPDX-License-Identifier:\s*\S+/.test(text);
      if (!isSpdx && !(isJSDoc && isExportContractJSDoc(content, range.end))) {
        violations.push({
          file: relative(repoRoot, filePath),
          line,
          text: text.split(/\r?\n/)[0] ?? text
        });
      }
    }
  }

  return violations;
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  const repoRoot = process.cwd();
  const files = ROOTS.flatMap((root) => {
    const fullRoot = join(repoRoot, root);
    return existsSync(fullRoot) ? collectSourceFiles(fullRoot, repoRoot) : [];
  });

  const allViolations = files.flatMap((file) =>
    findDisallowedComments(readFileSync(file, "utf8"), file, repoRoot)
  );

  if (allViolations.length > 0) {
    console.error(
      "Poteto no-comments check failed. Narrative comments (inline, trailing, or block) are disallowed; use self-explanatory code, an exported /** JSDoc contract */, a pure reference URL (`// See https://...`), or `// @ts-expect-error -- reason`.\n"
    );
    for (const violation of allViolations) {
      console.error(`  ${violation.file}:${violation.line}  ${violation.text}`);
    }
    process.exit(1);
  }
}
