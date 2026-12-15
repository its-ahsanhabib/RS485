import { describe, expect, it } from 'vitest';
import {
  ALL_FOLDERS,
  DEFAULT_FILTER,
  NO_FOLDER,
  allFolders,
  allTags,
  filterPackets,
  parseTags,
} from '../src/store/packetFilter';
import { formatBytes, getStorageInfo, requestPersistence } from '../src/store/storage';
import { timestampedName } from '../src/store/fileIO';
import { sampleDoc } from './helpers/sampleData';

const packets = sampleDoc().packets!;
const f = (patch: Partial<typeof DEFAULT_FILTER>) =>
  filterPackets(packets, { ...DEFAULT_FILTER, ...patch }).map((p) => p.id);

describe('filterPackets', () => {
  it('returns everything, newest first by default', () => {
    expect(f({})).toEqual(['p-1', 'p-3', 'p-2']);
  });

  it('sorts by name case-insensitively', () => {
    expect(f({ sort: 'name' })).toEqual(['p-3', 'p-1', 'p-2']);
  });

  it('searches name, notes, tags, folder, protocol and hex (with or without spaces)', () => {
    expect(f({ query: 'METER' })).toEqual(['p-1']);
    expect(f({ query: 'quotes' })).toEqual(['p-1']);
    expect(f({ query: 'site a' })).toEqual(['p-1']);
    expect(f({ query: 'custom-x' })).toEqual(['p-3']);
    expect(f({ query: '01 10 00 14' })).toEqual(['p-2']);
    expect(f({ query: 'c5cd' })).toEqual(['p-1']);
    expect(f({ query: 'meter write' })).toEqual([]); // every word must match
    expect(f({ query: '  ' })).toHaveLength(3);
  });

  it('filters by folder, including "no folder"', () => {
    expect(f({ folder: 'Site A' })).toEqual(['p-1']);
    expect(f({ folder: NO_FOLDER }).sort()).toEqual(['p-2', 'p-3']);
    expect(f({ folder: ALL_FOLDERS })).toHaveLength(3);
  });

  it('requires all selected tags', () => {
    expect(f({ tags: ['meter'] })).toEqual(['p-1']);
    expect(f({ tags: ['meter', 'read'] })).toEqual(['p-1']);
    expect(f({ tags: ['meter', 'nope'] })).toEqual([]);
  });

  it('does not mutate its input', () => {
    const copy = JSON.stringify(packets);
    filterPackets(packets, { ...DEFAULT_FILTER, sort: 'name' });
    expect(JSON.stringify(packets)).toBe(copy);
  });
});

describe('tags and folders', () => {
  it('lists tags with counts and folders sorted', () => {
    expect(allTags(packets)).toEqual([
      { tag: 'meter', count: 1 },
      { tag: 'read', count: 1 },
    ]);
    expect(allFolders(packets)).toEqual(['Site A']);
  });
  it('parseTags trims, drops empties and duplicates', () => {
    expect(parseTags(' a, b ,a,, c ')).toEqual(['a', 'b', 'c']);
    expect(parseTags('')).toEqual([]);
  });
});

describe('storage helpers', () => {
  it('formatBytes', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1023)).toBe('1023 B');
    expect(formatBytes(1536)).toBe('1.50 KB');
    expect(formatBytes(50 * 1024 * 1024)).toBe('50.0 MB');
    expect(formatBytes(123 * 1024 ** 3)).toBe('123 GB');
    expect(formatBytes(NaN)).toBe('–');
  });

  it('getStorageInfo reads estimate and persisted; tolerates missing APIs', async () => {
    expect(
      await getStorageInfo({
        estimate: async () => ({ usage: 10, quota: 100 }),
        persisted: async () => true,
      }),
    ).toEqual({ supported: true, usage: 10, quota: 100, persisted: true });
    expect(await getStorageInfo({})).toEqual({
      supported: true,
      usage: null,
      quota: null,
      persisted: null,
    });
    expect(await getStorageInfo(null)).toMatchObject({ supported: false });
    const failing = {
      estimate: async () => Promise.reject(new Error('x')),
      persisted: async () => Promise.reject(new Error('y')),
    };
    expect(await getStorageInfo(failing)).toMatchObject({ usage: null, persisted: null });
  });

  it('requestPersistence returns the browser answer or null', async () => {
    expect(await requestPersistence({ persist: async () => true })).toBe(true);
    expect(await requestPersistence({ persist: async () => false })).toBe(false);
    expect(await requestPersistence({})).toBeNull();
    expect(
      await requestPersistence({ persist: async () => Promise.reject(new Error('no')) }),
    ).toBeNull();
  });
});

describe('timestampedName', () => {
  it('formats local time', () => {
    expect(timestampedName('rs485kit', 'json', new Date(2026, 11, 5, 9, 4, 3))).toBe(
      'rs485kit-20261205-090403.json',
    );
  });
});
