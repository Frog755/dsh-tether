import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  BackHandler,
  Keyboard,
  FlatList,
  Pressable,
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
import type { ModelInfo, ModelSelection, ProviderModels } from '../core/types.ts';
import { UI, type AppTheme } from '../theme.ts';
import type { OverlayHandle } from './AnchoredMenu.tsx';
import { DshIcon } from './DshIcon.tsx';
import { ProviderIcon } from './ProviderIcon.tsx';
import { formatEffortLabel } from '../core/reasoningEffort.ts';
import { ReasoningEffortSlider } from './ReasoningEffortSlider.tsx';

const OPEN_TIMING = {
  duration: UI.motion.sheetEnterMs,
  easing: Easing.out(Easing.cubic),
} as const;

const CLOSE_TIMING = {
  duration: UI.motion.sheetExitMs,
  easing: Easing.out(Easing.cubic),
} as const;

type ListRow =
  | { kind: 'header'; key: string; title: string; provider: string }
  | { kind: 'model'; key: string; model: ModelInfo; meta: string; isLastInGroup: boolean };

interface Props {
  theme: AppTheme;
  providers: ProviderModels[];
  selected: ModelSelection | null;
  defaultSelection: ModelSelection | null;
  pending: boolean;
  failure: { selection: ModelSelection | null; reason: string } | null;
  onSelect: (selection: ModelSelection | null) => void;
  onVisibilityChange?: (open: boolean) => void;
}

const DefaultRow = React.memo(function DefaultRow({
  isSelected,
  defaultSelection,
  theme,
  onPick,
}: {
  isSelected: boolean;
  defaultSelection: ModelSelection | null;
  theme: AppTheme;
  onPick: () => void;
}) {
  const defaultSummary = defaultSelection
    ? `${defaultSelection.provider}/${defaultSelection.model}${
        defaultSelection.reasoningEffort
          ? ` · ${formatEffortLabel(defaultSelection.reasoningEffort)}`
          : ''
      }`
    : '';
  return (
    <View style={[styles.defaultWrap, { borderBottomColor: theme.divider }]}>
      <Pressable
        accessibilityRole="radio"
        accessibilityLabel={defaultSummary ? `跟随宿主默认，${defaultSummary}` : '跟随宿主默认'}
        accessibilityState={{ checked: isSelected, selected: isSelected }}
        style={({ pressed }) => [
          styles.modelRow,
          isSelected && { backgroundColor: theme.accentSoft },
          pressed && styles.pressed,
        ]}
        onPress={onPick}
      >
        <ProviderIcon provider="default" displayName="默认" size={28} />
        <View style={styles.modelCopy}>
          <Text
            style={[
              styles.modelName,
              { color: isSelected ? theme.accent : theme.text },
            ]}
            numberOfLines={1}
          >
            跟随宿主默认
          </Text>
          {defaultSummary ? (
            <Text style={[styles.modelMeta, { color: theme.textMuted }]} numberOfLines={2}>
              {defaultSummary}
            </Text>
          ) : null}
        </View>
        {isSelected ? <DshIcon name="Check" size={18} color={theme.accent} /> : null}
      </Pressable>
    </View>
  );
});

const HeaderRow = React.memo(function HeaderRow({
  provider,
  title,
  textSecondary,
}: {
  provider: string;
  title: string;
  textSecondary: string;
}) {
  return (
    <View style={styles.groupTitleRow}>
      <ProviderIcon provider={provider} displayName={title} size={18} />
      <Text style={[styles.groupTitle, { color: textSecondary }]} numberOfLines={1}>
        {title}
      </Text>
    </View>
  );
});

const ModelRow = React.memo(function ModelRow({
  model,
  meta,
  displayName,
  isActive,
  isHostDefault,
  isLastInGroup,
  theme,
  onPick,
}: {
  model: ModelInfo;
  meta: string;
  displayName: string | undefined;
  isActive: boolean;
  isHostDefault: boolean;
  isLastInGroup: boolean;
  theme: AppTheme;
  onPick: (model: ModelInfo) => void;
}) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={`${model.name}，${model.provider}，${meta}${isHostDefault ? '，当前宿主默认' : ''}`}
      accessibilityState={{ checked: isActive, selected: isActive }}
      style={({ pressed }) => [
        styles.modelRow,
        !isLastInGroup && !isActive && {
          borderBottomColor: theme.divider,
          borderBottomWidth: StyleSheet.hairlineWidth,
        },
        isActive && { backgroundColor: theme.accentSoft },
        pressed && styles.pressed,
      ]}
      onPress={() => onPick(model)}
    >
      <ProviderIcon
        provider={model.provider}
        displayName={displayName}
        modelId={model.id}
        modelName={model.name}
        size={28}
      />
      <View style={styles.modelCopy}>
        <Text
          style={[
            styles.modelName,
            { color: isActive ? theme.accent : theme.text },
          ]}
          numberOfLines={2}
        >
          {model.name}
        </Text>
        <Text style={[styles.modelMeta, { color: theme.textMuted }]} numberOfLines={2}>
          {meta}
        </Text>
      </View>
      {isActive ? (
        <DshIcon name="Check" size={18} color={theme.accent} />
      ) : isHostDefault ? (
        <View style={[styles.defaultBadge, { backgroundColor: theme.surfaceAlt }]}>
          <Text style={[styles.defaultBadgeText, { color: theme.textMuted }]}>宿主默认</Text>
        </View>
      ) : null}
    </Pressable>
  );
});

/**
 * Model and reasoning effort overlay sheet.
 * Controlled imperatively via ref to avoid parent screen re-renders on toggle,
 * and activates slider animation only while open.
 */
export const ModelPickerModal = React.memo(
  forwardRef<OverlayHandle, Props>(function ModelPickerModal(
    {
      theme,
      providers,
      selected,
      defaultSelection,
      pending,
      failure,
      onSelect,
      onVisibilityChange,
    },
    ref,
  ) {
    const reducedMotion = useReducedMotion();
    const [query, setQuery] = useState('');
    const [interactive, setInteractive] = useState(false);
    const sheet = useComposerSheet(interactive);

    const progress = useSharedValue(0);
    const openFlag = useSharedValue(0);
    const epochSV = useSharedValue(0);

    const notifyOpen = useCallback(
      (next: boolean) => {
        setInteractive(next);
        if (!next) {
          setQuery('');
        }
        onVisibilityChange?.(next);
      },
      [onVisibilityChange],
    );

    const open = useCallback(() => {
      if (openFlag.value === 1) return;
      openFlag.value = 1;
      epochSV.value += 1;
      if (reducedMotion) {
        progress.value = 1;
        setInteractive(true);
        onVisibilityChange?.(true);
        return;
      }
      progress.value = withTiming(1, OPEN_TIMING);
      setInteractive(true);
      onVisibilityChange?.(true);
    }, [epochSV, onVisibilityChange, openFlag, progress, reducedMotion]);

    const close = useCallback(() => {
      if (openFlag.value === 0) return;
      Keyboard.dismiss();
      openFlag.value = 0;
      const closeEpoch = epochSV.value + 1;
      epochSV.value = closeEpoch;
      if (reducedMotion) {
        progress.value = 0;
        notifyOpen(false);
        return;
      }
      progress.value = withTiming(0, CLOSE_TIMING, finished => {
        if (finished && openFlag.value === 0 && epochSV.value === closeEpoch) {
          runOnJS(notifyOpen)(false);
        }
      });
    }, [epochSV, notifyOpen, openFlag, progress, reducedMotion]);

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

    const effectiveSelection = selected ?? defaultSelection;

    const activeModelInfo: ModelInfo | undefined = useMemo(() => {
      if (!effectiveSelection) return undefined;
      for (const p of providers) {
        if (p.provider !== effectiveSelection.provider) continue;
        const found = p.models.find(m => m.id === effectiveSelection.model);
        if (found) return found;
      }
      return undefined;
    }, [effectiveSelection, providers]);

    const availableEfforts = useMemo(() => {
      return activeModelInfo?.reasoningEfforts && activeModelInfo.reasoningEfforts.length > 0
        ? activeModelInfo.reasoningEfforts
        : [];
    }, [activeModelInfo]);

    const currentEffort = effectiveSelection?.reasoningEffort;

    const currentSummaryLabel = useMemo(() => {
      if (!effectiveSelection) return '';
      const name = activeModelInfo?.name || effectiveSelection.model;
      return `${name} · ${effectiveSelection.provider}${selected === null ? '（默认）' : ''}`;
    }, [activeModelInfo?.name, effectiveSelection, selected]);

    const handlePickEffort = useCallback(
      (effort: string | undefined) => {
        if (openFlag.value !== 1 || !effectiveSelection) return;
        onSelect({
          provider: effectiveSelection.provider,
          model: effectiveSelection.model,
          ...(effort ? { reasoningEffort: effort } : {}),
        });
      },
      [effectiveSelection, onSelect, openFlag],
    );

    const handlePickModel = useCallback(
      (model: ModelInfo) => {
        if (openFlag.value !== 1) return;
        Keyboard.dismiss();
        setQuery('');
        const supported = model.reasoningEfforts;
        let nextEffort: string | undefined;
        if (supported && supported.length > 0) {
          if (currentEffort && supported.includes(currentEffort)) {
            nextEffort = currentEffort;
          } else if (
            model.defaultReasoningEffort &&
            supported.includes(model.defaultReasoningEffort)
          ) {
            nextEffort = model.defaultReasoningEffort;
          }
          // When no defaultReasoningEffort is declared, preserve default semantics (undefined).
        }
        onSelect({
          provider: model.provider,
          model: model.id,
          ...(nextEffort ? { reasoningEffort: nextEffort } : {}),
        });
      },
      [currentEffort, onSelect, openFlag],
    );

    const handlePickDefault = useCallback(() => {
      if (openFlag.value !== 1) return;
      Keyboard.dismiss();
      onSelect(null);
    }, [onSelect, openFlag]);

    const normalizedQuery = query.trim().toLowerCase();

    const rows = useMemo<ListRow[]>(() => {
      const out: ListRow[] = [];
      for (const p of providers) {
        const matched = normalizedQuery
          ? p.models.filter(m =>
              `${p.displayName} ${p.provider} ${m.name} ${m.id}`
                .toLowerCase()
                .includes(normalizedQuery),
            )
          : p.models;
        if (matched.length === 0) continue;
        out.push({
          kind: 'header',
          key: `hdr:${p.provider}`,
          title: p.displayName,
          provider: p.provider,
        });
        matched.forEach((m, idx) => {
          const meta = [
            m.id,
            m.inputModalities?.includes('image') ? '视觉' : '',
            m.reasoningEfforts?.length ? m.reasoningEfforts.map(formatEffortLabel).join('/') : '',
          ].filter(Boolean).join(' · ');
          out.push({
            kind: 'model',
            key: `m:${m.provider}:${m.id}`,
            model: m,
            meta,
            isLastInGroup: idx === matched.length - 1,
          });
        });
      }
      return out;
    }, [normalizedQuery, providers]);

    const providerDisplayNames = useMemo(
      () => new Map(providers.map(provider => [provider.provider, provider.displayName])),
      [providers],
    );

    const keyExtractor = useCallback((item: ListRow) => item.key, []);

    const renderItem = useCallback(
      ({ item }: { item: ListRow }) => {
        if (item.kind === 'header') {
          return (
            <HeaderRow
              provider={item.provider}
              title={item.title}
              textSecondary={theme.textSecondary}
            />
          );
        }
        const m = item.model;
        // Explicitly selected model gets active check; host default gets a subtle tag when following default.
        const isActive =
          selected !== null && selected.provider === m.provider && selected.model === m.id;
        const isHostDefault =
          selected === null &&
          defaultSelection?.provider === m.provider &&
          defaultSelection?.model === m.id;
        return (
          <ModelRow
            model={m}
            meta={item.meta}
            displayName={providerDisplayNames.get(m.provider)}
            isActive={isActive}
            isHostDefault={isHostDefault}
            isLastInGroup={item.isLastInGroup}
            theme={theme}
            onPick={handlePickModel}
          />
        );
      },
      [
        defaultSelection?.model,
        defaultSelection?.provider,
        handlePickModel,
        providerDisplayNames,
        selected,
        theme,
      ],
    );

    const listHeader = useMemo(() => {
      if (normalizedQuery) return null;
      return (
        <DefaultRow
          isSelected={selected === null}
          defaultSelection={defaultSelection}
          theme={theme}
          onPick={handlePickDefault}
        />
      );
    }, [defaultSelection, handlePickDefault, normalizedQuery, selected, theme]);

    const listEmpty = useMemo(
      () => (
        <View style={styles.emptyWrap}>
          <Text style={[styles.emptyText, { color: theme.textMuted }]}>
            {normalizedQuery ? '没有找到匹配的模型' : '当前宿主未返回可用模型'}
          </Text>
        </View>
      ),
      [normalizedQuery, theme.textMuted],
    );

    const backdropStyle = useAnimatedStyle(() => ({
      opacity: interpolate(progress.value, [0, 1], [0, 0.32]),
    }));

    const sheetStyle = useAnimatedStyle(() => {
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
            accessibilityLabel="关闭模型选择面板"
            style={StyleSheet.absoluteFill}
            onPress={close}
          />
        </Animated.View>

        <Animated.View
          accessibilityViewIsModal={interactive}
          style={[
            styles.sheet,
            {
              ...sheet.bounds,
              height: sheet.bounds.maxHeight,
              backgroundColor: theme.elevated,
              borderColor: theme.menuBorder,
            },
            sheetStyle,
          ]}
        >
          <View style={[styles.header, { borderBottomColor: theme.menuHairline }]}>
            <View style={styles.headerCopy}>
              <Text style={[styles.title, { color: theme.text }]}>
                选择模型
              </Text>
              {currentSummaryLabel && !sheet.searching ? (
                <Text style={[styles.currentSub, { color: theme.textSecondary }]} numberOfLines={2} ellipsizeMode="middle">
                  {currentSummaryLabel}
                </Text>
              ) : null}
            </View>
            {pending && <ActivityIndicator accessibilityLabel="正在切换模型" size="small" color={theme.accent} />}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="完成模型选择"
              onPress={close}
              style={({ pressed }) => [styles.closeBtn, pressed && styles.pressed]}
            >
              <Text style={{ color: theme.accent, fontWeight: '600' }}>完成</Text>
            </Pressable>
          </View>

          {failure && (
            <View style={[styles.retryRow, { backgroundColor: theme.dangerSoft }]}>
              <Text accessibilityLiveRegion="polite" numberOfLines={3}
                style={[styles.retryReason, { color: theme.danger }]}>
                {failure.selection?.model ?? '默认模型'} 切换失败 · {failure.reason}
              </Text>
              <Pressable accessibilityRole="button" accessibilityLabel="重试模型切换"
                onPress={() => onSelect(failure.selection)} style={styles.retryButton}>
                <Text style={{ color: theme.danger, fontWeight: '700' }}>重试</Text>
              </Pressable>
            </View>
          )}
          <View style={styles.searchWrap}>
            <View
              style={[
                styles.searchField,
                { backgroundColor: theme.surfaceAlt, borderColor: theme.divider },
              ]}
            >
              <DshIcon name="MagnifyingGlassSearch" size={16} color={theme.textMuted} />
              <TextInput
                accessibilityLabel="搜索模型或提供方"
                style={[styles.searchInput, { color: theme.text }]}
                value={query}
                onChangeText={setQuery}
                placeholder="搜索模型或提供方"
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

          {availableEfforts.length > 0 && !sheet.searching ? (
            <ReasoningEffortSlider
              visible={interactive}
              theme={theme}
              efforts={availableEfforts}
              value={currentEffort}
              onChange={handlePickEffort}
            />
          ) : null}

          <FlatList
            style={{ flex: 1 }}
            data={rows}
            keyExtractor={keyExtractor}
            renderItem={renderItem}
            ListHeaderComponent={listHeader}
            ListEmptyComponent={listEmpty}
            contentContainerStyle={styles.body}
            showsVerticalScrollIndicator={false}
            initialNumToRender={12}
            maxToRenderPerBatch={12}
            windowSize={5}
            updateCellsBatchingPeriod={16}
            keyboardDismissMode="on-drag"
            keyboardShouldPersistTaps="handled"
          />
        </Animated.View>
      </View>
    );
  }),
);

const styles = StyleSheet.create({
  retryRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: UI.pagePadding },
  retryReason: { ...UI.typography.secondary, flex: 1, paddingVertical: 6 },
  retryButton: { minWidth: 52, minHeight: 48, alignItems: 'center', justifyContent: 'center' },
  overlayRoot: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 48,
    elevation: 48,
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#000000',
  },
  sheet: {
    position: 'absolute',
    width: '96%',
    maxWidth: 580,
    alignSelf: 'center',
    borderRadius: UI.radius.sheet,
    borderWidth: 1,
    overflow: 'hidden',
    elevation: 10,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingLeft: UI.pagePadding,
    paddingRight: 4,
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerCopy: {
    flex: 1,
    minWidth: 0,
    paddingVertical: 4,
  },
  title: {
    ...UI.typography.sectionTitle,
    fontWeight: '700',
  },
  currentSub: {
    ...UI.typography.meta,
    marginTop: 1,
  },
  closeBtn: {
    paddingHorizontal: 10,
    minWidth: UI.hit,
    minHeight: UI.hit,
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchWrap: {
    paddingHorizontal: UI.pagePadding,
    paddingTop: 10,
    paddingBottom: 6,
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
  body: {
    paddingHorizontal: UI.pagePadding,
    paddingTop: 4,
    paddingBottom: 14,
  },
  defaultWrap: {
    paddingBottom: 8,
    marginBottom: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  groupTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 12,
    marginBottom: 4,
    paddingHorizontal: 4,
  },
  groupTitle: {
    ...UI.typography.secondary,
    fontWeight: '600',
  },
  modelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: UI.radius.control,
    paddingHorizontal: 10,
    paddingVertical: 10,
    gap: 10,
    minHeight: 56,
  },
  modelCopy: {
    flex: 1,
    minWidth: 0,
  },
  modelName: {
    ...UI.typography.sectionTitle,
  },
  modelMeta: {
    ...UI.typography.meta,
    marginTop: 1,
  },
  defaultBadge: {
    borderRadius: UI.radius.small,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  defaultBadgeText: {
    ...UI.typography.meta,
    fontWeight: '500',
  },
  emptyWrap: {
    paddingVertical: 28,
    alignItems: 'center',
  },
  emptyText: {
    ...UI.typography.secondary,
    textAlign: 'center',
  },
  pressed: {
    opacity: 0.68,
  },
});
