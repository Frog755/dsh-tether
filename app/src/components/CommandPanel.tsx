import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useState } from 'react';
import {
  BackHandler,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import Animated, {
  Easing,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { CommandEntry, SkillEntry } from '../core/types.ts';
import type { AppTheme } from '../theme.ts';
import type { OverlayHandle } from './AnchoredMenu.tsx';
import { DshIcon } from './DshIcon.tsx';
import type { DshIconName } from './dshIconsData.ts';

interface Props {
  theme: AppTheme;
  commands: CommandEntry[];
  skills: SkillEntry[];
  originalImage: boolean;
  onToggleOriginalImage: (original: boolean) => void;
  onTakePhoto: () => void;
  onPickMedia: () => void;
  onPickFile: () => void;
  onSelectSlash: (name: string) => void;
  onVisibilityChange?: (open: boolean) => void;
}

const KNOWN_CMD_META: Record<
  string,
  { label?: string; icon: DshIconName }
> = {
  compact: { label: '压缩', icon: 'Reload' },
  permission: { label: '权限', icon: 'ShieldCheck' },
  permissions: { label: '权限', icon: 'ShieldCheck' },
  export: { label: '下载日志', icon: 'Download' },
  clear: { label: '清空', icon: 'Trash' },
  feedback: { label: '反馈', icon: 'Chat' },
  help: { label: '帮助', icon: 'Sparkles' },
  model: { label: '模型', icon: 'Sparkles' },
  plan: { label: '规划', icon: 'Edit' },
  goal: { label: '目标', icon: 'CheckCircle' },
};

const OPEN_SPRING = {
  damping: 26,
  stiffness: 380,
  mass: 0.85,
  overshootClamping: false,
} as const;

const CLOSE_TIMING = {
  duration: 135,
  easing: Easing.out(Easing.cubic),
} as const;

/**
 * Zero-latency UI-thread composer command panel (`+` button).
 * Controlled imperatively via ref so opening/closing NEVER re-renders ChatScreen.
 */
export const CommandPanel = React.memo(
  forwardRef<OverlayHandle, Props>(function CommandPanel(
    {
      theme,
      commands,
      skills,
      originalImage,
      onToggleOriginalImage,
      onTakePhoto,
      onPickMedia,
      onPickFile,
      onSelectSlash,
      onVisibilityChange,
    },
    ref,
  ) {
    const insets = useSafeAreaInsets();
    const progress = useSharedValue(0);
    const openFlag = useSharedValue(0);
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
      progress.value = withSpring(1, OPEN_SPRING);
      setOpenState(true);
    }, [openFlag, progress, setOpenState]);

    const close = useCallback(() => {
      if (openFlag.value === 0) return;
      openFlag.value = 0;
      progress.value = withTiming(0, CLOSE_TIMING, finished => {
        if (finished && openFlag.value === 0) {
          runOnJS(setOpenState)(false);
        }
      });
    }, [openFlag, progress, setOpenState]);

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
      opacity: interpolate(progress.value, [0, 1], [0, 0.28]),
    }));

    const cardStyle = useAnimatedStyle(() => {
      const p = progress.value;
      return {
        opacity: interpolate(p, [0, 0.28, 1], [0, 0.92, 1]),
        transform: [
          { translateX: interpolate(p, [0, 1], [-8, 0]) },
          { translateY: interpolate(p, [0, 1], [22, 0]) },
          { scale: interpolate(p, [0, 1], [0.93, 1]) },
        ],
      };
    });

    const segBg = theme.mode === 'dark' ? '#2A2C32' : '#F2F2F7';
    const segActiveBg = theme.mode === 'dark' ? '#3B3E47' : '#FFFFFF';

    const renderQualityToggle = () => (
      <View style={[styles.segTrack, { backgroundColor: segBg }]}>
        <Pressable
          style={[styles.segPill, originalImage && { backgroundColor: segActiveBg }]}
          onPress={() => onToggleOriginalImage(true)}
        >
          <Text
            style={[
              styles.segText,
              {
                color: originalImage ? theme.text : theme.textMuted,
                fontWeight: originalImage ? '700' : '500',
              },
            ]}
          >
            原图
          </Text>
        </Pressable>
        <Pressable
          style={[styles.segPill, !originalImage && { backgroundColor: segActiveBg }]}
          onPress={() => onToggleOriginalImage(false)}
        >
          <Text
            style={[
              styles.segText,
              {
                color: !originalImage ? theme.text : theme.textMuted,
                fontWeight: !originalImage ? '700' : '500',
              },
            ]}
          >
            压缩
          </Text>
        </Pressable>
      </View>
    );

    return (
      <View style={styles.overlayRoot} pointerEvents={interactive ? 'auto' : 'none'}>
        <Animated.View style={[styles.backdrop, backdropStyle]}>
          <Pressable style={StyleSheet.absoluteFill} onPress={close} />
        </Animated.View>

        <Animated.View
          style={[
            styles.card,
            {
              bottom: Math.max(insets.bottom, 10) + 124,
              backgroundColor: theme.elevated,
              borderColor: theme.menuBorder,
            },
            cardStyle,
          ]}
        >
          <ScrollView
            style={styles.scroll}
            contentContainerStyle={styles.scrollContent}
            showsVerticalScrollIndicator
            keyboardShouldPersistTaps="handled"
            nestedScrollEnabled
          >
            {/* Section 1: 手机原生功能 (添加) */}
            <Text style={[styles.sectionHeader, { color: theme.textMuted }]}>添加</Text>

            <Pressable
              accessibilityLabel="拍照"
              style={({ pressed }) => [
                styles.row,
                { borderBottomColor: theme.menuHairline },
                pressed && styles.pressed,
              ]}
              onPress={() => {
                close();
                onTakePhoto();
              }}
            >
              <View style={styles.rowIconWrap}>
                <DshIcon name="Camera" size={20} color={theme.menuItemText} />
              </View>
              <Text style={[styles.rowTitle, { color: theme.menuItemText }]}>拍照</Text>
              <View style={{ flex: 1 }} />
              {renderQualityToggle()}
            </Pressable>

            <Pressable
              accessibilityLabel="添加媒体"
              style={({ pressed }) => [
                styles.row,
                { borderBottomColor: theme.menuHairline },
                pressed && styles.pressed,
              ]}
              onPress={() => {
                close();
                onPickMedia();
              }}
            >
              <View style={styles.rowIconWrap}>
                <DshIcon name="ImageSquare" size={20} color={theme.menuItemText} />
              </View>
              <Text style={[styles.rowTitle, { color: theme.menuItemText }]}>添加媒体</Text>
              <View style={{ flex: 1 }} />
              {renderQualityToggle()}
            </Pressable>

            <Pressable
              accessibilityLabel="添加文件"
              style={({ pressed }) => [styles.row, styles.rowLast, pressed && styles.pressed]}
              onPress={() => {
                close();
                onPickFile();
              }}
            >
              <View style={styles.rowIconWrap}>
                <DshIcon name="PaperclipAttach" size={20} color={theme.menuItemText} />
              </View>
              <Text style={[styles.rowTitle, { color: theme.menuItemText }]}>添加文件</Text>
              <Text style={[styles.rowDesc, { color: theme.textMuted }]} numberOfLines={1}>
                从手机里选择文件
              </Text>
            </Pressable>

            {/* Section 2: 电脑原生与自定义指令 */}
            <View style={[styles.sectionDivider, { backgroundColor: theme.divider }]} />
            <View style={styles.sectionHeaderRow}>
              <Text style={[styles.sectionHeader, { color: theme.textMuted }]}>指令</Text>
              <Text style={[styles.sectionCount, { color: theme.textMuted }]}>{commands.length}</Text>
            </View>

            {commands.length === 0 ? (
              <Text style={[styles.emptyHint, { color: theme.textMuted }]}>
                正在同步电脑端斜杠指令...
              </Text>
            ) : (
              commands.map((cmd, idx) => {
                const meta = KNOWN_CMD_META[cmd.name.toLowerCase()];
                return (
                  <Pressable
                    key={cmd.definitionId || `cmd:${cmd.name}:${idx}`}
                    style={({ pressed }) => [
                      styles.row,
                      idx === commands.length - 1
                        ? styles.rowLast
                        : { borderBottomColor: theme.divider },
                      pressed && styles.pressed,
                    ]}
                    onPress={() => {
                      close();
                      onSelectSlash(cmd.name);
                    }}
                  >
                    <View style={styles.rowIconWrap}>
                      <DshIcon
                        name={meta?.icon ?? 'Terminal'}
                        size={18}
                        color={theme.textSecondary}
                      />
                    </View>
                    {meta?.label ? (
                      <>
                        <Text style={[styles.rowTitle, { color: theme.text }]}>{meta.label}</Text>
                        <Text style={[styles.rowCmdSlug, { color: theme.textMuted }]}>/{cmd.name}</Text>
                      </>
                    ) : (
                      <Text style={[styles.rowTitle, { color: theme.text }]}>/{cmd.name}</Text>
                    )}
                    {cmd.description ? (
                      <Text style={[styles.rowDesc, { color: theme.textMuted }]} numberOfLines={1}>
                        {cmd.description}
                      </Text>
                    ) : null}
                  </Pressable>
                );
              })
            )}

            {/* Section 3: 电脑斜杠可调用的全部 Skill */}
            <View style={[styles.sectionDivider, { backgroundColor: theme.divider }]} />
            <View style={styles.sectionHeaderRow}>
              <Text style={[styles.sectionHeader, { color: theme.textMuted }]}>技能 (Skills)</Text>
              <Text style={[styles.sectionCount, { color: theme.textMuted }]}>{skills.length}</Text>
            </View>

            {skills.length === 0 ? (
              <Text style={[styles.emptyHint, { color: theme.textMuted }]}>
                当前工作区暂无可调用的 Skill
              </Text>
            ) : (
              skills.map((skill, idx) => (
                <Pressable
                  key={`skill:${skill.name}:${idx}`}
                  style={({ pressed }) => [
                    styles.row,
                    idx === skills.length - 1
                      ? styles.rowLast
                      : { borderBottomColor: theme.divider },
                    pressed && styles.pressed,
                  ]}
                  onPress={() => {
                    close();
                    onSelectSlash(skill.name);
                  }}
                >
                  <View style={styles.rowIconWrap}>
                    <DshIcon name="Sparkles" size={17} color={theme.accent} />
                  </View>
                  <Text style={[styles.rowTitle, { color: theme.text }]} numberOfLines={1}>
                    /{skill.name}
                  </Text>
                  {skill.description || skill.whenToUse ? (
                    <Text style={[styles.rowDesc, { color: theme.textMuted }]} numberOfLines={1}>
                      {skill.description || skill.whenToUse}
                    </Text>
                  ) : null}
                </Pressable>
              ))
            )}
          </ScrollView>
        </Animated.View>
      </View>
    );
  }),
);

const styles = StyleSheet.create({
  overlayRoot: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 55,
    elevation: 55,
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#000000',
  },
  card: {
    position: 'absolute',
    left: 12,
    right: 12,
    maxHeight: 420,
    borderRadius: 22,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    elevation: 14,
  },
  scroll: {
    maxHeight: 420,
  },
  scrollContent: {
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 14,
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 2,
  },
  sectionHeader: {
    fontSize: 12,
    fontWeight: '600',
    paddingHorizontal: 4,
    paddingVertical: 4,
  },
  sectionCount: {
    fontSize: 11.5,
    fontWeight: '600',
    paddingHorizontal: 4,
  },
  sectionDivider: {
    height: StyleSheet.hairlineWidth,
    marginVertical: 8,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 44,
    paddingHorizontal: 4,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  rowLast: {
    borderBottomWidth: 0,
  },
  rowIconWrap: {
    width: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowTitle: {
    fontSize: 14.5,
    fontWeight: '600',
    flexShrink: 0,
  },
  rowCmdSlug: {
    fontSize: 12.5,
    fontWeight: '500',
    flexShrink: 0,
  },
  rowDesc: {
    flex: 1,
    fontSize: 12.5,
    textAlign: 'right',
    marginLeft: 8,
  },
  emptyHint: {
    fontSize: 12.5,
    paddingHorizontal: 6,
    paddingVertical: 8,
  },
  segTrack: {
    flexDirection: 'row',
    borderRadius: 10,
    padding: 2,
    gap: 2,
  },
  segPill: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
  },
  segText: {
    fontSize: 12,
  },
  pressed: {
    opacity: 0.6,
  },
});
