import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkDecisions, checkFeatureMaps, checkModelSources, MAX_OPEN_PHASES } from "./check-features.mjs";

const HEADER = "ts\tphase\tdecision\twhy\tevidence\tresult\tauthor\tauditor\tref";
const NOW = "2026-12-20T13:30:00+01:00";
const CLAUDE = "claude:claude-opus-5-5";
const CODEX = "codex:gpt-6.2-sol";
const ANTIGRAVITY = "antigravity:gemini-4-neon";
const SONNET = "claude:claude-sonnet-5-5";
const MAP = "# Chat\n\n## Entry Points\n- `packages/core/src/chat.ts`\n\n## Gotchas\n";

let root = "";

function put(path: string, content: string): void {
  const full = join(root, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

function messages(): string[] {
  return checkFeatureMaps(root).map(({ file, message }) => `${file}: ${message}`);
}

type Row = readonly [
  phase: string,
  result: string,
  ts?: string,
  author?: string,
  auditor?: string,
  ref?: string
];

function log(...rows: readonly Row[]): string {
  return [
    HEADER,
    ...rows.map(([phase, result, ts = "2026-12-18T10:00:00+01:00", author = "", auditor = "", ref = ""]) =>
      [ts, phase, "decision", "why", "evidence", result, author, auditor, ref].join("\t")
    ),
    ""
  ].join("\n");
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "requena-features-"));
  put("packages/core/src/chat.ts", "export {};\n");
  put("features/README.md", "[chat](chat.md)\n");
  put("features/chat.md", MAP);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("feature maps match the code", () => {
  it("accepts a tree whose modules all have an owner", () => {
    expect(messages()).toEqual([]);
  });

  it("rejects TypeScript and Rust modules without an owner, but not tests", () => {
    put("packages/core/src/deep/new.ts", "export {};\n");
    put("apps/client/src-tauri/src/lib.rs", "");
    put("packages/core/src/chat.test.ts", "export {};\n");
    expect(messages()).toEqual([
      expect.stringContaining("apps/client/src-tauri/src/lib.rs: No feature map owns"),
      expect.stringContaining("packages/core/src/deep/new.ts: No feature map owns")
    ]);
  });

  it("does not count a mention outside Entry Points as ownership", () => {
    put("packages/core/src/new.ts", "export {};\n");
    put("features/chat.md", `${MAP}- See \`packages/core/src/new.ts\`.\n`);
    expect(messages()).toEqual([expect.stringContaining("packages/core/src/new.ts: No feature")]);
  });

  it("rejects cited paths and links that do not exist", () => {
    put("AGENTS.md", "Run `scripts/gone.mjs` and read [this](features/gone.md).\n");
    const found = messages().join("\n");
    expect(found).toContain("'scripts/gone.mjs' does not exist");
    expect(found).toContain("The link to 'features/gone.md' is broken");
  });

  it("accepts a named glob and rejects one that would own a whole directory", () => {
    put("packages/core/src/google-a.ts", "export {};\n");
    put("features/chat.md", MAP.replace("\n\n## G", "\n- `packages/core/src/google-*.ts`\n\n## G"));
    expect(messages()).toEqual([]);

    put("features/chat.md", MAP.replace("chat.ts", "*.ts"));
    expect(messages().join("\n")).toContain("packages/core/src/google-a.ts: No feature map owns");
  });

  it("rejects maps without entry points or missing from the index, and exempts paused work", () => {
    put("features/later.md", "# Later\n");
    expect(messages()).toEqual([
      expect.stringContaining("features/later.md: This map is missing"),
      expect.stringContaining("features/later.md: An active map needs")
    ]);

    put("features/README.md", "[chat](chat.md) [later](later.md)\n");
    put("features/later.md", "# Later\n\nStatus: paused\n");
    expect(messages()).toEqual([]);
  });
});

describe("single source of model names", () => {
  it("allows model IDs in .agents/poteto-roles.md and rejects duplicates elsewhere", () => {
    put(
      ".agents/poteto-roles.md",
      [
        "| Role | Provider (`T3 Code`) | Model & Settings | Scope |",
        "| :--- | :--- | :--- | :--- |",
        "| **Visual Design, UI & 3D Ralsei-Bot** *(mandatory for edits)* | `codex` | `custom-ui-model` (`reasoningEffort: \"high\"`) | UI |"
      ].join("\n")
    );
    expect(checkModelSources(root)).toEqual([]);

    put("AGENTS.md", `Use ${CODEX.slice(6)} and custom-ui-model.\n`);
    expect(checkModelSources(root).map(({ file, message }) => `${file}: ${message}`)).toEqual([
      expect.stringContaining("AGENTS.md: Hardcoded model 'gpt-6.2-sol'"),
      expect.stringContaining("AGENTS.md: Hardcoded model 'custom-ui-model'")
    ]);
  });

  it("reports a missing role matrix file or a missing parseable UI row", () => {
    expect(checkModelSources(root)).toEqual([
      expect.objectContaining({
        file: ".agents/poteto-roles.md",
        message: expect.stringContaining("Missing .agents/poteto-roles.md")
      })
    ]);

    put(".agents/poteto-roles.md", "# Roles\n");
    expect(checkModelSources(root)).toEqual([
      expect.objectContaining({
        file: ".agents/poteto-roles.md",
        message: expect.stringContaining("Visual Design, UI & 3D Ralsei-Bot")
      })
    ]);
  });
});

describe("decision log", () => {
  const open = Array.from(
    { length: MAX_OPEN_PHASES },
    (_, index) => [`phase-${index}`, "in_progress"] as const
  );

  it("limits open phases and counts only the latest row of each", () => {
    expect(checkDecisions(log(...open))).toEqual([]);
    expect(checkDecisions(log(...open, ["extra", "pending_review"]))).toHaveLength(
      MAX_OPEN_PHASES + 1
    );
    expect(
      checkDecisions(log(...open, ["extra", "pending_review"], ["phase-0", "committed"]))
    ).toEqual([]);
  });

  it("rejects free-text results in new rows and keeps the old ones", () => {
    expect(checkDecisions(log(["a", "done, I think"]))).toHaveLength(1);
    expect(checkDecisions(log(["a", "PASS", "2026-12-16T10:00:00+01:00"]))).toEqual([]);
  });

  it("rejects malformed rows", () => {
    expect(checkDecisions(`${HEADER}\nnot a row\n`)).toHaveLength(1);
  });

  it("requires an author on new rows and keeps old rows unattributed", () => {
    expect(checkDecisions(log(["a", "in_progress"]))).toEqual([]);
    expect(checkDecisions(log(["a", "in_progress", NOW]))).toHaveLength(1);
    expect(checkDecisions(log(["a", "in_progress", NOW, "owner"]))).toEqual([]);
    expect(checkDecisions(log(["a", "in_progress", NOW, "gemini:pro"]))).toHaveLength(1);
  });

  it("checks every row after the first attributed one, whatever its timestamp", () => {
    const old = "2026-12-16T10:00:00+01:00";
    const submitted: Row = ["m", "pending_review", NOW, CLAUDE, "", "r1"];
    expect(checkDecisions(log(submitted, ["m", "accepted", old, "owner", "", "r1"]))).toHaveLength(1);
    expect(checkDecisions(log(submitted, ["m", "done", old, "owner"]))).toHaveLength(1);
  });

  describe("submissions", () => {
    const r1: Row = ["m", "pending_review", NOW, CLAUDE, "", "r1"];
    const r2: Row = ["m", "pending_review", NOW, CLAUDE, "", "r2"];
    const pass = (ref: string, author = CLAUDE, auditor = CODEX): Row => ["m", "audit_pass", NOW, author, auditor, ref];
    const accept = (ref: string): Row => ["m", "accepted", NOW, "owner", "", ref];

    it("numbers each submission in its phase", () => {
      expect(checkDecisions(log(r1, r2))).toEqual([]);
      expect(checkDecisions(log(r1, r1))).toHaveLength(1);
    });

    it("needs an audit_pass of the current submission from another provider, then the owner", () => {
      expect(checkDecisions(log(r1, accept("r1")))).toHaveLength(1);
      expect(checkDecisions(log(r1, pass("r1"), accept("r1")))).toEqual([]);
      expect(checkDecisions(log(r1, pass("r1", CLAUDE, "owner"), accept("r1")))).toEqual([]);
    });

    it("rejects stale, failed, same-provider and misattributed audits", () => {
      expect(checkDecisions(log(r1, r2, pass("r1"), accept("r2")))).toHaveLength(2);
      expect(checkDecisions(log(r1, ["m", "audit_fail", NOW, CLAUDE, CODEX, "r1"], accept("r1")))).toHaveLength(1);
      expect(checkDecisions(log(r1, pass("r1", CLAUDE, SONNET), accept("r1")))).toHaveLength(2);
      expect(checkDecisions(log(r1, pass("r1", SONNET), accept("r1")))).toHaveLength(2);
      expect(checkDecisions(log(r1, ["m", "in_progress", NOW, CODEX, ANTIGRAVITY], accept("r1")))).toHaveLength(2);
    });

    it("lets only the owner accept, and commits only an accepted submission", () => {
      expect(checkDecisions(log(r1, pass("r1"), ["m", "accepted", NOW, CLAUDE, "", "r1"]))).toHaveLength(1);
      expect(checkDecisions(log(r1, pass("r1"), ["m", "committed", NOW, CLAUDE, "", "r1"]))).toHaveLength(1);
      expect(checkDecisions(log(r1, pass("r1"), accept("r1"), ["m", "committed", NOW, CLAUDE, "", "r1"]))).toEqual([]);
      const ownerRevision: Row = ["m", "pending_review", NOW, "owner", "", "r2"];
      expect(
        checkDecisions(log(r1, pass("r1"), accept("r1"), ownerRevision, ["m", "committed", NOW, CLAUDE, "", "r2"]))
      ).toHaveLength(1);
    });

    it("lets only the author or the owner withdraw a submission", () => {
      expect(checkDecisions(log(r1, ["m", "superseded", NOW, CLAUDE, "", "r1"]))).toEqual([]);
      expect(checkDecisions(log(r1, ["m", "superseded", NOW, SONNET, "", "r1"]))).toHaveLength(1);
      expect(checkDecisions(log(r1, ["m", "rejected", NOW, "owner", "", "r1"]))).toEqual([]);
    });

    it("lets only the owner close a phase that predates submissions", () => {
      const legacy: Row = ["old", "pending_review"];
      expect(checkDecisions(log(legacy, ["old", "accepted", NOW, "owner"]))).toEqual([]);
      expect(checkDecisions(log(legacy, ["old", "accepted", NOW, CLAUDE]))).toHaveLength(1);
      expect(checkDecisions(log(["new", "accepted", NOW, "owner"]))).toHaveLength(1);
    });

    it("keeps a phase open until its submission is accepted or withdrawn", () => {
      const others = Array.from({ length: MAX_OPEN_PHASES }, (_, index): Row => [`p${index}`, "in_progress", NOW, "owner"]);
      expect(checkDecisions(log(...others, r1))).toHaveLength(MAX_OPEN_PHASES + 1);
      expect(checkDecisions(log(...others, r1, ["m", "superseded", NOW, CLAUDE, "", "r1"]))).toEqual([]);
    });
  });

  it("appends only rows that keep the log valid", () => {
    const script = join(root, ".agents/scripts/log-decision.sh");
    mkdirSync(dirname(script), { recursive: true });
    cpSync(join(process.cwd(), ".agents/scripts/log-decision.sh"), script);
    put(".agents/decisions.tsv", `${HEADER}\n`);
    const env = { ...process.env, DECISION_VALIDATOR: join(process.cwd(), "scripts/check-features.mjs") };
    const run = (...args: string[]) => spawnSync("bash", [script, "m", "d", "w", "e", ...args], { env, encoding: "utf8" });

    expect(run("pending_review", CLAUDE).stdout).toContain("Logged r1.");
    expect(run("audit_pass", CLAUDE).status).toBe(1);
    expect(run("audit_pass", CLAUDE, "--auditor", CLAUDE, "--ref", "r1").status).toBe(1);
    expect(run("accepted", "owner", "--ref", "r1").status).toBe(1);
    expect(run("audit_pass", CLAUDE, "--auditor", CODEX, "--ref", "r1").status).toBe(0);
    expect(run("accepted", CLAUDE, "--ref", "r1").status).toBe(1);
    expect(run("accepted", "owner", "--ref", "r1").status).toBe(0);
    expect(run("done", "owner").status).toBe(1);
    expect(run("in_progress", "someone").status).toBe(1);
    expect(spawnSync("bash", [script, "   ", "d", "w", "e", "in_progress", "owner"], { env }).status).toBe(1);

    put(".agents/decisions.tsv", readFileSync(join(root, ".agents/decisions.tsv"), "utf8").trimEnd());
    expect(run("in_progress", "owner").status).toBe(0);
    expect(checkDecisions(readFileSync(join(root, ".agents/decisions.tsv"), "utf8"))).toEqual([]);
    const rows = readFileSync(join(root, ".agents/decisions.tsv"), "utf8").replace(/\n$/, "").split("\n").slice(1);
    expect(rows.map((row) => row.split("\t").slice(5))).toEqual([
      ["pending_review", CLAUDE, "", "r1"],
      ["audit_pass", CLAUDE, CODEX, "r1"],
      ["accepted", "owner", "", "r1"],
      ["in_progress", "owner", "", ""]
    ]);
  });
});
