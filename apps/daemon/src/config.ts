import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

/**
 * `tlsCertPath` and `tlsKeyPath` point to PEM files and must be set together. Any bind host other
 * than loopback requires them, because bearer tokens must not cross a network in plaintext.
 */
export interface DaemonConfig {
  readonly bindHost: "127.0.0.1" | "0.0.0.0";
  readonly port: number;
  readonly allowPrivateNetworkClients: boolean;
  readonly tlsCertPath?: string;
  readonly tlsKeyPath?: string;
}

export interface TlsCredentials {
  readonly cert: string | Buffer;
  readonly key: string | Buffer;
}

/**
 * `bearerToken` comes from `REQUENA_DAEMON_TOKEN`. Without one, every governed route answers 401.
 * `--allow-stdio-mcp` permits MCP servers that run local commands. `schedulerIntervalMs` comes from
 * `--scheduler-interval-ms`, then `REQUENA_SCHEDULER_INTERVAL_MS`, and 0 turns the scheduler off.
 */
export interface DaemonLaunchOptions {
  readonly databasePath: string;
  readonly config: DaemonConfig;
  readonly bearerToken: string | undefined;
  readonly allowInsecureLanForTests: boolean;
  readonly allowStdioMcpServers: boolean;
  readonly schedulerIntervalMs: number;
}

export const DEFAULT_SCHEDULER_INTERVAL_MS = 60_000;
const MAX_SCHEDULER_INTERVAL_MS = 24 * 60 * 60_000;

/** Accepts whole milliseconds from 0, which means off, to one day. */
export function assertSchedulerInterval(intervalMs: number): number {
  if (!Number.isInteger(intervalMs) || intervalMs < 0 || intervalMs > MAX_SCHEDULER_INTERVAL_MS) {
    throw new Error(
      `The scheduler interval must be an integer between 0 and ${MAX_SCHEDULER_INTERVAL_MS} ms.`
    );
  }
  return intervalMs;
}

export const DEFAULT_DAEMON_CONFIG: DaemonConfig = {
  bindHost: "127.0.0.1",
  port: 4781,
  allowPrivateNetworkClients: false
};

export function isLoopbackBind(config: DaemonConfig): boolean {
  return config.bindHost === "127.0.0.1";
}

export function loadTlsCredentials(config: DaemonConfig): TlsCredentials | undefined {
  const { tlsCertPath, tlsKeyPath } = config;
  if (tlsCertPath === undefined && tlsKeyPath === undefined) {
    return undefined;
  }
  if (tlsCertPath === undefined || tlsKeyPath === undefined) {
    throw new Error("TLS needs both a certificate and a private key.");
  }
  return { cert: readFileSync(tlsCertPath), key: readFileSync(tlsKeyPath) };
}

/**
 * Parses the daemon command line. With a token, LAN and Tailscale origins are accepted on loopback
 * too, so a local HTTPS proxy such as `tailscale serve` can front the daemon.
 */
export function parseDaemonArguments(
  args: readonly string[],
  environment: Readonly<Record<string, string | undefined>>,
  homeDirectory: string
): DaemonLaunchOptions {
  const { values } = parseArgs({
    args: [...args],
    options: {
      host: { type: "string", default: DEFAULT_DAEMON_CONFIG.bindHost },
      port: { type: "string", default: String(DEFAULT_DAEMON_CONFIG.port) },
      db: { type: "string", default: join(homeDirectory, ".requena-bots", "requena.sqlite") },
      "tls-cert": { type: "string" },
      "tls-key": { type: "string" },
      "allow-insecure-lan": { type: "boolean", default: false },
      "allow-stdio-mcp": { type: "boolean", default: false },
      "scheduler-interval-ms": {
        type: "string",
        default:
          environment["REQUENA_SCHEDULER_INTERVAL_MS"] ?? String(DEFAULT_SCHEDULER_INTERVAL_MS)
      }
    }
  });
  const bindHost = values.host;
  const port = Number(values.port);
  if (bindHost !== "127.0.0.1" && bindHost !== "0.0.0.0") {
    throw new Error("--host must be 127.0.0.1 or 0.0.0.0");
  }
  if (!Number.isInteger(port) || port < 0 || port > 65_535) {
    throw new Error("--port must be an integer between 0 and 65535");
  }
  const schedulerInterval = values["scheduler-interval-ms"].trim();
  const schedulerIntervalMs = assertSchedulerInterval(
    schedulerInterval.length === 0 ? Number.NaN : Number(schedulerInterval)
  );
  const bearerToken = environment["REQUENA_DAEMON_TOKEN"];
  const tlsCertPath = values["tls-cert"];
  const tlsKeyPath = values["tls-key"];
  return {
    databasePath: resolve(values.db),
    config: {
      bindHost,
      port,
      allowPrivateNetworkClients:
        bindHost === "0.0.0.0" || (bearerToken ?? "").trim().length > 0,
      ...(tlsCertPath === undefined ? {} : { tlsCertPath }),
      ...(tlsKeyPath === undefined ? {} : { tlsKeyPath })
    },
    bearerToken,
    allowInsecureLanForTests: values["allow-insecure-lan"],
    allowStdioMcpServers: values["allow-stdio-mcp"],
    schedulerIntervalMs
  };
}
