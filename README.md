<img src="assets/icon.svg" width="64" height="64" alt="">

# Requena_Bots

Created in [T3 Code](https://t3.codes).

## Run the daemon

```sh
pnpm dev:daemon
```

The daemon listens on `http://127.0.0.1:4781` and stores its state in `~/.requena-bots/requena.sqlite`.

### Reach it from an iPhone

Bearer tokens must never cross a network in plaintext, so the daemon refuses to bind to `0.0.0.0` without TLS. Set a token in both setups:

```sh
export REQUENA_DAEMON_TOKEN="$(openssl rand -hex 32)"
```

- **Tailscale (recommended):** keep the daemon on loopback and let Tailscale serve it over HTTPS inside your tailnet.

  ```sh
  pnpm dev:daemon
  tailscale serve --bg 4781
  ```

- **Your own certificate:** bind to the LAN with a PEM certificate and key that the iPhone trusts.

  ```sh
  pnpm dev:daemon --host 0.0.0.0 --tls-cert cert.pem --tls-key key.pem
  ```

`--allow-insecure-lan` turns the TLS requirement off. It exists for tests on an isolated network only, because anyone on the same network can then read the token.

### Providers

Codex and Claude run read-only through their local CLIs. Antigravity turns are disabled because the `agy` CLI documents no mode that blocks every write.
