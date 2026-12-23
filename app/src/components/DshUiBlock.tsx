import React, { useState } from 'react';
import {
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import type { AppTheme } from '../theme.ts';

type AnyNode = Record<string, unknown>;

export function parseDshUiPayload(raw: string): AnyNode[] | null {
  const trimmed = raw.trim();
  if (!trimmed || (!trimmed.startsWith('{') && !trimmed.startsWith('['))) return null;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (Array.isArray(parsed)) {
      const items = parsed.filter((x): x is AnyNode => Boolean(x && typeof x === 'object'));
      return items.length > 0 ? items : null;
    }
    if (parsed && typeof parsed === 'object') {
      const obj = parsed as AnyNode;
      if (Array.isArray(obj.items)) {
        return obj.items.filter((x): x is AnyNode => Boolean(x && typeof x === 'object'));
      }
      if (typeof obj.type === 'string') return [obj];
    }
  } catch {
    return null;
  }
  return null;
}

function str(v: unknown, fallback = ''): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return fallback;
}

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

function DshUiNode({ node, theme, depth = 0 }: { node: AnyNode; theme: AppTheme; depth?: number }) {
  const [checkedMap, setCheckedMap] = useState<Record<number, boolean>>({});
  const [activeTab, setActiveTab] = useState(0);
  const [openAcc, setOpenAcc] = useState<Record<number, boolean>>({ 0: true });

  if (depth > 6) return null;
  const type = str(node.type).toLowerCase();

  // 1. text / heading / caption
  if (type === 'text' || type === 'markdown' || type === 'paragraph') {
    const content = str(node.content ?? node.text ?? node.value);
    const size = str(node.size ?? node.variant).toLowerCase();
    const align = str(node.align).toLowerCase();
    const fontSize =
      size === 'display' ? 21 : size === 'h1' ? 18 : size === 'h2' ? 16 : size === 'h3' ? 14.5 : size === 'caption' || size === 'muted' ? 12 : 14;
    const isBold = size === 'display' || size === 'h1' || size === 'h2' || size === 'h3';
    const color = size === 'muted' || size === 'caption' ? theme.textMuted : theme.text;
    return (
      <Text
        selectable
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
    const title = str(node.title);
    const columns = Array.isArray(node.columns)
      ? node.columns.map(c => (c && typeof c === 'object' ? str((c as AnyNode).label ?? (c as AnyNode).title ?? (c as AnyNode).key) : str(c)))
      : Array.isArray(node.headers)
        ? node.headers.map(h => str(h))
        : [];
    const rows = Array.isArray(node.rows)
      ? node.rows.map(r => (Array.isArray(r) ? r.map(cell => str(cell)) : []))
      : [];
    return (
      <View style={styles.section}>
        {title ? <Text style={[styles.blockTitle, { color: theme.text }]}>{title}</Text> : null}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator
          style={[styles.tableWrap, { borderColor: theme.border, backgroundColor: theme.surface }]}
        >
          <View>
            {columns.length > 0 ? (
              <View style={[styles.tableRow, { backgroundColor: theme.surfaceAlt, borderBottomColor: theme.border }]}>
                {columns.map((col, ci) => (
                  <Text
                    key={ci}
                    selectable
                    style={[
                      styles.tableCell,
                      styles.tableHeaderText,
                      { color: theme.text, width: ci === 0 ? 104 : 170 },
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
                    selectable
                    style={[
                      styles.tableCell,
                      {
                        color: ci === 0 ? theme.text : theme.textSecondary,
                        fontWeight: ci === 0 ? '600' : '400',
                        width: ci === 0 ? 104 : 170,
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
    const tone = toneColor(str(node.tone ?? node.variant ?? node.level), theme);
    const title = str(node.title);
    const content = str(node.content ?? node.text ?? node.message);
    return (
      <View
        style={[
          styles.callout,
          { backgroundColor: tone.bg, borderLeftColor: tone.border },
        ]}
      >
        {title ? (
          <Text style={{ color: tone.fg, fontSize: 12.5, fontWeight: '700', marginBottom: 3 }}>
            {title}
          </Text>
        ) : null}
        <Text selectable style={{ color: theme.text, fontSize: 13.5, lineHeight: 20 }}>
          {content}
        </Text>
      </View>
    );
  }

  // 4. badge / tag
  if (type === 'badge' || type === 'tag') {
    const tone = toneColor(str(node.tone ?? node.variant), theme);
    return (
      <View style={[styles.badge, { backgroundColor: tone.bg, alignSelf: 'flex-start' }]}>
        <Text style={{ color: tone.fg, fontSize: 11.5, fontWeight: '700' }}>
          {str(node.text ?? node.label ?? node.content)}
        </Text>
      </View>
    );
  }

  // 5. stat / metric
  if (type === 'stat' || type === 'metric') {
    const delta = str(node.delta);
    const tone = toneColor(str(node.tone ?? node.variant), theme);
    return (
      <View style={[styles.statCard, { backgroundColor: theme.surface, borderColor: theme.divider }]}>
        <Text style={{ color: theme.textMuted, fontSize: 11.5 }}>{str(node.label ?? node.title)}</Text>
        <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 6, marginTop: 4 }}>
          <Text style={{ color: theme.text, fontSize: 20, fontWeight: '700' }}>
            {str(node.value)}
          </Text>
          {delta ? <Text style={{ color: tone.fg, fontSize: 12, fontWeight: '600' }}>{delta}</Text> : null}
        </View>
        {node.hint ? <Text style={{ color: theme.textMuted, fontSize: 11, marginTop: 2 }}>{str(node.hint)}</Text> : null}
      </View>
    );
  }

  // 6. progress
  if (type === 'progress') {
    const value = Number(node.value ?? 0);
    const max = Number(node.max ?? 100) || 100;
    const pct = Math.max(0, Math.min(100, Math.round((value / max) * 100)));
    const tone = toneColor(str(node.tone ?? node.variant), theme);
    return (
      <View style={styles.section}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 4 }}>
          <Text style={{ color: theme.textSecondary, fontSize: 12.5 }}>{str(node.label ?? node.title, '进度')}</Text>
          <Text style={{ color: theme.textMuted, fontSize: 12 }}>{pct}%</Text>
        </View>
        <View style={[styles.progressTrack, { backgroundColor: theme.surfaceAlt }]}>
          <View style={[styles.progressFill, { width: `${pct}%`, backgroundColor: tone.fg }]} />
        </View>
      </View>
    );
  }

  // 7. list / checklist
  if (type === 'list' || type === 'checklist') {
    const title = str(node.title);
    const ordered = Boolean(node.ordered);
    const items = Array.isArray(node.items) ? node.items : [];
    const isChecklist = type === 'checklist';
    return (
      <View style={styles.section}>
        {title ? <Text style={[styles.blockTitle, { color: theme.text }]}>{title}</Text> : null}
        {items.map((raw, idx) => {
          const obj = raw && typeof raw === 'object' ? (raw as AnyNode) : null;
          const label = obj ? str(obj.label ?? obj.title ?? obj.text ?? obj.content) : str(raw);
          const desc = obj ? str(obj.description ?? obj.desc ?? obj.hint) : '';
          const checked = checkedMap[idx] ?? Boolean(obj?.checked ?? obj?.done);
          if (isChecklist) {
            return (
              <TouchableOpacity
                key={idx}
                style={styles.listRow}
                activeOpacity={0.7}
                onPress={() => setCheckedMap(prev => ({ ...prev, [idx]: !checked }))}
              >
                <Text style={{ color: checked ? theme.success : theme.textMuted, fontSize: 15, width: 22 }}>
                  {checked ? '☑' : '☐'}
                </Text>
                <View style={{ flex: 1 }}>
                  <Text
                    style={{
                      color: checked ? theme.textMuted : theme.text,
                      fontSize: 13.5,
                      textDecorationLine: checked ? 'line-through' : 'none',
                    }}
                  >
                    {label}
                  </Text>
                  {desc ? <Text style={{ color: theme.textMuted, fontSize: 11.5 }}>{desc}</Text> : null}
                </View>
              </TouchableOpacity>
            );
          }
          return (
            <View key={idx} style={styles.listRow}>
              <Text style={{ color: theme.accent, fontSize: 13.5, width: 20 }}>
                {ordered ? `${idx + 1}.` : '•'}
              </Text>
              <View style={{ flex: 1 }}>
                <Text selectable style={{ color: theme.text, fontSize: 13.5, lineHeight: 20 }}>
                  {label}
                </Text>
                {desc ? <Text style={{ color: theme.textMuted, fontSize: 11.5 }}>{desc}</Text> : null}
              </View>
            </View>
          );
        })}
      </View>
    );
  }

  // 8. kv / keyvalue
  if (type === 'kv' || type === 'keyvalue') {
    const pairs = Array.isArray(node.items ?? node.pairs) ? ((node.items ?? node.pairs) as AnyNode[]) : [];
    return (
      <View style={[styles.kvWrap, { backgroundColor: theme.surface, borderColor: theme.divider }]}>
        {pairs.map((p, idx) => (
          <View
            key={idx}
            style={[
              styles.kvRow,
              idx < pairs.length - 1 ? { borderBottomColor: theme.divider, borderBottomWidth: StyleSheet.hairlineWidth } : null,
            ]}
          >
            <Text style={{ color: theme.textMuted, fontSize: 12.5, width: 96 }}>{str(p.key ?? p.label)}</Text>
            <Text selectable style={{ color: theme.text, fontSize: 13, flex: 1 }}>{str(p.value)}</Text>
          </View>
        ))}
      </View>
    );
  }

  // 9. steps / timeline
  if (type === 'steps' || type === 'timeline') {
    const items = Array.isArray(node.items ?? node.steps) ? ((node.items ?? node.steps) as AnyNode[]) : [];
    return (
      <View style={styles.section}>
        {node.title ? <Text style={[styles.blockTitle, { color: theme.text }]}>{str(node.title)}</Text> : null}
        {items.map((st, idx) => (
          <View key={idx} style={styles.stepRow}>
            <View style={[styles.stepIndex, { backgroundColor: theme.accentSoft }]}>
              <Text style={{ color: theme.accent, fontSize: 11, fontWeight: '700' }}>{idx + 1}</Text>
            </View>
            <View style={{ flex: 1 }}>
              <Text style={{ color: theme.text, fontSize: 13.5, fontWeight: '600' }}>
                {str(st.title ?? st.label)}
              </Text>
              {st.description || st.desc || st.content ? (
                <Text style={{ color: theme.textSecondary, fontSize: 12.5, lineHeight: 18, marginTop: 2 }}>
                  {str(st.description ?? st.desc ?? st.content)}
                </Text>
              ) : null}
            </View>
          </View>
        ))}
      </View>
    );
  }

  // 10. tabs
  if (type === 'tabs') {
    const tabs = Array.isArray(node.tabs ?? node.items) ? ((node.tabs ?? node.items) as AnyNode[]) : [];
    const safeIdx = Math.min(activeTab, Math.max(0, tabs.length - 1));
    const cur = tabs[safeIdx];
    const children = cur && Array.isArray(cur.items ?? cur.children) ? ((cur.items ?? cur.children) as AnyNode[]) : [];
    return (
      <View style={styles.section}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, marginBottom: 8 }}>
          {tabs.map((t, idx) => {
            const selected = idx === safeIdx;
            return (
              <TouchableOpacity
                key={idx}
                style={[styles.tabPill, { backgroundColor: selected ? theme.accent : theme.surfaceAlt }]}
                onPress={() => setActiveTab(idx)}
              >
                <Text style={{ color: selected ? theme.accentText : theme.textSecondary, fontSize: 12.5, fontWeight: '600' }}>
                  {str(t.label ?? t.title, `标签 ${idx + 1}`)}
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
        {children.length > 0 ? (
          <View style={{ gap: 8 }}>
            {children.map((c, ci) => <DshUiNode key={ci} node={c} theme={theme} depth={depth + 1} />)}
          </View>
        ) : cur?.content ? (
          <Text selectable style={{ color: theme.text, fontSize: 13.5, lineHeight: 20 }}>{str(cur.content)}</Text>
        ) : null}
      </View>
    );
  }

  // 11. accordion
  if (type === 'accordion') {
    const items = Array.isArray(node.items) ? (node.items as AnyNode[]) : [];
    return (
      <View style={[styles.kvWrap, { backgroundColor: theme.surface, borderColor: theme.divider }]}>
        {items.map((it, idx) => {
          const isOpen = Boolean(openAcc[idx]);
          const children = Array.isArray(it.items ?? it.children) ? ((it.items ?? it.children) as AnyNode[]) : [];
          return (
            <View
              key={idx}
              style={idx < items.length - 1 ? { borderBottomColor: theme.divider, borderBottomWidth: StyleSheet.hairlineWidth } : undefined}
            >
              <TouchableOpacity
                style={styles.accHeader}
                onPress={() => setOpenAcc(prev => ({ ...prev, [idx]: !prev[idx] }))}
              >
                <Text style={{ color: theme.text, fontSize: 13.5, fontWeight: '600', flex: 1 }}>
                  {str(it.title ?? it.label ?? it.header)}
                </Text>
                <Text style={{ color: theme.textMuted, fontSize: 12 }}>{isOpen ? '⌃' : '⌄'}</Text>
              </TouchableOpacity>
              {isOpen ? (
                <View style={{ paddingHorizontal: 12, paddingBottom: 10, gap: 6 }}>
                  {children.length > 0
                    ? children.map((c, ci) => <DshUiNode key={ci} node={c} theme={theme} depth={depth + 1} />)
                    : <Text selectable style={{ color: theme.textSecondary, fontSize: 13, lineHeight: 19 }}>{str(it.content ?? it.body ?? it.text)}</Text>}
                </View>
              ) : null}
            </View>
          );
        })}
      </View>
    );
  }

  // 12. divider / hr
  if (type === 'divider' || type === 'hr') {
    return <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: theme.divider, marginVertical: 4 }} />;
  }

  // 13. code
  if (type === 'code') {
    return (
      <ScrollView horizontal style={[styles.codeMini, { backgroundColor: theme.codeBg, borderColor: theme.codeBorder }]}>
        <Text selectable style={{ fontFamily: 'monospace', fontSize: 12, color: theme.text }}>
          {str(node.code ?? node.content)}
        </Text>
      </ScrollView>
    );
  }

  // 14. container types (card / grid / row / stack / column / section)
  const children = Array.isArray(node.items ?? node.children) ? ((node.items ?? node.children) as AnyNode[]) : [];
  if (children.length > 0) {
    return (
      <View
        style={[
          type === 'card' || type === 'section'
            ? [styles.cardBox, { backgroundColor: theme.surface, borderColor: theme.divider }]
            : null,
          { gap: 8 },
        ]}
      >
        {node.title ? <Text style={[styles.blockTitle, { color: theme.text }]}>{str(node.title)}</Text> : null}
        {children.map((child, idx) => (
          <DshUiNode key={idx} node={child} theme={theme} depth={depth + 1} />
        ))}
      </View>
    );
  }

  // Fallback for unknown component types: render concise label/content or compact JSON
  const fallbackText = str(node.content ?? node.text ?? node.title ?? node.label);
  if (fallbackText) {
    return (
      <View style={[styles.callout, { backgroundColor: theme.surfaceAlt, borderLeftColor: theme.border }]}>
        <Text style={{ color: theme.textMuted, fontSize: 11, fontWeight: '600', marginBottom: 2 }}>{type || '组件'}</Text>
        <Text selectable style={{ color: theme.textSecondary, fontSize: 13 }}>{fallbackText}</Text>
      </View>
    );
  }
  return (
    <Text selectable style={{ color: theme.textMuted, fontSize: 11.5, fontFamily: 'monospace' }}>
      {JSON.stringify(node).slice(0, 260)}
    </Text>
  );
}

export const DshUiBlock = React.memo(function DshUiBlock({
  items,
  theme,
}: {
  items: AnyNode[];
  theme: AppTheme;
}) {
  return (
    <View style={[styles.root, { backgroundColor: theme.surface }]}>
      {items.map((node, idx) => (
        <DshUiNode key={idx} node={node} theme={theme} />
      ))}
    </View>
  );
});

const styles = StyleSheet.create({
  root: { padding: 12, gap: 10 },
  section: { gap: 6 },
  blockTitle: { fontSize: 13.5, fontWeight: '700' },
  tableWrap: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, overflow: 'hidden' },
  tableRow: { flexDirection: 'row', borderBottomWidth: StyleSheet.hairlineWidth },
  tableCell: { paddingHorizontal: 10, paddingVertical: 8, fontSize: 12.5, lineHeight: 18 },
  tableHeaderText: { fontWeight: '700', fontSize: 12.5 },
  callout: { borderLeftWidth: 3, borderRadius: 8, paddingHorizontal: 11, paddingVertical: 9 },
  badge: { borderRadius: 999, paddingHorizontal: 9, paddingVertical: 3 },
  statCard: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10 },
  progressTrack: { height: 7, borderRadius: 4, overflow: 'hidden' },
  progressFill: { height: '100%', borderRadius: 4 },
  listRow: { flexDirection: 'row', alignItems: 'flex-start', paddingVertical: 2 },
  kvWrap: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, overflow: 'hidden' },
  kvRow: { flexDirection: 'row', paddingHorizontal: 11, paddingVertical: 8, gap: 8 },
  stepRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 9, paddingVertical: 3 },
  stepIndex: { width: 20, height: 20, borderRadius: 10, alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  tabPill: { borderRadius: 999, paddingHorizontal: 11, paddingVertical: 5 },
  accHeader: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 10 },
  cardBox: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 10, padding: 11 },
  codeMini: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 8, padding: 9 },
});
