# Chat Streaming, Context Compaction (55K–60K) & Session Reset

## Entry Points
- **Compaction and prompt budget**: `packages/control-plane/src/compaction.ts`, `packages/control-plane/src/prompt.ts`, `packages/control-plane/src/text.ts`
- **Turn streaming**: `packages/control-plane/src/durable.ts`, `apps/daemon/src/sse.ts`
- **Approval content**: `apps/client/src/ApprovalPreview.tsx`, `apps/client/src/Today.tsx`
- **Chat UI**: `apps/client/src/Chat.tsx`, `apps/client/src/ChatControls.tsx`, `apps/client/src/conversation.ts`, `apps/client/src/useWorkspace.ts`
- **Reply formatting and app results**: `apps/client/src/ChatMarkdown.tsx`, `apps/client/src/ChatLink.tsx`, `apps/client/src/MailCard.tsx`, `apps/client/src/ResultCard.tsx`, `apps/client/src/AppCard.tsx`, `apps/client/src/VoiceCall.tsx`, `apps/client/src/style.css`, `apps/client/src/App.tsx`
- **Native web links**: `apps/client/src-tauri/src/access.rs`, `apps/client/src-tauri/src/lib.rs`, `apps/client/src-tauri/src/updater.rs`
- **Interactive chat**: `apps/client/src/ChatBlocks.tsx`, `apps/client/src/MermaidViewer.tsx`, `apps/client/src/mermaidSanitize.ts`
- **Chat and diagram tests**: `apps/client/src/ChatBlocks.test.tsx`, `apps/client/src/MermaidViewer.test.tsx`, `apps/client/src/mermaidSanitize.test.ts`, `apps/client/src/handoff.test.tsx`
- **Disconnected preview**: `apps/client/src/preview.ts`, `apps/client/src/previewControls.ts`

## Sub-features

- Streaming and saved assistant replies share the same Markdown renderer. It converts markdown-it tokens to React elements, keeps line breaks and mentions, and displays code literally. HTML stays escaped and images never load. Only HTTP(S) links without credentials open in the external browser. User messages stay plain text.
- Completed [MCP tools](sandboxes-mcp-vault-and-hooks.md) with a validated Gmail or app result share a compact card in chat and [calls](voice-and-calls.md). It shows the app, count and first three titles with details such as file type, task status, sender or sheet values. Calendar days stay on the same day in every time zone. Instants use local time. Unknown apps show their toolkit name without an external link. A possible change uses a neutral result count.
- Select a row to read the plain text, fields and any Gmail labels or attachment names. Only a validated link opens the app. **Show more** expands the list. The card reports omitted items, truncated text, omitted fields and further pages. **Technical details** keeps the original output and preceding Composio search and schema results. Blocked, incomplete, mixed-app and invalid Composio results show a status and short text summary in chat and calls. If an app reports an error after the tool finishes, chat and calls show the first error and how many actions failed in a mixed batch. The tool count treats that batch as one failed call. Blocked requests stay blocked. Expand **Technical details** for the full response.
- Chat, calls and Today show a Composio preview only when the stored MCP target matches the server, tool and HTTPS host `connect.composio.dev`. Other targets using the same execution name show open request details. Review each app and action in order. Mail shows recipients, subject and body. Fields and lists show the other arguments and extra options. Only Composio’s top-level `session_id` moves to technical details. Session fields in tool arguments and extra tool options stay visible. A note points to technical details for deeply nested values. **Technical details** contains the full request, action key and session information. Unknown or malformed entries show warnings with details open. A scroll hint marks longer requests. Invisible controls appear as escapes.
- Plans show the newest snapshot for each bot and plan ID. Choices send a regular chat reply and become read-only after the next user message. After reload, only completed tools with a matching stored action kind can display cards. Older messages without that field show plain output.
- A bot can save a downloadable file with `file_create`. The stored `tool` message holds a `GeneratedFileArtifact`: the file record and a preview of at most 600 characters. See [Runtime Core](runtime-core.md).
- A bot can involve another one with `ask_bot` or `delegate_to_bot`. The stream shows `Consulting <name>...` or `Delegating to <name>...`, then one `tool_result` with a `CameoArtifact`: who asked whom, the scrubbed prompt and reply, the duration, and the ids of the files the other bot created. The steps of the other bot are not stored. Its tokens count toward the turn.
- File and cameo cards require a completed tool message with the stored action kind and matching result header. Live events must agree with both. The [file card](client-and-avatars.md) checks the session and turn. Cameos check the consultation or delegation mode and show the specialist’s scheduled portrait, reply and download chips in the original thread. Use **Show more** for replies over 500 characters.
- Expand activity and turn rows for tool outputs. Action sources are under **Technical details** within the steps. Tool previews show up to 600 characters. **Show full output** reveals the rest. The footer examines only the first valid action in each assistant reply, matching the daemon. It skips choice, plan, diagram, file, app and cameo action sources and results displayed as cards. Successful Composio searches and schema lookups do not add to the step count. Failed lookups stay visible.
- Validated diagram tools and top-level Mermaid fences in assistant replies open in the same viewer. Swipe vertically over an inline diagram at 100% zoom or below to scroll the chat. Zoom in or expand the diagram to drag it. Ctrl or Cmd with the wheel adjusts zoom. Escape closes the expanded view. The viewer displays and exports the same sanitized SVG.
- A message may carry up to 4 images (PNG, JPEG, WebP), PDFs, or text files, and its text may then be blank. The prompt lists them in an `<attachments>` block with name, type, size, workspace path, and a scrubbed excerpt of text files; that block counts toward the message's tokens. See [Runtime Core](runtime-core.md) for storage and [providers](memory-and-providers.md) for delivery.
- Quick capture: `POST /api/inbox` (governed access) stores text, an http(s) URL (parsed: host required, no credentials, control characters, or whitespace), and files as a user message in the newest 1:1 chat of `botId` (default `azusa`), or opens one, and audits it as `session_lifecycle` once the message is saved or its reply started. `runTurn: true` starts the reply in the background, without actions; a busy session is `409` and audits nothing. `GET /api/inbox/shortcut-template` returns the iOS Shortcut setup.
- A later turn sees the files of the captures before it: local CLIs get every file of the active window under `.attachments/`, and HTTP endpoints get, inline, the images and PDFs of the current turn and of the unanswered user messages right before it, at most 4 and 16 MiB. Text files do not count toward that limit, because the prompt already holds their excerpt.
- Names in the `<attachments>` block are quoted XML attribute values and excerpts have `<` and `>` escaped, so attached text cannot open or close prompt tags.
- A turn that stopped for an approval resumes in a new stream from `POST /api/sessions/:id/approvals/:approvalId/resume`: `tool_result`, the reply, any further actions, and `turn_completed` for the same `turnId`. A resumed group turn keeps the bots that already spoke, the user's mentions, and its handoff depth, so `MAX_HANDOFF_DEPTH` still holds. Closing the stream cancels the resumed turn and frees the session. See [Governance](governance-approvals-and-audit.md).
- Real-time SSE message streaming (`turn_started`, `status`, `text_delta`, `compaction_triggered`, `turn_completed`, `error`) with 45s client inactivity timeout and Stop button.
- Visible context window meter capped at 55,000–60,000 tokens (default 58,000) with automatic pre-invocation compaction and manual `Compact` action.
- Explicit `New session` reset returning active tokens to `0` while keeping Level 1/2/3 memories intact.

## How to get to it (user POV)

1. Open Requena_Bots (`pnpm dev:daemon` + `pnpm dev:client`, or native macOS Tauri app).
2. Select an agent in the sidebar or tap the chat title on a phone. The [client guide](client-and-avatars.md) covers attachments, mobile tabs and the iPhone Share Sheet.
3. In a direct chat, use the header model selector to change which provider and model the bot will use on its next turn. The primary route persists and the reasoning setting lasts for this app session. Group handoffs and fallback targets use their own defaults.
4. Open the desktop header ring or Settings → General → Advanced → Context window to inspect context and session history. For a fresh chat choose **Add to chat → New chat**. The bar counts active messages and the compacted summary against the bot’s compaction threshold. Provider-reported input and output for a completed turn appear separately.

## Driving it with requena-ctl

- Run `pnpm verify:e2e -- --evidence-dir .audit/verify-chat --json` and verify `steps.sessionCreated` and `steps.resetPreservesMemory` report `activeTokensAfterReset: 0` and `accountFactsPreserved >= 1`.
- Inspect `POST /api/sessions/:id/reset` safely via `node scripts/requena-ctl.mjs reset <sessionId> --dry-run --json`.

## Gotchas

- For live subscription turns, select `claude` or `codex` in the banner or Settings. The `antigravity` provider stays disabled until it supports a verified read-only mode.
- Do not rely on `preview` fallback mode to verify SQLite durability; always launch an isolated daemon on a fresh DB file.
