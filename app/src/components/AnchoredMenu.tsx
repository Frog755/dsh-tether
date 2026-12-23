import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useState } from 'react';
import {
  BackHandler,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import Animated, {
  Easing,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { AppTheme } from '../theme.ts';
import type { SheetAction } from './ActionSheet.tsx';
import { DshIcon } from './DshIcon.tsx';
import { DSH_ICONS, type DshIconName } from './dshIconsData.ts';

export interface OverlayHandle {
  open: () => void;
  close: () => void;
  toggle: () => void;
  isOpen: () => boolean;
}

interface Props {
  actions: SheetAction[];
  theme: AppTheme;
  onVisibilityChange?: (open: boolean) => void;
}

const OPEN_SPRING = {
  damping: 26,
  stiffness: 420,
  mass: 0.78,
  overshootClamping: false,
} as const;

const CLOSE_TIMING = {
  duration: 125,
  easing: Easing.out(Easing.cubic),
} as const;

/**
 * Zero-latency UI-thread popover anchored to the top-right `⋯` button.
 * Controlled imperatively via ref so opening/closing NEVER re-renders ChatScreen,
 * FlatList, or PanResponder. Runs 100% on the native UI thread at 144Hz.
 */
export const AnchoredMenu = React.memo(
  forwardRef<OverlayHandle, Props>(function AnchoredMenu(
    { actions, theme, onVisibilityChange },
    ref,
  ) {
    const insets = useSafeAreaInsets();
    const progress = useSharedValue(0);
    const openFlag = useSharedValue(0);
    const [interactive, setInteractive] = useState(false);

    const setOpenState = useCallback(
      (next: boolean) => {
        setInteractive(next);
        onVisibilityChange?.(next);
      },
      [onVisibilityChange],
    );

    const open = useCallback(() => {
      if (openFlag.value === 1) return;
      openFlag.value = 1;
      // Fire UI-thread spring FIRST so frame 1 renders on the very next VSync.
      progress.value = withSpring(1, OPEN_SPRING);
      setOpenState(true);
    }, [openFlag, progress, setOpenState]);

    const close = useCallback(() => {
      if (openFlag.value === 0) return;
      openFlag.value = 0;
      progress.value = withTiming(0, CLOSE_TIMING, finished => {
        if (finished && openFlag.value === 0) {
          runOnJS(setOpenState)(false);
        }
      });
    }, [openFlag, progress, setOpenState]);

    const toggle = useCallback(() => {
      if (openFlag.value === 1) close();
      else open();
    }, [close, open, openFlag]);

    useImperativeHandle(
      ref,
      () => ({
        open,
        close,
        toggle,
        isOpen: () => openFlag.value === 1,
      }),
      [close, open, openFlag, toggle],
    );

    useEffect(() => {
      if (!interactive) return;
      const sub = BackHandler.addEventListener('hardwareBackPress', () => {
        close();
        return true;
      });
      return () => sub.remove();
    }, [close, interactive]);

    const backdropStyle = useAnimatedStyle(() => ({
      opacity: interpolate(progress.value, [0, 1], [0, 0.22]),
    }));

    // Subtle top-right anchored scale + slide (pure GPU transform, zero layout/texture thrash).
    const popoverStyle = useAnimatedStyle(() => {
      const p = progress.value;
      return {
        opacity: interpolate(p, [0, 0.35, 1], [0, 0.94, 1]),
        transform: [
          { translateX: interpolate(p, [0, 1], [10, 0]) },
          { translateY: interpolate(p, [0, 1], [-12, 0]) },
          { scale: interpolate(p, [0, 1], [0.9, 1]) },
        ],
      };
    });

    return (
      <View style={styles.overlayRoot} pointerEvents={interactive ? 'auto' : 'none'}>
        <Animated.View style={[styles.backdrop, backdropStyle]}>
          <Pressable style={StyleSheet.absoluteFill} onPress={close} />
        </Animated.View>

        <Animated.View
          style={[
            styles.popover,
            {
              top: insets.top + 52,
              right: 14,
              backgroundColor: theme.elevated,
              borderColor: theme.menuBorder,
            },
            popoverStyle,
          ]}
        >
          {actions.map((action, idx) => (
            <Pressable
              key={action.label}
              style={({ pressed }) => [
                styles.row,
                idx < actions.length - 1 && {
                  borderBottomColor: theme.menuHairline,
                  borderBottomWidth: StyleSheet.hairlineWidth,
                },
                pressed && { opacity: 0.55 },
              ]}
              onPress={() => {
                close();
                action.onPress();
              }}
            >
              {action.icon ? (
                action.icon in DSH_ICONS ? (
                  <View style={styles.rowIconWrap}>
                    <DshIcon
                      name={action.icon as DshIconName}
                      size={18}
                      color={action.destructive ? theme.danger : theme.menuItemText}
                    />
                  </View>
                ) : (
                  <Ionicons
                    name={action.icon as keyof typeof Ionicons.glyphMap}
                    size={18}
                    color={action.destructive ? theme.danger : theme.menuItemText}
                    style={styles.rowIcon}
                  />
                )
              ) : null}
              <Text
                style={[
                  styles.label,
                  { color: action.destructive ? theme.danger : theme.menuItemText },
                ]}
                numberOfLines={1}
              >
                {action.label}
              </Text>
            </Pressable>
          ))}
        </Animated.View>
      </View>
    );
  }),
);

const styles = StyleSheet.create({
  overlayRoot: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 70,
    elevation: 70,
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#000000',
  },
  popover: {
    position: 'absolute',
    minWidth: 186,
    maxWidth: 236,
    borderRadius: 18,
    borderWidth: 1,
    overflow: 'hidden',
    elevation: 12,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 15,
    paddingVertical: 13,
    gap: 10,
  },
  rowIconWrap: {
    width: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowIcon: {
    width: 20,
    textAlign: 'center',
  },
  label: {
    fontSize: 14.5,
    fontWeight: '600',
  },
});
