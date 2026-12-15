import { describe, expect, it, vi } from 'vitest';
import { SerialTransport, portLabel, READ_BUFFER_SIZE } from '../src/transport/serial';
import { DEFAULT_BUS } from '../src/transport/types';
import type { RxChunk, TransportCloseInfo } from '../src/transport/transport';
import { FakeSerialPort, asSerialPort, tick } from './helpers/fakeSerialPort';

async function opened(port = new FakeSerialPort(), bus = { ...DEFAULT_BUS }) {
  const t = new SerialTransport(asSerialPort(port));
  const rx: RxChunk[] = [];
  const closes: TransportCloseInfo[] = [];
  const errors: Error[] = [];
  t.onData((c) => rx.push(c));
  t.onClose((i) => closes.push(i));
  t.onError((e) => errors.push(e));
  await t.open(bus);
  return { t, port, rx, closes, errors };
}

describe('SerialTransport', () => {
  it('opens with the bus settings', async () => {
    const { port, t } = await opened(undefined, {
      baudRate: 19200,
      dataBits: 7,
      parity: 'even',
      stopBits: 2,
      interFrameMs: null,
    });
    expect(port.openOptions).toMatchObject({
      baudRate: 19200,
      dataBits: 7,
      parity: 'even',
      stopBits: 2,
      bufferSize: READ_BUFFER_SIZE,
    });
    expect(t.isOpen).toBe(true);
    await t.close();
  });

  it('emits received chunks with timestamps', async () => {
    const { t, port, rx } = await opened();
    port.push(Uint8Array.of(1, 2, 3));
    port.push(Uint8Array.of(4));
    await tick(5);
    expect(rx.map((c) => [...c.bytes])).toEqual([[1, 2, 3], [4]]);
    expect(rx[1]!.t).toBeGreaterThanOrEqual(rx[0]!.t);
    await t.close();
  });

  it('writes bytes in order and does not interleave concurrent writes', async () => {
    const { t, port } = await opened();
    await Promise.all([
      t.write(Uint8Array.of(1, 1)),
      t.write(Uint8Array.of(2, 2)),
      t.write(Uint8Array.of(3, 3)),
    ]);
    expect(port.written.map((w) => [...w])).toEqual([
      [1, 1],
      [2, 2],
      [3, 3],
    ]);
    await t.close();
  });

  it('does not let the caller mutate bytes after write()', async () => {
    const { t, port } = await opened();
    const buf = Uint8Array.of(9, 9);
    const p = t.write(buf);
    buf[0] = 0;
    await p;
    expect([...port.written[0]!]).toEqual([9, 9]);
    await t.close();
  });

  it('loopback echo works end to end', async () => {
    const port = new FakeSerialPort();
    port.loopback = true;
    const { t, rx } = await opened(port);
    await t.write(Uint8Array.of(0x01, 0x03));
    await tick(5);
    expect(rx.flatMap((c) => [...c.bytes])).toEqual([1, 3]);
    await t.close();
  });

  it('setBreak toggles the break signal, ordered with writes', async () => {
    const { t, port } = await opened();
    const order: string[] = [];
    const origSignals = port.setSignals.bind(port);
    port.setSignals = async (s) => {
      order.push(s.break ? 'break-on' : 'break-off');
      return origSignals(s);
    };
    await Promise.all([t.write(Uint8Array.of(1)), t.setBreak(5), t.write(Uint8Array.of(2))]);
    expect(port.signals).toEqual([{ break: true }, { break: false }]);
    expect(order).toEqual(['break-on', 'break-off']);
    expect(port.written).toHaveLength(2);
    await t.close();
  });

  it('close() releases locks, closes the port once and reports "closed"', async () => {
    const { t, port, closes } = await opened();
    port.push(Uint8Array.of(1));
    await tick(2);
    await t.close();
    expect(port.closeCalls).toBe(1);
    expect(port.readable).toBeNull();
    expect(closes).toEqual([{ reason: 'closed' }]);
    expect(t.isOpen).toBe(false);
    await t.close(); // idempotent
    expect(port.closeCalls).toBe(1);
    expect(closes).toHaveLength(1);
  });

  it('can be reopened after close', async () => {
    const { t, port, rx } = await opened();
    await t.close();
    await t.open({ ...DEFAULT_BUS });
    port.push(Uint8Array.of(5));
    await tick(5);
    expect(rx.map((c) => [...c.bytes])).toEqual([[5]]);
    await t.close();
  });

  it('survives a recoverable line error and keeps reading', async () => {
    const { t, port, rx, errors, closes } = await opened();
    port.push(Uint8Array.of(1));
    await tick(2);
    port.recoverableError();
    await tick(5);
    port.push(Uint8Array.of(2));
    await tick(5);
    expect(errors).toHaveLength(1);
    expect(errors[0]!.message).toMatch(/framing/);
    expect(rx.map((c) => [...c.bytes])).toEqual([[1], [2]]);
    expect(closes).toHaveLength(0);
    expect(t.isOpen).toBe(true);
    await t.close();
  });

  it('handles an unplug: releases locks, closes the port, reports "lost" once', async () => {
    const { t, port, closes } = await opened();
    port.unplug();
    await tick(10);
    expect(closes).toHaveLength(1);
    expect(closes[0]!.reason).toBe('lost');
    expect(t.isOpen).toBe(false);
    expect(port.closeCalls).toBeGreaterThanOrEqual(1);
    await expect(t.write(Uint8Array.of(1))).rejects.toThrow(/not open/);
    await t.close(); // no throw, no second event
    expect(closes).toHaveLength(1);
  });

  it('a failed write rejects but later writes still work', async () => {
    const { t, port } = await opened();
    const origWritable = port.writable!;
    const failing = new WritableStream<Uint8Array>({
      write() {
        throw new Error('bus fault');
      },
    });
    port.writable = failing;
    await expect(t.write(Uint8Array.of(1))).rejects.toThrow(/bus fault/);
    port.writable = origWritable;
    await expect(t.write(Uint8Array.of(2))).resolves.toBeUndefined();
    await t.close();
  });

  it('propagates open() failures and stays closed', async () => {
    const port = new FakeSerialPort();
    port.failOpen = new DOMException('busy', 'InvalidStateError');
    const t = new SerialTransport(asSerialPort(port));
    await expect(t.open({ ...DEFAULT_BUS })).rejects.toThrow(/busy/);
    expect(t.isOpen).toBe(false);
    await t.close();
  });

  it('refuses a double open', async () => {
    const { t } = await opened();
    await expect(t.open({ ...DEFAULT_BUS })).rejects.toThrow(/already open/);
    await t.close();
  });

  it('uses the injected clock for chunk timestamps', async () => {
    const port = new FakeSerialPort();
    const now = vi.fn(() => 1234.5);
    const t = new SerialTransport(asSerialPort(port), now);
    const rx: RxChunk[] = [];
    t.onData((c) => rx.push(c));
    await t.open({ ...DEFAULT_BUS });
    port.push(Uint8Array.of(1));
    await tick(5);
    expect(rx[0]!.t).toBe(1234.5);
    await t.close();
  });
});

describe('portLabel', () => {
  it('formats USB ids and falls back for non-USB ports', () => {
    expect(
      portLabel(asSerialPort(new FakeSerialPort({ usbVendorId: 0x403, usbProductId: 0x6001 }))),
    ).toBe('USB 0403:6001');
    expect(portLabel(asSerialPort(new FakeSerialPort({})))).toBe('Serial port');
  });
});
