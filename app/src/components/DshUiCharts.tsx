import React, { useMemo, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import Svg, {
  Circle,
  G,
  Line,
  Path,
  Polygon,
  Polyline,
  Rect,
  SvgXml,
  Text as SvgText,
} from 'react-native-svg';
import type { AppTheme } from '../theme.ts';
import {
  computeStackedBounds,
  extractChartModel,
  formatChartCompact,
  uiNum,
  uiStr,
  type AnyUiNode,
  type ChartTableData,
} from '../utils/dshChartModel.ts';
import { sanitizeSvgXml } from '../utils/safeRichContent.ts';
import { RichContentBoundary } from './RichContentBoundary.tsx';

const MAX_DIAGRAM_NODES = 60;
const MAX_DIAGRAM_EDGES = 120;

export const SparklineSvg = React.memo(function SparklineSvg({
  values,
  color,
  width = 110,
  height = 28,
}: {
  values: number[];
  color: string;
  width?: number;
  height?: number;
}) {
  const pts = useMemo(() => {
    const clean = values.filter(Number.isFinite).slice(0, 120);
    if (clean.length < 2) return '';
    const min = Math.min(...clean);
    const max = Math.max(...clean);
    const span = max - min || 1;
    const pad = 3;
    return clean
      .map((v, i) => {
        const x = pad + (i / (clean.length - 1)) * (width - pad * 2);
        const y = height - pad - ((v - min) / span) * (height - pad * 2);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
  }, [height, values, width]);

  if (!pts) return null;
  return (
    <Svg width={width} height={height}>
      <Polyline points={pts} fill="none" stroke={color} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
    </Svg>
  );
});

const ChartDataTable = React.memo(function ChartDataTable({
  tableData,
  theme,
}: {
  tableData: ChartTableData;
  theme: AppTheme;
}) {
  if (tableData.headers.length === 0 || tableData.rows.length === 0) {
    return <Text style={{ color: theme.textMuted, fontSize: 12 }}>暂无表格数据</Text>;
  }
  return (
    <ScrollView
      horizontal
      nestedScrollEnabled
      showsHorizontalScrollIndicator
      style={[styles.dataTableWrap, { borderColor: theme.border, backgroundColor: theme.surface }]}
    >
      <View>
        <View style={[styles.dataTableRow, { backgroundColor: theme.surfaceAlt, borderBottomColor: theme.border }]}>
          {tableData.headers.map((h, ci) => (
            <Text key={ci} style={[styles.dataTableCell, styles.dataTableHeader, { color: theme.text }]}>
              {h}
            </Text>
          ))}
        </View>
        {tableData.rows.map((row, ri) => (
          <View
            key={ri}
            style={[
              styles.dataTableRow,
              { borderBottomColor: ri === tableData.rows.length - 1 ? 'transparent' : theme.divider },
            ]}
          >
            {row.map((cell, ci) => (
              <Text
                key={ci}
                style={[
                  styles.dataTableCell,
                  {
                    color: ci === 0 ? theme.text : theme.textSecondary,
                    fontWeight: ci === 0 ? '600' : '400',
                    fontVariant: ci > 0 ? ['tabular-nums'] : undefined,
                  },
                ]}
              >
                {cell}
              </Text>
            ))}
          </View>
        ))}
      </View>
    </ScrollView>
  );
});

export const DshChartView = React.memo(function DshChartView({
  node,
  theme,
}: {
  node: AnyUiNode;
  theme: AppTheme;
}) {
  const [showTable, setShowTable] = useState(false);
  const model = useMemo(() => extractChartModel(node), [node]);
  const { title, kind, horizontal, stacked, palette, series, truncated, summaryText, tableData } = model;

  if (series.length === 0) {
    return (
      <View
        accessible
        accessibilityLabel={summaryText}
        style={[styles.emptyBox, { backgroundColor: theme.surfaceAlt, borderColor: theme.divider }]}
      >
        <Text style={{ color: theme.textMuted, fontSize: 13 }}>
          {title ? `${title}（暂无可绘制数据）` : '暂无可绘制图表数据'}
        </Text>
      </View>
    );
  }

  const gridColor = theme.mode === 'dark' ? 'rgba(255,255,255,0.10)' : 'rgba(15,23,42,0.09)';
  const zeroAxisColor = theme.mode === 'dark' ? 'rgba(255,255,255,0.28)' : 'rgba(15,23,42,0.24)';
  const labelColor = theme.textMuted;

  const renderHeader = () => (
    <View style={styles.chartHeader}>
      <View style={styles.chartHeaderText}>
        {title ? <Text style={[styles.chartTitle, { color: theme.text }]}>{title}</Text> : null}
        <Text style={[styles.chartSummary, { color: theme.textMuted }]} numberOfLines={2}>
          {summaryText}
          {truncated ? '（已按渲染预算截断）' : ''}
        </Text>
      </View>
      {tableData.rows.length > 0 ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={showTable ? '切换回图表视图' : '查看图表数据表'}
          accessibilityState={{ selected: showTable }}
          onPress={() => setShowTable(v => !v)}
          style={({ pressed }) => [
            styles.viewToggleBtn,
            { backgroundColor: theme.surfaceAlt, opacity: pressed ? 0.7 : 1 },
          ]}
        >
          <Text style={{ color: theme.accent, fontSize: 12, fontWeight: '600' }}>
            {showTable ? '看图表' : '数据表'}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );

  const renderLegend = () => {
    if (series.length <= 1 || kind === 'donut') return null;
    return (
      <View style={styles.legendWrap}>
        {series.map((s, si) => (
          <View key={si} style={styles.legendItem}>
            <View style={[styles.legendDot, { backgroundColor: s.color || palette[si % palette.length] }]} />
            <Text style={{ color: theme.textSecondary, fontSize: 12 }}>{s.label}</Text>
          </View>
        ))}
      </View>
    );
  };

  if (showTable) {
    return (
      <View
        accessible
        accessibilityLabel={summaryText}
        style={[styles.chartCard, { backgroundColor: theme.surface, borderColor: theme.divider }]}
      >
        {renderHeader()}
        <ChartDataTable tableData={tableData} theme={theme} />
      </View>
    );
  }

  // 1) Donut / Pie
  if (kind === 'donut') {
    const pts = series[0].data.filter(p => p.value > 0);
    const total = pts.reduce((sum, p) => sum + p.value, 0);
    if (pts.length === 0 || total <= 0) {
      return (
        <View
          accessible
          accessibilityLabel={summaryText}
          style={[styles.chartCard, { backgroundColor: theme.surface, borderColor: theme.divider }]}
        >
          {renderHeader()}
          <View style={[styles.emptyBox, { backgroundColor: theme.surfaceAlt, borderColor: theme.divider }]}>
            <Text style={{ color: theme.textMuted, fontSize: 13 }}>暂无正数可绘制数据</Text>
          </View>
        </View>
      );
    }

    const size = 156;
    const cx = size / 2;
    const cy = size / 2;
    const rOuter = 64;
    const rInner = 38;
    let angle = -Math.PI / 2;

    const slices = pts.map((p, idx) => {
      const frac = p.value / total;
      const sweep = Math.min(frac * Math.PI * 2, Math.PI * 1.9999);
      const start = angle;
      const end = angle + sweep;
      angle = end;
      const x1 = cx + rOuter * Math.cos(start);
      const y1 = cy + rOuter * Math.sin(start);
      const x2 = cx + rOuter * Math.cos(end);
      const y2 = cy + rOuter * Math.sin(end);
      const x3 = cx + rInner * Math.cos(end);
      const y3 = cy + rInner * Math.sin(end);
      const x4 = cx + rInner * Math.cos(start);
      const y4 = cy + rInner * Math.sin(start);
      const largeArc = sweep > Math.PI ? 1 : 0;
      const d = `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${rOuter} ${rOuter} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} L ${x3.toFixed(2)} ${y3.toFixed(2)} A ${rInner} ${rInner} 0 ${largeArc} 0 ${x4.toFixed(2)} ${y4.toFixed(2)} Z`;
      return {
        d,
        color: p.color || palette[idx % palette.length],
        label: p.label,
        value: p.value,
        pct: Math.round(frac * 1000) / 10,
      };
    });

    return (
      <View
        accessible
        accessibilityLabel={summaryText}
        style={[styles.chartCard, { backgroundColor: theme.surface, borderColor: theme.divider }]}
      >
        {renderHeader()}
        <View style={styles.donutLayout}>
          <Svg width={size} height={size}>
            {slices.map((s, i) => (
              <Path key={i} d={s.d} fill={s.color} />
            ))}
            <SvgText x={cx} y={cy - 2} fill={theme.text} fontSize={14} fontWeight="700" textAnchor="middle">
              {formatChartCompact(total)}
            </SvgText>
            <SvgText x={cx} y={cy + 14} fill={labelColor} fontSize={10} textAnchor="middle">
              总计
            </SvgText>
          </Svg>
          <View style={styles.donutLegend}>
            {slices.map((s, i) => (
              <View key={i} style={styles.donutLegendRow}>
                <View style={[styles.legendDot, { backgroundColor: s.color }]} />
                <Text style={{ color: theme.text, fontSize: 12, flex: 1 }} numberOfLines={1}>
                  {s.label}
                </Text>
                <Text style={{ color: theme.textSecondary, fontSize: 12, fontWeight: '600', fontVariant: ['tabular-nums'] }}>
                  {formatChartCompact(s.value)} ({s.pct}%)
                </Text>
              </View>
            ))}
          </View>
        </View>
      </View>
    );
  }

  // 2) Gauge
  if (kind === 'gauge') {
    const pt = series[0].data[0];
    const rawMax = uiNum(node.max, 100);
    const maxVal = rawMax > 0 ? rawMax : 100;
    const pct = Math.max(0, Math.min(1, pt.value / maxVal));
    const w = 180;
    const h = 112;
    const cx = w / 2;
    const cy = 94;
    const r = 70;
    const endAngle = Math.PI + pct * Math.PI;
    const bgPath = `M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${cx + r} ${cy}`;
    const ex = cx + r * Math.cos(endAngle);
    const ey = cy + r * Math.sin(endAngle);
    const fgPath = pct > 0 ? `M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${ex.toFixed(1)} ${ey.toFixed(1)}` : '';
    const color = pt.color || palette[0];
    return (
      <View
        accessible
        accessibilityLabel={summaryText}
        style={[styles.chartCard, { backgroundColor: theme.surface, borderColor: theme.divider }]}
      >
        {renderHeader()}
        <View style={{ alignItems: 'center' }}>
          <Svg width={w} height={h}>
            <Path d={bgPath} fill="none" stroke={gridColor} strokeWidth={12} strokeLinecap="round" />
            {fgPath ? (
              <Path d={fgPath} fill="none" stroke={color} strokeWidth={12} strokeLinecap="round" />
            ) : null}
            <SvgText x={cx} y={cy - 12} fill={theme.text} fontSize={20} fontWeight="700" textAnchor="middle">
              {formatChartCompact(pt.value)}
            </SvgText>
            <SvgText x={cx} y={cy + 8} fill={labelColor} fontSize={11} textAnchor="middle">
              {pt.label}
            </SvgText>
          </Svg>
        </View>
      </View>
    );
  }

  // 3) Radar
  if (kind === 'radar') {
    const labels = series[0].data.map(p => p.label);
    const n = Math.max(3, labels.length);
    const maxVal = Math.max(1e-6, ...series.flatMap(s => s.data.map(p => Math.abs(p.value))));
    const size = 220;
    const cx = size / 2;
    const cy = size / 2;
    const r = 72;
    const ptAt = (idx: number, ratio: number) => {
      const a = -Math.PI / 2 + (idx / n) * Math.PI * 2;
      return { x: cx + r * ratio * Math.cos(a), y: cy + r * ratio * Math.sin(a) };
    };
    return (
      <View
        accessible
        accessibilityLabel={summaryText}
        style={[styles.chartCard, { backgroundColor: theme.surface, borderColor: theme.divider }]}
      >
        {renderHeader()}
        {renderLegend()}
        <View style={{ alignItems: 'center' }}>
          <Svg width={size} height={size}>
            {[0.33, 0.66, 1].map((lv, li) => (
              <Polygon
                key={li}
                points={Array.from({ length: n }, (_, i) => {
                  const p = ptAt(i, lv);
                  return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
                }).join(' ')}
                fill="none"
                stroke={gridColor}
                strokeWidth={1}
              />
            ))}
            {labels.map((lbl, i) => {
              const p = ptAt(i, 1.22);
              return (
                <SvgText key={i} x={p.x} y={p.y + 3} fill={labelColor} fontSize={10} textAnchor="middle">
                  {lbl.slice(0, 8)}
                </SvgText>
              );
            })}
            {series.map((s, si) => {
              const color = s.color || palette[si % palette.length];
              const poly = labels
                .map((_, i) => {
                  const v = Math.max(0, s.data[i]?.value ?? 0) / maxVal;
                  const p = ptAt(i, v);
                  return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
                })
                .join(' ');
              return <Polygon key={si} points={poly} fill={color} fillOpacity={0.22} stroke={color} strokeWidth={2} />;
            })}
          </Svg>
        </View>
      </View>
    );
  }

  // 4) Horizontal Bars (supports single-series & multi-series grouped/stacked; zero stays 0 width)
  if (kind === 'bars' && horizontal) {
    const categories = series[0].data.map(p => p.label);
    const maxAbs = Math.max(
      1e-6,
      ...(stacked && series.length > 1
        ? categories.map((_, ci) => {
            const pos = series.reduce((acc, s) => acc + Math.max(0, s.data[ci]?.value ?? 0), 0);
            const neg = series.reduce((acc, s) => acc + Math.abs(Math.min(0, s.data[ci]?.value ?? 0)), 0);
            return Math.max(pos, neg);
          })
        : series.flatMap(s => s.data.map(p => Math.abs(p.value)))),
    );

    return (
      <View
        accessible
        accessibilityLabel={summaryText}
        style={[styles.chartCard, { backgroundColor: theme.surface, borderColor: theme.divider }]}
      >
        {renderHeader()}
        {renderLegend()}
        <View style={{ gap: 10 }}>
          {categories.map((cat, ci) => {
            if (series.length === 1) {
              const p = series[0].data[ci];
              const pct = p.value === 0 ? 0 : Math.max(1.5, Math.min(100, (Math.abs(p.value) / maxAbs) * 100));
              const color = p.color || series[0].color || palette[ci % palette.length];
              return (
                <View key={ci} style={{ gap: 4 }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
                    <Text style={{ color: theme.text, fontSize: 13, flex: 1 }} numberOfLines={1}>
                      {cat}
                    </Text>
                    <Text style={{ color: theme.textSecondary, fontSize: 12, fontWeight: '600', fontVariant: ['tabular-nums'] }}>
                      {formatChartCompact(p.value)}
                    </Text>
                  </View>
                  <View style={[styles.hBarTrack, { backgroundColor: theme.surfaceAlt }]}>
                    {pct > 0 ? <View style={[styles.hBarFill, { width: `${pct}%`, backgroundColor: color }]} /> : null}
                  </View>
                </View>
              );
            }

            if (stacked) {
              const totalVal = series.reduce((acc, s) => acc + (s.data[ci]?.value ?? 0), 0);
              return (
                <View key={ci} style={{ gap: 4 }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
                    <Text style={{ color: theme.text, fontSize: 13, flex: 1 }} numberOfLines={1}>
                      {cat}
                    </Text>
                    <Text style={{ color: theme.textSecondary, fontSize: 12, fontWeight: '600', fontVariant: ['tabular-nums'] }}>
                      {formatChartCompact(totalVal)}
                    </Text>
                  </View>
                  <View style={[styles.hBarTrack, styles.hBarStackedRow, { backgroundColor: theme.surfaceAlt }]}>
                    {series.map((s, si) => {
                      const val = s.data[ci]?.value ?? 0;
                      if (val === 0) return null;
                      const segPct = Math.max(1.5, Math.min(100, (Math.abs(val) / maxAbs) * 100));
                      const color = s.data[ci]?.color || s.color || palette[si % palette.length];
                      return (
                        <View
                          key={si}
                          style={{ width: `${segPct}%`, height: '100%', backgroundColor: color }}
                        />
                      );
                    })}
                  </View>
                </View>
              );
            }

            // Multi-series grouped horizontal bars
            return (
              <View key={ci} style={{ gap: 4 }}>
                <Text style={{ color: theme.text, fontSize: 13, fontWeight: '500' }} numberOfLines={1}>
                  {cat}
                </Text>
                <View style={{ gap: 4 }}>
                  {series.map((s, si) => {
                    const pt = s.data[ci];
                    const val = pt?.value ?? 0;
                    const pct = val === 0 ? 0 : Math.max(1.5, Math.min(100, (Math.abs(val) / maxAbs) * 100));
                    const color = pt?.color || s.color || palette[si % palette.length];
                    return (
                      <View key={si} style={styles.multiHBarRow}>
                        <View style={[styles.hBarTrack, { flex: 1, backgroundColor: theme.surfaceAlt }]}>
                          {pct > 0 ? <View style={[styles.hBarFill, { width: `${pct}%`, backgroundColor: color }]} /> : null}
                        </View>
                        <Text style={[styles.multiHBarVal, { color: theme.textSecondary }]}>
                          {formatChartCompact(val)}
                        </Text>
                      </View>
                    );
                  })}
                </View>
              </View>
            );
          })}
        </View>
      </View>
    );
  }

  // 5) Vertical Bars / Line / Area / Scatter
  const categories = series[0].data.map(p => p.label);
  const count = categories.length;
  const padL = 44;
  const padR = 16;
  const padT = 18;
  const padB = 34;
  const chartH = 194;
  const plotH = chartH - padT - padB;
  const minStep = kind === 'bars' ? Math.max(44, series.length * 18 + 18) : 38;
  const chartW = Math.max(300, padL + padR + count * minStep);
  const plotW = chartW - padL - padR;

  let minY = 0;
  let maxY = 0;
  if (kind === 'bars' && stacked && series.length > 1) {
    const bounds = computeStackedBounds(series, count);
    minY = bounds.minY;
    maxY = bounds.maxY;
  } else {
    const allVals = series.flatMap(s => s.data.map(p => p.value));
    minY = Math.min(0, ...allVals);
    maxY = Math.max(0, ...allVals);
  }
  if (maxY === minY) maxY = minY + 1;
  const rangeY = maxY - minY;
  const yOf = (v: number) => padT + plotH - ((v - minY) / rangeY) * plotH;
  const zeroY = yOf(0);
  const ticks = [minY, minY + rangeY * 0.5, maxY];

  return (
    <View
      accessible
      accessibilityLabel={summaryText}
      style={[styles.chartCard, { backgroundColor: theme.surface, borderColor: theme.divider }]}
    >
      {renderHeader()}
      {renderLegend()}
      <ScrollView horizontal nestedScrollEnabled showsHorizontalScrollIndicator={count > 6}>
        <Svg width={chartW} height={chartH}>
          {/* Horizontal grid & Y ticks */}
          {ticks.map((tv, ti) => {
            const y = yOf(tv);
            return (
              <G key={ti}>
                <Line x1={padL} y1={y} x2={chartW - padR} y2={y} stroke={gridColor} strokeWidth={1} />
                <SvgText x={padL - 6} y={y + 3.5} fill={labelColor} fontSize={10} textAnchor="end">
                  {formatChartCompact(tv)}
                </SvgText>
              </G>
            );
          })}

          {/* Emphasize zero baseline when chart spans negative and positive values */}
          {minY < 0 && maxY > 0 ? (
            <Line x1={padL} y1={zeroY} x2={chartW - padR} y2={zeroY} stroke={zeroAxisColor} strokeWidth={1.2} />
          ) : null}

          {/* Bars */}
          {kind === 'bars' &&
            categories.map((cat, ci) => {
              const slotW = plotW / Math.max(1, count);
              const groupW = Math.min(slotW * 0.72, stacked ? 30 : Math.max(20, series.length * 16));
              const groupX = padL + ci * slotW + (slotW - groupW) / 2;
              let posBase = 0;
              let negBase = 0;

              return (
                <G key={ci}>
                  {series.map((s, si) => {
                    const pt = s.data[ci];
                    if (!pt) return null;
                    const color = pt.color || s.color || palette[(series.length === 1 ? ci : si) % palette.length];
                    if (stacked && series.length > 1) {
                      if (pt.value === 0) return null;
                      if (pt.value > 0) {
                        const yTop = yOf(posBase + pt.value);
                        const yBot = yOf(posBase);
                        posBase += pt.value;
                        const h = Math.max(1.5, yBot - yTop);
                        return <Rect key={si} x={groupX} y={yTop} width={groupW} height={h} rx={2} fill={color} />;
                      }
                      const yTop = yOf(negBase);
                      const yBot = yOf(negBase + pt.value);
                      negBase += pt.value;
                      const h = Math.max(1.5, yBot - yTop);
                      return <Rect key={si} x={groupX} y={yTop} width={groupW} height={h} rx={2} fill={color} />;
                    }

                    const barW = Math.max(8, (groupW - (series.length - 1) * 3) / series.length);
                    const bx = groupX + si * (barW + 3);
                    const valY = yOf(pt.value);
                    const topY = Math.min(valY, zeroY);
                    // Zero value keeps strictly zero height; non-zero tiny value stays visible.
                    const h = pt.value === 0 ? 0 : Math.max(1.5, Math.abs(zeroY - valY));

                    return (
                      <G key={si}>
                        {h > 0 ? <Rect x={bx} y={topY} width={barW} height={h} rx={3} fill={color} /> : null}
                        {series.length === 1 && count <= 10 ? (
                          <SvgText
                            x={bx + barW / 2}
                            y={pt.value >= 0 ? topY - 4 : topY + h + 11}
                            fill={labelColor}
                            fontSize={9.5}
                            textAnchor="middle"
                          >
                            {formatChartCompact(pt.value)}
                          </SvgText>
                        ) : null}
                      </G>
                    );
                  })}
                  <SvgText
                    x={padL + ci * slotW + slotW / 2}
                    y={chartH - 10}
                    fill={labelColor}
                    fontSize={10}
                    textAnchor="middle"
                  >
                    {cat.length > 7 ? `${cat.slice(0, 6)}…` : cat}
                  </SvgText>
                </G>
              );
            })}

          {/* Line / Area / Scatter */}
          {(kind === 'line' || kind === 'area' || kind === 'scatter') && (
            <G>
              {series.map((s, si) => {
                const color = s.color || palette[si % palette.length];
                const coords = s.data.map((pt, ci) => {
                  const x = count <= 1 ? padL + plotW / 2 : padL + (ci / (count - 1)) * plotW;
                  const y = yOf(pt.value);
                  return { x, y, pt };
                });
                const polyPts = coords.map(c => `${c.x.toFixed(1)},${c.y.toFixed(1)}`).join(' ');
                const areaPath =
                  coords.length >= 2
                    ? `M ${coords[0].x.toFixed(1)} ${zeroY.toFixed(1)} ` +
                      coords.map(c => `L ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ') +
                      ` L ${coords[coords.length - 1].x.toFixed(1)} ${zeroY.toFixed(1)} Z`
                    : '';
                return (
                  <G key={si}>
                    {kind === 'area' && areaPath ? <Path d={areaPath} fill={color} fillOpacity={0.18} /> : null}
                    {kind !== 'scatter' && coords.length >= 2 ? (
                      <Polyline
                        points={polyPts}
                        fill="none"
                        stroke={color}
                        strokeWidth={2.2}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    ) : null}
                    {coords.map((c, ci) => (
                      <Circle key={ci} cx={c.x} cy={c.y} r={kind === 'scatter' ? 4 : 3} fill={color} />
                    ))}
                  </G>
                );
              })}
              {categories.map((cat, ci) => {
                const step = count > 8 ? Math.ceil(count / 6) : 1;
                if (ci % step !== 0 && ci !== count - 1) return null;
                const x = count <= 1 ? padL + plotW / 2 : padL + (ci / (count - 1)) * plotW;
                return (
                  <SvgText key={ci} x={x} y={chartH - 10} fill={labelColor} fontSize={10} textAnchor="middle">
                    {cat.length > 7 ? `${cat.slice(0, 6)}…` : cat}
                  </SvgText>
                );
              })}
            </G>
          )}
        </Svg>
      </ScrollView>
    </View>
  );
});

export const DshSvgView = React.memo(function DshSvgView({
  node,
  theme,
}: {
  node: AnyUiNode;
  theme: AppTheme;
}) {
  const rawXml = uiStr(node.code ?? node.svg ?? node.content);
  const title = uiStr(node.title);
  const height = Math.max(120, Math.min(420, uiNum(node.height, 220)));

  const sanitized = useMemo(() => sanitizeSvgXml(rawXml), [rawXml]);

  if (!sanitized.ok) {
    return (
      <View
        accessible
        accessibilityLabel={sanitized.reason}
        style={[styles.emptyBox, { backgroundColor: theme.surfaceAlt, borderColor: theme.divider }]}
      >
        <Text style={{ color: theme.textMuted, fontSize: 13 }}>{sanitized.reason}</Text>
      </View>
    );
  }

  return (
    <RichContentBoundary theme={theme} fallbackTitle="SVG 渲染失败">
      <View
        accessible
        accessibilityLabel={title ? `SVG 图形：${title}` : `SVG 图形，共 ${sanitized.elementCount} 个元素`}
        style={[styles.chartCard, { backgroundColor: theme.surface, borderColor: theme.divider }]}
      >
        {title ? <Text style={[styles.chartTitle, { color: theme.text }]}>{title}</Text> : null}
        <View style={{ height, width: '100%', alignItems: 'center', justifyContent: 'center' }}>
          <SvgXml xml={sanitized.xml} width="100%" height={height} />
        </View>
        {sanitized.strippedUnsafe ? (
          <Text style={{ color: theme.textMuted, fontSize: 12 }}>已按静态安全策略过滤外部引用或脚本元素</Text>
        ) : null}
      </View>
    </RichContentBoundary>
  );
});

export const DshDiagramView = React.memo(function DshDiagramView({
  node,
  theme,
}: {
  node: AnyUiNode;
  theme: AppTheme;
}) {
  const { width: windowWidth } = useWindowDimensions();
  const [containerWidth, setContainerWidth] = useState(0);
  const title = uiStr(node.title);
  const rawNodes = useMemo(
    () => (Array.isArray(node.nodes) ? (node.nodes as AnyUiNode[]).slice(0, MAX_DIAGRAM_NODES) : []),
    [node.nodes],
  );
  const rawEdges = useMemo(
    () => (Array.isArray(node.edges) ? (node.edges as AnyUiNode[]).slice(0, MAX_DIAGRAM_EDGES) : []),
    [node.edges],
  );

  const availWidth = containerWidth > 0 ? containerWidth : Math.max(260, windowWidth - 64);
  const autoCols = Math.max(1, Math.min(4, Math.floor((availWidth - 16) / 140)));

  const layout = useMemo(() => {
    const colGap = 144;
    const rowGap = 78;
    const laidOut = rawNodes.map((n, idx) => {
      const hasX = n.x !== undefined && Number.isFinite(Number(n.x));
      const hasY = n.y !== undefined && Number.isFinite(Number(n.y));
      const x = hasX ? Number(n.x) : 16 + (idx % autoCols) * colGap;
      const y = hasY ? Number(n.y) : 16 + Math.floor(idx / autoCols) * rowGap;
      const w = n.w !== undefined && Number.isFinite(Number(n.w)) ? Math.max(60, Math.min(280, Number(n.w))) : 124;
      const h = n.h !== undefined && Number.isFinite(Number(n.h)) ? Math.max(36, Math.min(120, Number(n.h))) : 48;
      return {
        id: uiStr(n.id, String(idx)),
        label: uiStr(n.label ?? n.title ?? n.id),
        sub: uiStr(n.sub),
        kind: uiStr(n.type),
        x,
        y,
        w,
        h,
      };
    });
    const byId = new Map(laidOut.map(n => [n.id, n]));
    const maxX = Math.max(availWidth, ...laidOut.map(n => n.x + n.w + 20));
    const maxY = Math.max(130, ...laidOut.map(n => n.y + n.h + 20));
    return { laidOut, byId, maxX, maxY };
  }, [autoCols, availWidth, rawNodes]);

  if (rawNodes.length === 0) {
    return (
      <View style={[styles.emptyBox, { backgroundColor: theme.surfaceAlt, borderColor: theme.divider }]}>
        <Text style={{ color: theme.textMuted, fontSize: 13 }}>{title || '图解（暂无节点）'}</Text>
      </View>
    );
  }

  return (
    <RichContentBoundary theme={theme} fallbackTitle="图解渲染失败">
      <View
        accessible
        accessibilityLabel={`${title || '图解'}，共 ${rawNodes.length} 个节点，${rawEdges.length} 条连线`}
        style={[styles.chartCard, { backgroundColor: theme.surface, borderColor: theme.divider }]}
        onLayout={e => {
          const w = Math.round(e.nativeEvent.layout.width - 22);
          if (w > 0 && Math.abs(w - containerWidth) > 4) setContainerWidth(w);
        }}
      >
        {title ? <Text style={[styles.chartTitle, { color: theme.text }]}>{title}</Text> : null}
        <ScrollView horizontal nestedScrollEnabled showsHorizontalScrollIndicator={layout.maxX > availWidth + 4}>
          <Svg width={layout.maxX} height={layout.maxY}>
            {rawEdges.map((e, ei) => {
              const from = layout.byId.get(uiStr(e.from));
              const to = layout.byId.get(uiStr(e.to));
              if (!from || !to) return null;
              const x1 = from.x + from.w / 2;
              const y1 = from.y + from.h / 2;
              const x2 = to.x + to.w / 2;
              const y2 = to.y + to.h / 2;
              const midX = (x1 + x2) / 2;
              const d = `M ${x1} ${y1} L ${midX} ${y1} L ${midX} ${y2} L ${x2} ${y2}`;
              const dashed = uiStr(e.kind) === 'dashed';
              const edgeColor = uiStr(e.kind) === 'accent' ? theme.accent : theme.textMuted;
              return (
                <G key={ei}>
                  <Path d={d} fill="none" stroke={edgeColor} strokeWidth={1.5} strokeDasharray={dashed ? '4,3' : undefined} />
                  {e.label ? (
                    <SvgText x={midX} y={(y1 + y2) / 2 - 4} fill={theme.textMuted} fontSize={9.5} textAnchor="middle">
                      {uiStr(e.label).slice(0, 14)}
                    </SvgText>
                  ) : null}
                </G>
              );
            })}
            {layout.laidOut.map((n, ni) => {
              const isFocal = n.kind === 'focal';
              const fill = isFocal ? theme.accentSoft : theme.surfaceAlt;
              const stroke = isFocal ? theme.accent : theme.border;
              return (
                <G key={ni}>
                  <Rect x={n.x} y={n.y} width={n.w} height={n.h} rx={8} fill={fill} stroke={stroke} strokeWidth={1.2} />
                  <SvgText
                    x={n.x + n.w / 2}
                    y={n.y + (n.sub ? n.h * 0.44 : n.h * 0.56)}
                    fill={isFocal ? theme.accent : theme.text}
                    fontSize={11.5}
                    fontWeight="600"
                    textAnchor="middle"
                  >
                    {n.label.slice(0, 14)}
                  </SvgText>
                  {n.sub ? (
                    <SvgText x={n.x + n.w / 2} y={n.y + n.h * 0.74} fill={theme.textMuted} fontSize={9.5} textAnchor="middle">
                      {n.sub.slice(0, 16)}
                    </SvgText>
                  ) : null}
                </G>
              );
            })}
          </Svg>
        </ScrollView>
      </View>
    </RichContentBoundary>
  );
});

const styles = StyleSheet.create({
  chartCard: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 12,
    padding: 12,
    gap: 10,
  },
  chartHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 8,
  },
  chartHeaderText: {
    flex: 1,
    gap: 3,
  },
  chartTitle: {
    fontSize: 15,
    fontWeight: '600',
    lineHeight: 21,
  },
  chartSummary: {
    fontSize: 12,
    lineHeight: 17,
  },
  viewToggleBtn: {
    minWidth: 64,
    minHeight: 48,
    paddingHorizontal: 12,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  emptyBox: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 10,
    padding: 12,
  },
  legendWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  legendDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  donutLayout: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 12,
  },
  donutLegend: {
    flex: 1,
    minWidth: 136,
    gap: 6,
  },
  donutLegendRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  hBarTrack: {
    height: 8,
    borderRadius: 4,
    overflow: 'hidden',
  },
  hBarStackedRow: {
    flexDirection: 'row',
  },
  hBarFill: {
    height: '100%',
    borderRadius: 4,
  },
  multiHBarRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  multiHBarVal: {
    fontSize: 12,
    fontWeight: '500',
    minWidth: 38,
    textAlign: 'right',
    fontVariant: ['tabular-nums'],
  },
  dataTableWrap: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 10,
    overflow: 'hidden',
  },
  dataTableRow: {
    flexDirection: 'row',
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  dataTableCell: {
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 12,
    minWidth: 84,
    maxWidth: 180,
  },
  dataTableHeader: {
    fontWeight: '700',
  },
});
