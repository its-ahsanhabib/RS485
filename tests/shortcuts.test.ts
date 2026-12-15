import { describe, expect, it, vi } from 'vitest';
import { SHORTCUT_LIST, matchShortcut, runAction, setShortcuts } from '../src/app/shortcuts';
import { MODES } from '../src/app/uiSettings';

const k = (o: Partial<Parameters<typeof matchShortcut>[0]> = {}) => ({
  key: '',
  code: '',
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...o,
});

describe('matchShortcut', () => {
  it('Ctrl+Enter and ⌘+Enter run; plain Enter and Alt+Enter do not', () => {
    expect(matchShortcut(k({ key: 'Enter', ctrlKey: true }))).toBe('run');
    expect(matchShortcut(k({ key: 'Enter', metaKey: true }))).toBe('run');
    expect(matchShortcut(k({ key: 'Enter' }))).toBeNull();
    expect(matchShortcut(k({ key: 'Enter', altKey: true }))).toBeNull();
    expect(matchShortcut(k({ key: 'Enter', ctrlKey: true, altKey: true }))).toBeNull();
  });

  it('Alt+P pauses and Alt+C clears, by physical key (Option+P on a Mac types "π")', () => {
    expect(matchShortcut(k({ key: 'p', code: 'KeyP', altKey: true }))).toBe('pause');
    expect(matchShortcut(k({ key: 'π', code: 'KeyP', altKey: true }))).toBe('pause');
    expect(matchShortcut(k({ key: 'ç', code: 'KeyC', altKey: true }))).toBe('clear');
    expect(matchShortcut(k({ key: 'p', code: 'KeyP' }))).toBeNull(); // typing a letter is not a shortcut
    expect(matchShortcut(k({ key: 'p', code: 'KeyP', ctrlKey: true }))).toBeNull(); // leave Ctrl+P (print) alone
    expect(matchShortcut(k({ key: 'c', code: 'KeyC', ctrlKey: true }))).toBeNull(); // and copy
  });

  it('Alt+1…9 and Alt+0 switch to the ten modes, in order', () => {
    expect(MODES).toHaveLength(10);
    for (let i = 1; i <= 9; i++) {
      expect(matchShortcut(k({ key: String(i), code: `Digit${i}`, altKey: true }))).toEqual({
        mode: MODES[i - 1],
      });
    }
    expect(matchShortcut(k({ key: '0', code: 'Digit0', altKey: true }))).toEqual({
      mode: MODES[9],
    });
    expect(matchShortcut(k({ key: '1', code: 'Digit1' }))).toBeNull();
  });

  it('? opens help but not with a modifier', () => {
    expect(matchShortcut(k({ key: '?', shiftKey: true }))).toBe('help');
    expect(matchShortcut(k({ key: '?', ctrlKey: true }))).toBeNull();
  });
});

describe('actions of the current view', () => {
  it('runs what the view registered, reports when there is nothing, and unregisters', () => {
    expect(runAction('run')).toBe(false);
    const run = vi.fn();
    const off = setShortcuts({ run });
    expect(runAction('run')).toBe(true);
    expect(run).toHaveBeenCalledTimes(1);
    expect(runAction('pause')).toBe(false);
    off();
    expect(runAction('run')).toBe(false);
  });

  it("a newer view's registration is not removed by an older view's cleanup", () => {
    const a = vi.fn();
    const b = vi.fn();
    const offA = setShortcuts({ clear: a });
    const offB = setShortcuts({ clear: b });
    offA(); // the old view is destroyed after the new one mounted
    expect(runAction('clear')).toBe(true);
    expect(b).toHaveBeenCalled();
    expect(a).not.toHaveBeenCalled();
    offB();
  });

  it('every shortcut is documented', () => {
    expect(SHORTCUT_LIST.map((s) => s.keys).join(' ')).toMatch(
      /Enter.*Alt \+ P.*Alt \+ C.*Alt \+ 1/,
    );
  });
});
