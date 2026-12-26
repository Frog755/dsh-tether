import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useState } from 'react';
import {
  BackHandler,
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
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
import { useComposerSheet } from '../hooks/useComposerSheet.ts';
import {
  CONTEXT_LIMIT_PRESETS,
  formatContextLimit,
  parseContextLimitInput,
} from '../core/sync.ts';
import { UI, type AppTheme } from '../theme.ts';
import type { OverlayHandle } from './AnchoredMenu.tsx';
import { DshIcon } from './DshIcon.tsx';

interface Props {
  theme: AppTheme;
  currentLimit: number | null;
  declaredWindow: number | null;
  modelLabel: string;
  onSelectLimit: (limit: number | null) => void;
  onVisibilityChange?: (open: boolean) => void;
}

const OPEN_TIMING = {
  duration: UI.motion.sheetEnterMs,
  easing: Easing.out(Easing.cubic),
} as const;

const CLOSE_TIMING = {
  duration: UI.motion.sheetExitMs,
  easing: Easing.out(Easing.cubic),
} as const;

/** Unified context limit validation shared by presets and custom input. */
function validateContextLimit(
  value: number | null,
  declaredWindow: number | null,
): { valid: boolean; value: number | null; error?: string } {
  if (value === null) return { valid: true, value: null };
  const parsed = parseContextLimitInput(String(value), declaredWindow);
  if (parsed.error || parsed.value === undefined) {
    return { valid: false, value: null, error: parsed.error || '无效上限' };
  }
  return { valid: true, value: parsed.value };
}

/**
 * Per-session context window limit picker.
 * Non-native overlay to avoid Android New Arch touch interception issues.
 */
export const ContextLimitSheet = React.memo(
  forwardRef<OverlayHandle, Props>(function ContextLimitSheet(
    {
      theme,
      currentLimit,
      declaredWindow,
      modelLabel,
      onSelectLimit,
      onVisibilityChange,
    },
    ref,
  ) {
    const reducedMotion = useReducedMotion();
    const progress = useSharedValue(0);
    const openFlag = useSharedValue(0);
    const epochSV = useSharedValue(0);
    const [interactive, setInteractive] = useState(false);
    const sheet = useComposerSheet(interactive);
    const [customText, setCustomText] = useState('');
    const [customError, setCustomError] = useState('');

    const setOpenState = useCallback(
      (next: boolean) => {
        setInteractive(next);
        onVisibilityChange?.(next);
      },
      [onVisibilityChange],
    );

    const open = useCallback(() => {
      if (openFlag.value === 1) return;
      setCustomError('');
      setCustomText(currentLimit ? formatContextLimit(currentLimit) : '');
      openFlag.value = 1;
      epochSV.value += 1;
      progress.value = reducedMotion ? 1 : withTiming(1, OPEN_TIMING);
      setOpenState(true);
    }, [currentLimit, epochSV, openFlag, progress, reducedMotion, setOpenState]);

    const close = useCallback(() => {
      if (openFlag.value === 0) return;
      Keyboard.dismiss();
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
      opacity: interpolate(progress.value, [0, 1], [0, 0.34]),
    }));

    const cardStyle = useAnimatedStyle(() => {
      const p = progress.value;
      if (reducedMotion) {
        return { opacity: p };
      }
      return {
        opacity: interpolate(p, [0, 0.25, 1], [0, 0.94, 1]),
        transform: [
          { translateY: interpolate(p, [0, 1], [20, 0]) },
          { scale: interpolate(p, [0, 1], [0.97, 1]) },
        ],
      };
    }, [reducedMotion]);

    const canApplyCustom = customText.trim().length > 0;

    const handleApplyCustom = () => {
      if (openFlag.value !== 1 || !canApplyCustom) return;
      const parsed = parseContextLimitInput(customText, declaredWindow);
      if (parsed.error) {
        setCustomError(parsed.error);
        return;
      }
      const checked = validateContextLimit(parsed.value ?? null, declaredWindow);
      if (!checked.valid) {
        setCustomError(checked.error || '无效上限');
        return;
      }
      setCustomError('');
      close();
      onSelectLimit(checked.value);
    };

    const handleSelectPreset = (value: number | null) => {
      if (openFlag.value !== 1) return;
      const checked = validateContextLimit(value, declaredWindow);
      if (!checked.valid) {
        setCustomError(checked.error || '不可用预设');
        return;
      }
      setCustomError('');
      close();
      onSelectLimit(checked.value);
    };

    const isPresetMatch = CONTEXT_LIMIT_PRESETS.some(p => p.value === currentLimit);
    return (
      <View
        onLayout={sheet.onLayout}
        style={styles.overlayRoot}
        pointerEvents={interactive ? 'auto' : 'none'}
        accessibilityElementsHidden={!interactive}
        importantForAccessibility={interactive ? 'auto' : 'no-hide-descendants'}
      >
        <Animated.View style={[styles.backdrop, backdropStyle]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭上下文长度上限设置"
            style={StyleSheet.absoluteFill}
            onPress={close}
          />
        </Animated.View>

        <Animated.View
          accessibilityViewIsModal={interactive}
          style={[
            styles.card,
            {
              ...sheet.bounds,
              backgroundColor: theme.elevated,
              borderColor: theme.menuBorder,
            },
            cardStyle,
          ]}
        >
          <View style={[styles.header, { borderBottomColor: theme.menuHairline }]}>
            <View style={styles.headerCopy}>
              <Text style={[styles.title, { color: theme.text }]}>上下文长度上限</Text>
              <Text style={[styles.subtitle, { color: theme.textMuted }]} numberOfLines={1}>
                {`当前会话独立生效 · ${modelLabel || '默认模型'}${declaredWindow ? `（声明 ${formatContextLimit(declaredWindow)}）` : ''}`}
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="关闭"
              onPress={close}
              style={({ pressed }) => [styles.closeBtn, pressed && { opacity: 0.6 }]}
            >
              <DshIcon name="CloseBold" size={16} color={theme.textMuted} />
            </Pressable>
          </View>

          <ScrollView
            style={styles.scroll}
            showsVerticalScrollIndicator={false}
            keyboardDismissMode="on-drag"
            keyboardShouldPersistTaps="handled"
          >
            {CONTEXT_LIMIT_PRESETS.map(opt => {
              const validation = validateContextLimit(opt.value, declaredWindow);
              const disabled = !validation.valid;
              const active = currentLimit === opt.value;
              const valueHint =
                opt.value !== null
                  ? opt.value.toLocaleString('en-US')
                  : declaredWindow
                    ? formatContextLimit(declaredWindow)
                    : '';
              return (
                <Pressable
                  key={opt.label}
                  accessibilityRole="radio"
                  accessibilityLabel={valueHint ? `${opt.label}，${valueHint}` : opt.label}
                  accessibilityState={{ checked: active, selected: active, disabled }}
                  disabled={disabled}
                  style={({ pressed }) => [
                    styles.row,
                    { borderBottomColor: theme.menuHairline },
                    active && { backgroundColor: theme.accentSoft },
                    pressed && !disabled && { opacity: 0.7 },
                    disabled && { opacity: 0.38 },
                  ]}
                  onPress={() => handleSelectPreset(opt.value)}
                >
                  <Text
                    style={[
                      styles.rowLabel,
                      {
                        color: active ? theme.accent : theme.menuItemText,
                        fontWeight: active ? '600' : '500',
                      },
                    ]}
                  >
                    {opt.label}
                  </Text>
                  <View style={styles.rowRight}>
                    {valueHint ? (
                      <Text style={[styles.rowMeta, { color: theme.textMuted }]}>{valueHint}</Text>
                    ) : null}
                    {active ? <DshIcon name="CheckCircle" size={16} color={theme.accent} /> : null}
                  </View>
                </Pressable>
              );
            })}
          </ScrollView>

          <View style={[styles.customSection, { borderTopColor: theme.menuHairline }]}>
            <Text style={[styles.customLabel, { color: theme.textMuted }]}>
              自定义上限
              {!isPresetMatch && currentLimit ? `（当前：${currentLimit.toLocaleString('en-US')}）` : ''}
            </Text>
            <View style={styles.customRow}>
              <TextInput
                accessibilityLabel="自定义上下文长度上限"
                style={[
                  styles.customInput,
                  {
                    backgroundColor: theme.bg,
                    borderColor: customError ? theme.danger : theme.border,
                    color: theme.text,
                  },
                ]}
                value={customText}
                onChangeText={v => {
                  setCustomText(v);
                  if (customError) setCustomError('');
                }}
                placeholder="如 200K 或 1.5M"
                placeholderTextColor={theme.placeholder}
                returnKeyType="done"
                onSubmitEditing={handleApplyCustom}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="应用自定义上下文上限"
                accessibilityState={{ disabled: !canApplyCustom }}
                disabled={!canApplyCustom}
                style={({ pressed }) => [
                  styles.applyBtn,
                  {
                    backgroundColor: theme.accent,
                    opacity: !canApplyCustom ? 0.42 : pressed ? 0.78 : 1,
                  },
                ]}
                onPress={handleApplyCustom}
              >
                <Text style={[styles.applyText, { color: theme.accentText }]}>应用</Text>
              </Pressable>
            </View>
            {customError ? (
              <Text accessibilityLiveRegion="polite" style={[styles.errorText, { color: theme.danger }]}>
                {customError}
              </Text>
            ) : null}
          </View>
        </Animated.View>
      </View>
    );
  }),
);

const styles = StyleSheet.create({
  overlayRoot: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 45,
    elevation: 45,
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#000000',
  },
  card: {
    position: 'absolute',
    width: '96%',
    maxWidth: 580,
    alignSelf: 'center',
    borderRadius: UI.radius.card,
    borderWidth: 1,
    overflow: 'hidden',
    elevation: 10,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: UI.pagePadding,
    paddingRight: 4,
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  headerCopy: {
    flex: 1,
    minWidth: 0,
    paddingVertical: 6,
  },
  title: {
    ...UI.typography.sectionTitle,
    fontWeight: '700',
  },
  subtitle: {
    ...UI.typography.meta,
    marginTop: 2,
  },
  closeBtn: {
    width: UI.hit,
    height: UI.hit,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scroll: {
    flexShrink: 1,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: UI.hit,
    paddingHorizontal: UI.pagePadding,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  rowLabel: {
    ...UI.typography.menu,
  },
  rowRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  rowMeta: {
    ...UI.typography.meta,
  },
  customSection: {
    paddingHorizontal: UI.pagePadding,
    paddingVertical: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  customLabel: {
    ...UI.typography.meta,
    marginBottom: 8,
  },
  customRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  customInput: {
    flex: 1,
    minHeight: UI.hit,
    borderWidth: 1,
    borderRadius: UI.radius.control,
    paddingHorizontal: 12,
    ...UI.typography.menu,
  },
  applyBtn: {
    minHeight: UI.hit,
    minWidth: 72,
    paddingHorizontal: 16,
    borderRadius: UI.radius.control,
    alignItems: 'center',
    justifyContent: 'center',
  },
  applyText: {
    ...UI.typography.primaryButton,
  },
  errorText: {
    ...UI.typography.meta,
    marginTop: 6,
  },
});
