import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { build, parse, wrapBvlc } from '../src/protocols/bacnet/ip';
import { BacnetIpNode } from '../src/transport/bacnetIpNode';
import { MockTransport } from '../src/transport/mock';
import { parseObjectId, readObjectList } from '../src/modes/builder/bacnetObjects';
import { DEFAULT_BUS } from '../src/transport/types';

const read = (f: Record<string, unknown>) =>
  build({ message: 7, address: '192.168.1.50', objectType: 8, objectInstance: 1001, ...f });

/** What the demo device 1001 answers to one ReadProperty, parsed. */
function ask(f: Record<string, unknown>) {
  const out = new BacnetIpNode().handle(read(f));
  expect(out).toHaveLength(1);
  return parse(out[0]!);
}

describe('ReadProperty with an array index', () => {
  it('is encoded as context tag 2 after the property, and left out for -1', () => {
    const withIx = read({ property: 76, arrayIndex: 3, invokeId: 9 });
    const without = read({ property: 76, invokeId: 9 });
    expect(withIx.length).toBe(without.length + 2);
    expect([...withIx.slice(-2)]).toEqual([0x29, 3]);
    expect(read({ property: 76, arrayIndex: -1, invokeId: 9 })).toEqual(without);
    const p = parse(withIx);
    expect(p.valid).toBe(true);
    expect(p.fields.arrayIndex).toBe(3);
    expect(p.summary).toContain('object-list[3]');
  });
});

describe('the demo device object-list', () => {
  it('element 0 is the count', () => {
    const a = ask({ property: 76, arrayIndex: 0 });
    expect(a.fields.arrayIndex).toBe(0);
    expect(a.fields.value).toBe('3');
  });
  it('elements 1.. are the objects, the device first', () => {
    expect(ask({ property: 76, arrayIndex: 1 }).fields.value).toBe('device,1001');
    expect(ask({ property: 76, arrayIndex: 2 }).fields.value).toBe('analog-value,1');
    expect(ask({ property: 76, arrayIndex: 3 }).fields.value).toBe('binary-value,1');
  });
  it('the whole property is every object id', () => {
    expect(ask({ property: 76 }).fields.value).toBe('device,1001 analog-value,1 binary-value,1');
  });
  it('an index past the end is an invalid-array-index error', () => {
    const a = ask({ property: 76, arrayIndex: 4 });
    expect(a.fields.apduType).toBe('Error');
    expect([a.fields.errorClass, a.fields.errorCode]).toEqual([2, 42]);
  });
  it('an index on a property that is not an array is refused', () => {
    const a = ask({ property: 77, arrayIndex: 1 });
    expect([a.fields.errorClass, a.fields.errorCode]).toEqual([2, 50]);
  });
  it('the other objects have names and values', () => {
    expect(ask({ objectType: 5, objectInstance: 1, property: 77 }).fields.value).toBe(
      '"Fan enable"',
    );
    expect(ask({ objectType: 5, objectInstance: 1, property: 85 }).fields.value).toBe('0');
    expect(ask({ objectType: 2, objectInstance: 1, property: 85 }).fields.value).toBe('21.5');
  });
  it('an object it does not have is an unknown-object error', () => {
    const a = ask({ objectType: 0, objectInstance: 7, property: 85 });
    expect([a.fields.errorClass, a.fields.errorCode]).toEqual([1, 31]);
  });
});

describe('parseObjectId', () => {
  it('splits a decoded object id', () => {
    expect(parseObjectId('analog-value,1')).toEqual({
      type: 'analog-value',
      typeNumber: 2,
      instance: 1,
    });
    expect(parseObjectId('object-type-130,5')).toEqual({
      type: 'object-type-130',
      typeNumber: 130,
      instance: 5,
    });
  });
  it('rejects anything else', () => {
    expect(parseObjectId('')).toBeNull();
    expect(parseObjectId('3')).toBeNull();
    expect(parseObjectId('nonsense,1')).toBeNull();
    expect(parseObjectId(undefined)).toBeNull();
  });
});

describe('readObjectList', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  async function rig() {
    const t = new MockTransport({ mode: 'bacnet-ip' });
    await t.open({ ...DEFAULT_BUS });
    return {
      send: (b: Uint8Array) => t.write(b),
      onRx: (cb: Parameters<MockTransport['onData']>[0]) => t.onData(cb),
    };
  }
  /** Run `p` while moving the fake clock along until it settles. */
  async function settle<T>(p: Promise<T>): Promise<T> {
    let done = false;
    const wrapped = p.finally(() => (done = true));
    wrapped.catch(() => undefined);
    for (let i = 0; i < 200 && !done; i++) await vi.advanceTimersByTimeAsync(100);
    return wrapped;
  }

  it('lists every object of a device with its name', async () => {
    const io = await rig();
    const seen: number[] = [];
    const objects = await settle(
      readObjectList(io, {
        address: '192.168.1.50',
        deviceInstance: 1001,
        onProgress: (done) => seen.push(done),
      }),
    );
    expect(objects).toEqual([
      { type: 'device', typeNumber: 8, instance: 1001, name: 'RS485 Toolkit demo' },
      { type: 'analog-value', typeNumber: 2, instance: 1, name: 'Room temperature' },
      { type: 'binary-value', typeNumber: 5, instance: 1, name: 'Fan enable' },
    ]);
    expect(seen).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('can skip the names', async () => {
    const io = await rig();
    const objects = await settle(
      readObjectList(io, { address: '192.168.1.51', deviceInstance: 1002, withNames: false }),
    );
    expect(objects.map((o) => `${o.type},${o.instance}`)).toEqual([
      'device,1002',
      'analog-value,1',
      'binary-value,1',
    ]);
    expect(objects.every((o) => o.name === undefined)).toBe(true);
  });

  it('reports a device that does not exist as an error after asking again', async () => {
    const io = await rig();
    let sends = 0;
    const counting = {
      ...io,
      send: (b: Uint8Array) => {
        sends++;
        return io.send(b);
      },
    };
    const p = settle(
      readObjectList(counting, { address: '192.168.1.99', deviceInstance: 5, timeoutMs: 500 }),
    );
    await expect(p).rejects.toThrow(/object count.*no answer/);
    expect(sends).toBe(2); // the first try and one more
  });

  it('says what the device refused', async () => {
    const io = await rig();
    const p = settle(readObjectList(io, { address: '192.168.1.50', deviceInstance: 4 }));
    await expect(p).rejects.toThrow(/unknown object/);
  });

  it('ignores answers from another device or with another invoke id', async () => {
    let listener: ((c: { bytes: Uint8Array }) => void) | null = null;
    const io = {
      send: async (b: Uint8Array) => {
        const invoke = parse(b).fields.invokeId as number;
        // an answer from a different device first, then one with a wrong invoke id: both must be ignored
        const reply = (from: number[], id: number) =>
          wrapBvlc(from, 0x0a, [
            0x01,
            0x00,
            0x30,
            id,
            0x0c,
            0x02,
            0x00,
            0x00,
            0x00,
            0x19,
            0x00,
            0x3e,
            0x21,
            7,
            0x3f,
          ]);
        listener?.({ bytes: reply([10, 0, 0, 9, 0xba, 0xc0], invoke) });
        listener?.({ bytes: reply([192, 168, 1, 50, 0xba, 0xc0], (invoke + 1) & 0xff) });
      },
      onRx: (cb: (c: { bytes: Uint8Array }) => void) => {
        listener = cb;
        return () => (listener = null);
      },
    };
    const p = settle(
      readObjectList(io, {
        address: '192.168.1.50',
        deviceInstance: 1,
        timeoutMs: 300,
        retries: 0,
      }),
    );
    await expect(p).rejects.toThrow(/no answer/);
  });

  it('stops when aborted, and stops listening', async () => {
    const io = await rig();
    const ctl = new AbortController();
    let listening = 0;
    const watched = {
      ...io,
      onRx: (cb: Parameters<typeof io.onRx>[0]) => {
        listening++;
        const off = io.onRx(cb);
        return () => {
          listening--;
          off();
        };
      },
    };
    const p = readObjectList(watched, {
      address: '192.168.1.50',
      deviceInstance: 1001,
      signal: ctl.signal,
      onProgress: (done) => done === 2 && ctl.abort(),
    });
    p.catch(() => undefined);
    const result = settle(p);
    await expect(result).rejects.toThrow('Stopped');
    expect(listening).toBe(0);
  });
});
