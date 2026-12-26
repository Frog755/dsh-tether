import { useEffect, useState } from 'react';
import { AccessibilityInfo, AppState, type AppStateStatus } from 'react-native';

/**
 * Tracks app foreground visibility and system Reduce Motion preference so infinite animations
 * pause in background and degrade cleanly to static states when reduced motion is enabled.
 */
export function useMotionLifecycle(): { appActive: boolean; reduceMotion: boolean } {
  const [appActive, setAppActive] = useState<boolean>(
    () => (AppState.currentState || 'active') === 'active',
  );
  const [reduceMotion, setReduceMotion] = useState<boolean>(false);

  useEffect(() => {
    let mounted = true;
    const sub = AppState.addEventListener('change', (nextState: AppStateStatus) => {
      if (mounted) {
        setAppActive(nextState === 'active');
      }
    });

    AccessibilityInfo.isReduceMotionEnabled()
      .then(enabled => {
        if (mounted) setReduceMotion(Boolean(enabled));
      })
      .catch(() => {});

    const motionSub = AccessibilityInfo.addEventListener?.('reduceMotionChanged', enabled => {
      if (mounted) setReduceMotion(Boolean(enabled));
    });

    return () => {
      mounted = false;
      sub.remove();
      motionSub?.remove();
    };
  }, []);

  return { appActive, reduceMotion };
}
