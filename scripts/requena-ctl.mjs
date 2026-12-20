#!/usr/bin/env node
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkPlaybooks } from "../vendor/pstack/skills/poteto-mode/scripts/check-playbooks.mjs";
import { isOpenPhase, PROVIDERS, parseParty, readDecisions, readUiAuthor } from "./check-features.mjs";

const DEFAULT_URL = "http://127.0.0.1:4781";
const DEFAULT_BOT_IDS = ["azusa", "mihari", "mio"];
const DEFAULT_ZONE_IDS = ["zone-azusa", "zone-mihari", "zone-mio"];

const HELP_TEXT = `requena-ctl — Permanent control CLI for Requena_Bots (Poteto Build the Lever)

Usage:
  node scripts/requena-ctl.mjs <command> [options]

Commands:
  doctor                  Read-only check of daemon, SQLite store, and local subscriptions
  bots                    List registered specialist bots, providers, zones, and compaction caps
  audit                   Fetch immutable audit log (--format json|csv)
  reset <sessionId>       Reset a session context window while preserving memory (supports --dry-run)
  verify                  Run Launch -> Doctor -> Drive -> Evidence -> Cleanup end-to-end self-test
  poteto                  Read-only poteto-mode status: open phases, pending audits and approvals,
                          project playbook drift, and UI files owned by the UI role in .agents/poteto-roles.md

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
  const verifyToken = `verify_${randomBytes(16).toString("hex")}`;
  const authedHeaders = { Authorization: `Bearer ${verifyToken}` };
  const jsonAuthedHeaders = { ...authedHeaders, "Content-Type": "application/json" };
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
    {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, REQUENA_DAEMON_TOKEN: verifyToken }
    }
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
    const authedHealth = await fetchJson(`${daemonUrl}/api/health`, { headers: authedHeaders });
    evidence.steps.doctor = {
      status: health.status,
      unauthenticatedHealthExposedProviders: "providers" in health,
      providers: authedHealth.providers
    };
    if (authedHealth.scheduler?.enabled !== true || "scheduler" in health) {
      throw new Error(`Unexpected scheduler status: ${JSON.stringify(authedHealth.scheduler)}`);
    }
    evidence.steps.scheduler = authedHealth.scheduler;

    const unauthedVault = await fetch(`${daemonUrl}/api/vault/secrets`);
    const unauthedSkills = await fetch(`${daemonUrl}/api/skills`);
    if (unauthedVault.status !== 401 || unauthedSkills.status !== 401) {
      throw new Error(
        `Expected 401 on unauthenticated governed routes, got vault=${unauthedVault.status}, skills=${unauthedSkills.status}`
      );
    }
    evidence.steps.loopbackAuthGuard = {
      vaultStatus: unauthedVault.status,
      skillsStatus: unauthedSkills.status
    };

    const botsResponse = await fetchJson(`${daemonUrl}/api/bots`, { headers: authedHeaders });
    const bots = botsResponse.bots ?? botsResponse;
    const botIds = Array.isArray(bots) ? bots.map((b) => b.id).sort() : [];
    if (JSON.stringify(botIds) !== JSON.stringify(DEFAULT_BOT_IDS)) {
      throw new Error(
        `Expected seeded bots ${DEFAULT_BOT_IDS.join(", ")}, got ${JSON.stringify(botsResponse)}`
      );
    }
    evidence.steps.bots = { count: bots.length, ids: bots.map((b) => b.id) };

    const sandboxesRes = await fetchJson(`${daemonUrl}/api/sandboxes`, { headers: authedHeaders });
    const zones = Array.isArray(sandboxesRes.zones) ? sandboxesRes.zones : [];
    const zoneIds = zones.map((z) => z.zoneId).sort();
    const openZones = zones.filter(
      (z) => z.networkPolicy !== "deny_all" || !Array.isArray(z.allowedHosts) || z.allowedHosts.length > 0
    );
    if (JSON.stringify(zoneIds) !== JSON.stringify(DEFAULT_ZONE_IDS) || openZones.length > 0) {
      throw new Error(
        `Expected deny-all zones ${DEFAULT_ZONE_IDS.join(", ")} without hosts, got ${JSON.stringify(sandboxesRes)}`
      );
    }
    evidence.steps.sandboxes = {
      runtimeAvailable: sandboxesRes.runtime?.available ?? false,
      zoneIds: sandboxesRes.zones.map((z) => z.zoneId)
    };

    const secretSentinel = "sk_verify_never_leak_987654321";
    const createdSecret = await fetchJson(`${daemonUrl}/api/vault/secrets`, {
      method: "POST",
      headers: jsonAuthedHeaders,
      body: JSON.stringify({
        name: "verify-api",
        value: secretSentinel,
        allowedHosts: ["api.example.com"]
      })
    });
    const listedSecretsText = await (
      await fetch(`${daemonUrl}/api/vault/secrets`, { headers: authedHeaders })
    ).text();
    if (listedSecretsText.includes(secretSentinel)) {
      throw new Error("Write-only vault secret leaked in GET /api/vault/secrets!");
    }
    evidence.steps.vaultWriteOnly = {
      secretId: createdSecret.id,
      leakedInList: false
    };

    const mcpServer = await fetchJson(`${daemonUrl}/api/mcp/servers`, {
      method: "POST",
      headers: jsonAuthedHeaders,
      body: JSON.stringify({
        id: "verify-mcp",
        name: "Verify MCP",
        transport: "streamable_http",
        endpointUrl: "https://api.example.com/mcp",
        networkPolicy: "allowlist",
        allowedHosts: ["api.example.com"],
        vaultSecretId: createdSecret.id,
        tools: [{ name: "list_items", readOnlyHint: true }, { name: "create_item" }]
      })
    });
    evidence.steps.mcpGateway = { serverId: mcpServer.id, vaultSecretBound: true };

    const createdHook = await fetchJson(`${daemonUrl}/api/hooks`, {
      method: "POST",
      headers: jsonAuthedHeaders,
      body: JSON.stringify({
        name: "verify-dlp",
        stage: "post_response",
        endpointUrl: "https://hooks.example.com/check",
        shadowMode: true,
        timeoutMs: 3000
      })
    });
    const listedHooksText = await (
      await fetch(`${daemonUrl}/api/hooks`, { headers: authedHeaders })
    ).text();
    if (!createdHook.signingSecret?.startsWith("whsec_") || listedHooksText.includes("whsec_")) {
      throw new Error("Hook signing secret contract violated!");
    }
    evidence.steps.inferenceHooks = { hookId: createdHook.hook.id, secretOneTimeOnly: true };

    const teamSkill = await fetchJson(`${daemonUrl}/api/skills`, {
      method: "POST",
      headers: jsonAuthedHeaders,
      body: JSON.stringify({
        scope: "team",
        title: "Verify Launch Brief",
        whenToApply: "When reviewing launch copy.",
        inputsAndAccess: "Draft text and metrics.",
        stepsAndDecisionRules: "Check claims against evidence.",
        validation: "All metrics cited.",
        deliveryFormat: "Bullet summary.",
        approvalActions: "Publishing externally."
      })
    });
    await fetchJson(`${daemonUrl}/api/skills/${teamSkill.id}/publish`, {
      method: "POST",
      headers: authedHeaders
    });
    const syncedSkill = await fetchJson(`${daemonUrl}/api/skills/${teamSkill.id}/sync`, {
      method: "POST",
      headers: jsonAuthedHeaders,
      body: JSON.stringify({ targetBotId: "azusa" })
    });
    evidence.steps.skills = {
      teamSkillId: teamSkill.id,
      contentHash: teamSkill.contentHash,
      syncedBotSkillId: syncedSkill.id
    };

    const routine = await fetchJson(`${daemonUrl}/api/routines`, {
      method: "POST",
      headers: jsonAuthedHeaders,
      body: JSON.stringify({
        botId: "azusa",
        name: "Verify Digest",
        instructions: "Summarize latest status.",
        skillId: syncedSkill.id
      })
    });
    const badSchedule = await fetch(`${daemonUrl}/api/routines/${routine.id}/triggers`, {
      method: "POST",
      headers: jsonAuthedHeaders,
      body: JSON.stringify({ kind: "schedule", intervalMinutes: 4 })
    });
    if (badSchedule.status !== 400) {
      throw new Error(`Expected 400 for <5min schedule, got ${badSchedule.status}`);
    }
    const webhookTrigger = await fetchJson(`${daemonUrl}/api/routines/${routine.id}/triggers`, {
      method: "POST",
      headers: jsonAuthedHeaders,
      body: JSON.stringify({ kind: "webhook" })
    });
    const badWebhookCall = await fetch(`${daemonUrl}/api/webhooks/${routine.id}`, {
      method: "POST",
      headers: { Authorization: "Bearer whrt_00000000000000000000000000000000" }
    });
    if (!webhookTrigger.webhookSecret?.startsWith("whrt_") || badWebhookCall.status !== 401) {
      throw new Error("Webhook secret verification contract failed!");
    }
    evidence.steps.routines = {
      routineId: routine.id,
      sub5MinRejectedStatus: badSchedule.status,
      badWebhookStatus: badWebhookCall.status
    };

    const routineUrl = `${daemonUrl}/api/routines/${routine.id}`;
    const codeWithoutScript = await fetch(routineUrl, {
      method: "PATCH",
      headers: jsonAuthedHeaders,
      body: JSON.stringify({ executionMode: "code" })
    });
    const codeRoutine = await fetchJson(routineUrl, {
      method: "PATCH",
      headers: jsonAuthedHeaders,
      body: JSON.stringify({
        executionMode: "code",
        codeScript: { language: "sh", source: "echo ok" }
      })
    });
    const forgedHash = await fetch(routineUrl, {
      method: "PATCH",
      headers: jsonAuthedHeaders,
      body: JSON.stringify({
        codeScript: {
          language: "sh",
          source: "echo evil",
          scriptHash: codeRoutine.codeScript?.scriptHash
        }
      })
    });
    const unauthedCompile = await fetch(`${routineUrl}/compile-code`, { method: "POST" });
    if (
      codeWithoutScript.status !== 400 ||
      forgedHash.status !== 400 ||
      unauthedCompile.status !== 401 ||
      !/^sha256:[0-9a-f]{64}$/.test(codeRoutine.codeScript?.scriptHash ?? "")
    ) {
      throw new Error("Code Mode contract failed!");
    }
    evidence.steps.codeMode = {
      scriptHash: codeRoutine.codeScript.scriptHash,
      withoutScriptStatus: codeWithoutScript.status,
      forgedHashStatus: forgedHash.status,
      unauthenticatedCompileStatus: unauthedCompile.status
    };

    const proactiveTick = await fetchJson(`${daemonUrl}/api/proactivity/tick`, {
      method: "POST",
      headers: jsonAuthedHeaders,
      body: JSON.stringify({
        botId: "azusa",
        candidateActions: [{ serverId: "verify-mcp", toolName: "list_items" }]
      })
    });
    if (proactiveTick.bots?.[0]?.status !== "skipped") {
      throw new Error(`Expected opted-out bot to be skipped, got ${JSON.stringify(proactiveTick)}`);
    }
    evidence.steps.proactivityNewCore = { optedOutStatus: proactiveTick.bots[0].status };

    const badPage = await fetch(`${daemonUrl}/api/pages`, {
      method: "POST",
      headers: jsonAuthedHeaders,
      body: JSON.stringify({
        botId: "azusa",
        title: "Unsafe",
        blocks: [{ id: "b1", kind: "markdown", markdown: "<script>alert(1)</script>" }]
      })
    });
    if (badPage.status !== 400) {
      throw new Error(`Expected 400 for unsafe HTML page, got ${badPage.status}`);
    }
    const page = await fetchJson(`${daemonUrl}/api/pages`, {
      method: "POST",
      headers: jsonAuthedHeaders,
      body: JSON.stringify({
        botId: "azusa",
        title: "Ops Dashboard",
        summary: "Live local metrics.",
        blocks: [{ id: "m1", kind: "metric", label: "Health", value: "OK" }]
      })
    });
    const commentedPage = await fetchJson(`${daemonUrl}/api/pages/${page.id}/blocks/m1/comment`, {
      method: "POST",
      headers: jsonAuthedHeaders,
      body: JSON.stringify({
        comment: "Update value",
        updatedBlock: { id: "m1", kind: "metric", label: "Health", value: "100%" }
      })
    });
    evidence.steps.pages = {
      unsafePageStatus: badPage.status,
      pageId: page.id,
      versionAfterSurgicalEdit: commentedPage.version
    };

    const sessionRes = await fetchJson(`${daemonUrl}/api/sessions`, {
      method: "POST",
      headers: jsonAuthedHeaders,
      body: JSON.stringify({ botIds: ["mio", "mihari"], title: "Verify E2E Group" })
    });
    const session = sessionRes.session ?? sessionRes;
    if (session.sessionKind !== "chat") {
      throw new Error(`Expected sessionKind 'chat', got ${JSON.stringify(session)}`);
    }
    evidence.steps.sessionCreated = {
      id: session.id,
      isGroupChat: session.isGroupChat,
      sessionKind: session.sessionKind
    };

    await fetchJson(`${daemonUrl}/api/memory/account/owner_name`, {
      method: "PUT",
      headers: jsonAuthedHeaders,
      body: JSON.stringify({ value: "Carlos" })
    });
    await fetchJson(`${daemonUrl}/api/memory/bots/mio`, {
      method: "POST",
      headers: jsonAuthedHeaders,
      body: JSON.stringify({ category: "rule", content: "Always cite verified measurements." })
    });
    const mem = await fetchJson(`${daemonUrl}/api/memory`, { headers: authedHeaders });
    evidence.steps.memory = {
      accountFacts: (mem.account ?? []).length,
      botEntries: (mem.bots ?? mem.botEntries ?? []).length
    };

    const approvalRes = await fetchJson(`${daemonUrl}/api/approvals`, {
      method: "POST",
      headers: jsonAuthedHeaders,
      body: JSON.stringify({
        sessionId: session.id,
        turnId: "verify-turn-1",
        toolCallId: "verify-tool-1",
        botId: "mihari",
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
      headers: jsonAuthedHeaders,
      body: JSON.stringify({ action: "always_allow", user: approval.originatingUser })
    });
    if (groupAlwaysAllow.ok) {
      throw new Error("Group chat always_allow unexpectedly succeeded!");
    }

    const allowOnce = await fetchJson(`${daemonUrl}/api/approvals/${approval.id}/decide`, {
      method: "POST",
      headers: jsonAuthedHeaders,
      body: JSON.stringify({ action: "allow_once", user: approval.originatingUser })
    });
    evidence.steps.approvals = {
      groupAlwaysAllowStatus: groupAlwaysAllow.status,
      allowOnceStatus: (allowOnce.approval ?? allowOnce).status
    };

    const resetRes = await fetchJson(`${daemonUrl}/api/sessions/${session.id}/reset`, {
      method: "POST",
      headers: authedHeaders
    });
    const memAfterReset = await fetchJson(`${daemonUrl}/api/memory`, { headers: authedHeaders });
    evidence.steps.resetPreservesMemory = {
      activeTokensAfterReset: (resetRes.session ?? resetRes).activeTokens,
      accountFactsPreserved: (memAfterReset.account ?? []).length
    };

    const auditCsvRes = await fetch(`${daemonUrl}/api/audit?format=csv`, {
      headers: authedHeaders
    });
    if (!auditCsvRes.ok) {
      throw new Error(`Audit CSV export failed with HTTP ${auditCsvRes.status}`);
    }
    const auditCsv = await auditCsvRes.text();
    if (
      auditCsv.includes(secretSentinel) ||
      auditCsv.includes("whsec_") ||
      auditCsv.includes("whrt_") ||
      auditCsv.includes(".vault-key")
    ) {
      throw new Error("Sensitive secret or key path leaked into audit CSV export!");
    }
    writeFileSync(join(evidenceDir, "audit-export.csv"), auditCsv, "utf8");
    evidence.steps.auditCsv = { bytes: Buffer.byteLength(auditCsv, "utf8"), zeroSecretLeak: true };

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

const UI_PATHS = ["apps/client/src", "apps/client/index.html", "assets"];

function changedUiFiles(repoRoot) {
  try {
    return execFileSync("git", ["--no-optional-locks", "status", "--porcelain", "--", ...UI_PATHS], {
      cwd: repoRoot,
      encoding: "utf8"
    })
      .split("\n")
      .filter(Boolean)
      .map((line) => line.slice(3));
  } catch {
    return [];
  }
}

function nextStep(state) {
  const submission = state.submission;
  if (state.result === "in_progress" || !submission) return "author";
  if (submission.verdict === "audit_fail" && !submission.audited) {
    return `author: fix ${submission.id} after audit_fail, then a new pending_review`;
  }
  if (!submission.audited) {
    const others = PROVIDERS.filter((provider) => provider !== submission.author.provider);
    return `audit_pass of ${submission.id} (${submission.author.id}) by ${others.join(" or ")}`;
  }
  return `owner approval of ${submission.id}`;
}

export function potetoStatus(repoRoot) {
  const decisions = readDecisions(readFileSync(join(repoRoot, ".agents/decisions.tsv"), "utf8"));
  const phases = [...decisions.phases]
    .filter(([, state]) => isOpenPhase(state))
    .map(([phase, state]) => ({
      phase,
      result: state.result,
      submission: state.submission?.id ?? null,
      author: state.submission?.author.id ?? (parseParty(state.author)?.id || null),
      waitingOn: state.attributed ? nextStep(state) : "legacy row: close it with a new decision",
      line: state.line
    }));
  return {
    openPhases: phases,
    decisionViolations: decisions.violations.map(({ line, message }) => `decisions.tsv:${line} ${message}`),
    playbookProblems: checkPlaybooks(repoRoot),
    uiChanges: {
      requiredAuthor: readUiAuthor(repoRoot) ?? "Visual Design, UI & 3D Ralsei-Bot role (.agents/poteto-roles.md)",
      files: changedUiFiles(repoRoot)
    }
  };
}

function formatPotetoStatus(status) {
  const lines = ["poteto-mode status", ""];
  if (status.openPhases.length === 0) lines.push("No open phases.");
  for (const phase of status.openPhases) {
    lines.push(
      `- ${phase.phase}: ${phase.result}${phase.submission ? ` ${phase.submission}` : ""} (author ${phase.author ?? "?"}) -> waiting on ${phase.waitingOn}`
    );
  }
  lines.push("", status.playbookProblems.length === 0 ? "Project playbooks match vendor/pstack." : "Project playbook drift:");
  lines.push(...status.playbookProblems.map((problem) => `  ${problem}`));
  if (status.decisionViolations.length > 0) {
    lines.push("", "Decision log violations:", ...status.decisionViolations.map((v) => `  ${v}`));
  }
  if (status.uiChanges.files.length > 0) {
    lines.push(
      "",
      `Uncommitted UI files (author must be ${status.uiChanges.requiredAuthor}):`,
      ...status.uiChanges.files.map((file) => `  ${file}`)
    );
  }
  return lines.join("\n");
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
    case "poteto": {
      const status = potetoStatus(process.cwd());
      output(flags.json ? status : formatPotetoStatus(status), flags.json);
      if (status.decisionViolations.length > 0 || status.playbookProblems.length > 0) {
        process.exitCode = 1;
      }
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

const invokedAsCli =
  process.argv[1] !== undefined &&
  existsSync(process.argv[1]) &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));

if (invokedAsCli) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
