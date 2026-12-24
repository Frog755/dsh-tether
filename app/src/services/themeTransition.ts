import { AccessibilityInfo, NativeModules, Platform } from 'react-native';
import type { ThemeMode } from '../core/types.ts';

export interface ThemeToggleOrigin {
  x: number;
  y: number;
}

interface NativeThemeRevealModule {
  captureOverlay: () => Promise<boolean>;
  startReveal: (
    cxDp: number,
    cyDp: number,
    durationMs: number,
    nextIsDark: boolean,
  ) => Promise<boolean>;
  cancelReveal?: () => void;
}

const DEFAULT_REVEAL_DURATION_MS = 420;

let transitionInFlight = false;

function nextAnimationFrame(): Promise<void> {
  return new Promise(resolve => {
    requestAnimationFrame(() => resolve());
  });
}

/**
 * Runs a native Android snapshot-based circular reveal when switching dark/light theme:
 * 1. Respects system Reduce Motion accessibility setting (falls back to instant switch).
 * 2. Captures a frozen PixelCopy snapshot overlay over the DecorView before changing React state.
 * 3. Commits the new theme state and waits two frames so Fabric paints the new theme underneath.
 * 4. Animates an inverted circular mask (PorterDuff DST_OUT) from the trigger button center to the farthest corner.
 */
export async function runThemeTransition(
  nextMode: ThemeMode,
  applyTheme: () => void,
  origin?: ThemeToggleOrigin,
  onComplete?: () => void,
): Promise<void> {
  if (transitionInFlight) return;

  const nativeReveal =
    Platform.OS === 'android'
      ? (NativeModules.ThemeReveal as NativeThemeRevealModule | undefined)
      : undefined;

  if (!nativeReveal || typeof nativeReveal.captureOverlay !== 'function') {
    applyTheme();
    onComplete?.();
    return;
  }

  let reduceMotion = false;
  try {
    reduceMotion = await AccessibilityInfo.isReduceMotionEnabled();
  } catch {
    reduceMotion = false;
  }

  if (reduceMotion) {
    applyTheme();
    onComplete?.();
    return;
  }

  transitionInFlight = true;
  let captured = false;
  try {
    captured = await nativeReveal.captureOverlay();
    applyTheme();
    if (!captured) {
      return;
    }
    // Wait two frames so React + Fabric finish committing and painting the new theme underneath the overlay.
    await nextAnimationFrame();
    await nextAnimationFrame();

    const cx = origin && Number.isFinite(origin.x) ? origin.x : -1;
    const cy = origin && Number.isFinite(origin.y) ? origin.y : -1;
    await nativeReveal.startReveal(cx, cy, DEFAULT_REVEAL_DURATION_MS, nextMode === 'dark');
  } catch {
    if (!captured) {
      applyTheme();
    } else {
      nativeReveal.cancelReveal?.();
    }
  } finally {
    transitionInFlight = false;
    onComplete?.();
  }
}
