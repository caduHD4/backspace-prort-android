/**
 * Durable copy of the composer's draft text, so an unsent message survives a
 * page reload or an app restart.
 *
 * What is kept, and why only that:
 *  - Draft text only. Staged files cannot be serialized (a `File` is not
 *    JSON), and a reply target needs the live message to render; neither is
 *    restorable from storage alone, so neither is kept here.
 *  - One storage key per signed-in user (`backspace_drafts:v1:<userKey>`), so
 *    two accounts on the same browser never see each other's drafts, and
 *    signing out can remove exactly one account's drafts.
 *  - Inside a user's blob, one entry per conversation keyed by origin AND
 *    channel id. Channel ids are only unique per instance (client-federation.md),
 *    so the origin is part of the key and two instances' channels cannot collide.
 *
 * Writes are debounced (typing must not hit localStorage per keystroke), the
 * store is bounded (entry count, text length, age), and every failure of the
 * storage itself (unavailable, quota, corrupted JSON) degrades to "no
 * persistence" instead of an error: a draft is a convenience, never a reason
 * to break the composer.
 *
 * Pure with respect to its environment: the backend, the clock and the timers
 * are injected, so the whole behaviour is testable without a browser.
 */

export const DRAFT_DEBOUNCE_MS = 400;
export const DRAFT_MAX_ENTRIES = 200;
export const DRAFT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const STORAGE_PREFIX = 'backspace_drafts:v1:';
const BLOB_VERSION = 1;

/** The slice of the Web Storage API the module uses. */
export interface DraftBackend {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

interface DraftEntry {
  text: string;
  at: number;
}

export interface DraftStorageOptions {
  /** The storage to use, or null when none is available. Called on each use. */
  backend: () => DraftBackend | null;
  /** Longest draft kept; longer text is cut to it. */
  maxLength: number;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  debounceMs?: number;
  maxEntries?: number;
  maxAgeMs?: number;
}

/** The storage key holding one user's drafts. */
export function draftBlobKey(userKey: string): string {
  return `${STORAGE_PREFIX}${encodeURIComponent(userKey)}`;
}

/**
 * The key of one conversation inside a user's blob. Both parts are encoded, so
 * the separator cannot occur inside either and distinct (origin, channel)
 * pairs never share a key.
 */
export function draftEntryKey(origin: string, channelId: string): string {
  return `${encodeURIComponent(origin)}|${encodeURIComponent(channelId)}`;
}

function isEmptyDraft(text: string): boolean {
  return text.trim().length === 0;
}

function parseBlob(raw: string | null): Map<string, DraftEntry> {
  const entries = new Map<string, DraftEntry>();
  if (!raw) return entries;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return entries;
  }
  if (typeof value !== 'object' || value === null) return entries;
  const blob = value as { v?: unknown; entries?: unknown };
  if (blob.v !== BLOB_VERSION || typeof blob.entries !== 'object' || blob.entries === null) return entries;
  for (const [key, entry] of Object.entries(blob.entries)) {
    if (typeof entry !== 'object' || entry === null) continue;
    const { text, at } = entry as { text?: unknown; at?: unknown };
    if (typeof text !== 'string' || typeof at !== 'number' || !Number.isFinite(at)) continue;
    entries.set(key, { text, at });
  }
  return entries;
}

function serializeBlob(entries: Map<string, DraftEntry>): string {
  return JSON.stringify({ v: BLOB_VERSION, entries: Object.fromEntries(entries) });
}

interface PendingWrite {
  userKey: string;
  entryKey: string;
  /** The text to store, or null to delete the entry. */
  text: string | null;
}

export class DraftStorage {
  private readonly backend: () => DraftBackend | null;
  private readonly maxLength: number;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;
  private readonly debounceMs: number;
  private readonly maxEntries: number;
  private readonly maxAgeMs: number;
  private readonly pending = new Map<string, PendingWrite>();
  private timer: unknown = null;

  constructor(options: DraftStorageOptions) {
    this.backend = options.backend;
    this.maxLength = options.maxLength;
    this.now = options.now ?? Date.now;
    this.setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
    this.debounceMs = options.debounceMs ?? DRAFT_DEBOUNCE_MS;
    this.maxEntries = options.maxEntries ?? DRAFT_MAX_ENTRIES;
    this.maxAgeMs = options.maxAgeMs ?? DRAFT_MAX_AGE_MS;
  }

  /**
   * The saved draft of one conversation, or null when there is none, it has
   * expired, or the storage cannot be read. A write still waiting for its
   * debounce counts as saved.
   */
  get(userKey: string, origin: string, channelId: string): string | null {
    const entryKey = draftEntryKey(origin, channelId);
    const queued = this.pending.get(pendingId(userKey, entryKey));
    if (queued) return queued.text;
    const entry = this.read(userKey).get(entryKey);
    if (!entry || this.isExpired(entry)) return null;
    return entry.text;
  }

  /**
   * Save the draft after the debounce. An empty draft deletes the entry
   * instead, as {@link remove} does, but also through the debounce.
   */
  set(userKey: string, origin: string, channelId: string, text: string): void {
    const entryKey = draftEntryKey(origin, channelId);
    this.pending.set(pendingId(userKey, entryKey), {
      userKey,
      entryKey,
      text: isEmptyDraft(text) ? null : text.slice(0, this.maxLength),
    });
    this.schedule();
  }

  /** Delete the draft of one conversation now (a send must not be undone by a reload). */
  remove(userKey: string, origin: string, channelId: string): void {
    const entryKey = draftEntryKey(origin, channelId);
    this.pending.set(pendingId(userKey, entryKey), { userKey, entryKey, text: null });
    this.flush();
  }

  /** Write every queued change now. Returns false when some change could not be stored. */
  flush(): boolean {
    if (this.timer !== null) {
      this.clearTimer(this.timer);
      this.timer = null;
    }
    if (this.pending.size === 0) return true;
    const byUser = new Map<string, PendingWrite[]>();
    for (const write of this.pending.values()) {
      const list = byUser.get(write.userKey) ?? [];
      list.push(write);
      byUser.set(write.userKey, list);
    }
    this.pending.clear();
    let ok = true;
    for (const [userKey, writes] of byUser) {
      const entries = this.read(userKey);
      const at = this.now();
      for (const write of writes) {
        if (write.text === null) entries.delete(write.entryKey);
        else entries.set(write.entryKey, { text: write.text, at });
      }
      if (!this.store(userKey, entries)) ok = false;
    }
    return ok;
  }

  /**
   * Drop expired entries of one user's blob. Run when that user signs in, so
   * old drafts do not sit in storage until the next write.
   */
  prune(userKey: string): void {
    const backend = this.safeBackend();
    if (!backend) return;
    const key = draftBlobKey(userKey);
    let raw: string | null;
    try {
      raw = backend.getItem(key);
    } catch {
      return;
    }
    if (raw === null) return;
    this.store(userKey, this.read(userKey));
  }

  /** Remove every saved draft of one user, including writes still queued. */
  forgetUser(userKey: string): void {
    for (const [id, write] of this.pending) {
      if (write.userKey === userKey) this.pending.delete(id);
    }
    const backend = this.safeBackend();
    if (!backend) return;
    try {
      backend.removeItem(draftBlobKey(userKey));
    } catch {
      // Storage refused the removal: nothing more can be done from here.
    }
  }

  private schedule(): void {
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = this.setTimer(() => {
      this.timer = null;
      this.flush();
    }, this.debounceMs);
  }

  private isExpired(entry: DraftEntry): boolean {
    return this.now() - entry.at > this.maxAgeMs;
  }

  private safeBackend(): DraftBackend | null {
    try {
      return this.backend();
    } catch {
      return null;
    }
  }

  /** The user's stored entries, expired ones and empty text already dropped. */
  private read(userKey: string): Map<string, DraftEntry> {
    const backend = this.safeBackend();
    if (!backend) return new Map();
    let raw: string | null;
    try {
      raw = backend.getItem(draftBlobKey(userKey));
    } catch {
      return new Map();
    }
    const entries = parseBlob(raw);
    for (const [key, entry] of entries) {
      if (this.isExpired(entry) || isEmptyDraft(entry.text)) entries.delete(key);
    }
    return entries;
  }

  /**
   * Write a user's entries, keeping the most recent `maxEntries`. On a quota
   * error the oldest half is dropped and the write retried once; a second
   * failure leaves the stored blob as it was.
   */
  private store(userKey: string, entries: Map<string, DraftEntry>): boolean {
    const backend = this.safeBackend();
    if (!backend) return false;
    const key = draftBlobKey(userKey);
    let kept = newestFirst(entries).slice(0, this.maxEntries);
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        if (kept.length === 0) backend.removeItem(key);
        else backend.setItem(key, serializeBlob(new Map(kept)));
        return true;
      } catch {
        kept = kept.slice(0, Math.floor(kept.length / 2));
      }
    }
    return false;
  }
}

function pendingId(userKey: string, entryKey: string): string {
  return `${encodeURIComponent(userKey)}\n${entryKey}`;
}

function newestFirst(entries: Map<string, DraftEntry>): [string, DraftEntry][] {
  return [...entries].sort((a, b) => b[1].at - a[1].at);
}
