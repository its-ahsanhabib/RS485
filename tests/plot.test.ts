import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_SERIES, SeriesStore, type PlotSample } from '../src/modes/plot/seriesStore';
import { extractSamples, seriesKey } from '../src/modes/plot/extract';
import { plotToCsv } from '../src/modes/plot/csv';
import { buildReplayStore } from '../src/modes/plot/replay';
import { SnifferPipeline, type SniffFrame } from '../src/modes/sniffer/pipeline';
import { toCaptureFrame } from '../src/modes/sniffer/recorder';
import { ModbusSlaveSim } from '../src/transport/modbusSlaveSim';
import { DEFAULT_BUS } from '../src/transport/types';
import { encodeValue } from '../src/decode/dataTypes';
import { appendChecksum } from '../src/crc';
import { parseHex } from '../src/util/hex';
import { validateDocument } from '../src/store/exportImport';
import type { Capture, RegisterMapEntry } from '../src/store/types';

const S = (key: string, value: number, unit = '', name = key): PlotSample => ({
  key,
  name,
  unit,
  value,
});
const E = (p: Partial<RegisterMapEntry>): RegisterMapEntry => ({
  slave: 1,
  table: 'holding',
  reg: 0,
  name: 'x',
  type: 'u16',
  plot: true,
  ...p,
});
const F = (hex: string) => appendChecksum(parseHex(hex).bytes, 'crc16-modbus');

describe('SeriesStore', () => {
  it('stores rows, assigns colour slots in first-seen order and keeps them', () => {
    const s = new SeriesStore(10);
    s.addBatch(100, [S('a', 1, 'V'), S('b', 2, 'A')]);
    s.addBatch(101, [S('b', 3, 'A'), S('c', 9)]);
    expect(s.meta.map((m) => [m.key, m.slot, m.unit])).toEqual([
      ['a', 0, 'V'],
      ['b', 1, 'A'],
      ['c', 2, ''],
    ]);
    expect(s.rows).toBe(2);
    expect([s.valueAt(0, 0), s.valueAt(0, 1)]).toEqual([1, null]); // 'a' missing in row 1: a gap
    expect([s.valueAt(2, 0), s.valueAt(2, 1)]).toEqual([null, 9]); // 'c' appeared later
    expect(s.last(1)).toBe(3);
    expect(s.firstX).toBe(100);
    expect(s.lastX).toBe(101);
  });

  it('colour follows the series, not its rank: hiding or reordering never repaints', () => {
    const s = new SeriesStore(10);
    s.addBatch(1, [S('a', 1), S('b', 1), S('c', 1)]);
    s.addBatch(2, [S('c', 1)]); // a and b stop reporting
    expect(s.meta.find((m) => m.key === 'c')!.slot).toBe(2);
  });

  it('never invents a 9th colour: extra series are reported and their data is not kept', () => {
    const s = new SeriesStore(10);
    s.addBatch(
      1,
      Array.from({ length: 10 }, (_, i) => S(`k${i}`, i, '', `Series ${i}`)),
    );
    expect(s.meta).toHaveLength(MAX_SERIES);
    expect([...s.overflow]).toEqual(['Series 8', 'Series 9']);
    expect(s.meta.map((m) => m.slot)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it('ignores non-finite values and empty batches; X stays strictly increasing', () => {
    const s = new SeriesStore(10);
    s.addBatch(5, [S('a', NaN), S('b', Infinity)]);
    expect(s.rows).toBe(0);
    s.addBatch(5, [S('a', 1)]);
    s.addBatch(5, [S('a', 2)]); // same timestamp
    s.addBatch(4, [S('a', 3)]); // going backwards
    const xs = [0, 1, 2].map((r) => s.xAt(r));
    expect(xs[0]).toBe(5);
    expect(xs[1]! > xs[0]! && xs[2]! > xs[1]!).toBe(true);
    expect(xs[2]! - xs[0]!).toBeLessThan(1e-3);
  });

  it('is a ring: the oldest rows are dropped at capacity, across many compactions', () => {
    const s = new SeriesStore(100);
    for (let i = 0; i < 1234; i++) s.addBatch(i, [S('a', i), S('b', -i)]);
    expect(s.rows).toBe(100);
    expect(s.dropped).toBe(1134);
    expect(s.firstX).toBe(1134);
    expect(s.lastX).toBe(1233);
    for (let r = 0; r < 100; r++) {
      expect(s.xAt(r)).toBe(1134 + r);
      expect(s.valueAt(0, r)).toBe(1134 + r);
      expect(s.valueAt(1, r)).toBe(-(1134 + r));
    }
  });

  it('lowerBound / nearestRow find rows by time', () => {
    const s = new SeriesStore(50);
    for (let i = 0; i < 20; i++) s.addBatch(10 + i * 0.5, [S('a', i)]);
    expect(s.lowerBound(0)).toBe(0);
    expect(s.lowerBound(10)).toBe(0);
    expect(s.lowerBound(10.25)).toBe(1);
    expect(s.lowerBound(14.5)).toBe(9);
    expect(s.lowerBound(1000)).toBe(20);
    expect(s.nearestRow(10.2)).toBe(0);
    expect(s.nearestRow(10.3)).toBe(1);
    expect(s.nearestRow(999)).toBe(19);
    expect(new SeriesStore(5).nearestRow(1)).toBe(-1);
  });

  it('columns(): dense series are zero-copy views, series with gaps get null for missing values', () => {
    const s = new SeriesStore(50);
    s.addBatch(1, [S('a', 1), S('b', 10)]);
    s.addBatch(2, [S('a', 2), S('b', 20)]);
    s.addBatch(3, [S('a', 3)]); // b has a gap
    const c = s.columns(0, 3, [0, 1]);
    expect(c.xs).toBeInstanceOf(Float64Array);
    expect(c.ys[0]).toBeInstanceOf(Float64Array); // no copy for the dense series
    expect([...(c.ys[0] as Float64Array)]).toEqual([1, 2, 3]);
    expect(c.ys[1]).toEqual([10, 20, null]);
    const part = s.columns(1, 3, [0]);
    expect([...part.xs]).toEqual([2, 3]);
    expect([...(part.ys[0] as Float64Array)]).toEqual([2, 3]);
    // zero-copy: every view is a window onto the store's own memory
    expect((c.ys[0] as Float64Array).buffer).toBe((part.ys[0] as Float64Array).buffer);
  });

  it('a series that starts late is gapped from the beginning', () => {
    const s = new SeriesStore(50);
    s.addBatch(1, [S('a', 1)]);
    s.addBatch(2, [S('a', 2), S('b', 5)]);
    expect(s.columns(0, 2, [1]).ys[0]).toEqual([null, 5]);
  });

  it('clear() resets everything', () => {
    const s = new SeriesStore(10);
    s.addBatch(1, [S('a', 1)]);
    const v = s.seriesVersion;
    s.clear();
    expect(s.rows).toBe(0);
    expect(s.meta).toHaveLength(0);
    expect(s.seriesVersion).toBeGreaterThan(v);
    s.addBatch(5, [S('z', 1)]);
    expect(s.meta[0]).toMatchObject({ key: 'z', slot: 0 });
  });

  describe('performance target: 8 series × 10 Hz for 10 minutes', () => {
    it('appending, windowing and handing data to the chart stay far below a frame budget', () => {
      const s = new SeriesStore(); // default capacity
      const keys = Array.from({ length: 8 }, (_, i) => `s${i}`);
      const t0 = 1.7e9;
      const batch = (i: number) => keys.map((k, j) => S(k, Math.sin(i / 20 + j) * 100, 'V'));

      const a = performance.now();
      for (let i = 0; i < 6000; i++) s.addBatch(t0 + i * 0.1, batch(i)); // 10 minutes of history
      const fill = performance.now() - a;
      expect(s.rows).toBe(6000);
      expect(s.dropped).toBe(0);
      expect(fill / 6000).toBeLessThan(0.2); // ms per batch (measured far lower; generous for CI)

      // live: one more batch per 100 ms, and per tick the chart gets the visible window
      const idx = keys.map((_, i) => i);
      let worst = 0;
      for (let i = 6000; i < 6600; i++) {
        const t = performance.now();
        s.addBatch(t0 + i * 0.1, batch(i));
        const r0 = Math.max(0, s.lowerBound(t0 + i * 0.1 - 600) - 1); // the 10-minute window
        const cols = s.columns(r0, s.rows, idx);
        expect(cols.xs.length).toBeGreaterThan(5000);
        worst = Math.max(worst, performance.now() - t);
      }
      expect(worst).toBeLessThan(25); // never close to a 33 ms frame
    });

    it('a full 100,000-row store still slides without trouble', () => {
      const s = new SeriesStore();
      const t = performance.now();
      for (let i = 0; i < 230_000; i++) s.addBatch(i * 0.1, [S('a', i), S('b', -i)]);
      expect(performance.now() - t).toBeLessThan(2000);
      expect(s.rows).toBe(100_000);
      expect(s.dropped).toBe(130_000);
      expect(s.valueAt(0, 99_999)).toBe(229_999);
    });
  });
});

describe('extractSamples', () => {
  const fields = {
    startAddress: 10,
    table: 'holding',
    registers: [100, 0x4348, 0x0000, 7, 0x4142],
  };
  const map = [
    E({ reg: 10, name: 'Temp', unit: '°C', scale: 0.1 }),
    E({ reg: 11, name: 'Volts', type: 'f32', unit: 'V' }), // 0x4348 0x0000 = 200.0
    E({ reg: 13, name: 'Count', plot: false }),
    E({ reg: 14, name: 'Label', type: 'ascii' }), // text: not plottable
    E({ reg: 20, name: 'Elsewhere' }),
    E({ reg: 10, slave: 2, name: 'Other slave' }),
    E({ reg: 10, table: 'input', name: 'Other table' }),
  ];

  it('decodes only plot-marked, numeric entries of this slave and table that fit inside the response', () => {
    const out = extractSamples(1, fields, map);
    expect(out.map((o) => [o.key, o.name, o.unit, o.value])).toEqual([
      ['1:holding:10', 'Temp', '°C', 10],
      ['1:holding:11', 'Volts', 'V', 200],
    ]);
  });

  it('an entry that sticks out of the response is skipped; bits work for coil tables', () => {
    expect(
      extractSamples(1, { startAddress: 10, table: 'holding', registers: [1, 0x4348] }, [
        E({ reg: 11, type: 'f32' }),
      ]),
    ).toEqual([]);
    const bits = extractSamples(1, { startAddress: 0, table: 'coils', bits: [true, false, true] }, [
      E({ table: 'coils', reg: 2, name: 'Relay' }),
    ]);
    expect(bits).toEqual([{ key: '1:coils:2', name: 'Relay', unit: undefined, value: 1 }]);
  });

  it('an orphan response (no start address) or missing data yields nothing', () => {
    expect(extractSamples(1, { registers: [1, 2] }, map)).toEqual([]);
    expect(extractSamples(1, { startAddress: 0, table: 'holding' }, map)).toEqual([]);
    expect(extractSamples(1, null, map)).toEqual([]);
  });

  it('names an unnamed entry after its address', () => {
    expect(
      extractSamples(1, { startAddress: 0, table: 'holding', registers: [5] }, [
        E({ name: '' }),
      ])[0]!.name,
    ).toBe('holding 0');
    expect(seriesKey({ slave: 3, table: 'input', reg: 7 })).toBe('3:input:7');
  });

  it('every word order decodes consistently', () => {
    for (const order of ['ABCD', 'BADC', 'CDAB', 'DCBA'] as const) {
      const regs = encodeValue(12.5, 'f32', order);
      const out = extractSamples(1, { startAddress: 0, table: 'holding', registers: regs }, [
        E({ type: 'f32', wordOrder: order }),
      ]);
      expect(out[0]!.value).toBe(12.5);
    }
  });
});

describe('plotToCsv', () => {
  it('exports the visible rows and series, with empty cells for gaps', () => {
    const s = new SeriesStore(50);
    s.addBatch(1_700_000_000, [S('a', 1.5, 'V', 'Voltage'), S('b', 10, '', 'Count')]);
    s.addBatch(1_700_000_001, [S('a', 2.5, 'V', 'Voltage')]);
    s.addBatch(1_700_000_002, [S('a', 3.5, 'V', 'Voltage'), S('b', 30, '', 'Count')]);
    const all = plotToCsv(s, { x0: 0, x1: 2e9, series: [0, 1] })
      .trimEnd()
      .split('\r\n');
    expect(all[0]).toBe('time,t_s,Voltage (V),Count');
    expect(all[1]).toBe('2023-11-14T22:13:20.000Z,0.000,1.5,10');
    expect(all[2]).toBe('2023-11-14T22:13:21.000Z,1.000,2.5,');
    expect(all[3]).toBe('2023-11-14T22:13:22.000Z,2.000,3.5,30');
    // only the visible window and only the shown series
    const some = plotToCsv(s, { x0: 1_700_000_001, x1: 1_700_000_002, series: [0] })
      .trimEnd()
      .split('\r\n');
    expect(some).toEqual([
      'time,t_s,Voltage (V)',
      '2023-11-14T22:13:21.000Z,0.000,2.5',
      '2023-11-14T22:13:22.000Z,1.000,3.5',
    ]);
    expect(plotToCsv(s, { x0: 5e9, x1: 6e9, series: [0] })).toBe('time,t_s,Voltage (V)\r\n');
  });

  it('quotes names that contain commas or quotes', () => {
    const s = new SeriesStore(5);
    s.addBatch(1, [S('a', 1, 'V', 'Phase "A", L1')]);
    expect(plotToCsv(s, { x0: 0, x1: 10, series: [0] }).split('\r\n')[0]).toBe(
      'time,t_s,"Phase ""A"", L1 (V)"',
    );
  });
});

describe('ACCEPTANCE: replaying a saved capture reproduces the live plot', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('same series, colours, values and relative timing', () => {
    // A master polls slave 1 every 100 ms; the slave's holding registers carry a sine and a ramp.
    let simNow = 0;
    const slave = new ModbusSlaveSim({ unitId: 1, demoData: false, now: () => simNow });
    slave.holdingGenerators.set(0, () => 2000 + 1000 * Math.sin((2 * Math.PI * simNow) / 10_000));
    slave.holdingGenerators.set(1, () => (simNow / 100) % 500);
    slave.holdingGenerators.set(2, () => 0x4348); // float32 200.0 high word
    slave.holdingGenerators.set(3, () => 0);
    const map: RegisterMapEntry[] = [
      E({ reg: 0, name: 'Pressure', unit: 'kPa', scale: 0.1 }),
      E({ reg: 1, name: 'Ramp', unit: 'kPa' }),
      E({ reg: 2, name: 'Setpoint', type: 'f32', unit: 'kPa' }),
    ];

    const t0 = 5000; // performance.now() when sniffing started
    const wallOrigin = 1_765_000_000_123.456; // performance.timeOrigin
    const frames: SniffFrame[] = [];
    const decoded: Array<Record<string, unknown> | null> = [];
    const pipeline = new SnifferPipeline({
      bus: { ...DEFAULT_BUS },
      t0,
      onFrame: (f, d) => (frames.push(f), decoded.push(d)),
    });
    const req = F('01 03 00 00 00 04');
    for (let i = 0; i < 120; i++) {
      simNow = t0 + 100 + i * 100;
      pipeline.push(req, simNow);
      pipeline.push(slave.handle(req)!, simNow + 7);
    }
    pipeline.flush();
    expect(frames.filter((f) => f.kind === 'response')).toHaveLength(120);

    // LIVE path: what the app does per frame while sniffing
    const live = new SeriesStore();
    frames.forEach((f, i) => {
      if (f.kind !== 'response') return;
      const samples = extractSamples(f.slave!, decoded[i], map);
      if (samples.length) live.addBatch((wallOrigin + t0 + f.t) / 1000, samples);
    });

    // SAVED capture, exactly as the recorder stores it
    const capture: Capture = {
      id: 'c',
      name: 'Sniff',
      bus: { ...DEFAULT_BUS },
      startedAt: new Date(wallOrigin + t0).toISOString(), // millisecond precision, as in the file
      frames: frames.map((f, i) => toCaptureFrame(f, decoded[i] ?? null)),
    };
    expect(validateDocument({ schema: 'rs485kit/2', captures: [capture] })).toEqual([]);
    // REPLAY path: from the JSON text, with no port and no live state
    const replay = buildReplayStore(JSON.parse(JSON.stringify(capture)), map);

    expect(live.rows).toBe(120);
    expect(replay.rows).toBe(live.rows);
    expect(replay.meta).toEqual(live.meta); // same keys, names, units AND colour slots
    for (let s = 0; s < live.meta.length; s++) {
      for (let r = 0; r < live.rows; r++)
        expect(replay.valueAt(s, r), `series ${s} row ${r}`).toBe(live.valueAt(s, r));
    }
    // timing: identical spacing, and an absolute offset of at most the file's 1 ms resolution
    const offset = replay.xAt(0) - live.xAt(0);
    expect(Math.abs(offset)).toBeLessThan(0.0011);
    for (let r = 0; r < live.rows; r++) expect(replay.xAt(r) - live.xAt(r)).toBeCloseTo(offset, 5);
    // the data is the sine we generated
    const pressure = live.meta.findIndex((m) => m.name === 'Pressure');
    const vals = Array.from({ length: live.rows }, (_, r) => live.valueAt(pressure, r)!);
    expect(Math.max(...vals)).toBeGreaterThan(290);
    expect(Math.min(...vals)).toBeLessThan(110);
    // and both stores export the same CSV values
    const csv = (st: SeriesStore) =>
      plotToCsv(st, { x0: 0, x1: 4e9, series: [0, 1, 2] })
        .split('\r\n')
        .map((l) => l.split(',').slice(2).join(','));
    expect(csv(replay)).toEqual(csv(live));
  });

  it('a capture with no mapped values gives an empty plot, not an error', () => {
    const cap: Capture = {
      id: 'c',
      name: 'x',
      bus: { ...DEFAULT_BUS },
      startedAt: '2026-12-15T10:00:00.000Z',
      frames: [
        { t: 0, dir: 'bus', hex: '01 03 00 00 00 01 84 0A' },
        { t: 5, dir: 'bus', hex: 'ZZ' },
      ],
    };
    expect(buildReplayStore(cap, [E({})]).rows).toBe(0);
  });
});

describe('plotted values carry no floating-point noise', () => {
  it('0.1 × 1198 is 119.8, in extraction and in CSV', () => {
    const out = extractSamples(1, { startAddress: 0, table: 'holding', registers: [1198, 7] }, [
      E({ reg: 0, scale: 0.1 }),
      E({ reg: 1, scale: 0.1 }),
    ]);
    expect(out.map((o) => o.value)).toEqual([119.8, 0.7]);
    const s = new SeriesStore(5);
    s.addBatch(1, out);
    expect(plotToCsv(s, { x0: 0, x1: 5, series: [0, 1] }).split('\r\n')[1]).toBe(
      '1970-01-01T00:00:01.000Z,0.000,119.8,0.7',
    );
  });
});
