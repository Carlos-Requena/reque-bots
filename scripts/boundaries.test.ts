import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";
import { checkSourceBoundaries } from "./check-boundaries.mjs";
import { findDisallowedComments } from "./check-comments.mjs";

const REPO_ROOT = process.cwd();
const eslint = new ESLint({ cwd: REPO_ROOT });

function checkBoundarySnippet(code: string, relativePath: string) {
  return checkSourceBoundaries(code, resolve(REPO_ROOT, relativePath), REPO_ROOT);
}

describe("AST trust-boundary enforcement (immune to inline lint disables)", () => {
  it("blocks relative cross-package escapes like ../../providers/dist/index.js", () => {
    const sandboxEscape = checkBoundarySnippet(
      'export { ProviderRegistry } from "../../providers/dist/index.js";\n',
      "packages/sandbox/src/escape.ts"
    );
    const clientEscape = checkBoundarySnippet(
      'export { createDaemonRuntime } from "../../daemon/dist/index.js";\n',
      "apps/client/src/escape.ts"
    );

    expect(sandboxEscape.length).toBeGreaterThan(0);
    expect(clientEscape.length).toBeGreaterThan(0);
  });

  it("blocks dynamic import(), createRequire, and node:module bypasses", () => {
    const nonLiteralDynamic = checkBoundarySnippet(
      'const t = "../../control-plane/dist/index.js"; export const p = import(t);\n',
      "packages/sandbox/src/dynamic.ts"
    );
    const literalDynamic = checkBoundarySnippet(
      'export const p = import("@requena-bots/control-plane");\n',
      "packages/sandbox/src/dynamic-lit.ts"
    );
    const createReq = checkBoundarySnippet(
      'import { createRequire } from "node:module"; export const r = createRequire(import.meta.url);\n',
      "packages/sandbox/src/req.ts"
    );

    expect(nonLiteralDynamic.length).toBeGreaterThan(0);
    expect(literalDynamic.length).toBeGreaterThan(0);
    expect(createReq.length).toBeGreaterThan(0);
  });

  it("cannot be bypassed by inline /* eslint-disable */ comments (verified in AST, ESLint & comments)", async () => {
    const boundaryAttack =
      '/* eslint-disable */\nexport * from "@requena-bots/control-plane";\n';
    expect(
      checkBoundarySnippet(boundaryAttack, "packages/sandbox/src/disable.ts").length
    ).toBeGreaterThan(0);

    const anyAttack = "/* eslint-disable */\nexport const bad: any = 1;\n";
    const [lintResult] = await eslint.lintText(anyAttack, {
      filePath: resolve(REPO_ROOT, "packages/sandbox/src/disable-any.ts")
    });
    expect(
      (lintResult?.messages ?? []).some(
        (m) => m.ruleId === "@typescript-eslint/no-explicit-any"
      )
    ).toBe(true);

    expect(
      findDisallowedComments(
        boundaryAttack,
        resolve(REPO_ROOT, "packages/sandbox/src/disable.ts"),
        REPO_ROOT
      ).length
    ).toBeGreaterThan(0);
  });

  it("blocks process.env, globalThis.process, host fs, and Node built-ins in sandbox, client, and shared", () => {
    expect(
      checkBoundarySnippet(
        'export const key = process.env["ANTHROPIC_API_KEY"];\n',
        "packages/sandbox/src/secret.ts"
      ).length
    ).toBeGreaterThan(0);

    expect(
      checkBoundarySnippet(
        'export const p = globalThis["process"];\n',
        "packages/sandbox/src/secret2.ts"
      ).length
    ).toBeGreaterThan(0);

    expect(
      checkBoundarySnippet(
        '/// <reference types="node" />\nimport { env } from "node:process";\nexport const e = env;\n',
        "packages/sandbox/src/secret-node-process.ts"
      ).length
    ).toBeGreaterThanOrEqual(2);

    expect(
      checkBoundarySnippet(
        'export { env } from "node:process";\n',
        "packages/sandbox/src/secret-export-process.ts"
      ).length
    ).toBeGreaterThan(0);

    expect(
      checkBoundarySnippet(
        'const g = globalThis; export const p = (globalThis).process ?? g.process;\n',
        "packages/sandbox/src/secret-alias.ts"
      ).length
    ).toBeGreaterThanOrEqual(2);

    expect(
      checkBoundarySnippet(
        'export const r = globalThis.fetch("https://example.com");\n',
        "packages/shared/src/global-fetch.ts"
      ).length
    ).toBeGreaterThan(0);

    expect(
      checkBoundarySnippet(
        'import { readFileSync } from "node:fs"; export const f = readFileSync;\n',
        "apps/client/src/sneaky.jsx"
      ).length
    ).toBeGreaterThan(0);

    expect(
      checkBoundarySnippet(
        'import { readFileSync } from "node:fs"; export const f = readFileSync;\n',
        "packages/sandbox/src/fs.ts"
      ).length
    ).toBeGreaterThan(0);

    expect(
      checkBoundarySnippet(
        'import https from "node:https"; export const h = https;\n',
        "packages/shared/src/net.ts"
      ).length
    ).toBeGreaterThan(0);

    expect(
      checkBoundarySnippet(
        'export const r = fetch("https://example.com");\n',
        "packages/shared/src/fetch.ts"
      ).length
    ).toBeGreaterThan(0);

    expect(
      checkBoundarySnippet(
        'import { readFileSync } from "node:fs"; export const f = readFileSync;\n',
        "apps/client/src/fs.ts"
      ).length
    ).toBeGreaterThan(0);
  });

  it("checks non-src files, .mjs files, and default-denies unregistered packages", () => {
    expect(
      checkBoundarySnippet(
        'export * from "@requena-bots/control-plane";\n',
        "apps/client/vite.config.ts"
      ).length
    ).toBeGreaterThan(0);

    expect(
      checkBoundarySnippet(
        'export * from "@requena-bots/control-plane";\n',
        "packages/sandbox/src/sneaky.mjs"
      ).length
    ).toBeGreaterThan(0);

    expect(
      checkBoundarySnippet(
        'export const x = 1;\n',
        "packages/unregistered/src/index.ts"
      ).some((v) => v.message.includes("denied by default"))
    ).toBe(true);
  });

  it("allows legitimate intra-package deep imports, local ./apps paths, and @requena-bots/shared", () => {
    expect(
      checkBoundarySnippet(
        'import { asBotId } from "../../../ids.js";\nimport { x } from "./apps/helper.js";\nexport const v = [asBotId, x];\n',
        "packages/shared/src/a/b/c/file.ts"
      )
    ).toEqual([]);

    expect(
      checkBoundarySnippet(
        'import { DEFAULT_RALSEI_APPEARANCE } from "@requena-bots/shared";\nexport const a = DEFAULT_RALSEI_APPEARANCE;\n',
        "apps/client/src/valid.ts"
      )
    ).toEqual([]);
  });
});

describe("TS-scanner comment hygiene checker", () => {
  it("catches trailing //, /* */ block comments, unattached /** */, and disguised URL comments", () => {
    const sample = [
      "export const a = 1; // trailing narrative",
      "/* block narrative */",
      "function internal() {",
      "  /** narrative jsdoc inside body */",
      "  return 1;",
      "}",
      "function empty() { /* sneaky */ }",
      "// quick hack http://example.com"
    ].join("\n");

    const violations = findDisallowedComments(
      sample,
      resolve(REPO_ROOT, "packages/shared/src/bad.ts"),
      REPO_ROOT
    );
    expect(violations.map((v) => v.line)).toEqual([1, 2, 4, 7, 8]);
  });

  it("allows template literals with interpolation and //, regexes, triple-slash refs, exported JSDoc, and pure URL refs", () => {
    const sample = [
      '/// <reference types="vite/client" />',
      "// See https://github.com/example/issue/12",
      "// @ts-expect-error: deliberate test annotation",
      "/** Exported API contract. */",
      "export const pattern = /https?:\\/\\//;",
      "export const url = `line1 ${1 + 2}\n// not a comment inside interpolated template`;"
    ].join("\n");

    const violations = findDisallowedComments(
      sample,
      resolve(REPO_ROOT, "packages/shared/src/good.ts"),
      REPO_ROOT
    );
    expect(violations).toEqual([]);

    const jsxSample = 'export const View = () => <p>// not a comment in JSX</p>;\n';
    expect(
      findDisallowedComments(
        jsxSample,
        resolve(REPO_ROOT, "apps/client/src/View.tsx"),
        REPO_ROOT
      )
    ).toEqual([]);

    const jsxBadComment = 'export const View = () => <div>{/* narrative jsx comment */}</div>;\n';
    expect(
      findDisallowedComments(
        jsxBadComment,
        resolve(REPO_ROOT, "apps/client/src/BadView.jsx"),
        REPO_ROOT
      ).length
    ).toBe(1);
  });
});

describe("Decision log sanitizer (spreadsheet formula injection guard)", () => {
  it("strips CR/newlines and prefixes leading-space formula triggers", () => {
    const tempDir = mkdtempSync(join(tmpdir(), "requena-log-"));
    try {
      const scriptsDir = join(tempDir, "scripts");
      const targetScript = join(scriptsDir, "log-decision.sh");
      const targetTsv = join(tempDir, "decisions.tsv");
      execFileSync("mkdir", ["-p", scriptsDir]);
      writeFileSync(
        targetScript,
        readFileSync(resolve(REPO_ROOT, ".agents/scripts/log-decision.sh"), "utf8"),
        { mode: 0o755 }
      );
      writeFileSync(targetTsv, "ts\tphase\tdecision\twhy\tevidence\tresult\tauthor\tauditor\tref\n");

      execFileSync(targetScript, [
        "audit",
        "  =CMD('calc')",
        "line1\r\nline2",
        "+SUM(A1:A2)",
        "in_progress",
        "owner"
      ], { env: { ...process.env, DECISION_VALIDATOR: resolve(REPO_ROOT, "scripts/check-features.mjs") } });

      const lines = readFileSync(targetTsv, "utf8").trim().split("\n");
      const columns = (lines[1] ?? "").split("\t");
      expect(columns[2]).toBe("'=CMD('calc')");
      expect(columns[3]).not.toContain("\r");
      expect(columns[4]).toBe("'+SUM(A1:A2)");
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
