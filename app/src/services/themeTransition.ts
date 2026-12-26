import { AppState, AccessibilityInfo, NativeModules, Platform } from 'react-native';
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

const DEFAULT_REVEAL_DURATION_MS = 300;

let transitionInFlight = false;
let pending: (() => Promise<void>) | undefined;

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
  if (transitionInFlight) {
    pending = () => runThemeTransition(nextMode, applyTheme, origin, onComplete);
    return;
  }
  transitionInFlight = true;
  const reveal = Platform.OS === 'android' ? NativeModules.ThemeReveal as NativeThemeRevealModule | undefined : undefined;
  let applied = false;
  let cancelled = false;
  const sub = AppState.addEventListener('change', state => {
    if (state !== 'active') {
      cancelled = true;
      reveal?.cancelReveal?.();
    }
  });
  try {
    const animate = reveal?.captureOverlay && !(await AccessibilityInfo.isReduceMotionEnabled()) && !cancelled;
    const captured = animate && await reveal.captureOverlay();
    applied = true;
    applyTheme();
    if (!captured || !reveal || cancelled) return;
    await nextAnimationFrame();
    await nextAnimationFrame();
    if (!cancelled) {
      await reveal.startReveal(origin?.x ?? -1, origin?.y ?? -1, DEFAULT_REVEAL_DURATION_MS, nextMode === 'dark');
    }
  } catch {
    reveal?.cancelReveal?.();
    if (!applied) applyTheme();
  } finally {
    sub.remove();
    if (cancelled) reveal?.cancelReveal?.();
    transitionInFlight = false;
    const next = pending;
    pending = undefined;
    onComplete?.();
    if (next) await next();
  }
}
