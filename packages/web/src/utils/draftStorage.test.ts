import { describe, expect, it } from 'vitest';
import {
  DRAFT_DEBOUNCE_MS,
  DRAFT_MAX_AGE_MS,
  DraftStorage,
  draftBlobKey,
  draftEntryKey,
  type DraftBackend,
} from './draftStorage';

class MemoryBackend implements DraftBackend {
  data = new Map<string, string>();
  writes = 0;
  failWrites: 'never' | 'always' | 'large' = 'never';
  getItem(key: string): string | null {
    return this.data.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    if (this.failWrites === 'always' || (this.failWrites === 'large' && value.length > 200)) {
      throw new DOMException('quota', 'QuotaExceededError');
    }
    this.writes++;
    this.data.set(key, value);
  }
  removeItem(key: string): void {
    this.data.delete(key);
  }
}

function setup(options: { maxEntries?: number; maxLength?: number; backend?: MemoryBackend | null } = {}) {
  const backend = options.backend === undefined ? new MemoryBackend() : options.backend;
  let now = 1_000_000;
  let nextHandle = 0;
  const timers = new Map<number, { fn: () => void; at: number }>();
  const storage = new DraftStorage({
    backend: () => backend,
    maxLength: options.maxLength ?? 4000,
    maxEntries: options.maxEntries,
    now: () => now,
    setTimer: (fn, ms) => {
      const handle = ++nextHandle;
      timers.set(handle, { fn, at: now + ms });
      return handle;
    },
    clearTimer: (handle) => {
      timers.delete(handle as number);
    },
  });
  const advance = (ms: number) => {
    now += ms;
    for (const [handle, timer] of [...timers]) {
      if (timer.at <= now) {
        timers.delete(handle);
        timer.fn();
      }
    }
  };
  return { storage, backend, advance, timers, setNow: (value: number) => { now = value; } };
}

describe('draft keys', () => {
  it('separates users, origins and channels', () => {
    expect(draftBlobKey('u1@a.test')).not.toBe(draftBlobKey('u2@a.test'));
    expect(draftEntryKey('', 'c1')).not.toBe(draftEntryKey('https://b.test', 'c1'));
    expect(draftEntryKey('', 'c1')).not.toBe(draftEntryKey('', 'c2'));
  });

  it('cannot be forged by a separator inside the origin or the channel id', () => {
    expect(draftEntryKey('a|b', 'c')).not.toBe(draftEntryKey('a', 'b|c'));
  });

  it('keeps the same channel id of two instances apart', () => {
    const { storage, advance } = setup();
    storage.set('me', '', 'c1', 'home draft');
    storage.set('me', 'https://remote.test', 'c1', 'remote draft');
    advance(DRAFT_DEBOUNCE_MS);
    expect(storage.get('me', '', 'c1')).toBe('home draft');
    expect(storage.get('me', 'https://remote.test', 'c1')).toBe('remote draft');
  });

  it('never shows one user the drafts of another', () => {
    const { storage, advance } = setup();
    storage.set('ana', '', 'c1', 'private');
    advance(DRAFT_DEBOUNCE_MS);
    expect(storage.get('bia', '', 'c1')).toBeNull();
  });
});

describe('debounce', () => {
  it('writes once, after the quiet period, with the last text', () => {
    const { storage, backend, advance } = setup();
    storage.set('me', '', 'c1', 'h');
    advance(100);
    storage.set('me', '', 'c1', 'he');
    advance(100);
    storage.set('me', '', 'c1', 'hello');
    advance(DRAFT_DEBOUNCE_MS - 1);
    expect(backend.writes).toBe(0);
    advance(1);
    expect(backend.writes).toBe(1);
    expect(storage.get('me', '', 'c1')).toBe('hello');
  });

  it('reads a queued draft before it is written', () => {
    const { storage, backend } = setup();
    storage.set('me', '', 'c1', 'pending');
    expect(backend.writes).toBe(0);
    expect(storage.get('me', '', 'c1')).toBe('pending');
  });

  it('flush writes immediately and cancels the timer', () => {
    const { storage, backend, timers } = setup();
    storage.set('me', '', 'c1', 'now');
    expect(storage.flush()).toBe(true);
    expect(backend.writes).toBe(1);
    expect(timers.size).toBe(0);
  });

  it('deletes the entry when the draft becomes empty', () => {
    const { storage, backend, advance } = setup();
    storage.set('me', '', 'c1', 'text');
    advance(DRAFT_DEBOUNCE_MS);
    storage.set('me', '', 'c1', '   ');
    advance(DRAFT_DEBOUNCE_MS);
    expect(storage.get('me', '', 'c1')).toBeNull();
    expect(backend.data.has(draftBlobKey('me'))).toBe(false);
  });

  it('remove deletes at once, and the queued write does not bring it back', () => {
    const { storage, advance } = setup();
    storage.set('me', '', 'c1', 'sent text');
    storage.remove('me', '', 'c1');
    advance(DRAFT_DEBOUNCE_MS);
    expect(storage.get('me', '', 'c1')).toBeNull();
  });
});

describe('bounds', () => {
  it('cuts text to the maximum length', () => {
    const { storage } = setup({ maxLength: 5 });
    storage.set('me', '', 'c1', 'abcdefghij');
    storage.flush();
    expect(storage.get('me', '', 'c1')).toBe('abcde');
  });

  it('evicts the least recently written entries beyond the cap', () => {
    const { storage, advance } = setup({ maxEntries: 3 });
    for (const id of ['c1', 'c2', 'c3', 'c4', 'c5']) {
      storage.set('me', '', id, `draft ${id}`);
      advance(DRAFT_DEBOUNCE_MS);
    }
    expect(storage.get('me', '', 'c1')).toBeNull();
    expect(storage.get('me', '', 'c2')).toBeNull();
    expect(storage.get('me', '', 'c3')).toBe('draft c3');
    expect(storage.get('me', '', 'c5')).toBe('draft c5');
  });

  it('refreshing an entry protects it from eviction', () => {
    const { storage, advance } = setup({ maxEntries: 2 });
    storage.set('me', '', 'c1', 'one');
    advance(DRAFT_DEBOUNCE_MS);
    storage.set('me', '', 'c2', 'two');
    advance(DRAFT_DEBOUNCE_MS);
    storage.set('me', '', 'c1', 'one again');
    advance(DRAFT_DEBOUNCE_MS);
    storage.set('me', '', 'c3', 'three');
    advance(DRAFT_DEBOUNCE_MS);
    expect(storage.get('me', '', 'c1')).toBe('one again');
    expect(storage.get('me', '', 'c2')).toBeNull();
  });
});

describe('expiry', () => {
  it('does not return a draft older than the maximum age', () => {
    const { storage, advance, setNow } = setup();
    storage.set('me', '', 'c1', 'old');
    advance(DRAFT_DEBOUNCE_MS);
    setNow(1_000_000 + DRAFT_MAX_AGE_MS + 1000);
    expect(storage.get('me', '', 'c1')).toBeNull();
  });

  it('returns a draft just inside the maximum age', () => {
    const { storage, advance, setNow } = setup();
    storage.set('me', '', 'c1', 'fresh');
    advance(DRAFT_DEBOUNCE_MS);
    setNow(1_000_000 + DRAFT_DEBOUNCE_MS + DRAFT_MAX_AGE_MS - 10);
    expect(storage.get('me', '', 'c1')).toBe('fresh');
  });

  it('prune removes expired entries from storage', () => {
    const { storage, backend, advance, setNow } = setup();
    storage.set('me', '', 'c1', 'old');
    advance(DRAFT_DEBOUNCE_MS);
    setNow(1_000_000 + DRAFT_MAX_AGE_MS * 2);
    storage.prune('me');
    expect(backend.data.has(draftBlobKey('me'))).toBe(false);
  });
});

describe('damaged storage', () => {
  it('treats corrupted JSON as no drafts and recovers on the next write', () => {
    const { storage, backend } = setup();
    backend.data.set(draftBlobKey('me'), '{not json');
    expect(storage.get('me', '', 'c1')).toBeNull();
    storage.set('me', '', 'c1', 'fresh');
    storage.flush();
    expect(storage.get('me', '', 'c1')).toBe('fresh');
  });

  it('ignores a blob of the wrong shape or version', () => {
    const { storage, backend } = setup();
    backend.data.set(draftBlobKey('me'), JSON.stringify({ v: 99, entries: {} }));
    expect(storage.get('me', '', 'c1')).toBeNull();
    backend.data.set(draftBlobKey('me'), JSON.stringify([1, 2]));
    expect(storage.get('me', '', 'c1')).toBeNull();
  });

  it('skips malformed entries and keeps the valid ones', () => {
    const { storage, backend, setNow } = setup();
    setNow(5000);
    backend.data.set(
      draftBlobKey('me'),
      JSON.stringify({
        v: 1,
        entries: {
          [draftEntryKey('', 'good')]: { text: 'ok', at: 5000 },
          [draftEntryKey('', 'bad1')]: { text: 5, at: 5000 },
          [draftEntryKey('', 'bad2')]: null,
          [draftEntryKey('', 'bad3')]: { text: 'x' },
        },
      }),
    );
    expect(storage.get('me', '', 'good')).toBe('ok');
    expect(storage.get('me', '', 'bad1')).toBeNull();
    expect(storage.get('me', '', 'bad3')).toBeNull();
  });

  it('survives a quota error without throwing', () => {
    const { storage, backend } = setup();
    backend.failWrites = 'always';
    storage.set('me', '', 'c1', 'text');
    expect(() => storage.flush()).not.toThrow();
    expect(storage.flush()).toBe(true);
  });

  it('reports a failed flush and keeps the stored blob', () => {
    const { storage, backend } = setup();
    storage.set('me', '', 'c1', 'kept');
    storage.flush();
    backend.failWrites = 'always';
    storage.set('me', '', 'c2', 'lost');
    expect(storage.flush()).toBe(false);
    backend.failWrites = 'never';
    expect(storage.get('me', '', 'c1')).toBe('kept');
  });

  it('drops the oldest half and retries once on quota', () => {
    const { storage, backend, advance } = setup();
    for (const id of ['a', 'b', 'c', 'd']) {
      storage.set('me', '', id, 'x'.repeat(30));
      advance(DRAFT_DEBOUNCE_MS);
    }
    backend.failWrites = 'large';
    storage.set('me', '', 'e', 'x'.repeat(30));
    expect(storage.flush()).toBe(true);
    backend.failWrites = 'never';
    expect(storage.get('me', '', 'e')).not.toBeNull();
    expect(storage.get('me', '', 'a')).toBeNull();
  });

  it('works without any storage', () => {
    const { storage } = setup({ backend: null });
    storage.set('me', '', 'c1', 'text');
    expect(storage.get('me', '', 'c1')).toBe('text');
    expect(storage.flush()).toBe(false);
    expect(() => storage.forgetUser('me')).not.toThrow();
    expect(() => storage.prune('me')).not.toThrow();
  });

  it('works when reading the storage throws', () => {
    const throwing: DraftBackend = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
      removeItem: () => {
        throw new Error('denied');
      },
    };
    const storage = new DraftStorage({ backend: () => throwing, maxLength: 100 });
    expect(storage.get('me', '', 'c1')).toBeNull();
    storage.set('me', '', 'c1', 'text');
    expect(() => storage.flush()).not.toThrow();
    expect(() => storage.forgetUser('me')).not.toThrow();
  });
});

describe('forgetUser', () => {
  it('removes only that user and cancels their queued writes', () => {
    const { storage, backend, advance } = setup();
    storage.set('ana', '', 'c1', 'ana draft');
    storage.set('bia', '', 'c1', 'bia draft');
    advance(DRAFT_DEBOUNCE_MS);
    storage.set('ana', '', 'c2', 'queued');
    storage.forgetUser('ana');
    storage.flush();
    expect(backend.data.has(draftBlobKey('ana'))).toBe(false);
    expect(storage.get('ana', '', 'c2')).toBeNull();
    expect(storage.get('bia', '', 'c1')).toBe('bia draft');
  });
});
