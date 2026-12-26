import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useState } from 'react';
import {
  BackHandler,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import Animated, {
  Easing,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { UI, type AppTheme } from '../theme.ts';
import type { SheetAction } from './ActionSheet.tsx';
import { DshIcon } from './DshIcon.tsx';
import { DSH_ICONS, type DshIconName } from './dshIconsData.ts';

export interface OverlayHandle {
  open: () => void;
  close: () => void;
  toggle: () => void;
  isOpen: () => boolean;
}

export interface MenuAnchorRect {
  x: number;
  y: number;
  width?: number;
  height?: number;
}

interface Props {
  actions: SheetAction[];
  theme: AppTheme;
  anchor?: MenuAnchorRect | null;
  onVisibilityChange?: (open: boolean) => void;
}

const EDGE_MARGIN = 12;
const MENU_MIN_WIDTH = 196;
const MENU_MAX_WIDTH = 248;

const OPEN_TIMING = {
  duration: UI.motion.menuEnterMs,
  easing: Easing.out(Easing.cubic),
} as const;

const CLOSE_TIMING = {
  duration: UI.motion.menuExitMs,
  easing: Easing.out(Easing.cubic),
} as const;

/**
 * Non-native overlay popover menu anchored to top-right actions or a measured anchor rect.
 * Uses imperative ref control so callers can toggle visibility without re-rendering parents,
 * and avoids native Modal so Android status bar / touch routing stay consistent.
 */
export const AnchoredMenu = React.memo(
  forwardRef<OverlayHandle, Props>(function AnchoredMenu(
    { actions, theme, anchor, onVisibilityChange },
    ref,
  ) {
    const insets = useSafeAreaInsets();
    const { width: windowWidth, height: windowHeight } = useWindowDimensions();
    const reducedMotion = useReducedMotion();
    const progress = useSharedValue(0);
    const openFlag = useSharedValue(0);
    const epochSV = useSharedValue(0);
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
      epochSV.value += 1;
      progress.value = reducedMotion ? 1 : withTiming(1, OPEN_TIMING);
      setOpenState(true);
    }, [epochSV, openFlag, progress, reducedMotion, setOpenState]);

    const close = useCallback(() => {
      if (openFlag.value === 0) return;
      openFlag.value = 0;
      const closeEpoch = epochSV.value + 1;
      epochSV.value = closeEpoch;
      if (reducedMotion) {
        progress.value = 0;
        setOpenState(false);
        return;
      }
      progress.value = withTiming(0, CLOSE_TIMING, finished => {
        if (finished && openFlag.value === 0 && epochSV.value === closeEpoch) {
          runOnJS(setOpenState)(false);
        }
      });
    }, [epochSV, openFlag, progress, reducedMotion, setOpenState]);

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

    const popoverStyle = useAnimatedStyle(() => {
      const p = progress.value;
      if (reducedMotion) {
        return { opacity: p };
      }
      return {
        opacity: interpolate(p, [0, 0.35, 1], [0, 0.94, 1]),
        transform: [
          { translateY: interpolate(p, [0, 1], [-8, 0]) },
          { scale: interpolate(p, [0, 1], [0.96, 1]) },
        ],
      };
    }, [reducedMotion]);

    const minTop = insets.top + EDGE_MARGIN;
    const bottomLimit = windowHeight - Math.max(insets.bottom, EDGE_MARGIN) - EDGE_MARGIN;
    const rawTop = anchor
      ? anchor.y + (anchor.height ?? 0) + 6
      : insets.top + 52;
    const menuTop = Math.max(minTop, Math.min(rawTop, Math.max(minTop, bottomLimit - 140)));
    const maxMenuHeight = Math.max(120, bottomLimit - menuTop);

    const effectiveMaxWidth = Math.min(MENU_MAX_WIDTH, Math.max(MENU_MIN_WIDTH, windowWidth - EDGE_MARGIN * 2));
    const positionStyle = anchor
      ? {
          top: menuTop,
          left: Math.max(
            EDGE_MARGIN,
            Math.min(
              anchor.x + (anchor.width ?? 0) - effectiveMaxWidth,
              windowWidth - EDGE_MARGIN - effectiveMaxWidth,
            ),
          ),
        }
      : {
          top: menuTop,
          right: EDGE_MARGIN,
        };

    return (
      <View
        style={styles.overlayRoot}
        pointerEvents={interactive ? 'auto' : 'none'}
        accessibilityElementsHidden={!interactive}
        importantForAccessibility={interactive ? 'auto' : 'no-hide-descendants'}
      >
        <Animated.View style={[styles.backdrop, backdropStyle]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭菜单"
            style={StyleSheet.absoluteFill}
            onPress={close}
          />
        </Animated.View>

        <Animated.View
          accessibilityViewIsModal={interactive}
          style={[
            styles.popover,
            positionStyle,
            {
              maxWidth: effectiveMaxWidth,
              maxHeight: maxMenuHeight,
              backgroundColor: theme.elevated,
              borderColor: theme.menuBorder,
            },
            popoverStyle,
          ]}
        >
          <ScrollView
            style={{ maxHeight: maxMenuHeight }}
            bounces={false}
            showsVerticalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
          >
            {actions.map((action, idx) => {
              const color = action.destructive ? theme.danger : theme.menuItemText;
              return (
                <Pressable
                  key={`${action.label}-${idx}`}
                  accessibilityRole="button"
                  accessibilityLabel={action.label}
                  style={({ pressed }) => [
                    styles.row,
                    action.destructive && { borderTopColor: theme.border, borderTopWidth: 1, marginTop: 4 },
                    idx < actions.length - 1 && {
                      borderBottomColor: theme.menuHairline,
                      borderBottomWidth: StyleSheet.hairlineWidth,
                    },
                    pressed && { backgroundColor: theme.surfaceAlt },
                  ]}
                  onPress={() => {
                    if (openFlag.value !== 1) return;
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
                          color={color}
                        />
                      </View>
                    ) : (
                      <Ionicons
                        name={action.icon as keyof typeof Ionicons.glyphMap}
                        size={18}
                        color={color}
                        style={styles.rowIcon}
                      />
                    )
                  ) : null}
                  <Text
                    style={[styles.label, { color }]}
                    numberOfLines={1}
                  >
                    {action.label}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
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
    minWidth: MENU_MIN_WIDTH,
    borderRadius: UI.radius.card,
    borderWidth: 1,
    overflow: 'hidden',
    elevation: 12,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: UI.hit,
    paddingHorizontal: 14,
    paddingVertical: 12,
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
    ...UI.typography.menu,
    fontWeight: '600',
    flexShrink: 1,
  },
});
