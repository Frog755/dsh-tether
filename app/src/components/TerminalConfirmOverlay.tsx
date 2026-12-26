import React, { useEffect } from 'react';
import {
  ActivityIndicator,
  BackHandler,
  Platform,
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

interface Props {
  visible: boolean;
  title: string;
  description: string;
  warningText?: string;
  previewText?: string;
  previewMeta?: string;
  confirmLabel: string;
  cancelLabel?: string;
  destructive?: boolean;
  busy?: boolean;
  theme: AppTheme;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Non-Modal in-tree confirmation dialog for high-risk terminal operations
 * (multiline paste confirmation and closing a running terminal).
 * Avoids native <Modal> to remain safe under Android newArchEnabled.
 */
export const TerminalConfirmOverlay = React.memo(function TerminalConfirmOverlay({
  visible,
  title,
  description,
  warningText,
  previewText,
  previewMeta,
  confirmLabel,
  cancelLabel = '取消',
  destructive = false,
  busy = false,
  theme,
  onConfirm,
  onCancel,
}: Props) {
  const insets = useSafeAreaInsets();
  const { height: winHeight } = useWindowDimensions();

  useEffect(() => {
    if (!visible) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!busy) onCancel();
      return true;
    });
    return () => sub.remove();
  }, [busy, onCancel, visible]);

  if (!visible) return null;

  const confirmBg = destructive ? theme.danger : theme.primary;
  // Maintain >= 4.5:1 button label contrast in both dark & light themes.
  const confirmTextColor =
    destructive && theme.mode === 'dark' ? '#140808' : '#FFFFFF';
  const maxPreviewHeight = Math.max(110, Math.min(220, Math.round(winHeight * 0.28)));

  return (
    <View
      style={[
        styles.overlayRoot,
        {
          paddingTop: Math.max(insets.top + 16, 20),
          paddingBottom: Math.max(insets.bottom + 16, 20),
        },
      ]}
      accessibilityViewIsModal
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="关闭确认对话框"
        style={[StyleSheet.absoluteFill, { backgroundColor: theme.overlay }]}
        onPress={busy ? undefined : onCancel}
      />

      <View
        style={[
          styles.card,
          {
            backgroundColor: theme.surface,
            borderColor: theme.border,
          },
        ]}
      >
        <View style={styles.titleRow}>
          <View
            style={[
              styles.iconBadge,
              { backgroundColor: destructive ? theme.dangerSoft : theme.warningSoft },
            ]}
          >
            <DshIcon
              name={destructive ? 'Trash' : 'Terminal'}
              size={18}
              color={destructive ? theme.danger : theme.warning}
            />
          </View>
          <Text style={[styles.title, { color: theme.text }]}>{title}</Text>
        </View>

        <Text style={[styles.description, { color: theme.textSecondary }]}>
          {description}
        </Text>

        {warningText ? (
          <View
            style={[
              styles.warningBox,
              {
                backgroundColor: destructive ? theme.dangerSoft : theme.warningSoft,
                borderColor: destructive ? theme.danger : theme.warning,
              },
            ]}
          >
            <Text
              style={[
                styles.warningText,
                { color: destructive ? theme.danger : theme.warning },
              ]}
            >
              {warningText}
            </Text>
          </View>
        ) : null}

        {previewText ? (
          <View
            style={[
              styles.previewWrap,
              {
                backgroundColor: theme.codeBg,
                borderColor: theme.codeBorder,
              },
            ]}
          >
            {previewMeta ? (
              <Text style={[styles.previewMeta, { color: theme.textMuted }]}>
                {previewMeta}
              </Text>
            ) : null}
            <ScrollView
              style={{ maxHeight: maxPreviewHeight }}
              nestedScrollEnabled
              showsVerticalScrollIndicator
            >
              <Text style={[styles.previewCode, { color: theme.text }]} selectable>
                {previewText}
              </Text>
            </ScrollView>
          </View>
        ) : null}

        <View style={styles.actions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={cancelLabel}
            accessibilityState={{ disabled: busy }}
            disabled={busy}
            onPress={onCancel}
            style={({ pressed }) => [
              styles.btn,
              {
                backgroundColor: theme.surfaceAlt,
                borderColor: theme.border,
                borderWidth: StyleSheet.hairlineWidth,
                opacity: busy ? 0.45 : pressed ? 0.72 : 1,
              },
            ]}
          >
            <Text style={[styles.btnText, { color: theme.text }]}>{cancelLabel}</Text>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={confirmLabel}
            accessibilityState={{ disabled: busy, busy }}
            disabled={busy}
            onPress={onConfirm}
            style={({ pressed }) => [
              styles.btn,
              {
                backgroundColor: confirmBg,
                opacity: busy ? 0.6 : pressed ? 0.8 : 1,
              },
            ]}
          >
            {busy ? (
              <ActivityIndicator size="small" color={confirmTextColor} />
            ) : (
              <Text style={[styles.btnText, { color: confirmTextColor }]}>
                {confirmLabel}
              </Text>
            )}
          </Pressable>
        </View>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  overlayRoot: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 120,
    elevation: 120,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 16,
  },
  card: {
    width: '100%',
    maxWidth: 420,
    borderRadius: 16,
    borderWidth: 1,
    padding: 16,
    elevation: 14,
    shadowColor: '#000',
    shadowOpacity: 0.28,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 8 },
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  iconBadge: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    flex: 1,
    fontSize: 16,
    lineHeight: 22,
    fontWeight: '700',
  },
  description: {
    fontSize: 14,
    lineHeight: 20,
    marginTop: 10,
  },
  warningBox: {
    marginTop: 10,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  warningText: {
    fontSize: 13,
    lineHeight: 19,
    fontWeight: '500',
  },
  previewWrap: {
    marginTop: 12,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 10,
  },
  previewMeta: {
    fontSize: 12,
    lineHeight: 17,
    marginBottom: 6,
    fontVariant: ['tabular-nums'],
  },
  previewCode: {
    fontSize: 13,
    lineHeight: 19,
    fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' }),
  },
  actions: {
    flexDirection: 'row',
    gap: 12,
    marginTop: 16,
  },
  btn: {
    flex: 1,
    minHeight: 48,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  btnText: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '600',
  },
});
