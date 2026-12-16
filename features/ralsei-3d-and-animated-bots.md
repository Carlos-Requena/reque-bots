# Grok Bot 1.0 avatars and 3D Studio

## Choose a companion

1. Open the desktop companion dock or tap **3D Bot** in chat on iPhone. **New Bot** has the same selectors. Use the sidebar or Settings to switch between Light, Dark and System.
2. Choose **Ralsei**, **Megumin**, **Azusa**, **Mio** or **Mihari**. Each built-in companion is an articulated Three.js model. The old Ralsei 3D selection opens Ralsei automatically.
3. Open **Customize** to pick a variant, toggle an accessory and adjust six colors. **Restore preset** resets the selected character. **Save changes** saves that palette. Switching models keeps unsaved edits while Studio stays open.

   | Character | Variants | Accessory |
   | --- | --- | --- |
   | Ralsei | Light / Shadow | Wizard hat |
   | Megumin | Dusk / Ember | Mage hat |
   | Azusa | School / Encore | Guitar |
   | Mio | School / Jazz | Bass |
   | Mihari | Lab / Casual | Tablet |

   This device remembers the selected model, 2D avatar and separate character palettes for each bot. Ralsei continues to use the bot profile appearance, while all five character 2D portraits (Ralsei, Megumin, Azusa, Mio and Mihari) dynamically mirror their character's customized colors, variant and accessory toggle across Studio, sidebar, chat and groups. Switching between the five built-in 3D characters automatically aligns the 2D character portrait while preserving custom abstract Grok Bot shapes. A new character starts with its own colors.
4. Use **Load local .glb…** for a temporary replacement up to 40 MB. Choose a binary glTF 2.0 file with embedded resources. Files stay on the device. Changing models or closing Studio releases the local preview. New bots keep their selected built-in model.
5. Pick one of 14 animated 2D avatars. Ralsei, Megumin, Azusa, Mio and Mihari join the nine Grok Bot shapes. Every avatar reacts to idle, thinking, working, happy, waiting for approval and error.

Drag or use the arrow keys to rotate. Double-click or press Home to reset. Use **Customize → Model, context & activity → Preview mood** while idle. The stage respects reduced motion and rebuilds after WebGL context restoration.

## Verification

Run `pnpm check`, `pnpm --filter @requena-bots/client build` and `pnpm check:tauri`. Check the protected source with `shasum -a 256 apps/client/src/scene/model.ts`. The original Ralsei SHA-256 must remain `d609edcdbce3881570a992db724b5987ab45d360095e7b10c0d6160ebcf9be25`. Check the five built-ins and temporary local file replacement in both themes. Save an edited palette, switch characters, then reload and verify that the saved colors belong only to the edited character. Inspect front, profile and back views, try each mood and verify that reduced motion leaves a still pose. Open Settings with a pointer, then press Tab to check keyboard focus on Close.

Tauri builds package the daemon separately from the web client. macOS requires Node 22+ with built-in SQLite support. The desktop app stores a private `0600` bearer token in its app data directory, shares `~/.requena-bots/requena.sqlite` with the CLI daemon, adds standard macOS tool directories (`/opt/homebrew/bin`, `/usr/local/bin`, `~/.local/bin`, `~/.orbstack/bin`) to the daemon `PATH`, and stops only the daemon it starts (with `stdin` EOF shutdown on parent crash). If port 4781 is occupied by another listener, the desktop app binds an ephemeral loopback port rather than sending its token to an unknown listener. Remembering a token stores it in plain text on this device. Native CSV export relies on `.on_download(|_, _| true)`.
