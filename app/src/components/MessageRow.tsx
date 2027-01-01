import React, { useMemo, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import Svg, { Ellipse, Path } from 'react-native-svg';
import type { ChatDisplayMessage, TraceStep } from '../core/types.ts';
import { formatMessageTime, formatTokenCount } from '../core/sync.ts';
import type { AppTheme } from '../theme.ts';
import { DshIcon } from './DshIcon.tsx';
import { MarkdownText } from './MarkdownText.tsx';
import { SelectableContainer } from './SelectableContainer.tsx';
import { TouchIconButton } from './TouchIconButton.tsx';

function DatabaseStackIcon({ size = 14, color }: { size?: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Ellipse cx="12" cy="5.5" rx="7.5" ry="3" stroke={color} strokeWidth="1.8" />
      <Path d="M4.5 5.5v5.5c0 1.66 3.36 3 7.5 3s7.5-1.34 7.5-3V5.5" stroke={color} strokeWidth="1.8" />
      <Path d="M4.5 11v6c0 1.66 3.36 3 7.5 3s7.5-1.34 7.5-3v-6" stroke={color} strokeWidth="1.8" />
    </Svg>
  );
}

export interface MessageRowProps {
  onAnswerLayout?: (item: ChatDisplayMessage, height: number) => void;
  item: ChatDisplayMessage;
  theme: AppTheme;
  fontSize: number;
  thinkingOpen: boolean;
  toolExpanded: boolean;
  onCopy: (text: string, label: string) => void;
  onFork: (item?: ChatDisplayMessage) => void;
  onToggleThinking: (id: string) => void;
  onToggleTool: (id: string) => void;
  onLongPressMessage?: (item: ChatDisplayMessage) => void;
}

const TRACE_DETAIL_PREVIEW_CHARS = 220;
const TRACE_DETAIL_PREVIEW_LINES = 5;
const TOOL_DETAIL_PREVIEW_CHARS = 500;

function isDetailLong(detail: string, maxChars: number, maxLines: number): boolean {
  if (detail.length > maxChars) return true;
  let lines = 1;
  for (let i = 0; i < detail.length; i++) {
    if (detail.charCodeAt(i) === 10) {
      lines++;
      if (lines > maxLines) return true;
    }
  }
  return false;
}

const TraceStepItem = React.memo(function TraceStepItem({
  step,
  isLast,
  theme,
  onCopy,
}: {
  step: TraceStep;
  isLast: boolean;
  theme: AppTheme;
  onCopy: (text: string, label: string) => void;
}) {
  const [stepOpen, setStepOpen] = useState(true);
  const [showFull, setShowFull] = useState(false);

  const detail = step.detail || '';
  const hasDetail = detail.trim().length > 0;
  const longDetail = useMemo(
    () => (hasDetail ? isDetailLong(detail, TRACE_DETAIL_PREVIEW_CHARS, TRACE_DETAIL_PREVIEW_LINES) : false),
    [detail, hasDetail],
  );

  const titleColor = step.isError
    ? theme.danger
    : step.kind === 'thinking'
      ? theme.textSecondary
      : theme.accent;

  const statusText = step.isError
    ? '失败'
    : step.kind === 'thinking'
      ? '思考'
      : step.kind === 'result'
        ? '结果'
        : '调用';

  return (
    <View
      style={[
        styles.traceStep,
        !isLast ? { borderBottomColor: theme.divider, borderBottomWidth: StyleSheet.hairlineWidth } : null,
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${step.title}，${statusText}`}
        accessibilityState={hasDetail ? { expanded: stepOpen } : undefined}
        disabled={!hasDetail}
        onPress={() => setStepOpen(v => !v)}
        style={({ pressed }) => [
          styles.traceStepHeader,
          { opacity: hasDetail && pressed ? 0.7 : 1 },
        ]}
      >
        <DshIcon
          name={step.isError ? 'CloseBold' : step.kind === 'result' ? 'CheckCircle' : step.kind === 'thinking' ? 'Clock' : 'Terminal'}
          size={14}
          color={titleColor}
        />
        <Text style={[styles.traceStepTitle, { color: titleColor }]} numberOfLines={2}>
          {step.title}
        </Text>
        {hasDetail ? (
          <DshIcon
            name={stepOpen ? 'ChevronUp' : 'ChevronDown'}
            size={14}
            color={theme.textMuted}
          />
        ) : null}
      </Pressable>

      {hasDetail && stepOpen ? (
        <View style={[styles.traceDetailBox, { backgroundColor: theme.codeBg, borderColor: theme.divider }]}>
          <SelectableContainer style={styles.selectableContent}>
            {showFull ? (
              <ScrollView
                nestedScrollEnabled
                style={styles.detailScrollBox}
                showsVerticalScrollIndicator
              >
                <Text
                  selectable
                  style={[styles.detailMonoText, { color: theme.textSecondary }]}
                >
                  {detail}
                </Text>
              </ScrollView>
            ) : (
              <Text
                selectable
                numberOfLines={step.kind === 'thinking' ? 8 : 5}
                style={[styles.detailMonoText, { color: theme.textSecondary }]}
              >
                {detail}
              </Text>
            )}
            <View style={[styles.detailActionBar, { borderTopColor: theme.divider }]}>
              {longDetail ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={showFull ? `收起${step.title}全文` : `展开${step.title}全文`}
                  accessibilityState={{ expanded: showFull }}
                  onPress={() => setShowFull(v => !v)}
                  style={({ pressed }) => [styles.inlineActionBtn, { opacity: pressed ? 0.65 : 1 }]}
                >
                  <Text style={[styles.inlineActionText, { color: theme.accent }]}>
                    {showFull ? '收起全文' : '展开全文'}
                  </Text>
                </Pressable>
              ) : (
                <View style={{ flex: 1 }} />
              )}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`复制${step.title}详情`}
                onPress={() => onCopy(detail, '已复制详情')}
                style={({ pressed }) => [styles.inlineActionBtn, { opacity: pressed ? 0.65 : 1 }]}
              >
                <DshIcon name="Copy" size={14} color={theme.accent} />
                <Text style={[styles.inlineActionText, { color: theme.accent }]}>复制</Text>
              </Pressable>
            </View>
          </SelectableContainer>
        </View>
      ) : null}
    </View>
  );
});

export const MessageRow = React.memo(function MessageRow({
  onAnswerLayout,
  item,
  theme,
  fontSize,
  thinkingOpen,
  toolExpanded,
  onCopy,
  onFork,
  onToggleThinking,
  onToggleTool,
  onLongPressMessage,
}: MessageRowProps) {
  const { width: windowWidth } = useWindowDimensions();
  const openReplyActions = React.useCallback(() => onLongPressMessage?.(item), [item, onLongPressMessage]);
  const [toolShowFull, setToolShowFull] = useState(false);

  const userBubbleMaxWidth = useMemo(
    () => Math.min(Math.round(windowWidth * 0.82), 520),
    [windowWidth],
  );

  // 1. User message
  if (item.role === 'user') {
    const userLineHeight = Math.round(fontSize * 1.55);
    return (
      <View style={[styles.userMsgBlock, { maxWidth: userBubbleMaxWidth }]}>
        <View
          accessibilityState={{ busy: Boolean(item.pending) }}
          style={[
            styles.userBubble,
            {
              backgroundColor: item.failed ? theme.dangerSoft : theme.userBubble,
              borderColor: item.failed ? theme.danger : 'transparent',
              borderWidth: item.failed ? StyleSheet.hairlineWidth : 0,
            },
          ]}
        >
          <SelectableContainer>
            <Text
              selectable
              style={{ color: theme.userText, fontSize, lineHeight: userLineHeight }}
            >
              {item.text}
            </Text>
          </SelectableContainer>
        </View>
        <View style={styles.userActionRow}>
          {item.failed ? (
            <View style={styles.statusMetaRow} accessible accessibilityRole="alert" accessibilityLabel="消息发送失败">
              <DshIcon name="CloseBold" size={13} color={theme.danger} />
              <Text style={[styles.statusMetaText, { color: theme.danger }]}>发送失败</Text>
            </View>
          ) : item.pending ? (
            <View style={styles.statusMetaRow} accessible accessibilityState={{ busy: true }} accessibilityLabel="正在发送消息">
              <DshIcon name="Clock" size={13} color={theme.textMuted} />
              <Text style={[styles.statusMetaText, { color: theme.textMuted }]}>发送中…</Text>
            </View>
          ) : null}
          <TouchIconButton
            label="复制消息"
            onPress={() => onCopy(item.text, '已复制消息')}
          >
            <DshIcon name="Copy" size={18} color={theme.textMuted} />
          </TouchIconButton>
        </View>
      </View>
    );
  }

  // 2. Aggregated Trace capsule (thinking + tool calls/results)
  if (item.role === 'trace') {
    const accent = item.isError ? theme.danger : theme.textSecondary;
    const steps = item.traceSteps || [];
    const statusHint = item.streaming ? '正在处理' : item.isError ? '包含失败项' : '已处理';
    return (
      <View style={styles.traceWrap}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${statusHint}，${item.text}`}
          accessibilityState={{ expanded: toolExpanded, busy: Boolean(item.streaming) }}
          onPress={() => onToggleTool(item.id)}
          style={({ pressed }) => [
            styles.tracePillTouch,
            { opacity: pressed ? 0.72 : 1 },
          ]}
        >
          <View
            style={[
              styles.tracePill,
              {
                backgroundColor: item.isError ? theme.dangerSoft : theme.surfaceAlt,
                borderColor: item.isError ? theme.danger : theme.divider,
              },
            ]}
          >
            {item.streaming ? (
              <View style={[styles.traceLiveDot, { backgroundColor: theme.accent }]} />
            ) : (
              <DshIcon
                name={item.isError ? 'CloseBold' : 'CheckCircle'}
                size={15}
                color={item.isError ? theme.danger : theme.success}
              />
            )}
            <Text style={[styles.tracePillText, { color: accent }]} numberOfLines={1}>
              {item.text}
            </Text>
            <DshIcon
              name={toolExpanded ? 'ChevronUp' : 'ChevronDown'}
              size={14}
              color={theme.textMuted}
            />
          </View>
        </Pressable>

        {toolExpanded && steps.length > 0 ? (
          <View style={[styles.traceBody, { backgroundColor: theme.surface, borderColor: theme.divider }]}>
            {steps.map((step, idx) => (
              <TraceStepItem
                key={`${item.id}:${step.kind}:${idx}:${step.title.slice(0, 24)}`}
                step={step}
                isLast={idx === steps.length - 1}
                theme={theme}
                onCopy={onCopy}
              />
            ))}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="收起思考与工具链"
              onPress={() => onToggleTool(item.id)}
              style={({ pressed }) => [
                styles.collapseFooterBtn,
                { borderTopColor: theme.divider, opacity: pressed ? 0.65 : 1 },
              ]}
            >
              <DshIcon name="ChevronUp" size={15} color={theme.accent} />
              <Text style={[styles.collapseFooterText, { color: theme.accent }]}>收起思考与工具链</Text>
            </Pressable>
          </View>
        ) : null}
      </View>
    );
  }

  // 3. Standalone tool card (48dp header row + independently scrollable & copyable detail)
  if (item.role === 'tool') {
    const isResult = item.toolKind === 'result';
    const badgeColor = item.isError ? theme.danger : isResult ? theme.success : theme.accent;
    const statusLabel = isResult ? (item.isError ? '执行出错' : '返回结果') : '调用参数';
    const detailText = item.text || '';
    const longToolText = detailText.length > TOOL_DETAIL_PREVIEW_CHARS;

    return (
      <View
        style={[
          styles.toolCard,
          {
            backgroundColor: theme.surface,
            borderColor: item.isError ? theme.danger : theme.border,
          },
        ]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`工具 ${item.toolName || 'tool'}，${statusLabel}`}
          accessibilityState={{ expanded: toolExpanded }}
          onPress={() => onToggleTool(item.id)}
          style={({ pressed }) => [styles.toolHeader, { opacity: pressed ? 0.72 : 1 }]}
        >
          <DshIcon
            name={item.isError ? 'CloseBold' : isResult ? 'CheckCircle' : 'Terminal'}
            size={16}
            color={badgeColor}
          />
          <Text style={[styles.toolNameText, { color: badgeColor }]} numberOfLines={1}>
            {item.toolName || 'tool'}
          </Text>
          <Text style={[styles.toolStatusText, { color: theme.textMuted }]} numberOfLines={1}>
            {statusLabel}
          </Text>
          <DshIcon
            name={toolExpanded ? 'ChevronUp' : 'ChevronDown'}
            size={15}
            color={theme.textMuted}
          />
        </Pressable>

        {toolExpanded && detailText ? (
          <View style={[styles.toolDetailWrap, { borderTopColor: theme.divider }]}>
            <SelectableContainer style={styles.selectableContent}>
              <View style={styles.detailActionBar}>
                {longToolText ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={toolShowFull ? '收起工具全文' : '展开工具全文'}
                    accessibilityState={{ expanded: toolShowFull }}
                    onPress={() => setToolShowFull(v => !v)}
                    style={({ pressed }) => [styles.inlineActionBtn, { opacity: pressed ? 0.65 : 1 }]}
                  >
                    <Text style={[styles.inlineActionText, { color: theme.accent }]}>
                      {toolShowFull ? '收起全文' : '展开全文'}
                    </Text>
                  </Pressable>
                ) : (
                  <View style={{ flex: 1 }} />
                )}
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="复制工具详情"
                  onPress={() => onCopy(detailText, '已复制工具详情')}
                  style={({ pressed }) => [styles.inlineActionBtn, { opacity: pressed ? 0.65 : 1 }]}
                >
                  <DshIcon name="Copy" size={14} color={theme.accent} />
                  <Text style={[styles.inlineActionText, { color: theme.accent }]}>复制详情</Text>
                </Pressable>
              </View>
              <ScrollView
                nestedScrollEnabled
                showsVerticalScrollIndicator
                style={[
                  styles.toolBodyScroll,
                  {
                    backgroundColor: theme.codeBg,
                    maxHeight: toolShowFull ? 440 : 200,
                  },
                ]}
              >
                <Text
                  selectable
                  style={[styles.toolBodyText, { color: theme.textSecondary }]}
                >
                  {detailText}
                </Text>
              </ScrollView>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="收起工具详情"
                onPress={() => onToggleTool(item.id)}
                style={({ pressed }) => [
                  styles.collapseFooterBtn,
                  { borderTopColor: theme.divider, marginTop: 8, opacity: pressed ? 0.65 : 1 },
                ]}
              >
                <DshIcon name="ChevronUp" size={15} color={theme.accent} />
                <Text style={[styles.collapseFooterText, { color: theme.accent }]}>收起详情</Text>
              </Pressable>
            </SelectableContainer>
          </View>
        ) : null}
      </View>
    );
  }

  // 4. System / command card
  if (item.role === 'system') {
    if (item.text.startsWith('CMD::')) {
      const parts = item.text.split('::');
      const cmdText = parts[1] || '/command';
      const status = parts[2] || 'ok';
      const detail = parts.slice(3).join('::').trim();
      const statusColor =
        status === 'error' ? theme.danger : status === 'running' ? theme.accent : theme.success;
      const statusBg =
        status === 'error' ? theme.dangerSoft : status === 'running' ? theme.accentSoft : theme.successSoft;
      const statusLabel = status === 'error' ? '失败' : status === 'running' ? '执行中' : '已执行';
      return (
        <View
          accessible
          accessibilityLabel={`指令 ${cmdText}，状态：${statusLabel}${detail ? `，${detail}` : ''}`}
          style={[styles.cmdCard, { backgroundColor: theme.surface, borderColor: theme.divider }]}
        >
          <View style={styles.cmdHeader}>
            <DshIcon name="Terminal" size={15} color={theme.accent} />
            <Text style={[styles.cmdText, { color: theme.text }]} numberOfLines={1}>
              {cmdText}
            </Text>
            <View style={[styles.cmdBadge, { backgroundColor: statusBg }]}>
              <Text style={{ color: statusColor, fontSize: 12, fontWeight: '600' }}>{statusLabel}</Text>
            </View>
          </View>
          {detail ? (
            <Text style={{ color: theme.textSecondary, fontSize: 13, lineHeight: 19, marginTop: 6 }}>
              {detail}
            </Text>
          ) : null}
        </View>
      );
    }
    return (
      <View style={styles.systemWrap}>
        <Text style={[styles.systemPill, { backgroundColor: theme.surfaceAlt, color: theme.textMuted }]}>
          {item.text}
        </Text>
      </View>
    );
  }

  // 5. Assistant message
  const thinkingSize = Math.max(13, fontSize - 2);
  const usageLabel = !item.streaming && item.text ? formatTokenCount(item.totalTokens) : '';
  const timeLabel = !item.streaming && item.text ? formatMessageTime(item.timestamp) : '';

  return (
    <View style={styles.assistantBubble}
      onLayout={onAnswerLayout ? e => onAnswerLayout(item, e.nativeEvent.layout.height) : undefined}>
      <SelectableContainer style={styles.selectableContent}>
      {item.thinking ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={item.streaming ? '正在思考，点击展开思考过程' : '已完成思考，点击展开思考过程'}
          accessibilityState={{ expanded: thinkingOpen, busy: Boolean(item.streaming) }}
          style={({ pressed }) => [
            styles.thinkingBar,
            {
              backgroundColor: theme.surfaceAlt,
              borderColor: theme.border,
              opacity: pressed ? 0.74 : 1,
            },
          ]}
          onPress={() => onToggleThinking(item.id)}
        >
          <DshIcon
            name={item.streaming ? 'Clock' : 'CheckCircle'}
            size={16}
            color={item.streaming ? theme.accent : theme.textSecondary}
          />
          <Text style={[styles.thinkingBarText, { color: theme.textSecondary }]}>
            {item.streaming ? '正在思考…' : '已完成思考'}
          </Text>
          <DshIcon
            name={thinkingOpen ? 'ChevronUp' : 'ChevronDown'}
            size={16}
            color={theme.textMuted}
          />
        </Pressable>
      ) : null}

      {item.thinking && thinkingOpen ? (
        <View style={[styles.thinkingBox, { backgroundColor: theme.surface, borderLeftColor: theme.border }]}>
          <ScrollView nestedScrollEnabled showsVerticalScrollIndicator style={styles.thinkingScroll}>
            <Text
              selectable
              style={{ color: theme.textMuted, fontSize: thinkingSize, lineHeight: Math.round(thinkingSize * 1.55) }}
            >
              {item.thinking}
            </Text>
          </ScrollView>
          <View style={[styles.thinkingFooterRow, { borderTopColor: theme.divider }]}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="复制思考过程"
              onPress={() => onCopy(item.thinking || '', '已复制思考过程')}
              style={({ pressed }) => [styles.inlineActionBtn, { opacity: pressed ? 0.65 : 1 }]}
            >
              <DshIcon name="Copy" size={14} color={theme.accent} />
              <Text style={[styles.inlineActionText, { color: theme.accent }]}>复制思考</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="收起思考过程"
              onPress={() => onToggleThinking(item.id)}
              style={({ pressed }) => [styles.inlineActionBtn, { opacity: pressed ? 0.65 : 1 }]}
            >
              <DshIcon name="ChevronUp" size={15} color={theme.accent} />
              <Text style={[styles.inlineActionText, { color: theme.accent }]}>收起</Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      {item.text ? (
        <MarkdownText
          text={item.text}
          streaming={Boolean(item.streaming)}
          theme={theme}
          fontSize={fontSize}
        />
      ) : item.streaming ? (
        <Text
          accessibilityLiveRegion="none"
          accessibilityState={{ busy: true }}
          style={{ color: theme.textMuted, fontSize: 14, lineHeight: 21 }}
        >
          正在思考…
        </Text>
      ) : null}

      {!item.streaming && item.text ? (
        <View style={styles.assistantActionRow}>
          <View style={styles.assistantActionButtons}>
            <TouchIconButton
              label="复制回答"
              onPress={() => onCopy(item.text, '已复制回答')}
            >
              <DshIcon name="Copy" size={18} color={theme.textMuted} />
            </TouchIconButton>
            <TouchIconButton
              label="创建分支"
              onPress={() => onFork(item)}
            >
              <DshIcon name="Branch" size={18} color={theme.textMuted} />
            </TouchIconButton>
            {onLongPressMessage ? (
              <TouchIconButton
                label="更多回复操作"
                onPress={openReplyActions}
              >
                <DshIcon name="DotsHorizontalMoreMenu" size={18} color={theme.textMuted} />
              </TouchIconButton>
            ) : null}
          </View>
          <View style={styles.assistantMetaRight}>
            {usageLabel ? (
              <View style={styles.metaChip}>
                <DatabaseStackIcon size={13} color={theme.textMuted} />
                <Text style={[styles.metaText, { color: theme.textMuted }]}>用量 {usageLabel}</Text>
              </View>
            ) : null}
            {timeLabel ? (
              <Text style={[styles.metaTime, { color: theme.textMuted }]}>{timeLabel}</Text>
            ) : null}
          </View>
        </View>
      ) : null}
      </SelectableContainer>
    </View>
  );
});

const styles = StyleSheet.create({
  userMsgBlock: {
    alignSelf: 'flex-end',
    marginBottom: 12,
  },
  userBubble: {
    borderRadius: 18,
    borderBottomRightRadius: 8,
    paddingHorizontal: 16,
    paddingVertical: 11,
  },
  userActionRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: 4,
    marginTop: 2,
  },
  statusMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 4,
  },
  statusMetaText: {
    fontSize: 12,
    fontWeight: '500',
  },
  assistantBubble: {
    minWidth: 0,
    alignSelf: 'stretch',
    paddingVertical: 4,
    marginBottom: 16,
  },
  selectableContent: {
    minWidth: 0,
    alignSelf: 'stretch',
  },
  assistantActionRow: {
    paddingTop: 2,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    marginTop: 4,
    marginLeft: -12,
  },
  assistantActionButtons: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  assistantMetaRight: {
    flexWrap: 'wrap',
    maxWidth: '100%',
    justifyContent: 'flex-end',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginLeft: 'auto',
    paddingLeft: 8,
  },
  metaChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  metaText: {
    fontVariant: ['tabular-nums'],
    fontSize: 12,
    fontWeight: '400',
  },
  metaTime: {
    fontVariant: ['tabular-nums'],
    fontSize: 12,
    fontWeight: '400',
  },
  thinkingBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 48,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 12,
    paddingHorizontal: 12,
    marginBottom: 8,
  },
  thinkingBarText: {
    fontSize: 13,
    fontWeight: '500',
    flex: 1,
  },
  thinkingBox: {
    borderLeftWidth: 2,
    paddingLeft: 10,
    paddingTop: 6,
    marginBottom: 10,
    borderRadius: 6,
  },
  thinkingScroll: {
    maxHeight: 240,
  },
  thinkingFooterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  toolCard: {
    borderWidth: 1,
    borderRadius: 12,
    overflow: 'hidden',
    marginBottom: 10,
  },
  toolHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 48,
    paddingHorizontal: 12,
  },
  toolNameText: {
    fontSize: 13,
    fontWeight: '600',
    maxWidth: '48%',
  },
  toolStatusText: {
    fontSize: 12,
    flex: 1,
  },
  toolDetailWrap: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 10,
    paddingBottom: 6,
  },
  toolBodyScroll: {
    borderRadius: 8,
    padding: 10,
  },
  toolBodyText: {
    fontFamily: 'monospace',
    fontSize: 13,
    lineHeight: 20,
  },
  systemWrap: { alignItems: 'center', marginVertical: 8 },
  systemPill: {
    fontSize: 12,
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 12,
    overflow: 'hidden',
  },
  cmdCard: {
    alignSelf: 'stretch',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginVertical: 6,
  },
  cmdHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  cmdText: {
    flex: 1,
    fontFamily: 'monospace',
    fontSize: 13,
    fontWeight: '600',
  },
  cmdBadge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  traceWrap: {
    alignSelf: 'stretch',
    marginBottom: 8,
  },
  tracePillTouch: {
    alignSelf: 'flex-start',
    maxWidth: '100%',
    minHeight: 48,
    justifyContent: 'center',
  },
  tracePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 40,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  traceLiveDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  tracePillText: {
    fontSize: 13,
    fontWeight: '500',
    flexShrink: 1,
  },
  traceBody: {
    marginTop: 4,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 10,
    paddingVertical: 4,
    width: '100%',
  },
  traceStep: {
    paddingVertical: 4,
  },
  traceStepHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 48,
  },
  traceStepTitle: {
    fontSize: 13,
    fontWeight: '600',
    flex: 1,
  },
  traceDetailBox: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 8,
    paddingTop: 8,
    paddingHorizontal: 10,
    marginBottom: 6,
  },
  detailScrollBox: {
    maxHeight: 260,
  },
  detailMonoText: {
    fontFamily: 'monospace',
    fontSize: 13,
    lineHeight: 20,
  },
  detailActionBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  inlineActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    minHeight: 48,
    minWidth: 48,
    paddingHorizontal: 8,
    justifyContent: 'center',
  },
  inlineActionText: {
    fontSize: 12,
    fontWeight: '600',
  },
  collapseFooterBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    minHeight: 48,
    marginTop: 4,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  collapseFooterText: {
    fontSize: 13,
    fontWeight: '600',
  },
});
