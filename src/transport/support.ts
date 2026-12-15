export interface SerialSupport {
  supported: boolean;
  /** Human-readable reason when unsupported. */
  reason: string | null;
}

interface EnvLike {
  isSecureContext?: boolean;
  navigator?: { serial?: unknown };
}

/**
 * Detect Web Serial availability. `env` is injectable for tests; defaults to globalThis.
 * Web Serial needs a Chromium desktop browser and a secure context (HTTPS or localhost).
 */
export function detectSerialSupport(env: EnvLike = globalThis as EnvLike): SerialSupport {
  if (env.isSecureContext === false) {
    return {
      supported: false,
      reason: 'Web Serial needs HTTPS or localhost. Open the app over a secure connection.',
    };
  }
  if (!env.navigator || !('serial' in env.navigator) || !env.navigator.serial) {
    return {
      supported: false,
      reason: 'This browser has no Web Serial. Use Chrome or Edge on desktop.',
    };
  }
  return { supported: true, reason: null };
}
