export type ToastKind = 'info' | 'success' | 'error';
export interface Toast {
  id: number;
  kind: ToastKind;
  text: string;
}

export const toasts = $state<{ items: Toast[] }>({ items: [] });
let next = 1;

/** Show a message. Errors stay longer. */
export function toast(kind: ToastKind, text: string, ms = kind === 'error' ? 9000 : 4500): number {
  const id = next++;
  toasts.items.push({ id, kind, text });
  if (toasts.items.length > 5) toasts.items.shift();
  setTimeout(() => dismissToast(id), ms);
  return id;
}

export function dismissToast(id: number): void {
  const i = toasts.items.findIndex((t) => t.id === id);
  if (i >= 0) toasts.items.splice(i, 1);
}
