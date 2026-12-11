# Space Audit Log

A per-space, append-only record of moderation and configuration actions,
read in Space Settings > Audit Log by members who hold `VIEW_AUDIT_LOG`.

Source files:
- `packages/shared/src/auditLog.ts`: the action names (`SPACE_AUDIT_ACTIONS`, `SpaceAuditAction`), target kinds, `SpaceAuditDetails`, the wire types `SpaceAuditEntry` and `SpaceAuditLogResponse`, the page sizes and the retention limits.
- `packages/server/src/utils/auditLog.ts`: `recordAudit`, `pruneAuditLog`, the label helpers, `recordMessageDeleteAudit`, the row-to-wire projection.
- `packages/server/src/routes/auditLog.ts`: `GET /api/spaces/:id/audit-log`.
- `packages/web/src/components/modals/spaceSettingsPanels/AuditLogPanel.tsx`: the panel.

## Model

One row in `space_audit_log` per action (database.md). An entry names:

- `actor_id`: the row on this instance of whoever made the request (`request.userId`). For a federated person that is their replicated user row on the space's instance, never a remote or home id. The foreign key is `ON DELETE SET NULL`, so an entry outlives its actor's account and the API answers `actor: null` for it.
- `action`: one of `SPACE_AUDIT_ACTIONS`.
- `target_type` / `target_id`: what the action was done to (`user`, `role`, `channel`, `category`, `message`, `space`, `invite`). `ban` is reserved in the type list; bans name the banned `user`.
- `target_label`: the target's name when the action happened (display name or username, role name, channel or category name, the invite code), so an entry still reads after the target is renamed or deleted.
- `details`: a small JSON object, only the fields the action uses (below).

Entries are written after the mutation succeeded, never inside it.
`recordAudit` catches and logs (`console.warn`) any failure of its own, so
the log can never turn a successful moderation action into an error. A
write that changed nothing (an idempotent role grant that already existed, an
unpin of a message that was not pinned, an update whose values equal the
stored ones) records nothing.

## Actions

| Action | Route | Target | Details |
|--------|-------|--------|---------|
| `member_kick` | `DELETE /spaces/:id/members/:uid`, only when `uid` is not the caller | user | |
| `member_ban` | `POST /spaces/:id/bans` | user | `reason` when one was given |
| `member_unban` | `DELETE /spaces/:id/bans/:uid` | user | |
| `member_update` | `PATCH /spaces/:id/members/:uid`, a nickname set by someone else | user | `changes: ['nickname']` |
| `member_role_add` | `POST /spaces/:id/members/:uid/roles`, and each role a `PATCH /spaces/:id/members/:uid` with `roleIds` adds | user | `roleId`, `roleName` |
| `member_role_remove` | `DELETE /spaces/:id/members/:uid/roles/:roleId`, and each role a `roleIds` PATCH removes | user | `roleId`, `roleName` |
| `member_timeout` | `PATCH /spaces/:id/members/:userId` with `timedOutUntil` (a timeout started or removed; one running out on its own is not logged) | user | `timedOutUntil` (epoch ms, or null when removed) |
| `role_create` | `POST /spaces/:id/roles` | role | |
| `role_update` | `PATCH /spaces/:id/roles/:roleId` changing name, color or permissions | role | `changes` (subset of `name`, `color`, `permissions`) |
| `role_reorder` | `PATCH /spaces/:id/roles/:roleId` that moves the role (`position`, `above`, `below`) | role | |
| `role_delete` | `DELETE /spaces/:id/roles/:roleId` | role | |
| `channel_create` | `POST /spaces/:id/channels` | channel | `channelType` |
| `channel_update` | `PATCH /channels/:id` | channel | `changes` (subset of `name`, `topic`, `position`, `categoryId`, `voiceBitrateKbps`, `slowmodeSeconds`) |
| `channel_delete` | `DELETE /channels/:id` | channel | |
| `channel_overrides_update` | `PUT`/`DELETE /channels/:id/overrides...` and `PUT`/`DELETE /categories/:id/overrides...` | channel or category | `overrideTargetType` (`role`/`member`), `overrideTargetId`, `overrideTargetLabel`, `removed: true` on a delete |
| `category_create` | `POST /spaces/:id/categories` | category | |
| `category_update` | `PATCH /categories/:id` | category | `changes` (subset of `name`, `position`) |
| `category_delete` | `DELETE /categories/:id` | category | |
| `space_update` | `PATCH /spaces/:id` | space | `changes` (subset of `name`, `icon`, `banner`, `avatarColor`, `visibility`, `description`, `directoryListed`, `ownerTitle`) |
| `space_ownership_transfer` | `PATCH /spaces/:id/transfer-ownership` | user (the new owner) | |
| `message_delete` | `DELETE /messages/:id` and the WebSocket `message_delete`, only when the caller is not the author | message (label: the author) | `channelId`, `channelName` |
| `message_pin` | `PUT /channels/:channelId/pins/:messageId` | message (label: the author) | `channelId`, `channelName` |
| `message_unpin` | `DELETE /channels/:channelId/pins/:messageId` | message (label: the author) | `channelId`, `channelName` |
| `invite_create` | `POST /spaces/:id/invites`, and `POST /spaces/:id/invite` when it creates a new default link | invite | |
| `invite_revoke` | `DELETE /spaces/:id/invites/:code` | invite | |

### Not logged

- A member leaving on their own, and an author deleting their own message.
- A member changing their own nickname.
- The batch `PATCH /spaces/:id/channel-layout` (drag-and-drop reorder of channels and categories): it is a layout change spread over many rows, not a moderation action.
- Voice moderation (server mute, deafen, move, disconnect) runs over the WebSocket and is not logged yet.
- Join requests, joins by invite, soundboard and sticker changes, message edits, and space deletion (the log is deleted with the space).

## Retention

Each space keeps its newest `AUDIT_LOG_MAX_ENTRIES_PER_SPACE` (10,000)
entries, and none older than `AUDIT_LOG_RETENTION_DAYS` (180 days). Pruning
is opportunistic: every `AUDIT_PRUNE_EVERY` (50th) write, process-wide,
`pruneAuditLog` deletes the space's rows older than the age cut-off or at or
below the id at offset 10,000 of the newest-first order. Both conditions ride
the `(space_id, id)` index. Between prunes a space can briefly exceed the cap
by up to 49 rows, and a space that stops getting new entries keeps its old
ones until its next write; the read path does not filter by age. The rows
cascade away with their space.

## Permission

`VIEW_AUDIT_LOG` (bit 31, permissions.md) is not part of the `@everyone`
defaults. The owner and `ADMINISTRATOR` holders have it through the usual
resolution. It is a space-level bit: channel and category override editors do
not list it. The role editors (`PERMISSION_GROUPS` in
`web/src/utils/permissionGroups.ts`) show it in the General group.

## API

```
GET /api/spaces/:id/audit-log?before=<entryId>&limit=<1..100>&action=<SpaceAuditAction>&actorId=<userId>
  → { entries: SpaceAuditEntry[], hasMore: boolean }   [member, VIEW_AUDIT_LOG]
```

Newest first, keyset paging on the entry id (snowflakes sort by time):
`before` returns the entries with a smaller id. `limit` defaults to 50.
`hasMore` is true when another page exists. `action` and `actorId` filter.
Each entry carries `actor` as the sanitized public user (`sanitizeUser(row,
false)`) or `null`, the stored target fields, `details` parsed from JSON
(`null` when absent or malformed), and `createdAt` in ms.

Refusals: an unknown space or a caller who is not a member is
`404 space_not_found`; a member without the bit is `403 missing_permission`
with `details.permission` = `VIEW_AUDIT_LOG`; a `limit` outside 1..100 or not
an integer, an unknown `action`, or an empty `before`/`actorId` is
`400 validation_failed`.

## Client

The Audit Log tab is in Space Settings' Management group, after Bans, shown
only when the viewer's space permissions carry `VIEW_AUDIT_LOG`; a deep link
to it (`openModal('spaceSettings', { tab: 'auditLog' })`) falls back to the
overview for anyone else. The panel asks the space's own instance through
`getApiForOrigin(space._instanceOrigin)` (client-federation.md), never the
home instance. Each entry is the actor's avatar, one localized sentence per
action (`spaces:auditLog.sentences.*`), a second line with the changed fields
(`spaces:auditLog.fields.*`, joined by `formatList`) or the ban reason, and
the relative time (`formatRelativeTime`) with the absolute time
(`formatDateTime`) in the `title`. A `.ui-select` filters by action and
refetches from the first page; "Load more" asks for the page before the
oldest entry shown. A change in the filter wins over a page still loading.

## Federation

The log lives on the instance that hosts the space, the same instance that
holds its members, roles, channels and messages, and every logged route runs
there. Nothing is relayed to other instances and no S2S event exists for it.
A federated moderator acting on a remote space acts through that space's
instance, which records their replicated user row as the actor; a federated
viewer reads the log from that instance with the same origin-aware client.
