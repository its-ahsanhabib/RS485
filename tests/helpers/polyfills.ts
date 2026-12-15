// Node 18 has no global CustomEvent (Dexie's close() fires one). Browsers and Node 19+ do.
if (typeof (globalThis as { CustomEvent?: unknown }).CustomEvent === 'undefined') {
  class CustomEventPolyfill<T> extends Event {
    detail: T | null;
    constructor(type: string, init?: { detail?: T; bubbles?: boolean; cancelable?: boolean }) {
      super(type, init);
      this.detail = init?.detail ?? null;
    }
  }
  (globalThis as unknown as { CustomEvent: unknown }).CustomEvent = CustomEventPolyfill;
}
