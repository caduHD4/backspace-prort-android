/**
 * Fuzzy matching for the quick switcher. Pure: no store or DOM access.
 *
 * A candidate matches when every character of the query appears in it in
 * order (a subsequence), ignoring case and diacritics. Scores are only
 * comparable between candidates for the same query: a contiguous substring
 * always outranks a scattered subsequence, a match at the start or at a word
 * boundary outranks one in the middle of a word, and shorter candidates win a
 * tie (the query covers more of them).
 */

const SUBSEQUENCE_CEILING = 500;
const SUBSTRING_FLOOR = 600;

/** Lower-cases `value` and strips combining marks, so `Café` matches `cafe`. */
export function normalizeForSearch(value: string): string {
  return value.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

function isBoundary(text: string, index: number): boolean {
  if (index === 0) return true;
  return /[\s\-_./#@:]/.test(text.charAt(index - 1));
}

/**
 * The score of `query` against `text`, or null when `text` does not match.
 * An empty query matches everything with score 0.
 */
export function fuzzyScore(query: string, text: string): number | null {
  const q = normalizeForSearch(query).trim();
  if (q.length === 0) return 0;
  const t = normalizeForSearch(text);
  if (t.length === 0) return null;

  const at = t.indexOf(q);
  if (at !== -1) {
    // Prefer an occurrence that starts a word over the first one found.
    let best = at;
    for (let i = at; i !== -1; i = t.indexOf(q, i + 1)) {
      if (isBoundary(t, i)) { best = i; break; }
    }
    let score = SUBSTRING_FLOOR + 300 - Math.min(best, 100);
    if (best === 0) score += 200;
    else if (isBoundary(t, best)) score += 100;
    if (t === q) score += 200;
    score -= Math.min(t.length - q.length, 100) / 10;
    return score;
  }

  let score = 0;
  let from = 0;
  let previous = -2;
  for (const ch of q) {
    if (ch === ' ') continue;
    const found = t.indexOf(ch, from);
    if (found === -1) return null;
    score += 10;
    if (found === previous + 1) score += 15;
    if (isBoundary(t, found)) score += 10;
    score -= Math.min(found - from, 10);
    previous = found;
    from = found + 1;
  }
  return Math.max(1, Math.min(score, SUBSEQUENCE_CEILING));
}

export interface Ranked<T> {
  item: T;
  score: number;
}

/**
 * Items matching `query`, best first. `texts` returns the strings an item can
 * be found by, each with a weight in (0, 1] that scales a hit on it (a hit on
 * the space name counts for less than a hit on the channel name). Equal
 * scores keep the input order.
 */
export function rankFuzzy<T>(
  items: readonly T[],
  query: string,
  texts: (item: T) => ReadonlyArray<{ text: string; weight: number }>,
): Ranked<T>[] {
  const ranked: Array<Ranked<T> & { order: number }> = [];
  items.forEach((item, order) => {
    let best: number | null = null;
    for (const { text, weight } of texts(item)) {
      const score = fuzzyScore(query, text);
      if (score === null) continue;
      const weighted = score * weight;
      if (best === null || weighted > best) best = weighted;
    }
    if (best !== null) ranked.push({ item, score: best, order });
  });
  ranked.sort((a, b) => b.score - a.score || a.order - b.order);
  return ranked.map(({ item, score }) => ({ item, score }));
}
