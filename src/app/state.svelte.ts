import { detectSerialSupport } from '../transport/support';
import { loadUiSettings, saveUiSettings, type ModeId, type Theme } from './uiSettings';
import type { BusSettings } from '../transport/types';

export type PortStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

const initial = loadUiSettings();

/** Global reactive app state (Svelte 5 runes). */
export const app = $state({
  support: detectSerialSupport(),
  mode: initial.mode as ModeId,
  bus: initial.bus as BusSettings,
  bannerDismissed: initial.bannerDismissed,
  theme: initial.theme as Theme,
  collapsed: initial.collapsed as string[],
  port: {
    status: 'disconnected' as PortStatus,
    kind: null as 'serial' | 'mock' | 'ws' | null,
    label: null as string | null,
    /** The link carries Modbus TCP messages (MBAP header, no CRC), so Poller and Simulator speak that. */
    modbusTcp: false,
    /** The link carries BACnet/IP datagrams (6-byte peer address + BVLC), via the bridge's UDP mode. */
    bacnetIp: false,
    error: null as string | null,
    /** Label of a previously used port that is still granted, offered as "Reconnect". */
    remembered: null as string | null,
    /** Set while a mode (the sniffer) forbids all transmission. */
    readOnlyBy: null as string | null,
  },
});

export function persistUi(): void {
  saveUiSettings({
    mode: app.mode,
    bus: $state.snapshot(app.bus),
    bannerDismissed: app.bannerDismissed,
    theme: app.theme,
    collapsed: $state.snapshot(app.collapsed),
  });
}

/** Put the chosen theme on the page (`data-theme`); `system` removes the override. */
export function applyTheme(
  theme: Theme = app.theme,
  root: HTMLElement | undefined = typeof document === 'undefined'
    ? undefined
    : document.documentElement,
): void {
  if (!root) return;
  if (theme === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', theme);
}

export function setTheme(theme: Theme): void {
  app.theme = theme;
  applyTheme(theme);
  persistUi();
}

/** system → light → dark → system */
export function cycleTheme(): void {
  setTheme(app.theme === 'system' ? 'light' : app.theme === 'light' ? 'dark' : 'system');
}

/** Is the card with this id collapsed? */
export const isCollapsed = (id: string): boolean => app.collapsed.includes(id);

export function setCollapsed(id: string, collapsed: boolean): void {
  const has = app.collapsed.includes(id);
  if (collapsed && !has) app.collapsed.push(id);
  else if (!collapsed && has) app.collapsed = app.collapsed.filter((x) => x !== id);
  else return;
  persistUi();
}
