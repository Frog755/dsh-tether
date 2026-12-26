import React from 'react';
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { compactModelName, composerLayout } from '../../core/chatPresentation.ts';
import { DshIcon } from '../../components/DshIcon.tsx';
import { formatEffortLabel, getEffortColor } from '../../core/reasoningEffort.ts';
import { formatContextLimit } from '../../core/sync.ts';
import type { ImageAttachment } from '../../core/types.ts';
import type { AppTheme } from '../../theme.ts';
import { MAX_IMAGE_ATTACHMENTS } from './hooks/useAttachments.ts';

interface ChatComposerProps {
  theme: AppTheme;
  bottomInset: number;
  keyboardVisible: boolean;
  inputRef: React.RefObject<TextInput>;
  input: string;
  attachments: ImageAttachment[];
  uploadingFile: boolean;
  sending: boolean;
  stopping: boolean;
  isGenerating: boolean;
  contextLimit: number | null;
  modelLabel: string;
  modelPending: boolean;
  largeText: boolean;
  reasoningEffort?: string;
  onChangeText: (text: string) => void;
  onSelectionChange: (end: number) => void;
  onFocusInput: () => void;
  onToggleCommandPanel: () => void;
  onOpenContextLimit: () => void;
  onOpenModelPicker: () => void;
  onRemoveAttachment: (index: number) => void;
  onSend: () => void;
  onStop: () => void;
}

export const ChatComposer = React.memo(function ChatComposer({
  theme,
  bottomInset,
  keyboardVisible,
  inputRef,
  input,
  attachments,
  uploadingFile,
  sending,
  stopping,
  isGenerating,
  contextLimit,
  modelLabel,
  modelPending,
  largeText,
  reasoningEffort,
  onChangeText,
  onSelectionChange,
  onFocusInput,
  onToggleCommandPanel,
  onOpenContextLimit,
  onOpenModelPicker,
  onRemoveAttachment,
  onSend,
  onStop,
}: ChatComposerProps) {
  const { width, fontScale } = useWindowDimensions();
  const [focused, setFocused] = React.useState(false);
  const hasPayload = input.trim().length > 0 || attachments.length > 0;
  const { shortContext, shortEffort } = composerLayout(width, Math.max(fontScale, largeText ? 1.2 : 1), isGenerating && hasPayload);
  const effortLabel = formatEffortLabel(reasoningEffort);
  const effortColor = getEffortColor(reasoningEffort, theme.accent);

  const modelButton = (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ busy: modelPending }}
      accessibilityLabel={`选择模型，当前：${modelLabel}${effortLabel ? `，Reasoning Effort ${effortLabel}` : ''}`}
      onPress={onOpenModelPicker}
      style={({ pressed }) => [styles.modelHit, pressed && styles.pressed]}
    >
      <View style={[styles.modelPill, shortContext && { paddingHorizontal: 6, gap: 3 }, { backgroundColor: theme.surfaceAlt }]}>
        <Text style={[styles.modelPillName, { color: theme.text }]} numberOfLines={1}
          ellipsizeMode="middle">
          {compactModelName(modelLabel)}
        </Text>
        {effortLabel && (shortEffort
          ? <DshIcon name="Sparkles" size={14} color={theme.mode === 'dark' ? theme.reasoningEffortTextMax : effortColor} />
          : <Text numberOfLines={1} adjustsFontSizeToFit
              style={[styles.effortText, { color: theme.reasoningEffortTextMax }]}>{effortLabel}</Text>)}
        {modelPending ? <ActivityIndicator size={14} color={theme.accent} /> :
          !shortContext && <DshIcon name="ChevronDown" size={13} color={theme.textMuted} />}
      </View>
    </Pressable>
  );

  return (
    <View
      style={[
        styles.outer,
        {
          paddingBottom: keyboardVisible ? 8 : Math.max(bottomInset, 10),
        },
      ]}
    >
      {attachments.length > 0 || uploadingFile ? (
        <View style={styles.attachHeaderRow}>
          <ScrollView
            horizontal
            keyboardShouldPersistTaps="handled"
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.attachStrip}
          >
            {attachments.map((att, idx) => (
              <View
                key={`${att.uri}:${idx}`}
                style={[styles.attachThumbWrap, { borderColor: theme.border, backgroundColor: theme.surfaceAlt }]}
              >
                <Image source={{ uri: att.uri }} style={styles.attachThumb} />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`移除第 ${idx + 1} 张图片`}
                  onPress={() => onRemoveAttachment(idx)}
                  style={({ pressed }) => [styles.attachRemoveHit, pressed && styles.pressed]}
                >
                  <View style={styles.attachRemoveVisual}>
                    <DshIcon name="CloseBold" size={12} color="#FFFFFF" />
                  </View>
                </Pressable>
              </View>
            ))}
            {uploadingFile ? (
              <View style={[styles.attachUploading, { backgroundColor: theme.surfaceAlt, borderColor: theme.border }]}>
                <ActivityIndicator size="small" color={theme.accent} />
                <Text style={[styles.attachUploadingText, { color: theme.textSecondary }]}>
                  上传中...
                </Text>
              </View>
            ) : null}
          </ScrollView>
          {attachments.length > 0 ? (
            <View style={[styles.attachCountBadge, { backgroundColor: theme.surfaceAlt, borderColor: theme.border }]}>
              <Text style={[styles.attachCountText, { color: theme.textSecondary }]}>
                {attachments.length}/{MAX_IMAGE_ATTACHMENTS}
              </Text>
            </View>
          ) : null}
        </View>
      ) : null}

      <View
        style={[
          styles.composerCard,
          { backgroundColor: theme.elevated, borderColor: focused ? theme.accent : theme.border },
        ]}
      >
        <TextInput
          ref={inputRef}
          accessibilityLabel="消息输入框"
          style={[styles.composerInput, { color: theme.text }]}
          value={input}
          onChangeText={onChangeText}
          onFocus={() => { setFocused(true); onFocusInput(); }}
          onBlur={() => setFocused(false)}
          onSelectionChange={e => onSelectionChange(e.nativeEvent.selection.end)}
          multiline
          placeholder="输入消息"
          placeholderTextColor={theme.placeholder}
        />

        <View style={styles.composerFooter}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="添加附件与指令"
            onPress={onToggleCommandPanel}
            style={({ pressed }) => [styles.hit48, pressed && styles.pressed]}
          >
            <View style={[styles.plusCircleVisual, { backgroundColor: theme.surfaceAlt }]}>
              <DshIcon name="PlusComposer" size={22} color={theme.text} />
            </View>
          </Pressable>

          {modelButton}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={contextLimit ? `上下文上限 ${formatContextLimit(contextLimit)}` : '设置上下文长度上限'}
            onPress={onOpenContextLimit}
            style={({ pressed }) => [styles.contextBtn, pressed && styles.pressed]}
          >
            <Text numberOfLines={1} adjustsFontSizeToFit
              style={[styles.contextLabel, { color: contextLimit ? theme.accent : theme.textSecondary }]}>
              {contextLimit ? formatContextLimit(contextLimit) : shortContext ? '窗口' : '上下文'}
            </Text>
          </Pressable>
          <View style={styles.spacer} />

          {/* Always keep Stop accessible during active generation, even when user has typed draft text. */}
          {isGenerating ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="停止生成"
              accessibilityState={{ busy: stopping, disabled: stopping }}
              disabled={stopping}
              onPress={onStop}
              style={({ pressed }) => [styles.hit48, pressed && styles.pressed]}
            >
              <View style={[styles.ctrlVisual, { backgroundColor: theme.danger, opacity: stopping ? 0.6 : 1 }]}>
                {stopping ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <DshIcon name="Stop" size={16} color="#FFFFFF" />
                )}
              </View>
            </Pressable>
          ) : null}

          {!isGenerating || hasPayload ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={modelPending ? '等待模型切换完成' : '发送消息'}
              accessibilityState={{ disabled: modelPending || sending || !hasPayload, busy: sending }}
              disabled={modelPending || sending || !hasPayload}
              onPress={onSend}
              style={({ pressed }) => [styles.hit48, pressed && styles.pressed]}
            >
              <View
                style={[
                  styles.ctrlVisual,
                  {
                    backgroundColor: theme.accent,
                    opacity: modelPending || sending || !hasPayload ? 0.42 : 1,
                  },
                ]}
              >
                {sending ? (
                  <ActivityIndicator size="small" color={theme.accentText} />
                ) : (
                  <DshIcon name="ArrowUp" size={20} color={theme.accentText} />
                )}
              </View>
            </Pressable>
          ) : null}
        </View>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  outer: {
    paddingHorizontal: 12,
    paddingTop: 6,
  },
  attachHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingBottom: 8,
    gap: 8,
  },
  attachStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingRight: 4,
  },
  attachThumbWrap: {
    width: 68,
    height: 68,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    position: 'relative',
  },
  attachThumb: {
    width: 68,
    height: 68,
  },
  attachRemoveHit: {
    position: 'absolute',
    top: 0,
    right: 0,
    paddingLeft: 16,
    paddingBottom: 16,
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  attachRemoveVisual: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: 'rgba(0, 0, 0, 0.72)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  attachUploading: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 44,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  attachUploadingText: {
    fontSize: 12,
    lineHeight: 17,
  },
  attachCountBadge: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 10,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  attachCountText: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
  },
  composerCard: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 22,
    paddingHorizontal: 6,
    paddingTop: 8,
    paddingBottom: 4,
  },
  composerInput: {
    minHeight: 44,
    maxHeight: 144,
    fontSize: 16,
    lineHeight: 24,
    paddingHorizontal: 10,
    paddingVertical: 6,
    textAlignVertical: 'top',
  },
  composerFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 48,
    gap: 0,
  },
  hit48: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: {
    opacity: 0.65,
  },
  plusCircleVisual: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  contextBtn: {
    minHeight: 48, minWidth: 48, maxWidth: 70, paddingHorizontal: 5,
    alignItems: 'center', justifyContent: 'center',
  },
  contextLabel: { fontSize: 13, lineHeight: 18, fontWeight: '600' },
  spacer: { flexGrow: 1 },
  modelHit: {
    minHeight: 48, minWidth: 48, maxWidth: 198, flexShrink: 1, justifyContent: 'center',
  },
  modelPill: {
    minHeight: 36, flexDirection: 'row', alignItems: 'center', gap: 5,
    borderRadius: 18, paddingHorizontal: 10, paddingVertical: 4,
  },
  modelPillName: { flexShrink: 1, fontSize: 14, lineHeight: 20, fontWeight: '600' },
  effortText: { maxWidth: 63, fontSize: 12, lineHeight: 18, fontWeight: '600' },
  ctrlVisual: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
