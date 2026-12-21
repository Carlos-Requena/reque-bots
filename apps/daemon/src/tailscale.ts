import { execFile } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import {
  TailscaleOriginSchema,
  type TailscaleServeMode,
  type TailscaleStatus
} from "@requena-bots/shared";

/** `exitCode` is -1 when the command could not start, timed out, or printed too much. */
export interface TailscaleCommandResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs the Tailscale CLI. It resolves to undefined when the CLI is not installed. */
export type TailscaleRunner = (
  args: readonly string[]
) => Promise<TailscaleCommandResult | undefined>;

/**
 * `candidates` are absolute paths tried in order, before the absolute directories of `searchPath`.
 */
export interface TailscaleRunnerOptions {
  readonly candidates?: readonly string[];
  readonly searchPath?: string;
  readonly timeoutMs?: number;
}

/**
 * Every method reports what it found as a status, including a refusal. They throw only for a port
 * outside 1 to 65535.
 *
 * `enableServe` publishes the daemon in the background, and never replaces another target.
 * `disableServe` removes only the background proxy of this daemon and keeps every other path, port
 * and foreground command. Changes run one at a time, in the order of the calls.
 */
export interface TailscaleServe {
  getStatus(daemonPort: number): Promise<TailscaleStatus>;
  enableServe(daemonPort: number): Promise<TailscaleStatus>;
  disableServe(daemonPort: number): Promise<TailscaleStatus>;
}

interface ServedRoot {
  readonly serveMode: Exclude<TailscaleServeMode, "none">;
  readonly target: string | undefined;
  readonly conflict?: string;
}

type StatusFields = Pick<TailscaleStatus, "status"> & Partial<TailscaleStatus>;

const BINARY_CANDIDATES = [
  "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
  "/usr/local/bin/tailscale",
  "/opt/homebrew/bin/tailscale"
];
const TIMEOUT_MS = 10_000;
const MAX_OUTPUT_BYTES = 4 * 1024 * 1024;
const COMMAND_NOT_FOUND = 127;
const HTTPS_PORT = "443";
const NOT_RUNNING_RE = /failed to connect|is tailscale running|not running/i;
const ENABLE_HTTPS_RE = /to enable\b|not enabled on your tailnet|https:\/\/login\.tailscale\.com\//i;

const DETAILS = {
  notInstalled: "Install Tailscale on this Mac, then sign in.",
  notRunning: "Open Tailscale on this Mac and turn it on.",
  loggedOut: "Open Tailscale on this Mac and sign in.",
  needsApproval: "An admin of your tailnet must approve this Mac in the Tailscale admin console.",
  httpsDisabled: "Turn on MagicDNS and HTTPS certificates in the DNS page of the Tailscale admin console.",
  noAnswer: "Tailscale did not answer. Open the Tailscale app and try again.",
  badAddress: "Tailscale did not report a .ts.net address for this Mac.",
  wrongTarget: "The Tailscale address of this Mac already serves something else, which was left as it is.",
  funnel: "Tailscale Funnel is on for this address, so it is open to the internet. Turn Funnel off for port 443 first.",
  apiConflict: "Another service uses the /api path of this Tailscale address, which Requena Bots needs. It was left as it is.",
  enableFailed: "Tailscale Serve did not start. Try again from this Mac.",
  disableFailed: "Tailscale Serve did not stop. Try again from this Mac.",
  foreground: "A tailscale serve command in a terminal keeps this address open. Stop it there."
} as const;

function findBinary(candidates: readonly string[], searchPath: string): string | undefined {
  const found = searchPath
    .split(delimiter)
    .filter((entry) => isAbsolute(entry))
    .map((entry) => join(entry, "tailscale"));
  return [...candidates, ...found].find((path) => {
    try {
      accessSync(path, constants.X_OK);
      return statSync(path).isFile();
    } catch {
      return false;
    }
  });
}

/**
 * Creates the runner of the real CLI. It uses no shell and passes only `HOME` from the environment.
 * The app binary opens its window instead of acting as a CLI unless `TAILSCALE_BE_CLI` is set. It is
 * tried before the wrapper script in /usr/local/bin, because a timeout would stop only the script.
 */
export function createTailscaleRunner({
  candidates = BINARY_CANDIDATES,
  searchPath = process.env["PATH"] ?? "",
  timeoutMs = TIMEOUT_MS
}: TailscaleRunnerOptions = {}): TailscaleRunner {
  return async (args) => {
    const binary = findBinary(candidates, searchPath);
    if (binary === undefined) {
      return undefined;
    }
    const home = process.env["HOME"];
    return new Promise((resolve) => {
      execFile(
        binary,
        [...args],
        {
          env: {
            PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
            TAILSCALE_BE_CLI: "1",
            ...(home === undefined ? {} : { HOME: home })
          },
          shell: false,
          timeout: timeoutMs,
          maxBuffer: MAX_OUTPUT_BYTES,
          killSignal: "SIGKILL"
        },
        (error, stdout, stderr) => {
          const exitCode = error === null ? 0 : typeof error.code === "number" ? error.code : -1;
          resolve({ exitCode, stdout, stderr });
        }
      );
    });
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function read(value: unknown, ...path: readonly string[]): unknown {
  return path.reduce<unknown>(
    (current, key) => (isRecord(current) && Object.hasOwn(current, key) ? current[key] : undefined),
    value
  );
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function normalizeHostname(value: unknown): string {
  return typeof value === "string" ? value.replace(/\.$/, "").toLowerCase() : "";
}

function withoutCredentials(target: string): string | undefined {
  if (!URL.canParse(target)) {
    return undefined;
  }
  const { protocol, host, pathname } = new URL(target);
  if (protocol === "unix:") {
    return `unix:${pathname}`;
  }
  return `${protocol}//${host}${pathname === "/" ? "" : pathname}`;
}

function isDaemonTarget(target: string | undefined, daemonPort: number): boolean {
  if (target === undefined || !URL.canParse(target)) {
    return false;
  }
  const { href } = new URL(target);
  return ["127.0.0.1", "localhost"].some(
    (host) => href === new URL(`http://${host}:${daemonPort}`).href
  );
}

function valuesAt(value: unknown, address: string): readonly unknown[] {
  return Object.entries(isRecord(value) ? value : {})
    .filter(([key]) => key.toLowerCase() === address)
    .map(([, entry]) => entry);
}

function proxyOf(handler: unknown): string | undefined {
  const proxy = read(handler, "Proxy");
  return typeof proxy === "string" ? proxy : undefined;
}

function findServedRoot(
  config: unknown,
  hostname: string,
  daemonPort: number
): ServedRoot | undefined {
  const address = `${hostname}:${HTTPS_PORT}`;
  const sessions = read(config, "Foreground");
  const scopes = [
    ...Object.values(isRecord(sessions) ? sessions : {}).map((scope) => ({
      scope,
      serveMode: "foreground" as const
    })),
    { scope: config, serveMode: "background" as const }
  ].map(({ scope, serveMode }) => {
    const handlers = valuesAt(read(scope, "Web"), address).flatMap((site) => {
      const mounts = read(site, "Handlers");
      return Object.entries(isRecord(mounts) ? mounts : {});
    });
    return {
      serveMode,
      listener: read(scope, "TCP", HTTPS_PORT),
      isFunnelOn: valuesAt(read(scope, "AllowFunnel"), address).includes(true),
      roots: handlers.filter(([path]) => path === "/").map(([, handler]) => handler),
      apiHandlers: handlers
        .filter(([path]) => path === "/api" || path.startsWith("/api/"))
        .map(([, handler]) => handler)
    };
  });

  const funnel = scopes.find(({ isFunnelOn }) => isFunnelOn);
  if (funnel !== undefined) {
    const { serveMode, roots } = funnel;
    return { serveMode, target: proxyOf(roots[0]), conflict: DETAILS.funnel };
  }
  const shadow = scopes.find(({ apiHandlers }) => apiHandlers.length > 0);
  if (shadow !== undefined) {
    const { serveMode, apiHandlers } = shadow;
    return { serveMode, target: proxyOf(apiHandlers[0]), conflict: DETAILS.apiConflict };
  }
  for (const { serveMode, listener, roots } of scopes) {
    const isHttps = read(listener, "HTTPS") === true;
    const isRootFree = roots.length === 0 && isHttps && serveMode === "background";
    if (listener === undefined || isRootFree) {
      continue;
    }
    const targets = roots.map(proxyOf);
    const isOurs = (target: string | undefined) => isDaemonTarget(target, daemonPort);
    if (isHttps && targets.length > 0 && targets.every(isOurs)) {
      return { serveMode, target: targets[0] };
    }
    const forward = read(listener, "TCPForward");
    const target =
      targets.find((candidate) => candidate !== undefined && !isOurs(candidate)) ??
      (typeof forward === "string" ? `tcp://${forward}` : targets[0]);
    return { serveMode, target, conflict: DETAILS.wrongTarget };
  }
  return undefined;
}

export function createTailscaleServe(run: TailscaleRunner): TailscaleServe {
  let lastChange: Promise<unknown> = Promise.resolve();

  function serialize(change: () => Promise<TailscaleStatus>): Promise<TailscaleStatus> {
    const result = lastChange.then(change);
    lastChange = result.catch(() => undefined);
    return result;
  }

  async function getStatus(daemonPort: number): Promise<TailscaleStatus> {
    if (!Number.isInteger(daemonPort) || daemonPort < 1 || daemonPort > 65_535) {
      throw new RangeError("The daemon port must be an integer between 1 and 65535.");
    }
    const report = (fields: StatusFields): TailscaleStatus => ({
      installed: true,
      running: true,
      serving: false,
      serveMode: "none",
      daemonPort,
      ...fields
    });

    const node = await run(["status", "--json"]);
    if (node === undefined || node.exitCode === COMMAND_NOT_FOUND) {
      return report({
        status: "not_installed",
        installed: false,
        running: false,
        detail: DETAILS.notInstalled
      });
    }
    if (node.exitCode !== 0) {
      return NOT_RUNNING_RE.test(node.stderr)
        ? report({ status: "not_running", running: false, detail: DETAILS.notRunning })
        : report({ status: "error", running: false, detail: DETAILS.noAnswer });
    }
    const nodeState = parseJson(node.stdout);
    const backendState = read(nodeState, "BackendState");
    if (typeof backendState !== "string") {
      return report({ status: "error", running: false, detail: DETAILS.noAnswer });
    }
    if (backendState === "NeedsLogin") {
      return report({ status: "logged_out", running: false, detail: DETAILS.loggedOut });
    }
    if (backendState !== "Running") {
      return report({
        status: "not_running",
        running: false,
        detail:
          backendState === "NeedsMachineAuth" ? DETAILS.needsApproval : DETAILS.notRunning
      });
    }

    const hostname = normalizeHostname(read(nodeState, "Self", "DNSName"));
    const origin = TailscaleOriginSchema.safeParse(`https://${hostname}`);
    if (!origin.success) {
      return report({ status: "error", detail: DETAILS.badAddress });
    }
    const certDomains = read(nodeState, "CertDomains");
    const hasCertificate =
      Array.isArray(certDomains) &&
      certDomains.some((domain) => normalizeHostname(domain) === hostname);
    if (read(nodeState, "CurrentTailnet", "MagicDNSEnabled") !== true || !hasCertificate) {
      return report({ status: "https_disabled", detail: DETAILS.httpsDisabled });
    }

    const url = origin.data;
    const serve = await run(["serve", "status", "--json"]);
    const config = serve?.exitCode === 0 ? parseJson(serve.stdout) : undefined;
    if (config !== null && !isRecord(config)) {
      return report({ status: "error", url, detail: DETAILS.noAnswer });
    }
    const root = findServedRoot(config, hostname, daemonPort);
    if (root === undefined) {
      return report({ status: "serve_inactive", url });
    }
    const { serveMode, target, conflict } = root;
    const proxiedTarget = target === undefined ? undefined : withoutCredentials(target);
    const served = { url, serveMode, ...(proxiedTarget === undefined ? {} : { proxiedTarget }) };
    return conflict === undefined
      ? report({ ...served, status: "ready", serving: true })
      : report({ ...served, status: "serve_wrong_target", detail: conflict });
  }

  async function enableServe(daemonPort: number): Promise<TailscaleStatus> {
    const before = await getStatus(daemonPort);
    if (before.status !== "serve_inactive") {
      return before;
    }
    const result = await run(["serve", "--bg", "--yes", String(daemonPort)]);
    const after = await getStatus(daemonPort);
    if (after.status !== "serve_inactive") {
      return after;
    }
    if (ENABLE_HTTPS_RE.test(`${result?.stdout ?? ""}\n${result?.stderr ?? ""}`)) {
      return { ...after, status: "https_disabled", detail: DETAILS.httpsDisabled };
    }
    return { ...after, status: "error", detail: DETAILS.enableFailed };
  }

  async function disableServe(daemonPort: number): Promise<TailscaleStatus> {
    const before = await getStatus(daemonPort);
    if (before.status !== "ready") {
      return before;
    }
    if (before.serveMode === "foreground") {
      return { ...before, detail: DETAILS.foreground };
    }
    await run(["serve", "--yes", `--https=${HTTPS_PORT}`, "--set-path=/", "off"]);
    const after = await getStatus(daemonPort);
    return after.status === "ready" ? { ...after, detail: DETAILS.disableFailed } : after;
  }

  return {
    getStatus,
    enableServe: (daemonPort) => serialize(() => enableServe(daemonPort)),
    disableServe: (daemonPort) => serialize(() => disableServe(daemonPort))
  };
}
