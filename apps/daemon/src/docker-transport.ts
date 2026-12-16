import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import type {
  ContainerEnsureOptions,
  ContainerInspection,
  ContainerRuntimeTransport
} from "@requena-bots/sandbox";
import type {
  SandboxExecCommand,
  SandboxExecResult,
  SandboxRuntimeHealth,
  SandboxZoneSpec
} from "@requena-bots/shared";

export type DockerRunner = (
  args: readonly string[],
  timeoutMs: number
) => Promise<SandboxExecResult>;

export interface DockerCliTransportOptions {
  readonly run?: DockerRunner;
  readonly image?: string;
}

const DEFAULT_IMAGE = "alpine:3.22";
const SANDBOX_USER = "65534:65534";
const MAX_OUTPUT_BYTES = 1024 * 1024;
const PROBE_TIMEOUT_MS = 5_000;
const COMMAND_TIMEOUT_MS = 30_000;
const CREATE_TIMEOUT_MS = 150_000;
const EXEC_GRACE_MS = 5_000;
const KILLED_EXIT_CODE = 137;

const NOT_INSTALLED =
  "The Docker CLI is not installed. Install OrbStack (https://orbstack.dev) or Docker Desktop, then wake the zone again.";
const NOT_RUNNING =
  "Docker is not running. Start OrbStack or Docker Desktop, then wake the zone again.";
const CONNECTION_FAILURE_RE =
  /cannot connect to the docker|failed to connect to the docker|is the docker daemon running|error during connect/i;

const DOCKER_ENVIRONMENT_VARS = ["PATH", "HOME", "DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG"];
const PROXY_VARS = ["HTTP_PROXY", "HTTPS_PROXY", "FTP_PROXY", "ALL_PROXY", "NO_PROXY"].flatMap(
  (name) => [name, name.toLowerCase()]
);
const LOCK_FIND_ARGS = [
  ...["find", "/workspace", "-xdev", "("],
  ...["-name", "SingletonLock", "-o", "-name", "SingletonSocket", "-o", "-name", "SingletonCookie"],
  ...["-o", "-path", "*/.git/index.lock", "-o", "-path", "*/.requena/locks/*"],
  ...[")", "!", "-type", "d", "-print", "-delete"]
];

/** Copies only what the Docker CLI needs to find its daemon. Secrets in the host stay there. */
export function dockerEnvironment(
  source: Readonly<Record<string, string | undefined>>
): Record<string, string> {
  return Object.fromEntries(
    DOCKER_ENVIRONMENT_VARS.flatMap((name) => {
      const value = source[name];
      return value === undefined ? [] : [[name, value]];
    })
  );
}

const runDocker: DockerRunner = (args, timeoutMs) =>
  new Promise((resolve, reject) => {
    execFile(
      "docker",
      [...args],
      {
        env: dockerEnvironment(process.env),
        timeout: timeoutMs,
        maxBuffer: MAX_OUTPUT_BYTES,
        killSignal: "SIGKILL"
      },
      (error, stdout, stderr) => {
        if (error === null) {
          resolve({ exitCode: 0, stdout, stderr, isTruncated: false });
        } else if (typeof error.code === "number") {
          resolve({ exitCode: error.code, stdout, stderr, isTruncated: false });
        } else if (String(error.code) === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
          resolve({ exitCode: KILLED_EXIT_CODE, stdout, stderr, isTruncated: true });
        } else if (String(error.code) === "ENOENT") {
          reject(new Error(NOT_INSTALLED));
        } else {
          reject(new Error(`'docker ${args[0] ?? ""}' did not finish within ${timeoutMs} ms.`));
        }
      }
    );
  });

/**
 * Creation arguments for one hardened zone container: no network, read-only root, no capabilities,
 * no privilege escalation, an unprivileged user, and private in-memory workspaces. Nothing of the
 * host is mounted, and the blank proxy variables stop the Docker CLI from copying the proxy
 * settings of the host, which can hold credentials, into the container.
 */
export function zoneContainerArguments(
  spec: SandboxZoneSpec,
  containerName: string,
  image: string
): readonly string[] {
  if (spec.networkPolicy !== "deny_all") {
    throw new Error(
      `'allowlist_only' is not enforceable here: Docker alone cannot restrict egress to ${spec.allowedHosts.join(", ") || "an allowlist"}, and no filtering proxy is attached. The zone fails closed and stays stopped. Set networkPolicy to 'deny_all' to run it without any network.`
    );
  }
  const hardening = [
    ...["--name", containerName, "--hostname", "sandbox"],
    ...["--label", "requena.managed=true", "--label", `requena.zone=${spec.zoneId}`],
    ...["--network=none", "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges"],
    ...[`--user=${SANDBOX_USER}`, "--init", "--ipc=private", "--restart=no"],
    ...["--pids-limit=256", "--memory=512m", "--memory-swap=512m", "--cpus=1"],
    ...["--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=64m,mode=1777"],
    ...["--tmpfs", "/workspace:rw,nosuid,nodev,size=256m,mode=0700,uid=65534,gid=65534"],
    ...["--workdir", "/workspace"],
    ...PROXY_VARS.flatMap((name) => ["--env", `${name}=`])
  ];
  const digest = createHash("sha256").update(JSON.stringify([hardening, image])).digest("hex");
  return [...hardening, "--label", `requena.policy=${digest}`, image, "sleep", "infinity"];
}

function policyDigest(args: readonly string[]): string {
  const prefix = "requena.policy=";
  return args.find((argument) => argument.startsWith(prefix))?.slice(prefix.length) ?? "";
}

interface ExistingContainer {
  readonly id: string;
  readonly status: string;
  readonly isManaged: boolean;
  readonly policy: string;
}

/**
 * Runs zones as local Docker or OrbStack containers through the `docker` CLI. Hibernating pauses
 * the container, so its processes and in-memory workspace survive until it wakes. A container is
 * replaced, and its workspace lost, when its policy or hardening changes. Zones with an egress
 * allowlist are refused, because a Docker network alone would give them unrestricted egress.
 */
export class DockerCliTransport implements ContainerRuntimeTransport {
  private readonly run: DockerRunner;
  private readonly image: string;

  constructor(options: DockerCliTransportOptions = {}) {
    this.run = options.run ?? runDocker;
    this.image = options.image ?? DEFAULT_IMAGE;
  }

  async probeRuntime(): Promise<SandboxRuntimeHealth> {
    try {
      const output = await this.docker(
        ["info", "--format", "{{.ServerVersion}}|{{.OperatingSystem}}"],
        PROBE_TIMEOUT_MS
      );
      const [version = "", system = ""] = output.trim().split("|");
      if (version.length === 0) {
        return { available: false, runtime: "unknown", detail: NOT_RUNNING };
      }
      const runtime = /orbstack/i.test(system) ? "orbstack" : "docker";
      return { available: true, runtime, version, detail: `${system} is running.` };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return { available: false, runtime: "unknown", detail };
    }
  }

  async ensureContainer(
    spec: SandboxZoneSpec,
    { containerName }: ContainerEnsureOptions
  ): Promise<{ readonly containerId: string }> {
    const args = zoneContainerArguments(spec, containerName, this.image);
    const existing = await this.find(containerName);
    if (existing !== undefined) {
      if (!existing.isManaged) {
        throw new Error(
          `A container named '${containerName}' already exists and was not created by Requena_Bots. Rename or remove it.`
        );
      }
      if (existing.policy === policyDigest(args) && (await this.resume(existing))) {
        return { containerId: existing.id };
      }
      await this.docker(["rm", "--force", "--volumes", existing.id]);
    }
    const output = await this.docker(["run", "--detach", ...args], CREATE_TIMEOUT_MS);
    const containerId = output.trim().split("\n").at(-1) ?? "";
    if (!/^[0-9a-f]{12,64}$/.test(containerId)) {
      throw new Error("Docker did not return a container id.");
    }
    return { containerId };
  }

  async execInContainer(
    containerId: string,
    command: SandboxExecCommand
  ): Promise<SandboxExecResult> {
    const result = await this.run(
      [
        ...["exec", `--user=${SANDBOX_USER}`, "--workdir", "/workspace", containerId],
        ...["timeout", "-s", "KILL", String(command.timeoutSeconds), ...command.argv]
      ],
      command.timeoutSeconds * 1000 + EXEC_GRACE_MS
    );
    if (result.exitCode !== 0 && CONNECTION_FAILURE_RE.test(result.stderr)) {
      throw new Error(NOT_RUNNING);
    }
    return result;
  }

  async hibernateContainer(containerId: string): Promise<void> {
    const { status } = await this.inspectContainer(containerId);
    if (status === "running") {
      await this.docker(["pause", containerId]);
    }
  }

  async inspectContainer(containerId: string): Promise<ContainerInspection> {
    const container = await this.find(containerId);
    switch (container?.status) {
      case undefined:
        return { status: "missing" };
      case "running":
        return { status: "running" };
      case "paused":
        return { status: "hibernated" };
      default:
        return { status: "stopped" };
    }
  }

  async clearZoneLocks(containerId: string): Promise<number> {
    const output = await this.docker([
      ...["exec", `--user=${SANDBOX_USER}`, containerId],
      ...LOCK_FIND_ARGS
    ]);
    return output.split("\n").filter((line) => line.length > 0).length;
  }

  private async resume(container: ExistingContainer): Promise<boolean> {
    switch (container.status) {
      case "running":
        return true;
      case "paused":
        await this.docker(["unpause", container.id]);
        return true;
      case "created":
      case "exited":
        await this.docker(["start", container.id]);
        return true;
      default:
        return false;
    }
  }

  private async find(nameOrId: string): Promise<ExistingContainer | undefined> {
    const format = [
      "{{.Id}}",
      "{{.State.Status}}",
      '{{index .Config.Labels "requena.managed"}}',
      '{{index .Config.Labels "requena.policy"}}'
    ].join("|");
    const args = ["container", "inspect", "--format", format, nameOrId];
    const result = await this.run(args, COMMAND_TIMEOUT_MS);
    if (result.exitCode !== 0 && /no such container/i.test(result.stderr)) {
      return undefined;
    }
    const [id = "", status = "", managed, policy = ""] = this.expectSuccess(args, result)
      .trim()
      .split("|");
    return { id, status, isManaged: managed === "true", policy };
  }

  private async docker(args: readonly string[], timeoutMs = COMMAND_TIMEOUT_MS): Promise<string> {
    return this.expectSuccess(args, await this.run(args, timeoutMs));
  }

  private expectSuccess(args: readonly string[], result: SandboxExecResult): string {
    if (result.exitCode === 0) {
      return result.stdout;
    }
    throw new Error(
      CONNECTION_FAILURE_RE.test(result.stderr)
        ? NOT_RUNNING
        : `'docker ${args[0] ?? ""}' failed: ${result.stderr.trim().slice(0, 500)}`
    );
  }
}
