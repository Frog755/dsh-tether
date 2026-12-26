import React, { useEffect, useMemo } from 'react';
import {
  BackHandler,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { AppTheme } from '../theme.ts';
import { DshIcon } from './DshIcon.tsx';
import type { DshIconName } from './dshIconsData.ts';

export interface TerminalMenuAction {
  id: string;
  label: string;
  sublabel?: string;
  icon?: DshIconName;
  glyph?: string;
  destructive?: boolean;
  disabled?: boolean;
  dividerBefore?: boolean;
  onPress: () => void;
}

export interface AnchorRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Props {
  visible: boolean;
  actions: TerminalMenuAction[];
  theme: AppTheme;
  anchorRect: AnchorRect | null;
  keyboardHeight: number;
  onClose: () => void;
}

const EDGE_MARGIN = 12;

/**
 * Non-Modal anchored overflow menu with measured anchor positioning,
 * >= 12dp screen-edge margins, keyboard-aware maxHeight, internal ScrollView,
 * 48dp touch rows, disabled state support, and strict accessibility hiding when closed.
 */
export const TerminalMenuOverlay = React.memo(function TerminalMenuOverlay({
  visible,
  actions,
  theme,
  anchorRect,
  keyboardHeight,
  onClose,
}: Props) {
  const insets = useSafeAreaInsets();
  const { width: winWidth, height: winHeight } = useWindowDimensions();

  useEffect(() => {
    if (!visible) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => sub.remove();
  }, [onClose, visible]);

  const layout = useMemo(() => {
    const safeTop = Math.max(insets.top + 8, EDGE_MARGIN);
    const defaultTop = insets.top + 56;
    const measuredTop = anchorRect ? anchorRect.y + anchorRect.height + 6 : defaultTop;
    const top = Math.max(safeTop, Math.min(measuredTop, winHeight - 200));

    const bottomReserve = keyboardHeight > 0 ? keyboardHeight + EDGE_MARGIN : Math.max(insets.bottom, EDGE_MARGIN);
    const availableHeight = winHeight - top - bottomReserve;
    const maxHeight = Math.max(160, Math.min(availableHeight, winHeight * 0.72));

    const menuWidth = Math.min(264, Math.max(204, winWidth - EDGE_MARGIN * 2));
    let right = EDGE_MARGIN;
    if (anchorRect) {
      const anchorRightGap = winWidth - (anchorRect.x + anchorRect.width);
      right = Math.max(EDGE_MARGIN, Math.min(anchorRightGap, winWidth - menuWidth - EDGE_MARGIN));
    }

    return { top, right, maxHeight, menuWidth };
  }, [anchorRect, insets.bottom, insets.top, keyboardHeight, winHeight, winWidth]);

  if (!visible) return null;

  return (
    <View style={styles.overlayRoot} accessibilityViewIsModal>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="关闭更多操作菜单"
        style={[StyleSheet.absoluteFill, styles.backdrop]}
        onPress={onClose}
      />

      <View
        style={[
          styles.popover,
          {
            top: layout.top,
            right: layout.right,
            width: layout.menuWidth,
            maxHeight: layout.maxHeight,
            backgroundColor: theme.elevated,
            borderColor: theme.menuBorder,
          },
        ]}
      >
        <ScrollView
          bounces={false}
          showsVerticalScrollIndicator
          keyboardShouldPersistTaps="handled"
        >
          {actions.map((action, idx) => {
            const isDisabled = Boolean(action.disabled);
            const itemColor = isDisabled
              ? theme.textMuted
              : action.destructive
                ? theme.danger
                : theme.menuItemText;

            return (
              <React.Fragment key={action.id}>
                {action.dividerBefore && idx > 0 ? (
                  <View style={[styles.sectionDivider, { backgroundColor: theme.menuHairline }]} />
                ) : null}
                <Pressable
                  accessibilityRole="menuitem"
                  accessibilityLabel={
                    action.sublabel ? `${action.label}，${action.sublabel}` : action.label
                  }
                  accessibilityState={{ disabled: isDisabled }}
                  disabled={isDisabled}
                  onPress={() => {
                    onClose();
                    action.onPress();
                  }}
                  style={({ pressed }) => [
                    styles.row,
                    idx < actions.length - 1 && !actions[idx + 1]?.dividerBefore
                      ? {
                          borderBottomColor: theme.menuHairline,
                          borderBottomWidth: StyleSheet.hairlineWidth,
                        }
                      : null,
                    {
                      opacity: isDisabled ? 0.45 : pressed ? 0.6 : 1,
                    },
                  ]}
                >
                  <View style={styles.leadingWrap}>
                    {action.icon ? (
                      <DshIcon name={action.icon} size={18} color={itemColor} />
                    ) : action.glyph ? (
                      <Text style={[styles.glyphText, { color: itemColor }]}>
                        {action.glyph}
                      </Text>
                    ) : null}
                  </View>
                  <View style={styles.textWrap}>
                    <Text style={[styles.label, { color: itemColor }]} numberOfLines={1}>
                      {action.label}
                    </Text>
                    {action.sublabel ? (
                      <Text style={[styles.sublabel, { color: theme.textMuted }]} numberOfLines={1}>
                        {action.sublabel}
                      </Text>
                    ) : null}
                  </View>
                </Pressable>
              </React.Fragment>
            );
          })}
        </ScrollView>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  overlayRoot: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 80,
    elevation: 80,
  },
  backdrop: {
    backgroundColor: 'rgba(0, 0, 0, 0.24)',
  },
  popover: {
    position: 'absolute',
    borderRadius: 16,
    borderWidth: 1,
    overflow: 'hidden',
    elevation: 12,
    shadowColor: '#000',
    shadowOpacity: 0.24,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
  },
  sectionDivider: {
    height: 1,
    opacity: 0.9,
  },
  row: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 12,
  },
  leadingWrap: {
    width: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  glyphText: {
    fontSize: 13,
    fontWeight: '700',
    letterSpacing: -0.3,
  },
  textWrap: {
    flex: 1,
    minWidth: 0,
  },
  label: {
    fontSize: 15,
    lineHeight: 21,
    fontWeight: '500',
  },
  sublabel: {
    fontSize: 12,
    lineHeight: 16,
    marginTop: 1,
  },
});
