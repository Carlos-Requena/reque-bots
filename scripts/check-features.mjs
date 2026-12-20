import { appendFileSync, existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { checkPlaybooks } from "../vendor/pstack/skills/poteto-mode/scripts/check-playbooks.mjs";

export const MAX_OPEN_PHASES = 3;
export const RESULT_STATES = [
  "in_progress",
  "pending_review",
  "audit_pass",
  "audit_fail",
  "accepted",
  "committed",
  "paused",
  "superseded",
  "rejected"
];

const FEATURES_DIR = "features";
const FEATURE_INDEX = "features/README.md";
const DECISIONS_FILE = ".agents/decisions.tsv";
const ROLE_MATRIX_FILE = ".agents/poteto-roles.md";
const UI_ROLE_MARKER = "Visual Design, UI & 3D Ralsei-Bot";
const GOVERNED_SCRIPTS = ["scripts/requena-ctl.mjs", "scripts/check-features.mjs"];
const PROVIDER_ALIASES = { codex: "codex", claude: "claude", claudeAgent: "claude", antigravity: "antigravity" };
const DECLARED_MODEL_RE = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)+$/i;
const MODEL_ID_RE =
  /\b(?:gpt-\d+(?:\.\d+)*-[a-z0-9-]+|claude-(?:opus|sonnet|haiku)-[\d.]+(?:-[a-z0-9.]+)*|gemini-(?:\d+(?:\.\d+)*-[a-z0-9-]+|neon|carbon|hydrogen|helium|pro|flash))\b/gi;
export const DECISION_COLUMNS = "ts\tphase\tdecision\twhy\tevidence\tresult\tauthor\tauditor\tref";
const COLUMN_COUNT = DECISION_COLUMNS.split("\t").length;
export const PROVIDERS = ["codex", "claude", "antigravity"];
const RESULT_STATES_REQUIRED_SINCE = Date.parse("2026-12-17T16:00:00+01:00");
const ATTRIBUTION_REQUIRED_SINCE = Date.parse("2026-12-20T12:58:00+01:00");
const PARTY_RE = /^(?:owner|(codex|claude|antigravity):[\w.@-]+)$/;
const AUDIT_RESULTS = ["audit_pass", "audit_fail"];
const WITHDRAWN_RESULTS = ["superseded", "rejected"];
const SUBMISSION_RESULTS = [...AUDIT_RESULTS, ...WITHDRAWN_RESULTS, "accepted", "committed"];
const OPEN_RESULT_RE = /^(?:in_progress|pending|queued|audit_)/i;
const MODULE_RE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|rs)$/;
const NOT_A_MODULE_RE = /(?:\.test\.[a-z]+|\.d\.[a-z]+)$/;
const CITED_PATH_RE =
  /(?<![\w./*-])(?:apps|packages|scripts|features|assets|vendor|\.agents)\/[\w./*-]*\.(?:tsx|ts|mjs|md|sh|rs|json|tsv|svg|css)\b/g;
const CODE_SPAN_RE = /`([^`\n]+)`/g;
const MARKDOWN_LINK_RE = /\]\(([^)\s#]+)(?:#[^)\s]*)?\)/g;
const FILE_GLOB_RE = /^[\w.-]{3,}\*[\w.-]*$/;

function toPosix(path) {
  return path.split(sep).join("/");
}

function walk(dir, result = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, result);
    } else {
      result.push(full);
    }
  }
  return result;
}

function listDirectories(dir) {
  return existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => join(dir, entry.name))
    : [];
}

export function listModules(repoRoot) {
  return ["packages", "apps"]
    .flatMap((root) => listDirectories(join(repoRoot, root)))
    .flatMap((workspace) => [join(workspace, "src"), join(workspace, "src-tauri", "src")])
    .filter((dir) => existsSync(dir))
    .flatMap((dir) => walk(dir))
    .filter((file) => MODULE_RE.test(file) && !NOT_A_MODULE_RE.test(file))
    .map((file) => toPosix(relative(repoRoot, file)))
    .sort();
}

function listDocuments(repoRoot) {
  const agents = join(repoRoot, ".agents");
  const features = join(repoRoot, FEATURES_DIR);
  return [
    ...["README.md", "AGENTS.md"].map((name) => join(repoRoot, name)).filter((f) => existsSync(f)),
    ...[agents, features].filter((dir) => existsSync(dir)).flatMap((dir) => walk(dir))
  ]
    .filter((file) => file.endsWith(".md"))
    .map((file) => toPosix(relative(repoRoot, file)));
}

function expandPath(path, repoRoot) {
  if (!path.includes("*")) {
    const full = join(repoRoot, path);
    return existsSync(full) && statSync(full).isFile() ? [path] : [];
  }
  const dir = dirname(path);
  const name = basename(path);
  if (dir.includes("*") || !FILE_GLOB_RE.test(name) || !existsSync(join(repoRoot, dir))) {
    return [];
  }
  const [prefix = "", suffix = ""] = name.split("*");
  return readdirSync(join(repoRoot, dir))
    .filter(
      (entry) =>
        entry.length >= prefix.length + suffix.length &&
        entry.startsWith(prefix) &&
        entry.endsWith(suffix)
    )
    .map((entry) => `${dir}/${entry}`);
}

function lineAt(content, index) {
  return content.slice(0, index).split("\n").length;
}

function readEntryPoints(content) {
  const [, rest] = content.split(/^## Entry Points[ \t]*$/m);
  if (rest === undefined) {
    return undefined;
  }
  const [section = ""] = rest.split(/^## /m);
  return [...section.matchAll(CODE_SPAN_RE)].map((match) => match[1] ?? "");
}

export function checkFeatureMaps(repoRoot = process.cwd()) {
  const violations = [];
  const report = (file, line, message) => violations.push({ file, line, message });
  const read = (file) => readFileSync(join(repoRoot, file), "utf8");
  const documents = listDocuments(repoRoot);

  for (const file of documents) {
    const content = read(file);
    for (const match of content.matchAll(CITED_PATH_RE)) {
      if (expandPath(match[0], repoRoot).length === 0) {
        report(
          file,
          lineAt(content, match.index),
          `'${match[0]}' does not exist. Globs need a file name with at least 3 characters before '*'.`
        );
      }
    }
    for (const match of content.matchAll(MARKDOWN_LINK_RE)) {
      const target = match[1] ?? "";
      if (
        !/^[a-z][a-z+.-]*:/i.test(target) &&
        !existsSync(resolve(repoRoot, dirname(file), target))
      ) {
        report(file, lineAt(content, match.index), `The link to '${target}' is broken.`);
      }
    }
  }

  const maps = documents.filter(
    (file) => file.startsWith(`${FEATURES_DIR}/`) && file !== FEATURE_INDEX
  );
  const index = documents.includes(FEATURE_INDEX) ? read(FEATURE_INDEX) : "";
  const indexed = new Set([...index.matchAll(MARKDOWN_LINK_RE)].map((match) => match[1]));
  const owned = new Set();
  for (const file of maps) {
    const content = read(file);
    if (!indexed.has(file.slice(FEATURES_DIR.length + 1))) {
      report(file, 1, `This map is missing from ${FEATURE_INDEX}.`);
    }
    if (/^Status: paused$/m.test(content)) {
      continue;
    }
    const modules = (readEntryPoints(content) ?? []).flatMap((path) => expandPath(path, repoRoot));
    if (modules.length === 0) {
      report(
        file,
        1,
        "An active map needs an '## Entry Points' section that names its modules. Use 'Status: paused' only for work that is not in the tree."
      );
    }
    modules.forEach((path) => owned.add(path));
  }

  for (const file of listModules(repoRoot)) {
    if (!owned.has(file)) {
      report(
        file,
        1,
        `No feature map owns this module. Add it under '## Entry Points' in a map of ${FEATURES_DIR}/ and describe what it changes there.`
      );
    }
  }
  return violations;
}

export function parseParty(value) {
  const match = PARTY_RE.exec(value);
  if (!match) {
    return undefined;
  }
  return match[1] === undefined ? { provider: "owner", id: value } : { provider: match[1], id: value };
}

function applySubmissionRow(submission, row, report) {
  const { line, result, author, auditor, ref } = row;
  if (ref !== submission.id) {
    report(line, `This row refers to '${ref}', but the current submission is '${submission.id}'. Pass --ref ${submission.id}.`);
    return;
  }
  if (AUDIT_RESULTS.includes(result)) {
    if (author.id !== submission.author.id) {
      report(line, `An audit names the submission's author '${submission.author.id}', not '${author.id}'.`);
    } else if (auditor.provider !== "owner" && auditor.provider === submission.author.provider) {
      report(line, `Auditor '${auditor.id}' shares the provider of the author it reviews. Audit with another provider.`);
    } else {
      submission.audited = result === "audit_pass";
      submission.verdict = result;
    }
  } else if (WITHDRAWN_RESULTS.includes(result)) {
    if (author.provider !== "owner" && author.id !== submission.author.id) {
      report(line, `Only the owner or '${submission.author.id}' withdraws ${submission.id}.`);
    } else {
      submission.withdrawn = true;
    }
  } else if (result === "accepted") {
    if (author.provider !== "owner") {
      report(line, "Only the owner accepts a submission. Log the approval with author 'owner'.");
    } else if (!submission.audited) {
      report(line, `${submission.id} from '${submission.author.id}' has no audit_pass from another provider or the owner.`);
    } else {
      submission.approved = true;
    }
  } else if (result === "committed" && !submission.approved) {
    report(line, `${submission.id} is committed without an owner 'accepted' row.`);
  }
}

function applyRow(state, row, report) {
  const { line, phase, result, authorCell, auditorCell, ref } = row;
  const author = parseParty(authorCell);
  const auditor = auditorCell === "" ? undefined : parseParty(auditorCell);
  if (!author) {
    report(line, `Author '${authorCell}' must be 'owner' or provider:model with a provider in ${PROVIDERS.join(", ")}.`);
    return;
  }
  if (AUDIT_RESULTS.includes(result) !== (auditorCell !== "") || (auditorCell !== "" && !auditor)) {
    report(line, "Name an auditor ('owner' or provider:model) on audit_pass and audit_fail rows, and only on those.");
    return;
  }
  if (result === "pending_review") {
    const id = `r${state.submissions + 1}`;
    if (ref !== id) {
      report(line, `A new submission in '${phase}' carries ref '${id}'.`);
      return;
    }
    state.submissions += 1;
    state.submission = {
      id,
      line,
      author,
      audited: author.provider === "owner",
      approved: false,
      withdrawn: false,
      verdict: ""
    };
    return;
  }
  if (!SUBMISSION_RESULTS.includes(result)) {
    return;
  }
  if (!state.submission && state.legacy && author.provider === "owner") {
    state.legacyClosed = true;
    return;
  }
  if (!state.submission) {
    report(line, `Phase '${phase}' has no submission for '${result}'. Log pending_review first.`);
    return;
  }
  applySubmissionRow(state.submission, { line, result, author, auditor, ref }, report);
}

export function isOpenPhase(state) {
  if (!state.attributed) {
    return OPEN_RESULT_RE.test(state.result);
  }
  if (state.result === "in_progress") {
    return true;
  }
  if (state.result === "paused" || !state.submission) {
    return false;
  }
  return !state.submission.withdrawn && !state.submission.approved;
}

export function readDecisions(content, file = DECISIONS_FILE) {
  const violations = [];
  const report = (line, message) => violations.push({ file, line, message });
  const [header, ...rows] = content.replace(/\n$/, "").split("\n");
  if (header !== DECISION_COLUMNS) {
    report(1, "The decision log header changed.");
  }
  const phases = new Map();
  let attributed = false;
  rows.forEach((row, index) => {
    const line = index + 2;
    const cells = row.split("\t");
    const [ts = "", phase = "", , , , result = "", authorCell = "", auditorCell = "", ref = ""] = cells;
    const time = Date.parse(ts);
    if (cells.length !== COLUMN_COUNT || Number.isNaN(time) || phase.trim() === "") {
      report(line, `A decision needs a timestamp, a phase and ${COLUMN_COUNT} tab-separated columns.`);
      return;
    }
    attributed ||= time >= ATTRIBUTION_REQUIRED_SINCE;
    const state = phases.get(phase) ?? { submissions: 0, submission: undefined, attributed: false, legacy: false };
    state.legacy ||= !attributed;
    Object.assign(state, { line, result, author: authorCell, auditor: auditorCell, attributed: state.attributed || attributed });
    phases.set(phase, state);
    if ((attributed || time >= RESULT_STATES_REQUIRED_SINCE) && !RESULT_STATES.includes(result)) {
      report(line, `Unknown result '${result}'. Use one of: ${RESULT_STATES.join(", ")}.`);
      return;
    }
    if (attributed) {
      applyRow(state, { line, phase, result, authorCell, auditorCell, ref }, report);
    }
  });
  const open = [...phases].filter(([, state]) => isOpenPhase(state));
  if (open.length > MAX_OPEN_PHASES) {
    for (const [phase, { line, result }] of open) {
      report(
        line,
        `Phase '${phase}' is still '${result}', and at most ${MAX_OPEN_PHASES} phases may be open. Close it with .agents/scripts/log-decision.sh under the same phase name.`
      );
    }
  }
  return { violations, phases };
}

export function checkDecisions(content, file = DECISIONS_FILE) {
  return readDecisions(content, file).violations;
}

export function appendDecision(tsvFile, cells) {
  const content = readFileSync(tsvFile, "utf8");
  const [, phase = "", , , , result = "", , , givenRef = ""] = cells;
  const current = readDecisions(content).phases.get(phase);
  const ref = result === "pending_review" ? `r${(current?.submissions ?? 0) + 1}` : givenRef;
  const row = [...cells.slice(0, COLUMN_COUNT - 1), ref].join("\t");
  const base = content.endsWith("\n") ? content : `${content}\n`;
  const line = base.split("\n").length;
  const problems = readDecisions(`${base}${row}\n`).violations.filter((violation) => violation.line === line);
  if (problems.length > 0) {
    throw new Error(problems.map(({ message }) => message).join("\n"));
  }
  appendFileSync(tsvFile, `${base === content ? "" : "\n"}${row}\n`);
  return ref;
}

function readRoleMatrix(repoRoot) {
  const file = join(repoRoot, ROLE_MATRIX_FILE);
  if (!existsSync(file)) {
    return undefined;
  }
  const content = readFileSync(file, "utf8");
  const models = new Set();
  let uiAuthor;
  for (const line of content.split("\n")) {
    if (!line.trim().startsWith("|")) {
      continue;
    }
    const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
    if (cells.length < 4) {
      continue;
    }
    const [role = "", providerCell = "", modelCell = ""] = cells;
    const providerKey = [...providerCell.matchAll(CODE_SPAN_RE)][0]?.[1];
    const provider = providerKey ? PROVIDER_ALIASES[providerKey] : undefined;
    if (!provider) {
      continue;
    }
    const rowModels = [...modelCell.matchAll(CODE_SPAN_RE)]
      .map((match) => match[1] ?? "")
      .filter((token) => DECLARED_MODEL_RE.test(token));
    rowModels.forEach((model) => models.add(model));
    if (role.includes(UI_ROLE_MARKER) && rowModels[0]) {
      uiAuthor = `${provider}:${rowModels[0]}`;
    }
  }
  return { models, uiAuthor };
}

export function readUiAuthor(repoRoot = process.cwd()) {
  return readRoleMatrix(repoRoot)?.uiAuthor;
}

export function checkModelSources(repoRoot = process.cwd()) {
  const violations = [];
  const report = (file, line, message) => violations.push({ file, line, message });
  const matrix = readRoleMatrix(repoRoot);
  if (!matrix) {
    report(
      ROLE_MATRIX_FILE,
      1,
      `Missing ${ROLE_MATRIX_FILE}. Keep the Role Matrix there as the single source of model names.`
    );
  } else if (!matrix.uiAuthor) {
    report(
      ROLE_MATRIX_FILE,
      1,
      `Missing a parseable '${UI_ROLE_MARKER}' row with a provider and backticked model ID.`
    );
  }
  const declared = new Set([...(matrix?.models ?? [])].map((model) => model.toLowerCase()));
  const files = [
    ...listDocuments(repoRoot).filter((file) => file !== ROLE_MATRIX_FILE),
    ...GOVERNED_SCRIPTS.filter((file) => existsSync(join(repoRoot, file)))
  ];
  for (const file of files) {
    const content = readFileSync(join(repoRoot, file), "utf8");
    const found = new Map();
    for (const match of content.matchAll(MODEL_ID_RE)) {
      found.set(`${match.index}:${match[0]}`, { index: match.index, model: match[0] });
    }
    for (const model of declared) {
      const escaped = model.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(`(?<![\\w-])${escaped}(?![\\w-]|\\.[\\w])`, "gi");
      for (const match of content.matchAll(re)) {
        found.set(`${match.index}:${match[0]}`, { index: match.index, model: match[0] });
      }
    }
    for (const { index, model } of [...found.values()].sort((a, b) => a.index - b.index)) {
      report(
        file,
        lineAt(content, index),
        `Hardcoded model '${model}' outside ${ROLE_MATRIX_FILE}. Reference the role instead.`
      );
    }
  }
  return violations;
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  existsSync(process.argv[1]) &&
  realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));

if (isEntrypoint && process.argv[2] === "--append") {
  try {
    const ref = appendDecision(process.argv[3] ?? "", process.argv.slice(4));
    if (ref) {
      console.log(`Logged ${ref}.`);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
} else if (isEntrypoint) {
  const repoRoot = process.cwd();
  const violations = [
    ...checkFeatureMaps(repoRoot),
    ...checkDecisions(readFileSync(join(repoRoot, DECISIONS_FILE), "utf8")),
    ...checkModelSources(repoRoot),
    ...checkPlaybooks(repoRoot).map((message) => ({ file: ".agents/playbooks", line: 1, message }))
  ];
  if (violations.length > 0) {
    console.error("Feature map check failed. The maps and the decision log must match the code:\n");
    for (const violation of violations) {
      console.error(`  ${violation.file}:${violation.line}  ${violation.message}`);
    }
    process.exit(1);
  }
}
