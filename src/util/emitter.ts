/** Minimal typed event emitter. A throwing listener never stops the others. */
export class Emitter<T> {
  private subs = new Set<(v: T) => void>();

  on(cb: (v: T) => void): () => void {
    this.subs.add(cb);
    return () => {
      this.subs.delete(cb);
    };
  }

  emit(v: T): void {
    for (const cb of [...this.subs]) {
      try {
        cb(v);
      } catch (e) {
        console.error('listener failed', e);
      }
    }
  }

  get size(): number {
    return this.subs.size;
  }
}
