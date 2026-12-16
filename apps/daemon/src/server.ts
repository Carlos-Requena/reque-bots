import { homedir } from "node:os";
import { parseDaemonArguments } from "./config.js";
import { createDaemonServer } from "./http-server.js";

const options = parseDaemonArguments(process.argv.slice(2), process.env, homedir());
const daemon = createDaemonServer({ ...options, autoStartOrbStack: true });
const { url } = await daemon.listen();
console.log(
  `Requena_Bots daemon listening on ${url} (bind ${options.config.bindHost}, db ${options.databasePath})`
);

let isStopping = false;
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  process.on(signal, () => {
    if (!isStopping) {
      isStopping = true;
      void daemon.close();
    }
  });
}
