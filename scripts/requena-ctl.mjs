#!/usr/bin/env node
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const DEFAULT_URL = "http://127.0.0.1:4781";

const HELP_TEXT = `requena-ctl — Permanent control CLI for Requena_Bots (Poteto Build the Lever)

Usage:
  node scripts/requena-ctl.mjs <command> [options]

Commands:
  doctor                  Read-only check of daemon, SQLite store, and local subscriptions
  bots                    List registered specialist bots, providers, zones, and compaction caps
  audit                   Fetch immutable audit log (--format json|csv)
  reset <sessionId>       Reset a session context window while preserving memory (supports --dry-run)
  verify                  Run Launch -> Doctor -> Drive -> Evidence -> Cleanup end-to-end self-test

Global options:
  --url <http://...>      Daemon base URL (default: ${DEFAULT_URL})
  --token <bearer>        Bearer token when talking to authenticated daemon
  --json                  Machine-readable JSON output
  --dry-run               Preview mutating commands without executing
  --evidence-dir <path>   Directory for verify evidence artifacts (never deleted by Cleanup)
  --help, -h              Show this help
`;

function parseArgs(argv) {
  const positionals = [];
  const flags = {
    url: DEFAULT_URL,
    token: undefined,
    json: false,
    dryRun: false,
    format: "json",
    evidenceDir: undefined,
    help: false
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") flags.help = true;
    else if (arg === "--json") flags.json = true;
    else if (arg === "--dry-run") flags.dryRun = true;
    else if (arg === "--url" && argv[i + 1]) flags.url = argv[++i];
    else if (arg === "--token" && argv[i + 1]) flags.token = argv[++i];
    else if (arg === "--format" && argv[i + 1]) flags.format = argv[++i];
    else if (arg === "--evidence-dir" && argv[i + 1]) flags.evidenceDir = argv[++i];
    else positionals.push(arg);
  }

  return { command: positionals[0], args: positionals.slice(1), flags };
}

function authHeaders(token) {
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, options);
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} from ${url}: ${text}`);
  }
  return JSON.parse(text);
}

function output(data, asJson) {
  if (asJson) {
    console.log(JSON.stringify(data, null, 2));
  } else if (typeof data === "string") {
    console.log(data);
  } else {
    console.log(JSON.stringify(data, null, 2));
  }
}

async function waitForHealth(baseUrl, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const health = await fetchJson(`${baseUrl}/api/health`);
      if (health && health.status === "ok") return health;
    } catch {
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  throw new Error(`Daemon at ${baseUrl} did not become healthy within ${timeoutMs}ms.`);
}

async function runVerify(flags) {
  const repoRoot = process.cwd();
  const evidenceDir = resolve(
    repoRoot,
    flags.evidenceDir ?? `.audit/verify-${new Date().toISOString().replaceAll(":", "-")}`
  );
  mkdirSync(evidenceDir, { recursive: true });

  const tempWork = mkdtempSync(join(tmpdir(), "requena-verify-"));
  const dbPath = join(tempWork, "verify.sqlite");
  const daemonPort = 4800 + Math.floor(Math.random() * 900);
  const daemonUrl = `http://127.0.0.1:${daemonPort}`;
  const serverEntry = resolve(repoRoot, "apps/daemon/dist/server.js");

  if (!existsSync(serverEntry)) {
    throw new Error(
      `Missing compiled daemon at ${serverEntry}. Run 'pnpm typecheck' first so Launch starts from a clean built artifact.`
    );
  }

  const spawnedPids = [];
  const daemon = spawn(
    process.execPath,
    [serverEntry, "--host", "127.0.0.1", "--port", String(daemonPort), "--db", dbPath],
    { stdio: ["ignore", "pipe", "pipe"] }
  );
  if (daemon.pid) spawnedPids.push(daemon.pid);

  let daemonStderr = "";
  daemon.stderr.on("data", (chunk) => {
    daemonStderr += chunk.toString();
  });

  const evidence = {
    startedAtIso: new Date().toISOString(),
    daemonUrl,
    evidenceDir,
    steps: {}
  };

  try {
    const health = await waitForHealth(daemonUrl);
    evidence.steps.doctor = {
      status: health.status,
      providers: health.providers,
      databasePath: health.databasePath
    };

    const botsResponse = await fetchJson(`${daemonUrl}/api/bots`);
    const bots = botsResponse.bots ?? botsResponse;
    if (!Array.isArray(bots) || bots.length < 5) {
      throw new Error(`Expected >= 5 seeded bots, got ${JSON.stringify(botsResponse)}`);
    }
    evidence.steps.bots = { count: bots.length, ids: bots.map((b) => b.id) };

    const sessionRes = await fetchJson(`${daemonUrl}/api/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ botIds: ["research", "copy"], title: "Verify E2E Group" })
    });
    const session = sessionRes.session ?? sessionRes;
    evidence.steps.sessionCreated = { id: session.id, isGroupChat: session.isGroupChat };

    await fetchJson(`${daemonUrl}/api/memory/account/owner_name`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ value: "Carlos" })
    });
    await fetchJson(`${daemonUrl}/api/memory/bots/research`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ category: "rule", content: "Always cite verified measurements." })
    });
    const mem = await fetchJson(`${daemonUrl}/api/memory`);
    evidence.steps.memory = {
      accountFacts: (mem.account ?? []).length,
      botEntries: (mem.bots ?? mem.botEntries ?? []).length
    };

    const approvalRes = await fetchJson(`${daemonUrl}/api/approvals`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sessionId: session.id,
        turnId: "verify-turn-1",
        toolCallId: "verify-tool-1",
        botId: "copy",
        actionKey: "files.write",
        parameters: { path: "./launch.md" },
        readOnlyHint: false
      })
    });
    const approval = approvalRes.approval;
    if (!approval || approval.status !== "pending") {
      throw new Error(`Expected pending approval, got ${JSON.stringify(approvalRes)}`);
    }

    const groupAlwaysAllow = await fetch(`${daemonUrl}/api/approvals/${approval.id}/decide`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "always_allow", user: approval.originatingUser })
    });
    if (groupAlwaysAllow.ok) {
      throw new Error("Group chat always_allow unexpectedly succeeded!");
    }

    const allowOnce = await fetchJson(`${daemonUrl}/api/approvals/${approval.id}/decide`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "allow_once", user: approval.originatingUser })
    });
    evidence.steps.approvals = {
      groupAlwaysAllowStatus: groupAlwaysAllow.status,
      allowOnceStatus: (allowOnce.approval ?? allowOnce).status
    };

    const resetRes = await fetchJson(`${daemonUrl}/api/sessions/${session.id}/reset`, {
      method: "POST"
    });
    const memAfterReset = await fetchJson(`${daemonUrl}/api/memory`);
    evidence.steps.resetPreservesMemory = {
      activeTokensAfterReset: (resetRes.session ?? resetRes).activeTokens,
      accountFactsPreserved: (memAfterReset.account ?? []).length
    };

    const auditCsvRes = await fetch(`${daemonUrl}/api/audit?format=csv`);
    if (!auditCsvRes.ok) {
      throw new Error(`Audit CSV export failed with HTTP ${auditCsvRes.status}`);
    }
    const auditCsv = await auditCsvRes.text();
    writeFileSync(join(evidenceDir, "audit-export.csv"), auditCsv, "utf8");
    evidence.steps.auditCsv = { bytes: Buffer.byteLength(auditCsv, "utf8") };

    const clientDistIndex = resolve(repoRoot, "apps/client/dist/index.html");
    evidence.steps.clientDistBuilt = existsSync(clientDistIndex);
    evidence.completedAtIso = new Date().toISOString();
    evidence.verdict = "PASS";

    writeFileSync(
      join(evidenceDir, "verification-report.json"),
      `${JSON.stringify(evidence, null, 2)}\n`,
      "utf8"
    );
    return evidence;
  } catch (error) {
    evidence.verdict = "FAIL";
    evidence.error = error instanceof Error ? error.message : String(error);
    evidence.daemonStderr = daemonStderr;
    writeFileSync(
      join(evidenceDir, "verification-report.json"),
      `${JSON.stringify(evidence, null, 2)}\n`,
      "utf8"
    );
    throw error;
  } finally {
    for (const pid of spawnedPids) {
      try {
        process.kill(pid, "SIGTERM");
      } catch {
        // Process already exited
      }
    }
    rmSync(tempWork, { recursive: true, force: true });
  }
}

async function main() {
  const { command, args, flags } = parseArgs(process.argv.slice(2));
  if (flags.help || !command) {
    console.log(HELP_TEXT);
    process.exit(0);
  }

  const baseUrl = flags.url.replace(/\/$/, "");
  const headers = authHeaders(flags.token);

  switch (command) {
    case "doctor": {
      const health = await fetchJson(`${baseUrl}/api/health`, { headers });
      output(health, flags.json);
      return;
    }
    case "bots": {
      const data = await fetchJson(`${baseUrl}/api/bots`, { headers });
      output(data, flags.json);
      return;
    }
    case "audit": {
      const res = await fetch(`${baseUrl}/api/audit?format=${encodeURIComponent(flags.format)}`, {
        headers
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
      const text = await res.text();
      output(flags.format === "json" ? JSON.parse(text) : text, flags.json);
      return;
    }
    case "reset": {
      const sessionId = args[0];
      if (!sessionId) {
        throw new Error("Missing <sessionId>. Usage: requena-ctl reset <sessionId> [--dry-run]");
      }
      if (flags.dryRun) {
        output(
          { dryRun: true, method: "POST", url: `${baseUrl}/api/sessions/${sessionId}/reset` },
          flags.json
        );
        return;
      }
      const data = await fetchJson(`${baseUrl}/api/sessions/${sessionId}/reset`, {
        method: "POST",
        headers
      });
      output(data, flags.json);
      return;
    }
    case "verify": {
      const report = await runVerify(flags);
      output(report, flags.json);
      return;
    }
    default:
      console.error(`Unknown command '${command}'. Run with --help for usage.`);
      process.exit(1);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
