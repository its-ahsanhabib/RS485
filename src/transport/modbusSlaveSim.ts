import { crc16Modbus, crc16ModbusBytes, hasValidCrc16Modbus } from '../crc/crc16modbus';

/**
 * A small Modbus RTU slave used by the Demo port (and later the slave simulator mode).
 * Feed it one complete request frame; it returns the response frame, or null when a real
 * slave would stay silent (bad CRC, other unit id, broadcast).
 */
export class ModbusSlaveSim {
  unitId: number;
  readonly holding = new Uint16Array(65536);
  readonly input = new Uint16Array(65536);
  readonly coils = new Uint8Array(65536);
  readonly discrete = new Uint8Array(65536);
  /** Registers whose value is computed on every read (e.g. a sine wave). */
  readonly holdingGenerators = new Map<number, () => number>();
  readonly inputGenerators = new Map<number, () => number>();

  constructor(opts: { unitId?: number; demoData?: boolean; now?: () => number } = {}) {
    this.unitId = opts.unitId ?? 1;
    if (opts.demoData ?? true) this.seedDemoData(opts.now ?? (() => performance.now()));
  }

  /** Deterministic fill plus two moving signals on holding registers 0 and 1. */
  seedDemoData(now: () => number): void {
    for (let i = 0; i < 65536; i++) {
      this.holding[i] = i & 0xffff;
      this.input[i] = (1000 + i) & 0xffff;
      this.coils[i] = i % 2;
      this.discrete[i] = i % 3 === 0 ? 1 : 0;
    }
    const sine = (periodMs: number, phase: number) => () =>
      2000 + 1000 * Math.sin((2 * Math.PI * now()) / periodMs + phase);
    this.holdingGenerators.set(0, sine(10_000, 0));
    this.holdingGenerators.set(1, sine(10_000, Math.PI / 2));
  }

  handle(frame: Uint8Array): Uint8Array | null {
    if (frame.length < 4 || !hasValidCrc16Modbus(frame)) return null;
    const unit = frame[0]!;
    const broadcast = unit === 0;
    if (!broadcast && unit !== this.unitId) return null;
    const pdu = frame.subarray(1, frame.length - 2);
    const out = this.execute(pdu);
    if (broadcast) return null;
    const body = new Uint8Array(1 + out.length);
    body[0] = unit;
    body.set(out, 1);
    const crc = crc16ModbusBytes(body);
    const res = new Uint8Array(body.length + 2);
    res.set(body, 0);
    res.set(crc, body.length);
    return res;
  }

  private readHolding(a: number): number {
    const g = this.holdingGenerators.get(a);
    return g ? clamp16(g()) : this.holding[a]!;
  }
  private readInput(a: number): number {
    const g = this.inputGenerators.get(a);
    return g ? clamp16(g()) : this.input[a]!;
  }

  /** Returns the response PDU (function code first), or an exception PDU. */
  private execute(pdu: Uint8Array): Uint8Array {
    const fc = pdu[0]!;
    const exc = (code: number) => Uint8Array.of(fc | 0x80, code);
    const dv = new DataView(pdu.buffer, pdu.byteOffset, pdu.byteLength);
    const u16 = (o: number) => dv.getUint16(o, false);
    const inRange = (start: number, qty: number) => start + qty <= 65536;

    switch (fc) {
      case 0x01:
      case 0x02: {
        if (pdu.length !== 5) return exc(3);
        const start = u16(1);
        const qty = u16(3);
        if (qty < 1 || qty > 2000) return exc(3);
        if (!inRange(start, qty)) return exc(2);
        const src = fc === 0x01 ? this.coils : this.discrete;
        const bytes = Math.ceil(qty / 8);
        const res = new Uint8Array(2 + bytes);
        res[0] = fc;
        res[1] = bytes;
        for (let i = 0; i < qty; i++) if (src[start + i]) res[2 + (i >> 3)]! |= 1 << (i & 7);
        return res;
      }
      case 0x03:
      case 0x04: {
        if (pdu.length !== 5) return exc(3);
        const start = u16(1);
        const qty = u16(3);
        if (qty < 1 || qty > 125) return exc(3);
        if (!inRange(start, qty)) return exc(2);
        const res = new Uint8Array(2 + qty * 2);
        res[0] = fc;
        res[1] = qty * 2;
        const rv = new DataView(res.buffer);
        for (let i = 0; i < qty; i++) {
          const v = fc === 0x03 ? this.readHolding(start + i) : this.readInput(start + i);
          rv.setUint16(2 + i * 2, v, false);
        }
        return res;
      }
      case 0x05: {
        if (pdu.length !== 5) return exc(3);
        const value = u16(3);
        if (value !== 0xff00 && value !== 0x0000) return exc(3);
        this.coils[u16(1)] = value === 0xff00 ? 1 : 0;
        return pdu.slice();
      }
      case 0x06: {
        if (pdu.length !== 5) return exc(3);
        this.writeHolding(u16(1), u16(3));
        return pdu.slice();
      }
      case 0x0f: {
        if (pdu.length < 6) return exc(3);
        const start = u16(1);
        const qty = u16(3);
        const bc = pdu[5]!;
        if (qty < 1 || qty > 1968 || bc !== Math.ceil(qty / 8) || pdu.length !== 6 + bc) {
          return exc(3);
        }
        if (!inRange(start, qty)) return exc(2);
        for (let i = 0; i < qty; i++) this.coils[start + i] = (pdu[6 + (i >> 3)]! >> (i & 7)) & 1;
        return Uint8Array.of(fc, pdu[1]!, pdu[2]!, pdu[3]!, pdu[4]!);
      }
      case 0x10: {
        if (pdu.length < 6) return exc(3);
        const start = u16(1);
        const qty = u16(3);
        const bc = pdu[5]!;
        if (qty < 1 || qty > 123 || bc !== qty * 2 || pdu.length !== 6 + bc) return exc(3);
        if (!inRange(start, qty)) return exc(2);
        for (let i = 0; i < qty; i++) this.writeHolding(start + i, u16(6 + i * 2));
        return Uint8Array.of(fc, pdu[1]!, pdu[2]!, pdu[3]!, pdu[4]!);
      }
      case 0x17: {
        if (pdu.length < 10) return exc(3);
        const rStart = u16(1);
        const rQty = u16(3);
        const wStart = u16(5);
        const wQty = u16(7);
        const wBc = pdu[9]!;
        if (rQty < 1 || rQty > 125 || wQty < 1 || wQty > 121 || wBc !== wQty * 2) return exc(3);
        if (pdu.length !== 10 + wBc) return exc(3);
        if (!inRange(rStart, rQty) || !inRange(wStart, wQty)) return exc(2);
        for (let i = 0; i < wQty; i++) this.writeHolding(wStart + i, u16(10 + i * 2));
        const res = new Uint8Array(2 + rQty * 2);
        res[0] = fc;
        res[1] = rQty * 2;
        const rv = new DataView(res.buffer);
        for (let i = 0; i < rQty; i++) rv.setUint16(2 + i * 2, this.readHolding(rStart + i), false);
        return res;
      }
      default:
        return exc(1);
    }
  }

  private writeHolding(addr: number, value: number): void {
    this.holdingGenerators.delete(addr); // an explicit write replaces a generated value
    this.holding[addr] = value;
  }
}

function clamp16(v: number): number {
  return Math.max(0, Math.min(0xffff, Math.round(v)));
}

/** Exposed for tests that build expected frames by hand. */
export { crc16Modbus };
