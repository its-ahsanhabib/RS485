import type { Packet } from './types';

export const ALL_FOLDERS = '*';
export const NO_FOLDER = '';

export interface PacketFilter {
  query: string;
  /** `ALL_FOLDERS`, `NO_FOLDER` (packets without a folder), or a folder name. */
  folder: string;
  /** Packets must have every one of these tags. */
  tags: string[];
  sort: 'updated' | 'name';
}

export const DEFAULT_FILTER: PacketFilter = {
  query: '',
  folder: ALL_FOLDERS,
  tags: [],
  sort: 'updated',
};

/** `a, b ,a,,` → `['a','b']` */
export function parseTags(text: string): string[] {
  const out: string[] = [];
  for (const t of text.split(',')) {
    const tag = t.trim();
    if (tag && !out.includes(tag)) out.push(tag);
  }
  return out;
}

export function filterPackets(packets: Packet[], f: PacketFilter): Packet[] {
  const words = f.query.toLowerCase().split(/\s+/).filter(Boolean);
  const out = packets.filter((p) => {
    if (f.folder === NO_FOLDER ? !!p.folder : f.folder !== ALL_FOLDERS && p.folder !== f.folder) {
      return false;
    }
    if (!f.tags.every((t) => p.tags?.includes(t))) return false;
    if (words.length === 0) return true;
    const hex = p.hex.toLowerCase();
    const hay = [
      p.name,
      p.protocol,
      p.notes ?? '',
      p.folder ?? '',
      ...(p.tags ?? []),
      hex,
      hex.replace(/ /g, ''),
    ]
      .join('\n')
      .toLowerCase();
    return words.every((w) => hay.includes(w));
  });
  return out.sort(
    f.sort === 'name'
      ? (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
      : (a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0),
  );
}

export function allTags(packets: Packet[]): Array<{ tag: string; count: number }> {
  const counts = new Map<string, number>();
  for (const p of packets) for (const t of p.tags ?? []) counts.set(t, (counts.get(t) ?? 0) + 1);
  return [...counts]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => a.tag.localeCompare(b.tag));
}

export function allFolders(packets: Packet[]): string[] {
  return [...new Set(packets.map((p) => p.folder).filter((f): f is string => !!f))].sort((a, b) =>
    a.localeCompare(b),
  );
}
