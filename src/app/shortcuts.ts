import { MODES, type ModeId } from './uiSettings';

/** What the current mode does for the three global actions. Set by each view while it is on screen. */
export interface ShortcutActions {
  /** Primary action: send, start polling, start sniffing, start sending… */
  run?: () => void;
  /** Pause / stop. */
  pause?: () => void;
  /** Clear the log, table or data. */
  clear?: () => void;
}

export type ShortcutId = 'run' | 'pause' | 'clear' | 'help' | 'palette' | { mode: ModeId };

type KeyLike = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>;

/**
 * Which shortcut (if any) a key press is.
 * Ctrl/⌘+Enter run · Alt+P pause · Alt+C clear · Alt+1…9 switch mode · Ctrl/⌘+K command palette · ? help.
 * Letters are matched by physical key (`code`), so Option+P on a Mac (which types "π") still works.
 */
export function matchShortcut(e: KeyLike): ShortcutId | null {
  const mod = e.ctrlKey || e.metaKey;
  if (mod && !e.altKey && e.key === 'Enter') return 'run';
  if (mod && !e.altKey && !e.shiftKey && (e.code === 'KeyK' || e.key.toLowerCase() === 'k'))
    return 'palette';
  if (e.altKey && !mod) {
    if (e.code === 'KeyP') return 'pause';
    if (e.code === 'KeyC') return 'clear';
    const m = /^Digit([0-9])$/.exec(e.code);
    if (m) {
      // 1…9 are the first nine pages, 0 the tenth
      const mode = MODES[(Number(m[1]) + 9) % 10];
      if (mode) return { mode };
    }
  }
  if (!mod && !e.altKey && e.key === '?') return 'help';
  return null;
}

let current: ShortcutActions = {};

/** Register the actions of the view on screen. Returns the function that removes them. */
export function setShortcuts(actions: ShortcutActions): () => void {
  current = actions;
  return () => {
    if (current === actions) current = {};
  };
}

/** Does the current view have this action? (For the command palette.) */
export const hasAction = (id: 'run' | 'pause' | 'clear'): boolean => !!current[id];

/** Run an action of the current view. Returns whether the view had one. */
export function runAction(id: 'run' | 'pause' | 'clear'): boolean {
  const fn = current[id];
  if (!fn) return false;
  fn();
  return true;
}

/** The list shown in the shortcuts dialog and the help page. */
export const SHORTCUT_LIST: ReadonlyArray<{ keys: string; does: string }> = [
  { keys: 'Ctrl/⌘ + Enter', does: 'Run: send, start polling, sniffing, simulator or DMX' },
  { keys: 'Alt + P', does: 'Pause / stop (terminal log, plot, polling, sniffing, simulator, DMX)' },
  { keys: 'Alt + C', does: 'Clear the log, table or plot data' },
  {
    keys: 'Alt + 1 … 9, 0',
    does: 'Go to Terminal, Builder, Poller, Sniffer, Plot, Simulator, DNP3, DMX, Library, Help',
  },
  { keys: 'Ctrl/⌘ + K', does: 'Command palette: go anywhere, connect, open a demo, switch theme' },
  { keys: '?', does: 'Show this list' },
];
