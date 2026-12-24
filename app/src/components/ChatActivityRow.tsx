import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated, {
  Easing,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import type { AppTheme } from '../theme.ts';
import { DshIcon } from './DshIcon.tsx';

interface ActivityProps {
  visible: boolean;
  phase: 'sending' | 'thinking' | 'tool';
  label: string;
  startedAt: number;
  theme: AppTheme;
}

function BreathingDot({ color, delay }: { color: string; delay: number }) {
  const pulse = useSharedValue(0.32);

  useEffect(() => {
    pulse.value = withDelay(
      delay,
      withRepeat(
        withSequence(
          withTiming(1, { duration: 480, easing: Easing.inOut(Easing.ease) }),
          withTiming(0.28, { duration: 480, easing: Easing.inOut(Easing.ease) }),
        ),
        -1,
        false,
      ),
    );
  }, [delay, pulse]);

  const animStyle = useAnimatedStyle(() => ({
    opacity: pulse.value,
    transform: [{ scale: interpolate(pulse.value, [0.28, 1], [0.78, 1.15]) }],
  }));

  return <Animated.View style={[styles.dot, { backgroundColor: color }, animStyle]} />;
}

/**
 * Calm, high-craft activity pill displayed immediately under the user message while sending,
 * thinking, or executing tool calls — with a subtle elapsed timer and UI-thread breathing dots.
 */
export const ChatActivityRow = React.memo(function ChatActivityRow({
  visible,
  phase,
  label,
  startedAt,
  theme,
}: ActivityProps) {
  const [elapsedSec, setElapsedSec] = useState(0);
  const appear = useSharedValue(0);

  useEffect(() => {
    appear.value = withTiming(visible ? 1 : 0, {
      duration: visible ? 190 : 120,
      easing: Easing.out(Easing.cubic),
    });
  }, [appear, visible]);

  useEffect(() => {
    if (!visible) {
      setElapsedSec(0);
      return;
    }
    const update = () => setElapsedSec(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [startedAt, visible]);

  const containerStyle = useAnimatedStyle(() => ({
    opacity: appear.value,
    transform: [{ translateY: interpolate(appear.value, [0, 1], [6, 0]) }],
  }));

  if (!visible) return null;

  // Progressive contextual wording when waiting longer than a few seconds for first token.
  const displayLabel =
    phase === 'thinking'
      ? elapsedSec >= 12
        ? '正在整理思路'
        : elapsedSec >= 5
          ? '正在深度思考'
          : label || '思考中'
      : label;

  const isTool = phase === 'tool';
  const dotColor = isTool ? theme.accent : theme.textSecondary;

  return (
    <Animated.View style={[styles.activityWrap, containerStyle]}>
      <View
        style={[
          styles.activityPill,
          {
            backgroundColor: theme.surfaceAlt,
            borderColor: theme.divider,
          },
        ]}
      >
        {isTool ? (
          <DshIcon name="Terminal" size={13} color={theme.accent} />
        ) : (
          <View style={styles.dotsRow}>
            <BreathingDot color={dotColor} delay={0} />
            <BreathingDot color={dotColor} delay={150} />
            <BreathingDot color={dotColor} delay={300} />
          </View>
        )}
        <Text
          style={{
            color: theme.textSecondary,
            fontSize: 13,
            fontWeight: '500',
            flexShrink: 1,
          }}
          numberOfLines={1}
        >
          {displayLabel}
        </Text>
        {elapsedSec >= 1 ? (
          <Text
            style={[
              styles.timerText,
              {
                color: theme.textMuted,
              },
            ]}
          >
            {elapsedSec}s
          </Text>
        ) : null}
      </View>
    </Animated.View>
  );
});

/**
 * Shimmering alternating chat-bubble skeleton shown when opening an uncached past session,
 * eliminating the jarring blank / welcome-screen flash before history arrives.
 */
export const ChatSkeleton = React.memo(function ChatSkeleton({
  theme,
  paddingTop,
}: {
  theme: AppTheme;
  paddingTop: number;
}) {
  const shimmer = useSharedValue(0.45);

  useEffect(() => {
    shimmer.value = withRepeat(
      withSequence(
        withTiming(0.9, { duration: 700, easing: Easing.inOut(Easing.ease) }),
        withTiming(0.42, { duration: 700, easing: Easing.inOut(Easing.ease) }),
      ),
      -1,
      false,
    );
  }, [shimmer]);

  const pulseStyle = useAnimatedStyle(() => ({
    opacity: shimmer.value,
  }));

  const barBg = theme.mode === 'dark' ? 'rgba(255,255,255,0.08)' : 'rgba(15,23,42,0.07)';
  const bubbleBg = theme.mode === 'dark' ? 'rgba(255,255,255,0.05)' : 'rgba(15,23,42,0.04)';

  return (
    <Animated.View style={[styles.skeletonWrap, { paddingTop }, pulseStyle]}>
      <View style={styles.skelSpacer} />
      <View style={[styles.skelUser, { backgroundColor: bubbleBg, width: '52%' }]} />
      <View style={styles.skelAssistant}>
        <View style={[styles.skelLine, { backgroundColor: barBg, width: '88%' }]} />
        <View style={[styles.skelLine, { backgroundColor: barBg, width: '74%' }]} />
        <View style={[styles.skelLine, { backgroundColor: barBg, width: '58%' }]} />
      </View>
      <View style={[styles.skelUser, { backgroundColor: bubbleBg, width: '40%' }]} />
      <View style={styles.skelAssistant}>
        <View style={[styles.skelLine, { backgroundColor: barBg, width: '82%' }]} />
        <View style={[styles.skelLine, { backgroundColor: barBg, width: '46%' }]} />
      </View>
      <View style={styles.skelHintRow}>
        <BreathingDot color={theme.textMuted} delay={0} />
        <BreathingDot color={theme.textMuted} delay={150} />
        <BreathingDot color={theme.textMuted} delay={300} />
        <Text style={{ color: theme.textMuted, fontSize: 12, marginLeft: 4 }}>正在加载对话…</Text>
      </View>
    </Animated.View>
  );
});

const styles = StyleSheet.create({
  activityWrap: {
    alignSelf: 'flex-start',
    paddingHorizontal: 4,
    paddingTop: 2,
    paddingBottom: 14,
  },
  activityPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 16,
    paddingHorizontal: 12,
    paddingVertical: 7,
    maxWidth: '90%',
  },
  dotsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3.5,
  },
  dot: {
    width: 5.5,
    height: 5.5,
    borderRadius: 2.75,
  },
  timerText: {
    fontSize: 12,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
    marginLeft: 2,
  },
  skeletonWrap: {
    flex: 1,
    paddingHorizontal: 14,
    paddingBottom: 24,
    justifyContent: 'flex-end',
    gap: 16,
  },
  skelSpacer: {
    flex: 1,
  },
  skelUser: {
    alignSelf: 'flex-end',
    height: 38,
    borderRadius: 18,
    borderBottomRightRadius: 6,
  },
  skelAssistant: {
    alignSelf: 'flex-start',
    width: '86%',
    gap: 8,
  },
  skelLine: {
    height: 13,
    borderRadius: 6.5,
  },
  skelHintRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingTop: 6,
  },
});
