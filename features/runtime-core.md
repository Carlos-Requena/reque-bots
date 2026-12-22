# Runtime Core

The modules that every feature shares. A module belongs here only if no single feature owns it.

## Entry Points
- **Contracts**: `packages/shared/src/index.ts`, `packages/shared/src/api.ts`, `packages/shared/src/contracts.ts`, `packages/shared/src/ids.ts`, `packages/shared/src/time.ts`
- **Attachments**: `packages/shared/src/attachments.ts` (upload, stored-attachment, and inbox contracts, free of Node built-ins), `packages/control-plane/src/attachments.ts` (base64 and magic-byte checks, private storage beside the database)
- **Generated files**: `packages/shared/src/generated-files.ts` (formats, limits, record, and artifact contracts), `packages/control-plane/src/generated-files.ts` (names, redaction, private storage), `packages/control-plane/src/pdf-writer.ts` (PDF 1.4 without dependencies), `apps/daemon/src/file-routes.ts` (`GET /api/files`, `GET` and `DELETE /api/files/:id`)
- **Private file storage**: `packages/control-plane/src/private-files.ts`, shared by attachments and generated files
- **Inbox and attachment routes**: `apps/daemon/src/inbox-routes.ts` (`POST /api/inbox`, `GET /api/inbox/shortcut-template`, `GET /api/attachments/:id`)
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
- The default fleet is three character agents, Azusa (`claude`), Mihari (`codex`), and Mio (`claude`), each in its own `deny_all` zone (`zone-azusa`, `zone-mihari`, `zone-mio`). An empty database gets them on first start. A database whose only bots are the five unchanged generic bots of earlier releases, whose zones are all unchanged legacy zones, that holds no sessions, checkpoints, approvals, rules, memory, knowledge, skills, routines, pages, hooks, MCP servers, vault secrets, provider endpoints, paired devices, Google connection, action recordings, attachments, generated files, web watches, notifications, or memory proposals, and whose audit log holds nothing but the first-start seed entry, is migrated in one transaction: those bots and zones are replaced by the three agents and their three zones. Any other database keeps its bots and zones.
- A `tool` message stores the `actionKind` of its action. Other messages have none.
- Schema v10 adds the `attachments` table and `messages.attachments_json`. A message without files has no `attachments` field, so older records keep their exact shape.
- Attachment files live in `<database dir>/attachments/<session>/<attachment id><ext>`: directories `0700`, files `0600`. The file name never comes from the upload, and a stored path must be canonical and stay inside that directory. An entry or session directory that is a symbolic link, even to another stored file, is neither read nor removed. Files are opened with `O_NOFOLLOW` and checked through `fstat` on the open descriptor; new files and workspace copies are created with `O_CREAT | O_EXCL | O_NOFOLLOW`, so a link swapped in after a check is never followed. A file is accepted only if its bytes match its MIME type (PNG and JPEG longer than their signature, a WebP RIFF size that fits the file, a PDF header with a version, strict UTF-8 without NUL for text) and it holds 1 B to 10 MiB, at most 4 and 16 MiB in all per message (`MAX_TOTAL_ATTACHMENT_BYTES`). A credential in a file name is redacted before it is stored.
- Schema v11 adds the `generated_files` table, indexed by session and creation time and by turn.
- Schema v13 adds `routines.reads_json` and rebuilds `routine_triggers` with the kind `clock` and its columns `local_time`, `repeat`, `local_date`, and `time_zone`. It keeps every trigger and its sealed secret.
- Schema v12 adds the page columns `pinned_to_today`, `icon`, and `data_binding_json`, the column `bot_memory.layer`, the tables `web_watches`, `notifications`, and `memory_proposals`, and the full-text table `memory_fts` with its triggers. It indexes the memory that already exists. See [pages, watches and notifications](skills-routines-proactivity-and-pages.md) and [memory](memory-and-providers.md).
- A `file_create` action saves a `md`, `csv`, `txt`, `json`, or `pdf` file of at most 2 MiB under `<database dir>/artifacts/<session>/<file id>.<format>`, with the same permissions and link checks as attachments. It never touches a sandbox `/workspace`. Credentials in its name, title, and content are redacted before a hook sees it and before it is written; JSON is redacted value by value, with everything below a key that `isSecretKey` matches (a bare `key` is ordinary data), stays valid, and is refused if it does not parse. The extension always matches the format. The file is written before its row, and a failed insert removes it. The files of a delegated task that fails, is blocked, or is cancelled are deleted again, row and disk.
- A PDF holds plain text on A4 pages in Helvetica, without scripts, actions, links, or forms, and the same input gives the same bytes. The standard fonts cover Latin-1 only: other scripts and emoji print as `?`, and Markdown is not rendered.
- Every `/api/files` route needs governed access. A download has the same headers as an attachment, and its `Content-Disposition` name is ASCII. Deleting removes the row and the file together and is audited as `session_lifecycle`. Audit entries name a file by its id only.
- `GET /api/attachments/:id` needs governed access and answers with `nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `Content-Disposition: attachment`, and `Cache-Control: private, no-store`.
- JSON bodies are limited to 5 MiB, except `POST /api/sessions/:id/messages` and `POST /api/inbox`, which take 24 MiB for attachments. The Shortcut template advertises `maxTotalAttachmentBytes` and `maxRequestBodyBytes`, and the base64 of the first fits in the second.
- With a configured token, every bearer (daemon or paired device) acts as `owner`: a `user` other than `owner` on `POST /api/sessions/:id/messages`, `/approvals/:id/decide`, or `/approvals/:approvalId/resume` is `403`. A daemon without a token keeps the `user` of the request.
- Without governed access, `GET /api/sessions/:id` leaves out the `attachments` of every message and shows `[A bot created a private file here.]` instead of a `file_create` result, of the reply that asked for it, and of the cameo of a bot that created files, shows `[A bot created a private page here.]` instead of a `page_create` result or the reply that asked for it, and `POST /api/sessions/:id/messages` with attachments is `401`. A plain message is answered without the stored files: no `<attachments>` block, no `.attachments/` copy, no inline bytes, and no name or text of a generated file reach a provider. Compaction summaries never quote a generated file. A message without text reads "Shared an attachment." and never names the file.
- An SSE route may set `onDisconnect`: the resume route uses it to cancel the resumed turn when its client leaves or its device is revoked, even if it left before the stream was set up. A message stream has none, so its turn still finishes and persists.
- Routine code drafts use Mihari, or the legacy `code` bot when Mihari does not exist.
- The daemon checks the paired device again after receiving the request body and before returning a result. [Pairing](device-pairing.md) and [Google account management](sandboxes-mcp-vault-and-hooks.md) require the owner credential, except for the two public pairing exchanges.
- `scripts/check-boundaries.mjs` is the only definition of which workspace may import which.

## Verification

- Suites: `packages/control-plane/src/attachments.test.ts`, `packages/control-plane/src/generated-files.test.ts`, `packages/control-plane/src/control-plane.test.ts`, `packages/control-plane/src/durable.test.ts`, `packages/shared/src/api.test.ts`, `apps/daemon/src/daemon.test.ts`, `apps/client/src/workspace.test.tsx`.
- Rust shell: `pnpm check:tauri`.
