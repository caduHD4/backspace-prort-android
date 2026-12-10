# Pinned messages

A moderator keeps a message at the top of reach in a space text channel: a pinned message is listed from the channel header, marked in the timeline, and announced once in the channel. Pins exist for **space text channels only**.

DM pins are out of scope. A DM exists as a copy on each participant's instance, so a pin would need its own federation relay event, identity mapping and catch-up behaviour (federation.md, dm-system.md). Nothing in the schema, the routes or the client touches DM channels, and the pin controls are not shown in them.

## Model

`message_pins` (database.md): one row per pinned message, `messageId` unique, with who pinned it and when. The pin lives on the instance that hosts the space, like the messages themselves; the client talks to that origin only (`getChannelOrigin` / `getApiForOrigin`, client-federation.md). `pinnedBy` is that instance's row id for the pinner; a federated member is identified by their row there.

Deleting the message, the channel, the space or the author's account removes the pin by the foreign-key cascade; no code path deletes pins by hand, and there is no orphan state to repair. Deleting the pinner only nulls `pinnedBy`.

## Permissions

- Pin and unpin: MANAGE_MESSAGES in that channel (overrides included), plus VIEW_CHANNEL. A caller who cannot see the channel gets `404 channel_not_found`, as everywhere else.
- List: VIEW_CHANNEL and READ_MESSAGE_HISTORY, the rule of `GET /channels/:id/messages`.
- At most 50 pins per channel (`MAX_CHANNEL_PINS`); the 51st is `409 pin_limit_reached`. Pinning what is already pinned is not a new pin and never hits the limit. The count, the insert and the notice row are one transaction.
- A system row (a poke, a pin notice) cannot be pinned: `400 message_not_pinnable`.

## Wire

Routes are in api.md ("Pins"). Pin and unpin are idempotent: the second PUT or DELETE answers 200 with the current state and broadcasts nothing.

`pinnedAt` (ms, or null) is a field of every channel message the server hydrates: history, messages-around, search, edits, the pins list. Hydration reads it in one batch (`fetchPinnedAtForMessages`). A client treats an absent `pinnedAt` (an instance before pins, or an update that did not look it up) as unchanged.

`channel_pins_update` (websocket.md) goes to everyone who can view the channel after a change: `{ channelId, messageId, pinned, pinnedBy, pinnedAt }`. A pin adds `message`, the hydrated message, so a client can list it without a read, and `systemMessage`, the notice row.

### The pin notice

A new pin stores a system message in the channel, authored by the pinner, with content `{ "event": "channel_pin", "messageId": "…" }` (`channelSystemEvents.ts`). It rides in the same `channel_pins_update` event rather than a `message_created`, for the reason the poke does (websocket.md, "Channel pokes"): an older client ignores an event it does not know instead of raising an unread dot or a notification. The notice names the actor only; it does not repeat the message. Unpinning posts nothing. System rows are never unread, never searched and never replied to (database.md, `userWrittenMessages`).

## Client

- `stores/pinsStore.ts` keeps one list per channel, read lazily from the channel's origin when the list is first shown, and updated by `channel_pins_update`, `message_updated` and `message_deleted`. A change that arrives while a read is in flight makes the read run again. `ready` on an origin forgets that origin's lists, since events may have been missed while the socket was down.
- The pin mark on a message in the timeline is `message.pinnedAt`, kept by `chatStore.setMessagePinned` (held and detached pages included). An update without `pinnedAt` keeps the held value.
- Message menu and hover toolbar: "Pin message" / "Unpin message" for users with MANAGE_MESSAGES in a space channel.
- Channel header: `PinsButton` opens a `.glass` popover with `PinnedMessagesList` (author, preview, time, Jump, and Unpin for moderators; empty and error states). On a phone the header button pushes the `pins` screen (mobile-ui.md) holding the same list.
- Jump uses `jumpStore.requestJump`, as search results and bookmarks do. The mobile screen pops itself first so the chat underneath takes the request.
- A failed pin or unpin is a toast with the localized error text.
