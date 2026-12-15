export type RegisterTableName = 'coils' | 'discrete' | 'input' | 'holding';

const PREFIX: Record<RegisterTableName, number> = { coils: 0, discrete: 1, input: 3, holding: 4 };

/**
 * Classic Modicon address: table digit followed by the one-based number, e.g. holding 0 → 40001.
 * Numbers above 9999 need a sixth digit (holding 9999 → 410000).
 */
export function modiconAddress(table: RegisterTableName, zeroBased: number): number {
  const n = zeroBased + 1;
  const digits = n > 9999 ? 6 : 5;
  return PREFIX[table] * 10 ** (digits - 1) + n;
}

/** Zero-padded for display: coil 0 → "00001". */
export function formatModicon(table: RegisterTableName, zeroBased: number): string {
  const digits = zeroBased + 1 > 9999 ? 6 : 5;
  return String(modiconAddress(table, zeroBased)).padStart(digits, '0');
}
