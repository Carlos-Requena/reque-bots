# External channels · v1.2-C

Status: paused

**Paused at the owner's request.** The third milestone covers Discord, WhatsApp and Gmail. The [v1.2-B MCP catalog](sandboxes-mcp-vault-and-hooks.md#mcp-integrations-in-v12-b) already supports a Gmail tool server. Receiving messages, routing conversations and approving replies are separate work.

## Local draft

Antigravity stopped while writing daemon tests. The draft includes shared contracts, SQLite migration 8 → 9, channel services, daemon routes, adapters, tests and dependencies. Its 13 modified and 10 new files were saved against `10c353b` and checked byte for byte. The draft has no passing verification or independent sign-off. The v1.2-B results cover only the code on main.

The stash is also pinned locally at `refs/requena/paused/v1.2-C` (`0ac9c854fabb644b55a7e55a9a6be3efdaed992e`). This reference stays on the original machine. After the owner authorizes resumption, start from a clean checkout and keep the saved copy until the work is accepted.

```sh
git stash show --include-untracked --stat refs/requena/paused/v1.2-C
git stash apply refs/requena/paused/v1.2-C
pnpm install --frozen-lockfile --ignore-scripts
pnpm check
```

## Checks before enabling a channel

- Review the draft defaults for `enabled` and `allowRemoteApprovals`. Both currently default to true. Check automatic startup before connecting any account.
- Test migration and restart on disposable SQLite databases. Use fake transports and credentials. Check that unauthenticated requests, unknown senders, unlisted groups and duplicate messages cannot trigger work.
- Verify that only the owner can approve a specific pending action in the correct conversation. Test expiry, replay, cross-thread attempts and `ask_first` precedence. Remote decisions must be limited to `allow_once` and `deny`.
- Check Discord button identity, WhatsApp opt-in and protection of QR and session data. Keep Gmail in draft mode by default and verify that changing a draft invalidates its send approval.
- Confirm that credentials stay out of responses, logs, prompts and sandbox inputs. Run the full project checks and obtain independent review from a provider other than the author before marking the milestone complete.
