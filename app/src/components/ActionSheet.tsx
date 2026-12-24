import React, { useEffect, useState } from 'react';
import {
  BackHandler,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { AppTheme } from '../theme.ts';

export interface SheetAction {
  label: string;
  sublabel?: string;
  icon?: string;
  destructive?: boolean;
  onPress: () => void;
}

export function ActionSheetModal({
  visible,
  title,
  subtitle,
  actions,
  theme,
  onClose,
}: {
  visible: boolean;
  title?: string;
  subtitle?: string;
  actions: SheetAction[];
  theme: AppTheme;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();

  useEffect(() => {
    if (!visible) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => sub.remove();
  }, [onClose, visible]);

  if (!visible) return null;

  return (
    <View style={[styles.overlayRoot, styles.backdrop, { paddingBottom: Math.max(insets.bottom, 12) }]}>
      <Pressable
        style={[StyleSheet.absoluteFill, { backgroundColor: theme.overlay }]}
        onPress={onClose}
      />
      <View style={[styles.sheet, { backgroundColor: theme.surface, borderColor: theme.border }]}>
        {title ? (
          <View style={[styles.header, { borderBottomColor: theme.divider }]}>
            <Text style={[styles.title, { color: theme.text }]} numberOfLines={1}>
              {title}
            </Text>
            {subtitle ? (
              <Text style={{ color: theme.textMuted, fontSize: 12, marginTop: 2 }} numberOfLines={1}>
                {subtitle}
              </Text>
            ) : null}
          </View>
        ) : null}
        {actions.map((action, idx) => (
          <TouchableOpacity
            key={idx}
            style={[
              styles.actionRow,
              idx < actions.length - 1 ? { borderBottomColor: theme.divider, borderBottomWidth: StyleSheet.hairlineWidth } : null,
            ]}
            onPress={() => {
              onClose();
              action.onPress();
            }}
          >
            <Text
              style={{
                color: action.destructive ? theme.danger : theme.text,
                fontSize: 15,
                fontWeight: '600',
              }}
            >
              {action.label}
            </Text>
            {action.sublabel ? (
              <Text style={{ color: theme.textMuted, fontSize: 12, marginTop: 2 }}>{action.sublabel}</Text>
            ) : null}
          </TouchableOpacity>
        ))}
        <TouchableOpacity
          style={[styles.cancelRow, { borderTopColor: theme.border, backgroundColor: theme.surfaceAlt }]}
          onPress={onClose}
        >
          <Text style={{ color: theme.textSecondary, fontSize: 15, fontWeight: '600' }}>取消</Text>
        </TouchableOpacity>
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

  return (
    <KeyboardAvoidingView
      style={[styles.overlayRoot, styles.centerBackdrop]}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
    >
      <Pressable
        style={[StyleSheet.absoluteFill, { backgroundColor: theme.overlay }]}
        onPress={onClose}
      />
      <View style={[styles.promptCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
        <Text style={[styles.title, { color: theme.text, marginBottom: 12 }]}>{title}</Text>
        <TextInput
          style={[styles.input, { backgroundColor: theme.bg, color: theme.text, borderColor: theme.border }]}
          value={value}
          onChangeText={setValue}
          placeholder={placeholder}
          placeholderTextColor={theme.textMuted}
          autoFocus
        />
        <View style={styles.promptActions}>
          <TouchableOpacity onPress={onClose} style={styles.promptBtn}>
            <Text style={{ color: theme.textMuted, fontSize: 14 }}>取消</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.promptBtn, { backgroundColor: theme.accent, borderRadius: 10 }]}
            onPress={() => {
              const trimmed = value.trim();
              if (trimmed) onConfirm(trimmed);
            }}
          >
            <Text style={{ color: theme.accentText, fontSize: 14, fontWeight: '700' }}>{confirmLabel}</Text>
          </TouchableOpacity>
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
  backdrop: { justifyContent: 'flex-end', paddingHorizontal: 12, paddingTop: 12 },
  sheet: { borderWidth: 1, borderRadius: 18, overflow: 'hidden' },
  header: { paddingHorizontal: 18, paddingVertical: 14, borderBottomWidth: StyleSheet.hairlineWidth },
  title: { fontSize: 16, fontWeight: '700' },
  actionRow: { paddingHorizontal: 18, paddingVertical: 14 },
  cancelRow: { paddingVertical: 14, alignItems: 'center', borderTopWidth: StyleSheet.hairlineWidth },
  centerBackdrop: { justifyContent: 'center', padding: 20 },
  promptCard: { borderWidth: 1, borderRadius: 16, padding: 18 },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15 },
  promptActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 16 },
  promptBtn: { paddingHorizontal: 16, paddingVertical: 10 },
});
