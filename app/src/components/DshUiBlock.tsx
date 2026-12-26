import React, { useMemo, useState } from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import type { AppTheme } from '../theme.ts';
import {
  isChartNodeType,
  parseDshUiPayload,
  uiNum,
  uiStr,
  type AnyUiNode,
} from '../utils/dshChartModel.ts';
import { DshIcon } from './DshIcon.tsx';
import { DshChartView, DshDiagramView, DshSvgView, SparklineSvg } from './DshUiCharts.tsx';
import { MarkdownLite } from './MarkdownLite.tsx';
import { RichContentBoundary } from './RichContentBoundary.tsx';

export { parseDshUiPayload };

function toneColor(tone: string | undefined, theme: AppTheme): { fg: string; bg: string; border: string } {
  switch ((tone || '').toLowerCase()) {
    case 'success':
      return { fg: theme.success, bg: theme.successSoft, border: theme.success };
    case 'warning':
    case 'warn':
      return { fg: theme.warning, bg: theme.warningSoft, border: theme.warning };
    case 'danger':
    case 'error':
      return { fg: theme.danger, bg: theme.dangerSoft, border: theme.danger };
    case 'muted':
      return { fg: theme.textMuted, bg: theme.surfaceAlt, border: theme.divider };
    default:
      return { fg: theme.accent, bg: theme.accentSoft, border: theme.accent };
  }
}

/**
 * Derive stable, unique string IDs for stateful list/tab/accordion entries rather than raw array indices.
 */
function buildStableItemIds(items: unknown[], prefix: string): string[] {
  const seen = new Map<string, number>();
  return items.map((raw, idx) => {
    const obj = raw && typeof raw === 'object' ? (raw as AnyUiNode) : null;
    const explicit = obj ? uiStr(obj.id ?? obj.key ?? obj.value).trim() : '';
    const semantic = obj
      ? uiStr(obj.label ?? obj.title ?? obj.header ?? obj.text ?? obj.content).trim().slice(0, 48)
      : uiStr(raw).trim().slice(0, 48);
    const base = explicit || (semantic ? `${prefix}:${semantic}` : `${prefix}:item-${idx}`);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return count === 0 ? base : `${base}#${count}`;
  });
}

const ChecklistNode = React.memo(function ChecklistNode({
  node,
  theme,
}: {
  node: AnyUiNode;
  theme: AppTheme;
}) {
  const title = uiStr(node.title);
  const items = useMemo(() => (Array.isArray(node.items) ? node.items : []), [node.items]);
  const itemIds = useMemo(() => buildStableItemIds(items, 'chk'), [items]);
  const [checkedMap, setCheckedMap] = useState<Record<string, boolean>>({});

  return (
    <View style={styles.section}>
      {title ? <Text style={[styles.blockTitle, { color: theme.text }]}>{title}</Text> : null}
      {items.map((raw, idx) => {
        const id = itemIds[idx];
        const obj = raw && typeof raw === 'object' ? (raw as AnyUiNode) : null;
        const label = obj ? uiStr(obj.label ?? obj.title ?? obj.text ?? obj.content) : uiStr(raw);
        const desc = obj ? uiStr(obj.description ?? obj.desc ?? obj.hint) : '';
        const checked = checkedMap[id] ?? Boolean(obj?.checked ?? obj?.done);
        return (
          <Pressable
            key={id}
            accessibilityRole="checkbox"
            accessibilityLabel={desc ? `${label}，${desc}` : label}
            accessibilityState={{ checked }}
            style={({ pressed }) => [styles.checkRow, { opacity: pressed ? 0.72 : 1 }]}
            onPress={() => setCheckedMap(prev => ({ ...prev, [id]: !checked }))}
          >
            <View
              style={[
                styles.checkboxBox,
                {
                  borderColor: checked ? theme.success : theme.border,
                  backgroundColor: checked ? theme.successSoft : 'transparent',
                },
              ]}
            >
              {checked ? <DshIcon name="Check" size={14} color={theme.success} /> : null}
            </View>
            <View style={{ flex: 1 }}>
              <Text
                style={{
                  color: checked ? theme.textMuted : theme.text,
                  fontSize: 14,
                  lineHeight: 20,
                  textDecorationLine: checked ? 'line-through' : 'none',
                }}
              >
                {label}
              </Text>
              {desc ? (
                <Text style={{ color: theme.textMuted, fontSize: 12, lineHeight: 17, marginTop: 2 }}>{desc}</Text>
              ) : null}
            </View>
          </Pressable>
        );
      })}
    </View>
  );
});

const TabsNode = React.memo(function TabsNode({
  node,
  theme,
  depth,
}: {
  node: AnyUiNode;
  theme: AppTheme;
  depth: number;
}) {
  const tabs = useMemo(
    () => (Array.isArray(node.tabs ?? node.items) ? ((node.tabs ?? node.items) as AnyUiNode[]) : []),
    [node.items, node.tabs],
  );
  const tabIds = useMemo(() => buildStableItemIds(tabs, 'tab'), [tabs]);
  const defaultTabId = useMemo(() => {
    const requested = uiStr(node.defaultTab ?? node.activeTab).trim();
    if (requested && tabIds.includes(requested)) return requested;
    return tabIds[0] ?? '';
  }, [node.activeTab, node.defaultTab, tabIds]);

  const [selectedId, setSelectedId] = useState<string>(defaultTabId);
  const resolvedIdx = Math.max(0, tabIds.indexOf(selectedId));
  const cur = tabs[resolvedIdx];
  const children = cur && Array.isArray(cur.items ?? cur.children) ? ((cur.items ?? cur.children) as AnyUiNode[]) : [];

  return (
    <View style={styles.section}>
      <ScrollView
        horizontal
        nestedScrollEnabled
        accessibilityRole="tablist"
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.tabBarContent}
      >
        {tabs.map((t, idx) => {
          const id = tabIds[idx];
          const selected = idx === resolvedIdx;
          const label = uiStr(t.label ?? t.title, `标签 ${idx + 1}`);
          return (
            <Pressable
              key={id}
              accessibilityRole="tab"
              accessibilityLabel={label}
              accessibilityState={{ selected }}
              style={({ pressed }) => [
                styles.tabPill,
                {
                  backgroundColor: selected ? theme.accent : theme.surfaceAlt,
                  opacity: pressed ? 0.78 : 1,
                },
              ]}
              onPress={() => setSelectedId(id)}
            >
              <Text
                style={{
                  color: selected ? theme.accentText : theme.textSecondary,
                  fontSize: 13,
                  fontWeight: '600',
                }}
              >
                {label}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>
      {children.length > 0 ? (
        <View style={{ gap: 8 }}>
          {children.map((c, ci) => (
            <DshUiNode key={uiStr(c.id ?? c.key, `tc-${ci}`)} node={c} theme={theme} depth={depth + 1} />
          ))}
        </View>
      ) : cur?.content ? (
        <MarkdownLite text={uiStr(cur.content)} theme={theme} fontSize={14} />
      ) : null}
    </View>
  );
});

const AccordionNode = React.memo(function AccordionNode({
  node,
  theme,
  depth,
}: {
  node: AnyUiNode;
  theme: AppTheme;
  depth: number;
}) {
  const items = useMemo(() => (Array.isArray(node.items) ? (node.items as AnyUiNode[]) : []), [node.items]);
  const itemIds = useMemo(() => buildStableItemIds(items, 'acc'), [items]);
  const [openMap, setOpenMap] = useState<Record<string, boolean>>(() => {
    const init: Record<string, boolean> = {};
    items.forEach((it, idx) => {
      const id = itemIds[idx];
      if (it.defaultOpen === true || it.open === true) {
        init[id] = true;
      }
    });
    if (Object.keys(init).length === 0 && itemIds[0]) {
      init[itemIds[0]] = true;
    }
    return init;
  });

  return (
    <View style={[styles.kvWrap, { backgroundColor: theme.surface, borderColor: theme.divider }]}>
      {items.map((it, idx) => {
        const id = itemIds[idx];
        const isOpen = Boolean(openMap[id]);
        const title = uiStr(it.title ?? it.label ?? it.header, `项目 ${idx + 1}`);
        const children = Array.isArray(it.items ?? it.children) ? ((it.items ?? it.children) as AnyUiNode[]) : [];
        return (
          <View
            key={id}
            style={
              idx < items.length - 1
                ? { borderBottomColor: theme.divider, borderBottomWidth: StyleSheet.hairlineWidth }
                : undefined
            }
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={title}
              accessibilityState={{ expanded: isOpen }}
              style={({ pressed }) => [styles.accHeader, { opacity: pressed ? 0.72 : 1 }]}
              onPress={() => setOpenMap(prev => ({ ...prev, [id]: !prev[id] }))}
            >
              <Text style={{ color: theme.text, fontSize: 14, fontWeight: '600', flex: 1 }}>
                {title}
              </Text>
              <DshIcon name={isOpen ? 'ChevronUp' : 'ChevronDown'} size={15} color={theme.textMuted} />
            </Pressable>
            {isOpen ? (
              <View style={{ paddingHorizontal: 12, paddingBottom: 12, gap: 6 }}>
                {children.length > 0 ? (
                  children.map((c, ci) => (
                    <DshUiNode key={uiStr(c.id ?? c.key, `ac-${ci}`)} node={c} theme={theme} depth={depth + 1} />
                  ))
                ) : (
                  <MarkdownLite text={uiStr(it.content ?? it.body ?? it.text)} theme={theme} textColor={theme.textSecondary} fontSize={13} />
                )}
              </View>
            ) : null}
          </View>
        );
      })}
    </View>
  );
});

const GridContainerNode = React.memo(function GridContainerNode({
  node,
  childrenNodes,
  theme,
  depth,
}: {
  node: AnyUiNode;
  childrenNodes: AnyUiNode[];
  theme: AppTheme;
  depth: number;
}) {
  const { width: windowWidth } = useWindowDimensions();
  const [containerWidth, setContainerWidth] = useState(0);
  const requestedCols = Math.max(1, Math.min(4, Math.round(uiNum(node.columns ?? node.cols, 2))));
  const availWidth = containerWidth > 0 ? containerWidth : Math.max(240, windowWidth - 64);
  const gap = 8;
  const maxFitCols = Math.max(1, Math.floor((availWidth + gap) / 140));
  const cols = Math.min(requestedCols, maxFitCols);
  const cellWidth = cols <= 1 ? '100%' : Math.floor((availWidth - gap * (cols - 1)) / cols);

  return (
    <View
      style={styles.section}
      onLayout={e => {
        const w = Math.round(e.nativeEvent.layout.width);
        if (w > 0 && Math.abs(w - containerWidth) > 2) setContainerWidth(w);
      }}
    >
      {node.title ? <Text style={[styles.blockTitle, { color: theme.text }]}>{uiStr(node.title)}</Text> : null}
      <View style={[styles.gridWrap, { gap }]}>
        {childrenNodes.map((child, idx) => (
          <View key={uiStr(child.id ?? child.key, `g-${idx}`)} style={cols <= 1 ? { width: '100%' } : { width: cellWidth }}>
            <DshUiNode node={child} theme={theme} depth={depth + 1} />
          </View>
        ))}
      </View>
    </View>
  );
});

const DshUiNode = React.memo(function DshUiNode({
  node,
  theme,
  depth = 0,
}: {
  node: AnyUiNode;
  theme: AppTheme;
  depth?: number;
}) {
  if (depth > 6) return null;
  const type = uiStr(node.type).toLowerCase();

  // 1a. controlled markdown node
  if (type === 'markdown') {
    const content = uiStr(node.content ?? node.text ?? node.value);
    return <MarkdownLite text={content} theme={theme} fontSize={14} />;
  }

  // 1b. text / heading / caption
  if (type === 'text' || type === 'paragraph' || type === 'heading') {
    const content = uiStr(node.content ?? node.text ?? node.value);
    const size = uiStr(node.size ?? node.variant ?? (type === 'heading' ? 'h2' : '')).toLowerCase();
    const align = uiStr(node.align).toLowerCase();
    const fontSize =
      size === 'display'
        ? 21
        : size === 'h1'
          ? 18
          : size === 'h2'
            ? 16
            : size === 'h3'
              ? 15
              : size === 'caption' || size === 'muted'
                ? 12
                : 14;
    const isBold = size === 'display' || size === 'h1' || size === 'h2' || size === 'h3';
    const color = size === 'muted' || size === 'caption' ? theme.textMuted : theme.text;
    return (
      <Text
        accessibilityRole={isBold ? 'header' : undefined}
        selectable={Platform.OS !== 'android'}
        style={{
          color,
          fontSize,
          fontWeight: isBold ? '700' : '400',
          lineHeight: Math.round(fontSize * 1.48),
          textAlign: align === 'center' ? 'center' : align === 'right' ? 'right' : 'left',
        }}
      >
        {content}
      </Text>
    );
  }

  // 2. table
  if (type === 'table') {
    const title = uiStr(node.title);
    const columns = Array.isArray(node.columns)
      ? node.columns.map(c => (c && typeof c === 'object' ? uiStr((c as AnyUiNode).label ?? (c as AnyUiNode).title ?? (c as AnyUiNode).key) : uiStr(c)))
      : Array.isArray(node.headers)
        ? node.headers.map(h => uiStr(h))
        : [];
    const rows = Array.isArray(node.rows)
      ? node.rows.map(r => (Array.isArray(r) ? r.map(cell => uiStr(cell)) : []))
      : [];
    return (
      <View style={styles.section}>
        {title ? <Text style={[styles.blockTitle, { color: theme.text }]}>{title}</Text> : null}
        <ScrollView
          horizontal
          nestedScrollEnabled
          showsHorizontalScrollIndicator
          style={[styles.tableWrap, { borderColor: theme.border, backgroundColor: theme.surface }]}
        >
          <View>
            {columns.length > 0 ? (
              <View style={[styles.tableRow, { backgroundColor: theme.surfaceAlt, borderBottomColor: theme.border }]}>
                {columns.map((col, ci) => (
                  <Text
                    key={ci}
                    selectable={Platform.OS !== 'android'}
                    style={[
                      styles.tableCell,
                      styles.tableHeaderText,
                      { color: theme.text, width: ci === 0 ? 112 : 168 },
                    ]}
                  >
                    {col}
                  </Text>
                ))}
              </View>
            ) : null}
            {rows.map((row, ri) => (
              <View
                key={ri}
                style={[
                  styles.tableRow,
                  {
                    borderBottomColor: ri === rows.length - 1 ? 'transparent' : theme.divider,
                  },
                ]}
              >
                {row.map((cell, ci) => (
                  <Text
                    key={ci}
                    selectable={Platform.OS !== 'android'}
                    style={[
                      styles.tableCell,
                      {
                        color: ci === 0 ? theme.text : theme.textSecondary,
                        fontWeight: ci === 0 ? '600' : '400',
                        width: ci === 0 ? 112 : 168,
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
      </View>
    );
  }

  // 3. callout / alert / quote
  if (type === 'callout' || type === 'alert' || type === 'quote') {
    const tone = toneColor(uiStr(node.tone ?? node.variant ?? node.level), theme);
    const title = uiStr(node.title);
    const content = uiStr(node.content ?? node.text ?? node.message);
    return (
      <View
        style={[
          styles.callout,
          { backgroundColor: tone.bg, borderLeftColor: tone.border },
        ]}
      >
        {title ? (
          <Text style={{ color: tone.fg, fontSize: 13, fontWeight: '700', marginBottom: 4 }}>
            {title}
          </Text>
        ) : null}
        <Text selectable={Platform.OS !== 'android'} style={{ color: theme.text, fontSize: 14, lineHeight: 20 }}>
          {content}
        </Text>
      </View>
    );
  }

  // 4. badge / tag
  if (type === 'badge' || type === 'tag') {
    const tone = toneColor(uiStr(node.tone ?? node.variant), theme);
    return (
      <View style={[styles.badge, { backgroundColor: tone.bg, alignSelf: 'flex-start' }]}>
        <Text style={{ color: tone.fg, fontSize: 12, fontWeight: '600' }}>
          {uiStr(node.text ?? node.label ?? node.content)}
        </Text>
      </View>
    );
  }

  // 5. stat / metric / hero
  if (type === 'stat' || type === 'metric' || type === 'hero') {
    const delta = uiStr(node.delta);
    const deltaTone = delta.startsWith('-') ? 'danger' : delta.startsWith('+') ? 'success' : uiStr(node.tone ?? node.variant);
    const tone = toneColor(deltaTone, theme);
    const sparkVals = Array.isArray(node.spark)
      ? (node.spark as unknown[]).map(Number).filter(Number.isFinite)
      : [];
    const isHero = type === 'hero' || uiStr(node.size).toLowerCase() === 'hero';
    return (
      <View
        style={[
          styles.statCard,
          {
            backgroundColor: isHero ? tone.bg : theme.surface,
            borderColor: isHero ? tone.border : theme.divider,
          },
        ]}
      >
        {node.label || node.title ? (
          <Text style={{ color: theme.textMuted, fontSize: 12, fontWeight: isHero ? '600' : '400' }}>
            {uiStr(node.label ?? node.title)}
          </Text>
        ) : null}
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 4 }}>
          <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 6, flexShrink: 1 }}>
            <Text style={{ color: theme.text, fontSize: isHero ? 26 : 20, fontWeight: '700' }}>
              {uiStr(node.value)}
            </Text>
            {delta ? <Text style={{ color: tone.fg, fontSize: 13, fontWeight: '600' }}>{delta}</Text> : null}
          </View>
          {sparkVals.length >= 2 ? <SparklineSvg values={sparkVals} color={tone.fg} /> : null}
        </View>
        {node.subtitle || node.hint ? (
          <Text style={{ color: theme.textMuted, fontSize: 12, marginTop: 4 }}>
            {uiStr(node.subtitle ?? node.hint)}
          </Text>
        ) : null}
      </View>
    );
  }

  // 5b. chart / echart / direct chart types (bar, line, pie, donut, area, radar, gauge, scatter)
  if (isChartNodeType(type)) {
    return (
      <RichContentBoundary theme={theme} fallbackTitle="图表渲染失败">
        <DshChartView node={node} theme={theme} />
      </RichContentBoundary>
    );
  }

  // 5c. svg
  if (type === 'svg') {
    return (
      <RichContentBoundary theme={theme} fallbackTitle="SVG 渲染失败">
        <DshSvgView node={node} theme={theme} />
      </RichContentBoundary>
    );
  }

  // 5d. diagram
  if (type === 'diagram') {
    return (
      <RichContentBoundary theme={theme} fallbackTitle="图解渲染失败">
        <DshDiagramView node={node} theme={theme} />
      </RichContentBoundary>
    );
  }

  // 6. progress (strict finite numeric validation)
  if (type === 'progress') {
    const rawValue = uiNum(node.value, 0);
    const rawMax = uiNum(node.max, 100);
    const safeMax = rawMax > 0 ? rawMax : 100;
    const pct = Math.max(0, Math.min(100, Math.round((rawValue / safeMax) * 100)));
    const label = uiStr(node.label ?? node.title, '进度');
    const tone = toneColor(uiStr(node.tone ?? node.variant), theme);
    return (
      <View
        accessible
        accessibilityRole="progressbar"
        accessibilityLabel={`${label} ${pct}%`}
        accessibilityValue={{ min: 0, max: 100, now: pct }}
        style={styles.section}
      >
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 4 }}>
          <Text style={{ color: theme.textSecondary, fontSize: 13 }}>{label}</Text>
          <Text style={{ color: theme.textMuted, fontSize: 12, fontVariant: ['tabular-nums'] }}>{pct}%</Text>
        </View>
        <View style={[styles.progressTrack, { backgroundColor: theme.surfaceAlt }]}>
          <View style={[styles.progressFill, { width: `${pct}%`, backgroundColor: tone.fg }]} />
        </View>
      </View>
    );
  }

  // 7a. checklist (stable node IDs)
  if (type === 'checklist') {
    return <ChecklistNode node={node} theme={theme} />;
  }

  // 7b. list
  if (type === 'list') {
    const title = uiStr(node.title);
    const ordered = Boolean(node.ordered);
    const items = Array.isArray(node.items) ? node.items : [];
    return (
      <View style={styles.section}>
        {title ? <Text style={[styles.blockTitle, { color: theme.text }]}>{title}</Text> : null}
        {items.map((raw, idx) => {
          const obj = raw && typeof raw === 'object' ? (raw as AnyUiNode) : null;
          const label = obj ? uiStr(obj.label ?? obj.title ?? obj.text ?? obj.content) : uiStr(raw);
          const desc = obj ? uiStr(obj.description ?? obj.desc ?? obj.hint) : '';
          return (
            <View key={uiStr(obj?.id ?? obj?.key, `li-${idx}`)} style={styles.listRow}>
              <Text style={{ color: theme.accent, fontSize: 14, width: 22 }}>
                {ordered ? `${idx + 1}.` : '•'}
              </Text>
              <View style={{ flex: 1 }}>
                <Text selectable={Platform.OS !== 'android'} style={{ color: theme.text, fontSize: 14, lineHeight: 20 }}>
                  {label}
                </Text>
                {desc ? <Text style={{ color: theme.textMuted, fontSize: 12, marginTop: 2 }}>{desc}</Text> : null}
              </View>
            </View>
          );
        })}
      </View>
    );
  }

  // 8. kv / keyvalue
  if (type === 'kv' || type === 'keyvalue') {
    const pairs = Array.isArray(node.items ?? node.pairs) ? ((node.items ?? node.pairs) as AnyUiNode[]) : [];
    return (
      <View style={[styles.kvWrap, { backgroundColor: theme.surface, borderColor: theme.divider }]}>
        {pairs.map((p, idx) => (
          <View
            key={uiStr(p.id ?? p.key, `kv-${idx}`)}
            style={[
              styles.kvRow,
              idx < pairs.length - 1 ? { borderBottomColor: theme.divider, borderBottomWidth: StyleSheet.hairlineWidth } : null,
            ]}
          >
            <Text style={{ color: theme.textMuted, fontSize: 13, width: 100 }}>{uiStr(p.key ?? p.label)}</Text>
            <Text selectable={Platform.OS !== 'android'} style={{ color: theme.text, fontSize: 13, flex: 1 }}>
              {uiStr(p.value)}
            </Text>
          </View>
        ))}
      </View>
    );
  }

  // 9. steps / timeline
  if (type === 'steps' || type === 'timeline') {
    const items = Array.isArray(node.items ?? node.steps) ? ((node.items ?? node.steps) as AnyUiNode[]) : [];
    return (
      <View style={styles.section}>
        {node.title ? <Text style={[styles.blockTitle, { color: theme.text }]}>{uiStr(node.title)}</Text> : null}
        {items.map((st, idx) => (
          <View key={uiStr(st.id ?? st.key, `st-${idx}`)} style={styles.stepRow}>
            <View style={[styles.stepIndex, { backgroundColor: theme.accentSoft }]}>
              <Text style={{ color: theme.accent, fontSize: 12, fontWeight: '700' }}>{idx + 1}</Text>
            </View>
            <View style={{ flex: 1 }}>
              <Text style={{ color: theme.text, fontSize: 14, fontWeight: '600' }}>
                {uiStr(st.title ?? st.label)}
              </Text>
              {st.description || st.desc || st.content ? (
                <Text style={{ color: theme.textSecondary, fontSize: 13, lineHeight: 19, marginTop: 2 }}>
                  {uiStr(st.description ?? st.desc ?? st.content)}
                </Text>
              ) : null}
            </View>
          </View>
        ))}
      </View>
    );
  }

  // 10. tabs (stable node IDs)
  if (type === 'tabs') {
    return <TabsNode node={node} theme={theme} depth={depth} />;
  }

  // 11. accordion (stable node IDs)
  if (type === 'accordion') {
    return <AccordionNode node={node} theme={theme} depth={depth} />;
  }

  // 12. divider / hr
  if (type === 'divider' || type === 'hr') {
    return <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: theme.divider, marginVertical: 4 }} />;
  }

  // 13. code
  if (type === 'code') {
    return (
      <ScrollView horizontal nestedScrollEnabled style={[styles.codeMini, { backgroundColor: theme.codeBg, borderColor: theme.codeBorder }]}>
        <Text selectable={Platform.OS !== 'android'} style={{ fontFamily: 'monospace', fontSize: 13, lineHeight: 20, color: theme.text }}>
          {uiStr(node.code ?? node.content)}
        </Text>
      </ScrollView>
    );
  }

  // 14. container types (grid / row / column / stack / card / section)
  const children = Array.isArray(node.items ?? node.children) ? ((node.items ?? node.children) as AnyUiNode[]) : [];
  if (children.length > 0) {
    if (type === 'grid') {
      return <GridContainerNode node={node} childrenNodes={children} theme={theme} depth={depth} />;
    }
    if (type === 'row') {
      return (
        <View style={styles.section}>
          {node.title ? <Text style={[styles.blockTitle, { color: theme.text }]}>{uiStr(node.title)}</Text> : null}
          <View style={styles.rowContainer}>
            {children.map((child, idx) => (
              <View key={uiStr(child.id ?? child.key, `r-${idx}`)} style={styles.rowChild}>
                <DshUiNode node={child} theme={theme} depth={depth + 1} />
              </View>
            ))}
          </View>
        </View>
      );
    }
    const isCard = type === 'card' || type === 'section';
    return (
      <View
        style={[
          isCard ? [styles.cardBox, { backgroundColor: theme.surface, borderColor: theme.divider }] : null,
          styles.columnContainer,
        ]}
      >
        {node.title ? <Text style={[styles.blockTitle, { color: theme.text }]}>{uiStr(node.title)}</Text> : null}
        {children.map((child, idx) => (
          <DshUiNode key={uiStr(child.id ?? child.key, `c-${idx}`)} node={child} theme={theme} depth={depth + 1} />
        ))}
      </View>
    );
  }

  // Fallback for unknown component types
  const fallbackText = uiStr(node.content ?? node.text ?? node.title ?? node.label);
  if (fallbackText) {
    return (
      <View style={[styles.callout, { backgroundColor: theme.surfaceAlt, borderLeftColor: theme.border }]}>
        <Text style={{ color: theme.textMuted, fontSize: 12, fontWeight: '600', marginBottom: 2 }}>{type || '组件'}</Text>
        <Text selectable={Platform.OS !== 'android'} style={{ color: theme.textSecondary, fontSize: 13, lineHeight: 19 }}>
          {fallbackText}
        </Text>
      </View>
    );
  }
  return (
    <Text selectable={Platform.OS !== 'android'} style={{ color: theme.textMuted, fontSize: 12, fontFamily: 'monospace' }}>
      {JSON.stringify(node).slice(0, 260)}
    </Text>
  );
});

export const DshUiBlock = React.memo(function DshUiBlock({
  items,
  theme,
}: {
  items: AnyUiNode[];
  theme: AppTheme;
}) {
  return (
    <View style={[styles.root, { backgroundColor: theme.surface }]}>
      {items.map((node, idx) => (
        <RichContentBoundary
          key={uiStr(node.id ?? node.key, `root-${idx}-${uiStr(node.type)}`)}
          theme={theme}
          fallbackTitle="组件渲染失败"
        >
          <DshUiNode node={node} theme={theme} />
        </RichContentBoundary>
      ))}
    </View>
  );
});

const styles = StyleSheet.create({
  root: { padding: 12, gap: 12 },
  section: { gap: 8 },
  blockTitle: { fontSize: 15, fontWeight: '600', lineHeight: 22 },
  tableWrap: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, overflow: 'hidden' },
  tableRow: { flexDirection: 'row', borderBottomWidth: StyleSheet.hairlineWidth },
  tableCell: { paddingHorizontal: 10, paddingVertical: 8, fontSize: 13, lineHeight: 19 },
  tableHeaderText: { fontWeight: '700', fontSize: 13 },
  callout: { borderLeftWidth: 3, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10 },
  badge: { borderRadius: 999, paddingHorizontal: 10, paddingVertical: 4 },
  statCard: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10 },
  progressTrack: { height: 8, borderRadius: 4, overflow: 'hidden' },
  progressFill: { height: '100%', borderRadius: 4 },
  listRow: { flexDirection: 'row', alignItems: 'flex-start', paddingVertical: 3 },
  checkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: 48,
    paddingVertical: 6,
  },
  checkboxBox: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  kvWrap: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, overflow: 'hidden' },
  kvRow: { flexDirection: 'row', paddingHorizontal: 12, paddingVertical: 10, gap: 8 },
  stepRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingVertical: 4 },
  stepIndex: { width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  tabBarContent: { gap: 8, paddingBottom: 4 },
  tabPill: {
    borderRadius: 12,
    minHeight: 48,
    paddingHorizontal: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  accHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 48,
    paddingHorizontal: 12,
  },
  cardBox: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 12, padding: 12 },
  columnContainer: { flexDirection: 'column', gap: 8 },
  rowContainer: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'stretch' },
  rowChild: { flexGrow: 1, flexShrink: 1, minWidth: 132 },
  gridWrap: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'stretch' },
  codeMini: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, padding: 10 },
});
