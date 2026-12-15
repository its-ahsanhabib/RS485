/** Search logic of the command palette. Pure, so it can be tested without a browser. */

export interface PaletteEntry {
  id: string;
  title: string;
  /** Words that find the command although they are not in its title. */
  keywords?: string;
  group?: string;
}

const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');

/**
 * How well `query` matches `entry`, or 0 for no match. Every word of the query must match somewhere:
 * a whole title/word start scores most, then a substring, then letters in order ("dnp" in "DNP3",
 * "bm" in "BACnet MS/TP").
 */
export function scoreEntry(entry: PaletteEntry, query: string): number {
  const words = norm(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return 1;
  const title = norm(entry.title);
  const hay = `${title} ${norm(entry.keywords ?? '')} ${norm(entry.group ?? '')}`;
  const titleWords = title.split(/[^a-z0-9]+/).filter(Boolean);
  let total = 0;
  for (const w of words) {
    let s = 0;
    if (title === w) s = 100;
    else if (title.startsWith(w)) s = 80;
    else if (titleWords.some((t) => t.startsWith(w))) s = 60;
    else if (title.includes(w)) s = 40;
    else if (hay.includes(w)) s = 25;
    else if (subsequence(title, w)) s = 10;
    if (s === 0) return 0;
    total += s;
  }
  return total / words.length;
}

function subsequence(text: string, query: string): boolean {
  if (query.length < 2) return false;
  let i = 0;
  for (const c of text) if (c === query[i] && ++i === query.length) return true;
  return false;
}

/** Entries that match, best first; equally good entries keep their original order. */
export function filterEntries<T extends PaletteEntry>(entries: readonly T[], query: string): T[] {
  return entries
    .map((e, i) => ({ e, i, s: scoreEntry(e, query) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.e);
}
