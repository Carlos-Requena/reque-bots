# Interface: Requena en movimiento

The look, the motion and the navigation of the client. The interface is in Spanish. Code, tests and maps stay in English.

## Entry Points

- **Tokens and pieces**: `apps/client/src/style.css` (colors, type, radii, buttons, forms, sheets, sidebar), `apps/client/src/look/look.css` (list, tabs, stack, island, switches, dolls), `apps/client/src/chat.css` (chat, composer, results, approvals), `apps/client/src/directo.css` (call)
- **Motion**: `apps/client/src/look/motion.ts` (spring, drag, vibration), `apps/client/src/look/viewport.ts` (space left by the keyboard)
- **Characters**: `apps/client/src/look/cast.tsx` (color of each bot and the drawn dolls), `apps/client/src/look/Face.tsx` (round live portrait), `apps/client/src/look/Stand.tsx` (character standing in its room), `apps/client/src/look/Sparks.tsx`, `apps/client/src/look/Thinking.tsx` (doll that walks while the bot thinks, or carries the last letter), `apps/client/src/look/Siesta.tsx` (empty states)
- **Shared controls**: `apps/client/src/look/controls.tsx` (`HoldButton`, `SplitButton`, `Switch`, `Stamp`), `apps/client/src/look/TabBar.tsx`, `apps/client/src/look/Leaves.tsx`, `apps/client/src/look/Stack.tsx`, `apps/client/src/look/Island.tsx`
- **Home and menus**: `apps/client/src/Home.tsx` (**Equipo**), `apps/client/src/Menu.tsx` (**Ajustes** and the names of all panels), `apps/client/src/Fan.tsx` (bots under the chat title)
- **Chat pieces**: `apps/client/src/Composer.tsx`, `apps/client/src/Permission.tsx` (approval card), `apps/client/src/starters.ts` (first questions)
- **Results by kind of data**: `apps/client/src/resultShapes.ts` (picks the drawing), `apps/client/src/ResultArt.tsx` (draws it), `apps/client/src/MailPile.tsx` (mail one by one)
- **Day**: `apps/client/src/Day.tsx` (day line and routine switches), `apps/client/src/useTea.ts` (**Hora del té**)
- **Approvals**: `apps/client/src/ApprovalEditor.tsx` (rewrite a request before allowing it), `apps/client/src/DailyCards.tsx` (links, memory, watches and pages read)
- **Routines**: `apps/client/src/RoutineCard.tsx` (approval of a new routine, its result and what it reads)
- **Notices**: `apps/client/src/useNotices.tsx`, `apps/client/src/useUnseen.ts` (chats with something new on this device)
- **Words**: `apps/client/src/labels.ts`, `apps/client/src/auditWords.ts`, `apps/client/src/steps.ts` and `apps/client/src/look/when.ts` turn daemon texts, statuses and dates into Spanish
- **Screen size and saved folds**: `apps/client/src/useScreen.ts`
- **Tests**: `apps/client/src/look/look.test.tsx`, `apps/client/src/handoff.test.tsx`, `apps/client/src/workspace.test.tsx`, `apps/client/src/routines.test.tsx`, `apps/client/src/approvals.test.tsx`

## Look

- Every color comes from a token. A bot sets `--tint` (buttons, white text on it reaches 4.5:1) and `--glow` (dark surfaces). `legibleTint` darkens the robe color of a new bot until it passes. Azusa, Mio and Mihari have fixed colors, and rooms are blue.
- Titles use Zen Maru Gothic, bundled with the app. Text uses the system font. `apps/client/src/main.tsx` loads the fonts and the four style sheets, in that order.
- Seven dolls (Azusa, Mio, Mihari, Mahiro, Megumin, Ralsei and a sprout for any other bot) are SVG drawings with six moods. Use them for small sizes, waiting and empty states. Use `Face` or `Stand` when the video fits.
- `Face` plays the short crops `face-idle.mp4`, `face-think.mp4`, `face-talk.mp4` and `face-happy.mp4` of `apps/client/public/avatars/<character>/` over `face.jpg`. `room.jpg` is the blurred room behind a standing character. They are crops of the owner’s clips. The [original clips](ralsei-3d-and-animated-bots.md) are never edited.

## Motion

- `apps/client/src/look/motion.ts` holds one spring (stiffness 330, damping 25). `main.tsx` samples it into `--spring` and `--spring-ms`, so CSS and JavaScript move alike.
- `usePan` locks a drag to one axis and swallows the click that follows. It drives the back swipe, the pages, the tab pill, the curtain, the island, the mail pile and the call. Put `data-own-drag` on an element that must keep its own horizontal drag.
- With reduced motion, `animate` does nothing, `Spring` jumps to its target and CSS motion is off. Every screen must work without it.

## Navigation

- **Phone (up to 760px).** `Stack` holds two screens. **Equipo**, **Hoy** and **Paneles** are pages side by side, moved by a swipe or by the pill at the bottom. Tap a bot to open its chat: the face flies from the row to the header. Swipe the chat to the right to go back. The gesture can change its mind before the finger lifts.
- **Tablet and Mac (from 761px).** The same three pages live in the sidebar, beside the chat. ⌘B or Ctrl+B hides it, and opening a panel or an approval from the chat brings it back. Drag its edge to resize it. From 1080px the character stands in the chat. Below that width it stays in the header.
- Tap the name in the header to fan out the other bots and rooms, plus **Aspecto**, **Memoria** and **Contexto**. On a phone, pull the header down to lower the curtain and see the character. Tap the character to pet it.
- **Ajustes** (gear in **Equipo**) lists every panel in four groups: **Tu equipo**, **Conexiones**, **Control** and **Este dispositivo**. `PANELS` in `Menu.tsx` is the only list of panel names. Each panel opens as a sheet with a way back.

## Controls

- **Allow an approval**: hold the button for 0.65 s. A short press does nothing. Enter or Space held works too, and a screen reader activates it with one action. **Permitir siempre** asks again in the same place. **Cambiar antes** turns the request into a form, for app calls and new routines, and holding the button then allows exactly what is written.
- **Delete and other delicate actions**: the button splits into **No** and the action. Focus goes to **No**.
- **Heart**: double-tap a bubble or use its button. It lasts until the app closes and is not sent. Drafts and attached files last as long, one per bot or room.
- **Notices**: the island shows one at a time and counts the rest. Errors stay until you close them. Replies and new approvals leave after 6.5 s and do not appear for the chat you are looking at. During **Hora del té** only errors appear. Approvals still wait in **Hoy**.

## Results

`shapeOf` reads the stored result and picks one drawing. It never invents a value: a price such as `1.549` without a currency sign, an event without an end or an unreadable date falls back to the list.

| Data | Drawing |
| :--- | :--- |
| Unread mail, two or more | Pile to archive, answer or leave one by one. One message asks the bot for everything you chose |
| Events of one day, up to 8 | Day board that marks clashes. Moving one asks the bot to do it |
| One priced item with two airport codes | Ticket |
| Two to four items priced in one currency | Comparison |
| One priced item | Big number |
| Three or more rows with the same numeric field | Number with its curve |
| A finished call that may change something, in a known app | Its items, with **Hecho** |
| Anything else | List of rows |

Every drawing keeps **Detalles técnicos** with the original output. Picking something writes a chat message. It never calls the app directly, so the [approval rules](governance-approvals-and-audit.md) still apply. `quoted` and `idNote` keep the text of an app inside its quotes in that message.

## Verification

Run `pnpm check` and `pnpm --filter @requena-bots/client build`. Look at **Equipo**, a chat, **Hoy**, **Paneles**, **Ajustes** and a call at 390×844, 375×620 and 1280×820, in both themes and with reduced motion. On a real iPhone, check the back swipe, the curtain, the keyboard and the safe areas.
