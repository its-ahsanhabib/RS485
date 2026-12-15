import { describe, expect, it, vi } from 'vitest';
import { composePayload } from '../src/modes/terminal/compose';
import { BYTES_PER_LINE, TerminalLog } from '../src/modes/terminal/terminalLog';
import { formatHex } from '../src/util/hex';

describe('composePayload', () => {
  it('hex + Modbus CRC', () => {
    const r = composePayload({
      format: 'hex',
      text: '01 03 00 00 00 0A',
      eol: 'none',
      checksum: 'crc16-modbus',
    });
    expect(r.error).toBeNull();
    expect(formatHex(r.bytes)).toBe('01 03 00 00 00 0A C5 CD');
  });

  it('accepts the tolerant hex forms', () => {
    for (const text of ['0x01,0x03', '0103', '01 03']) {
      expect(
        formatHex(composePayload({ format: 'hex', text, eol: 'none', checksum: 'none' }).bytes),
      ).toBe('01 03');
    }
  });

  it('ASCII with CRLF', () => {
    const r = composePayload({ format: 'ascii', text: 'AT', eol: 'crlf', checksum: 'none' });
    expect(formatHex(r.bytes)).toBe('41 54 0D 0A');
  });

  it('puts the checksum before the line ending', () => {
    const r = composePayload({
      format: 'hex',
      text: '01 03 00 00 00 01',
      eol: 'crlf',
      checksum: 'lrc',
    });
    expect(formatHex(r.bytes)).toBe('01 03 00 00 00 01 FB 0D 0A');
  });

  it.each([
    ['cr', '0D'],
    ['lf', '0A'],
  ] as const)('eol %s', (eol, hex) => {
    expect(
      formatHex(composePayload({ format: 'ascii', text: 'x', eol, checksum: 'none' }).bytes),
    ).toBe(`78 ${hex}`);
  });

  it('empty input sends nothing, not a bare CRC or line ending', () => {
    const r = composePayload({ format: 'hex', text: '  ', eol: 'crlf', checksum: 'crc16-modbus' });
    expect(r).toEqual({ bytes: new Uint8Array(0), error: null });
  });

  it('propagates parse errors', () => {
    expect(
      composePayload({ format: 'hex', text: '01 zz', eol: 'none', checksum: 'none' }).error,
    ).toMatch(/zz/);
    expect(
      composePayload({ format: 'ascii', text: '\\q', eol: 'none', checksum: 'none' }).error,
    ).toMatch(/escape/);
  });
});

describe('TerminalLog', () => {
  const make = (cap = 5) => new TerminalLog(cap, () => 1_000_000);

  it('records direction, time and bytes', () => {
    const log = make();
    log.addBytes('tx', Uint8Array.of(1, 2), 10);
    log.addBytes('rx', Uint8Array.of(3), 12.5);
    expect(log.length).toBe(2);
    expect(log.at(0)).toMatchObject({ kind: 'tx', t: 10, wallMs: 1_000_010, cont: false });
    expect(log.at(1)).toMatchObject({ kind: 'rx', wallMs: 1_000_012.5 });
    expect([...log.at(0)!.bytes]).toEqual([1, 2]);
  });

  it('splits long chunks into fixed-size lines', () => {
    const log = new TerminalLog(100, () => 0);
    log.addBytes('rx', new Uint8Array(BYTES_PER_LINE * 2 + 5).fill(7), 1);
    expect(log.length).toBe(3);
    expect([0, 1, 2].map((i) => log.at(i)!.bytes.length)).toEqual([
      BYTES_PER_LINE,
      BYTES_PER_LINE,
      5,
    ]);
    expect([0, 1, 2].map((i) => log.at(i)!.cont)).toEqual([false, true, true]);
  });

  it('ignores empty chunks', () => {
    const log = make();
    log.addBytes('rx', new Uint8Array(0), 1);
    expect(log.length).toBe(0);
  });

  it('is a ring buffer: oldest lines are dropped at capacity', () => {
    const log = make(3);
    for (let i = 0; i < 10; i++) log.addBytes('rx', Uint8Array.of(i), i);
    expect(log.length).toBe(3);
    expect(log.totalAdded).toBe(10);
    expect([0, 1, 2].map((i) => log.at(i)!.bytes[0])).toEqual([7, 8, 9]);
  });

  it('holds 50,000 lines by default and drops beyond that', () => {
    const log = new TerminalLog(undefined, () => 0);
    expect(log.capacity).toBe(50_000);
    for (let i = 0; i < 50_010; i++) log.addBytes('rx', Uint8Array.of(i & 0xff), i);
    expect(log.length).toBe(50_000);
    expect(log.at(0)!.seq).toBe(10);
  });

  it('notice lines carry text', () => {
    const log = make();
    log.addNotice('error', 'boom', 3);
    expect(log.at(0)).toMatchObject({ kind: 'error', text: 'boom' });
  });

  it('pause freezes the visible count while capture continues', () => {
    const log = make(100);
    for (let i = 0; i < 4; i++) log.addBytes('rx', Uint8Array.of(i), i);
    const frozen = log.totalAdded;
    for (let i = 0; i < 6; i++) log.addBytes('rx', Uint8Array.of(i), i);
    expect(log.visibleLength(frozen)).toBe(4);
    expect(log.visibleLength(null)).toBe(10);
  });

  it('frozen count shrinks as frozen lines are evicted, never goes negative', () => {
    const log = make(5);
    for (let i = 0; i < 5; i++) log.addBytes('rx', Uint8Array.of(i), i);
    const frozen = log.totalAdded; // 5
    for (let i = 0; i < 3; i++) log.addBytes('rx', Uint8Array.of(i), i);
    expect(log.visibleLength(frozen)).toBe(2);
    for (let i = 0; i < 20; i++) log.addBytes('rx', Uint8Array.of(i), i);
    expect(log.visibleLength(frozen)).toBe(0);
  });

  it('clear empties the view even while paused', () => {
    const log = make(100);
    log.addBytes('rx', Uint8Array.of(1), 1);
    log.clear();
    expect(log.length).toBe(0);
    expect(log.visibleLength(log.totalAdded)).toBe(0);
    log.addBytes('rx', Uint8Array.of(2), 2);
    expect(log.visibleLength(log.totalAdded - 1)).toBe(0);
  });

  it('notifies subscribers', () => {
    const log = make();
    const cb = vi.fn();
    const off = log.subscribe(cb);
    log.addBytes('tx', Uint8Array.of(1), 1);
    log.clear();
    off();
    log.addBytes('tx', Uint8Array.of(1), 1);
    expect(cb).toHaveBeenCalledTimes(2);
  });
});
