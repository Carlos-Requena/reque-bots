# Zone Sandboxes, MCP Gateway, Write-Only Vault & HMAC Inference Hooks

## Entry Points
- **Sandbox zones**: `packages/sandbox/src/zone-driver.ts`, `packages/sandbox/src/zone-manager.ts`, `apps/daemon/src/docker-transport.ts`
- **DNS-pinned egress & SSRF guard**: `packages/control-plane/src/egress.ts`, `packages/control-plane/src/public-address.ts`
- **MCP Gateway**: `packages/control-plane/src/mcp-gateway.ts`, `packages/control-plane/src/mcp-transport.ts`
- **Write-Only AES-256-GCM Vault**: `packages/control-plane/src/vault.ts`, `packages/control-plane/src/vault-cipher.ts`
- **HMAC Inference Hooks**: `packages/control-plane/src/hooks.ts`, `packages/control-plane/src/hook-signature.ts`
- **Governed HTTP routes**: `apps/daemon/src/governed-routes.ts`

## Security Invariants
- All governed endpoints (`/api/sandboxes*`, `/api/mcp*`, `/api/vault*`, `/api/hooks*`, `/api/rules`, and `mcp.*` approval decisions) require a valid `Authorization: Bearer <token>` even on loopback (`127.0.0.1`).
- `packages/sandbox` imports only `@requena-bots/shared` and never accesses `fs`, `process`, or credentials.
- Docker/OrbStack containers run hardened (`--network=none` for `deny_all`, `--read-only`, `--cap-drop=ALL`, `--security-opt=no-new-privileges`, zero host mounts/env) and fail closed with HTTP `503` when OrbStack/Docker is stopped.
- Every outbound HTTP request resolves DNS once, rejects all non-public IPv4/IPv6 ranges (including IPv4-mapped IPv6 and NAT64), pins the validated IP with TLS SNI/hostname verification, and rejects redirects (`redirect: "error"`).
- Vault secrets are write-only, encrypted at rest with AES-256-GCM under a `0600` control-plane key, injected only at the egress edge for exact lowercase canonical hosts (CVE-2026-105570), and scrubbed across encodings from responses and audit logs.
- MCP standing grants require both exact canonical `boundDestination` (including `#secret=<vaultSecretId>`) and server-derived `boundSkillHash` (CVE-2026-136998); destructive/write invocations spend single-use atomic capability tokens.
- Inference Hooks sign `pre_model`, `pre_tool`, and `post_response` payloads with rotating `whsec_...` HMAC-SHA256 secrets + delivery IDs, supporting Shadow Mode, Fail-Open/Fail-Closed, non-overlapping half-open Circuit Breaker (`inference_hooks_circuit_breaker_tripped`), Kill Switch, and Synthetic Health Probe.

## Verification
- Unit/integration suites: `packages/sandbox/src/zone-driver.test.ts`, `packages/control-plane/src/egress.test.ts`, `packages/control-plane/src/governed-egress.test.ts`, `apps/daemon/src/governed-routes.test.ts`.
- End-to-end verification: `pnpm verify:e2e -- --json`.
