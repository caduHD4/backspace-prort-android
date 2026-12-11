# Feature gap analysis (December 2026)

A survey of the server, web client, shared types and `docs/systems/*.md`,
comparing Backspace with Discord and other self-hosted chat apps (Matrix,
Revolt, Rocket.Chat). It records what was missing and which gaps the
`feat/gap-analysis-and-email-recovery` branch closes.

Sizes: S = a day or less, M = a few days, L = a week or more.

## Already strong (no action)

Replies, reactions, mentions (user/role/everyone), unread and mention
badges, mark-unread, typing, per-channel search, jump-to-message, bookmarks,
stickers, GIFs, embeds, uploads, voice messages, per-space/channel
notification settings, desktop notifications, roles and overrides, kick, ban,
join requests, instance invites, voice (PTT, per-user volume, RNNoise, camera,
screen share, soundboard, PiP), themes, UI scale, 5 languages, mobile layout,
federation.

## Gaps, ranked by usefulness

| # | Gap | Area | Size | Status on this branch |
|---|-----|------|------|-----------------------|
| 1 | **Self-service password recovery by email.** Today only an admin can reset a password, and a locked-out sole admin has no way back. Needs an optional email, verification, SMTP and a token flow | Accounts | L | Implemented |
| 2 | **Pinned messages** per channel | Chat | M | Implemented |
| 3 | **Quick switcher (Ctrl+K), Alt+Up/Down channel navigation, keyboard shortcuts dialog** | UX | M | Implemented |
| 4 | **Mark space as read / mark all as read** | Chat | S | Implemented |
| 5 | **Slowmode** per channel | Moderation | M | Implemented |
| 6 | **Composer drafts survive a reload** | Chat | S | Implemented |
| 7 | **Custom status that clears itself** ("clear after 1h / today") | Presence | S | Implemented |
| 8 | **Space audit log** (kicks, bans, role, channel and message moderation) | Moderation | M | Implemented |
| 9 | Session/device list with revoke (needs a sessions table and a `jti` claim) | Security | M-L | Not started |
| 10 | TOTP two-factor authentication with recovery codes | Security | L | Not started |
| 11 | Member timeouts (new permission bit, enforcement on send/react) | Moderation | M | Not started |
| 12 | User blocking and "who can DM me / send friend requests" | Privacy | M | Not started |
| 13 | Message and user reports with a moderation queue | Moderation | L | Not started |
| 14 | Space invites with expiry, max uses and multiple codes (the instance invite model already exists) | Spaces | M | Implemented |
| 15 | Incoming webhooks per channel, later a bot token API and slash commands | Integrations | M / L | Not started |
| 16 | Web push (VAPID) so the PWA notifies when closed | Platform | L | Not started |
| 17 | Threads | Chat | L | Not started |
| 18 | Custom emoji (reuse the sticker asset pipeline) | Chat | M-L | Not started |
| 19 | Polls | Chat | M | Not started |
| 20 | Accessibility settings: reduced-motion toggle, compact message density | UX | M | Implemented |
| 21 | Data export, username change | Accounts | M each | Not started |
| 22 | Announcement / forum / stage channel types | Chat | L | Not started |

## Why the rest waits

These rows were not started on this branch because they need a design
decision or infrastructure the project does not have yet, not because they
are less useful:

- **#9 Session list and #10 TOTP.** Both need a sessions table and a `jti`
  claim in the JWT, so tokens can be listed and revoked one by one. Today a
  password change revokes every token through `passwordChangedAt`. Doing
  2FA on top of all-or-nothing revocation would be a half measure, and how
  federated per-remote credentials take part is still open
  (client-federation.md §1).
- **#13 Reports queue.** Who receives a report is a policy question: the space
  moderators, the instance admin, or the reporter's home instance when the
  reported content is federated. It belongs after the audit log, which this
  branch adds, so a moderator's action on a report is recorded.
- **#15 Webhooks and bots.** A bot is a non-human user with a token. That
  touches identity, permissions and federation (how a remote instance treats
  a bot author), so it needs its own spec first.
- **#16 Web push.** It needs VAPID keys as instance configuration, a service
  worker push path and a subscriptions table, plus a decision about the
  desktop app, which has native notifications already.
- **#17 Threads and #22 forum or stage channels.** These are new
  conversation models: message list, unread state, search and federation
  relay all change. Each is a project of its own.
- **#18 Custom emoji and #19 polls.** Both are doable on the existing
  sticker pipeline and message model, and are the next candidates after
  this branch.
- **#21 Data export and username change.** A username change must be relayed
  as a profile identity change to every peer holding a replicated row, and
  `username@instance` mentions in stored messages need a rule. Export needs
  a background job and a download store.

Runners-up: registration approval mode, captcha or proof-of-work on register,
admin announcements, space welcome screen with rules, NSFW flag, message
forwarding, scheduled messages, space-wide search, accent colour choice.
