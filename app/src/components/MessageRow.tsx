import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import Svg, { Ellipse, Path } from 'react-native-svg';
import type { ChatDisplayMessage } from '../core/types.ts';
import { formatMessageTime, formatTokenCount } from '../core/sync.ts';
import type { AppTheme } from '../theme.ts';
import { DshIcon } from './DshIcon.tsx';
import { MarkdownText } from './MarkdownText.tsx';

function DatabaseStackIcon({ size = 14, color }: { size?: number; color: string }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Ellipse cx="12" cy="5.5" rx="7.5" ry="3" stroke={color} strokeWidth="1.8" />
      <Path d="M4.5 5.5v5.5c0 1.66 3.36 3 7.5 3s7.5-1.34 7.5-3V5.5" stroke={color} strokeWidth="1.8" />
      <Path d="M4.5 11v6c0 1.66 3.36 3 7.5 3s7.5-1.34 7.5-3v-6" stroke={color} strokeWidth="1.8" />
    </Svg>
  );
}

interface MessageRowProps {
  item: ChatDisplayMessage;
  theme: AppTheme;
  fontSize: number;
  thinkingOpen: boolean;
  toolExpanded: boolean;
  onCopy: (text: string, label: string) => void;
  onFork: () => void;
  onToggleThinking: (id: string) => void;
  onToggleTool: (id: string) => void;
}

export const MessageRow = React.memo(function MessageRow({
  item,
  theme,
  fontSize,
  thinkingOpen,
  toolExpanded,
  onCopy,
  onFork,
  onToggleThinking,
  onToggleTool,
}: MessageRowProps) {
  if (item.role === 'user') {
    return (
      <View style={styles.userMsgBlock}>
        <TouchableOpacity
          activeOpacity={0.85}
          onLongPress={() => onCopy(item.text, '已复制消息')}
          style={[styles.userBubble, { backgroundColor: theme.userBubble }]}
        >
          <Text selectable style={{ color: theme.userText, fontSize: 15, lineHeight: 22 }}>
            {item.text}
          </Text>
        </TouchableOpacity>
        <View style={styles.userActionRow}>
          <TouchableOpacity
            accessibilityLabel="复制消息"
            style={styles.iconActionBtn}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            onPress={() => onCopy(item.text, '已复制消息')}
          >
            <DshIcon name="Copy" size={17} color={theme.textMuted} />
          </TouchableOpacity>
        </View>
      </View>
    );
  }

  if (item.role === 'trace') {
    const accent = item.isError ? theme.danger : theme.textSecondary;
    const steps = item.traceSteps || [];
    return (
      <View style={styles.traceWrap}>
        <TouchableOpacity
          activeOpacity={0.7}
          style={[
            styles.tracePill,
            {
              backgroundColor: item.isError ? theme.dangerSoft : theme.surfaceAlt,
              borderColor: item.isError ? theme.danger : theme.divider,
            },
          ]}
          onPress={() => onToggleTool(item.id)}
        >
          {item.streaming ? (
            <View style={{ width: 7, height: 7, borderRadius: 3.5, backgroundColor: theme.accent }} />
          ) : (
            <DshIcon
              name={item.isError ? 'CloseBold' : 'CheckCircle'}
              size={13}
              color={item.isError ? theme.danger : theme.textMuted}
            />
          )}
          <Text style={{ color: accent, fontSize: 12, fontWeight: '500', flexShrink: 1 }} numberOfLines={1}>
            {item.text}
          </Text>
          <DshIcon
            name={toolExpanded ? 'ChevronUp' : 'ChevronDown'}
            size={12.5}
            color={theme.textMuted}
          />
        </TouchableOpacity>
        {toolExpanded && steps.length > 0 ? (
          <View style={[styles.traceBody, { backgroundColor: theme.surface, borderColor: theme.divider }]}>
            {steps.map((step, idx) => (
              <View
                key={`${item.id}:${idx}`}
                style={[
                  styles.traceStep,
                  idx < steps.length - 1 ? { borderBottomColor: theme.divider, borderBottomWidth: StyleSheet.hairlineWidth } : null,
                ]}
              >
                <Text
                  style={{
                    color: step.isError ? theme.danger : step.kind === 'thinking' ? theme.textMuted : theme.accent,
                    fontSize: 11.5,
                    fontWeight: '600',
                  }}
                >
                  {step.title}
                </Text>
                {step.detail ? (
                  <Text
                    selectable
                    numberOfLines={step.kind === 'thinking' ? 12 : 6}
                    style={{ color: theme.textMuted, fontSize: 11, lineHeight: 16, marginTop: 2 }}
                  >
                    {step.detail}
                  </Text>
                ) : null}
              </View>
            ))}
          </View>
        ) : null}
      </View>
    );
  }

  if (item.role === 'tool') {
    const isResult = item.toolKind === 'result';
    const badgeColor = item.isError ? theme.danger : isResult ? theme.success : theme.accent;
    return (
      <TouchableOpacity
        activeOpacity={0.8}
        style={[
          styles.toolCard,
          {
            backgroundColor: theme.surface,
            borderColor: item.isError ? theme.danger : theme.border,
          },
        ]}
        onPress={() => onToggleTool(item.id)}
      >
        <View style={styles.toolHeader}>
          <DshIcon
            name={item.isError ? 'CloseBold' : isResult ? 'CheckCircle' : 'Terminal'}
            size={15}
            color={badgeColor}
          />
          <Text style={{ color: badgeColor, fontSize: 12.5, fontWeight: '600' }}>
            {item.toolName || 'tool'}
          </Text>
          <Text style={{ color: theme.textMuted, fontSize: 11.5, flex: 1 }} numberOfLines={1}>
            {isResult ? (item.isError ? '执行出错' : '返回结果') : '调用参数'}
          </Text>
          <DshIcon
            name={toolExpanded ? 'ChevronDown' : 'ChevronRight'}
            size={14}
            color={theme.textMuted}
          />
        </View>
        {toolExpanded && item.text ? (
          <Text
            selectable
            style={[
              styles.toolBody,
              { backgroundColor: theme.codeBg, color: theme.textSecondary },
            ]}
          >
            {item.text}
          </Text>
        ) : null}
      </TouchableOpacity>
    );
  }

  if (item.role === 'system') {
    return (
      <View style={styles.systemWrap}>
        <Text style={[styles.systemPill, { backgroundColor: theme.surfaceAlt, color: theme.textMuted }]}>
          {item.text}
        </Text>
      </View>
    );
  }

  return (
    <View style={styles.assistantBubble}>
      {item.thinking ? (
        <TouchableOpacity
          style={[styles.thinkingBar, { backgroundColor: theme.surfaceAlt, borderColor: theme.border }]}
          onPress={() => onToggleThinking(item.id)}
          activeOpacity={0.7}
        >
          <View style={{ marginRight: 7 }}>
            <DshIcon
              name={item.streaming ? 'Clock' : 'CheckCircle'}
              size={15}
              color={theme.textSecondary}
            />
          </View>
          <Text style={{ color: theme.textSecondary, fontSize: 13, fontWeight: '500', flex: 1 }}>
            {item.streaming ? '正在思考...' : '已完成思考'}
          </Text>
          <DshIcon
            name={thinkingOpen ? 'ChevronUp' : 'ChevronDown'}
            size={15}
            color={theme.textMuted}
          />
        </TouchableOpacity>
      ) : null}
      {item.thinking && thinkingOpen ? (
        <View style={[styles.thinkingBox, { backgroundColor: theme.surface, borderLeftColor: theme.border }]}>
          <Text
            selectable
            style={{ color: theme.textMuted, fontSize: Math.max(12, fontSize - 2), lineHeight: 19 }}
          >
            {item.thinking}
          </Text>
        </View>
      ) : null}
      {item.text ? (
        <MarkdownText text={item.text + (item.streaming ? ' ▍' : '')} theme={theme} fontSize={fontSize} />
      ) : item.streaming ? (
        <Text style={{ color: theme.textMuted, fontSize: 14 }}>思考中... ▍</Text>
      ) : null}
      {!item.streaming && item.text ? (() => {
        const usageLabel = formatTokenCount(item.totalTokens);
        const timeLabel = formatMessageTime(item.timestamp);
        return (
          <View style={styles.assistantActionRow}>
            <TouchableOpacity
              accessibilityLabel="复制回答"
              style={styles.iconActionBtn}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              onPress={() => onCopy(item.text, '已复制回答')}
            >
              <DshIcon name="Copy" size={18} color={theme.textMuted} />
            </TouchableOpacity>
            <TouchableOpacity
              accessibilityLabel="创建分支"
              style={styles.iconActionBtn}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              onPress={onFork}
            >
              <DshIcon name="Branch" size={18} color={theme.textMuted} />
            </TouchableOpacity>
            {usageLabel ? (
              <View style={styles.metaChip}>
                <DatabaseStackIcon size={14} color={theme.textMuted} />
                <Text style={[styles.metaText, { color: theme.textMuted }]}>用量 {usageLabel}</Text>
              </View>
            ) : null}
            {timeLabel ? (
              <Text style={[styles.metaTime, { color: theme.textMuted }]}>{timeLabel}</Text>
            ) : null}
          </View>
        );
      })() : null}
    </View>
  );
});

const styles = StyleSheet.create({
  userMsgBlock: { alignSelf: 'flex-end', maxWidth: '84%', marginBottom: 10 },
  userBubble: {
    borderRadius: 18,
    borderBottomRightRadius: 6,
    paddingHorizontal: 15,
    paddingVertical: 10,
  },
  userActionRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    alignItems: 'center',
    gap: 10,
    marginTop: 4,
    paddingRight: 2,
  },
  assistantBubble: {
    alignSelf: 'stretch',
    paddingHorizontal: 4,
    paddingVertical: 4,
    marginBottom: 14,
  },
  assistantActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 10,
    marginTop: 6,
    paddingLeft: 0,
  },
  metaChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginLeft: 4,
  },
  metaText: {
    fontSize: 12,
    fontWeight: '500',
  },
  metaTime: {
    fontSize: 12,
    fontWeight: '400',
    marginLeft: 2,
  },
  iconActionBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  thinkingBar: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginBottom: 8,
  },
  thinkingBox: {
    borderLeftWidth: 2,
    paddingLeft: 9,
    paddingVertical: 4,
    marginBottom: 8,
    borderRadius: 4,
  },
  toolCard: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 7,
    marginBottom: 8,
  },
  toolHeader: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  toolBody: {
    fontFamily: 'monospace',
    fontSize: 11.5,
    lineHeight: 17,
    padding: 8,
    borderRadius: 7,
    marginTop: 7,
  },
  systemWrap: { alignItems: 'center', marginVertical: 8 },
  systemPill: {
    fontSize: 11.5,
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 10,
    overflow: 'hidden',
  },
  traceWrap: {
    alignSelf: 'flex-start',
    maxWidth: '100%',
    marginBottom: 8,
  },
  tracePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
  },
  traceBody: {
    marginTop: 5,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 10,
    paddingVertical: 6,
    width: '100%',
  },
  traceStep: {
    paddingVertical: 5,
  },
});
