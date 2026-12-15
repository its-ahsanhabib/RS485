import { DMX_CHANNELS } from '../../protocols/dmx';

/** A saved snapshot of the whole universe. */
export interface Scene {
  id: string;
  name: string;
  values: number[];
}

export interface ChaseStep {
  sceneId: string;
  /** Time spent fading from the previous step (or from the starting levels) to this scene. */
  fadeMs: number;
  /** Time held at the scene after the fade. */
  holdMs: number;
}

export interface Chase {
  id: string;
  name: string;
  steps: ChaseStep[];
  loop: boolean;
}

const clamp8 = (v: number) => Math.max(0, Math.min(255, Math.round(Number.isFinite(v) ? v : 0)));
export const normalizeValues = (v: ArrayLike<number>): number[] =>
  Array.from({ length: DMX_CHANNELS }, (_, i) => clamp8(v[i] ?? 0));

/** `out = from + (to - from) · f`, f clamped to 0…1. Returns `out`. */
export function crossfade(
  from: ArrayLike<number>,
  to: ArrayLike<number>,
  f: number,
  out: Uint8Array,
): Uint8Array {
  const k = Math.max(0, Math.min(1, Number.isFinite(f) ? f : 1));
  for (let i = 0; i < DMX_CHANNELS; i++) {
    const a = from[i] ?? 0;
    const b = to[i] ?? 0;
    out[i] = clamp8(a + (b - a) * k);
  }
  return out;
}

export interface ChasePosition {
  /** Index of the step being played (the last one when finished). */
  step: number;
  /** In the fade part of the step. */
  fading: boolean;
  /** A non-looping chase has passed its end; `out` holds its last scene. */
  done: boolean;
}

export const chaseDuration = (c: Chase): number =>
  c.steps.reduce((n, s) => n + Math.max(0, s.fadeMs) + Math.max(0, s.holdMs), 0);

/**
 * The levels of `chase` at `elapsedMs` after it started, written to `out`. The first step fades from
 * `start` (the levels when it began); in a loop, the first step fades from the last scene. Steps whose
 * scene was deleted are skipped. Deterministic: the same time gives the same levels.
 */
export function chaseFrame(
  chase: Chase,
  scenes: ReadonlyMap<string, Scene>,
  start: ArrayLike<number>,
  elapsedMs: number,
  out: Uint8Array,
): ChasePosition {
  const steps = chase.steps.filter((s) => scenes.has(s.sceneId));
  if (steps.length === 0) {
    for (let i = 0; i < DMX_CHANNELS; i++) out[i] = clamp8(start[i] ?? 0);
    return { step: 0, fading: false, done: true };
  }
  const total = steps.reduce((n, s) => n + Math.max(0, s.fadeMs) + Math.max(0, s.holdMs), 0);
  let t = Math.max(0, elapsedMs);
  if (chase.loop && total > 0) t %= total;
  let prev: ArrayLike<number> = start;
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i]!;
    const scene = scenes.get(s.sceneId)!;
    const fade = Math.max(0, s.fadeMs);
    const hold = Math.max(0, s.holdMs);
    // on later loops the first step fades from the last scene, not from the starting levels
    const from =
      i === 0 && chase.loop && elapsedMs >= total
        ? scenes.get(steps[steps.length - 1]!.sceneId)!.values
        : prev;
    if (t < fade) {
      crossfade(from, scene.values, fade === 0 ? 1 : t / fade, out);
      return { step: i, fading: true, done: false };
    }
    t -= fade;
    if (t < hold) {
      crossfade(scene.values, scene.values, 1, out);
      return { step: i, fading: false, done: false };
    }
    t -= hold;
    prev = scene.values;
  }
  const last = scenes.get(steps[steps.length - 1]!.sceneId)!;
  crossfade(last.values, last.values, 1, out);
  return { step: steps.length - 1, fading: false, done: true };
}

// ---- fixtures --------------------------------------------------------------------------------------------

export type ChannelKind =
  | 'dimmer'
  | 'red'
  | 'green'
  | 'blue'
  | 'white'
  | 'amber'
  | 'pan'
  | 'tilt'
  | 'color'
  | 'gobo'
  | 'shutter'
  | 'speed'
  | 'other';

export interface FixturePreset {
  id: string;
  name: string;
  channels: Array<{ name: string; kind: ChannelKind }>;
}

export const FIXTURE_PRESETS: readonly FixturePreset[] = [
  { id: 'dimmer', name: 'Dimmer (1 ch)', channels: [{ name: 'Intensity', kind: 'dimmer' }] },
  {
    id: 'rgb',
    name: 'RGB (3 ch)',
    channels: [
      { name: 'Red', kind: 'red' },
      { name: 'Green', kind: 'green' },
      { name: 'Blue', kind: 'blue' },
    ],
  },
  {
    id: 'rgbw',
    name: 'RGBW (4 ch)',
    channels: [
      { name: 'Red', kind: 'red' },
      { name: 'Green', kind: 'green' },
      { name: 'Blue', kind: 'blue' },
      { name: 'White', kind: 'white' },
    ],
  },
  {
    id: 'rgb-dim',
    name: 'Dimmer + RGB (4 ch)',
    channels: [
      { name: 'Dimmer', kind: 'dimmer' },
      { name: 'Red', kind: 'red' },
      { name: 'Green', kind: 'green' },
      { name: 'Blue', kind: 'blue' },
    ],
  },
  {
    id: 'moving-head',
    name: 'Moving head (8 ch)',
    channels: [
      { name: 'Pan', kind: 'pan' },
      { name: 'Tilt', kind: 'tilt' },
      { name: 'Pan/tilt speed', kind: 'speed' },
      { name: 'Colour wheel', kind: 'color' },
      { name: 'Gobo', kind: 'gobo' },
      { name: 'Shutter', kind: 'shutter' },
      { name: 'Dimmer', kind: 'dimmer' },
      { name: 'Control', kind: 'other' },
    ],
  },
];

export interface PatchedFixture {
  id: string;
  presetId: string;
  name: string;
  /** First DMX channel, 1–512. */
  address: number;
}

const sizeOf = (f: PatchedFixture, presets: readonly FixturePreset[]) =>
  presets.find((p) => p.id === f.presetId)?.channels.length ?? 0;

export interface PatchProblem {
  fixture: string;
  message: string;
}

/** Fixtures that run past channel 512 or overlap another fixture. */
export function patchProblems(
  patch: readonly PatchedFixture[],
  presets: readonly FixturePreset[] = FIXTURE_PRESETS,
): PatchProblem[] {
  const out: PatchProblem[] = [];
  for (const f of patch) {
    const n = sizeOf(f, presets);
    if (n === 0) out.push({ fixture: f.id, message: `${f.name}: unknown fixture type` });
    else if (f.address < 1 || f.address + n - 1 > DMX_CHANNELS)
      out.push({
        fixture: f.id,
        message: `${f.name}: channels ${f.address}–${f.address + n - 1} are outside 1–512`,
      });
  }
  for (let i = 0; i < patch.length; i++)
    for (let j = i + 1; j < patch.length; j++) {
      const a = patch[i]!;
      const b = patch[j]!;
      const na = sizeOf(a, presets);
      const nb = sizeOf(b, presets);
      if (na && nb && a.address <= b.address + nb - 1 && b.address <= a.address + na - 1)
        out.push({ fixture: b.id, message: `${b.name} overlaps ${a.name}` });
    }
  return out;
}

/** The lowest address where `size` channels fit after the existing fixtures, or null. */
export function nextFreeAddress(
  patch: readonly PatchedFixture[],
  size: number,
  presets: readonly FixturePreset[] = FIXTURE_PRESETS,
): number | null {
  const used = new Uint8Array(DMX_CHANNELS + 2);
  for (const f of patch) {
    const n = sizeOf(f, presets);
    for (let c = f.address; c < f.address + n && c <= DMX_CHANNELS; c++) used[c] = 1;
  }
  for (let a = 1; a + size - 1 <= DMX_CHANNELS; a++) {
    let ok = true;
    for (let c = a; c < a + size && ok; c++) if (used[c]) ok = false;
    if (ok) return a;
  }
  return null;
}

/** Mixed colour for a swatch: from the red/green/blue(/white) channels of one fixture. */
export function fixtureColor(
  preset: FixturePreset,
  address: number,
  values: ArrayLike<number>,
): [number, number, number] | null {
  let r = 0;
  let g = 0;
  let b = 0;
  let dim = 255;
  let any = false;
  preset.channels.forEach((c, i) => {
    const v = values[address - 1 + i] ?? 0;
    if (c.kind === 'red') {
      r = v;
      any = true;
    } else if (c.kind === 'green') {
      g = v;
      any = true;
    } else if (c.kind === 'blue') {
      b = v;
      any = true;
    } else if (c.kind === 'white') {
      r = Math.min(255, r + v);
      g = Math.min(255, g + v);
      b = Math.min(255, b + v);
    } else if (c.kind === 'dimmer') dim = v;
  });
  if (!any) return null;
  const k = dim / 255;
  return [Math.round(r * k), Math.round(g * k), Math.round(b * k)];
}

// ---- saved shows ----------------------------------------------------------------------------------------

export interface ShowData {
  scenes: Scene[];
  chases: Chase[];
  fixtures: PatchedFixture[];
  fadeMs: number;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, d: string, max = 80) =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : d;
const ms = (v: unknown, d: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(3_600_000, v)) : d;

/** Make whatever was stored (possibly old, hand-edited or damaged) into valid show data. Never throws. */
export function sanitizeShow(raw: unknown): ShowData {
  const out: ShowData = { scenes: [], chases: [], fixtures: [], fadeMs: 1000 };
  if (!isObj(raw)) return out;
  out.fadeMs = ms(raw.fadeMs, 1000);
  const ids = new Set<string>();
  const unique = (v: unknown, prefix: string) => {
    let id = str(v, '', 60) || `${prefix}-${ids.size}`;
    while (ids.has(id)) id += '_';
    ids.add(id);
    return id;
  };
  if (Array.isArray(raw.scenes))
    for (const s of raw.scenes.slice(0, 200))
      if (isObj(s) && Array.isArray(s.values))
        out.scenes.push({
          id: unique(s.id, 'scene'),
          name: str(s.name, 'Scene'),
          values: normalizeValues(s.values as number[]),
        });
  if (Array.isArray(raw.chases))
    for (const c of raw.chases.slice(0, 100))
      if (isObj(c))
        out.chases.push({
          id: unique(c.id, 'chase'),
          name: str(c.name, 'Chase'),
          loop: c.loop !== false,
          steps: (Array.isArray(c.steps) ? c.steps.slice(0, 500) : [])
            .filter(
              (st): st is Record<string, unknown> => isObj(st) && typeof st.sceneId === 'string',
            )
            .map((st) => ({
              sceneId: st.sceneId as string,
              fadeMs: ms(st.fadeMs, 0),
              holdMs: ms(st.holdMs, 1000),
            })),
        });
  if (Array.isArray(raw.fixtures))
    for (const f of raw.fixtures.slice(0, 512))
      if (isObj(f) && typeof f.presetId === 'string' && Number.isInteger(f.address))
        out.fixtures.push({
          id: unique(f.id, 'fix'),
          presetId: f.presetId,
          name: str(f.name, 'Fixture'),
          address: f.address as number,
        });
  return out;
}
