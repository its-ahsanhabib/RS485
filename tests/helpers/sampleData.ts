import type { Capture, Packet, PollJob, RegisterMap, Rs485Doc } from '../../src/store/types';
import type { CustomProtocolDef } from '../../src/protocols/custom';

/** A document that touches every section and optional field of the format. */
export function sampleDoc(): Rs485Doc {
  const frames = Array.from({ length: 1234 }, (_, i) => ({
    t: i * 12.5,
    dir: (['tx', 'rx', 'bus'] as const)[i % 3]!,
    hex: i % 2 ? '01 03 04 00 0A 00 0B 8B 9A' : '01 03 00 00 00 0A C5 CD',
    ...(i % 5 === 0
      ? { crcOk: i % 10 === 0, protocol: 'modbus-rtu', kind: 'request', pairId: `f-${i}` }
      : {}),
    ...(i % 7 === 0 ? { decoded: { slave: 1, fc: 3, nested: { a: [1, 2, { b: null }] } } } : {}),
  }));
  const packets: Packet[] = [
    {
      id: 'p-1',
      name: 'Read meter block',
      protocol: 'modbus-rtu',
      fields: { slave: 1, fc: 3, start: 0, count: 10, allowOutOfSpec: false },
      hex: '01 03 00 00 00 0A C5 CD',
      tags: ['meter', 'read'],
      notes: 'Unicode ✓ and "quotes"\nand newlines',
      folder: 'Site A',
      createdAt: '2026-12-15T13:50:00.000Z',
      updatedAt: '2026-12-15T14:00:00.000Z',
    },
    {
      id: 'p-2',
      name: 'Write setpoint',
      protocol: 'modbus-rtu',
      fields: { slave: 1, fc: 16, start: 20, values: [111, 500, -1] },
      hex: '01 10 00 14 00 03 06 00 6F 01 F4 FF FF 0F 5B',
      createdAt: '2026-12-15T13:51:00.000Z',
      updatedAt: '2026-12-15T13:51:00.000Z',
    },
    {
      id: 'p-3',
      name: 'Empty frame',
      protocol: 'custom-x',
      fields: {},
      hex: '',
      tags: [],
      createdAt: '2026-12-15T13:52:00.000Z',
      updatedAt: '2026-12-15T13:52:00.000Z',
    },
  ];
  const registerMaps: RegisterMap[] = [
    {
      id: 'm-1',
      name: 'Energy meter X',
      entries: [
        {
          slave: 1,
          table: 'holding',
          reg: 0,
          name: 'V_L1',
          type: 'f32',
          wordOrder: 'ABCD',
          scale: 1,
          offset: 0,
          unit: 'V',
          plot: true,
        },
        { slave: 1, table: 'input', reg: 10, name: 'Status', type: 'u16' },
        { slave: 1, table: 'coils', reg: 0, name: 'Relay', type: 'bitfield', plot: false },
      ],
    },
  ];
  const pollJobs: PollJob[] = [
    {
      id: 'j-1',
      name: 'Meter poll',
      slave: 1,
      fc: 3,
      start: 0,
      count: 200,
      maxPerRequest: 125,
      intervalMs: 1000,
      timeoutMs: 500,
      retries: 1,
      registerMapId: 'm-1',
    },
    { id: 'j-2', name: 'Bare job', slave: 2, fc: 1, start: 0, count: 8, registerMapId: null },
  ];
  const captures: Capture[] = [
    {
      id: 'c-1',
      name: 'Site test 1',
      bus: { baudRate: 19200, dataBits: 8, parity: 'even', stopBits: 1, interFrameMs: 2.5 },
      startedAt: '2026-12-15T13:55:00.000Z',
      frames,
    },
    {
      id: 'c-2',
      name: 'Empty capture',
      bus: { baudRate: 9600, dataBits: 8, parity: 'none', stopBits: 1, interFrameMs: null },
      startedAt: '2026-12-15T13:56:00.000Z',
      frames: [],
    },
  ];
  const customProtocols: CustomProtocolDef[] = [
    {
      id: 'line-proto',
      name: 'Line protocol',
      framing: { type: 'delimiter' },
      header: '3A',
      footer: '0D 0A',
      fields: [{ name: 'tag', offset: 1, length: 4, type: 'ascii' }],
      response: false,
    },
    {
      id: 'my-device',
      name: 'My device',
      description: 'Fixed length, header, float32, CRC',
      framing: { type: 'fixed', length: 10 },
      header: 'AA 55',
      fields: [
        { name: 'address', offset: 2, length: 1, type: 'uint', default: 1, min: 1, max: 247 },
        {
          name: 'command',
          offset: 3,
          length: 1,
          type: 'uint',
          options: [
            { value: 1, label: 'Read' },
            { value: 2, label: 'Write' },
          ],
        },
        { name: 'value', offset: 4, length: 4, type: 'float', endian: 'little', default: 0 },
      ],
      checksum: { type: 'crc16-modbus', endian: 'little' },
    },
  ];
  return {
    schema: 'rs485kit/2',
    exportedAt: '2026-12-15T13:50:00.000Z',
    bus: { baudRate: 9600, dataBits: 8, parity: 'none', stopBits: 1, interFrameMs: null },
    packets,
    registerMaps,
    pollJobs,
    captures,
    customProtocols,
  };
}

/** The same data as a version-1 file: no custom protocols, old schema string. */
export function sampleDocV1(): Record<string, unknown> {
  const { customProtocols: _drop, ...rest } = sampleDoc();
  return { ...rest, schema: 'rs485kit/1' };
}
