/** Helps the user start the bridge: which command to paste, for which operating system. */

export type Os = 'windows' | 'mac' | 'linux';
export type Speaks = 'modbus-tcp' | 'bacnet-ip' | 'raw';

export const OS_LABELS: Record<Os, string> = { windows: 'Windows', mac: 'macOS', linux: 'Linux' };
/** The program the commands run. */
export const BRIDGE_FILE = 'rs485-bridge.mjs';
export const DEFAULT_BRIDGE_PORT = 8765;

/** Best guess of the user's operating system from the browser. Linux when nothing matches. */
export function detectOs(
  nav:
    | { userAgent?: string; platform?: string; userAgentData?: { platform?: string } }
    | undefined = typeof navigator === 'undefined' ? undefined : (navigator as never),
): Os {
  const text =
    `${nav?.userAgentData?.platform ?? ''} ${nav?.platform ?? ''} ${nav?.userAgent ?? ''}`.toLowerCase();
  if (/win/.test(text) && !/darwin/.test(text)) return 'windows';
  if (/mac|iphone|ipad|darwin/.test(text)) return 'mac';
  return 'linux';
}

/** Where the page can download the bridge from (it is a file of the site itself). */
export function bridgeScriptUrl(
  origin: string = typeof location === 'undefined' ? '' : location.origin,
  base: string = import.meta.env?.BASE_URL ?? '/',
): string {
  return `${origin}${base}${BRIDGE_FILE}`;
}

const HOST = /^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/;

/** `host:port` → `{ host, port }`, or a readable problem. Only characters that are safe to paste into a shell. */
export function parseHostPort(
  text: string,
  defaultPort?: number,
): { host: string; port: number } | string {
  const t = text.trim();
  const m = /^([^:]+)(?::(\d{1,5}))?$/.exec(t);
  if (!m || !HOST.test(m[1]!)) return 'Enter an address such as 192.168.1.50:502';
  const port = m[2] === undefined ? defaultPort : Number(m[2]);
  if (port === undefined || !Number.isInteger(port) || port < 1 || port > 65535) {
    return m[2] === undefined
      ? 'Add the port, for example 192.168.1.50:502'
      : 'The port must be 1–65535';
  }
  return { host: m[1]!, port };
}

export interface BridgePlan {
  speaks: Speaks;
  /** Modbus TCP / raw: `host:port` of the device. BACnet/IP: the broadcast address (port optional). */
  address: string;
  /** Modbus TCP: be the device instead (the Simulator answers TCP clients). */
  simulate?: boolean;
  /** The address typed in the app's "Bridge address" field, so `--port` matches it. */
  bridgeUrl?: string;
}

export interface BridgeArgs {
  /** The options after the file name, or null while the plan is incomplete. */
  args: string | null;
  problem: string | null;
}

export function bridgeArgs(plan: BridgePlan): BridgeArgs {
  const parts: string[] = [];
  if (plan.speaks === 'modbus-tcp' && plan.simulate) {
    parts.push('--serve tcp://127.0.0.1:1502');
  } else if (plan.speaks === 'bacnet-ip') {
    const a = parseHostPort(plan.address, 47808);
    if (typeof a === 'string') {
      return { args: null, problem: 'Enter the broadcast address, for example 192.168.1.255' };
    }
    parts.push(`--udp-send udp://${a.host}:${a.port}`);
  } else {
    const a = parseHostPort(plan.address, plan.speaks === 'modbus-tcp' ? 502 : undefined);
    if (typeof a === 'string') return { args: null, problem: a };
    parts.push(`--target tcp://${a.host}:${a.port}`);
  }
  // keep the bridge on the port the app will connect to
  try {
    const u = plan.bridgeUrl ? new URL(plan.bridgeUrl) : null;
    if (u && (u.hostname === '127.0.0.1' || u.hostname === 'localhost') && u.port) {
      if (Number(u.port) !== DEFAULT_BRIDGE_PORT) parts.push(`--port ${Number(u.port)}`);
    }
  } catch {
    /* an invalid address is reported elsewhere */
  }
  return { args: parts.join(' '), problem: null };
}

/** One line to paste: download the bridge (always the current version), then run it. */
export function bridgeCommand(os: Os, args: string, scriptUrl: string = bridgeScriptUrl()): string {
  return os === 'windows'
    ? `curl.exe -O ${scriptUrl}; node ${BRIDGE_FILE} ${args}`
    : `curl -O ${scriptUrl} && node ${BRIDGE_FILE} ${args}`;
}

/** Where to paste it. */
export const SHELL_NAMES: Record<Os, string> = {
  windows: 'PowerShell',
  mac: 'Terminal',
  linux: 'a terminal',
};
