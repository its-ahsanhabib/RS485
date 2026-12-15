import { describe, expect, it, vi } from 'vitest';
import { RingBuffer } from '../src/util/ring';
import { throttled } from '../src/util/throttle';
import { Emitter } from '../src/util/emitter';

describe('RingBuffer', () => {
  it('keeps insertion order below capacity', () => {
    const r = new RingBuffer<number>(3);
    r.push(1);
    r.push(2);
    expect(r.toArray()).toEqual([1, 2]);
    expect(r.length).toBe(2);
  });

  it('overwrites the oldest when full', () => {
    const r = new RingBuffer<number>(3);
    for (let i = 1; i <= 5; i++) r.push(i);
    expect(r.toArray()).toEqual([3, 4, 5]);
    expect(r.at(0)).toBe(3);
    expect(r.at(2)).toBe(5);
    expect(r.at(3)).toBeUndefined();
    expect(r.at(-1)).toBeUndefined();
  });

  it('clear resets', () => {
    const r = new RingBuffer<number>(2);
    r.push(1);
    r.push(2);
    r.push(3);
    r.clear();
    expect(r.length).toBe(0);
    r.push(9);
    expect(r.toArray()).toEqual([9]);
  });

  it('rejects bad capacity', () => {
    expect(() => new RingBuffer(0)).toThrow(RangeError);
    expect(() => new RingBuffer(1.5)).toThrow(RangeError);
  });
});

describe('throttled', () => {
  it('coalesces bursts and limits the rate', () => {
    vi.useFakeTimers();
    let clock = 0;
    const fn = vi.fn();
    const t = throttled(fn, 33, () => clock);
    for (let i = 0; i < 100; i++) t.trigger();
    vi.advanceTimersByTime(0);
    expect(fn).toHaveBeenCalledTimes(1);
    clock = 10;
    t.trigger();
    vi.advanceTimersByTime(22);
    expect(fn).toHaveBeenCalledTimes(1); // still inside the 33 ms window
    vi.advanceTimersByTime(1);
    expect(fn).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it('cancel drops a pending call', () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const t = throttled(fn, 10, () => 0);
    t.trigger();
    t.cancel();
    vi.advanceTimersByTime(50);
    expect(fn).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});

describe('Emitter', () => {
  it('delivers, unsubscribes, and survives a throwing listener', () => {
    const e = new Emitter<number>();
    const got: number[] = [];
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    e.on(() => {
      throw new Error('boom');
    });
    const off = e.on((v) => got.push(v));
    e.emit(1);
    off();
    e.emit(2);
    expect(got).toEqual([1]);
    expect(e.size).toBe(1);
    spy.mockRestore();
  });
});
