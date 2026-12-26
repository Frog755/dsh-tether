import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Animated, {
  cancelAnimation,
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
import { useMotionLifecycle } from '../utils/useMotionLifecycle.ts';
import { DshIcon } from './DshIcon.tsx';

interface ActivityProps {
  visible: boolean;
  phase: 'sending' | 'thinking' | 'tool';
  label: string;
  startedAt: number;
  theme: AppTheme;
}

const SKELETON_SHOW_DELAY_MS = 180;

function BreathingDot({
  color,
  delay,
  active,
  reduceMotion,
}: {
  color: string;
  delay: number;
  active: boolean;
  reduceMotion: boolean;
}) {
  const pulse = useSharedValue(0.6);

  useEffect(() => {
    if (!active || reduceMotion) {
      cancelAnimation(pulse);
      pulse.value = 0.65;
      return () => {
        cancelAnimation(pulse);
      };
    }

    pulse.value = 0.32;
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

    return () => {
      cancelAnimation(pulse);
    };
  }, [active, delay, pulse, reduceMotion]);

  const animStyle = useAnimatedStyle(() => ({
    opacity: pulse.value,
    transform: [{ scale: interpolate(pulse.value, [0.28, 1], [0.8, 1.12]) }],
  }));

  return <Animated.View style={[styles.dot, { backgroundColor: color }, animStyle]} />;
}

/**
 * Calm activity indicator displayed while sending, thinking, or running tools.
 * Stops repeating animations and timers when hidden, backgrounded, or under Reduce Motion.
 */
export const ChatActivityRow = React.memo(function ChatActivityRow({
  visible,
  phase,
  label,
  startedAt,
  theme,
}: ActivityProps) {
  const [elapsedSec, setElapsedSec] = useState(0);
  const { appActive, reduceMotion } = useMotionLifecycle();
  const appear = useSharedValue(visible ? 1 : 0);

  useEffect(() => {
    if (reduceMotion) {
      cancelAnimation(appear);
      appear.value = visible ? 1 : 0;
    } else {
      appear.value = withTiming(visible ? 1 : 0, {
        duration: visible ? 160 : 120,
        easing: Easing.out(Easing.cubic),
      });
    }
    return () => {
      cancelAnimation(appear);
    };
  }, [appear, reduceMotion, visible]);

  useEffect(() => {
    if (!visible) {
      setElapsedSec(0);
      return;
    }
    const update = () => setElapsedSec(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
    update();
    if (!appActive) return;
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [appActive, startedAt, visible]);

  const containerStyle = useAnimatedStyle(() => ({
    opacity: appear.value,
    transform: [{ translateY: reduceMotion ? 0 : interpolate(appear.value, [0, 1], [6, 0]) }],
  }));

  if (!visible) return null;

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
  const shouldAnimateDots = visible && appActive && !reduceMotion;

  return (
    <Animated.View
      accessible
      accessibilityRole="progressbar"
      accessibilityState={{ busy: true }}
      accessibilityLiveRegion="none"
      accessibilityLabel={`${displayLabel}${elapsedSec >= 1 ? `，已用时 ${elapsedSec} 秒` : ''}`}
      style={[styles.activityWrap, containerStyle]}
    >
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
          <DshIcon name="Terminal" size={14} color={theme.accent} />
        ) : (
          <View style={styles.dotsRow}>
            <BreathingDot color={dotColor} delay={0} active={shouldAnimateDots} reduceMotion={reduceMotion} />
            <BreathingDot color={dotColor} delay={150} active={shouldAnimateDots} reduceMotion={reduceMotion} />
            <BreathingDot color={dotColor} delay={300} active={shouldAnimateDots} reduceMotion={reduceMotion} />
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
 * Delayed alternating chat-bubble skeleton shown when opening an uncached session.
 * Waits 180ms before rendering to prevent flash on fast loads, and cancels shimmer animations cleanly.
 */
export const ChatSkeleton = React.memo(function ChatSkeleton({
  theme,
  paddingTop,
}: {
  theme: AppTheme;
  paddingTop: number;
}) {
  const [ready, setReady] = useState(false);
  const { appActive, reduceMotion } = useMotionLifecycle();
  const shimmer = useSharedValue(0.65);

  useEffect(() => {
    const timer = setTimeout(() => setReady(true), SKELETON_SHOW_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!ready || !appActive || reduceMotion) {
      cancelAnimation(shimmer);
      shimmer.value = 0.68;
      return () => {
        cancelAnimation(shimmer);
      };
    }

    shimmer.value = 0.45;
    shimmer.value = withRepeat(
      withSequence(
        withTiming(0.88, { duration: 700, easing: Easing.inOut(Easing.ease) }),
        withTiming(0.42, { duration: 700, easing: Easing.inOut(Easing.ease) }),
      ),
      -1,
      false,
    );

    return () => {
      cancelAnimation(shimmer);
    };
  }, [appActive, ready, reduceMotion, shimmer]);

  const pulseStyle = useAnimatedStyle(() => ({
    opacity: shimmer.value,
  }));

  if (!ready) {
    return <View style={[styles.skeletonWrap, { paddingTop }]} />;
  }

  const barBg = theme.mode === 'dark' ? 'rgba(255,255,255,0.08)' : 'rgba(15,23,42,0.07)';
  const bubbleBg = theme.mode === 'dark' ? 'rgba(255,255,255,0.05)' : 'rgba(15,23,42,0.04)';
  const shouldAnimateDots = ready && appActive && !reduceMotion;

  return (
    <Animated.View
      accessible
      accessibilityRole="progressbar"
      accessibilityState={{ busy: true }}
      accessibilityLabel="正在加载对话"
      style={[styles.skeletonWrap, { paddingTop }, pulseStyle]}
    >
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
        <BreathingDot color={theme.textMuted} delay={0} active={shouldAnimateDots} reduceMotion={reduceMotion} />
        <BreathingDot color={theme.textMuted} delay={150} active={shouldAnimateDots} reduceMotion={reduceMotion} />
        <BreathingDot color={theme.textMuted} delay={300} active={shouldAnimateDots} reduceMotion={reduceMotion} />
        <Text style={{ color: theme.textMuted, fontSize: 12, marginLeft: 4 }}>正在加载对话…</Text>
      </View>
    </Animated.View>
  );
});

const styles = StyleSheet.create({
  activityWrap: {
    alignSelf: 'flex-start',
    paddingVertical: 4,
    paddingBottom: 14,
  },
  activityPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 40,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
    maxWidth: '92%',
  },
  dotsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  timerText: {
    fontSize: 12,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
    marginLeft: 2,
  },
  skeletonWrap: {
    flex: 1,
    paddingHorizontal: 16,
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
    borderBottomRightRadius: 8,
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
