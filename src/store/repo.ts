import type { RS485DB } from './db';
import { newId } from '../util/id';
import type { Capture, CaptureFrame, Packet, RegisterMap } from './types';

/** Frames per stored chunk. Big enough to batch writes, small enough to keep rows light. */
export const CHUNK_FRAMES = 500;

const nowIso = () => new Date().toISOString();

// ---- packets ---------------------------------------------------------------------------------

export type NewPacket = Pick<Packet, 'name' | 'protocol' | 'fields' | 'hex'> &
  Partial<Pick<Packet, 'tags' | 'notes' | 'folder'>>;

export async function createPacket(db: RS485DB, input: NewPacket): Promise<Packet> {
  const now = nowIso();
  const packet: Packet = {
    id: newId(),
    name: input.name,
    protocol: input.protocol,
    fields: input.fields,
    hex: input.hex,
    tags: input.tags ?? [],
    notes: input.notes ?? '',
    ...(input.folder ? { folder: input.folder } : {}),
    createdAt: now,
    updatedAt: now,
  };
  await db.packets.add(packet);
  return packet;
}

export type PacketPatch = Partial<Omit<Packet, 'id' | 'createdAt' | 'updatedAt'>>;

export async function updatePacket(db: RS485DB, id: string, patch: PacketPatch): Promise<Packet> {
  return db.transaction('rw', db.packets, async () => {
    const cur = await db.packets.get(id);
    if (!cur) throw new Error('Packet not found (was it deleted?)');
    const next: Packet = { ...cur, ...patch, id, createdAt: cur.createdAt, updatedAt: nowIso() };
    if (!next.folder) delete next.folder; // keep records free of empty optional fields
    await db.packets.put(next);
    return next;
  });
}

export async function duplicatePacket(db: RS485DB, id: string): Promise<Packet> {
  const src = await db.packets.get(id);
  if (!src) throw new Error('Packet not found (was it deleted?)');
  const now = nowIso();
  const copy: Packet = {
    ...structuredClone(src),
    id: newId(),
    name: `${src.name} (copy)`,
    createdAt: now,
    updatedAt: now,
  };
  await db.packets.add(copy);
  return copy;
}

export async function deletePackets(db: RS485DB, ids: string[]): Promise<void> {
  await db.packets.bulkDelete(ids);
}

// ---- captures --------------------------------------------------------------------------------

/** Store a whole capture (metadata row + frame chunks), replacing any existing one with that id. */
export async function saveCapture(db: RS485DB, capture: Capture): Promise<void> {
  await db.transaction('rw', db.captures, db.captureFrames, async () => {
    await removeCaptureData(db, capture.id);
    const { frames, ...meta } = capture;
    await db.captures.put({ ...meta, frameCount: frames.length });
    const chunks = [];
    for (let i = 0, seq = 0; i < frames.length; i += CHUNK_FRAMES, seq++) {
      chunks.push({ captureId: capture.id, seq, frames: frames.slice(i, i + CHUNK_FRAMES) });
    }
    if (chunks.length) await db.captureFrames.bulkPut(chunks);
  });
}

/** Append frames to a stored capture (used by the sniffer, in batches). */
export async function appendCaptureFrames(
  db: RS485DB,
  captureId: string,
  frames: CaptureFrame[],
): Promise<void> {
  if (frames.length === 0) return;
  await db.transaction('rw', db.captures, db.captureFrames, async () => {
    const row = await db.captures.get(captureId);
    if (!row) throw new Error('Capture not found');
    let seq = Math.floor(row.frameCount / CHUNK_FRAMES);
    let tail = row.frameCount % CHUNK_FRAMES;
    const queue = frames.slice();
    while (queue.length) {
      const existing =
        tail > 0 ? ((await db.captureFrames.get([captureId, seq]))?.frames ?? []) : [];
      const room = CHUNK_FRAMES - existing.length;
      const take = queue.splice(0, room);
      await db.captureFrames.put({ captureId, seq, frames: [...existing, ...take] });
      tail = 0;
      seq++;
    }
    await db.captures.update(captureId, { frameCount: row.frameCount + frames.length });
  });
}

export async function loadCapture(db: RS485DB, id: string): Promise<Capture | undefined> {
  const row = await db.captures.get(id);
  if (!row) return undefined;
  const chunks = await db.captureFrames
    .where('[captureId+seq]')
    .between([id, 0], [id, Infinity])
    .toArray();
  const { frameCount: _count, ...meta } = row;
  return { ...meta, frames: chunks.flatMap((c) => c.frames) };
}

async function removeCaptureData(db: RS485DB, id: string): Promise<void> {
  await db.captureFrames.where('[captureId+seq]').between([id, 0], [id, Infinity]).delete();
}

export async function deleteCaptures(db: RS485DB, ids: string[]): Promise<void> {
  await db.transaction('rw', db.captures, db.captureFrames, async () => {
    for (const id of ids) await removeCaptureData(db, id);
    await db.captures.bulkDelete(ids);
  });
}

/** Remove all user data (not settings). */
export async function wipeData(db: RS485DB): Promise<void> {
  await db.transaction('rw', db.dataTables, async () => {
    for (const t of db.dataTables) await t.clear();
  });
}

// ---- register maps ---------------------------------------------------------------------------

export async function createRegisterMap(
  db: RS485DB,
  name: string,
  entries: RegisterMap['entries'] = [],
): Promise<RegisterMap> {
  const map: RegisterMap = { id: newId(), name, entries };
  await db.registerMaps.add(map);
  return map;
}
