import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MockTransport } from '../src/transport/mock';
import { ModbusSlaveSim } from '../src/transport/modbusSlaveSim';
import { appendChecksum } from '../src/crc';
import { DEFAULT_BUS } from '../src/transport/types';
import { formatHex, parseHex } from '../src/util/hex';
import type { RxChunk } from '../src/transport/transport';

const frame = (hex: string) => appendChecksum(parseHex(hex).bytes, 'crc16-modbus');
const hexOf = (b: Uint8Array | null) => (b ? formatHex(b) : null);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function collect(t: MockTransport) {
  const chunks: RxChunk[] = [];
  t.onData((c) => chunks.push(c));
  return chunks;
}

describe('MockTransport loopback', () => {
  it('echoes written bytes back', async () => {
    const t = new MockTransport({ mode: 'loopback', latencyMs: 1 });
    const rx = collect(t);
    await t.open({ ...DEFAULT_BUS });
    await t.write(Uint8Array.of(1, 2, 3));
    expect(rx).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2);
    expect(rx).toHaveLength(1);
    expect([...rx[0]!.bytes]).toEqual([1, 2, 3]);
    expect(typeof rx[0]!.t).toBe('number');
  });

  it('keeps the order of consecutive writes', async () => {
    const t = new MockTransport({ latencyMs: 1 });
    const rx = collect(t);
    await t.open({ ...DEFAULT_BUS });
    await t.write(Uint8Array.of(1));
    await t.write(Uint8Array.of(2));
    await vi.advanceTimersByTimeAsync(5);
    expect(rx.map((c) => c.bytes[0])).toEqual([1, 2]);
  });

  it('can split the echo into chunks', async () => {
    const t = new MockTransport({ latencyMs: 1, chunkSize: 2 });
    const rx = collect(t);
    await t.open({ ...DEFAULT_BUS });
    await t.write(Uint8Array.of(1, 2, 3, 4, 5));
    await vi.advanceTimersByTimeAsync(5);
    expect(rx.map((c) => [...c.bytes])).toEqual([[1, 2], [3, 4], [5]]);
  });

  it('copies written bytes (later mutation does not alter what was sent)', async () => {
    const t = new MockTransport({ latencyMs: 1 });
    const rx = collect(t);
    await t.open({ ...DEFAULT_BUS });
    const buf = Uint8Array.of(7, 7);
    await t.write(buf);
    buf[0] = 0;
    await vi.advanceTimersByTimeAsync(5);
    expect([...rx[0]!.bytes]).toEqual([7, 7]);
    expect([...t.written[0]!]).toEqual([7, 7]);
  });

  it('rejects writes when closed and stops delivering after close', async () => {
    const t = new MockTransport({ latencyMs: 5 });
    const rx = collect(t);
    await expect(t.write(Uint8Array.of(1))).rejects.toThrow(/not open/);
    await t.open({ ...DEFAULT_BUS });
    await t.write(Uint8Array.of(1));
    await t.close();
    await vi.advanceTimersByTimeAsync(20);
    expect(rx).toHaveLength(0);
    expect(t.isOpen).toBe(false);
    await t.close(); // idempotent
  });

  it('reports close reasons', async () => {
    const t = new MockTransport();
    const reasons: string[] = [];
    t.onClose((i) => reasons.push(i.reason));
    await t.open({ ...DEFAULT_BUS });
    t.simulateUnplug();
    await t.open({ ...DEFAULT_BUS });
    await t.close();
    expect(reasons).toEqual(['lost', 'closed']);
  });

  it('records breaks and emits line errors', async () => {
    const t = new MockTransport();
    const errs: string[] = [];
    t.onError((e) => errs.push(e.message));
    await t.open({ ...DEFAULT_BUS });
    await t.setBreak(12);
    t.simulateLineError('ParityError');
    expect(t.breaks).toEqual([12]);
    expect(errs).toEqual(['ParityError']);
  });
});

describe('ModbusSlaveSim', () => {
  const slave = () => new ModbusSlaveSim({ unitId: 1, demoData: false });

  it('FC03 reads holding registers', () => {
    const s = slave();
    s.holding[0] = 0x1234;
    s.holding[1] = 0xabcd;
    expect(hexOf(s.handle(frame('01 03 00 00 00 02')))).toBe(
      formatHex(frame('01 03 04 12 34 AB CD')),
    );
  });

  it('FC04 reads input registers', () => {
    const s = slave();
    s.input[5] = 7;
    expect(hexOf(s.handle(frame('01 04 00 05 00 01')))).toBe(formatHex(frame('01 04 02 00 07')));
  });

  it('FC01/FC02 pack bits LSB first', () => {
    const s = slave();
    [0, 2, 9].forEach((i) => (s.coils[i] = 1));
    expect(hexOf(s.handle(frame('01 01 00 00 00 0A')))).toBe(formatHex(frame('01 01 02 05 02')));
    s.discrete[1] = 1;
    expect(hexOf(s.handle(frame('01 02 00 00 00 03')))).toBe(formatHex(frame('01 02 01 02')));
  });

  it('FC05 and FC06 write and echo', () => {
    const s = slave();
    expect(hexOf(s.handle(frame('01 05 00 0A FF 00')))).toBe(formatHex(frame('01 05 00 0A FF 00')));
    expect(s.coils[10]).toBe(1);
    expect(hexOf(s.handle(frame('01 06 00 01 12 34')))).toBe(formatHex(frame('01 06 00 01 12 34')));
    expect(s.holding[1]).toBe(0x1234);
  });

  it('FC05 with an invalid value is exception 03', () => {
    expect(hexOf(slave().handle(frame('01 05 00 0A 12 34')))).toBe(formatHex(frame('01 85 03')));
  });

  it('FC0F and FC10 write multiple', () => {
    const s = slave();
    expect(hexOf(s.handle(frame('01 0F 00 00 00 0A 02 55 01')))).toBe(
      formatHex(frame('01 0F 00 00 00 0A')),
    );
    expect(s.coils[0]).toBe(1);
    expect(s.coils[1]).toBe(0);
    expect(s.coils[8]).toBe(1);
    expect(hexOf(s.handle(frame('01 10 00 02 00 02 04 00 0A 01 02')))).toBe(
      formatHex(frame('01 10 00 02 00 02')),
    );
    expect([s.holding[2], s.holding[3]]).toEqual([10, 0x0102]);
  });

  it('FC17 writes then reads', () => {
    const s = slave();
    s.holding[0] = 99;
    const req = frame('01 17 00 00 00 02 00 01 00 01 02 BE EF');
    expect(hexOf(s.handle(req))).toBe(formatHex(frame('01 17 04 00 63 BE EF')));
  });

  it('answers exceptions', () => {
    const s = slave();
    expect(hexOf(s.handle(frame('01 2B 00')))).toBe(formatHex(frame('01 AB 01'))); // illegal function
    expect(hexOf(s.handle(frame('01 03 FF FF 00 02')))).toBe(formatHex(frame('01 83 02'))); // address
    expect(hexOf(s.handle(frame('01 03 00 00 00 00')))).toBe(formatHex(frame('01 83 03'))); // count 0
    expect(hexOf(s.handle(frame('01 03 00 00 00 7E')))).toBe(formatHex(frame('01 83 03'))); // 126 > 125
    expect(hexOf(s.handle(frame('01 10 00 00 00 02 03 00 01 02')))).toBe(
      formatHex(frame('01 90 03')),
    ); // byte count mismatch
  });

  it('stays silent for bad CRC, wrong unit and short frames', () => {
    const s = slave();
    const bad = frame('01 03 00 00 00 01');
    bad[bad.length - 1] = ~bad[bad.length - 1]! & 0xff;
    expect(s.handle(bad)).toBeNull();
    expect(s.handle(frame('02 03 00 00 00 01'))).toBeNull();
    expect(s.handle(Uint8Array.of(1, 3))).toBeNull();
  });

  it('executes broadcast writes without answering', () => {
    const s = slave();
    expect(s.handle(frame('00 06 00 07 00 2A'))).toBeNull();
    expect(s.holding[7]).toBe(42);
  });

  it('generators override memory until written', () => {
    const s = new ModbusSlaveSim({ demoData: false });
    s.holdingGenerators.set(3, () => 1234.6);
    expect(hexOf(s.handle(frame('01 03 00 03 00 01')))).toBe(formatHex(frame('01 03 02 04 D3')));
    s.handle(frame('01 06 00 03 00 05'));
    expect(hexOf(s.handle(frame('01 03 00 03 00 01')))).toBe(formatHex(frame('01 03 02 00 05')));
  });

  it('demo data has a moving sine on holding 0', () => {
    let now = 0;
    const s = new ModbusSlaveSim({ now: () => now });
    const read = () => {
      const r = s.handle(frame('01 03 00 00 00 01'))!;
      return (r[3]! << 8) | r[4]!;
    };
    const a = read();
    now = 2500; // quarter period -> peak
    const b = read();
    expect(a).toBe(2000);
    expect(b).toBe(3000);
    // and a stable counter pattern elsewhere
    expect(hexOf(s.handle(frame('01 03 00 0A 00 01')))).toBe(formatHex(frame('01 03 02 00 0A')));
  });
});

describe('MockTransport modbus mode', () => {
  it('answers a request with a valid response after the latency', async () => {
    const t = new MockTransport({ mode: 'modbus', latencyMs: 3 });
    const rx = collect(t);
    await t.open({ ...DEFAULT_BUS });
    await t.write(frame('01 03 00 0A 00 02'));
    await vi.advanceTimersByTimeAsync(4);
    expect(rx).toHaveLength(1);
    expect(formatHex(rx[0]!.bytes)).toBe(formatHex(frame('01 03 04 00 0A 00 0B')));
  });

  it('does not answer a request with a bad CRC', async () => {
    const t = new MockTransport({ mode: 'modbus', latencyMs: 1 });
    const rx = collect(t);
    await t.open({ ...DEFAULT_BUS });
    await t.write(parseHex('01 03 00 00 00 01 00 00').bytes);
    await vi.advanceTimersByTimeAsync(10);
    expect(rx).toHaveLength(0);
  });
});
