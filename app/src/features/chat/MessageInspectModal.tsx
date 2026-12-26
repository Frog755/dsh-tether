import React from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { DshIcon } from '../../components/DshIcon.tsx';
import type { AppTheme } from '../../theme.ts';
import type { DraftConflictState, MessageInspectState } from './types.ts';

interface MessageInspectModalProps {
  theme: AppTheme;
  state: MessageInspectState | null;
  onCopy: (text: string, label: string) => void;
  onClose: () => void;
}

export const MessageInspectModal = React.memo(function MessageInspectModal({
  theme,
  state,
  onCopy,
  onClose,
}: MessageInspectModalProps) {
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();

  if (!state) return null;

  const isMarkdown = state.mode === 'markdown';
  const rawText = state.item.text;
  const sheetMaxHeight = Math.max(260, Math.round(height * 0.72));

  return (
    <View
      style={[
        styles.overlayRoot,
        { paddingTop: insets.top + 24, paddingBottom: Math.max(insets.bottom, 16) },
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="关闭弹窗"
        style={[StyleSheet.absoluteFill, { backgroundColor: theme.overlay }]}
        onPress={onClose}
      />
      <View
        style={[
          styles.sheet,
          {
            backgroundColor: theme.surface,
            borderColor: theme.border,
            maxHeight: sheetMaxHeight,
          },
        ]}
      >
        <View style={[styles.header, { borderBottomColor: theme.divider }]}>
          <Text style={[styles.title, { color: theme.text }]}>
            {isMarkdown ? 'Markdown 源码' : '选择文本'}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭"
            onPress={onClose}
            style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}
          >
            <DshIcon name="CloseBold" size={18} color={theme.textSecondary} />
          </Pressable>
        </View>

        <ScrollView
          style={styles.bodyScroll}
          contentContainerStyle={styles.bodyContent}
          keyboardShouldPersistTaps="handled"
        >
          {isMarkdown ? (
            <Text
              selectable
              style={[
                styles.codeText,
                {
                  color: theme.text,
                  backgroundColor: theme.codeBg,
                  borderColor: theme.codeBorder,
                },
              ]}
            >
              {rawText}
            </Text>
          ) : Platform.OS === 'android' ? (
            // Read-only multiline TextInput provides reliable partial text selection handles on Android.
            <TextInput
              accessibilityLabel="可选择的消息正文"
              value={rawText}
              multiline
              editable={false}
              selectTextOnFocus={false}
              scrollEnabled={false}
              style={[styles.selectText, { color: theme.text }]}
            />
          ) : (
            <Text selectable style={[styles.selectText, { color: theme.text }]}>
              {rawText}
            </Text>
          )}
        </ScrollView>

        <View style={[styles.footer, { borderTopColor: theme.divider }]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={isMarkdown ? '复制 Markdown 源码' : '复制全文'}
            onPress={() => {
              onCopy(rawText, isMarkdown ? '已复制 Markdown 源码' : '已复制全文');
              onClose();
            }}
            style={({ pressed }) => [
              styles.footerBtn,
              { backgroundColor: theme.accent, borderColor: theme.accent, flex: 1 },
              pressed && styles.pressed,
            ]}
          >
            <DshIcon name="Copy" size={16} color={theme.accentText} />
            <Text style={[styles.footerBtnText, { color: theme.accentText }]}>
              {isMarkdown ? '复制源码' : '复制全文'}
            </Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
});

interface SessionInfoSheetProps {
  visible: boolean;
  theme: AppTheme;
  title: string;
  hostLabel: string;
  workspacePath?: string;
  sessionId: string;
  isDraft?: boolean;
  modelLabel: string;
  connStatusText: string;
  onCopySessionId: () => void;
  onReconnect: () => void;
  onClose: () => void;
}

export const SessionInfoSheet = React.memo(function SessionInfoSheet({
  visible,
  theme,
  title,
  hostLabel,
  workspacePath,
  sessionId,
  isDraft,
  modelLabel,
  connStatusText,
  onCopySessionId,
  onReconnect,
  onClose,
}: SessionInfoSheetProps) {
  const insets = useSafeAreaInsets();
  if (!visible) return null;

  return (
    <View style={[styles.overlayRoot, { paddingBottom: Math.max(insets.bottom, 16) }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="关闭会话信息"
        style={[StyleSheet.absoluteFill, { backgroundColor: theme.overlay }]}
        onPress={onClose}
      />
      <View style={[styles.sheet, { backgroundColor: theme.surface, borderColor: theme.border }]}>
        <View style={[styles.header, { borderBottomColor: theme.divider }]}>
          <Text style={[styles.title, { color: theme.text }]}>会话信息</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭"
            onPress={onClose}
            style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}
          >
            <DshIcon name="CloseBold" size={18} color={theme.textSecondary} />
          </Pressable>
        </View>

        <View style={styles.infoList}>
          <View style={styles.infoRow}>
            <Text style={[styles.infoLabel, { color: theme.textMuted }]}>标题</Text>
            <Text style={[styles.infoValue, { color: theme.text }]} numberOfLines={2}>
              {title}
            </Text>
          </View>
          <View style={styles.infoRow}>
            <Text style={[styles.infoLabel, { color: theme.textMuted }]}>宿主</Text>
            <Text style={[styles.infoValue, { color: theme.text }]} numberOfLines={1}>
              {hostLabel}
            </Text>
          </View>
          {workspacePath ? (
            <View style={styles.infoRow}>
              <Text style={[styles.infoLabel, { color: theme.textMuted }]}>工作区</Text>
              <Text style={[styles.infoValue, { color: theme.text }]} numberOfLines={2}>
                {workspacePath}
              </Text>
            </View>
          ) : null}
          <View style={styles.infoRow}>
            <Text style={[styles.infoLabel, { color: theme.textMuted }]}>模型</Text>
            <Text style={[styles.infoValue, { color: theme.text }]} numberOfLines={1}>
              {modelLabel}
            </Text>
          </View>
          <View style={styles.infoRow}>
            <Text style={[styles.infoLabel, { color: theme.textMuted }]}>同步状态</Text>
            <Text style={[styles.infoValue, { color: theme.text }]} numberOfLines={1}>
              {connStatusText}
            </Text>
          </View>
          {!isDraft ? (
            <View style={styles.infoRow}>
              <Text style={[styles.infoLabel, { color: theme.textMuted }]}>会话 ID</Text>
              <Text
                selectable
                style={[styles.infoValueMono, { color: theme.textSecondary }]}
                numberOfLines={1}
              >
                {sessionId}
              </Text>
            </View>
          ) : null}
        </View>

        <View style={[styles.footer, { borderTopColor: theme.divider }]}>
          {!isDraft ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="复制会话 ID"
              onPress={() => {
                onCopySessionId();
                onClose();
              }}
              style={({ pressed }) => [
                styles.footerBtn,
                { backgroundColor: theme.surfaceAlt, borderColor: theme.border, flex: 1 },
                pressed && styles.pressed,
              ]}
            >
              <DshIcon name="Copy" size={16} color={theme.text} />
              <Text style={[styles.footerBtnText, { color: theme.text }]}>复制 ID</Text>
            </Pressable>
          ) : null}

          {!isDraft ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="重新连接同步"
              onPress={() => {
                onReconnect();
                onClose();
              }}
              style={({ pressed }) => [
                styles.footerBtn,
                { backgroundColor: theme.accent, borderColor: theme.accent, flex: 1 },
                pressed && styles.pressed,
              ]}
            >
              <DshIcon name="Reload" size={16} color={theme.accentText} />
              <Text style={[styles.footerBtnText, { color: theme.accentText }]}>重新连接</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    </View>
  );
});

interface DraftConflictModalProps {
  theme: AppTheme;
  conflict: DraftConflictState | null;
  onReplace: () => void;
  onAppend: () => void;
  onClose: () => void;
}

export const DraftConflictModal = React.memo(function DraftConflictModal({
  theme,
  conflict,
  onReplace,
  onAppend,
  onClose,
}: DraftConflictModalProps) {
  const insets = useSafeAreaInsets();
  if (!conflict) return null;

  return (
    <View style={[styles.overlayRoot, { paddingBottom: Math.max(insets.bottom, 16) }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="取消编辑冲突弹窗"
        style={[StyleSheet.absoluteFill, { backgroundColor: theme.overlay }]}
        onPress={onClose}
      />
      <View style={[styles.sheet, { backgroundColor: theme.surface, borderColor: theme.border }]}>
        <View style={[styles.header, { borderBottomColor: theme.divider }]}>
          <Text style={[styles.title, { color: theme.text }]}>输入框已有未发送内容</Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭"
            onPress={onClose}
            style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}
          >
            <DshIcon name="CloseBold" size={18} color={theme.textSecondary} />
          </Pressable>
        </View>

        <View style={styles.conflictBody}>
          <Text style={[styles.conflictDesc, { color: theme.textSecondary }]}>
            恢复失败消息到输入框时，如何处理当前正在编辑的内容？
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="追加到当前草稿末尾"
            onPress={onAppend}
            style={({ pressed }) => [
              styles.conflictAction,
              { backgroundColor: theme.accent },
              pressed && styles.pressed,
            ]}
          >
            <Text style={[styles.footerBtnText, { color: theme.accentText }]}>追加到当前内容末尾</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="覆盖当前输入框内容"
            onPress={onReplace}
            style={({ pressed }) => [
              styles.conflictAction,
              { backgroundColor: theme.dangerSoft, borderColor: theme.danger, borderWidth: 1 },
              pressed && styles.pressed,
            ]}
          >
            <Text style={[styles.footerBtnText, { color: theme.danger }]}>覆盖当前输入框内容</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="取消"
            onPress={onClose}
            style={({ pressed }) => [
              styles.conflictAction,
              { backgroundColor: theme.surfaceAlt },
              pressed && styles.pressed,
            ]}
          >
            <Text style={[styles.footerBtnText, { color: theme.text }]}>取消</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  overlayRoot: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 85,
    elevation: 85,
    justifyContent: 'flex-end',
    paddingHorizontal: 12,
  },
  sheet: {
    borderRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  header: {
    minHeight: 52,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingLeft: 18,
    paddingRight: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: {
    fontSize: 16,
    lineHeight: 22,
    fontWeight: '700',
  },
  closeBtn: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bodyScroll: {
    flexGrow: 0,
  },
  bodyContent: {
    padding: 16,
  },
  codeText: {
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    fontSize: 13,
    lineHeight: 20,
    padding: 12,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  selectText: {
    fontSize: 16,
    lineHeight: 25,
    padding: 0,
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  footerBtn: {
    minHeight: 48,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  footerBtnText: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: '600',
  },
  infoList: {
    padding: 16,
    gap: 12,
  },
  infoRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
  },
  infoLabel: {
    width: 68,
    fontSize: 13,
    lineHeight: 20,
  },
  infoValue: {
    flex: 1,
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '500',
  },
  infoValueMono: {
    flex: 1,
    fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace',
    fontSize: 12,
    lineHeight: 18,
  },
  conflictBody: {
    padding: 16,
    gap: 10,
  },
  conflictDesc: {
    fontSize: 14,
    lineHeight: 21,
    marginBottom: 4,
  },
  conflictAction: {
    minHeight: 48,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  pressed: {
    opacity: 0.7,
  },
});
