# Grok Bot 1.0 avatars and 3D Studio

## Choose a companion

1. Open the desktop companion dock or tap **3D Bot** in chat on iPhone. **New Bot** has the same selectors. Use the sidebar or Settings to switch between Light, Dark and System.
2. Select **Ralsei Classic 3D** for the approved procedural model. Under **Customize**, choose Light or Shadow fur, toggle the wizard hat and set six colors. The original `apps/client/src/scene/model.ts` remains untouched. Its SHA-256 is `d609edcdbce3881570a992db724b5987ab45d360095e7b10c0d6160ebcf9be25`.
3. Choose a bundled GLB for Ralsei 3D, Megumin, Azusa, Mio or Mihari. These five models have fixed materials. Each bot remembers its built-in model and 2D avatar on this device.
4. Use **Load local .glb…** for a temporary replacement up to 40 MB. Choose a binary glTF 2.0 file with embedded resources. Files stay on the device. Changing models or closing Studio releases the local preview. New bots keep their selected built-in model.
5. Pick one of 14 animated 2D avatars. Ralsei, Megumin, Azusa, Mio and Mihari join the nine Grok Bot shapes. Every avatar reacts to idle, thinking, working, happy, waiting for approval and error.

Drag or use the arrow keys to rotate. Double-click or press Home to reset. Use **Customize → Model, context & activity → Preview mood** while idle. The stage respects reduced motion and rebuilds after WebGL context restoration.

## Verification

Run `pnpm check`, `pnpm --filter @requena-bots/client build` and `pnpm check:tauri`. Check the protected source with `shasum -a 256 apps/client/src/scene/model.ts`. Verify the five packaged models and local file replacement in both themes. Open Settings with a pointer, then press Tab to check keyboard focus on Close.

Tauri builds package the daemon separately from the web client. macOS requires Node 22+ with built-in SQLite support. The desktop app stores a private `0600` bearer token in its app data directory, shares `~/.requena-bots/requena.sqlite` with the CLI daemon, adds standard macOS tool directories (`/opt/homebrew/bin`, `/usr/local/bin`, `~/.local/bin`, `~/.orbstack/bin`) to the daemon `PATH`, and stops only the daemon it starts (with `stdin` EOF shutdown on parent crash). If port 4781 is occupied by another listener, the desktop app binds an ephemeral loopback port rather than sending its token to an unknown listener. Remembering a token stores it in plain text on this device. Native CSV export relies on `.on_download(|_, _| true)`.

## Owner-requested backlog

Improve all five v1.0 GLBs in a `v1.1` macro-QA and surgical retouch pass (plus in-app 3D Studio close-up inspection/retouch tools):
- **Ralsei (`ralsei.glb`)**: hallucinated tail removed and emerald robe back rebuilt for v1.0; clean remaining white bleed on pink horns in `v1.1`.
- **Mihari (`mihari.glb`)**: fix pink head ribbon color consistency on the back and remove skin texture bleeding onto the center forehead hair strand.
- **Mio (`mio.glb`)**: fix wide eye spacing and remove skin color mixed into the forehead bangs.
- **Azusa (`azusa.glb`)**: refine odd/warped eyes.
- **Megumin (`megumin.glb`)**: rebuild malformed legs and fingers.
Keep **Ralsei Classic 3D** (`apps/client/src/scene/model.ts`) unchanged.
