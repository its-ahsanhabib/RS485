import { describe, expect, it } from 'vitest';
import { filterEntries, scoreEntry, type PaletteEntry } from '../src/app/palette';

const E = (id: string, title: string, keywords = '', group = ''): PaletteEntry => ({
  id,
  title,
  keywords,
  group,
});
const entries = [
  E('go-term', 'Go to Terminal', 'console serial', 'Navigate'),
  E('go-builder', 'Go to Builder', 'frame send', 'Navigate'),
  E('go-sniffer', 'Go to Sniffer', 'capture passive', 'Navigate'),
  E('demo-dnp3', 'Open demo: DNP3 outstation', 'simulated', 'Connection'),
  E('demo-bacnet', 'Open demo: BACnet MS/TP node', '', 'Connection'),
  E('theme-dark', 'Theme: dark', 'appearance night', 'Appearance'),
  E('connect', 'Connect a serial port', 'usb', 'Connection'),
  E('disconnect', 'Disconnect', '', 'Connection'),
];
const ids = (q: string) => filterEntries(entries, q).map((e) => e.id);

describe('command palette search', () => {
  it('an empty query keeps everything in order', () => {
    expect(ids('')).toEqual(entries.map((e) => e.id));
    expect(ids('   ')).toHaveLength(entries.length);
  });
  it('ranks exact and prefix matches first', () => {
    expect(ids('disconnect')[0]).toBe('disconnect');
    expect(ids('conn')[0]).toBe('connect'); // title word start beats a keyword or group hit
    expect(ids('go')).toEqual(['go-term', 'go-builder', 'go-sniffer']);
  });
  it('matches keywords and groups', () => {
    expect(ids('night')).toEqual(['theme-dark']);
    expect(ids('usb')).toEqual(['connect']);
    expect(ids('appearance')).toEqual(['theme-dark']);
  });
  it('needs every word to match, in any order', () => {
    expect(ids('demo dnp3')).toEqual(['demo-dnp3']);
    expect(ids('dnp3 demo')).toEqual(['demo-dnp3']);
    expect(ids('demo zzz')).toEqual([]);
  });
  it('is case and accent insensitive', () => {
    expect(ids('TERMINAL')).toEqual(['go-term']);
    expect(ids('théme')).toEqual(['theme-dark']);
  });
  it('finds letters in order as a last resort', () => {
    expect(ids('bacnt')).toEqual(['demo-bacnet']);
    expect(scoreEntry(E('x', 'abc'), 'z')).toBe(0);
  });
  it('never throws on odd input', () => {
    for (const q of ['(', '\\', '[', '.*', '🙂', 'a'.repeat(500)]) filterEntries(entries, q);
  });
});
