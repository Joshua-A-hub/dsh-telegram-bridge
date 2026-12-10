# Security policy

This bridge puts a remote control for your coding agent on the internet, so the
default posture is **deny**: the bot ignores every user that is not paired, the
bridge starts switched off, and every sensitive action still needs a one-shot
approval.

## Reporting a vulnerability

Open a private report through GitHub Security Advisories
(`Security` → `Report a vulnerability`) instead of a public issue. Please
include the version (`/status` shows the build) and the steps to reproduce.

Expect an answer within a week. There is no bug bounty.

## Threat model

| Risk | Mitigation |
|---|---|
| Someone finds the bot and talks to it | Per-user allowlist, bootstrapped by a six-digit pairing code that is only printed locally and cleared on success |
| The bot is used to run destructive commands | The desktop policy is unchanged; the bridge only *relays* `approval/request` decisions. It never approves anything on its own |
| A stolen phone approves a destructive action | Approvals are one-shot (`allowed-once`), the prompt shows the tool and the reason, and an unanswered prompt is delegated to the desktop instead of granted |
| The bot token leaks | The token lives in the DSH credential store (`telegram-bridge/bot-token`), never in configuration or the repository; errors print `id:…` only |
| A rogue plugin reads the state | The state file holds the allowlist, the chat bindings, and the on/off switch — not the token |
| The bridge interferes with desktop approvals | The listener is registered with `prepend` and calls `next()` whenever the bridge is off, the session is not bound, or nobody answers |

## Rotating the token

1. In Telegram, talk to `@BotFather` → `/revoke` → pick the bot.
2. Delete the stored credential: remove the `telegram-bridge/bot-token` record
   from the DSH credential store, or stop the app and edit the store.
3. Put the new token in `.token` (or `TELEGRAM_BOT_TOKEN`) and restart.

The old token stops working as soon as step 1 completes.

## What this project does not protect against

- A compromised local account: the bridge runs with your user privileges, and
  the credential store is protected by file permissions only.
- A malicious DSH plugin in the same profile: plugins share the process and can
  read the credential store.
- Prompt injection through content the agent reads: an approved action is still
  an approved action.
