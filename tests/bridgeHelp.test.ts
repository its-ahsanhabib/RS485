import { describe, expect, it } from 'vitest';
import {
  bridgeArgs,
  bridgeCommand,
  bridgeScriptUrl,
  detectOs,
  parseHostPort,
} from '../src/transport/bridgeHelp';

const URL_ = 'https://its-ahsanhabib.github.io/RS485/rs485-bridge.mjs';

describe('detectOs', () => {
  it.each([
    [{ userAgentData: { platform: 'Windows' } }, 'windows'],
    [{ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }, 'windows'],
    [{ platform: 'MacIntel', userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' }, 'mac'],
    [{ userAgentData: { platform: 'macOS' } }, 'mac'],
    [{ userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' }, 'linux'],
    [{ userAgent: 'Mozilla/5.0 (X11; CrOS x86_64)' }, 'linux'],
    [{}, 'linux'],
    [undefined, 'linux'],
  ])('%j → %s', (nav, os) => expect(detectOs(nav)).toBe(os));
  it('does not mistake Darwin for Windows', () => {
    expect(detectOs({ userAgent: 'Darwin/23.0 (Macintosh)' })).toBe('mac');
  });
});

describe('parseHostPort', () => {
  it('accepts hosts and IPv4 with a port', () => {
    expect(parseHostPort('192.168.1.50:502')).toEqual({ host: '192.168.1.50', port: 502 });
    expect(parseHostPort(' plc-1.local:502 ')).toEqual({ host: 'plc-1.local', port: 502 });
    expect(parseHostPort('192.168.1.255', 47808)).toEqual({ host: '192.168.1.255', port: 47808 });
  });
  it.each([
    '',
    'a b',
    '1.2.3.4:',
    '1.2.3.4:99999',
    '1.2.3.4:0',
    'x;rm -rf ~',
    '$(id):502',
    'a&b:1',
    '-x:5',
    'a:b',
  ])('rejects %j', (t) => expect(typeof parseHostPort(t, 502)).toBe('string'));
  it('needs a port when there is no default', () => {
    expect(parseHostPort('192.168.1.50')).toMatch(/port/);
  });
});

describe('bridgeArgs', () => {
  it('Modbus TCP device', () => {
    expect(bridgeArgs({ speaks: 'modbus-tcp', address: '192.168.1.50' })).toEqual({
      args: '--target tcp://192.168.1.50:502',
      problem: null,
    });
  });
  it('simulator mode ignores the address', () => {
    expect(bridgeArgs({ speaks: 'modbus-tcp', address: '', simulate: true }).args).toBe(
      '--serve tcp://127.0.0.1:1502',
    );
  });
  it('BACnet/IP uses the broadcast address and the standard port', () => {
    expect(bridgeArgs({ speaks: 'bacnet-ip', address: '192.168.1.255' }).args).toBe(
      '--udp-send udp://192.168.1.255:47808',
    );
    expect(bridgeArgs({ speaks: 'bacnet-ip', address: '10.0.0.255:47809' }).args).toBe(
      '--udp-send udp://10.0.0.255:47809',
    );
  });
  it('raw needs host and port', () => {
    expect(bridgeArgs({ speaks: 'raw', address: '192.168.1.60' }).problem).toMatch(/port/);
    expect(bridgeArgs({ speaks: 'raw', address: '192.168.1.60:4001' }).args).toBe(
      '--target tcp://192.168.1.60:4001',
    );
  });
  it('adds --port when the app expects another one, only for a local bridge', () => {
    const base = { speaks: 'modbus-tcp' as const, address: '1.2.3.4:502' };
    expect(bridgeArgs({ ...base, bridgeUrl: 'ws://127.0.0.1:9000' }).args).toBe(
      '--target tcp://1.2.3.4:502 --port 9000',
    );
    expect(bridgeArgs({ ...base, bridgeUrl: 'ws://127.0.0.1:8765' }).args).toBe(
      '--target tcp://1.2.3.4:502',
    );
    expect(bridgeArgs({ ...base, bridgeUrl: 'wss://bridge.lan:9000' }).args).toBe(
      '--target tcp://1.2.3.4:502',
    );
    expect(bridgeArgs({ ...base, bridgeUrl: 'garbage' }).args).toBe('--target tcp://1.2.3.4:502');
  });
  it('a bad address gives a problem and no command', () => {
    const r = bridgeArgs({ speaks: 'bacnet-ip', address: 'nope nope' });
    expect(r.args).toBeNull();
    expect(r.problem).toMatch(/broadcast/);
  });
});

describe('bridgeCommand', () => {
  it('Windows: PowerShell with curl.exe (plain curl is an alias there)', () => {
    expect(bridgeCommand('windows', '--target tcp://1.2.3.4:502', URL_)).toBe(
      `curl.exe -O ${URL_}; node rs485-bridge.mjs --target tcp://1.2.3.4:502`,
    );
  });
  it('macOS and Linux: curl then node', () => {
    for (const os of ['mac', 'linux'] as const) {
      expect(bridgeCommand(os, '--target tcp://1.2.3.4:502', URL_)).toBe(
        `curl -O ${URL_} && node rs485-bridge.mjs --target tcp://1.2.3.4:502`,
      );
    }
  });
  it('the script URL follows the site address and base path', () => {
    expect(bridgeScriptUrl('https://x.github.io', '/RS485/')).toBe(
      'https://x.github.io/RS485/rs485-bridge.mjs',
    );
  });
});
