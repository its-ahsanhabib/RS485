import type { PointKind } from '../../protocols/dnp3/application';

const FLAGS = ['ONLINE', 'RESTART', 'COMM_LOST', 'REMOTE_FORCED', 'LOCAL_FORCED'];

/**
 * Quality flags of a point as text. `ok` for just ONLINE. For binary points bit 7 is the value, not a
 * quality bit. Bit 5 means CHATTER_FILTER (binary) or OVER_RANGE (analog, counters) and bit 6 REFERENCE_ERR
 * (analog) or DISCONTINUITY (counters); `long` spells every name out for a tooltip.
 */
export function flagText(kind: PointKind, flags: number | null, long = false): string {
  if (flags === null) return '';
  const f = kind === 'binary' || kind === 'binaryOutput' ? flags & 0x7f : flags;
  if (f === 0x01) return 'ok';
  const names = FLAGS.filter((_, i) => f & (1 << i));
  if (f & 0x20)
    names.push(kind === 'binary' || kind === 'binaryOutput' ? 'CHATTER_FILTER' : 'OVER_RANGE');
  if (f & 0x40)
    names.push(
      kind === 'analog' ? 'REFERENCE_ERR' : kind === 'counter' ? 'DISCONTINUITY' : 'RESERVED',
    );
  const text = names.length ? names.join(', ') : 'offline';
  return long ? `${text} (flags 0x${flags.toString(16).toUpperCase().padStart(2, '0')})` : text;
}
