# Daily client and companions

## Entry Points

- `apps/client/src/Today.tsx` displays findings, approvals and widgets. `apps/client/src/PageBlocks.tsx` renders and edits interactive blocks. `apps/client/src/Automations.tsx` groups schedules, opt-in proactivity, Web Watch and skills.
- Navigation, Settings and panel views live in `apps/client/src/App.tsx`, `apps/client/src/style.css`, `apps/client/src/Inspectors.tsx` and `apps/client/src/Pages.tsx`. `apps/client/src/useDialog.ts` opens drawers, panels and calls, and waits for their exit transition before unmounting.
- `apps/client/src/Companion.tsx` connects the desktop dock and mobile picture-in-picture (PiP) button to the [avatar player](ralsei-3d-and-animated-bots.md).
- `apps/client/src/ChatFiles.tsx` handles file selection, previews and downloads. `apps/client/src/attachments.ts` validates and encodes uploads. `apps/client/src/attachments.test.ts` checks sizes, types and encoding.
- `apps/client/src/ShortcutCard.tsx` shows the iPhone Share Sheet setup. `apps/client/src/daemonClient.ts` fetches the template, downloads files and reads approval streams.
- `apps/client/src/Chat.tsx`, `apps/client/src/ChatBlocks.tsx`, `apps/client/src/useWorkspace.ts` and `apps/client/src/conversation.ts` manage drafts, pending actions, tool results and [resumed turns](governance-approvals-and-audit.md).
- Client coverage lives in `apps/client/src/workspace.test.tsx`, `apps/client/src/handoff.test.tsx`, `apps/client/src/daemonClient.test.ts` and `apps/client/src/ChatBlocks.test.tsx`.

## Navigation

Chat opens first. On desktop and tablet (761px and wider), use the sidebar button in Chat, Today or Panels, or press ⌘B / Ctrl+B to hide or show the sidebar. This device remembers the choice. Select an agent or room to return to Chat.

On phones, tap the name and chevron in the header to switch agents or rooms. Use the bottom tabs to return to Chat, review approvals in Today or browse Panels. Tap **Expand** on a Mermaid diagram to open it full screen.

The mobile PiP sits below the header and starts collapsed on phones narrower than 440px. Tap it to switch between portrait and video. A saved choice overrides the width default. If storage is unavailable, the app uses the width default and system theme. The video pauses when a drawer covers chat or the document is hidden. The desktop dock stays mounted, hidden and paused while Today or Panels is open, so returning to Chat does not reload the video. The dock and the expanded PiP show a matching [poster](ralsei-3d-and-animated-bots.md) until the video is ready. The dock also shows the agent status, and Call, Customize and Memory buttons.

Open Settings → General for pairing, the iPhone Share Sheet and appearance. Use Settings → Plugins for [guided connections](sandboxes-mcp-vault-and-hooks.md). Select Memory to search notes and review proposals, or Automations to manage watches, skills, routines and proactivity. Expand General → Advanced for Studio, Context window, Memory, Approvals, Audit log and management tools.

## Today and Panels

Today shows the unread count, falling back to the pending approval count when there are no unread findings. Review [app arguments and extra options](chat-and-compaction.md) in the queue. Select one decision per request and press Send to apply the queue in order. Allow once resumes the paused chat when possible. A failed request stops the queue. Review findings, mark one or all read, and optionally enable device alerts for the current session. If the platform lacks the Notification API, the in-app feed remains available.

In a panel, place metrics or action buttons together to group them. Pair adjacent charts or an action queue and a checklist on wide screens. Focus or hover over a chart to read its values. Run a single action with the play button or select several and press Send. Requests for approval still require a separate decision.

Tap a checkbox in Today to update the page directly. Completed items keep full-contrast text beside a blue check. Select a pinned title or a page card in Chat to open its panel. Only a completed page creation result with matching action metadata can produce a card. Preview keeps edits and pins in memory until the app reloads.

## Motion

Shared motion CSS lives in the `prefers-reduced-motion: no-preference` block at the end of `apps/client/src/style.css`. That block animates `transform`, `opacity` and SVG check strokes; only the Send selection button also fades its colors. Reduced motion removes every animation and transition, including pseudo-elements and backdrops, and leaves the final states.

Chat records the messages, cards and approvals present when a session opens or Chat becomes visible. Only later arrivals get `data-enter="new"`. A reply that already streamed does not animate again, and an updated plan keeps its card and draws only the newly completed steps.

## Files and approvals

- Open a generated file card in Chat to read its saved text preview. Use **Panels → Files** to browse downloads across sessions, preview the first 600 characters, refresh the list or confirm a deletion. The gallery reads text on demand. For PDFs it extracts only the text lines produced by the daemon’s PDF writer. It never embeds a PDF or executes file content.
- A generated file download uses the bearer header, omits cookies, rejects redirects and sends no referrer. The client revokes its temporary blob URL after the browser starts the download. Deletion removes the download. The saved text preview stays in the chat transcript.

- Use **Add to chat** to attach images, PDFs, plain text or Markdown. Remove a file by tapping its preview. Send with or without text. Each draft holds up to four files of at most 10 MiB each and 16 MiB combined. Validation runs before base64 encoding. The [daemon](runtime-core.md) checks the bytes.
- The Shortcut card shows the decoded file limits and the 24 MiB limit for the encoded JSON request. Copy the endpoint and payload separately. Supply the paired credential in the Authorization header. Downloads use the same header and a temporary blob URL.
- Allowing a paused action opens an authenticated stream for the original turn. The first result continues the existing transcript without repeating the user message. Stop closes that stream. A denial or background approval uses the decision endpoint directly. If the daemon reports no paused turn, the client sends a standalone decision.
- If resuming fails or you tap Stop before the first event, Chat and Today refresh pending approvals immediately. If the refresh fails, the client keeps the last known list and shows the original error. An interrupted stream shows one alert.

## Verification

Run `pnpm check` and `pnpm --filter @requena-bots/client build`. At phone and desktop widths, check icon alignment with a pending count on Today. Pin a panel, open it from Today and return to Chat. Collapse the phone companion, switch rooms and confirm the preference survives. In Settings, check both file limits and expand Advanced.
