import { detectSerialSupport } from '../transport/support';
import { loadUiSettings, saveUiSettings, type ModeId } from './uiSettings';
import type { BusSettings } from '../transport/types';

export type PortStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

const initial = loadUiSettings();

/** Global reactive app state (Svelte 5 runes). */
export const app = $state({
  support: detectSerialSupport(),
  mode: initial.mode as ModeId,
  bus: initial.bus as BusSettings,
  bannerDismissed: initial.bannerDismissed,
  port: {
    status: 'disconnected' as PortStatus,
    label: null as string | null,
    error: null as string | null,
  },
});

export function persistUi(): void {
  saveUiSettings({
    mode: app.mode,
    bus: $state.snapshot(app.bus),
    bannerDismissed: app.bannerDismissed,
  });
}
