import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { potetoStatus } from "./requena-ctl.mjs";

const HEADER = "ts\tphase\tdecision\twhy\tevidence\tresult\tauthor\tauditor\tref";
const NOW = "2026-12-20T13:30:00+01:00";

let root = "";

function put(path: string, content: string): void {
  const full = join(root, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

function decisions(...rows: readonly (readonly string[])[]): void {
  put(".agents/decisions.tsv", [HEADER, ...rows.map((row) => [NOW, ...row].join("\t")), ""].join("\n"));
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "requena-poteto-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("requena-ctl poteto", () => {
  it("names who each open phase waits on", () => {
    decisions(
      ["ui", "d", "w", "e", "pending_review", "codex:gpt-6.3-astra", "", "r1"],
      ["core", "d", "w", "e", "pending_review", "claude:claude-opus-5-5", "", "r1"],
      ["core", "d", "w", "e", "audit_pass", "claude:claude-opus-5-5", "codex:gpt-6.2-sol", "r1"],
      ["fix", "d", "w", "e", "pending_review", "claude:claude-opus-5-5", "", "r1"],
      ["fix", "d", "w", "e", "audit_fail", "claude:claude-opus-5-5", "codex:gpt-6.2-sol", "r1"]
    );

    const status = potetoStatus(root);

    expect(status.openPhases.map(({ phase, waitingOn }) => [phase, waitingOn])).toEqual([
      ["ui", "audit_pass of r1 (codex:gpt-6.3-astra) by claude or antigravity"],
      ["core", "owner approval of r1"],
      ["fix", "author: fix r1 after audit_fail, then a new pending_review"]
    ]);
    expect(status.decisionViolations).toEqual([]);
    expect(status.playbookProblems).toEqual([]);
  });

  it("reports a project playbook anchored on text the vendored playbook lacks", () => {
    decisions();
    put(
      ".agents/playbooks/drift.md",
      '---\nextends: feature\nwhen: Always.\n---\n\n- **Replace** "a step pstack never had" with: nothing.\n'
    );

    expect(potetoStatus(root).playbookProblems).toEqual([
      expect.stringContaining('"a step pstack never had" is not in any playbook it extends')
    ]);
  });

  it("reads the required UI author from .agents/poteto-roles.md", () => {
    decisions();
    put(
      ".agents/poteto-roles.md",
      [
        "| Role | Provider (`T3 Code`) | Model & Settings | Scope |",
        "| :--- | :--- | :--- | :--- |",
        "| **Visual Design, UI & 3D Ralsei-Bot** *(mandatory for edits)* | `codex` | `gpt-9-custom` (`reasoningEffort: \"high\"`) | UI |"
      ].join("\n")
    );

    expect(potetoStatus(root).uiChanges.requiredAuthor).toBe("codex:gpt-9-custom");
  });
});
