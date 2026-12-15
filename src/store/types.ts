import type { BusSettings } from '../transport/types';
import type { DataType, WordOrder } from '../decode/dataTypes';
import type { RegisterTableName } from '../decode/registerMap';

/** Records as they appear in the rs485kit/1 JSON format (see docs/JSON_FORMAT.md). */
export interface Packet {
  id: string;
  name: string;
  protocol: string;
  fields: Record<string, unknown>;
  hex: string;
  tags?: string[];
  notes?: string;
  folder?: string;
  createdAt: string;
  updatedAt: string;
}

export interface RegisterMapEntry {
  slave: number;
  table: RegisterTableName;
  reg: number;
  name: string;
  type: DataType | 'bitfield' | 'ascii';
  wordOrder?: WordOrder;
  scale?: number;
  offset?: number;
  unit?: string;
  plot?: boolean;
  /** Registers occupied by an `ascii` string (default 1). */
  length?: number;
}

export interface RegisterMap {
  id: string;
  name: string;
  entries: RegisterMapEntry[];
}

export interface PollJob {
  id: string;
  name: string;
  slave: number;
  fc: 1 | 2 | 3 | 4;
  start: number;
  count: number;
  maxPerRequest?: number;
  intervalMs?: number;
  timeoutMs?: number;
  retries?: number;
  registerMapId?: string | null;
}

export interface CaptureFrame {
  /** Milliseconds since the capture's `startedAt`. */
  t: number;
  dir: 'tx' | 'rx' | 'bus';
  hex: string;
  crcOk?: boolean;
  protocol?: string;
  kind?: string;
  pairId?: string;
  decoded?: Record<string, unknown>;
}

export interface Capture {
  id: string;
  name: string;
  bus: BusSettings;
  startedAt: string;
  frames: CaptureFrame[];
}

export const SCHEMA_ID = 'rs485kit/1';
export const CURRENT_VERSION = 1;

export interface Rs485Doc {
  schema: typeof SCHEMA_ID;
  exportedAt?: string;
  bus?: BusSettings;
  packets?: Packet[];
  registerMaps?: RegisterMap[];
  pollJobs?: PollJob[];
  captures?: Capture[];
}

export type Section = 'packets' | 'registerMaps' | 'pollJobs' | 'captures';
export const SECTIONS: readonly Section[] = ['packets', 'registerMaps', 'pollJobs', 'captures'];
