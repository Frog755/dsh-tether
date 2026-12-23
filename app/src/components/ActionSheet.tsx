import React, { useEffect, useState } from 'react';
import {
  Modal,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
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
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <TouchableOpacity
        activeOpacity={1}
        style={[styles.backdrop, { backgroundColor: theme.overlay }]}
        onPress={onClose}
      >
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
      </TouchableOpacity>
    </Modal>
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

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={[styles.centerBackdrop, { backgroundColor: theme.overlay }]}>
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
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'flex-end', padding: 12 },
  sheet: { borderWidth: 1, borderRadius: 18, overflow: 'hidden' },
  header: { paddingHorizontal: 18, paddingVertical: 14, borderBottomWidth: StyleSheet.hairlineWidth },
  title: { fontSize: 16, fontWeight: '700' },
  actionRow: { paddingHorizontal: 18, paddingVertical: 14 },
  cancelRow: { paddingVertical: 14, alignItems: 'center', borderTopWidth: StyleSheet.hairlineWidth },
  centerBackdrop: { flex: 1, justifyContent: 'center', padding: 20 },
  promptCard: { borderWidth: 1, borderRadius: 16, padding: 18 },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15 },
  promptActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 16 },
  promptBtn: { paddingHorizontal: 16, paddingVertical: 10 },
});
