# Requena_Bots Feature Map

Materialized memory linking user-visible features to code entry points, verification steps, and environment gotchas.

`scripts/check-features.mjs` runs in `pnpm check`. Every module under `src` needs an owner in the `## Entry Points` section of a map, every path and link cited here must exist, and at most three decision phases may be open.

| Feature | Map |
| :--- | :--- |
| Look, motion, navigation, controls and results by kind of data | [interface.md](interface.md) |
| Today, panels, files, approvals and Shortcut setup in the client | [client-and-avatars.md](client-and-avatars.md) |
| Streaming chat, 55K–60K context compaction & manual session reset | [chat-and-compaction.md](chat-and-compaction.md) |
| Video companions, animated 2D avatars & 3D Studio | [ralsei-3d-and-animated-bots.md](ralsei-3d-and-animated-bots.md) |
| Deterministic approvals (`ask_first`), group-chat limits & immutable Audit Log | [governance-approvals-and-audit.md](governance-approvals-and-audit.md) |
| 3-level stratified memory, local subscription adapters (`codex`, `claude`, `antigravity`), HTTP endpoints & fallback | [memory-and-providers.md](memory-and-providers.md) |
| Zone-isolated sandboxes, MCP Gateway, Write-Only Vault & HMAC Inference Hooks | [sandboxes-mcp-vault-and-hooks.md](sandboxes-mcp-vault-and-hooks.md) |
| Planned Discord, WhatsApp and Gmail channels (v1.2-C, paused) | [external-channels.md](external-channels.md) |
| Multi-bot handoffs (2–6 bots), Skills, Routines (6 quotas), Proactivity & Pages | [skills-routines-proactivity-and-pages.md](skills-routines-proactivity-and-pages.md) |
| Expense ledger, goals, Revolut import and the panel that bots rearrange | [expenses.md](expenses.md) |
| One-use QR pairing, device credentials & revocation | [device-pairing.md](device-pairing.md) |
| Shared contracts, SQLite state, daemon, client and Tauri shells | [runtime-core.md](runtime-core.md) |
| App updates from GitHub Releases, signed macOS installs and the release workflow | [updates.md](updates.md) |
| Voice calls (Directo) and dictation with local whisper.cpp and VOICEVOX | [voice-and-calls.md](voice-and-calls.md) |
| poteto-mode developer workflow: vendored pstack, milestone gate and cross-provider audit | [poteto-mode.md](poteto-mode.md) |
