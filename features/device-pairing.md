# Device Pairing by QR

## Entry Points
- **Contracts**: `packages/shared/src/pairing.ts`
- **Challenges and device credentials**: `packages/control-plane/src/device-pairing.ts`
- **HTTP routes and owner-only paths**: `apps/daemon/src/pairing-routes.ts`
- **Tailscale detection and Serve setup**: `apps/daemon/src/tailscale.ts`
- **Client flow**: `apps/client/src/Pairing.tsx`, `apps/client/src/access.ts`, `apps/client/src/qrReader.ts`
- **iOS Keychain and system browser**: `apps/client/src-tauri/src/access.rs`

## How to get to it (user POV)

1. Install Tailscale on the Mac and the iPhone, and sign in to the same network. No terminal command is needed.
2. On the Mac, open **Ajustes → Conexión con el Mac**. If remote access is off, choose **Permitirlo y crear el código**. If it is ready, choose **Crear código**. When Tailscale needs attention, the card says what to do and offers **Mirar otra vez**.
3. On the iPhone, open the same panel, choose **Escanear el código del Mac** and point the camera at the Mac. The code is read by itself, without taking a photo. **Elegir una foto** remains as a fallback.
4. Choose **Pedir acceso**, compare the six digits on both screens, then choose **Es el mismo. Aceptar** on the Mac. **Quitarle el acceso** ends the access of a device.

**Apagar el acceso desde fuera** closes the address, so paired phones cannot connect until it is enabled again. **Escribir la dirección a mano** takes a `.local` or another `.ts.net` address. It opens by default when the daemon cannot set up Tailscale.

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
- The client creates a QR code for the detected Tailscale address only after the daemon reports `ready`. It checks again when the owner asks for a code.
- The live scanner uses the platform `BarcodeDetector` when it reads QR codes, and `jsQR` otherwise. Frames stay on the device. The camera stops on a valid code, on **Cancelar**, when the app is hidden and when the view closes. Other QR codes only show a hint.
- Scanning never approves a device. The six digits must still match.
- The client accepts only HTTPS addresses under `.ts.net` or `.local`. The installed iOS app keeps the token in the Keychain; elsewhere it lasts for the session.

## Verification

- Suites: `packages/control-plane/src/device-pairing.test.ts`, `apps/daemon/src/pairing-routes.test.ts` and `apps/daemon/src/tailscale.test.ts`. They never run the real Tailscale CLI.
- Client suites: `apps/client/src/access.test.tsx` and `apps/client/src/qrReader.test.ts`. They simulate the camera. Test the scanner on a real iPhone before a release.
