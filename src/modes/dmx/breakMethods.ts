import { DMX_BUS, baudBreakSettings, type BreakMethod } from '../../protocols/dmx';
import type { Transport } from '../../transport/transport';
import type { BusSettings } from '../../transport/types';

/**
 * One DMX packet on `t`, BREAK included, by either method:
 *  - `signal`: set the port's BREAK signal for `breakMs`, then send the frame.
 *  - `baud`: reopen the port at ~90 kbaud, send a single 0x00 (its start bit and eight zero bits are the
 *    BREAK, its stop bit the mark-after-break), reopen at 250 kbaud and send the frame. Needs
 *    `reconfigure` on the transport; slow, so the sender caps the refresh rate. The port settings
 *    end up as `dmxBus` again, also when something fails half way.
 */
export async function sendDmxPacket(
  t: Transport,
  method: BreakMethod,
  breakMs: number,
  frame: Uint8Array,
  dmxBus: BusSettings = { ...DMX_BUS },
): Promise<void> {
  if (method === 'signal') {
    await t.setBreak(breakMs);
    await t.write(frame);
    return;
  }
  if (!t.reconfigure) throw new Error('This port cannot change its baud rate while open');
  const { bus } = baudBreakSettings(Math.max(88, breakMs * 1000));
  await t.reconfigure(bus);
  try {
    await t.write(Uint8Array.of(0));
  } finally {
    await t.reconfigure(dmxBus); // closing waits for the byte to be handed to the adapter
  }
  await t.write(frame);
}
