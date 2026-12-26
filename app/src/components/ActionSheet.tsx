import { useEffect, useRef, useState } from 'react';
import {
  BackHandler,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { UI, type AppTheme } from '../theme.ts';
import { SessionMenu } from './SessionMenu.tsx';
import type { MenuRect } from '../core/sessionMenu.ts';
import { DshIcon } from './DshIcon.tsx';
import { DSH_ICONS, type DshIconName } from './dshIconsData.ts';

export interface SheetAction {
  label: string;
  sublabel?: string;
  icon?: string;
  destructive?: boolean;
  onPress: () => void;
}

export function ActionSheetModal({
  anchor,
  edgeToEdge,
  visible,
  title,
  subtitle,
  actions,
  theme,
  onClose,
}: {
  anchor?: MenuRect;
  edgeToEdge?: boolean;
  visible: boolean;
  title?: string;
  subtitle?: string;
  actions: SheetAction[];
  theme: AppTheme;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const triggeredRef = useRef(false);

  useEffect(() => {
    if (visible) {
      triggeredRef.current = false;
    }
  }, [visible]);

  useEffect(() => {
    if (!visible) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => sub.remove();
  }, [onClose, visible]);

  if (!visible) return null;

  const bottomPad = Math.max(insets.bottom, 12);
  const topPad = Math.max(insets.top, 12);
  const sheetMaxHeight = Math.max(220, Math.min(windowHeight * 0.82, windowHeight - topPad - bottomPad - 16));

  const content = (
    <>
      {title ? (
        <View style={[styles.header, { borderBottomColor: theme.divider }]}>
          <Text style={[styles.title, { color: theme.text }]} numberOfLines={2}>
            {title}
          </Text>
          {subtitle ? (
            <Text style={[styles.subtitle, { color: theme.textMuted }]} numberOfLines={2}>
              {subtitle}
            </Text>
          ) : null}
        </View>
      ) : null}

      <ScrollView
        style={styles.actionsScroll}
        bounces={false}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        {actions.map((action, idx) => {
          const iconColor = action.destructive ? theme.danger : theme.textSecondary;
          return (
            <Pressable
              key={`${action.label}-${idx}`}
              accessibilityRole="button"
              accessibilityLabel={action.sublabel ? `${action.label}，${action.sublabel}` : action.label}
              style={({ pressed }) => [
                styles.actionRow,
                    action.destructive && { borderTopColor: theme.border, borderTopWidth: 1, marginTop: 4 },
                idx < actions.length - 1
                  ? { borderBottomColor: theme.divider, borderBottomWidth: StyleSheet.hairlineWidth }
                  : null,
                pressed && { backgroundColor: theme.surfaceAlt },
              ]}
              onPress={() => {
                if (triggeredRef.current) return;
                triggeredRef.current = true;
                onClose();
                action.onPress();
              }}
            >
              {action.icon ? (
                action.icon in DSH_ICONS ? (
                  <View style={styles.actionIconWrap}>
                    <DshIcon
                      name={action.icon as DshIconName}
                      size={UI.iconSize}
                      color={iconColor}
                    />
                  </View>
                ) : (
                  <View style={styles.actionIconWrap}>
                    <Ionicons
                      name={action.icon as keyof typeof Ionicons.glyphMap}
                      size={UI.iconSize}
                      color={iconColor}
                    />
                  </View>
                )
              ) : null}
              <View style={styles.actionCopy}>
                <Text
                  style={[
                    styles.actionLabel,
                    { color: action.destructive ? theme.danger : theme.text },
                  ]}
                >
                  {action.label}
                </Text>
                {action.sublabel ? (
                  <Text style={[styles.actionSublabel, { color: theme.textMuted }]}>
                    {action.sublabel}
                  </Text>
                ) : null}
              </View>
            </Pressable>
          );
        })}
      </ScrollView>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="取消"
        style={({ pressed }) => [
          styles.cancelRow,
          {
            borderTopColor: theme.border,
            backgroundColor: pressed ? theme.border : theme.surfaceAlt,
          },
        ]}
        onPress={onClose}
      >
        <Text style={[styles.cancelLabel, { color: theme.textSecondary }]}>取消</Text>
      </Pressable>
    </>
  );

  if (anchor) {
    return (
      <SessionMenu anchor={anchor} edgeToEdge={edgeToEdge} theme={theme} onClose={onClose}>
        {content}
      </SessionMenu>
    );
  }

  return (
    <View
      style={[
        styles.overlayRoot,
        styles.backdrop,
        { paddingTop: topPad, paddingBottom: bottomPad },
      ]}
      accessibilityViewIsModal
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="关闭操作菜单"
        style={[StyleSheet.absoluteFill, { backgroundColor: theme.overlay }]}
        onPress={onClose}
      />
      <View
        style={[
          styles.sheet,
          {
            maxHeight: sheetMaxHeight,
            backgroundColor: theme.surface,
            borderColor: theme.border,
          },
        ]}
      >
        {content}
      </View>
    </View>
  );
}

export function TextPromptModal({
  visible,
  title,
  placeholder,
  initialValue = '',
  confirmLabel = '保存',
  theme,
  onConfirm,
  onClose,
}: {
  visible: boolean;
  title: string;
  placeholder?: string;
  initialValue?: string;
  confirmLabel?: string;
  theme: AppTheme;
  onConfirm: (value: string) => void;
  onClose: () => void;
}) {
  const [value, setValue] = useState(initialValue);

  useEffect(() => {
    if (visible) setValue(initialValue);
  }, [initialValue, visible]);

  useEffect(() => {
    if (!visible) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => sub.remove();
  }, [onClose, visible]);

  if (!visible) return null;

  const trimmed = value.trim();
  const canSubmit = trimmed.length > 0;

  const handleConfirm = () => {
    if (!canSubmit) return;
    onConfirm(trimmed);
  };

  return (
    <KeyboardAvoidingView
      style={[styles.overlayRoot, styles.centerBackdrop]}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      accessibilityViewIsModal
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="关闭输入框"
        style={[StyleSheet.absoluteFill, { backgroundColor: theme.overlay }]}
        onPress={onClose}
      />
      <View style={[styles.promptCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
        <Text style={[styles.promptTitle, { color: theme.text }]}>{title}</Text>
        <TextInput
          accessibilityLabel={title}
          style={[
            styles.input,
            { backgroundColor: theme.bg, color: theme.text, borderColor: theme.border },
          ]}
          value={value}
          onChangeText={setValue}
          placeholder={placeholder}
          placeholderTextColor={theme.placeholder}
          returnKeyType="done"
          onSubmitEditing={handleConfirm}
          autoFocus
        />
        <View style={styles.promptActions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="取消"
            onPress={onClose}
            style={({ pressed }) => [
              styles.promptBtn,
              { backgroundColor: pressed ? theme.surfaceAlt : 'transparent' },
            ]}
          >
            <Text style={[styles.promptBtnText, { color: theme.textSecondary }]}>取消</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={confirmLabel}
            accessibilityState={{ disabled: !canSubmit }}
            disabled={!canSubmit}
            style={({ pressed }) => [
              styles.promptBtn,
              {
                backgroundColor: theme.accent,
                opacity: !canSubmit ? 0.42 : pressed ? 0.8 : 1,
              },
            ]}
            onPress={handleConfirm}
          >
            <Text style={[styles.promptBtnText, { color: theme.accentText, fontWeight: '600' }]}>
              {confirmLabel}
            </Text>
          </Pressable>
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  overlayRoot: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 200,
    elevation: 200,
  },
  backdrop: {
    justifyContent: 'flex-end',
    paddingHorizontal: 12,
  },
  sheet: {
    borderWidth: 1,
    borderRadius: UI.radius.card,
    overflow: 'hidden',
  },
  header: {
    paddingHorizontal: UI.pagePadding,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: {
    ...UI.typography.sectionTitle,
    fontWeight: '700',
  },
  subtitle: {
    ...UI.typography.meta,
    marginTop: 2,
  },
  actionsScroll: {
    flexGrow: 0,
  },
  actionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 52,
    paddingHorizontal: UI.pagePadding,
    paddingVertical: 12,
    gap: 12,
  },
  actionIconWrap: {
    width: 24,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  actionCopy: {
    flex: 1,
    minWidth: 0,
  },
  actionLabel: {
    ...UI.typography.menu,
    fontWeight: '600',
  },
  actionSublabel: {
    ...UI.typography.meta,
    marginTop: 2,
  },
  cancelRow: {
    minHeight: 52,
    alignItems: 'center',
    justifyContent: 'center',
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  cancelLabel: {
    ...UI.typography.primaryButton,
  },
  centerBackdrop: {
    justifyContent: 'center',
    padding: 20,
  },
  promptCard: {
    borderWidth: 1,
    borderRadius: UI.radius.card,
    padding: UI.pagePadding,
  },
  promptTitle: {
    ...UI.typography.pageTitle,
    marginBottom: 12,
  },
  input: {
    minHeight: UI.hit,
    borderWidth: 1,
    borderRadius: UI.radius.control,
    paddingHorizontal: 12,
    paddingVertical: 10,
    ...UI.typography.input,
  },
  promptActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 8,
    marginTop: 16,
  },
  promptBtn: {
    minHeight: UI.hit,
    minWidth: 72,
    paddingHorizontal: 16,
    borderRadius: UI.radius.control,
    alignItems: 'center',
    justifyContent: 'center',
  },
  promptBtnText: {
    ...UI.typography.primaryButton,
    fontWeight: '500',
  },
});
