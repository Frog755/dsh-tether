// Native UI-thread ReasoningEffortSlider aligned with:
// - reverse-apk/report/17-effort-slider-reference-and-recording.md
// - reverse-apk/recon/effort-slider-worklets.txt (APK m2858/m2910 constants)
// - Microqian2th/dsh-codex-effort-slider (MIT) particle, sweep, parallax & color layers
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AccessibilityActionEvent,
  LayoutChangeEvent,
  Pressable,
  StyleSheet,
  Text,
  Vibration,
  View,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  cancelAnimation,
  Easing,
  interpolateColor,
  runOnJS,
  useAnimatedStyle,
  useFrameCallback,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import type { AppTheme } from '../theme.ts';

const TRACK_H = 28;
const TOUCH_H = 48;
const KNOB = 28;
const R = 14;
const STAR_COUNT = 22;
const FAR_STAR_COUNT = 8;
const ENERGY_START = 1 / 3;
const ENERGY_END = 2 / 3;
const DURATION_MEAN_MS = 1500;
const MAX_SPEED = 2;
const MIN_SPEED = 0.55;
const SPREAD = 0.08;
const REDUCED_MOTION_SLOWDOWN = 2.6;
const FLING_TAU = 0.12;
const SNAP_DURATION_MS = 180;
const SWEEP_PERIOD_MS = 2400;
const STAR_HALO_SIZE = 7;

const EFFORT_RANK: Record<string, number> = {
  off: 0,
  none: 0,
  minimal: 1,
  light: 2,
  low: 3,
  medium: 4,
  high: 5,
  on: 5,
  extra_high: 6,
  xhigh: 7,
  max: 8,
  ultra: 9,
};

const EFFORT_LABEL_ZH: Record<string, string> = {
  off: '关闭',
  none: '无',
  minimal: '极低',
  light: '轻量',
  low: '低',
  medium: '中',
  high: '高',
  on: '开启',
  extra_high: '很高',
  xhigh: '超高',
  max: '最高',
  ultra: '极限',
};

export function orderEffortsByStrength(efforts: string[]): string[] {
  return [...efforts].sort((a, b) => {
    const ra = EFFORT_RANK[a.toLowerCase()] ?? 50;
    const rb = EFFORT_RANK[b.toLowerCase()] ?? 50;
    if (ra !== rb) return ra - rb;
    return a.localeCompare(b);
  });
}

export function effortLabelZh(effort?: string): string {
  if (!effort) return '默认';
  return EFFORT_LABEL_ZH[effort.toLowerCase()] ?? effort;
}

function isOffEffort(effort?: string): boolean {
  if (!effort) return true;
  const flat = effort.trim().toLowerCase();
  return flat === 'off' || flat === 'none';
}

const clamp01 = (v: number) => {
  'worklet';
  return v > 0 ? (v > 1 ? 1 : v) : 0;
};

const energyOf = (p: number) => {
  'worklet';
  return clamp01((clamp01(p) - ENERGY_START) / (1 - ENERGY_START));
};

const speedOf = (p: number) => {
  'worklet';
  return Math.min(MAX_SPEED, Math.max(MIN_SPEED, 3 * clamp01(p) - 1));
};

const fillVioletMix = (p: number) => {
  'worklet';
  return clamp01((clamp01(p) - ENERGY_START) / (ENERGY_END - ENERGY_START));
};

const fillDeepMix = (p: number) => {
  'worklet';
  return clamp01((clamp01(p) - ENERGY_END) / (1 - ENERGY_END));
};

const starHash01 = (i: number, salt: number) => {
  const v = ((i + 1) * salt * 2654435761) % 4294967296;
  return ((v >>> 8) % 1000) / 1000;
};

interface StarParticle {
  topPx: number;
  phase: number;
  brightness: number;
  rate: number;
  jitter: number;
  threshold: number;
  glint: boolean;
  glintPeriodMs: number;
  glintOffset: number;
}

// 22 deterministic golden-ratio stars with height slots >= 3 apart (spec 17 §2.2 & DSH plugin).
const PARTICLES: StarParticle[] = (() => {
  const n = STAR_COUNT;
  const out = Array.from({ length: n }, (_, i) => ({
    yPct: 50,
    phase: ((i + 1) * 0.6180339887498949) % 1,
    brightness: 0.5 + 0.5 * starHash01(i, 61),
    rate: 1 / (DURATION_MEAN_MS * MAX_SPEED * (1 - SPREAD + 2 * SPREAD * starHash01(i, 29))),
    jitter: starHash01(i, 53) * 0.03,
    threshold: (i / n) * 0.82,
    glint: i % 3 === 0,
    glintPeriodMs: (1.7 + 1.4 * starHash01(i, 47)) * 1000,
    glintOffset: starHash01(i, 79),
  }));
  const byPhase = Array.from({ length: n }, (_, i) => i).sort((a, b) => out[a].phase - out[b].phase);
  let slots: number[] | null = null;
  for (let salt = 71; salt < 4000 && slots === null; salt++) {
    const cand = Array.from({ length: n }, (_, i) => i).sort(
      (a, b) => starHash01(a, salt) - starHash01(b, salt),
    );
    let ok = true;
    for (let k = 1; k < n; k++) {
      if (Math.abs(cand[k] - cand[k - 1]) < 3) {
        ok = false;
        break;
      }
    }
    if (ok) slots = cand;
  }
  if (!slots) slots = Array.from({ length: n }, (_, i) => (i * 5) % n);
  byPhase.forEach((starIdx, rank) => {
    out[starIdx].yPct = 8 + (slots![rank] / (n - 1)) * 84;
  });
  return out.map(item => ({
    topPx: (item.yPct / 100) * TRACK_H - STAR_HALO_SIZE / 2,
    phase: item.phase,
    brightness: item.brightness,
    rate: item.rate,
    jitter: item.jitter,
    threshold: item.threshold,
    glint: item.glint,
    glintPeriodMs: item.glintPeriodMs,
    glintOffset: item.glintOffset,
  }));
})();

interface FarStarParticle {
  topPx: number;
  phase: number;
  brightness: number;
  rate: number;
}

// 8 subtle far-field parallax stars (DSH plugin .ces-far-star) for depth.
const FAR_PARTICLES: FarStarParticle[] = Array.from({ length: FAR_STAR_COUNT }, (_, i) => {
  const yPct = 14 + (((i * 3 + 1) % FAR_STAR_COUNT) / (FAR_STAR_COUNT - 1)) * 72;
  const spread = 1 - SPREAD + 2 * SPREAD * starHash01(i + 40, 31);
  return {
    topPx: (yPct / 100) * TRACK_H - 1,
    phase: ((i + 1) * 0.6180339887498949 + 0.19) % 1,
    brightness: 0.45 + 0.45 * starHash01(i + 40, 67),
    rate: 1 / (DURATION_MEAN_MS * MAX_SPEED * spread),
  };
});

const FarStarDot = React.memo(function FarStarDot({
  index,
  farClock,
  position,
  widthSV,
}: {
  index: number;
  farClock: SharedValue<number>;
  position: SharedValue<number>;
  widthSV: SharedValue<number>;
}) {
  const p = FAR_PARTICLES[index];
  const animStyle = useAnimatedStyle(() => {
    const e = energyOf(position.value);
    if (e <= 0.01) {
      return { opacity: 0, transform: [{ translateX: -8 }] };
    }
    const cycle = (farClock.value * p.rate + p.phase) % 1;
    const fade = cycle < 0.06 ? cycle / 0.06 : cycle > 0.94 ? (1 - cycle) / 0.06 : 1;
    const laneW = Math.max(0, widthSV.value);
    const layerOpacity = 0.12 + 0.4 * e;
    return {
      opacity: fade * p.brightness * layerOpacity,
      transform: [{ translateX: laneW * (1 - cycle) - 1 }],
    };
  });

  return (
    <Animated.View
      pointerEvents="none"
      style={[styles.farStar, { top: p.topPx }, animStyle]}
    />
  );
});

const StarDot = React.memo(function StarDot({
  index,
  clock,
  position,
  widthSV,
  coreColor,
  haloColor,
}: {
  index: number;
  clock: SharedValue<number>;
  position: SharedValue<number>;
  widthSV: SharedValue<number>;
  coreColor: string;
  haloColor: string;
}) {
  const p = PARTICLES[index];
  const animStyle = useAnimatedStyle(() => {
    const e = energyOf(position.value);
    if (e <= 0.005) {
      return { opacity: 0, transform: [{ translateX: -12 }, { scale: 1 }] };
    }
    const vis = clamp01((e - p.threshold) / 0.18);
    if (vis <= 0.005) {
      return { opacity: 0, transform: [{ translateX: -12 }, { scale: 1 }] };
    }
    // Star layer stays bright independent of nebula opacity (0.6 + 0.4 * energy)
    const masterOpacity = 0.6 + 0.4 * e;
    const cycle = (clock.value * p.rate + p.phase + p.jitter) % 1;
    const fade = cycle < 0.06 ? cycle / 0.06 : cycle > 0.94 ? (1 - cycle) / 0.06 : 1;
    let pulse = 0;
    if (p.glint) {
      const gp = (clock.value / p.glintPeriodMs + p.glintOffset) % 1;
      if (gp > 0.68) {
        const u = 1 - Math.abs(gp - 0.84) / 0.16;
        if (u > 0) {
          pulse = u * u * (3 - 2 * u);
        }
      }
    }
    const laneW = Math.max(0, widthSV.value);
    const scale = p.brightness * (1 + 0.36 * pulse * e);
    const opacity = Math.min(1, fade * p.brightness * vis * masterOpacity * (1 + 0.25 * pulse * e));
    return {
      opacity,
      transform: [{ translateX: laneW * (1 - cycle) - STAR_HALO_SIZE / 2 }, { scale }],
    };
  });

  return (
    <Animated.View
      pointerEvents="none"
      style={[styles.starHalo, { top: p.topPx, backgroundColor: haloColor }, animStyle]}
    >
      <View style={[styles.starCore, { backgroundColor: coreColor }]} />
    </Animated.View>
  );
});

interface Props {
  visible: boolean;
  theme: AppTheme;
  efforts: string[];
  value: string | undefined;
  onChange: (next: string | undefined) => void;
}

export const ReasoningEffortSlider = React.memo(function ReasoningEffortSlider({
  visible,
  theme,
  efforts,
  value,
  onChange,
}: Props) {
  const ordered = useMemo(() => orderEffortsByStrength(efforts), [efforts]);
  const steps = useMemo<Array<string | undefined>>(() => [undefined, ...ordered], [ordered]);
  const count = steps.length;

  const selectedIndex = useMemo(() => {
    const idx = steps.findIndex(s => (s ?? '') === (value ?? ''));
    return idx >= 0 ? idx : 0;
  }, [steps, value]);

  const snappedPct = count > 1 ? selectedIndex / (count - 1) : 1;
  const reducedMotion = useReducedMotion();

  const [trackW, setTrackW] = useState(0);
  const [previewIdx, setPreviewIdx] = useState(selectedIndex);

  const position = useSharedValue(snappedPct);
  const clock = useSharedValue(0);
  const farClock = useSharedValue(0);
  const sweep = useSharedValue(0);
  const widthSV = useSharedValue(0);
  const knobScale = useSharedValue(1);
  const pressing = useSharedValue(0);
  const panActivated = useSharedValue(0);
  const startPct = useSharedValue(snappedPct);
  const lastVelX = useSharedValue(0);
  const lastIdxSV = useSharedValue(selectedIndex);
  const reducedMotionSV = useSharedValue(reducedMotion ? 1 : 0);

  useEffect(() => {
    reducedMotionSV.value = reducedMotion ? 1 : 0;
  }, [reducedMotion, reducedMotionSV]);

  // Sync external value -> position only when not actively dragging
  useEffect(() => {
    if (panActivated.value === 1) return;
    setPreviewIdx(selectedIndex);
    lastIdxSV.value = selectedIndex;
    position.value = withTiming(snappedPct, {
      duration: SNAP_DURATION_MS,
      easing: Easing.out(Easing.cubic),
    });
  }, [lastIdxSV, panActivated, position, selectedIndex, snappedPct]);

  // Native UI-thread 60/120Hz frame clock.
  // Memoized so previewIdx re-renders never unregister/re-register the native callback,
  // and explicitly toggled via setActive(visible) because Reanimated's `autostart`
  // only initializes once on mount (while ModelPickerModal stays mounted with visible=false).
  const onFrame = useCallback(
    (frame: { timeSincePreviousFrame: number | null }) => {
      'worklet';
      const rawDt = frame.timeSincePreviousFrame;
      const dt = rawDt != null && rawDt > 0 ? Math.min(48, rawDt) : 16;
      const p = position.value;
      const e = energyOf(p);
      if (e > 0.005) {
        const spd = speedOf(p);
        const slow = reducedMotionSV.value === 1 ? 1 / REDUCED_MOTION_SLOWDOWN : 1;
        const stepMs = dt * spd * slow;
        clock.value = (clock.value + stepMs) % 100000;

        const tFar = fillDeepMix(p);
        const farFactor = 0.32 + 0.28 * tFar * tFar * (3 - 2 * tFar);
        farClock.value = (farClock.value + stepMs * farFactor) % 100000;

        if (reducedMotionSV.value === 0) {
          sweep.value = (sweep.value + (dt * Math.max(0.75, spd)) / SWEEP_PERIOD_MS) % 1;
        }
      }
    },
    [clock, farClock, position, reducedMotionSV, sweep],
  );

  const frameCallback = useFrameCallback(onFrame, false);

  useEffect(() => {
    frameCallback.setActive(visible);
    return () => {
      frameCallback.setActive(false);
    };
  }, [frameCallback, visible]);

  const onTrackLayout = useCallback(
    (e: LayoutChangeEvent) => {
      const w = e.nativeEvent.layout.width;
      setTrackW(w);
      widthSV.value = w;
    },
    [widthSV],
  );

  const notifyPreview = useCallback((idx: number) => {
    setPreviewIdx(idx);
    Vibration.vibrate(8);
  }, []);

  const commitIndex = useCallback(
    (idx: number, animate = true) => {
      const nextIdx = Math.max(0, Math.min(count - 1, idx));
      setPreviewIdx(nextIdx);
      lastIdxSV.value = nextIdx;
      if (animate) {
        position.value = withTiming(count > 1 ? nextIdx / (count - 1) : 1, {
          duration: SNAP_DURATION_MS,
          easing: Easing.out(Easing.cubic),
        });
      }
      Vibration.vibrate(8);
      const next = steps[nextIdx];
      if ((next ?? '') !== (value ?? '')) {
        onChange(next);
      }
    },
    [count, lastIdxSV, onChange, position, steps, value],
  );

  const onAccessibilityAction = useCallback(
    (event: AccessibilityActionEvent) => {
      if (event.nativeEvent.actionName === 'increment') {
        commitIndex(previewIdx + 1, true);
      } else if (event.nativeEvent.actionName === 'decrement') {
        commitIndex(previewIdx - 1, true);
      }
    },
    [commitIndex, previewIdx],
  );

  // Native UI-thread Pan gesture with separate panActivated state so taps never double-commit.
  const pan = useMemo(
    () =>
      Gesture.Pan()
        .minDistance(5)
        .shouldCancelWhenOutside(false)
        .onBegin(() => {
          'worklet';
          pressing.value = 1;
          lastVelX.value = 0;
          knobScale.value = withSpring(0.92, { damping: 18, stiffness: 320 });
        })
        .onStart(e => {
          'worklet';
          panActivated.value = 1;
          cancelAnimation(position);
          const usable = Math.max(1, widthSV.value - KNOB);
          const pct = clamp01((e.x - R) / usable);
          startPct.value = pct;
          position.value = pct;
          const idx = count > 1 ? Math.round(pct * (count - 1)) : 0;
          if (idx !== lastIdxSV.value) {
            lastIdxSV.value = idx;
            runOnJS(notifyPreview)(idx);
          }
        })
        .onUpdate(e => {
          'worklet';
          const usable = Math.max(1, widthSV.value - KNOB);
          const rawPct = clamp01(startPct.value + e.translationX / usable);
          lastVelX.value = Number.isFinite(e.velocityX) ? e.velocityX : 0;
          // Subtle magnetic detent gravity well around each discrete notch
          let visualPct = rawPct;
          if (count > 1) {
            const step = 1 / (count - 1);
            const nearest = Math.round(rawPct * (count - 1)) * step;
            const delta = rawPct - nearest;
            const norm = Math.min(1, Math.abs(delta) / (step * 0.5));
            const weight = 0.65 + 0.35 * norm * norm;
            visualPct = clamp01(nearest + delta * weight);
          }
          position.value = visualPct;
          const idx = count > 1 ? Math.round(rawPct * (count - 1)) : 0;
          if (idx !== lastIdxSV.value) {
            lastIdxSV.value = idx;
            runOnJS(notifyPreview)(idx);
          }
        })
        .onFinalize(() => {
          'worklet';
          pressing.value = 0;
          knobScale.value = withSpring(1, { damping: 16, stiffness: 260 });
          if (panActivated.value === 1) {
            panActivated.value = 0;
            const usable = Math.max(1, widthSV.value - KNOB);
            const projected = clamp01(position.value + (lastVelX.value / usable) * FLING_TAU);
            const idx = count > 1 ? Math.round(projected * (count - 1)) : 0;
            const snapped = count > 1 ? idx / (count - 1) : 1;
            lastIdxSV.value = idx;
            position.value = withTiming(snapped, {
              duration: SNAP_DURATION_MS,
              easing: Easing.out(Easing.cubic),
            });
            runOnJS(commitIndex)(idx, false);
          }
        }),
    [
      commitIndex,
      count,
      knobScale,
      lastIdxSV,
      lastVelX,
      notifyPreview,
      panActivated,
      position,
      pressing,
      startPct,
      widthSV,
    ],
  );

  // Short tap chooses the nearest discrete detent cleanly.
  const tap = useMemo(
    () =>
      Gesture.Tap()
        .maxDistance(8)
        .onEnd((e, success) => {
          'worklet';
          if (!success) return;
          pressing.value = 0;
          knobScale.value = withSpring(1, { damping: 16, stiffness: 260 });
          const usable = Math.max(1, widthSV.value - KNOB);
          const pct = clamp01((e.x - R) / usable);
          const idx = count > 1 ? Math.round(pct * (count - 1)) : 0;
          const snapped = count > 1 ? idx / (count - 1) : 1;
          lastIdxSV.value = idx;
          position.value = withTiming(snapped, {
            duration: SNAP_DURATION_MS,
            easing: Easing.out(Easing.cubic),
          });
          runOnJS(commitIndex)(idx, false);
        }),
    [commitIndex, count, knobScale, lastIdxSV, position, pressing, widthSV],
  );

  const gesture = useMemo(() => Gesture.Race(tap, pan), [pan, tap]);

  const fillClipStyle = useAnimatedStyle(() => {
    const p = clamp01(position.value);
    if (p <= 0.005) {
      return { width: 0 };
    }
    const edge = R + Math.max(0, widthSV.value - KNOB) * p + 2;
    return { width: Math.min(widthSV.value, edge) };
  });

  const violetOverlayStyle = useAnimatedStyle(() => ({
    opacity: fillVioletMix(position.value),
  }));

  const deepOverlayStyle = useAnimatedStyle(() => ({
    opacity: fillDeepMix(position.value),
  }));

  const energyStyle = useAnimatedStyle(() => ({
    opacity: energyOf(position.value),
  }));

  const sweepStyle = useAnimatedStyle(() => {
    if (reducedMotionSV.value === 1) {
      return { opacity: 0, transform: [{ translateX: 0 }] };
    }
    const e = energyOf(position.value);
    const w = widthSV.value || 260;
    return {
      opacity: e > 0.08 ? Math.min(1, e * 0.95) : 0,
      transform: [{ translateX: w * (1 - 2 * sweep.value) }],
    };
  });

  const trackGlowStyle = useAnimatedStyle(() => {
    const e = energyOf(position.value);
    return {
      shadowColor: '#A855F7',
      shadowOpacity: e * 0.5,
      shadowRadius: e * 16,
    };
  });

  const glowRingStyle = useAnimatedStyle(() => {
    const e = energyOf(position.value);
    return {
      opacity: e * 0.45 + pressing.value * 0.16,
      transform: [{ scaleY: 1 + e * 0.14 + pressing.value * 0.06 }],
    };
  });

  const knobHaloStyle = useAnimatedStyle(() => {
    const e = energyOf(position.value);
    const x = Math.max(0, widthSV.value - KNOB) * clamp01(position.value);
    return {
      opacity: e * 0.38,
      transform: [{ translateX: x }, { scale: 1.08 + e * 0.28 }],
    };
  });

  const knobStyle = useAnimatedStyle(() => {
    const x = Math.max(0, widthSV.value - KNOB) * clamp01(position.value);
    const e = energyOf(position.value);
    return {
      transform: [{ translateX: x }, { scale: knobScale.value }],
      shadowColor: e > 0.05 ? '#A855F7' : '#000000',
      shadowOpacity: e > 0.05 ? 0.45 : 0.34,
      shadowRadius: e > 0.05 ? 4 + e * 12 : 5,
    };
  });

  const activeStep = steps[previewIdx];
  const stepIsOff = isOffEffort(activeStep);

  const valueTextStyle = useAnimatedStyle(() => {
    const p = clamp01(position.value);
    if (p < 0.04 || stepIsOff) {
      return { color: theme.textMuted };
    }
    return {
      color: interpolateColor(
        p,
        [0.04, ENERGY_START, 1],
        [theme.reasoningEffortLow, theme.reasoningEffortLow, theme.reasoningEffortTextMax],
      ),
    };
  }, [stepIsOff, theme.reasoningEffortLow, theme.reasoningEffortTextMax, theme.textMuted]);

  const cardBorderStyle = useAnimatedStyle(() => {
    const e = energyOf(position.value);
    return {
      borderColor: e > 0.05 ? `rgba(168,85,247,${(0.16 + 0.34 * e).toFixed(2)})` : theme.border,
    };
  }, [theme.border]);

  if (ordered.length === 0) {
    return (
      <View style={styles.emptyWrap}>
        <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>当前模型未提供推理等级</Text>
      </View>
    );
  }

  const starCoreColor = theme.mode === 'dark' ? '#F5F3FF' : '#FFFFFF';
  const starHaloColor =
    theme.mode === 'dark' ? 'rgba(216,180,254,0.38)' : 'rgba(255,255,255,0.42)';
  const valueLabel = activeStep ? `${effortLabelZh(activeStep)} · ${activeStep}` : '默认';

  return (
    <Animated.View
      style={[
        styles.card,
        {
          backgroundColor:
            theme.mode === 'dark' ? 'rgba(255,255,255,0.03)' : 'rgba(237,233,254,0.22)',
        },
        cardBorderStyle,
      ]}
    >
      <View style={styles.heading}>
        <Text style={[styles.title, { color: theme.text }]}>推理等级</Text>
        <Animated.Text style={[styles.value, valueTextStyle]}>{valueLabel}</Animated.Text>
      </View>

      <GestureDetector gesture={gesture}>
        <View
          style={styles.touchArea}
          onLayout={onTrackLayout}
          accessible
          accessibilityRole="adjustable"
          accessibilityLabel="推理等级"
          accessibilityValue={{ text: valueLabel }}
          accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
          onAccessibilityAction={onAccessibilityAction}
        >
          {/* Base Track */}
          <Animated.View
            pointerEvents="none"
            style={[
              styles.track,
              {
                backgroundColor:
                  theme.mode === 'dark' ? 'rgba(255,255,255,0.09)' : 'rgba(15,17,21,0.08)',
              },
              trackGlowStyle,
            ]}
          />
          <Animated.View
            pointerEvents="none"
            style={[
              styles.trackGlow,
              {
                borderColor: 'rgba(168,85,247,0.65)',
                backgroundColor: 'rgba(168,85,247,0.10)',
              },
              glowRingStyle,
            ]}
          />

          {/* Multi-layer Fill + Separated Energy Nebula + Sweep + Parallax & 22-Star Field */}
          {trackW > 0 ? (
            <Animated.View pointerEvents="none" style={[styles.fillClip, fillClipStyle]}>
              {/* Layer 1: Base Blue Fill (#4d93f8) */}
              <View
                style={[
                  styles.fillLayer,
                  { width: trackW, backgroundColor: theme.reasoningEffortLow },
                ]}
              />

              {/* Layer 2: Violet Mix (1/3 -> 2/3, blue -> violet) */}
              <Animated.View style={[styles.fillLayer, { width: trackW }, violetOverlayStyle]}>
                <Svg width={trackW} height={TRACK_H}>
                  <Defs>
                    <LinearGradient id="reEffortViolet" x1="0" y1="0" x2="1" y2="0">
                      <Stop offset="0%" stopColor={theme.reasoningEffortLow} />
                      <Stop offset="100%" stopColor={theme.reasoningEffortHigh} />
                    </LinearGradient>
                  </Defs>
                  <Rect x="0" y="0" width={trackW} height={TRACK_H} rx={R} fill="url(#reEffortViolet)" />
                </Svg>
              </Animated.View>

              {/* Layer 3: Deep Mix (2/3 -> 1, deep purple -> violet) */}
              <Animated.View style={[styles.fillLayer, { width: trackW }, deepOverlayStyle]}>
                <Svg width={trackW} height={TRACK_H}>
                  <Defs>
                    <LinearGradient id="reEffortDeep" x1="0" y1="0" x2="1" y2="0">
                      <Stop offset="0%" stopColor={theme.reasoningEffortMax} />
                      <Stop offset="100%" stopColor={theme.reasoningEffortHigh} />
                    </LinearGradient>
                  </Defs>
                  <Rect x="0" y="0" width={trackW} height={TRACK_H} rx={R} fill="url(#reEffortDeep)" />
                </Svg>
              </Animated.View>

              {/* Layer 4: Energy Nebula (#3b1178 -> #6d28d9 -> #9333ea -> #c084fc) */}
              <Animated.View style={[styles.fillLayer, { width: trackW }, energyStyle]}>
                <Svg width={trackW} height={TRACK_H}>
                  <Defs>
                    <LinearGradient id="reEffortEnergy" x1="0" y1="0" x2="1" y2="0">
                      <Stop offset="0%" stopColor="#3B1178" />
                      <Stop offset="30%" stopColor="#6D28D9" />
                      <Stop offset="62%" stopColor="#9333EA" />
                      <Stop offset="100%" stopColor="#C084FC" />
                    </LinearGradient>
                  </Defs>
                  <Rect x="0" y="0" width={trackW} height={TRACK_H} rx={R} fill="url(#reEffortEnergy)" />
                </Svg>
              </Animated.View>

              {/* Layer 5: Diagonal White Shimmer Sweep (100deg, 2.4s right-to-left) */}
              <Animated.View style={[styles.sweep, { width: trackW }, sweepStyle]}>
                <Svg width={trackW} height={TRACK_H}>
                  <Defs>
                    <LinearGradient id="reEffortSweep" x1="0" y1="0.18" x2="1" y2="0">
                      <Stop offset="18%" stopColor="#FFFFFF" stopOpacity={0} />
                      <Stop offset="50%" stopColor="#FFFFFF" stopOpacity={0.3} />
                      <Stop offset="82%" stopColor="#FFFFFF" stopOpacity={0} />
                    </LinearGradient>
                  </Defs>
                  <Rect x="0" y="0" width={trackW} height={TRACK_H} fill="url(#reEffortSweep)" />
                </Svg>
              </Animated.View>

              {/* Layer 6: Far-field Parallax Stars */}
              <View style={[styles.fillLayer, { width: trackW }]}>
                {FAR_PARTICLES.map((_, idx) => (
                  <FarStarDot
                    key={idx}
                    index={idx}
                    farClock={farClock}
                    position={position}
                    widthSV={widthSV}
                  />
                ))}
              </View>

              {/* Layer 7: Independent 22-Star Field (0.6 + 0.4 * energy, UI-thread driven) */}
              <View style={[styles.fillLayer, { width: trackW }]}>
                {PARTICLES.map((_, idx) => (
                  <StarDot
                    key={idx}
                    index={idx}
                    clock={clock}
                    position={position}
                    widthSV={widthSV}
                    coreColor={starCoreColor}
                    haloColor={starHaloColor}
                  />
                ))}
              </View>
            </Animated.View>
          ) : null}

          {/* Discrete Step Ticks */}
          {trackW > 0 && count > 1
            ? steps.map((_, idx) => {
                const p = idx / (count - 1);
                const tx = R + Math.max(0, trackW - KNOB) * p;
                const passed = idx <= previewIdx && previewIdx > 0;
                return (
                  <View
                    key={idx}
                    pointerEvents="none"
                    style={[
                      styles.tick,
                      {
                        left: tx,
                        backgroundColor: passed
                          ? 'rgba(255,255,255,0.52)'
                          : theme.mode === 'dark'
                            ? 'rgba(255,255,255,0.24)'
                            : 'rgba(17,17,17,0.22)',
                      },
                    ]}
                  />
                );
              })
            : null}

          {/* Weighted 28dp White Knob + Purple Halo */}
          <Animated.View
            pointerEvents="none"
            style={[styles.knobHalo, { backgroundColor: '#A855F7' }, knobHaloStyle]}
          />
          <Animated.View pointerEvents="none" style={[styles.knob, knobStyle]}>
            <View style={styles.knobGrip} />
          </Animated.View>
        </View>
      </GestureDetector>

      {/* Step Labels */}
      <View style={styles.labelsRow}>
        {steps.map((eff, idx) => {
          const isCurrent = idx === previewIdx;
          return (
            <Pressable
              key={`lbl:${eff ?? '__default__'}`}
              accessibilityRole="button"
              accessibilityState={{ selected: isCurrent }}
              onPress={() => commitIndex(idx)}
              style={({ pressed }) => [styles.stepLabelHit, pressed && styles.stepLabelPressed]}
            >
              <Text
                style={[
                  styles.stepLabel,
                  {
                    color: isCurrent
                      ? previewIdx === 0 || isOffEffort(eff)
                        ? theme.text
                        : theme.reasoningEffortTextMax
                      : theme.textMuted,
                    fontWeight: isCurrent ? '700' : '500',
                  },
                ]}
                numberOfLines={1}
              >
                {eff ? effortLabelZh(eff) : '默认'}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </Animated.View>
  );
});

const styles = StyleSheet.create({
  emptyWrap: {
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  card: {
    marginHorizontal: 14,
    marginTop: 10,
    borderWidth: 1,
    borderRadius: 16,
    paddingHorizontal: 12,
    paddingTop: 12,
    paddingBottom: 10,
  },
  heading: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    marginBottom: 2,
  },
  title: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '600',
  },
  value: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '600',
  },
  touchArea: {
    height: TOUCH_H,
    justifyContent: 'center',
    overflow: 'visible',
  },
  track: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: (TOUCH_H - TRACK_H) / 2,
    height: TRACK_H,
    borderRadius: R,
    shadowOffset: { width: 0, height: 0 },
  },
  trackGlow: {
    position: 'absolute',
    left: -1,
    right: -1,
    top: (TOUCH_H - TRACK_H) / 2 - 1,
    height: TRACK_H + 2,
    borderRadius: R + 1,
    borderWidth: 1.5,
  },
  fillClip: {
    position: 'absolute',
    left: 0,
    top: (TOUCH_H - TRACK_H) / 2,
    height: TRACK_H,
    borderTopLeftRadius: R,
    borderBottomLeftRadius: R,
    overflow: 'hidden',
  },
  fillLayer: {
    position: 'absolute',
    left: 0,
    top: 0,
    height: TRACK_H,
  },
  sweep: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
  },
  farStar: {
    position: 'absolute',
    left: 0,
    width: 2,
    height: 2,
    borderRadius: 1,
    backgroundColor: '#DED9FF',
  },
  starHalo: {
    position: 'absolute',
    left: 0,
    width: STAR_HALO_SIZE,
    height: STAR_HALO_SIZE,
    borderRadius: STAR_HALO_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  starCore: {
    width: 3,
    height: 3,
    borderRadius: 1.5,
  },
  tick: {
    position: 'absolute',
    top: '50%',
    marginLeft: -1.5,
    marginTop: -1.5,
    width: 3,
    height: 3,
    borderRadius: 1.5,
  },
  knob: {
    position: 'absolute',
    left: 0,
    top: (TOUCH_H - KNOB) / 2,
    width: KNOB,
    height: KNOB,
    borderRadius: R,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    shadowOffset: { width: 0, height: 1 },
    elevation: 4,
  },
  knobHalo: {
    position: 'absolute',
    left: 0,
    top: (TOUCH_H - KNOB) / 2,
    width: KNOB,
    height: KNOB,
    borderRadius: R,
  },
  knobGrip: {
    width: 2,
    height: 10,
    borderRadius: 1,
    backgroundColor: 'rgba(17,17,17,0.16)',
  },
  labelsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 2,
  },
  stepLabelHit: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 5,
    minWidth: 0,
  },
  stepLabelPressed: {
    opacity: 0.58,
  },
  stepLabel: {
    textAlign: 'center',
    fontSize: 11.5,
  },
});
