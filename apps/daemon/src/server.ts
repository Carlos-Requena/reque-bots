import { homedir } from "node:os";
import { parseDaemonArguments } from "./config.js";
import { createDaemonServer } from "./http-server.js";

function formatStartupError(error: unknown): string {
  if (error instanceof Error) {
    const code = "code" in error && typeof error.code === "string" ? error.code : undefined;
    return code !== undefined && !error.message.includes(code)
      ? `${error.name} (${code}): ${error.message}`
      : `${error.name}: ${error.message}`;
  }
  return String(error);
}

let daemon: ReturnType<typeof createDaemonServer> | undefined;
let isListening = false;
let isStopping = false;
let stopRequested = false;

function stopDaemon(): void {
  stopRequested = true;
  if (!isListening || isStopping || daemon === undefined) {
    return;
  }
  isStopping = true;
  process.stdin.pause();
  void daemon.close();
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, stopDaemon);
}

if (process.env["REQUENA_EXIT_ON_STDIN_EOF"] === "1") {
  process.stdin.resume();
  process.stdin.once("end", stopDaemon);
  process.stdin.once("close", stopDaemon);
}

try {
  const options = parseDaemonArguments(process.argv.slice(2), process.env, homedir());
  daemon = createDaemonServer({ ...options, autoStartOrbStack: true });
  const { url } = await daemon.listen();
  isListening = true;
  if (stopRequested) {
    stopDaemon();
  } else {
    console.log(
      `Requena_Bots daemon listening on ${url} (bind ${options.config.bindHost}, db ${options.databasePath})`
    );
  }
} catch (error) {
  process.stdin.pause();
  if (daemon !== undefined) {
    await daemon.close().catch(() => undefined);
  }
  console.error(formatStartupError(error));
  process.exit(1);
}
