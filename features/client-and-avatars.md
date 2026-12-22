# Daily client

## Entry Points

- `apps/client/src/Today.tsx` displays the day, routines, findings, approvals and widgets. `apps/client/src/PageBlocks.tsx` renders and edits interactive blocks. `apps/client/src/PageTable.tsx` draws tables by what `apps/client/src/tableShape.ts` finds in their columns. `apps/client/src/Automations.tsx` groups schedules, opt-in proactivity, Web Watch and skills.
- `apps/client/src/App.tsx` joins the [interface](interface.md): pages, chat, call, sheets and notices. Panels live in `apps/client/src/Inspectors.tsx` and `apps/client/src/Pages.tsx`. `apps/client/src/useDialog.ts` opens sheets and waits for their exit transition before unmounting.
- `apps/client/src/useDesk.ts` keeps the drafts, files and hearts of every chat while the app is open. `apps/client/src/ChatFiles.tsx` handles previews and downloads. `apps/client/src/Composer.tsx` picks the files. `apps/client/src/attachments.ts` validates and encodes uploads. `apps/client/src/attachments.test.ts` checks sizes, types and encoding.
- `apps/client/src/ShortcutCard.tsx` shows the iPhone Share Sheet setup. `apps/client/src/daemonClient.ts` fetches the template, downloads files and reads approval streams.
- `apps/client/src/Chat.tsx`, `apps/client/src/ChatBlocks.tsx`, `apps/client/src/useWorkspace.ts` and `apps/client/src/conversation.ts` manage drafts, pending actions, tool results and [resumed turns](governance-approvals-and-audit.md).
- Client coverage lives in `apps/client/src/workspace.test.tsx`, `apps/client/src/handoff.test.tsx`, `apps/client/src/daemonClient.test.ts` and `apps/client/src/ChatBlocks.test.tsx`.

## Navigation

The app opens on **Equipo**, the list of bots and rooms. Tap one to open its chat. **Hoy** and **Paneles** are the other two pages. See [Interface](interface.md#navigation) for the gestures, the fan under the chat title and the layout on the Mac.

Open the gear in **Equipo** for **Ajustes**. **Conexión con el Mac** holds pairing, the address and the iPhone Share Sheet. **Aspecto** changes the theme. **Apps** has the [guided connections](sandboxes-mcp-vault-and-hooks.md). **Memoria** searches notes and reviews proposals. **Rutinas y habilidades** manages watches, skills, routines and proactivity. If storage is unavailable, the app uses the system theme.

Videos pause when a sheet covers the chat, when the document is hidden and while the chat slides on a phone.

## Hoy and Paneles

**Hoy** starts with the first two pending approvals and a button for the rest. Each one is decided by itself, [holding its button](interface.md#controls). Review [app arguments and extra options](chat-and-compaction.md) there. Allowing an action once resumes the paused chat when possible. The badge of the page counts pending approvals.

**El día** is one line with what already happened today and the routines that come next. **Rutinas** turns each one on or off with a switch and says when it runs, such as **Todos los días a las 20:00**. **Ver en el chat** opens the chat that holds the summary of a routine. Below are the open checklists, the findings, the pinned panels, the watched sites and the totals of the week. Mark one finding or all as read, and optionally enable device alerts for the current session. If the platform lacks the Notification API, the in-app feed remains available.

**Hora del té** holds the notices back until you turn it off. This device remembers it. It does not pause routines or approvals.

A table is drawn for what it holds. From the headings and values, `shapeTable` finds who, title, date, amount, level and next step, and every other column keeps its name. Rows with sentences, such as mail or tasks, are always a list, grouped by priority if there is one. Short data is a grid from 620px and a list below. Tables of two columns stay a grid. The heading of a panel shows its bot and when it was updated, with a button to refresh. **Añadir bloque**, **Cambiar** and **Borrar** are at the end.

In a panel, place metrics or action buttons together to group them. Pair adjacent charts or an action queue and a checklist on wide screens. Focus or hover over a chart to read its values. Run a single action with the play button or select several and press **Enviar**. Requests for approval still require a separate decision.

Tap a checkbox in **Hoy** to update the page directly. Select a pinned title or a page card in the chat to open its panel. Only a completed page creation result with matching action metadata can produce a card. The preview without a Mac keeps edits and pins in memory until the app reloads.

## Motion

The chat records the messages, cards and approvals present when a session opens. Only later arrivals get `data-enter="new"`. A reply that already streamed does not animate again, and an updated plan keeps its card and draws only the newly completed steps. The rest of the motion is in [Interface](interface.md#motion).

## Files and approvals

- Open a generated file card in the chat to read its saved text preview. Use **Paneles → Archivos** to browse downloads across sessions, preview the first 600 characters, refresh the list or confirm a deletion. The gallery reads text on demand. For PDFs it extracts only the text lines produced by the daemon’s PDF writer. It never embeds a PDF or executes file content.
- A generated file download uses the bearer header, omits cookies, rejects redirects and sends no referrer. The client revokes its temporary blob URL after the browser starts the download. Deletion removes the download. The saved text preview stays in the chat transcript.

- Touch the composer and use **Foto** or **Archivo** to attach images, PDFs, plain text or Markdown. Remove a file by tapping its preview. Send with or without text. Each draft holds up to four files of at most 10 MiB each and 16 MiB combined. Validation runs before base64 encoding. The [daemon](runtime-core.md) checks the bytes.
- The Shortcut card shows the decoded file limits and the 24 MiB limit for the encoded JSON request. Copy the endpoint and payload separately. Supply the paired credential in the Authorization header. Downloads use the same header and a temporary blob URL.
- Allowing a paused action opens an authenticated stream for the original turn. The first result continues the existing transcript without repeating the user message. Stop closes that stream. A denial or background approval uses the decision endpoint directly. If the daemon reports no paused turn, the client sends a standalone decision.
- The approval of a new routine shows its name, time, sources and full instructions before the technical details. If its parameters are not exactly those of a routine, the raw request opens with a warning. The result is a card, in the chat and in a call.
- When a new routine notification arrives, the client reloads the list of chats and adds the summary to the open chat. If a turn is running there, it waits for its end.
- If resuming fails or you tap **Parar** before the first event, the chat and **Hoy** refresh pending approvals immediately. If the refresh fails, the client keeps the last known list and shows the original error. An interrupted stream shows one alert.

## Verification

Run `pnpm check` and `pnpm --filter @requena-bots/client build`. At phone and desktop widths, pin a panel, open it from **Hoy** and return to the chat. Turn a routine off and on, turn **Hora del té** on, and allow an approval by holding its button. On a phone, leave a draft with a file, go back to **Equipo** and return to it. In **Conexión con el Mac**, check both file limits.
