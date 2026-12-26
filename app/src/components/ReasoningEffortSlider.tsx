import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AppState, Pressable, StyleSheet, Text, Vibration, View, useWindowDimensions } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  cancelAnimation, Easing, runOnJS, useAnimatedStyle, useDerivedValue,
  useAnimatedReaction, useFrameCallback, useReducedMotion, useSharedValue, withTiming, type SharedValue,
} from 'react-native-reanimated';
import Svg, { Circle, Defs, G, LinearGradient, Path, Rect, Stop } from 'react-native-svg';
import {
  dragOrigin, effortIntensity, effortSteps, formatEffortLabel, nearestStep, starlightDelta, trackPosition,
} from '../core/reasoningEffort.ts';
import { UI, type AppTheme } from '../theme.ts';

const RADIUS = 14;
const TRACK = 20;
const INSET = TRACK / 2;
const TILE = 180;

// Repeat two pre-rendered strips. Only their transforms change while idle.
const Stars = React.memo(function Stars({ width }: { width: number }) {
  const count = Math.ceil(width / TILE) + 1;
  return (
    <Svg width={TILE * count} height={TRACK}>
      {Array.from({ length: count }, (_, tile) => (
        <G key={tile} x={tile * TILE}>
          {[6, 17, 29, 41, 55, 62, 78, 97, 112, 125, 131, 149, 161, 175].map((x, i) => (
            <G key={x} x={x} y={3 + (i * 9 + x) % 15}>
              {i % 3 === 0 && <Circle r={2.3} fill="#EEE9FF" opacity={0.2} />}
              <Circle r={i % 3 ? 0.75 : 1.12} fill="#FFF" opacity={i % 2 ? 0.65 : 1} />
            </G>
          ))}
          <Path d="M87 3 Q87.6 6.5 91 7 Q87.6 7.5 87 11 Q86.4 7.5 83 7 Q86.4 6.5 87 3" fill="#FFF" />
        </G>
      ))}
    </Svg>
  );
});

const Bloom = React.memo(function Bloom({ width }: { width: number }) {
  const period = TILE * 2;
  const count = Math.ceil(width / period) + 1;
  return (
    <Svg width={period * count} height={TRACK}>
      <Defs>
        <LinearGradient id="bloom" x1="0%" y1="0%" x2="100%" y2="0%">
          <Stop offset="0%" stopColor="#94ACFF" stopOpacity={0} />
          <Stop offset="22%" stopColor="#839DFF" stopOpacity={0.47} />
          <Stop offset="39%" stopColor="#BC97FF" stopOpacity={0.94} />
          <Stop offset="61%" stopColor="#A277FF" stopOpacity={0.24} />
          <Stop offset="82%" stopColor="#C498FF" stopOpacity={0.55} />
          <Stop offset="100%" stopColor="#94ACFF" stopOpacity={0} />
        </LinearGradient>
      </Defs>
      {Array.from({ length: count }, (_, i) => (
        <Rect key={i} x={i * period} width={period} height={TRACK} fill="url(#bloom)" />
      ))}
    </Svg>
  );
});

function Starlight({ width, reduced, intensity }: {
  width: number; reduced: boolean; intensity: SharedValue<number>;
}) {
  const distance = useSharedValue(0);
  const [moving, setMoving] = useState(false);
  // Only wake/sleep crosses the JS boundary, even when dragging from Off.
  useAnimatedReaction(() => !reduced && intensity.value > 0, (active, previous) => {
    if (active !== previous) runOnJS(setMoving)(active);
  });
  const clock = useFrameCallback(useCallback(({ timeSincePreviousFrame: dt }: { timeSincePreviousFrame: number | null }) => {
    'worklet';
    if (dt) distance.value = (distance.value + starlightDelta(intensity.value, dt)) % (4 * TILE);
  }, [distance, intensity]), false);
  useEffect(() => {
    if (!moving) return;
    clock.setActive(AppState.currentState === 'active');
    const subscription = AppState.addEventListener('change', state => clock.setActive(state === 'active'));
    return () => { subscription.remove(); clock.setActive(false); };
  }, [moving, clock]);
  const drift = useAnimatedStyle(() => ({
    opacity: Math.min(1, 1.25 * intensity.value),
    transform: [{ translateX: -(distance.value % TILE) }],
  }));
  const light = useAnimatedStyle(() => ({
    opacity: intensity.value * 0.78,
    transform: [{ translateX: distance.value / 2 - 2 * TILE }],
  }));
  return (
    <>
      <Animated.View renderToHardwareTextureAndroid={moving} style={[styles.layer, light]}>
        <Bloom width={width} />
      </Animated.View>
      <Animated.View renderToHardwareTextureAndroid={moving} style={[styles.layer, drift]}>
        <Stars width={width} />
      </Animated.View>
    </>
  );
}
const SNAP = { duration: 125, easing: Easing.out(Easing.cubic) };

interface Props {
  visible: boolean;
  theme: AppTheme;
  efforts: string[];
  value?: string;
  onChange: (next: string | undefined) => void;
}

// Only the discrete index drives the labels. No JS/React updates during a drag.
function Preview({ index, active, label, color }: {
  index: number;
  active: SharedValue<number>;
  label: string;
  color: string;
}) {
  const style = useAnimatedStyle(() => ({ opacity: active.value === index ? 1 : 0 }));
  return (
    <Animated.Text numberOfLines={1} adjustsFontSizeToFit
      style={[styles.preview, { color }, style]}>{label}</Animated.Text>
  );
}

export const ReasoningEffortSlider = React.memo(function ReasoningEffortSlider({
  visible, theme, efforts, value, onChange,
}: Props) {
  const steps = useMemo(() => effortSteps(efforts), [efforts]);
  const last = steps.length - 1;
  const selected = Math.max(0, steps.indexOf(value));
  const target = selected / Math.max(1, last);
  const { fontScale } = useWindowDimensions();
  const [width, setWidth] = useState(0);
  const travel = Math.max(1, width - RADIUS * 2);
  const reduced = useReducedMotion();
  const position = useSharedValue(target);
  const start = useSharedValue(0);
  const dragging = useSharedValue(false);
  const preview = useDerivedValue(() => nearestStep(position.value, last));

  useEffect(() => {
    if (!visible || !dragging.value) {
      position.value = !visible || reduced ? target : withTiming(target, SNAP);
    }
  }, [visible, target, reduced, position, dragging]);

  const commit = useCallback((index: number) => {
    if (!visible || index === selected) return;
    Vibration.vibrate(8);
    onChange(steps[index]);
  }, [onChange, selected, steps, visible]);

  const gesture = useMemo(() => {
    const settle = (index: number) => {
      'worklet';
      const next = index / Math.max(1, last);
      position.value = reduced ? next : withTiming(next, SNAP);
      if (index !== selected) runOnJS(commit)(index);
    };
    const pan = Gesture.Pan()
      .enabled(visible && width > 2 * RADIUS)
      .maxPointers(1)
      .activeOffsetX([-4, 4])
      .failOffsetY([-10, 10])
      .shouldCancelWhenOutside(false)
      .onStart(e => {
        'worklet';
        cancelAnimation(position);
        dragging.value = true;
        start.value = dragOrigin(e.x - RADIUS - e.translationX, position.value, travel);
        position.value = trackPosition(start.value + e.translationX, travel);
      })
      .onUpdate(e => {
        'worklet';
        position.value = trackPosition(start.value + e.translationX, travel);
      })
      .onEnd((e, success) => {
        'worklet';
        if (success) settle(nearestStep(trackPosition(start.value + e.translationX, travel), last));
      })
      .onFinalize((_, success) => {
        'worklet';
        if (!success && dragging.value) position.value = reduced ? target : withTiming(target, SNAP);
        dragging.value = false;
      });
    const tap = Gesture.Tap()
      .enabled(visible && width > 2 * RADIUS)
      .maxDistance(9)
      .onEnd((e, success) => {
        'worklet';
        if (success) settle(nearestStep(trackPosition(e.x - RADIUS, travel), last));
      });
    return Gesture.Race(pan, tap);
  }, [visible, width, selected, target, commit, dragging, last, position, reduced, start, travel]);

  const inactive = steps.filter(step => step && /^(off|none)$/i.test(step)).length;
  const intensity = useDerivedValue(() => effortIntensity(position.value, last, inactive));
  const depth = useAnimatedStyle(() => ({ opacity: intensity.value }));
  const tint = useAnimatedStyle(() => ({ opacity: Math.min(1, intensity.value * 5) }));
  const halo = useAnimatedStyle(() => ({
    opacity: reduced ? 0 : dragging.value ? 0.21 : intensity.value * 0.09,
    transform: [{ translateX: position.value * travel }, { scale: dragging.value ? 1.8 : 1.55 }],
  }));
  const cover = useAnimatedStyle(() => ({
    transform: [{ translateX: position.value * travel }],
  }));
  const thumb = useAnimatedStyle(() => ({
    transform: [{ translateX: position.value * travel }, { scale: dragging.value && !reduced ? 1.12 : 1 }],
  }));

  if (!last) return null;
  const labels = steps.map(step => formatEffortLabel(step) || 'Default');
  const compact = width < steps.length * Math.max(48, fontScale * 53);
  return (
    <View style={[styles.section, { borderBottomColor: theme.divider }]}>
      <View style={styles.heading}>
        <Text style={[styles.title, { color: theme.text }]}>Reasoning Effort</Text>
        <View style={styles.values} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {labels.map((label, index) => (
            <Preview key={index} label={label} index={index} active={preview}
              color={index <= inactive ? theme.textSecondary : index === last ? theme.reasoningEffortTextMax
                : theme.mode === 'dark' ? '#86B6FF' : '#265CC0'} />
          ))}
        </View>
      </View>
      <GestureDetector gesture={gesture}>
        <View style={styles.touch} onLayout={e => setWidth(e.nativeEvent.layout.width)}
          accessible accessibilityRole="adjustable" accessibilityLabel="Reasoning Effort"
          accessibilityValue={{ min: 0, max: last, now: selected, text: labels[selected] }}
          accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
          onAccessibilityAction={({ nativeEvent: { actionName } }) => {
            if (actionName === 'increment') commit(Math.min(last, selected + 1));
            if (actionName === 'decrement') commit(Math.max(0, selected - 1));
          }}>
          <View pointerEvents="none" style={[styles.track, { backgroundColor: theme.border }]}>
            <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: theme.reasoningEffortLow }, tint]} />
            <Animated.View style={[StyleSheet.absoluteFill, depth]}>
              <Svg width="100%" height={TRACK}>
                <Defs>
                  <LinearGradient id="effort" x1="0%" x2="100%" y1="0%" y2="0%">
                    <Stop offset="0%" stopColor="#2841CC" />
                    <Stop offset="50%" stopColor="#6338DA" />
                    <Stop offset="100%" stopColor={theme.reasoningEffortMax} />
                  </LinearGradient>
                </Defs>
                <Rect width="100%" height={TRACK} fill="url(#effort)" />
              </Svg>
            </Animated.View>
            {visible && width > 0 && (
              <Starlight reduced={reduced} width={travel + TRACK} intensity={intensity} />
            )}
            <Animated.View style={[StyleSheet.absoluteFill, { left: INSET, backgroundColor: theme.border }, cover]} />
            {steps.map((_, index) => (
              <View key={index} style={[styles.tick, { left: INSET + travel * index / last,
                backgroundColor: theme.mode === 'dark' ? '#FFFFFF80' : '#14245152' }]} />
            ))}
          </View>
          <Animated.View pointerEvents="none"
            style={[styles.thumb, { backgroundColor: theme.reasoningEffortHigh }, halo]} />
          <Animated.View pointerEvents="none"
            style={[styles.thumb, styles.knob, { borderColor: '#00000018' }, thumb]} />
        </View>
      </GestureDetector>
      <View style={styles.labels}>
        {labels.map((label, index) => {
          if (compact && index !== 0 && index !== last) return null;
          return (
            <Pressable key={index} accessibilityRole="button" accessibilityLabel={'Reasoning Effort ' + label}
              accessibilityState={{ selected: index === selected }} onPress={() => commit(index)}
              style={({ pressed }) => [styles.labelHit, compact && styles.edgeHit, pressed && { opacity: 0.6 }]}>
              <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.label, {
                textAlign: index === 0 ? 'left' : index === last ? 'right' : 'center',
                color: index === selected ? theme.text : theme.textMuted,
              }]}>{label}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  section: { paddingHorizontal: UI.pagePadding, paddingTop: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  heading: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  title: { ...UI.typography.secondary, fontWeight: '600', flexShrink: 1 },
  values: { flex: 1, minHeight: 24 },
  preview: { ...UI.typography.secondary, fontWeight: '700', position: 'absolute', right: 0, left: 0, textAlign: 'right' },
  touch: { height: UI.hit, justifyContent: 'center' },
  layer: { position: 'absolute', top: 0, left: 0 },
  track: { height: TRACK, marginHorizontal: RADIUS - INSET, borderRadius: TRACK / 2, overflow: 'hidden' },
  tick: { position: 'absolute', top: (TRACK - 4) / 2, marginLeft: -2, width: 4, height: 4, borderRadius: 2 },
  thumb: { position: 'absolute', left: 0, top: UI.hit / 2 - RADIUS, width: RADIUS * 2, height: RADIUS * 2,
    borderRadius: RADIUS },
  knob: { backgroundColor: '#FFFFFF', borderWidth: 1, elevation: 4 },
  labels: { flexDirection: 'row', justifyContent: 'space-between' },
  edgeHit: { flex: 0, width: '32%' },
  labelHit: { flex: 1, minHeight: 48, paddingTop: 4 },
  label: { ...UI.typography.meta, fontWeight: '500' },
});
