import type uPlot from 'uplot';

export interface PngPanel {
  title: string;
  chart: uPlot;
}
export interface PngLegendItem {
  color: string;
  label: string;
}

/**
 * Compose the visible charts into one PNG: a legend line, then each panel with its unit as a
 * title. uPlot draws to a canvas, so this stacks those canvases on a surface-coloured background.
 */
export function composePng(
  panels: readonly PngPanel[],
  legend: readonly PngLegendItem[],
  opts: { background: string; ink: string; muted: string; title: string },
): Promise<Blob | null> {
  const canvases = panels.map((p) => ({ title: p.title, canvas: p.chart.ctx.canvas }));
  if (canvases.length === 0) return Promise.resolve(null);
  const pr = Math.max(
    1,
    canvases[0]!.canvas.width /
      Math.max(1, canvases[0]!.canvas.clientWidth || canvases[0]!.canvas.width),
  );
  const width = Math.max(...canvases.map((c) => c.canvas.width));
  const pad = 12 * pr;
  const line = 20 * pr;

  // measure the legend (wrapping)
  const probe = document.createElement('canvas').getContext('2d')!;
  probe.font = `${12 * pr}px system-ui, sans-serif`;
  const rows: PngLegendItem[][] = [[]];
  let x = pad;
  for (const item of legend) {
    const w = 26 * pr + probe.measureText(item.label).width + 18 * pr;
    if (x + w > width - pad && rows[rows.length - 1]!.length) {
      rows.push([]);
      x = pad;
    }
    rows[rows.length - 1]!.push(item);
    x += w;
  }
  const headH = pad + line + rows.length * line + pad / 2;
  const height = headH + canvases.reduce((h, c) => h + line + c.canvas.height, 0) + pad;

  const out = document.createElement('canvas');
  out.width = width;
  out.height = height;
  const ctx = out.getContext('2d')!;
  ctx.fillStyle = opts.background;
  ctx.fillRect(0, 0, width, height);
  ctx.textBaseline = 'middle';
  ctx.font = `600 ${13 * pr}px system-ui, sans-serif`;
  ctx.fillStyle = opts.ink;
  ctx.fillText(opts.title, pad, pad + line / 2);
  ctx.font = `${12 * pr}px system-ui, sans-serif`;
  let y = pad + line;
  for (const row of rows) {
    let lx = pad;
    for (const item of row) {
      ctx.strokeStyle = item.color;
      ctx.lineWidth = 2 * pr;
      ctx.beginPath();
      ctx.moveTo(lx, y + line / 2);
      ctx.lineTo(lx + 18 * pr, y + line / 2);
      ctx.stroke();
      ctx.fillStyle = opts.ink; // text wears the text colour; the key carries the series colour
      ctx.fillText(item.label, lx + 24 * pr, y + line / 2);
      lx += 26 * pr + ctx.measureText(item.label).width + 18 * pr;
    }
    y += line;
  }
  y = headH;
  for (const c of canvases) {
    ctx.fillStyle = opts.muted;
    ctx.fillText(c.title, pad, y + line / 2);
    y += line;
    ctx.drawImage(c.canvas, 0, y);
    y += c.canvas.height;
  }
  return new Promise((resolve) => out.toBlob((b) => resolve(b), 'image/png'));
}
