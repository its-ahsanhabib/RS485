export const confirmState = $state({
  open: false,
  message: '',
  confirmLabel: 'OK',
  danger: false,
});

let resolver: ((v: boolean) => void) | null = null;

/** In-app replacement for window.confirm. Resolves false if dismissed. */
export function askConfirm(
  message: string,
  opts: { confirmLabel?: string; danger?: boolean } = {},
): Promise<boolean> {
  resolver?.(false);
  confirmState.message = message;
  confirmState.confirmLabel = opts.confirmLabel ?? 'OK';
  confirmState.danger = opts.danger ?? false;
  confirmState.open = true;
  return new Promise((resolve) => {
    resolver = resolve;
  });
}

export function answerConfirm(v: boolean): void {
  confirmState.open = false;
  const r = resolver;
  resolver = null;
  r?.(v);
}
