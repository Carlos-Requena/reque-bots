# Literal Grok Bot 1.0 UI (Light & Dark), 9+1 Animated 2D Bots & 3D Ralsei-Bot

## Sub-features

- Faithful Grok Bot 1.0 desktop and iPhone responsive layout with first-class Light, Dark, and System themes.
- 10 live animated 2D avatars: Animated 2D Ralsei-Bot + 9 exact cloned Grok Bot shapes/animations from `2026-12-16 11-42-20.mp4`.
- Default-open desktop 3D Companion dock (and 1-tap mobile 3D Bot sheet) rendering the user-approved procedural Three.js Ralsei-Bot (`apps/client/src/scene/model.ts` — fur-only ears, pink-free hands) with 6 animated moods, Light/Shadow fur, toggleable green wizard hat, and WebGL context-loss recovery.

## How to get to it (user POV)

1. Launch `pnpm dev:client` (or Tauri macOS desktop shell).
2. Toggle Light/Dark/System in the sidebar top bar.
3. Rotate the 3D Ralsei-Bot in the right dock or click `3D Studio` / `+ New Bot` to customize fur, hat, 6 colors, mood, and animated 2D bot variant.

## Driving it with requena-ctl

- Verify clean bundle & Rust Tauri v2 compile: `pnpm --filter @requena-bots/client build && pnpm check:tauri`.
- Verify all 10 animated 2D avatars and WebGL/rig invariants: `pnpm test apps/client/src/Avatar.test.tsx apps/client/src/preview.test.ts apps/client/src/workspace.test.tsx`.

## Gotchas

- `apps/client/src/scene/model.ts` is user-approved geometry; never alter ears or hands unless explicitly requested by the owner.
- Native macOS Tauri CSV export relies on `WebviewWindowBuilder::from_config(...).on_download(|_, _| true)` in `apps/client/src-tauri/src/lib.rs`.
