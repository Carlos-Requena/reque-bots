# Zone Sandboxes, MCP Gateway, Write-Only Vault & HMAC Inference Hooks

## Entry Points
- **Sandbox zones**: `packages/sandbox/src/zone-driver.ts`, `packages/sandbox/src/zone-manager.ts`, `packages/sandbox/src/hosts.ts`, `packages/sandbox/src/errors.ts`, `packages/shared/src/sandbox.ts`, `apps/daemon/src/docker-transport.ts`, `apps/daemon/src/sandbox-egress-proxy.ts`, `apps/daemon/src/tls-client-hello.ts`
- **Chat action bridge**: `packages/shared/src/tool-bridge.ts`, `packages/control-plane/src/chat-bridge.ts`, `packages/control-plane/src/fences.ts`, `packages/control-plane/src/native-tools.ts` (native tool definitions), `packages/control-plane/src/collaboration.ts` (briefs and cameos of `ask_bot` and `delegate_to_bot`)
- **DNS-pinned egress & SSRF guard**: `packages/control-plane/src/egress.ts`, `packages/control-plane/src/public-address.ts`
- **MCP Gateway**: `packages/shared/src/mcp.ts`, `packages/control-plane/src/mcp-gateway.ts`, `packages/control-plane/src/mcp-transport.ts`
- **Integration catalog**: `packages/shared/src/integrations.ts`, `packages/control-plane/src/integrations.ts`
- **Write-Only AES-256-GCM Vault**: `packages/shared/src/vault.ts`, `packages/control-plane/src/vault.ts`, `packages/control-plane/src/vault-cipher.ts`
- **HMAC Inference Hooks**: `packages/shared/src/hooks.ts`, `packages/control-plane/src/hooks.ts`, `packages/control-plane/src/hook-signature.ts`
- **Direct Google connection**: `packages/shared/src/google.ts`, `packages/control-plane/src/google-*.ts`, `apps/daemon/src/google-routes.ts`
- **Governed HTTP routes**: `apps/daemon/src/governed-routes.ts`, `apps/client/src/governed.ts`
- **UI**: `apps/client/src/Computer.tsx`, `apps/client/src/Plugins.tsx`, `apps/client/src/Catalog.tsx`, `apps/client/src/GoogleConnect.tsx`

## Security Invariants
- All governed endpoints (`/api/sandboxes*`, `/api/mcp*`, `/api/vault*`, `/api/hooks*`, `/api/rules`, `/api/today`, `/api/notifications*`, `/api/watches*`, and `mcp.*` approval decisions) require a valid `Authorization: Bearer <token>` even on loopback (`127.0.0.1`).
- `packages/sandbox` never receives credentials. `scripts/check-boundaries.mjs` holds its import, `fs` and `process` limits.
- Docker/OrbStack containers run hardened (`--network=none` for `deny_all`, `--read-only`, `--cap-drop=ALL`, `--security-opt=no-new-privileges`, zero host mounts/env) and fail closed with HTTP `503` when OrbStack/Docker is stopped and `orbctl start` cannot bring it up.
- `allowlist_only` zones run on their own Docker `--internal` network with `gateway_mode_ipv4=isolated` (Engine 28+), checked on every wake, so the host has no address there. Such a network cannot reach `host-gateway`, so a relay container that can only dial the proxy joins both sides. The proxy needs the zone's random token (`407`), allows exact hosts on ports 80/443, resolves DNS once, and refuses any non-public address (`403`, audited). It reads the stored policy again after DNS and before every dial. A `CONNECT` tunnel forwards nothing until its TLS ClientHello names exactly the authorized host; a missing, different, or encrypted (ECH) name ends it. The `Host` header inside TLS stays invisible to the proxy.
- In a chat, a bot asks for an action in a fenced `requena-action` block. The block is read only after `post_response` hooks, at most 3 times per turn. MCP writes, page updates, and every `sandbox.exec` wait for the owner; the bot then sends the same block again to spend the approval, within 30 minutes, or the owner resumes the paused turn, which runs the action under exactly the approval it claimed. Every reply with a `requena-action` block is stored redacted, so an action whose arguments hold a credential can only continue through resume. The turn's abort signal reaches its `pre_tool` hooks, a running `sandbox.exec`, and the MCP call, so a cancelled resume stops them. Cancelled during a hook, it changes no page, spends no approval or capability, and does not count as a failure of the hook. A cancelled turn ends as `aborted`, without a `tool` message or another `pre_model` hook. Without governed access and `acceptToolEvents: true`, a message cannot trigger any action and its stream holds no tool events.
- The UI actions `mermaid`, `plan`, and `choice` only show inert content in the chat: they need no approval and run no side effect, but `pre_tool` hooks see them as `read` tools of the server `ui`, and each one is audited as `tool_call`. No MCP server may take an id in `RESERVED_MCP_SERVER_IDS` (`ui`, `files`, `bots`, `pages`, `watches`), and such a server left in an older database is never listed, called, or discovered. Titles, labels, and questions pass `isInertPageText`. Mermaid source passes `validateMermaidSource` (at most 20,000 characters, a supported diagram header, no `%%{` directives, HTML or SVG tags of any kind (`<<interface>>` stereotypes stay allowed), tags with attributes, event handlers, active URL schemes, or `click` directives at the start of any line or after `;`, checked again after two rounds of entity and backslash decoding). Secrets in every text field are redacted before hooks see the action and before its JSON is built, and the assistant reply that asked for it is stored redacted, so later prompts never see them. The stored `tool` message holds the JSON of a `UiToolArtifact`, at most `MAX_UI_ARTIFACT_BYTES` (24 KiB of UTF-8); a larger one is refused, never cut. Clients read it with `parseUiToolArtifact`. Every stored `tool` message keeps its `actionKind`.
- `file_create` saves a private download and needs no approval; hooks see it, already scrubbed, as the `read` tool `files.create`. A turn cancelled during its hook saves nothing.
- `page_create` adds a page that the bot owns and needs no approval; hooks see it, already scrubbed, as the `read` tool `pages.create`. A page with an `action_button` is refused, and a turn cancelled during its hook creates nothing. The stored `tool` message holds a `PageArtifact`, never the blocks.
- `web_watch` checks an enabled watch that the owner configured for the same bot, never a URL that the bot chose; hooks see it as the `read` tool `watches.check`. The quoted page text is untrusted data.
- `ask_bot` and `delegate_to_bot` run another bot inside the turn, under its own persona, memory, and skills, with the abort signal, vault access, and attachment access of the turn. Hooks see them as `read` tools of the server `bots`, and `pre_model` and `post_response` hooks also check every prompt and reply of the other bot. An asked bot only answers. A delegated bot runs at most 2 actions: `mermaid`, `plan`, `choice`, `file_create`, `web_watch`, and MCP tools registered as read-only. Anything else, and any read that an `ask_first` rule matches, is refused inside its task and never opens an approval or pauses the turn, even under a standing allow rule. Depth is 1: a helping bot cannot involve another bot, and no bot can involve itself. The `CameoArtifact` is at most 24 KiB; a long prompt, then the reply, is cut.
- For an HTTP endpoint, the first valid native tool call becomes the `requena-action` block at the start of the reply. From there `post_response` hooks, redaction, `pre_tool` hooks, approvals, resume, and audit treat it like any other block. It wins over a block in the text, further calls of the same reply are ignored, and MCP tools appear as `mcp_<index>_<slug>`, mapped back to their exact server and tool. At most 64 tools are offered, and none without governed access or after the last round. When a `post_response` hook holds the reply, the stream shows only its scrubbed prose, never the block of a native call.
- `sandbox.*` and `page.update_action` (any page update that touches an `action_button`) accept only `allow_once`. `always_allow` and allow rules for them are refused, and no wildcard covers them. `page.update` may have a standing rule.
- Every outbound HTTP request resolves DNS once, rejects all non-public IPv4/IPv6 ranges (including IPv4-mapped IPv6 and NAT64), pins the validated IP with TLS SNI/hostname verification, and rejects redirects (`redirect: "error"`). Only `GovernedEgressClient`, which reads watched pages, follows up to three, and it checks the scheme, the allowlist, and the resolved addresses again on every hop.
- Vault secrets are write-only, encrypted at rest with AES-256-GCM under a `0600` control-plane key, injected only at the egress edge for exact lowercase canonical hosts (CVE-2026-105570), and scrubbed across encodings from responses and audit logs.
- MCP standing grants require both exact canonical `boundDestination` (including `#secret=<vaultSecretId>`) and server-derived `boundSkillHash` (CVE-2026-136998); destructive/write invocations spend single-use atomic capability tokens.
- Inference Hooks sign `pre_model`, `pre_tool`, and `post_response` payloads with rotating `whsec_...` HMAC-SHA256 secrets + delivery IDs, supporting Shadow Mode, Fail-Open/Fail-Closed, non-overlapping half-open Circuit Breaker (`inference_hooks_circuit_breaker_tripped`), Kill Switch, and Synthetic Health Probe. For `compile-code` they get only `{ stage, routineId, language, skillId }`.

## MCP integrations in v1.2-B

Open **Settings → Plugins** to connect Google Workspace, Sheets, Composio, GitHub, Linear or Notion. Enter a new key inline or choose a Vault credential matching the host, header and prefix. For Google Sheets, use a Composio Tool Router with Sheets tools enabled and its project key. Sheets is separate from direct Google sign-in. On paired devices, the other Google templates also use Tool Router setup.

**Settings → General → Advanced → Plugins & Security** keeps custom endpoints, stdio, discovery, tool tests, Vault and Hooks. The daily list marks a template connected when its default server is registered. Check connectivity in MCP Servers.

The daemon exposes three routes that require a verified bearer token even on loopback.

| Route | Behavior |
| --- | --- |
| `GET /api/integrations/catalog` | Lists nine templates, matching registered server IDs and the local stdio opt-in state. Registration alone does not verify connectivity. |
| `POST /api/integrations/install` | Registers the server and binds either a new `apiKey` in the Vault or an existing `vaultSecretId` for HTTP. With `discoverTools: true`, check `discoveryError` even after HTTP 201. Registration can succeed while discovery fails. |
| `POST /api/mcp/servers/:id/discover` | Previews `tools/list` by default. Pass `apply: true` to merge the result. Inspect `truncated` before assuming the list is complete. |

GitHub has a preset endpoint. Direct Gmail, Calendar, Drive and Sheets templates require an explicit HTTPS MCP endpoint. The Sheets template registers two read tools; its batch update, append and create tools wait for the owner. Composio Connect uses a separate account connection. Installing a template does not sign the user into Google or enable a mailbox listener.

Newly discovered tools enter as `write` or `destructive`. A server's `readOnlyHint` supplies a suggestion only. Discovery preserves stricter existing classifications. Local filesystem access requires explicit stdio opt-in.

## Direct Google connection

On the Mac, open Settings → Plugins → Google Workspace. Import the OAuth JSON for a Desktop app once. Connect opens the system browser for read access to Gmail, Calendar and Drive. Use **Choose services** first to narrow that selection. The daemon encrypts the client and account credentials. Keep the downloaded JSON private. A warning after an account switch or disconnect means the previous grant may still need removal in [Google Account connections](https://myaccount.google.com/connections). Every `/api/google` route needs the owner token of the daemon itself.

| Route | Behavior |
| --- | --- |
| `GET /api/google` | Returns `{ configured, connected, services, email?, pending, error? }`. |
| `POST /api/google/configure` | Stores `{ clientId, clientSecret }`. A connected account locks the client ID. |
| `POST /api/google/start` | Takes `{ services }` and returns the `{ url }` to open in the system browser. It is valid once, for 10 minutes. |
| `POST /api/google/cancel`, `POST /api/google/disconnect` | End the sign-in, or delete the tokens and then revoke them at Google. |

- The redirect lands on a temporary listener at `http://127.0.0.1:<random port>`, with PKCE, a one-shot state, and an exact Host and path.
- Scopes: `gmail.readonly`, `calendar.events.readonly` (primary calendar), and `drive.metadata.readonly` (names and metadata, no file contents).
- Each granted service becomes a built-in MCP server (`google-direct-gmail`, `google-direct-calendar`, `google-direct-drive`). Its read tools run at once, like any other read tool, unless an `ask_first` rule matches. A new sign-in or a disconnection voids earlier approvals.
- The Gmail, Calendar and Drive APIs must be enabled in the Google Cloud project. Google ends refresh tokens after 7 days while the consent screen of an external project is in "Testing".

## Verification
- Google suites: `packages/control-plane/src/google.test.ts` and `apps/daemon/src/google-routes.test.ts`. They simulate Google; no real account has been tested.
- Catalog and discovery suites: `apps/client/src/Connections.test.tsx`, `apps/client/src/handoff.test.tsx`, `packages/control-plane/src/integrations.test.ts` and `apps/daemon/src/integrations-routes.test.ts`.
- Unit/integration suites: `packages/shared/src/tool-bridge.test.ts`, `packages/sandbox/src/zone-driver.test.ts`, `packages/control-plane/src/egress.test.ts`, `packages/control-plane/src/governed-egress.test.ts`, `packages/control-plane/src/chat-bridge.test.ts`, `packages/control-plane/src/native-tools.test.ts`, `packages/control-plane/src/collaboration.test.ts`, `apps/daemon/src/governed-routes.test.ts`, `apps/daemon/src/docker-transport.test.ts`, `apps/daemon/src/sandbox-egress-proxy.test.ts`, `apps/daemon/src/tls-client-hello.test.ts`.
- End-to-end verification: `pnpm verify:e2e -- --json`.
