import Dexie, { type Table } from 'dexie';
import type { Capture, CaptureFrame, Packet, PollJob, RegisterMap } from './types';

/** Captures are stored as a small row plus chunks of frames, so recording can append cheaply. */
export type CaptureRow = Omit<Capture, 'frames'> & { frameCount: number };

export interface FrameChunk {
  captureId: string;
  seq: number;
  frames: CaptureFrame[];
}

export interface SettingRow {
  key: string;
  value: unknown;
}

export class RS485DB extends Dexie {
  packets!: Table<Packet, string>;
  registerMaps!: Table<RegisterMap, string>;
  pollJobs!: Table<PollJob, string>;
  captures!: Table<CaptureRow, string>;
  captureFrames!: Table<FrameChunk, [string, number]>;
  settings!: Table<SettingRow, string>;

  constructor(name = 'rs485kit') {
    super(name);
    this.version(1).stores({
      packets: 'id, name, protocol, folder, *tags, updatedAt',
      registerMaps: 'id, name',
      pollJobs: 'id, name',
      captures: 'id, name, startedAt',
      captureFrames: '[captureId+seq]',
      settings: 'key',
    });
  }

  /** Every table that holds user data (everything except `settings`). */
  get dataTables(): Table[] {
    return [this.packets, this.registerMaps, this.pollJobs, this.captures, this.captureFrames];
  }
}

let shared: RS485DB | null = null;
/** The app-wide database, created on first use. */
export function getDb(): RS485DB {
  return (shared ??= new RS485DB());
}

export async function getSetting<T>(db: RS485DB, key: string): Promise<T | undefined> {
  return (await db.settings.get(key))?.value as T | undefined;
}

export async function setSetting(db: RS485DB, key: string, value: unknown): Promise<void> {
  await db.settings.put({ key, value });
}
