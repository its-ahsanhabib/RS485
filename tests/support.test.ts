import { describe, expect, it } from 'vitest';
import { detectSerialSupport } from '../src/transport/support';

describe('detectSerialSupport', () => {
  it('is supported with navigator.serial in a secure context', () => {
    expect(detectSerialSupport({ isSecureContext: true, navigator: { serial: {} } })).toEqual({
      supported: true,
      reason: null,
    });
  });

  it('tells the user to use Chrome or Edge when navigator.serial is missing', () => {
    const r = detectSerialSupport({ isSecureContext: true, navigator: {} });
    expect(r.supported).toBe(false);
    expect(r.reason).toMatch(/Chrome or Edge/);
  });

  it('reports an insecure context', () => {
    const r = detectSerialSupport({ isSecureContext: false, navigator: { serial: {} } });
    expect(r.supported).toBe(false);
    expect(r.reason).toMatch(/HTTPS/);
  });

  it('handles a missing navigator (e.g. Node)', () => {
    expect(detectSerialSupport({}).supported).toBe(false);
  });
});
