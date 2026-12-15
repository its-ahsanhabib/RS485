import { describe, expect, it } from 'vitest';
import { FLASH_MS, buildRow } from '../src/modes/poller/pollRows';
import { PollStore } from '../src/modes/poller/pollEngine';
import { layoutRows } from '../src/decode/registerMap';
import { encodeValue } from '../src/decode/dataTypes';
import type { RegisterMapEntry } from '../src/store/types';

const E = (p: Partial<RegisterMapEntry>): RegisterMapEntry => ({
  slave: 1,
  table: 'holding',
  reg: 0,
  name: 'x',
  type: 'u16',
  ...p,
});

describe('buildRow', () => {
  const origin = Date.UTC(2026, 11, 15, 12, 0, 0) - new Date().getTimezoneOffset() * 0; // only used for format shape

  it('before the first read: dashes, no flash, no error', () => {
    const s = new PollStore(40, 2);
    const [row] = layoutRows(40, 2, [], 1, 'holding');
    expect(buildRow(row!, s, 'holding', 100, origin)).toMatchObject({
      addr: 40,
      modicon: '40041',
      text: '—',
      raw: '—',
      updated: '—',
      flash: false,
      error: null,
    });
  });

  it('plain registers are shown as u16; mapped entries use their type, unit and name', () => {
    const s = new PollStore(10, 4);
    const f = encodeValue(230.5, 'f32', 'CDAB');
    s.apply(0, [0x00ff, ...f, 7], 50);
    const rows = layoutRows(
      10,
      4,
      [E({ reg: 11, name: 'Voltage', type: 'f32', wordOrder: 'CDAB', unit: 'V' })],
      1,
      'holding',
    );
    const r = rows.map((l) => buildRow(l, s, 'holding', 60, origin));
    expect(r).toHaveLength(3);
    expect(r[0]).toMatchObject({ addr: 10, text: '255', raw: '00FF', name: '' });
    expect(r[1]).toMatchObject({
      addr: 11,
      text: '230.5',
      name: 'Voltage',
      unit: 'V',
      words: 2,
      modicon: '40012',
    });
    expect(r[1]!.raw).toBe(f.map((x) => x.toString(16).toUpperCase().padStart(4, '0')).join(' '));
    expect(r[2]).toMatchObject({ addr: 13, text: '7' });
    expect(r[1]!.updated).toMatch(/^\d\d:\d\d:\d\d\.\d{3}$/);
  });

  it('a multi-register entry is incomplete (dash) until all its registers have been read', () => {
    const s = new PollStore(0, 2);
    s.apply(0, [1], 5); // only the first half
    const [l] = layoutRows(0, 2, [E({ type: 'u32' })], 1, 'holding');
    expect(buildRow(l!, s, 'holding', 6, origin).text).toBe('—');
    s.apply(1, [2], 6);
    expect(buildRow(l!, s, 'holding', 7, origin).text).toBe('65538');
  });

  it('flash lasts FLASH_MS after a change; errors are surfaced but old values stay', () => {
    const s = new PollStore(0, 1);
    s.apply(0, [1], 1000);
    s.apply(0, [2], 2000);
    const [l] = layoutRows(0, 1, [], 1, 'holding');
    expect(buildRow(l!, s, 'holding', 2000 + FLASH_MS - 1, origin).flash).toBe(true);
    expect(buildRow(l!, s, 'holding', 2000 + FLASH_MS, origin).flash).toBe(false);
    s.fail(0, 1, 'Timeout');
    const r = buildRow(l!, s, 'holding', 3000, origin);
    expect(r).toMatchObject({ text: '2', error: 'Timeout' });
  });

  it('coils show ON/OFF and 0/1; discrete the same', () => {
    const s = new PollStore(0, 2);
    s.apply(0, [1, 0], 1);
    const rows = layoutRows(0, 2, [E({ table: 'coils', reg: 1, name: 'Relay' })], 1, 'coils');
    const r = rows.map((l) => buildRow(l, s, 'coils', 2, origin));
    expect(r[0]).toMatchObject({ text: 'ON', raw: '1', modicon: '00001' });
    expect(r[1]).toMatchObject({ text: 'OFF', name: 'Relay' });
  });
});

import { collectSamples } from '../src/modes/poller/pollRows';
import { resolveJob, defaultJob } from '../src/modes/poller/pollEngine';

describe('collectSamples (values for the plot)', () => {
  const rj = resolveJob({ ...defaultJob(), id: 'j', start: 0, count: 6 });

  it('emits only entries marked plot, decoded with scale/offset, keyed by slave:table:reg', () => {
    const s = new PollStore(0, 6);
    s.apply(0, [100, ...encodeValue(1.5, 'f32'), 7, 8, 9], 500);
    const entries = [
      E({ reg: 0, name: 'Temp', unit: '°C', scale: 0.1, plot: true }),
      E({ reg: 1, name: 'Flow', type: 'f32', plot: true }),
      E({ reg: 3, name: 'Hidden', plot: false }),
      E({ reg: 4, name: 'Text', type: 'ascii', plot: true }),
    ];
    const out = collectSamples(rj, s, entries, 400);
    expect(out.map((x) => [x.key, x.name, x.value, x.unit])).toEqual([
      ['1:holding:0', 'Temp', 10, '°C'],
      ['1:holding:1', 'Flow', 1.5, undefined],
    ]);
    expect(out[0]!.t).toBe(500);
  });

  it('skips stale or never-read registers, including a value split across two chunks', () => {
    const s = new PollStore(0, 6);
    s.apply(0, [1, 2], 100); // read in an earlier cycle
    s.apply(2, [3, 4], 900); // this cycle
    const entries = [
      E({ reg: 0, name: 'old', plot: true }),
      E({ reg: 3, name: 'fresh', plot: true }),
      E({ reg: 5, name: 'never', plot: true }),
      E({ reg: 1, name: 'half', type: 'u32', plot: true }), // regs 1 (stale) + 2 (fresh)
    ];
    expect(collectSamples(rj, s, entries, 800).map((x) => x.name)).toEqual(['fresh']);
  });

  it('skips NaN/Infinity and uses the newest timestamp of a multi-register value', () => {
    const s = new PollStore(0, 6);
    s.apply(0, [0x7fc0, 0], 10); // NaN
    s.apply(2, [0x0000, 0x3fc0], 20); // 1.5 as f32 CDAB? just a finite value
    const out = collectSamples(
      rj,
      s,
      [
        E({ reg: 0, name: 'nan', type: 'f32', plot: true }),
        E({ reg: 2, name: 'ok', type: 'f32', wordOrder: 'CDAB', plot: true }),
      ],
      0,
    );
    expect(out.map((x) => x.name)).toEqual(['ok']);
    expect(out[0]!.t).toBe(20);
  });

  it('is empty without a map', () => {
    expect(collectSamples(rj, new PollStore(0, 6), [], 0)).toEqual([]);
  });
});

describe('collectSamples: no floating-point noise', () => {
  it('scaled values are clean numbers', () => {
    const rj2 = resolveJob({ ...defaultJob(), id: 'j', start: 0, count: 1 });
    const s = new PollStore(0, 1);
    s.apply(0, [1198], 5);
    expect(collectSamples(rj2, s, [E({ scale: 0.1, plot: true })], 0)[0]!.value).toBe(119.8);
  });
});
