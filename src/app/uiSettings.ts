import { normalizeBusSettings, type BusSettings } from '../transport/types';

/** Small UI preferences only. Anything larger belongs in IndexedDB (see store/db.ts). */
export interface UiSettings {
  bus: BusSettings;
  mode: ModeId;
  bannerDismissed: boolean;
  theme: Theme;
  /** Ids of the cards the user collapsed. */
  collapsed: string[];
}

/** `system` follows the operating system. */
export type Theme = 'system' | 'light' | 'dark';
export const THEMES: readonly Theme[] = ['system', 'light', 'dark'];

export const MODES = [
  'terminal',
  'builder',
  'poller',
  'sniffer',
  'plot',
  'simulator',
  'dnp3',
  'dmx',
  'library',
  'help',
] as const;
export type ModeId = (typeof MODES)[number];

export const MODE_LABELS: Record<ModeId, string> = {
  terminal: 'Terminal',
  builder: 'Builder',
  poller: 'Poller',
  sniffer: 'Sniffer',
  plot: 'Plot',
  simulator: 'Simulator',
  dnp3: 'DNP3',
  dmx: 'DMX (exp.)',
  library: 'Library',
  help: 'Help',
};

import type { IconName } from '../ui/icons';

/** Sidebar icon of each page. */
export const MODE_ICONS: Record<ModeId, IconName> = {
  terminal: 'terminal',
  builder: 'build',
  poller: 'sync_alt',
  sniffer: 'troubleshoot',
  plot: 'show_chart',
  simulator: 'memory',
  dnp3: 'lan',
  dmx: 'bolt',
  library: 'folder_open',
  help: 'help',
};

const KEY = 'rs485kit.ui.v1';

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function defaultStorage(): KeyValueStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null; // access can throw in sandboxed iframes
  }
}

export function loadUiSettings(storage: KeyValueStorage | null = defaultStorage()): UiSettings {
  let raw: Record<string, unknown> = {};
  try {
    const text = storage?.getItem(KEY);
    if (text) {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === 'object') raw = parsed as Record<string, unknown>;
    }
  } catch {
    /* corrupt settings: fall back to defaults */
  }
  return {
    bus: normalizeBusSettings(raw.bus),
    mode: MODES.includes(raw.mode as ModeId) ? (raw.mode as ModeId) : 'terminal',
    bannerDismissed: raw.bannerDismissed === true,
    theme: THEMES.includes(raw.theme as Theme) ? (raw.theme as Theme) : 'system',
    collapsed: Array.isArray(raw.collapsed)
      ? raw.collapsed
          .filter((x): x is string => typeof x === 'string' && x.length <= 80)
          .slice(0, 200)
      : [],
  };
}

export function saveUiSettings(
  settings: UiSettings,
  storage: KeyValueStorage | null = defaultStorage(),
): void {
  try {
    storage?.setItem(KEY, JSON.stringify(settings));
  } catch {
    /* quota or privacy mode: settings are non-critical */
  }
}
