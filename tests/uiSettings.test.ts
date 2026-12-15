import { describe, expect, it } from 'vitest';
import { loadUiSettings, saveUiSettings, type KeyValueStorage } from '../src/app/uiSettings';
import { DEFAULT_BUS } from '../src/transport/types';

function memStorage(): KeyValueStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
  };
}

describe('UI settings', () => {
  it('defaults when storage is empty or unavailable', () => {
    expect(loadUiSettings(memStorage())).toEqual({
      bus: DEFAULT_BUS,
      mode: 'terminal',
      bannerDismissed: false,
      theme: 'system',
      collapsed: [],
    });
    expect(loadUiSettings(null).mode).toBe('terminal');
  });

  it('round-trips through storage', () => {
    const s = memStorage();
    const settings = {
      bus: { ...DEFAULT_BUS, baudRate: 19200, parity: 'even' as const },
      mode: 'sniffer' as const,
      bannerDismissed: true,
      theme: 'dark' as const,
      collapsed: ['builder.library', 'dmx.fixtures'],
    };
    saveUiSettings(settings, s);
    expect(loadUiSettings(s)).toEqual(settings);
  });

  it('survives corrupt JSON and unknown modes', () => {
    const s = memStorage();
    s.setItem('rs485kit.ui.v1', '{not json');
    expect(loadUiSettings(s).mode).toBe('terminal');
    s.setItem('rs485kit.ui.v1', JSON.stringify({ mode: 'hacker', theme: 'neon' }));
    expect(loadUiSettings(s).mode).toBe('terminal');
    expect(loadUiSettings(s).theme).toBe('system');
  });

  it('keeps only sensible collapsed ids', () => {
    const s = memStorage();
    s.setItem(
      'rs485kit.ui.v1',
      JSON.stringify({ collapsed: ['a', 3, null, 'b', 'x'.repeat(100)] }),
    );
    expect(loadUiSettings(s).collapsed).toEqual(['a', 'b']);
    s.setItem('rs485kit.ui.v1', JSON.stringify({ collapsed: 'nope' }));
    expect(loadUiSettings(s).collapsed).toEqual([]);
  });
});
