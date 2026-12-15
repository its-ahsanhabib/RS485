interface PickerHandle {
  createWritable(): Promise<{ write(data: Blob | string): Promise<void>; close(): Promise<void> }>;
}
type SavePicker = (opts: {
  suggestedName?: string;
  types?: Array<{ description: string; accept: Record<string, string[]> }>;
}) => Promise<PickerHandle>;

export type SaveResult = 'saved' | 'cancelled';

/**
 * Save text as a file. Uses the File System Access picker when available (Chrome/Edge), otherwise
 * a normal browser download.
 */
export async function saveTextFile(
  filename: string,
  text: string,
  mime = 'application/json',
): Promise<SaveResult> {
  const ext = filename.includes('.') ? filename.slice(filename.lastIndexOf('.')) : '';
  const picker = (globalThis as { showSaveFilePicker?: SavePicker }).showSaveFilePicker;
  if (picker) {
    try {
      const handle = await picker.call(globalThis, {
        suggestedName: filename,
        types: ext
          ? [{ description: `${ext.slice(1).toUpperCase()} file`, accept: { [mime]: [ext] } }]
          : undefined,
      });
      const w = await handle.createWritable();
      await w.write(text);
      await w.close();
      return 'saved';
    } catch (e) {
      const name = (e as { name?: string }).name;
      if (name === 'AbortError') return 'cancelled';
      // SecurityError (no user activation) or similar: fall through to a plain download
    }
  }
  const url = URL.createObjectURL(new Blob([text], { type: `${mime};charset=utf-8` }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return 'saved';
}

/** `rs485kit-20261215-135000.json` */
export function timestampedName(prefix: string, ext: string, d = new Date()): string {
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${prefix}-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.${ext}`;
}

/** Save binary data (e.g. a PNG). Same picker-or-download behaviour as `saveTextFile`. */
export async function saveBlobFile(filename: string, blob: Blob): Promise<SaveResult> {
  const ext = filename.includes('.') ? filename.slice(filename.lastIndexOf('.')) : '';
  const picker = (globalThis as { showSaveFilePicker?: SavePicker }).showSaveFilePicker;
  if (picker) {
    try {
      const handle = await picker.call(globalThis, {
        suggestedName: filename,
        types: ext
          ? [
              {
                description: `${ext.slice(1).toUpperCase()} file`,
                accept: { [blob.type || 'application/octet-stream']: [ext] },
              },
            ]
          : undefined,
      });
      const w = await handle.createWritable();
      await w.write(blob);
      await w.close();
      return 'saved';
    } catch (e) {
      if ((e as { name?: string }).name === 'AbortError') return 'cancelled';
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return 'saved';
}
