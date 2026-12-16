import { app, persistUi, setTheme } from './state.svelte';
import { MODES, MODE_ICONS, MODE_LABELS } from './uiSettings';
import { connectDemo, connectSerial, disconnect, reconnectLast } from './connection';
import { hasAction, runAction } from './shortcuts';
import { shortcutsUi } from './shortcutsUi.svelte';
import { listProtocols } from '../protocols/registry';
import { switchProtocol } from '../modes/builder/state.svelte';
import { sniff } from '../modes/sniffer/sniffer.svelte';
import { listSnifferProtocols } from '../modes/sniffer/snifferProtocols';
import type { MockMode } from '../transport/mock';
import type { IconName } from '../ui/icons';
import type { PaletteEntry } from './palette';

export interface Command extends PaletteEntry {
  icon: IconName;
  /** Key combination shown at the right. */
  hint?: string;
  /** Hidden when false: commands that cannot work right now are not offered. */
  available: boolean;
  run: () => void | Promise<unknown>;
}

const DEMOS: Array<[MockMode, string, string]> = [
  ['modbus', 'Modbus RTU slave', 'modbus rtu'],
  ['modbus-ascii', 'Modbus ASCII slave', 'modbus ascii'],
  ['modbus-tcp', 'Modbus TCP slave', 'modbus tcp network ethernet'],
  ['dnp3', 'DNP3 outstation', 'dnp3'],
  ['dnp3-master', 'A DNP3 master polling you (for the Outstation)', 'dnp3 outstation simulator'],
  ['bacnet', 'BACnet MS/TP node', 'bacnet mstp'],
  ['bacnet-ip', 'BACnet/IP devices (network)', 'bacnet ip udp network'],
  ['profibus', 'PROFIBUS DP slave', 'profibus dp'],
  ['dmx', 'DMX512 source (monitor)', 'dmx lighting'],
  ['bus', 'Bus traffic (for the Sniffer)', 'sniffer traffic'],
  ['master', 'A master polling you (for the Simulator)', 'simulator master'],
  ['loopback', 'Loopback', 'echo terminal'],
];

const go = (mode: (typeof MODES)[number]) => {
  app.mode = mode;
  persistUi();
};

/** Everything the palette can do right now. Built when the palette opens, so it reflects the current state. */
export function buildCommands(): Command[] {
  const connected = app.port.status === 'connected';
  const out: Command[] = [];

  MODES.forEach((m, i) =>
    out.push({
      id: `go-${m}`,
      title: `Go to ${MODE_LABELS[m].replace(' (exp.)', '')}`,
      group: 'Navigate',
      icon: MODE_ICONS[m],
      hint: `Alt + ${i + 1}`,
      available: app.mode !== m,
      run: () => go(m),
    }),
  );

  out.push(
    {
      id: 'connect',
      title: 'Connect a serial port',
      keywords: 'usb adapter open',
      group: 'Connection',
      icon: 'usb',
      available: !connected && app.support.supported,
      run: () => connectSerial(),
    },
    {
      id: 'reconnect',
      title: `Reconnect ${app.port.remembered ?? 'the last port'}`,
      group: 'Connection',
      icon: 'refresh',
      available: !connected && !!app.port.remembered,
      run: () => reconnectLast(),
    },
    {
      id: 'disconnect',
      title: 'Disconnect',
      keywords: 'close port',
      group: 'Connection',
      icon: 'link_off',
      available: connected,
      run: () => disconnect(),
    },
  );
  for (const [mode, label, words] of DEMOS)
    out.push({
      id: `demo-${mode}`,
      title: `Open demo: ${label}`,
      keywords: `${words} simulated fake test no hardware`,
      group: 'Connection',
      icon: 'science',
      available: true,
      run: () => connectDemo(mode),
    });

  const actions: Array<['run' | 'pause' | 'clear', string, IconName, string, string]> = [
    [
      'run',
      'Run: send, start polling, sniffing or sending',
      'play_arrow',
      'Ctrl + Enter',
      'start send go',
    ],
    ['pause', 'Pause or stop', 'stop', 'Alt + P', 'halt'],
    ['clear', 'Clear log, table or data', 'delete_sweep', 'Alt + C', 'empty reset'],
  ];
  for (const [id, title, icon, hint, keywords] of actions)
    out.push({
      id: `action-${id}`,
      title,
      keywords,
      group: 'This page',
      icon,
      hint,
      available: hasAction(id),
      run: () => void runAction(id),
    });

  for (const p of listProtocols())
    out.push({
      id: `builder-${p.id}`,
      title: `Builder: ${p.label}`,
      keywords: 'build frame protocol',
      group: 'Protocol',
      icon: 'build',
      available: true,
      run: () => {
        switchProtocol(p.id);
        go('builder');
      },
    });
  const sniffLocked = sniff.running || sniff.loading || !!sniff.viewing;
  for (const p of listSnifferProtocols())
    out.push({
      id: `sniffer-${p.id}`,
      title: `Sniffer: ${p.label}`,
      keywords: 'sniff capture decode protocol',
      group: 'Protocol',
      icon: 'troubleshoot',
      available: !sniffLocked,
      run: () => {
        sniff.protocolId = p.id;
        go('sniffer');
      },
    });

  out.push(
    {
      id: 'theme-light',
      title: 'Theme: light',
      keywords: 'appearance day',
      group: 'Appearance',
      icon: 'light_mode',
      available: app.theme !== 'light',
      run: () => setTheme('light'),
    },
    {
      id: 'theme-dark',
      title: 'Theme: dark',
      keywords: 'appearance night',
      group: 'Appearance',
      icon: 'dark_mode',
      available: app.theme !== 'dark',
      run: () => setTheme('dark'),
    },
    {
      id: 'theme-system',
      title: 'Theme: follow the system',
      keywords: 'appearance auto',
      group: 'Appearance',
      icon: 'contrast',
      available: app.theme !== 'system',
      run: () => setTheme('system'),
    },
    {
      id: 'shortcuts',
      title: 'Show keyboard shortcuts',
      keywords: 'keys help',
      group: 'Help',
      icon: 'keyboard',
      hint: '?',
      available: true,
      run: () => void (shortcutsUi.open = true),
    },
  );
  return out.filter((c) => c.available);
}
