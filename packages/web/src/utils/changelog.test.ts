import { describe, expect, it } from 'vitest';
import { changelogToShow, type ChangelogEntry } from './changelog';

const E: readonly ChangelogEntry[] = [
  { version: '1.4.0', items: ['whisper'] },
  { version: '1.3.0', items: ['whisper'] },
  { version: '1.2.0', items: ['whisper'] },
  { version: '1.1.0', items: ['whisper'] },
  { version: '1.0.0', items: ['whisper'] },
];

const versions = (seen: string | null, now: string | null): string[] => changelogToShow(seen, now, E).map((e) => e.version);

describe('changelogToShow', () => {
  it('shows nothing while the version is unknown or has no entry', () => {
    expect(versions('1.0.0', null)).toEqual([]);
    expect(versions('1.0.0', '9.9.9')).toEqual([]);
  });

  it('shows the running release alone when the seen one is unknown', () => {
    expect(versions(null, '1.4.0')).toEqual(['1.4.0']);
    expect(versions('fork-7', '1.4.0')).toEqual(['1.4.0']);
  });

  it('lists every release since the seen one, newest first', () => {
    expect(versions('1.3.0', '1.4.0')).toEqual(['1.4.0']);
    expect(versions('1.2.0', '1.4.0')).toEqual(['1.4.0', '1.3.0']);
  });

  it('caps a long absence at three releases', () => {
    expect(versions('1.0.0', '1.4.0')).toEqual(['1.4.0', '1.3.0', '1.2.0']);
  });

  it('skips releases with no items', () => {
    const withFix: readonly ChangelogEntry[] = [{ version: '1.5.0', items: [] }, ...E];
    const shown = (seen: string | null): string[] => changelogToShow(seen, '1.5.0', withFix).map((e) => e.version);
    expect(shown('1.4.0')).toEqual([]);
    expect(shown('1.3.0')).toEqual(['1.4.0']);
    expect(shown(null)).toEqual([]);
  });

  it('treats a rollback as news of the running release only', () => {
    expect(versions('1.4.0', '1.2.0')).toEqual(['1.2.0']);
  });
});
