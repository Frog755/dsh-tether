export type AnyUiNode = Record<string, unknown>;

export const DEFAULT_CHART_PALETTE = [
  '#4D6BFE',
  '#10B981',
  '#F59E0B',
  '#EF4444',
  '#8B5CF6',
  '#06B6D4',
  '#EC4899',
  '#84CC16',
];

export const MAX_CHART_SERIES = 12;
export const MAX_CHART_POINTS = 200;

export type ChartKind = 'bars' | 'line' | 'area' | 'donut' | 'radar' | 'gauge' | 'scatter';

export interface ChartPoint {
  label: string;
  value: number;
  color?: string;
}

export interface ChartSeries {
  label: string;
  color?: string;
  data: ChartPoint[];
}

export interface ChartTableData {
  headers: string[];
  rows: string[][];
}

export interface ChartModel {
  title: string;
  kind: ChartKind;
  horizontal: boolean;
  stacked: boolean;
  palette: string[];
  series: ChartSeries[];
  truncated: boolean;
  summaryText: string;
  tableData: ChartTableData;
}

export function uiNum(v: unknown, fallback = 0): number {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function uiStr(v: unknown, fallback = ''): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return fallback;
}

export function formatChartCompact(v: number): string {
  if (!Number.isFinite(v)) return '0';
  const abs = Math.abs(v);
  if (abs >= 1_000_000) return `${(v / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (abs >= 10_000) return `${(v / 1_000).toFixed(1).replace(/\.0$/, '')}k`;
  if (Number.isInteger(v)) return String(v);
  return v.toFixed(2).replace(/\.?0+$/, '');
}

/**
 * Parse a `dsh-ui` JSON payload into top-level UI nodes.
 * Concrete typed components (e.g., `{ type: "checklist", items: [...] }`) are always kept intact
 * before checking whether an untyped wrapper object contains an `items` array.
 */
export function parseDshUiPayload(raw: string): AnyUiNode[] | null {
  const trimmed = raw.trim();
  if (!trimmed || (!trimmed.startsWith('{') && !trimmed.startsWith('['))) return null;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (Array.isArray(parsed)) {
      const items = parsed.filter((x): x is AnyUiNode => Boolean(x && typeof x === 'object' && !Array.isArray(x)));
      return items.length > 0 ? items : null;
    }
    if (parsed && typeof parsed === 'object') {
      const obj = parsed as AnyUiNode;
      // 1. Check concrete typed component FIRST so `{ type: "checklist", items: [...] }` is not stripped.
      if (typeof obj.type === 'string' && obj.type.trim().length > 0) {
        return [obj];
      }
      // 2. Otherwise check wrapper object `{ items: [...] }`.
      if (Array.isArray(obj.items)) {
        const items = obj.items.filter((x): x is AnyUiNode => Boolean(x && typeof x === 'object' && !Array.isArray(x)));
        return items.length > 0 ? items : null;
      }
    }
  } catch {
    return null;
  }
  return null;
}

const DIRECT_CHART_TYPES = new Set([
  'bar',
  'bars',
  'hbar',
  'horizontal-bars',
  'line',
  'bigline',
  'area',
  'pie',
  'donut',
  'ring',
  'funnel',
  'radar',
  'gauge',
  'scatter',
]);

export function isChartNodeType(rawType: string): boolean {
  const t = rawType.trim().toLowerCase();
  return t === 'chart' || t === 'echart' || DIRECT_CHART_TYPES.has(t);
}

function parsePalette(node: AnyUiNode): string[] {
  if (Array.isArray(node.palette)) {
    const custom = node.palette.filter((c): c is string => typeof c === 'string' && c.trim().length > 0);
    if (custom.length > 0) return custom;
  }
  return DEFAULT_CHART_PALETTE;
}

function normalizePoints(raw: unknown, fallbackLabels?: string[]): { points: ChartPoint[]; truncated: boolean } {
  if (!Array.isArray(raw)) return { points: [], truncated: false };
  const out: ChartPoint[] = [];
  let truncated = false;
  for (let idx = 0; idx < raw.length; idx++) {
    if (out.length >= MAX_CHART_POINTS) {
      truncated = true;
      break;
    }
    const item = raw[idx];
    if (typeof item === 'number' && Number.isFinite(item)) {
      out.push({ label: fallbackLabels?.[idx] ?? String(idx + 1), value: item });
      continue;
    }
    if (item && typeof item === 'object') {
      const obj = item as AnyUiNode;
      const val = uiNum(obj.value ?? obj.y ?? obj.count ?? obj.score, NaN);
      if (!Number.isFinite(val)) continue;
      out.push({
        label: uiStr(obj.label ?? obj.name ?? obj.x ?? fallbackLabels?.[idx] ?? String(idx + 1)),
        value: val,
        color: typeof obj.color === 'string' ? obj.color : undefined,
      });
    }
  }
  return { points: out, truncated };
}

function resolveChartKind(rawKind: string): ChartKind {
  if (rawKind === 'pie' || rawKind === 'donut' || rawKind === 'ring' || rawKind === 'funnel') return 'donut';
  if (rawKind === 'area') return 'area';
  if (rawKind === 'line' || rawKind === 'bigline') return 'line';
  if (rawKind === 'radar') return 'radar';
  if (rawKind === 'gauge') return 'gauge';
  if (rawKind === 'scatter') return 'scatter';
  return 'bars';
}

const KIND_LABELS: Record<ChartKind, string> = {
  bars: '柱状图',
  line: '折线图',
  area: '面积图',
  donut: '环形图',
  radar: '雷达图',
  gauge: '仪表盘',
  scatter: '散点图',
};

function buildTableAndSummary(
  title: string,
  kind: ChartKind,
  series: ChartSeries[],
  horizontal: boolean,
): { tableData: ChartTableData; summaryText: string } {
  if (series.length === 0) {
    return {
      tableData: { headers: [], rows: [] },
      summaryText: title ? `${title}：暂无数据` : '暂无图表数据',
    };
  }

  if (kind === 'donut') {
    const pts = series[0].data.filter(p => p.value > 0);
    const total = pts.reduce((acc, p) => acc + p.value, 0);
    if (pts.length === 0 || total <= 0) {
      return {
        tableData: {
          headers: ['分类', '数值'],
          rows: series[0].data.map(p => [p.label, formatChartCompact(p.value)]),
        },
        summaryText: `${title ? `${title}，` : ''}环形图，暂无正数数据`,
      };
    }
    let maxPt = pts[0];
    for (const p of pts) {
      if (p.value > maxPt.value) maxPt = p;
    }
    const maxPct = Math.round((maxPt.value / total) * 1000) / 10;
    const rows = pts.map(p => [
      p.label,
      formatChartCompact(p.value),
      `${Math.round((p.value / total) * 1000) / 10}%`,
    ]);
    return {
      tableData: { headers: ['分类', '数值', '占比'], rows },
      summaryText: `${title ? `${title}，` : ''}环形图，共 ${pts.length} 项，总计 ${formatChartCompact(total)}，最大项为 ${maxPt.label}（${maxPct}%）`,
    };
  }

  if (kind === 'gauge') {
    const pt = series[0].data[0];
    return {
      tableData: {
        headers: ['指标', '数值'],
        rows: pt ? [[pt.label, formatChartCompact(pt.value)]] : [],
      },
      summaryText: pt
        ? `${title ? `${title}，` : ''}仪表盘，${pt.label} 为 ${formatChartCompact(pt.value)}`
        : '仪表盘，暂无数据',
    };
  }

  const categories = series[0].data.map(p => p.label);
  const headers = ['项目', ...series.map(s => s.label)];
  const rows = categories.map((cat, ci) => [
    cat,
    ...series.map(s => {
      const pt = s.data[ci];
      return pt ? formatChartCompact(pt.value) : '—';
    }),
  ]);
  const allValues = series.flatMap(s => s.data.map(p => p.value));
  const minV = allValues.length > 0 ? Math.min(...allValues) : 0;
  const maxV = allValues.length > 0 ? Math.max(...allValues) : 0;
  const kindText = kind === 'bars' && horizontal ? '横向柱状图' : KIND_LABELS[kind];
  const seriesPart = series.length > 1 ? `${series.length} 组系列、` : '';
  const summaryText = `${title ? `${title}，` : ''}${kindText}，${seriesPart}共 ${categories.length} 项，数值范围 ${formatChartCompact(minV)} 至 ${formatChartCompact(maxV)}`;

  return {
    tableData: { headers, rows },
    summaryText,
  };
}

/**
 * Compute stacked bar min/max bounds with positive and negative values accumulated separately.
 */
export function computeStackedBounds(series: ChartSeries[], count: number): { minY: number; maxY: number } {
  let minY = 0;
  let maxY = 0;
  for (let i = 0; i < count; i++) {
    let posSum = 0;
    let negSum = 0;
    for (const s of series) {
      const v = s.data[i]?.value ?? 0;
      if (v > 0) posSum += v;
      else if (v < 0) negSum += v;
    }
    if (posSum > maxY) maxY = posSum;
    if (negSum < minY) minY = negSum;
  }
  return { minY, maxY };
}

export function extractChartModel(node: AnyUiNode): ChartModel {
  const type = uiStr(node.type).toLowerCase();
  const palette = parsePalette(node);
  let title = uiStr(node.title);
  const explicitKind = uiStr(node.kind ?? node.preset ?? node.chartType).toLowerCase();
  const typeAsKind = DIRECT_CHART_TYPES.has(type) ? type : '';
  let rawKind = explicitKind || typeAsKind || 'bars';
  let horizontal = Boolean(node.horizontal) || rawKind === 'hbar' || rawKind === 'horizontal-bars';
  let stacked = Boolean(node.stacked);
  let series: ChartSeries[] = [];
  let truncated = false;

  // Support ECharts full option mode
  if (type === 'echart' && node.option && typeof node.option === 'object') {
    const opt = node.option as AnyUiNode;
    if (!title && opt.title && typeof opt.title === 'object') {
      title = uiStr((opt.title as AnyUiNode).text);
    }
    const xAxisObj = Array.isArray(opt.xAxis) ? (opt.xAxis[0] as AnyUiNode | undefined) : (opt.xAxis as AnyUiNode | undefined);
    const yAxisObj = Array.isArray(opt.yAxis) ? (opt.yAxis[0] as AnyUiNode | undefined) : (opt.yAxis as AnyUiNode | undefined);
    let categories: string[] = [];
    if (Array.isArray(xAxisObj?.data)) {
      categories = (xAxisObj.data as unknown[]).map(x => uiStr(x));
    } else if (Array.isArray(yAxisObj?.data)) {
      categories = (yAxisObj.data as unknown[]).map(x => uiStr(x));
      horizontal = true;
    }
    const rawSeries = Array.isArray(opt.series)
      ? (opt.series as AnyUiNode[])
      : opt.series && typeof opt.series === 'object'
        ? [opt.series as AnyUiNode]
        : [];
    if (rawSeries.length > MAX_CHART_SERIES) truncated = true;
    const boundedRawSeries = rawSeries.slice(0, MAX_CHART_SERIES);
    if (boundedRawSeries.length > 0) {
      rawKind = uiStr(boundedRawSeries[0].type, rawKind).toLowerCase();
      if (rawKind === 'line' && boundedRawSeries[0].areaStyle) rawKind = 'area';
      if (boundedRawSeries.some(s => Boolean(s.stack))) stacked = true;
      series = boundedRawSeries
        .map((s, idx) => {
          const norm = normalizePoints(s.data, categories);
          if (norm.truncated) truncated = true;
          return {
            label: uiStr(s.name ?? s.label, `系列 ${idx + 1}`),
            color: typeof s.color === 'string' ? s.color : undefined,
            data: norm.points,
          };
        })
        .filter(s => s.data.length > 0);
    }
  }

  if (series.length === 0 && Array.isArray(node.series) && node.series.length > 0) {
    const fallbackLabels = Array.isArray(node.labels)
      ? (node.labels as unknown[]).map(x => uiStr(x))
      : Array.isArray(node.categories)
        ? (node.categories as unknown[]).map(x => uiStr(x))
        : undefined;
    if (node.series.length > MAX_CHART_SERIES) truncated = true;
    series = (node.series as AnyUiNode[])
      .slice(0, MAX_CHART_SERIES)
      .map((s, idx) => {
        const norm = normalizePoints(s?.data, fallbackLabels);
        if (norm.truncated) truncated = true;
        return {
          label: uiStr(s?.label ?? s?.name, `系列 ${idx + 1}`),
          color: typeof s?.color === 'string' ? s.color : undefined,
          data: norm.points,
        };
      })
      .filter(s => s.data.length > 0);
  }

  if (series.length === 0) {
    const fallbackLabels = Array.isArray(node.labels)
      ? (node.labels as unknown[]).map(x => uiStr(x))
      : Array.isArray(node.categories)
        ? (node.categories as unknown[]).map(x => uiStr(x))
        : undefined;
    const norm = normalizePoints(node.data ?? node.values ?? node.items, fallbackLabels);
    if (norm.truncated) truncated = true;
    if (norm.points.length > 0) {
      series = [{ label: title || '数值', data: norm.points }];
    }
  }

  const kind = resolveChartKind(rawKind);
  const { tableData, summaryText } = buildTableAndSummary(title, kind, series, horizontal);

  return {
    title,
    kind,
    horizontal,
    stacked,
    palette,
    series,
    truncated,
    summaryText,
    tableData,
  };
}
