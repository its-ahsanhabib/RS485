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

/**
 * Parse RFC 4180 CSV into rows of fields. Handles quoted fields with commas, doubled quotes and
 * line breaks, CRLF or LF, a UTF-8 BOM, and skips completely empty lines.
 */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let pending = false; // something has been read for the current row
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;

  const endField = () => {
    row.push(field);
    field = '';
  };
  const endRow = () => {
    if (pending || row.length > 0) {
      endField();
      if (!(row.length === 1 && row[0] === '')) rows.push(row);
    }
    row = [];
    pending = false;
  };

  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (inQuotes) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += c;
    } else if (c === '"' && field === '') {
      inQuotes = true;
      pending = true;
    } else if (c === ',') {
      endField();
      pending = true;
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      endRow();
    } else {
      field += c;
      pending = true;
    }
  }
  endRow();
  return rows;
}
