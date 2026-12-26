import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import {
  AppState,
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  Vibration,
  View,
} from 'react-native';
import {
  buildResponsiveKeyPages,
  formatModifierAccessibilityLabel,
  getActiveModifiers,
  getModifierVisualSpec,
  shouldShowActiveModifierStrip,
  type ActiveModifierEntry,
  type ExtraKeySpec,
  type ModifierKey,
  type ModifierMode,
} from '../core/terminalKeys.ts';
import type { AppTheme } from '../theme.ts';
import { DshIcon } from './DshIcon.tsx';
import { TerminalModifierIcon } from './TerminalModifierIcon.tsx';

interface Props {
  theme: AppTheme;
  ctrlMode: ModifierMode;
  altMode: ModifierMode;
  keyPage: number;
  compact: boolean;
  disabled: boolean;
  hapticsEnabled: boolean;
  bottomPadding: number;
  /** Increment on terminal/host switch to immediately abort any active hold-repeat timer. */
  resetNonce: number;
  onPressKey: (spec: ExtraKeySpec) => void;
  onTapModifier: (modifier: ModifierKey) => void;
  onLongPressModifier: (modifier: ModifierKey) => void;
  onClearModifiers?: () => void;
  onChangePage: (nextPage: number) => void;
  onToggleCompact: () => void;
}

const REPEAT_INITIAL_DELAY_MS = 350;
const REPEAT_INTERVAL_MS = 75;
const MODIFIER_LONG_PRESS_MS = 380;

export const TerminalExtraKeys = React.memo(function TerminalExtraKeys({
  theme,
  ctrlMode,
  altMode,
  keyPage,
  compact,
  disabled,
  hapticsEnabled,
  bottomPadding,
  resetNonce,
  onPressKey,
  onTapModifier,
  onLongPressModifier,
  onClearModifiers,
  onChangePage,
  onToggleCompact,
}: Props) {
  const { width } = useWindowDimensions();
  const pages = useMemo(() => buildResponsiveKeyPages(width, compact), [compact, width]);
  const safePageIndex = pages.length > 0 ? keyPage % pages.length : 0;
  const activePage = pages[safePageIndex] ?? pages[0];

  const activeModifiers = useMemo(
    () => getActiveModifiers(ctrlMode, altMode, activePage),
    [activePage, altMode, ctrlMode],
  );
  const showActiveStrip = useMemo(
    () => shouldShowActiveModifierStrip(ctrlMode, altMode, activePage),
    [activePage, altMode, ctrlMode],
  );

  const repeatDelayRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const repeatIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const longPressConsumedRef = useRef<string | null>(null);

  const stopRepeat = useCallback(() => {
    if (repeatDelayRef.current) {
      clearTimeout(repeatDelayRef.current);
      repeatDelayRef.current = null;
    }
    if (repeatIntervalRef.current) {
      clearInterval(repeatIntervalRef.current);
      repeatIntervalRef.current = null;
    }
  }, []);

  // Cancel any in-progress arrow repeat on disable, terminal switch, app background, or unmount.
  useEffect(() => {
    if (disabled) stopRepeat();
  }, [disabled, stopRepeat]);

  useEffect(() => {
    stopRepeat();
    longPressConsumedRef.current = null;
  }, [resetNonce, stopRepeat, activePage]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {
      if (state !== 'active') stopRepeat();
    });
    return () => {
      sub.remove();
      stopRepeat();
    };
  }, [stopRepeat]);

  const pulseHaptic = useCallback(
    (durationMs: number) => {
      if (!hapticsEnabled) return;
      try {
        Vibration.vibrate(durationMs);
      } catch {
        // Ignore platform vibration errors.
      }
    },
    [hapticsEnabled],
  );

  const handleRepeatablePressIn = useCallback(
    (spec: ExtraKeySpec) => {
      if (disabled) return;
      stopRepeat();
      pulseHaptic(6);
      onPressKey(spec);
      repeatDelayRef.current = setTimeout(() => {
        repeatDelayRef.current = null;
        repeatIntervalRef.current = setInterval(() => {
          onPressKey(spec);
        }, REPEAT_INTERVAL_MS);
      }, REPEAT_INITIAL_DELAY_MS);
    },
    [disabled, onPressKey, pulseHaptic, stopRepeat],
  );

  const handleModifierPressIn = useCallback((keyId: string) => {
    if (longPressConsumedRef.current === keyId) {
      longPressConsumedRef.current = null;
    }
  }, []);

  const handleModifierTap = useCallback(
    (keyId: string, modifier: ModifierKey, currentMode: ModifierMode) => {
      if (disabled) return;
      if (longPressConsumedRef.current === keyId) {
        longPressConsumedRef.current = null;
        return;
      }
      pulseHaptic(currentMode === 'off' ? 6 : 5);
      onTapModifier(modifier);
    },
    [disabled, onTapModifier, pulseHaptic],
  );

  const handleModifierLongPress = useCallback(
    (keyId: string, modifier: ModifierKey) => {
      if (disabled) return;
      longPressConsumedRef.current = keyId;
      pulseHaptic(16);
      onLongPressModifier(modifier);
    },
    [disabled, onLongPressModifier, pulseHaptic],
  );

  const handleNormalPress = useCallback(
    (spec: ExtraKeySpec) => {
      if (disabled) return;
      pulseHaptic(6);
      onPressKey(spec);
    },
    [disabled, onPressKey, pulseHaptic],
  );

  const handleCyclePage = useCallback(() => {
    stopRepeat();
    if (pages.length <= 1) return;
    pulseHaptic(4);
    onChangePage((safePageIndex + 1) % pages.length);
  }, [onChangePage, pages.length, pulseHaptic, safePageIndex, stopRepeat]);

  const handleFoldToggle = useCallback(() => {
    stopRepeat();
    pulseHaptic(4);
    onToggleCompact();
  }, [onToggleCompact, pulseHaptic, stopRepeat]);

  const handleClearAllModifiers = useCallback(() => {
    if (disabled || !onClearModifiers) return;
    pulseHaptic(5);
    onClearModifiers();
  }, [disabled, onClearModifiers, pulseHaptic]);

  const keyCapBg = theme.mode === 'dark' ? '#252830' : '#ECEFF4';
  const keyCapPressedBg = theme.mode === 'dark' ? '#323743' : '#DDE3EC';
  const keyCapBorder = theme.mode === 'dark' ? 'rgba(255,255,255,0.10)' : 'rgba(17,17,17,0.11)';
  const lockedBg = theme.accent;
  const lockedTextColor = theme.accentText;
  const lockedBorderColor = theme.mode === 'dark' ? '#C7D3FF' : '#213AA8';
  const utilityBg = theme.mode === 'dark' ? '#1E2128' : '#E3E8F0';
  const stripBg = theme.mode === 'dark' ? '#161920' : '#F4F6FA';

  const renderActiveModifierChip = (entry: ActiveModifierEntry) => {
    const chipId = `strip-${entry.modifier}`;
    const visual = getModifierVisualSpec(entry.mode);
    const isLocked = visual.mode === 'locked';
    const fgColor = isLocked ? lockedTextColor : theme.accent;
    const bgColor = isLocked ? lockedBg : theme.accentSoft;
    const borderColor = isLocked ? lockedBorderColor : theme.accent;

    return (
      <Pressable
        key={chipId}
        accessibilityRole="button"
        accessibilityLabel={formatModifierAccessibilityLabel(entry.label, entry.mode)}
        accessibilityState={{ disabled, selected: true }}
        disabled={disabled}
        delayLongPress={MODIFIER_LONG_PRESS_MS}
        hitSlop={{ top: 8, bottom: 8, left: 4, right: 4 }}
        onPressIn={() => handleModifierPressIn(chipId)}
        onPress={() => handleModifierTap(chipId, entry.modifier, entry.mode)}
        onLongPress={() => handleModifierLongPress(chipId, entry.modifier)}
        style={({ pressed }) => [
          styles.activeChip,
          {
            backgroundColor: bgColor,
            borderColor,
            borderWidth: visual.borderWidth,
            opacity: disabled ? 0.45 : pressed ? 0.78 : 1,
            transform: [{ scale: pressed ? 0.97 : 1 }],
          },
        ]}
      >
        <TerminalModifierIcon
          variant={isLocked ? 'lock-outline' : 'oneshot-ring'}
          size={isLocked ? 12 : 11}
          color={fgColor}
        />
        <Text
          style={[
            styles.activeChipText,
            {
              color: fgColor,
              fontWeight: visual.fontWeight,
            },
          ]}
          maxFontSizeMultiplier={1.25}
          numberOfLines={1}
        >
          {`${entry.label} · ${entry.modeLabel}`}
        </Text>
        <View style={styles.activeChipReleaseIcon}>
          <TerminalModifierIcon variant="release-x" size={10} color={fgColor} />
        </View>
      </Pressable>
    );
  };

  const renderKeyCell = (spec: ExtraKeySpec) => {
    const modifierKey = spec.modifier;
    const modState: ModifierMode =
      modifierKey === 'ctrl'
        ? ctrlMode
        : modifierKey === 'alt'
          ? altMode
          : 'off';
    const isModifier = Boolean(modifierKey);
    const visual = getModifierVisualSpec(modState);
    const isOneShot = visual.mode === 'oneshot';
    const isLocked = visual.mode === 'locked';
    const isRepeatable = Boolean(spec.repeatable && !spec.danger);

    const a11yLabel = isModifier
      ? formatModifierAccessibilityLabel(spec.accessibilityLabel || spec.label, modState)
      : spec.accessibilityLabel || spec.label;

    const bgColor = isLocked
      ? lockedBg
      : isOneShot
        ? theme.accentSoft
        : keyCapBg;
    const borderColor = isLocked
      ? lockedBorderColor
      : isOneShot
        ? theme.accent
        : keyCapBorder;
    const textColor = isLocked
      ? lockedTextColor
      : isOneShot
        ? theme.accent
        : spec.danger
          ? theme.danger
          : theme.text;

    return (
      <Pressable
        key={spec.id}
        accessibilityRole="button"
        accessibilityLabel={a11yLabel}
        accessibilityState={{
          disabled,
          ...(isModifier ? { selected: isOneShot || isLocked } : {}),
        }}
        disabled={disabled}
        delayLongPress={MODIFIER_LONG_PRESS_MS}
        onPressIn={
          isRepeatable
            ? () => handleRepeatablePressIn(spec)
            : isModifier
              ? () => handleModifierPressIn(spec.id)
              : undefined
        }
        onPressOut={isRepeatable ? stopRepeat : undefined}
        onPress={
          isRepeatable
            ? undefined
            : modifierKey
              ? () => handleModifierTap(spec.id, modifierKey, modState)
              : () => handleNormalPress(spec)
        }
        onLongPress={
          modifierKey ? () => handleModifierLongPress(spec.id, modifierKey) : undefined
        }
        style={({ pressed }) => [
          styles.keyCap,
          {
            backgroundColor: pressed && !isLocked ? keyCapPressedBg : bgColor,
            borderColor,
            borderWidth: isModifier && modState !== 'off' ? visual.borderWidth : StyleSheet.hairlineWidth,
            borderRadius: isLocked ? 11 : 10,
            opacity: disabled ? 0.42 : pressed ? 0.84 : 1,
            transform: [{ scale: pressed ? 0.96 : 1 }],
          },
        ]}
      >
        {isOneShot ? (
          <View pointerEvents="none" style={styles.oneShotCornerDot}>
            <TerminalModifierIcon variant="oneshot-ring" size={8} color={theme.accent} />
          </View>
        ) : null}

        {isLocked ? (
          <View style={styles.lockedKeyInner}>
            <TerminalModifierIcon
              variant="lock-outline"
              size={12}
              color={lockedTextColor}
              strokeWidth={1.75}
            />
            <Text
              style={[
                styles.keyCapText,
                styles.keyCapLockedText,
                { color: lockedTextColor },
              ]}
              maxFontSizeMultiplier={1.2}
              numberOfLines={1}
            >
              {spec.label}
            </Text>
          </View>
        ) : (
          <View style={styles.keyCapInner}>
            <Text
              style={[
                styles.keyCapText,
                spec.label.length === 1 && styles.keyCapSymbolText,
                {
                  color: textColor,
                  fontWeight: isModifier ? visual.fontWeight : '700',
                },
              ]}
              maxFontSizeMultiplier={1.2}
              numberOfLines={1}
            >
              {spec.label}
            </Text>
          </View>
        )}

        {isOneShot ? (
          <View
            pointerEvents="none"
            style={[styles.oneShotBar, { backgroundColor: theme.accent }]}
          />
        ) : null}
      </Pressable>
    );
  };

  const pageButton = (
    <Pressable
      key="__page_switch"
      accessibilityRole="button"
      accessibilityLabel={`切换快捷键页，当前第 ${safePageIndex + 1} 页，共 ${pages.length} 页`}
      accessibilityHint="轻点下一页，长按上一页"
      accessibilityState={{ disabled: pages.length <= 1 }}
      disabled={pages.length <= 1}
      onLongPress={() => {
        stopRepeat();
        pulseHaptic(6);
        onChangePage((safePageIndex + pages.length - 1) % pages.length);
      }}
      onPress={handleCyclePage}
      style={({ pressed }) => [
        styles.keyCap,
        {
          backgroundColor: safePageIndex > 0 ? theme.accentSoft : utilityBg,
          borderColor: safePageIndex > 0 ? theme.accent : keyCapBorder,
          borderWidth: safePageIndex > 0 ? 1.25 : StyleSheet.hairlineWidth,
          opacity: pressed ? 0.76 : 1,
          transform: [{ scale: pressed ? 0.96 : 1 }],
        },
      ]}
    >
      <Text
        style={[
          styles.utilityText,
          { color: safePageIndex > 0 ? theme.accent : theme.textSecondary },
        ]}
        maxFontSizeMultiplier={1.2}
        numberOfLines={1}
      >
        {`${safePageIndex + 1}/${pages.length}`}
      </Text>
    </Pressable>
  );

  const foldButton = (
    <Pressable
      key="__fold_toggle"
      accessibilityRole="button"
      accessibilityLabel={compact ? '展开双排快捷键栏' : '折叠为单排快捷键栏'}
      accessibilityState={{ expanded: !compact }}
      onPress={handleFoldToggle}
      style={({ pressed }) => [
        styles.keyCap,
        {
          backgroundColor: utilityBg,
          borderColor: keyCapBorder,
          opacity: pressed ? 0.76 : 1,
          transform: [{ scale: pressed ? 0.96 : 1 }],
        },
      ]}
    >
      <DshIcon
        name={compact ? 'ChevronUp' : 'ChevronDown'}
        size={16}
        color={theme.textSecondary}
      />
    </Pressable>
  );

  const hasSingleOneShot =
    activeModifiers.length === 1 && activeModifiers[0]?.mode === 'oneshot';

  return (
    <View
      style={[
        styles.wrap,
        {
          backgroundColor: theme.surface,
          borderTopColor: theme.divider,
          paddingBottom: bottomPadding,
        },
      ]}
    >
      {showActiveStrip ? (
        <View
          accessibilityLiveRegion="polite"
          style={[
            styles.activeStrip,
            {
              backgroundColor: stripBg,
              borderColor: theme.divider,
            },
          ]}
        >
          <View style={styles.activeStripChips}>
            {width >= 340 ? (
              <Text
                style={[styles.activeStripLabel, { color: theme.textMuted }]}
                maxFontSizeMultiplier={1.2}
                numberOfLines={1}
              >
                生效中
              </Text>
            ) : null}
            {activeModifiers.map(renderActiveModifierChip)}
          </View>

          {activeModifiers.length > 1 && onClearModifiers ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="解除全部生效中的修饰键"
              disabled={disabled}
              hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
              onPress={handleClearAllModifiers}
              style={({ pressed }) => [
                styles.clearAllBtn,
                {
                  borderColor: keyCapBorder,
                  backgroundColor: keyCapBg,
                  opacity: disabled ? 0.45 : pressed ? 0.74 : 1,
                },
              ]}
            >
              <Text
                style={[styles.clearAllText, { color: theme.textSecondary }]}
                maxFontSizeMultiplier={1.2}
                numberOfLines={1}
              >
                全部解除
              </Text>
            </Pressable>
          ) : width >= 360 ? (
            <Text
              style={[styles.activeStripHint, { color: theme.textMuted }]}
              maxFontSizeMultiplier={1.15}
              numberOfLines={1}
            >
              {hasSingleOneShot && width >= 390 ? '轻点解除 · 长按锁定' : '轻点解除'}
            </Text>
          ) : null}
        </View>
      ) : null}

      {compact ? (
        <View style={styles.row}>
          {activePage.rows[0].map(renderKeyCell)}
          {pageButton}
          {foldButton}
        </View>
      ) : (
        <View style={styles.twoRows}>
          <View style={styles.row}>
            {activePage.rows[0].map(renderKeyCell)}
            {pageButton}
          </View>
          <View style={styles.row}>
            {(activePage.rows[1] ?? []).map(renderKeyCell)}
            {foldButton}
          </View>
        </View>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  wrap: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 4,
    paddingHorizontal: 8,
  },
  activeStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 6,
    minHeight: 36,
    paddingHorizontal: 8,
    paddingVertical: 4,
    marginBottom: 4,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  activeStripChips: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    flexShrink: 1,
  },
  activeStripLabel: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '600',
  },
  activeStripHint: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '500',
  },
  activeChip: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 28,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
    gap: 4,
  },
  activeChipText: {
    fontSize: 12,
    lineHeight: 16,
    letterSpacing: -0.1,
  },
  activeChipReleaseIcon: {
    marginLeft: 1,
    opacity: 0.82,
  },
  clearAllBtn: {
    minHeight: 28,
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  clearAllText: {
    fontSize: 11,
    lineHeight: 15,
    fontWeight: '600',
  },
  twoRows: {
    gap: 4,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  keyCap: {
    flex: 1,
    minHeight: 48,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
    paddingHorizontal: 2,
  },
  keyCapInner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
  },
  lockedKeyInner: {
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 1.5,
  },
  keyCapText: {
    fontSize: 12,
    lineHeight: 15,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  keyCapLockedText: {
    fontSize: 11,
    lineHeight: 13,
    fontWeight: '800',
    letterSpacing: 0.1,
  },
  keyCapSymbolText: {
    fontSize: 16,
    lineHeight: 20,
    fontWeight: '600',
  },
  utilityText: {
    fontSize: 12,
    lineHeight: 15,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  oneShotCornerDot: {
    position: 'absolute',
    top: 4,
    right: 5,
  },
  oneShotBar: {
    position: 'absolute',
    bottom: 5,
    width: 16,
    height: 2.5,
    borderRadius: 2,
  },
});
