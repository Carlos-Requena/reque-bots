# Grok Bot 1.0 avatars and 3D Studio

## Entry Points
- **2D avatars**: `apps/client/src/Avatar.tsx`, `apps/client/src/scene/portrait.ts`
- **3D stage and Studio**: `apps/client/src/Stage.tsx`, `apps/client/src/Studio.tsx`, `apps/client/src/scene/stage.ts`, `apps/client/src/scene/motion.ts`
- **Procedural characters**: `apps/client/src/scene/character.ts`, `apps/client/src/scene/clay.ts`, `apps/client/src/scene/hair.ts`, `apps/client/src/scene/outfit.ts`, `apps/client/src/scene/props.ts`, `apps/client/src/scene/shapes.ts`
- **Original Ralsei and local GLB files**: `apps/client/src/scene/model.ts`, `apps/client/src/scene/glbModel.ts`
- **GLB companions (Azusa, Mihari, Mahiro)**: `apps/client/src/scene/companion/companion.ts`, `apps/client/src/scene/companion/animator.ts`, `apps/client/src/scene/companion/retarget.ts`, `apps/client/src/scene/companion/toon.ts`
- **2D face on 3D heads**: `apps/client/src/scene/companion/faceRig.ts`, `apps/client/src/scene/companion/faceSurface.ts`, `apps/client/src/scene/companion/faceErase.ts`, `apps/client/src/scene/companion/faceDraw.ts`, `apps/client/src/scene/companion/faceStyles.ts`, `apps/client/src/scene/companion/faceExpression.ts`, `apps/client/src/scene/companion/lipSync.ts`
- **Appearance and saved choices**: `packages/shared/src/ralsei.ts`, `apps/client/src/preferences.ts`

## Choose a companion

1. Open the desktop companion dock or tap the bot name in chat on iPhone. **New Bot** has the same selectors. Use the sidebar or Settings to switch between Light, Dark and System.
2. Choose **Ralsei**, **Megumin**, **Azusa**, **Mio**, **Mihari** or **Mahiro**. Ralsei, Megumin and Mio are articulated procedural Three.js models. Azusa, Mihari and Mahiro are rigged GLB companions (see below). The old Ralsei 3D selection opens Ralsei automatically.
3. Open **Customize** to pick a variant, toggle an accessory and adjust six colors. **Restore preset** resets the selected character. **Save changes** saves that palette. Switching models keeps unsaved edits while Studio stays open.

   | Character | Variants | Accessory |
   | --- | --- | --- |
   | Ralsei | Light / Shadow | Wizard hat |
   | Megumin | Dusk / Ember | Mage hat |
   | Azusa | School / Encore | Guitar |
   | Mio | School / Jazz | Bass |
   | Mihari | Lab / Casual | Tablet |
   | Mahiro | Home / Lazy day | Ahoge |

   This device remembers the selected model, 2D avatar and separate character palettes for each bot. Ralsei continues to use the bot profile appearance, while all six character 2D portraits (Ralsei, Megumin, Azusa, Mio, Mihari and Mahiro) dynamically mirror their character's customized colors, variant and accessory toggle across Studio, sidebar, chat and groups. Switching between the six built-in 3D characters automatically aligns the 2D character portrait while preserving custom abstract Grok Bot shapes. A new character starts with its own colors.
4. Use **Load local .glb…** for a temporary replacement up to 40 MB. Choose a binary glTF 2.0 file with embedded resources. Files stay on the device. Changing models or closing Studio releases the local preview. New bots keep their selected built-in model.
5. Pick one of 15 animated 2D avatars. Ralsei, Megumin, Azusa, Mio, Mihari and Mahiro join the nine Grok Bot shapes. Every avatar reacts to idle, thinking, working, happy, waiting for approval and error.

## GLB companions with a 2D face

Azusa, Mihari and Mahiro load from `apps/client/public/models` (Meshy exports with a 52/40-bone Mixamo rig, textures re-encoded to JPEG, about 3.3 MB each). `moves.glb` holds the shared `idle`, `wave` and `happy` clips on the Meshy SmartRig skeleton.

1. **Animation.** Each model keeps its own clips (`Running`, `Walking`, and `Duda_rascar` or `Wave_One_Hand` when present) and receives the shared clips through world-space retargeting with rest-direction alignment. `MOOD_PLANS` maps idle (loop with random fidgets every 9–18 s), thinking (`Duda_rascar`), waiting for approval (wave on entry and every 6–10 s), happy, working, error and talking to clips with cross-fades. `animator.play(name)` plays any clip for call mode or movement. The neck and head turn toward the pointer anywhere in the window.
2. **Shading.** `applyAnimeToon` replaces standard materials with cel shading and a back-face ink outline. The face sheet is excluded.
3. **Face.** No morph targets. `createFaceRig` bakes the rest pose, measures the head, and casts a `THREE.Raycaster` from the front toward the head centre. The skin is the last outward-facing hit, so fringe strands in front of the face are skipped. A 24×24 `PlaneGeometry` is conformed (or curved with `curvature`) about 0.55% of head height in front of the skin and parented to the head bone. Front-of-face skin weights move onto the head bone so cheeks cannot cut through the sheet during neck-heavy clips. Paint baked by Meshy is erased only inside the feature zones, using a skin colour sampled on the lower cheeks and chin.
4. **Layers.** One 512×512 `CanvasTexture` on an unlit `MeshBasicMaterial` (`transparent`, `depthWrite: false`, `polygonOffset`) draws blush, eyes, brows and mouth. It uploads only when the quantised expression changes. Eyes are vector designs measured from the reference portraits (bands, pupil pill, highlights fixed to screen space), blink every 2.5–5.5 s (15% double), and follow the pointer with small saccades. Brows lerp height and tilt. The mouth blends `closed`, `small`, `open` and `o`, or follows `createTextLipSync` (streamed text) or `createAudioLipSync` (Web Audio `AnalyserNode`).
5. **Calibration.** `COMPANIONS` sets `offsetY`, `scale`, `offsetZ`, `curvature` and `eraseMargin` per character. In Studio, **Customize → Face** adjusts eye size, distance and height, brow size and height, and mouth size and height for each bot and model. **Save changes** stores them on this device. **Preview lip sync** plays one silent sample line through text lip sync, replacing any earlier preview.

If a companion or the shared `idle` clip fails to load, the stage shows its 2D avatar instead. Procedural models remain only for Ralsei, Megumin and Mio.

**Call** in the chat header opens the [voice call](voice-and-calls.md) with the saved model, palette and face tuning. The Studio pauses while the call stage follows the call mood and playback analyser. GLB companions appear in close-up.

Drag or use the arrow keys to rotate. Double-click or press Home to reset. Use **Customize → Model, context & activity → Preview mood** while idle. The stage respects reduced motion and rebuilds after WebGL context restoration.

## Verification

Run `pnpm check`, `pnpm --filter @requena-bots/client build` and `pnpm check:tauri`. `apps/client/src/scene/companion/rig.test.ts` covers sheet placement behind a fringe, upload-on-change, retargeting across rigs and the mood director. Check each GLB companion in every mood from the front and at three-quarter view, confirm no baked eyes or mouth show around the face, move the pointer across the window, and use **Preview lip sync**. With reduced motion, each mood shows one still pose and previews stay silent. Check the protected source with `shasum -a 256 apps/client/src/scene/model.ts`. The original Ralsei SHA-256 must remain `d609edcdbce3881570a992db724b5987ab45d360095e7b10c0d6160ebcf9be25`. Check the six built-ins and temporary local file replacement in both themes. Save an edited palette, switch characters, then reload and verify that the saved colors belong only to the edited character. Inspect front, profile and back views, try each mood and verify that reduced motion leaves a still pose. Open Settings with a pointer, then press Tab to check keyboard focus on Close.

Tauri builds package the daemon separately from the web client. macOS requires Node 22+ with built-in SQLite support. The desktop app stores a private `0600` bearer token in its app data directory, shares `~/.requena-bots/requena.sqlite` with the CLI daemon, adds standard macOS tool directories (`/opt/homebrew/bin`, `/usr/local/bin`, `~/.local/bin`, `~/.orbstack/bin`) to the daemon `PATH`, and stops only the daemon it starts (with `stdin` EOF shutdown on parent crash). If port 4781 is occupied by another listener, the desktop app binds an ephemeral loopback port rather than sending its token to an unknown listener. Remembering a token stores it in plain text on this device. Native CSV export relies on `.on_download(|_, _| true)`.
