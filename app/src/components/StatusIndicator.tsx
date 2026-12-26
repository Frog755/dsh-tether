import React, { useEffect } from 'react';
import { StyleSheet } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import type { SessionStatusKind } from '../core/sync.ts';
import type { AppTheme } from '../theme.ts';

export type StatusTone = 'neutral' | 'processing' | 'success' | 'warning' | 'danger';

export function getToneColor(tone: StatusTone, theme: AppTheme): string {
  switch (tone) {
    case 'processing':
      return theme.accent;
    case 'success':
      return theme.success;
    case 'warning':
      return theme.warning;
    case 'danger':
      return theme.danger;
    case 'neutral':
      return theme.textMuted;
  }
}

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
      return '待处理';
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
  active = true,
}: {
  kind: SessionStatusKind;
  theme: AppTheme;
  size?: number;
  active?: boolean;
}) {
  const color = getStatusColor(kind, theme);
  const reducedMotion = useReducedMotion();
  const pulse = useSharedValue(1);
  const shouldPulse = kind === 'running' && active && !reducedMotion;

  useEffect(() => {
    if (shouldPulse) {
      pulse.value = withRepeat(
        withSequence(
          withTiming(0.35, { duration: 680, easing: Easing.inOut(Easing.ease) }),
          withTiming(1, { duration: 680, easing: Easing.inOut(Easing.ease) }),
        ),
        -1,
        false,
      );
    } else {
      cancelAnimation(pulse);
      pulse.value = 1;
    }
    return () => {
      cancelAnimation(pulse);
    };
  }, [pulse, shouldPulse]);

  const animStyle = useAnimatedStyle(() => ({
    opacity: pulse.value,
    transform: [{ scale: shouldPulse ? 0.85 + pulse.value * 0.2 : 1 }],
  }));

  if (!color) return null;

  return (
    <Animated.View
      accessible
      accessibilityRole="image"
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
