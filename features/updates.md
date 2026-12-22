# App Updates

The app finds new versions in the public GitHub Releases of `Carlos-Requena/reque-bots`. **Ajustes → Actualizaciones** shows the installed version, the newer version, and its notes.

| Where | How it checks | What the user gets |
| :--- | :--- | :--- |
| macOS, signing key set | Native updater reads `latest.json` | **Download & restart** |
| macOS, no signing key yet | GitHub API | **Open release** |
| iOS | GitHub API | **Open release** and **Download .ipa**, if the release has one |
| Browser | GitHub API | **Open release** |

## Entry Points

- **Contract**: `packages/shared/src/updates.ts` (version order, URL allowlist, `latest.json`, GitHub API release, update states)
- **Client**: `apps/client/src/updates.ts` (check, install, open), `apps/client/src/UpdatesCard.tsx` (card in **Ajustes** and offer for the island)
- **Tauri**: `apps/client/src-tauri/src/updater.rs`
- **Release**: `scripts/release-manifest.mjs`, `apps/client/src-tauri/tauri.release.conf.json`, and the workflow `.github/workflows/release.yml`

## Invariants

- The app never downloads code into its WebView. Only the native macOS updater installs code, and only after it verifies the Ed25519 signature against `plugins.updater.pubkey` in `apps/client/src-tauri/tauri.conf.json`.
- An empty `pubkey` turns the native updater off. It never turns verification off.
- `requireSignedVersion` is on: the signature also covers the version, so an edited `latest.json` cannot pass off an old release as a new one.
- `install_desktop_update` receives the version that the user saw and refuses any other.
- Release pages and the app's download links must be under `https://github.com/Carlos-Requena/reque-bots/releases/`. The manifest also accepts `objects.githubusercontent.com` and `release-assets.githubusercontent.com`. Rust checks a URL again before it opens it or downloads from it.
- The update commands work only in the installed app's own window. The updater and process plugins get no permission in `apps/client/src-tauri/capabilities/default.json`, so the WebView cannot call them directly.
- The app checks once at startup, without credentials. That check stays silent if it fails or finds no release. GitHub sees the device's IP address.
- `ReleaseManifestSchema` ignores fields it does not know, so old apps can read newer manifests.

## One-time setup (owner)

1. Generate the key pair. Choose a password.

   ```sh
   pnpm --filter @requena-bots/client tauri signer generate -w ~/.tauri/requena-bots.key
   ```

2. Back up the private key and its password outside this Mac. If you lose either one, installed apps cannot update again and every user must install a new build by hand.
3. Add both GitHub secrets. The second command asks for the password.

   ```sh
   gh secret set TAURI_SIGNING_PRIVATE_KEY -R Carlos-Requena/reque-bots < ~/.tauri/requena-bots.key
   gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD -R Carlos-Requena/reque-bots
   ```

4. Paste the content of `~/.tauri/requena-bots.key.pub` into `plugins.updater.pubkey` in `apps/client/src-tauri/tauri.conf.json`. This key is public. Never commit the other file.
5. Publish `v1.0.1` as described below, and install its `.dmg` by hand once. Builds made before step 4 have no key and cannot update themselves.

## Publish a release

1. Set the same new version in `apps/client/src-tauri/tauri.conf.json` and `apps/client/src-tauri/Cargo.toml`. Run `pnpm check:tauri` to update `Cargo.lock`, then commit and push to `main`.
2. Tag that commit and push the tag:

   ```sh
   git tag v1.0.1
   git push reque-bots v1.0.1
   ```

The workflow stops if the tag, the two versions, or the signing setup do not match. It then builds and signs the app, verifies the archive against the committed public key, and publishes the `.dmg`, `.app.tar.gz`, `.sig`, and `latest.json`. A tag with a suffix, such as `v1.1.0-alpha.1`, becomes a prerelease, which the app does not offer.

For an unsigned `.ipa` and a SideStore/AltStore feed (`source.json`), set the repository variable `IOS_RELEASE` to `true`. The workflow adds the `.ipa`, its SHA-256 in `latest.json`, and `source.json` to the release. If that job fails, the macOS release still goes out. Add `https://github.com/Carlos-Requena/reque-bots/releases/latest/download/source.json` once in SideStore or AltStore to install and update without downloading `.ipa` files by hand.

## Gotchas

- `latest.json` cannot be read from a WebView or a browser: GitHub's download hosts send no CORS headers. That is why only the native updater reads it, and the other clients use `api.github.com`, which allows 60 requests per hour and IP address. The `mobile` section of `latest.json` is for external tools; the iOS app finds the `.ipa` among the release's files.
- The macOS build has an ad-hoc signature, not an Apple Developer ID. macOS blocks the first manual install until the user allows it in System Settings → Privacy & Security, and can ask for microphone access again after an update.
- The updater replaces the running app, so the app must be in a writable folder such as Applications, not in the opened `.dmg`.
- Releases are for Apple silicon only. An Intel Mac gets an error with a link to the release.
- An update restarts the app and its daemon, which interrupts a running turn, as quitting does.
- `updates.ts` and a file named `Updates.tsx` cannot share a folder on a case-insensitive disk. The component is in `UpdatesCard.tsx` for that reason.

## Verification

- Suites: `packages/shared/src/updates.test.ts`, `apps/client/src/updates.test.tsx`, `scripts/release-manifest.test.ts`.
- Rust: `cargo test --manifest-path apps/client/src-tauri/Cargo.toml updater`.
- Not covered by a test: an update from one published release to the next, the workflow on GitHub, and the iOS build. Check them with the first two releases.
