# Device Pairing by QR

## Entry Points
- **Contracts**: `packages/shared/src/pairing.ts`
- **Challenges and device credentials**: `packages/control-plane/src/device-pairing.ts`
- **HTTP routes and owner-only paths**: `apps/daemon/src/pairing-routes.ts`
- **Tailscale detection and Serve setup**: `apps/daemon/src/tailscale.ts`
- **Client flow**: `apps/client/src/Pairing.tsx`, `apps/client/src/access.ts`, `apps/client/src/qrReader.ts`
- **iOS Keychain and system browser**: `apps/client/src-tauri/src/access.rs`

## How to get to it (user POV)

1. Serve the daemon over HTTPS on the private network, with `tailscale serve 4781` while Requena Bots is open. Check the port in Settings first, as it can change when 4781 is busy. Stop Serve when finished.
2. On the Mac, open Settings, enter that HTTPS address and choose **Create pairing code**.
3. On the iPhone, open Settings, choose **Scan Mac QR code** and request access.
4. Compare the six digits on both screens, then approve on the Mac. **Revoke** ends the access of a device.

## Invariants

- One invitation is pending at a time. It lives in memory for 5 minutes, takes one claim, and a restart or a new invitation voids it.
- The phone collects its token once, within 2 minutes of the approval. Otherwise the device is removed.
- Device tokens last 90 days, for at most 16 devices. SQLite keeps only their SHA-256 digests.
- `POST /api/pairing/claim` and `POST /api/pairing/poll` are the only pairing routes open without a token. After 10 rejected calls in a minute, an address gets `rate_limited`. Phones behind a loopback proxy can still finish with a matching live ticket or poll token. The daemon ignores forwarded IP headers.
- A device token opens the same routes as the daemon token, approvals included, except `/api/pairing` and `/api/google`. While `--allow-stdio-mcp` is on, it can preview discovered tools but cannot apply changes or modify servers.
- Revoking a device cuts its open streams and blocks responses still pending on the server. Actions already started may finish. Revoking access leaves previously created rules and routines in place.
- `GET /api/pairing/tailscale` reports whether Tailscale Serve publishes this daemon at `https://<mac>.<tailnet>.ts.net`. `POST /api/pairing/tailscale/enable` and `/disable` turn that on and off. All three are owner-only, and the daemon uses its own bound port, never one from the request.
- Enabling runs `tailscale serve --bg --yes <port>` only when nothing else answers at `/` on port 443. Another target is reported as `serve_wrong_target` and left as it is.
- Tailscale Funnel on port 443, or another handler at `/api` or below it, is also `serve_wrong_target`, even when `/` serves this daemon. Neither is changed. Other paths, such as `/docs`, are allowed.
- Enable and disable requests run one at a time within the daemon.
- Disabling removes only the background proxy of this daemon. Other paths and ports, and a `tailscale serve` command running in a terminal, stay.
- Tailscale setup answers `conflict` when the daemon listens beyond loopback or has its own TLS certificate.
- The Tailscale CLI runs without a shell, for at most 10 seconds. Only the validated hostname and the proxied target, without credentials, reach a response. Messages are fixed.
- The client accepts only HTTPS addresses under `.ts.net` or `.local`. The installed iOS app keeps the token in the Keychain; elsewhere it lasts for the session.

## Verification

- Suites: `packages/control-plane/src/device-pairing.test.ts`, `apps/daemon/src/pairing-routes.test.ts` and `apps/daemon/src/tailscale.test.ts`. They never run the real Tailscale CLI.
