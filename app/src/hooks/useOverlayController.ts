import { useCallback, useEffect, useRef, useState } from 'react';
import { BackHandler } from 'react-native';
import { useSharedValue, type SharedValue } from 'react-native-reanimated';

export type OverlayKind =
  | 'none'
  | 'drawer'
  | 'menu'
  | 'command'
  | 'model'
  | 'context'
  | 'rename'
  | 'messageActions'
  | 'messageInspect'
  | 'sessionInfo'
  | 'draftConflict';

export type OverlayLifecycle = 'closed' | 'opening' | 'open' | 'closing';

export interface OverlayState {
  kind: OverlayKind;
  lifecycle: OverlayLifecycle;
  version: number;
}

const BLOCKING_OVERLAYS = new Set<OverlayKind>([
  'menu',
  'command',
  'model',
  'context',
  'rename',
  'messageActions',
  'messageInspect',
  'sessionInfo',
  'draftConflict',
]);

export interface OverlayController {
  activeOverlay: OverlayKind;
  lifecycle: OverlayLifecycle;
  /** Reanimated SharedValue (0 | 1) blocking drawer gestures whenever any non-drawer overlay is active. */
  overlayBlockingSV: SharedValue<number>;
  /** True when any overlay (including drawer) should hide background from accessibility tree. */
  isAnyOverlayOpen: boolean;
  /** True when a non-drawer overlay is open or animating closed. */
  isBlockingOverlayOpen: boolean;
  /** Open a specific overlay and return its version token. */
  openOverlay: (kind: Exclude<OverlayKind, 'none'>) => number;
  /** Mark an overlay fully open (for animated panels). */
  markOverlayOpen: (kind: Exclude<OverlayKind, 'none'>, version?: number) => void;
  /** Begin closing an overlay (keeps blocking touches during close animation). */
  beginCloseOverlay: (kind: Exclude<OverlayKind, 'none'>) => number;
  /** Finish closing an overlay only if the version still matches (prevents stale close callback clobbering). */
  finishCloseOverlay: (kind: Exclude<OverlayKind, 'none'>, version?: number) => void;
  /** Sync an imperatively-driven overlay (AnchoredMenu / CommandPanel / ModelPicker / ContextLimitSheet). */
  syncImperativeOverlay: (kind: 'menu' | 'command' | 'model' | 'context', open: boolean) => void;
  /** Reset all overlay state immediately (e.g., on session switch). */
  resetAll: () => void;
  /** Check whether a specific overlay is currently active. */
  isOverlayActive: (kind: OverlayKind) => boolean;
}

interface UseOverlayControllerOptions {
  /** Called to close imperative overlays when switching to another overlay or resetting. */
  onCloseImperative?: (except?: OverlayKind) => void;
  /** Called on Android hardware back button for the currently active React-managed overlay. */
  onBackCloseOverlay?: (kind: OverlayKind) => boolean;
}

export function useOverlayController(options: UseOverlayControllerOptions = {}): OverlayController {
  const [state, setState] = useState<OverlayState>({
    kind: 'none',
    lifecycle: 'closed',
    version: 0,
  });

  const stateRef = useRef<OverlayState>(state);
  const versionRef = useRef(0);
  const openSetRef = useRef<Set<OverlayKind>>(new Set());
  const overlayBlockingSV = useSharedValue(0);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const updateBlockingSV = useCallback(() => {
    let blocked = false;
    for (const k of openSetRef.current) {
      if (BLOCKING_OVERLAYS.has(k)) {
        blocked = true;
        break;
      }
    }
    overlayBlockingSV.value = blocked ? 1 : 0;
  }, [overlayBlockingSV]);

  const commitState = useCallback((next: OverlayState) => {
    stateRef.current = next;
    setState(next);
  }, []);

  const openOverlay = useCallback(
    (kind: Exclude<OverlayKind, 'none'>) => {
      optionsRef.current.onCloseImperative?.(kind);
      const nextVersion = ++versionRef.current;
      // Only drawer can coexist below transient overlays; clear conflicting overlays.
      if (kind !== 'drawer') {
        for (const existing of Array.from(openSetRef.current)) {
          if (existing !== 'drawer' && existing !== kind) {
            openSetRef.current.delete(existing);
          }
        }
      }
      openSetRef.current.add(kind);
      updateBlockingSV();
      commitState({ kind, lifecycle: 'open', version: nextVersion });
      return nextVersion;
    },
    [commitState, updateBlockingSV],
  );

  const markOverlayOpen = useCallback(
    (kind: Exclude<OverlayKind, 'none'>, version?: number) => {
      if (version !== undefined && version !== versionRef.current) return;
      openSetRef.current.add(kind);
      updateBlockingSV();
      if (stateRef.current.kind === kind && stateRef.current.lifecycle !== 'open') {
        commitState({ kind, lifecycle: 'open', version: stateRef.current.version });
      }
    },
    [commitState, updateBlockingSV],
  );

  const beginCloseOverlay = useCallback(
    (kind: Exclude<OverlayKind, 'none'>) => {
      const nextVersion = ++versionRef.current;
      if (stateRef.current.kind === kind) {
        commitState({ kind, lifecycle: 'closing', version: nextVersion });
      }
      return nextVersion;
    },
    [commitState],
  );

  const finishCloseOverlay = useCallback(
    (kind: Exclude<OverlayKind, 'none'>, version?: number) => {
      if (version !== undefined && version !== versionRef.current) return;
      openSetRef.current.delete(kind);
      updateBlockingSV();
      if (stateRef.current.kind === kind) {
        const remaining = Array.from(openSetRef.current);
        const fallback = remaining.length > 0 ? remaining[remaining.length - 1] : 'none';
        commitState({
          kind: fallback,
          lifecycle: fallback === 'none' ? 'closed' : 'open',
          version: versionRef.current,
        });
      }
    },
    [commitState, updateBlockingSV],
  );

  const syncImperativeOverlay = useCallback(
    (kind: 'menu' | 'command' | 'model' | 'context', open: boolean) => {
      if (open) {
        const nextVersion = ++versionRef.current;
        openSetRef.current.add(kind);
        updateBlockingSV();
        commitState({ kind, lifecycle: 'open', version: nextVersion });
      } else {
        openSetRef.current.delete(kind);
        updateBlockingSV();
        if (stateRef.current.kind === kind) {
          const remaining = Array.from(openSetRef.current);
          const fallback = remaining.length > 0 ? remaining[remaining.length - 1] : 'none';
          commitState({
            kind: fallback,
            lifecycle: fallback === 'none' ? 'closed' : 'open',
            version: versionRef.current,
          });
        }
      }
    },
    [commitState, updateBlockingSV],
  );

  const resetAll = useCallback(() => {
    versionRef.current += 1;
    openSetRef.current.clear();
    overlayBlockingSV.value = 0;
    optionsRef.current.onCloseImperative?.('none');
    commitState({ kind: 'none', lifecycle: 'closed', version: versionRef.current });
  }, [commitState, overlayBlockingSV]);

  const isOverlayActive = useCallback((kind: OverlayKind) => {
    if (kind === 'none') return openSetRef.current.size === 0;
    return openSetRef.current.has(kind);
  }, []);

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      const current = stateRef.current.kind;
      if (optionsRef.current.onBackCloseOverlay) {
        return optionsRef.current.onBackCloseOverlay(current);
      }
      return false;
    });
    return () => sub.remove();
  }, []);

  const isBlockingOverlayOpen = BLOCKING_OVERLAYS.has(state.kind);
  const isAnyOverlayOpen = state.kind !== 'none';

  return {
    activeOverlay: state.kind,
    lifecycle: state.lifecycle,
    overlayBlockingSV,
    isAnyOverlayOpen,
    isBlockingOverlayOpen,
    openOverlay,
    markOverlayOpen,
    beginCloseOverlay,
    finishCloseOverlay,
    syncImperativeOverlay,
    resetAll,
    isOverlayActive,
  };
}
