# Runtime Core

The modules that every feature shares. A module belongs here only if no single feature owns it.

## Entry Points
- **Contracts**: `packages/shared/src/index.ts`, `packages/shared/src/api.ts`, `packages/shared/src/contracts.ts`, `packages/shared/src/ids.ts`, `packages/shared/src/time.ts`
- **Markdown fences**: `packages/shared/src/fences.ts` (`splitFencedBlocks`, free of Node built-ins so the client can use it), re-exported by `packages/control-plane/src/fences.ts`
- **Control plane facade**: `packages/control-plane/src/index.ts`, `packages/control-plane/src/durable.ts`, `packages/control-plane/src/context.ts`, `packages/control-plane/src/errors.ts`
- **Durable state**: `packages/control-plane/src/sqlite-store.ts`, `packages/control-plane/src/workflow.ts`, `packages/control-plane/src/runtime-lease.ts`
- **Default fleet**: `packages/shared/src/api.ts` (`DEFAULT_SPECIALIST_FLEET`), `packages/shared/src/sandbox.ts` (`DEFAULT_SANDBOX_ZONES`), `packages/control-plane/src/legacy-fleet.ts`
- **Package entry points**: `packages/providers/src/index.ts`, `packages/sandbox/src/index.ts`, `apps/daemon/src/index.ts`, `apps/client/src/index.ts`
- **Daemon**: `apps/daemon/src/server.ts`, `apps/daemon/src/config.ts`, `apps/daemon/src/http-server.ts`, `apps/daemon/src/routing.ts`, `apps/daemon/src/network.ts`
- **Client shell**: `apps/client/src/main.tsx`, `apps/client/src/App.tsx`, `apps/client/src/Controls.tsx`, `apps/client/src/daemonClient.ts`
- **Tauri shell**: `apps/client/src-tauri/src/main.rs`, `apps/client/src-tauri/src/lib.rs`, `apps/client/src-tauri/src/daemon.rs`

## Invariants

- State lives in one SQLite file in WAL mode. Migrations run in order and set `user_version`.
- Each control plane holds an OS file lock next to the database. The kernel drops it when the process dies, so another runtime can take over its unfinished steps.
- A completed workflow step never runs again.
- The default fleet is three character agents, Azusa (`claude`), Mihari (`codex`), and Mio (`claude`), each in its own `deny_all` zone (`zone-azusa`, `zone-mihari`, `zone-mio`). An empty database gets them on first start. A database whose only bots are the five unchanged generic bots of earlier releases, whose zones are all unchanged legacy zones, that holds no sessions, checkpoints, approvals, rules, memory, knowledge, skills, routines, pages, hooks, MCP servers, vault secrets, provider endpoints, paired devices, Google connection, or action recordings, and whose audit log holds nothing but the first-start seed entry, is migrated in one transaction: those bots and zones are replaced by the three agents and their three zones. Any other database keeps its bots and zones.
- A `tool` message stores the `actionKind` of its action. Other messages have none.
- Routine code drafts use Mihari, or the legacy `code` bot when Mihari does not exist.
- The daemon checks the paired device again after receiving the request body and before returning a result. [Pairing](device-pairing.md) and [Google account management](sandboxes-mcp-vault-and-hooks.md) require the owner credential, except for the two public pairing exchanges.
- `scripts/check-boundaries.mjs` is the only definition of which workspace may import which.

## Verification

- Suites: `packages/control-plane/src/control-plane.test.ts`, `packages/control-plane/src/durable.test.ts`, `packages/shared/src/api.test.ts`, `apps/daemon/src/daemon.test.ts`, `apps/client/src/workspace.test.tsx`.
- Rust shell: `pnpm check:tauri`.
