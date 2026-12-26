import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useState } from 'react';
import {
  BackHandler,
  Keyboard,
  Pressable,
  SectionList,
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
import type { CommandEntry, SkillEntry } from '../core/types.ts';
import { UI, type AppTheme } from '../theme.ts';
import type { OverlayHandle } from './AnchoredMenu.tsx';
import { DshIcon } from './DshIcon.tsx';
import type { DshIconName } from './dshIconsData.ts';

interface Props {
  theme: AppTheme;
  commands: CommandEntry[];
  isDraft: boolean;
  skills: SkillEntry[];
  originalImage: boolean;
  onToggleOriginalImage: (original: boolean) => void;
  onTakePhoto: () => void;
  onPickMedia: () => void;
  onPickFile: () => void;
  onSelectSlash: (name: string) => void;
  onVisibilityChange?: (open: boolean) => void;
}

type PanelTab = 'commands' | 'skills';

type PanelListItem =
  | { kind: 'command'; key: string; command: CommandEntry }
  | { kind: 'skill'; key: string; skill: SkillEntry };

interface PanelSection {
  key: 'commands' | 'skills';
  title: string;
  count: number;
  data: PanelListItem[];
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

const OPEN_TIMING = {
  duration: UI.motion.sheetEnterMs,
  easing: Easing.out(Easing.cubic),
} as const;

const CLOSE_TIMING = {
  duration: UI.motion.sheetExitMs,
  easing: Easing.out(Easing.cubic),
} as const;

/**
 * Composer command, attachment, and skill overlay panel (`+` button).
 * Controlled imperatively via ref to avoid re-rendering parent chat views on toggle.
 */
export const CommandPanel = React.memo(
  forwardRef<OverlayHandle, Props>(function CommandPanel(
    {
      theme,
      commands,
      isDraft,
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
    const reducedMotion = useReducedMotion();
    const progress = useSharedValue(0);
    const openFlag = useSharedValue(0);
    const epochSV = useSharedValue(0);
    const [interactive, setInteractive] = useState(false);
    const sheet = useComposerSheet(interactive);
    const [activeTab, setActiveTab] = useState<PanelTab>('commands');
    const [query, setQuery] = useState('');

    const setOpenState = useCallback(
      (next: boolean) => {
        setInteractive(next);
        if (!next) setQuery('');
        onVisibilityChange?.(next);
      },
      [onVisibilityChange],
    );

    const open = useCallback(() => {
      if (openFlag.value === 1) return;
      openFlag.value = 1;
      epochSV.value += 1;
      progress.value = reducedMotion ? 1 : withTiming(1, OPEN_TIMING);
      setOpenState(true);
    }, [epochSV, openFlag, progress, reducedMotion, setOpenState]);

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
      opacity: interpolate(progress.value, [0, 1], [0, 0.28]),
    }));

    const cardStyle = useAnimatedStyle(() => {
      const p = progress.value;
      if (reducedMotion) {
        return { opacity: p };
      }
      return {
        opacity: interpolate(p, [0, 0.28, 1], [0, 0.94, 1]),
        transform: [
          { translateY: interpolate(p, [0, 1], [20, 0]) },
          { scale: interpolate(p, [0, 1], [0.97, 1]) },
        ],
      };
    }, [reducedMotion]);

    const normalizedQuery = query.trim().toLowerCase();

    const sections = useMemo<PanelSection[]>(() => {
      const matchedCommands: PanelListItem[] = commands
        .filter(cmd => {
          if (!normalizedQuery) return true;
          const meta = KNOWN_CMD_META[cmd.name.toLowerCase()];
          const haystack = `${cmd.name} ${meta?.label ?? ''} ${cmd.description ?? ''}`.toLowerCase();
          return haystack.includes(normalizedQuery);
        })
        .map((command, idx) => ({
          kind: 'command' as const,
          key: command.definitionId || `cmd:${command.name}:${idx}`,
          command,
        }));

      const matchedSkills: PanelListItem[] = skills
        .filter(skill => {
          if (!normalizedQuery) return true;
          const haystack = `${skill.name} ${skill.description ?? ''} ${skill.whenToUse ?? ''}`.toLowerCase();
          return haystack.includes(normalizedQuery);
        })
        .map((skill, idx) => ({
          kind: 'skill' as const,
          key: `skill:${skill.name}:${idx}`,
          skill,
        }));

      if (normalizedQuery) {
        const result: PanelSection[] = [];
        if (matchedCommands.length > 0) {
          result.push({
            key: 'commands',
            title: '指令',
            count: matchedCommands.length,
            data: matchedCommands,
          });
        }
        if (matchedSkills.length > 0) {
          result.push({
            key: 'skills',
            title: '技能',
            count: matchedSkills.length,
            data: matchedSkills,
          });
        }
        return result;
      }

      if (activeTab === 'commands') {
        return matchedCommands.length > 0
          ? [{ key: 'commands', title: '指令', count: matchedCommands.length, data: matchedCommands }]
          : [];
      }
      return matchedSkills.length > 0
        ? [{ key: 'skills', title: '技能', count: matchedSkills.length, data: matchedSkills }]
        : [];
    }, [activeTab, commands, normalizedQuery, skills]);

    const triggerAction = useCallback(
      (action: () => void) => {
        if (openFlag.value !== 1) return;
        close();
        action();
      },
      [close, openFlag],
    );

    const handleSelectItem = useCallback(
      (name: string) => {
        if (openFlag.value !== 1) return;
        close();
        onSelectSlash(name);
      },
      [close, onSelectSlash, openFlag],
    );

    const renderSectionHeader = useCallback(
      ({ section }: { section: PanelSection }) => {
        if (!normalizedQuery) return null;
        return (
          <View style={[styles.sectionHeaderRow, { backgroundColor: theme.elevated }]}>
            <Text style={[styles.sectionHeaderText, { color: theme.textMuted }]}>
              {section.title}
            </Text>
            <Text style={[styles.sectionCountText, { color: theme.textMuted }]}>
              {section.count}
            </Text>
          </View>
        );
      },
      [normalizedQuery, theme.elevated, theme.textMuted],
    );

    const renderItem = useCallback(
      ({ item, index, section }: { item: PanelListItem; index: number; section: PanelSection }) => {
        const isLast = index === section.data.length - 1;
        if (item.kind === 'command') {
          const cmd = item.command;
          const meta = KNOWN_CMD_META[cmd.name.toLowerCase()];
          const accessibilityText = meta?.label
            ? `${meta.label}，/${cmd.name}${cmd.description ? `，${cmd.description}` : ''}`
            : `/${cmd.name}${cmd.description ? `，${cmd.description}` : ''}`;
          return (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={accessibilityText}
              style={({ pressed }) => [
                styles.listRow,
                !isLast && {
                  borderBottomColor: theme.divider,
                  borderBottomWidth: StyleSheet.hairlineWidth,
                },
                pressed && { backgroundColor: theme.surfaceAlt },
              ]}
              onPress={() => handleSelectItem(cmd.name)}
            >
              <View style={styles.rowIconWrap}>
                <DshIcon
                  name={meta?.icon ?? 'Terminal'}
                  size={18}
                  color={theme.textSecondary}
                />
              </View>
              <View style={styles.rowCopy}>
                <View style={styles.rowTitleLine}>
                  <Text style={[styles.rowTitle, { color: theme.text }]} numberOfLines={1}>
                    {meta?.label ? meta.label : `/${cmd.name}`}
                  </Text>
                  {meta?.label ? (
                    <Text style={[styles.rowSlug, { color: theme.textMuted }]} numberOfLines={1}>
                      /{cmd.name}
                    </Text>
                  ) : null}
                </View>
                {cmd.description ? (
                  <Text style={[styles.rowDesc, { color: theme.textMuted }]} numberOfLines={1}>
                    {cmd.description}
                  </Text>
                ) : null}
              </View>
            </Pressable>
          );
        }

        const skill = item.skill;
        const desc = skill.description || skill.whenToUse;
        return (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`技能 /${skill.name}${desc ? `，${desc}` : ''}`}
            style={({ pressed }) => [
              styles.listRow,
              !isLast && {
                borderBottomColor: theme.divider,
                borderBottomWidth: StyleSheet.hairlineWidth,
              },
              pressed && { backgroundColor: theme.surfaceAlt },
            ]}
            onPress={() => handleSelectItem(skill.name)}
          >
            <View style={styles.rowIconWrap}>
              <DshIcon name="Sparkles" size={18} color={theme.accent} />
            </View>
            <View style={styles.rowCopy}>
              <Text style={[styles.rowTitle, { color: theme.text }]} numberOfLines={1}>
                /{skill.name}
              </Text>
              {desc ? (
                <Text style={[styles.rowDesc, { color: theme.textMuted }]} numberOfLines={1}>
                  {desc}
                </Text>
              ) : null}
            </View>
          </Pressable>
        );
      },
      [handleSelectItem, theme.accent, theme.divider, theme.surfaceAlt, theme.text, theme.textMuted, theme.textSecondary],
    );

    const keyExtractor = useCallback((item: PanelListItem) => item.key, []);

    const listEmpty = useMemo(() => {
      const msg = normalizedQuery
        ? '没有找到匹配的指令或技能'
        : activeTab === 'commands'
          ? '正在同步电脑端斜杠指令…'
          : '当前工作区暂无可调用的技能';
      return (
        <View style={styles.emptyWrap}>
          <Text style={[styles.emptyHint, { color: theme.textMuted }]}>{msg}</Text>
        </View>
      );
    }, [activeTab, normalizedQuery, theme.textMuted]);

    const attachmentsOnly = isDraft && !commands.length && !skills.length;
    const segBg = theme.surfaceAlt;
    const segActiveBg = theme.surface;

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
            accessibilityLabel="关闭命令面板"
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
              height: attachmentsOnly ? undefined : sheet.bounds.maxHeight,
              backgroundColor: theme.elevated,
              borderColor: theme.menuBorder,
            },
            cardStyle,
          ]}
        >
          {/* Attachment actions */}
          <View style={[styles.topSection, sheet.searching && { display: 'none' }]}>
            <Text style={[styles.topLabel, { color: theme.textMuted }]}>添加附件</Text>
            <View style={styles.attachGrid}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="相机拍照"
                style={({ pressed }) => [
                  styles.attachTile,
                  {
                    backgroundColor: pressed ? theme.border : theme.surfaceAlt,
                    borderColor: theme.divider,
                  },
                ]}
                onPress={() => triggerAction(onTakePhoto)}
              >
                <DshIcon name="Camera" size={20} color={theme.menuItemText} />
                <Text style={[styles.attachTileText, { color: theme.menuItemText }]}>相机</Text>
              </Pressable>

              <Pressable
                accessibilityRole="button"
                accessibilityLabel="选择图片"
                style={({ pressed }) => [
                  styles.attachTile,
                  {
                    backgroundColor: pressed ? theme.border : theme.surfaceAlt,
                    borderColor: theme.divider,
                  },
                ]}
                onPress={() => triggerAction(onPickMedia)}
              >
                <DshIcon name="ImageSquare" size={20} color={theme.menuItemText} />
                <Text style={[styles.attachTileText, { color: theme.menuItemText }]}>图片</Text>
              </Pressable>

              <Pressable
                accessibilityRole="button"
                accessibilityLabel="选择文件"
                style={({ pressed }) => [
                  styles.attachTile,
                  {
                    backgroundColor: pressed ? theme.border : theme.surfaceAlt,
                    borderColor: theme.divider,
                  },
                ]}
                onPress={() => triggerAction(onPickFile)}
              >
                <DshIcon name="PaperclipAttach" size={20} color={theme.menuItemText} />
                <Text style={[styles.attachTileText, { color: theme.menuItemText }]}>文件</Text>
              </Pressable>
            </View>

            {/* Single global image quality selector */}
            <View style={styles.qualityRow}>
              <Text style={[styles.qualityLabel, { color: theme.textSecondary }]}>图片质量</Text>
              <View
                style={[styles.segTrack, { backgroundColor: segBg, borderColor: theme.divider }]}
                accessibilityRole="radiogroup"
                accessibilityLabel="图片质量"
              >
                <Pressable
                  accessibilityRole="radio"
                  accessibilityLabel="原图"
                  accessibilityState={{ selected: originalImage, checked: originalImage }}
                  style={[
                    styles.segPill,
                    originalImage && { backgroundColor: segActiveBg },
                  ]}
                  onPress={() => onToggleOriginalImage(true)}
                >
                  <Text
                    style={[
                      styles.segText,
                      {
                        color: originalImage ? theme.text : theme.textMuted,
                        fontWeight: originalImage ? '600' : '400',
                      },
                    ]}
                  >
                    原图
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="radio"
                  accessibilityLabel="压缩"
                  accessibilityState={{ selected: !originalImage, checked: !originalImage }}
                  style={[
                    styles.segPill,
                    !originalImage && { backgroundColor: segActiveBg },
                  ]}
                  onPress={() => onToggleOriginalImage(false)}
                >
                  <Text
                    style={[
                      styles.segText,
                      {
                        color: !originalImage ? theme.text : theme.textMuted,
                        fontWeight: !originalImage ? '600' : '400',
                      },
                    ]}
                  >
                    压缩
                  </Text>
                </Pressable>
              </View>
            </View>
          </View>

          <View style={[styles.divider, { backgroundColor: theme.divider }]} />

          {attachmentsOnly ? (
            <View style={styles.tabsRow}>
              <Text style={{ color: theme.textSecondary, flex: 1, alignSelf: 'center', paddingVertical: 12 }}>
                发送第一条消息后，可查看会话指令和技能
              </Text>
              <Pressable accessibilityRole="button" accessibilityLabel="关闭附件" onPress={close} style={styles.clearBtn}>
                <DshIcon name="CloseBold" size={16} color={theme.textMuted} />
              </Pressable>
            </View>
          ) : <>
            {/* Tabs + Search */}
            <View style={styles.tabsRow} accessibilityRole="tablist">
              <Pressable
                accessibilityRole="tab"
                accessibilityLabel={`指令，${commands.length}项`}
                accessibilityState={{ selected: activeTab === 'commands' }}
                style={[
                  styles.tabBtn,
                  activeTab === 'commands' && {
                    borderBottomColor: theme.accent,
                    borderBottomWidth: 2,
                  },
                ]}
                onPress={() => setActiveTab('commands')}
              >
                <Text
                  style={[
                    styles.tabText,
                    { color: activeTab === 'commands' ? theme.accent : theme.textMuted },
                  ]}
                >
                  指令 ({commands.length})
                </Text>
              </Pressable>

              <Pressable
                accessibilityRole="tab"
                accessibilityLabel={`技能，${skills.length}项`}
                accessibilityState={{ selected: activeTab === 'skills' }}
                style={[
                  styles.tabBtn,
                  activeTab === 'skills' && {
                    borderBottomColor: theme.accent,
                    borderBottomWidth: 2,
                  },
                ]}
                onPress={() => setActiveTab('skills')}
              >
                <Text
                  style={[
                    styles.tabText,
                    { color: activeTab === 'skills' ? theme.accent : theme.textMuted },
                  ]}
                >
                  技能 ({skills.length})
                </Text>
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel="关闭附件与指令" onPress={close}
                style={({ pressed }) => [styles.clearBtn, { marginLeft: 'auto', opacity: pressed ? 0.55 : 1 }]}>
                <DshIcon name="CloseBold" size={16} color={theme.textMuted} />
              </Pressable>
            </View>

            <View style={styles.searchWrap}>
              <View
                style={[
                  styles.searchField,
                  { backgroundColor: theme.surfaceAlt, borderColor: theme.divider },
                ]}
              >
                <DshIcon name="MagnifyingGlassSearch" size={16} color={theme.textMuted} />
                <TextInput
                  accessibilityLabel="搜索指令或技能"
                  style={[styles.searchInput, { color: theme.text }]}
                  value={query}
                  onChangeText={setQuery}
                  placeholder="搜索指令或技能"
                  placeholderTextColor={theme.placeholder}
                  autoCorrect={false}
                  autoCapitalize="none"
                  returnKeyType="search"
                />
                {query.length > 0 ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="清空搜索"
                    style={styles.clearBtn}
                    onPress={() => setQuery('')}
                  >
                    <DshIcon name="CloseBold" size={14} color={theme.textMuted} />
                  </Pressable>
                ) : null}
              </View>
            </View>

            {/* Virtualized commands & skills list */}
            <SectionList
              sections={sections}
              keyExtractor={keyExtractor}
              renderItem={renderItem}
              renderSectionHeader={renderSectionHeader}
              ListEmptyComponent={listEmpty}
              style={styles.list}
              contentContainerStyle={styles.listContent}
              stickySectionHeadersEnabled={false}
              showsVerticalScrollIndicator={false}
              keyboardDismissMode="on-drag"
              keyboardShouldPersistTaps="handled"
              nestedScrollEnabled
              initialNumToRender={10}
              maxToRenderPerBatch={10}
              windowSize={5}
            />
          </>}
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
    width: '96%',
    maxWidth: 580,
    alignSelf: 'center',
    borderRadius: UI.radius.sheet,
    borderWidth: 1,
    overflow: 'hidden',
    elevation: 14,
  },
  topSection: {
    paddingHorizontal: UI.pagePadding,
    paddingTop: 14,
    paddingBottom: 10,
  },
  topLabel: {
    ...UI.typography.meta,
    fontWeight: '600',
    marginBottom: 8,
  },
  attachGrid: {
    flexDirection: 'row',
    gap: 8,
  },
  attachTile: {
    flex: 1,
    minHeight: 56,
    borderRadius: UI.radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingVertical: 8,
  },
  attachTileText: {
    ...UI.typography.secondary,
    fontWeight: '600',
  },
  qualityRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: UI.hit,
    marginTop: 8,
  },
  qualityLabel: {
    ...UI.typography.secondary,
    fontWeight: '500',
  },
  segTrack: {
    flexDirection: 'row',
    borderRadius: UI.radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 3,
    gap: 2,
  },
  segPill: {
    minHeight: 48,
    minWidth: 56,
    paddingHorizontal: 12,
    borderRadius: UI.radius.small,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segText: {
    ...UI.typography.secondary,
  },
  divider: {
    height: StyleSheet.hairlineWidth,
  },
  tabsRow: {
    flexDirection: 'row',
    paddingHorizontal: UI.pagePadding,
    gap: 16,
  },
  tabBtn: {
    minHeight: UI.hit,
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  tabText: {
    ...UI.typography.sectionTitle,
  },
  searchWrap: {
    paddingHorizontal: UI.pagePadding,
    paddingTop: 4,
    paddingBottom: 8,
  },
  searchField: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: UI.hit,
    borderRadius: UI.radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    paddingLeft: 12,
    paddingRight: 4,
    gap: 8,
  },
  searchInput: {
    flex: 1,
    minHeight: 44,
    ...UI.typography.menu,
    paddingVertical: 8,
  },
  clearBtn: {
    width: UI.hit,
    height: UI.hit,
    alignItems: 'center',
    justifyContent: 'center',
  },
  list: {
    flexShrink: 1,
  },
  listContent: {
    paddingHorizontal: UI.pagePadding,
    paddingBottom: 12,
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 8,
    paddingBottom: 4,
  },
  sectionHeaderText: {
    ...UI.typography.meta,
    fontWeight: '600',
  },
  sectionCountText: {
    ...UI.typography.meta,
  },
  listRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 52,
    paddingHorizontal: 8,
    paddingVertical: 8,
    borderRadius: UI.radius.small,
    gap: 10,
  },
  rowIconWrap: {
    width: 24,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  rowCopy: {
    flex: 1,
    minWidth: 0,
  },
  rowTitleLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  rowTitle: {
    ...UI.typography.menu,
    fontWeight: '600',
    flexShrink: 1,
  },
  rowSlug: {
    ...UI.typography.meta,
    flexShrink: 0,
  },
  rowDesc: {
    ...UI.typography.secondary,
    marginTop: 1,
  },
  emptyWrap: {
    paddingVertical: 20,
    alignItems: 'center',
  },
  emptyHint: {
    ...UI.typography.secondary,
    textAlign: 'center',
  },
});
