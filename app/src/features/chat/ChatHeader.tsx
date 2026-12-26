import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { DshIcon } from '../../components/DshIcon.tsx';
import { StatusDot } from '../../components/StatusIndicator.tsx';
import type { SessionStatusKind } from '../../core/sync.ts';
import type { AppTheme } from '../../theme.ts';

interface ChatHeaderProps {
  theme: AppTheme;
  topInset: number;
  title: string;
  hostLabel: string;
  folderName?: string;
  statusKind: SessionStatusKind;
  connState: 'connecting' | 'live' | 'reconnecting';
  isStreamingOrActive: boolean;
  onOpenDrawer: () => void;
  onPressTitle: () => void;
  onToggleMenu: () => void;
}

const STATUS_A11Y_LABEL: Record<SessionStatusKind, string> = {
  'needs-input': '等待确认',
  error: '发生错误',
  running: '运行中',
  completed: '已完成',
  idle: '空闲',
};

export const ChatHeader = React.memo(function ChatHeader({
  theme,
  topInset,
  title,
  hostLabel,
  folderName,
  statusKind,
  connState,
  isStreamingOrActive,
  onOpenDrawer,
  onPressTitle,
  onToggleMenu,
}: ChatHeaderProps) {
  const subtitle = folderName ? `${hostLabel} · ${folderName}` : hostLabel;
  const showConnChip = connState !== 'live' && !isStreamingOrActive;
  const connText = connState === 'connecting' ? '连接中' : '重连中';

  return (
    <View
      style={[
        styles.header,
        {
          paddingTop: topInset,
          backgroundColor: theme.bg,
          borderBottomColor: theme.divider,
        },
      ]}
    >
      <View style={styles.row}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="打开侧栏"
          onPress={onOpenDrawer}
          style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
        >
          <DshIcon name="SidebarMenuMobile" size={22} color={theme.text} />
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`会话信息：${title}，${subtitle}，状态：${STATUS_A11Y_LABEL[statusKind]}`}
          accessibilityHint="点击查看会话与连接详情"
          onPress={onPressTitle}
          style={({ pressed }) => [styles.titleBlock, pressed && styles.pressed]}
        >
          <View style={styles.titleRow}>
            <StatusDot kind={statusKind} theme={theme} size={7.5} />
            <Text style={[styles.title, { color: theme.text }]} numberOfLines={1}>
              {title}
            </Text>
            {showConnChip ? (
              <View
                style={[
                  styles.connChip,
                  { backgroundColor: theme.surfaceAlt, borderColor: theme.border },
                ]}
              >
                <Text style={[styles.connChipText, { color: theme.textMuted }]}>{connText}</Text>
              </View>
            ) : null}
          </View>
          <Text style={[styles.subtitle, { color: theme.textMuted }]} numberOfLines={1}>
            {subtitle}
          </Text>
        </Pressable>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel="更多操作"
          onPress={onToggleMenu}
          style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
        >
          <DshIcon name="DotsHorizontalMoreMenu" size={22} color={theme.text} />
        </Pressable>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  header: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    zIndex: 10,
  },
  row: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 8,
    gap: 4,
  },
  iconBtn: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: {
    opacity: 0.65,
  },
  titleBlock: {
    flex: 1,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 6,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    maxWidth: '100%',
  },
  title: {
    fontSize: 17,
    lineHeight: 22,
    fontWeight: '700',
    flexShrink: 1,
    textAlign: 'center',
  },
  subtitle: {
    fontSize: 12,
    lineHeight: 16,
    marginTop: 1,
    textAlign: 'center',
  },
  connChip: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 8,
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  connChipText: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '600',
  },
});
