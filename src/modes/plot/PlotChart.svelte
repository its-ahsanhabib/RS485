<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import uPlot from 'uplot';
  import 'uplot/dist/uPlot.min.css';
  import { charts, nowSec, plotUi, resetView, setView, view } from './plot.svelte';
  import type { SeriesStore } from './seriesStore';

  let {
    store,
    unit,
    seriesIdx,
    live,
    bottom,
    height = 220,
    hoverX = $bindable(null),
    metaKey,
  }: {
    store: SeriesStore;
    unit: string;
    seriesIdx: number[];
    live: boolean;
    /** The lowest panel carries the time axis labels. */
    bottom: boolean;
    height?: number;
    hoverX?: number | null;
    /** Changes when the set of series changes: the chart is rebuilt. */
    metaKey: string;
  } = $props();

  let host: HTMLDivElement | undefined = $state();
  let u: uPlot | null = null;
  let raf = 0;
  let lastDraw = 0;
  let lastDataKey = '';
  let programmatic = 0;
  let themeTick = $state(0);

  const css = (name: string): string =>
    host ? getComputedStyle(host).getPropertyValue(name).trim() : '';
  const rightPad = $derived(seriesIdx.length <= 4 ? 112 : 14);

  /** Series names written at the right edge of the plot (only when there are ≤ 4 lines). */
  function directLabels(chart: uPlot): void {
    if (seriesIdx.length > 4) return;
    const ctx = chart.ctx;
    const pr = uPlot.pxRatio;
    const xs = chart.data[0] as ArrayLike<number>;
    const xMax = chart.scales.x!.max;
    if (!xs.length || xMax == null) return;
    let j = chart.valToIdx(xMax);
    while (j > 0 && xs[j]! > xMax) j--;
    const items: Array<{ y: number; name: string }> = [];
    for (let k = 1; k < chart.series.length; k++) {
      if (!chart.series[k]!.show) continue;
      const ys = chart.data[k] as ArrayLike<number | null>;
      let i = j;
      while (i >= 0 && ys[i] == null) i--;
      if (i < 0) continue;
      items.push({
        y: chart.valToPos(ys[i] as number, 'y', true),
        name: String(chart.series[k]!.label ?? ''),
      });
    }
    items.sort((a, b) => a.y - b.y);
    const gap = 14 * pr;
    for (let i = 1; i < items.length; i++)
      items[i]!.y = Math.max(items[i]!.y, items[i - 1]!.y + gap);
    ctx.save();
    ctx.font = `${11 * pr}px system-ui, sans-serif`;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left'; // uPlot leaves the shared context centred after drawing the axes
    ctx.fillStyle = css('--text') || '#111';
    const x = chart.bbox.left + chart.bbox.width + 6 * pr;
    const maxW = (rightPad - 10) * pr;
    for (const it of items) {
      let t = it.name;
      while (t.length > 1 && ctx.measureText(t).width > maxW) t = t.slice(0, -2) + '…';
      ctx.fillText(t, x, it.y);
    }
    ctx.restore();
  }

  function build() {
    if (!host) return;
    u?.destroy();
    u = null;
    charts.delete(unit);
    const ink = css('--text') || '#111';
    const muted = css('--muted') || '#666';
    const grid = css('--grid') || 'rgba(128,128,128,.25)';
    const yRange: uPlot.Scale.Range | undefined =
      plotUi.yMode === 'fixed' && plotUi.yMax > plotUi.yMin
        ? [plotUi.yMin, plotUi.yMax]
        : undefined;
    const axisBase = {
      stroke: muted,
      grid: { stroke: grid, width: 1 },
      ticks: { stroke: grid, width: 1, size: 4 },
      font: '11px system-ui, sans-serif',
    };

    const opts: uPlot.Options = {
      width: Math.max(200, host.clientWidth),
      height,
      padding: [8, rightPad, 0, 0],
      legend: { show: false },
      scales: { x: { time: true }, y: { auto: !yRange, range: yRange } },
      axes: [
        { ...axisBase, show: true, size: bottom ? 46 : 8, values: bottom ? undefined : () => [] },
        {
          ...axisBase,
          size: 54,
        },
      ],
      series: [
        {},
        ...seriesIdx.map((s) => {
          const m = store.meta[s]!;
          return {
            label: m.name,
            stroke: css(`--series-${m.slot + 1}`) || ink,
            width: 2,
            spanGaps: true,
            show: !plotUi.hidden[m.key],
            points: { show: false },
          } satisfies uPlot.Series;
        }),
      ],
      cursor: {
        drag: { x: true, y: false, dist: 6 },
        sync: { key: 'rs485plot' },
        points: { size: 7, width: 2 },
      },
      hooks: {
        setScale: [
          (chart, key) => {
            // a drag-select zoom made by the user (our own scale changes are flagged)
            if (
              key === 'x' &&
              !programmatic &&
              chart.scales.x!.min != null &&
              chart.scales.x!.max != null
            ) {
              setView(chart.scales.x!.min, chart.scales.x!.max);
            }
          },
        ],
        setCursor: [
          (chart) => {
            const i = chart.cursor.idx;
            hoverX = i == null ? null : ((chart.data[0] as ArrayLike<number>)[i] ?? null);
          },
        ],
        draw: [directLabels],
      },
      plugins: [
        {
          hooks: {
            ready: (chart) => {
              const over = chart.over;
              over.addEventListener(
                'wheel',
                (e) => {
                  e.preventDefault();
                  const min = chart.scales.x!.min;
                  const max = chart.scales.x!.max;
                  if (min == null || max == null) return;
                  const rect = over.getBoundingClientRect();
                  const frac = (e.clientX - rect.left) / rect.width;
                  if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
                    const d = (max - min) * 0.1 * Math.sign(e.deltaX || e.deltaY);
                    setView(min + d, max + d);
                  } else {
                    const f = e.deltaY < 0 ? 0.8 : 1.25;
                    const anchor = min + frac * (max - min);
                    setView(anchor - (anchor - min) * f, anchor + (max - anchor) * f);
                  }
                },
                { passive: false },
              );
              over.addEventListener('dblclick', () => resetView());
            },
          },
        },
      ],
    };
    u = new uPlot(opts, [[], ...seriesIdx.map(() => [] as number[])], host);
    charts.set(unit, u);
    lastDataKey = '';
    lastDraw = 0;
  }

  function tick(now: number) {
    raf = requestAnimationFrame(tick);
    const chart = u;
    if (!chart) return;
    const rows = store.rows;
    const manual = plotUi.xView;
    const following = live && !manual;
    const minGap = rows > 20000 ? 100 : 33; // very large windows redraw less often
    if (now - lastDraw < minGap) return;

    let x0: number;
    let x1: number;
    if (manual) {
      x0 = manual.min;
      x1 = manual.max;
    } else if (live) {
      x1 = nowSec();
      x0 = plotUi.windowSec ? x1 - plotUi.windowSec : (store.firstX ?? x1 - 60);
      if (x1 - x0 < 1) x0 = x1 - 1;
    } else {
      const f = store.firstX;
      const l = store.lastX;
      if (f === null || l === null) return;
      const pad = Math.max((l - f) * 0.02, 0.05);
      x0 = f - pad;
      x1 = l + pad;
    }
    view.x0 = x0;
    view.x1 = x1;

    const r0 = following && plotUi.windowSec ? Math.max(0, store.lowerBound(x0) - 1) : 0;
    const dataKey = `${rows}:${store.dropped}:${r0}:${metaKey}`;
    const scaleKey = `${x0.toFixed(3)}:${x1.toFixed(3)}`;
    const dataChanged = dataKey !== lastDataKey;
    if (!dataChanged && scaleKey === (chart as unknown as { _sk?: string })._sk) return;
    lastDraw = now;

    programmatic++;
    try {
      chart.batch(() => {
        if (dataChanged) {
          const c = store.columns(r0, rows, seriesIdx);
          chart.setData([c.xs, ...c.ys] as uPlot.AlignedData, true);
          lastDataKey = dataKey;
        }
        chart.setScale('x', { min: x0, max: x1 });
      });
    } finally {
      programmatic--;
    }
    (chart as unknown as { _sk?: string })._sk = scaleKey;
  }

  // Rebuild when the structure changes: series, Y axis mode, theme, or which store is shown.
  $effect(() => {
    void metaKey;
    void plotUi.yMode;
    void plotUi.yMin;
    void plotUi.yMax;
    void themeTick;
    void store;
    void rightPad;
    void host;
    untrack(build);
  });

  // Legend toggles: read the flags while tracking so a click re-runs this, then apply to uPlot.
  $effect(() => {
    const keys = seriesIdx.map((s) => store.meta[s]?.key);
    const hiddenFlags = keys.map((k) => (k ? !!plotUi.hidden[k] : false));
    untrack(() => {
      hiddenFlags.forEach((hide, i) => {
        const sr = u?.series[i + 1];
        if (u && sr && sr.show === hide) u.setSeries(i + 1, { show: !hide });
      });
    });
  });

  onMount(() => {
    raf = requestAnimationFrame(tick);
    const ro = new ResizeObserver(() => {
      if (u && host) u.setSize({ width: Math.max(200, host.clientWidth), height });
    });
    if (host) ro.observe(host);
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onTheme = () => themeTick++;
    mq.addEventListener('change', onTheme);
    const mo = new MutationObserver(onTheme);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      mq.removeEventListener('change', onTheme);
      mo.disconnect();
      u?.destroy();
      u = null;
      charts.delete(unit);
    };
  });
</script>

<div
  class="chart"
  bind:this={host}
  role="img"
  aria-label={`Chart of ${unit || 'values'} over time`}
></div>

<style>
  .chart {
    width: 100%;
  }
  .chart :global(.u-over),
  .chart :global(.u-under) {
    cursor: crosshair;
  }
</style>
