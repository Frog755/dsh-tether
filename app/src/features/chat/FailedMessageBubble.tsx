import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { DshIcon } from '../../components/DshIcon.tsx';
import type { AppTheme } from '../../theme.ts';
import type { OutgoingMessageItem } from './types.ts';

interface FailedMessageBubbleProps {
  theme: AppTheme;
  fontSize: number;
  item: OutgoingMessageItem;
  retrying: boolean;
  onRetry: (id: string) => void;
  onEdit: (id: string) => void;
  onDismiss: (id: string) => void;
}

export const FailedMessageBubble = React.memo(function FailedMessageBubble({
  theme,
  fontSize,
  item,
  retrying,
  onRetry,
  onEdit,
  onDismiss,
}: FailedMessageBubbleProps) {
  return (
    <View style={styles.wrap}>
      <View
        style={[
          styles.bubble,
          {
            backgroundColor: theme.userBubble,
            borderColor: theme.danger,
          },
        ]}
      >
        <Text style={{ color: theme.userText, fontSize, lineHeight: Math.round(fontSize * 1.5) }}>
          {item.previewText}
        </Text>
        {item.attachments.length > 0 && item.text.trim().length > 0 ? (
          <Text style={[styles.attachNote, { color: theme.textSecondary }]}>
            附带 {item.attachments.length} 张图片
          </Text>
        ) : null}
      </View>

      <View style={[styles.statusCard, { backgroundColor: theme.dangerSoft, borderColor: theme.danger }]}>
        <View style={styles.statusRow}>
          <DshIcon name="CloseBold" size={13} color={theme.danger} />
          <Text style={[styles.statusText, { color: theme.danger }]} numberOfLines={2}>
            发送失败{item.errorMessage ? `：${item.errorMessage}` : ''}
          </Text>
        </View>
        <View style={styles.actionsRow}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="重新发送此消息"
            accessibilityState={{ disabled: retrying }}
            disabled={retrying}
            onPress={() => onRetry(item.id)}
            style={({ pressed }) => [
              styles.actionBtn,
              { backgroundColor: theme.surface, borderColor: theme.border },
              (pressed || retrying) && styles.pressed,
            ]}
          >
            <DshIcon name="Reload" size={14} color={theme.accent} />
            <Text style={[styles.actionText, { color: theme.accent }]}>重新发送</Text>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="将失败消息恢复到输入框编辑"
            onPress={() => onEdit(item.id)}
            style={({ pressed }) => [
              styles.actionBtn,
              { backgroundColor: theme.surface, borderColor: theme.border },
              pressed && styles.pressed,
            ]}
          >
            <DshIcon name="Edit" size={14} color={theme.text} />
            <Text style={[styles.actionText, { color: theme.text }]}>编辑</Text>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="删除此条失败消息"
            onPress={() => onDismiss(item.id)}
            style={({ pressed }) => [
              styles.dismissBtn,
              pressed && styles.pressed,
            ]}
          >
            <DshIcon name="Trash" size={16} color={theme.textMuted} />
          </Pressable>
        </View>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  wrap: {
    alignSelf: 'flex-end',
    maxWidth: '82%',
    marginBottom: 14,
    gap: 6,
  },
  bubble: {
    borderRadius: 18,
    borderBottomRightRadius: 8,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  attachNote: {
    fontSize: 12,
    lineHeight: 17,
    marginTop: 4,
  },
  statusCard: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingTop: 8,
    paddingBottom: 6,
    gap: 6,
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  statusText: {
    fontSize: 12,
    lineHeight: 17,
    fontWeight: '600',
    flexShrink: 1,
  },
  actionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  actionBtn: {
    minHeight: 40,
    paddingHorizontal: 12,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  actionText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '600',
  },
  dismissBtn: {
    minWidth: 40,
    minHeight: 40,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 'auto',
  },
  pressed: {
    opacity: 0.65,
  },
});
