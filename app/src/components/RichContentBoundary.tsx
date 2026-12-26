import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { AppTheme } from '../theme.ts';

interface Props {
  theme: AppTheme;
  fallbackTitle?: string;
  onShowSource?: () => void;
  children: React.ReactNode;
}

interface State {
  hasError: boolean;
}

/**
 * Isolates rich content blocks (DSH UI cards, charts, SVG, static previews) so a single malformed
 * payload or rendering failure cannot break the surrounding chat message.
 */
export class RichContentBoundary extends React.Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(): void {
    // Error is contained in local fallback UI; avoid surfacing raw stack traces or sensitive payloads.
  }

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }
    const { theme, fallbackTitle = '富内容渲染失败', onShowSource } = this.props;
    return (
      <View
        accessible
        accessibilityRole="alert"
        accessibilityLabel={`${fallbackTitle}，可切换查看源码`}
        style={[
          styles.fallback,
          { backgroundColor: theme.surfaceAlt, borderColor: theme.border },
        ]}
      >
        <Text style={[styles.title, { color: theme.textSecondary }]}>{fallbackTitle}</Text>
        <Text style={[styles.hint, { color: theme.textMuted }]}>
          已隔离该内容块，不影响消息正文阅读。
        </Text>
        {onShowSource ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="切换为源码视图"
            onPress={onShowSource}
            style={({ pressed }) => [
              styles.actionBtn,
              { backgroundColor: theme.accentSoft, opacity: pressed ? 0.7 : 1 },
            ]}
          >
            <Text style={[styles.actionText, { color: theme.accent }]}>查看源码</Text>
          </Pressable>
        ) : null}
      </View>
    );
  }
}

const styles = StyleSheet.create({
  fallback: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 12,
    padding: 12,
    gap: 6,
  },
  title: {
    fontSize: 13,
    fontWeight: '600',
  },
  hint: {
    fontSize: 12,
    lineHeight: 17,
  },
  actionBtn: {
    alignSelf: 'flex-start',
    minHeight: 48,
    minWidth: 88,
    paddingHorizontal: 14,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 2,
  },
  actionText: {
    fontSize: 13,
    fontWeight: '600',
  },
});
