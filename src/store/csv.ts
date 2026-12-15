import type { Capture } from './types';

/** RFC 4180 field: quote when it contains a comma, quote, CR or LF. */
export function csvField(v: unknown): string {
  const s = v === undefined || v === null ? '' : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function csvRow(values: unknown[]): string {
  return values.map(csvField).join(',');
}

/**
 * One row per frame: time since start (ms), absolute time, direction, hex, CRC status, protocol,
 * kind, pair id, and the decoded fields as JSON.
 */
export function captureToCsv(capture: Capture): string {
  const start = Date.parse(capture.startedAt);
  const rows = [
    csvRow(['t_ms', 'time', 'dir', 'hex', 'crc_ok', 'protocol', 'kind', 'pair_id', 'decoded']),
  ];
  for (const f of capture.frames) {
    rows.push(
      csvRow([
        f.t,
        Number.isFinite(start) ? new Date(start + f.t).toISOString() : '',
        f.dir,
        f.hex,
        f.crcOk === undefined ? '' : f.crcOk ? 'true' : 'false',
        f.protocol,
        f.kind,
        f.pairId,
        f.decoded ? JSON.stringify(f.decoded) : '',
      ]),
    );
  }
  return rows.join('\r\n') + '\r\n';
}
