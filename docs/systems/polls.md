# Polls

A poll is a space channel message that carries a question, 2 to 10 options and an end time. Members vote by tapping an option. DMs have no polls.

Source files:
- `packages/shared/src/types.ts` -- `Poll`, `PollOption`, `CreatePollRequest`, `isPollClosed`, the limits (`POLL_MIN_OPTIONS`, `POLL_MAX_OPTIONS`, `POLL_MAX_QUESTION_LENGTH`, `POLL_MAX_OPTION_LENGTH`, `POLL_DURATIONS_HOURS`), the `poll_update` server event
- `packages/server/src/utils/polls.ts` -- request validation, insert, read projection (`fetchPollsForMessages`), vote replacement
- `packages/server/src/routes/polls.ts` -- voting and ending
- `packages/server/src/routes/messages.ts` -- creation (the `poll` field of the create-message body), the refusal to edit
- `packages/web/src/components/chat/PollCard.tsx` -- the poll inside its message
- `packages/web/src/components/chat/CreatePollDialog.tsx` -- the composer dialog, opened from the attach menu's "Poll" row
- `packages/web/src/stores/chatStore.ts` -- `sendPoll`, `setMessagePoll`, keeping the reader's choices across broadcasts

## Model

Three tables (database.md), migration `0055_polls`:

- `polls`: one row per poll, `message_id` UNIQUE with FK → messages CASCADE. Holds the question, `allow_multiple`, `expires_at` and `closed_at`.
- `poll_options`: the options in `position` order, FK → polls CASCADE.
- `poll_votes`: one row per (option, voter), UNIQUE on `(option_id, user_id)`, FK → polls, options and users, all CASCADE.

The cascade from the message removes the poll, its options and its votes on every deletion path (REST and WebSocket message delete, channel and space delete, the purge of a user's messages). Nothing deletes polls by hand.

**The message's text is the question.** Creating a poll stores the trimmed question as the message's `content`. Search, reply previews, notifications, bookmarks, the export and older clients therefore all see the question. Clients that know polls draw the card in place of the text, and draw no embeds for a poll message.

**Not editable.** Voters answered the question as it was, so `PATCH /api/messages/:id` and the WebSocket `message_edit` refuse a poll message with `403 poll_not_editable`. The client offers no edit for one: no hover button, no menu row, and ArrowUp skips it. Deleting a poll message works like deleting any other message.

**Ending.** A poll is over once `closed_at` is set (ended early) or `expires_at` has passed. Expiry is computed when the poll is read: `isPollClosed`, the same function on both sides. No job writes it, and the card switches to "ended" by itself when its time runs out.

## Creating

`POST /api/channels/:id/messages` with `poll: { question, options, allowMultiple?, durationHours }`. The poll goes through the ordinary message route, so everything that applies to a message applies to it: SEND_MESSAGES, the timeout, slowmode, the create rate limit, MENTION_EVERYONE for a question that mass-mentions. A `content` sent alongside is ignored in favour of the question.

`readPollRequest` refuses the poll with `400 poll_invalid` when:
- the question is empty after trimming, or longer than 300 characters;
- there are fewer than 2 or more than 10 options;
- an option is empty or longer than 100 characters;
- two options match ignoring case;
- `durationHours` is not one of 1, 4, 8, 24, 72 or 168;
- the body also carries attachments.

## Voting

`PUT /api/polls/:id/votes { optionIds }` replaces the caller's choices; an empty list takes the vote back. The rules, in order:

1. A poll whose channel the caller cannot see is `404 poll_not_found`, the same answer as an unknown id.
2. Voting needs ADD_REACTIONS in the channel, because it is a way of answering there. A timed-out member is refused with `member_timed_out`, anyone else with `missing_permission`.
3. A poll that is over is `400 poll_closed`.
4. An option of another poll, or more than one option on a single-choice poll, is `400 validation_failed`.

The answer is the poll as the caller sees it, with `myOptionIds`.

## Ending early

`POST /api/polls/:id/close` is allowed for the message's author or a holder of MANAGE_MESSAGES; anyone else gets `403 poll_close_forbidden`. A poll that is already over is `400 poll_closed`.

## On the wire

Every channel message carries `poll`: the poll, or null (absent from instances before polls).

`Poll.myOptionIds` holds the reader's own choices, which differ from one reader to the next:
- **Reads for one reader** fill it in: history, search, messages-around, the pins list, and the vote and close answers. `hydrateChannelMessages(channelId, rows, viewerId)` takes the reader.
- **Broadcasts** leave it out, because they go to many readers: `message_created`, `message_updated`, `channel_pins_update` and `poll_update`. A client keeps the choices it already holds when a poll arrives without the field (`withHeldPin` and `withPoll` in `chatStore.ts`).

`poll_update` (channel audience, VIEW_CHANNEL) is sent after every vote change and every early end. It carries `{ channelId, messageId, poll }`. After a vote it also carries `voterId` and `voterOptionIds`. `voterId` is the voter's row on the space's instance; a client compares it with its own id for that origin (`getMyUserIdForOrigin`), so the voter's other devices update their marks too. Votes are not secret: a member's choice is visible to clients in the channel through this event.

## Client

- **Starting a poll.** The composer's "+" menu shows "Poll" in space channels where the reader may send messages, including channels where they may not attach files; in that case the menu holds only that row. The dialog sends through `chatStore.sendPoll`, which uses the channel's own instance (`getApiForOrigin`). It shows no optimistic row; the message arrives through `message_created`.
- **Results.** `PollCard` hides results until the reader has voted, so early counts do not sway them. It shows results at once when the poll is over or the reader may not vote.
- **Votes.** A tap votes immediately. On a single-choice poll it replaces the reader's choice; on a multiple-choice poll it adds or removes the option. "Remove vote" takes the vote back, and "End poll" is shown to the author and to message managers.
- **Labels.** Percentages and relative times come from the shared formatters.

## Federation

A poll lives on the instance that hosts the space, like the message that carries it. Nothing about polls is relayed between instances. A member from another instance votes through their replicated row on the host, using the multi-instance client's connection to that host (client-federation.md).

## Export

The account export (auth.md §5c) lists the polls the account created (`polls`) and the choices it made (`pollVotes`).
