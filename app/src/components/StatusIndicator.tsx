import React, { useEffect } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import type { SessionStatusKind } from '../core/sync.ts';
import type { AppTheme } from '../theme.ts';

export function getStatusColor(kind: SessionStatusKind, theme: AppTheme): string | null {
  switch (kind) {
    case 'needs-input':
      return theme.warning;
    case 'error':
      return theme.danger;
    case 'running':
      return theme.accent;
    case 'completed':
      return theme.success;
    case 'idle':
      return null;
  }
}

export function getStatusLabel(kind: SessionStatusKind): string {
  switch (kind) {
    case 'needs-input':
      return '待确认';
    case 'error':
      return '出错';
    case 'running':
      return '进行中';
    case 'completed':
      return '已完成';
    case 'idle':
      return '';
  }
}

/**
 * Single semantic status dot used consistently across the chat header, session drawer,
 * recent chats, and session list cards:
 * - yellow (warning): waiting for user input / approval
 * - red (danger): error / interrupted
 * - blue pulsing (accent): running / thinking / calling tools
 * - green (success): completed cleanly
 */
export const StatusDot = React.memo(function StatusDot({
  kind,
  theme,
  size = 7,
}: {
  kind: SessionStatusKind;
  theme: AppTheme;
  size?: number;
}) {
  const color = getStatusColor(kind, theme);
  const pulse = useSharedValue(1);
  const isRunning = kind === 'running';

  useEffect(() => {
    if (isRunning) {
      pulse.value = withRepeat(
        withSequence(
          withTiming(0.35, { duration: 680, easing: Easing.inOut(Easing.ease) }),
          withTiming(1, { duration: 680, easing: Easing.inOut(Easing.ease) }),
        ),
        -1,
        false,
      );
    } else {
      pulse.value = 1;
    }
  }, [isRunning, pulse]);

  const animStyle = useAnimatedStyle(() => ({
    opacity: pulse.value,
    transform: [{ scale: isRunning ? 0.85 + pulse.value * 0.2 : 1 }],
  }));

  if (!color) return null;

  return (
    <Animated.View
      accessibilityLabel={getStatusLabel(kind)}
      style={[
        styles.dot,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: color,
        },
        animStyle,
      ]}
    />
  );
});

const styles = StyleSheet.create({
  dot: {
    flexShrink: 0,
  },
});
