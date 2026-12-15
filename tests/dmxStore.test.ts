import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import './helpers/polyfills';
import {
  addChase,
  addFixture,
  deleteChase,
  deleteScene,
  fixtureProblems,
  playChase,
  recallScene,
  saveScene,
  setChannel,
  setRange,
  show,
  stopChase,
  values,
} from '../src/modes/dmx/dmx.svelte';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  stopChase();
  show.scenes = [];
  show.chases = [];
  show.fixtures = [];
  values.fill(0);
});
afterEach(() => {
  stopChase();
  vi.useRealTimers();
});

describe('DMX scenes, chases and fixtures (store)', () => {
  it('saves levels as a scene and fades back to them', () => {
    setChannel(1, 200);
    const s = saveScene('Warm');
    setRange(1, 512, 0);
    expect(values[0]).toBe(0);
    recallScene(s.id, 1000);
    vi.advanceTimersByTime(500);
    expect(values[0]).toBeGreaterThan(80);
    expect(values[0]).toBeLessThan(120);
    vi.advanceTimersByTime(600);
    expect(values[0]).toBe(200);
    recallScene(s.id, 0);
    expect(values[0]).toBe(200);
  });
  it('plays a chase through its scenes and stops on request', () => {
    setRange(1, 4, 255);
    const a = saveScene('A');
    setRange(1, 4, 10);
    const b = saveScene('B');
    const c = addChase('Two');
    c.loop = false;
    c.steps.push(
      { sceneId: a.id, fadeMs: 0, holdMs: 100 },
      { sceneId: b.id, fadeMs: 0, holdMs: 100 },
    );
    playChase(c.id);
    expect(values[0]).toBe(255);
    expect(show.playing).toMatchObject({ chaseId: c.id, step: 0 });
    vi.advanceTimersByTime(150);
    expect(values[0]).toBe(10);
    expect(show.playing?.step).toBe(1);
    vi.advanceTimersByTime(200);
    expect(show.playing).toBeNull(); // finished, not looping
    c.loop = true;
    playChase(c.id);
    vi.advanceTimersByTime(1000);
    expect(show.playing).not.toBeNull();
    stopChase();
    expect(show.playing).toBeNull();
    const frozen = values[0];
    vi.advanceTimersByTime(500);
    expect(values[0]).toBe(frozen);
  });
  it('deleting a scene leaves chases alive; deleting a playing chase stops it', () => {
    const a = saveScene('A');
    const c = addChase('C');
    c.steps.push({ sceneId: a.id, fadeMs: 0, holdMs: 1000 });
    playChase(c.id);
    deleteScene(a.id);
    deleteChase(c.id);
    expect(show.playing).toBeNull();
    expect(show.chases).toHaveLength(0);
  });
  it('fixtures take the next free address and flag overlaps', () => {
    const f1 = addFixture('rgb')!;
    const f2 = addFixture('rgbw')!;
    expect([f1.address, f2.address]).toEqual([1, 4]);
    expect(f1.name).toBe('RGB 1');
    expect(fixtureProblems()).toEqual([]);
    f2.address = 2;
    expect(fixtureProblems()[0]!.message).toContain('overlaps');
    expect(addFixture('nope')).toBeNull();
  });
});
