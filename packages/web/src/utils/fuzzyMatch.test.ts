import { describe, it, expect } from 'vitest';
import { fuzzyScore, rankFuzzy } from './fuzzyMatch';

describe('fuzzyScore', () => {
  it('matches everything for an empty query', () => {
    expect(fuzzyScore('', 'general')).toBe(0);
  });
  it('returns null when characters are missing or out of order', () => {
    expect(fuzzyScore('xyz', 'general')).toBeNull();
    expect(fuzzyScore('lg', 'general')).toBeNull();
  });
  it('ignores case and diacritics', () => {
    expect(fuzzyScore('CAFE', 'Café')).not.toBeNull();
  });
  it('ranks prefix above mid-word substring above subsequence', () => {
    const prefix = fuzzyScore('gen', 'general')!;
    const middle = fuzzyScore('era', 'general')!;
    const scattered = fuzzyScore('gnl', 'general')!;
    expect(prefix).toBeGreaterThan(middle);
    expect(middle).toBeGreaterThan(scattered);
  });
  it('prefers a word-boundary occurrence', () => {
    expect(fuzzyScore('log', 'dialog-log')!).toBeGreaterThan(fuzzyScore('log', 'dialogue')!);
  });
});

describe('rankFuzzy', () => {
  const texts = (s: string) => [{ text: s, weight: 1 }];
  it('drops non-matches and orders by score, keeping input order on ties', () => {
    const ranked = rankFuzzy(['random', 'general', 'gen-two', 'zzz'], 'gen', texts).map((r) => r.item);
    expect(ranked).toEqual(['general', 'gen-two']);
  });
  it('scales a hit by its weight', () => {
    const ranked = rankFuzzy(
      [{ a: 'alpha', b: 'beta' }, { a: 'beta', b: 'alpha' }],
      'alpha',
      (i) => [{ text: i.a, weight: 1 }, { text: i.b, weight: 0.3 }],
    ).map((r) => r.item.a);
    expect(ranked).toEqual(['alpha', 'beta']);
  });
});
