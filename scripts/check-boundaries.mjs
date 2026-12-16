import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const SOURCE_EXTENSIONS = /\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts)$/;
const ALWAYS_IGNORED_DIRS = new Set(["node_modules", "src-tauri"]);
const WORKSPACE_ROOT_IGNORED_DIRS = new Set(["dist", "dist-types", "build", "coverage"]);
const NODE_REFERENCE_DIRECTIVE_RE = /^\/\/\/\s*<reference\s+types=["']node(?:\/[^"']*)?["']\s*\/>/m;
const NODE_BUILTINS = new Set([
  ...builtinModules,
  ...builtinModules.map((mod) => (mod.startsWith("node:") ? mod : `node:${mod}`))
]);

const WORKSPACE_ALLOWLIST = {
  "packages/shared": {
    allowedInternal: new Set([]),
    forbidAllNodeBuiltins: true,
    forbidFs: true,
    forbidProcessAccess: true,
    forbidFetchGlobal: true
  },
  "packages/providers": {
    allowedInternal: new Set(["packages/shared"]),
    forbidAllNodeBuiltins: false,
    forbidFs: false,
    forbidProcessAccess: false,
    forbidFetchGlobal: false
  },
  "packages/sandbox": {
    allowedInternal: new Set(["packages/shared"]),
    forbidAllNodeBuiltins: false,
    forbidFs: true,
    forbidProcessAccess: true,
    forbidFetchGlobal: false
  },
  "packages/control-plane": {
    allowedInternal: new Set(["packages/shared", "packages/providers", "packages/sandbox"]),
    forbidAllNodeBuiltins: false,
    forbidFs: false,
    forbidProcessAccess: false,
    forbidFetchGlobal: false
  },
  "apps/daemon": {
    allowedInternal: new Set([
      "packages/shared",
      "packages/providers",
      "packages/sandbox",
      "packages/control-plane"
    ]),
    forbidAllNodeBuiltins: false,
    forbidFs: false,
    forbidProcessAccess: false,
    forbidFetchGlobal: false
  },
  "apps/client": {
    allowedInternal: new Set(["packages/shared"]),
    forbidAllNodeBuiltins: true,
    forbidFs: true,
    forbidProcessAccess: true,
    forbidFetchGlobal: false
  }
};

const SCOPE_TO_WORKSPACE = {
  "@requena-bots/shared": "packages/shared",
  "@requena-bots/providers": "packages/providers",
  "@requena-bots/sandbox": "packages/sandbox",
  "@requena-bots/control-plane": "packages/control-plane",
  "@requena-bots/daemon": "apps/daemon",
  "@requena-bots/client": "apps/client"
};

function getWorkspaceKey(filePath, repoRoot) {
  const rel = relative(repoRoot, filePath).split(sep);
  if (rel.length < 2) {
    return null;
  }
  if (rel[0] !== "packages" && rel[0] !== "apps") {
    return null;
  }
  return `${rel[0]}/${rel[1]}`;
}

function resolveTargetWorkspace(specifier, filePath, repoRoot) {
  if (specifier.startsWith("@requena-bots/")) {
    const scopeName = specifier.split("/").slice(0, 2).join("/");
    return SCOPE_TO_WORKSPACE[scopeName] ?? `unknown:${scopeName}`;
  }
  if (specifier.startsWith(".") || specifier.startsWith("/")) {
    const targetPath = specifier.startsWith("/")
      ? specifier
      : resolve(dirname(filePath), specifier);
    const rel = relative(repoRoot, targetPath);
    if (rel.startsWith("..")) {
      return `outside-repo:${specifier}`;
    }
    return getWorkspaceKey(targetPath, repoRoot) ?? `repo-root:${rel}`;
  }
  return null;
}

function isFsBuiltin(specifier) {
  return (
    specifier === "fs" ||
    specifier === "node:fs" ||
    specifier === "fs/promises" ||
    specifier === "node:fs/promises"
  );
}

function isProcessBuiltin(specifier) {
  return specifier === "process" || specifier === "node:process";
}

function getLine(sourceFile, node) {
  return sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
}

function getScriptKind(filePath) {
  if (filePath.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (filePath.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (/\.(?:js|mjs|cjs)$/.test(filePath)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function isTestFile(filePath) {
  return /\.test\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts)$/.test(filePath);
}

export function checkSourceBoundaries(content, filePath, repoRoot = process.cwd()) {
  const violations = [];
  const ownerWorkspace = getWorkspaceKey(filePath, repoRoot);
  if (ownerWorkspace === null) {
    return violations;
  }

  const policy = WORKSPACE_ALLOWLIST[ownerWorkspace];
  const relFile = relative(repoRoot, filePath);
  if (policy === undefined) {
    violations.push({
      file: relFile,
      line: 1,
      message: `Unknown workspace '${ownerWorkspace}' is denied by default. Register its trust boundary in scripts/check-boundaries.mjs.`
    });
    return violations;
  }

  const testFile = isTestFile(filePath);
  if (!testFile && (policy.forbidProcessAccess || policy.forbidAllNodeBuiltins)) {
    const match = NODE_REFERENCE_DIRECTIVE_RE.exec(content);
    if (match !== null) {
      const line = content.slice(0, match.index).split(/\r?\n/).length;
      violations.push({
        file: relFile,
        line,
        message: `CRITICAL TRUST BOUNDARY VIOLATION: '${ownerWorkspace}' cannot include '/// <reference types="node" />'.`
      });
    }
  }

  const sourceFile = ts.createSourceFile(
    filePath,
    content,
    ts.ScriptTarget.Latest,
    true,
    getScriptKind(filePath)
  );

  function checkSpecifier(specifier, node) {
    const line = getLine(sourceFile, node);

    if (specifier === "module" || specifier === "node:module") {
      violations.push({
        file: relFile,
        line,
        message: `Importing '${specifier}' is forbidden in ${ownerWorkspace}; createRequire cannot be used to bypass boundaries.`
      });
      return;
    }

    if (!testFile && policy.forbidAllNodeBuiltins && NODE_BUILTINS.has(specifier)) {
      violations.push({
        file: relFile,
        line,
        message: `Boundary violation: '${ownerWorkspace}' cannot import Node built-in '${specifier}'.`
      });
      return;
    }

    if (!testFile && policy.forbidProcessAccess && isProcessBuiltin(specifier)) {
      violations.push({
        file: relFile,
        line,
        message: `CRITICAL TRUST BOUNDARY VIOLATION: '${ownerWorkspace}' cannot import '${specifier}'.`
      });
      return;
    }

    if (!testFile && policy.forbidFs && isFsBuiltin(specifier)) {
      violations.push({
        file: relFile,
        line,
        message: `CRITICAL TRUST BOUNDARY VIOLATION: '${ownerWorkspace}' cannot import filesystem module '${specifier}'.`
      });
      return;
    }

    const targetWorkspace = resolveTargetWorkspace(specifier, filePath, repoRoot);
    if (targetWorkspace === null || targetWorkspace === ownerWorkspace) {
      return;
    }

    if (!policy.allowedInternal.has(targetWorkspace)) {
      violations.push({
        file: relFile,
        line,
        message: `Boundary violation: '${ownerWorkspace}' cannot import '${specifier}' (resolves to '${targetWorkspace}'). Allowed internal deps: [${Array.from(policy.allowedInternal).join(", ")}].`
      });
    }
  }

  function visit(node) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      checkSpecifier(node.moduleSpecifier.text, node.moduleSpecifier);
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      checkSpecifier(node.moduleSpecifier.text, node.moduleSpecifier);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteral(node.moduleReference.expression)
    ) {
      checkSpecifier(node.moduleReference.expression.text, node.moduleReference.expression);
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    ) {
      checkSpecifier(node.argument.literal.text, node.argument.literal);
    } else if (ts.isCallExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        const arg = node.arguments[0];
        if (arg !== undefined && ts.isStringLiteralLike(arg)) {
          checkSpecifier(arg.text, arg);
        } else {
          violations.push({
            file: relFile,
            line: getLine(sourceFile, node),
            message: `Non-literal dynamic import() is forbidden in ${ownerWorkspace} because it bypasses static boundary checks.`
          });
        }
      } else if (ts.isIdentifier(node.expression) && node.expression.text === "require") {
        const arg = node.arguments[0];
        if (arg !== undefined && ts.isStringLiteralLike(arg)) {
          checkSpecifier(arg.text, arg);
        } else {
          violations.push({
            file: relFile,
            line: getLine(sourceFile, node),
            message: `Non-literal require() is forbidden in ${ownerWorkspace}.`
          });
        }
      } else if (
        (ts.isIdentifier(node.expression) && node.expression.text === "createRequire") ||
        (ts.isPropertyAccessExpression(node.expression) &&
          node.expression.name.text === "createRequire")
      ) {
        violations.push({
          file: relFile,
          line: getLine(sourceFile, node),
          message: `createRequire() is forbidden in ${ownerWorkspace}.`
        });
      }
    }

    if (!testFile) {
      if (policy.forbidProcessAccess) {
        if (ts.isIdentifier(node) && node.text === "process") {
          const parent = node.parent;
          const isDeclarationOrTypeKey =
            (ts.isPropertyAssignment(parent) && parent.name === node) ||
            (ts.isPropertySignature(parent) && parent.name === node) ||
            (ts.isMethodDeclaration(parent) && parent.name === node) ||
            (ts.isPropertyAccessExpression(parent) && parent.name === node);
          if (!isDeclarationOrTypeKey) {
            violations.push({
              file: relFile,
              line: getLine(sourceFile, node),
              message: `CRITICAL TRUST BOUNDARY VIOLATION: '${ownerWorkspace}' cannot access Node 'process' or 'process.env'.`
            });
          }
        } else if (ts.isPropertyAccessExpression(node) && node.name.text === "process") {
          violations.push({
            file: relFile,
            line: getLine(sourceFile, node),
            message: `CRITICAL TRUST BOUNDARY VIOLATION: '${ownerWorkspace}' cannot access '.process'.`
          });
        } else if (
          ts.isElementAccessExpression(node) &&
          ts.isStringLiteralLike(node.argumentExpression) &&
          node.argumentExpression.text === "process"
        ) {
          violations.push({
            file: relFile,
            line: getLine(sourceFile, node),
            message: `CRITICAL TRUST BOUNDARY VIOLATION: '${ownerWorkspace}' cannot access '["process"]'.`
          });
        }
      }

      if (policy.forbidFetchGlobal) {
        if (ts.isIdentifier(node) && node.text === "fetch") {
          const parent = node.parent;
          const isPropertyKey =
            (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
            (ts.isPropertyAssignment(parent) && parent.name === node) ||
            (ts.isPropertySignature(parent) && parent.name === node) ||
            (ts.isMethodDeclaration(parent) && parent.name === node);
          if (!isPropertyKey) {
            violations.push({
              file: relFile,
              line: getLine(sourceFile, node),
              message: `Boundary violation: '${ownerWorkspace}' must remain pure domain logic without network 'fetch'.`
            });
          }
        } else if (
          ts.isPropertyAccessExpression(node) &&
          node.name.text === "fetch" &&
          ts.isIdentifier(node.expression) &&
          (node.expression.text === "globalThis" || node.expression.text === "global")
        ) {
          violations.push({
            file: relFile,
            line: getLine(sourceFile, node),
            message: `Boundary violation: '${ownerWorkspace}' cannot access '${node.expression.text}.fetch'.`
          });
        }
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return violations;
}

function collectFiles(dir, repoRoot, result = []) {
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
      collectFiles(full, repoRoot, result);
    } else if (SOURCE_EXTENSIONS.test(entry) && !entry.endsWith(".d.ts")) {
      result.push(full);
    }
  }
  return result;
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  const repoRoot = process.cwd();
  const roots = ["packages", "apps"].map((name) => join(repoRoot, name));
  const files = roots.flatMap((root) => (existsSync(root) ? collectFiles(root, repoRoot) : []));
  const allViolations = files.flatMap((file) =>
    checkSourceBoundaries(readFileSync(file, "utf8"), file, repoRoot)
  );

  if (allViolations.length > 0) {
    console.error("AST boundary check failed (cannot be disabled via inline comments):\n");
    for (const violation of allViolations) {
      console.error(`  ${violation.file}:${violation.line}  ${violation.message}`);
    }
    process.exit(1);
  }
}
