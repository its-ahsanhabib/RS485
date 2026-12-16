export const DEFAULT_ORIGINS: string[];
export function parseTarget(text: string, allowPortZero?: boolean): { host: string; port: number };
export function encodeFrame(opcode: number, payload: Uint8Array): Buffer;
export function createFrameParser(maxMessage?: number): {
  push(chunk: Uint8Array): Array<{ opcode: number; data: Buffer }>;
};
export function startBridge(opts: {
  target?: string;
  serve?: string;
  udpSend?: string;
  udpBind?: number;
  udpHost?: string;
  allowHosts?: string[];
  port?: number;
  host?: string;
  allowOrigins?: string[];
  maxClients?: number;
  log?: (line: string) => void;
}): Promise<{ port: number; servePort?: number; udpPort?: number; close(): Promise<void> }>;
export function parseUdpAddress(text: string): { host: string; port: number };
