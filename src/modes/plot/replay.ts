import { hasValidCrc16Modbus } from '../../crc/crc16modbus';
import { parseHex } from '../../util/hex';
import { FrameAnalyzer } from '../sniffer/analyzer';
import type { Capture, RegisterMapEntry } from '../../store/types';
import { extractSamples } from './extract';
import { DEFAULT_CAPACITY, SeriesStore } from './seriesStore';

/**
 * Plot a saved capture offline: its raw frames go through the same analyzer as live traffic
 * (so requests and responses are paired again), and the mapped values of each response become one
 * row at the frame's time. No port is involved.
 */
export function buildReplayStore(
  capture: Capture,
  entries: readonly RegisterMapEntry[],
): SeriesStore {
  const store = new SeriesStore(Math.max(DEFAULT_CAPACITY, capture.frames.length));
  const analyzer = new FrameAnalyzer();
  const startMs = Date.parse(capture.startedAt);
  const base = Number.isFinite(startMs) ? startMs : 0;
  capture.frames.forEach((f, i) => {
    // register values come from Modbus RTU responses; frames of other protocols have none to plot
    if (f.protocol && f.protocol !== 'modbus-rtu') return;
    const bytes = parseHex(f.hex).bytes;
    const a = analyzer.analyze(i, bytes, hasValidCrc16Modbus(bytes));
    if (a.kind !== 'response' || a.slave === null) return;
    const samples = extractSamples(a.slave, a.fields, entries);
    if (samples.length) store.addBatch((base + f.t) / 1000, samples);
  });
  return store;
}
