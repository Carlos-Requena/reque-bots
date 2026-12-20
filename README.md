<img src="assets/icon.svg" width="64" height="64" alt="">

# Requena_Bots

Created in [T3 Code](https://t3.codes).

## Run the daemon

```sh
pnpm dev:daemon
```

The daemon listens on `http://127.0.0.1:4781` and stores its state in `~/.requena-bots/requena.sqlite`.

The sandbox, MCP, vault, and hook routes need a bearer token even on loopback, and answer `401` until the daemon has one:

```sh
export REQUENA_DAEMON_TOKEN="$(openssl rand -hex 32)"
```

MCP servers that run a local command (`stdio`) are refused unless the daemon starts with `--allow-stdio-mcp`, because they run outside every sandbox.

The daemon starts due routines every 60 seconds. Change that with `--scheduler-interval-ms <ms>` or `REQUENA_SCHEDULER_INTERVAL_MS`. `0` turns it off.

### Sandboxes

Sandbox zones run as OrbStack or Docker Desktop containers from the official `node:22-bookworm` image, which has Node.js, Python 3, and `sh`. Docker downloads about 420 MB the first time a zone wakes. If OrbStack is installed but stopped, waking a zone starts it.

A zone with `allowlist_only` runs on an isolated Docker network, which needs Docker Engine 28 or later. Its only way out is a filtering proxy in the daemon, which accepts ports 80 and 443 of the hosts on the allowlist. A tunnel must be TLS and name that same host, without Encrypted Client Hello. Plain HTTP works only through the proxy form that `curl` and Python use, so `fetch("http://...")` in Node.js is refused: use `https://`.

### Reach it from an iPhone

Bearer tokens must never cross a network in plaintext, so the daemon refuses to bind to `0.0.0.0` without TLS. Set `REQUENA_DAEMON_TOKEN` as above in both setups.

- **Tailscale (recommended):** keep the daemon on loopback and let Tailscale serve it over HTTPS inside your tailnet.

  ```sh
  pnpm dev:daemon
  tailscale serve --bg 4781
  ```

- **Your own certificate:** bind to the LAN with a PEM certificate and key that the iPhone trusts.

  ```sh
  pnpm dev:daemon --host 0.0.0.0 --tls-cert cert.pem --tls-key key.pem
  ```

Once the Mac has an HTTPS address, [pair the iPhone with a QR code](features/device-pairing.md) instead of typing the token.

`--allow-insecure-lan` turns the TLS requirement off. It exists for tests on an isolated network only, because anyone on the same network can then read the token.

### Providers

Codex and Claude run read-only through their local CLIs. A bot can also use an HTTP endpoint, such as Ollama, OpenAI or OpenRouter, and fall back to other providers when one runs out of quota or is down. See [memory-and-providers.md](features/memory-and-providers.md). Antigravity turns are disabled because the `agy` CLI documents no mode that blocks every write.
