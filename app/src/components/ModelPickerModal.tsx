import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useState } from 'react';
import {
  BackHandler,
  Dimensions,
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
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { ModelInfo, ModelSelection, ProviderModels } from '../core/types.ts';
import type { AppTheme } from '../theme.ts';
import type { OverlayHandle } from './AnchoredMenu.tsx';
import { DshIcon } from './DshIcon.tsx';
import { ProviderIcon } from './ProviderIcon.tsx';
import { ReasoningEffortSlider } from './ReasoningEffortSlider.tsx';

const SCREEN_HEIGHT = Dimensions.get('window').height;
const SHEET_MAX_HEIGHT = Math.round(SCREEN_HEIGHT * 0.78);

const EFFORT_META: Record<string, { label: string; color: string }> = {
  off: { label: 'Off', color: '#81858C' },
  none: { label: 'Off', color: '#81858C' },
  minimal: { label: 'Minimal', color: '#60A5FA' },
  low: { label: 'Low', color: '#4D93F8' },
  medium: { label: 'Medium', color: '#4D6BFE' },
  high: { label: 'High', color: '#9333EA' },
  xhigh: { label: 'XHigh', color: '#7C3AED' },
  max: { label: 'Max', color: '#8B5CF6' },
};

const OPEN_SPRING = {
  damping: 28,
  stiffness: 340,
  mass: 0.92,
  overshootClamping: false,
  restDisplacementThreshold: 0.004,
  restSpeedThreshold: 0.02,
} as const;

const CLOSE_TIMING = {
  duration: 165,
  easing: Easing.out(Easing.cubic),
} as const;

export function formatEffortLabel(effort?: string): string {
  if (!effort) return '';
  const key = effort.toLowerCase();
  return EFFORT_META[key]?.label ?? effort;
}

export function getEffortColor(effort: string | undefined, fallback: string): string {
  if (!effort) return fallback;
  return EFFORT_META[effort.toLowerCase()]?.color ?? fallback;
}

type ListRow =
  | { kind: 'default'; key: string }
  | { kind: 'header'; key: string; title: string; provider: string }
  | { kind: 'model'; key: string; model: ModelInfo; meta: string };

interface Props {
  theme: AppTheme;
  providers: ProviderModels[];
  selected: ModelSelection | null;
  defaultSelection: ModelSelection | null;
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
  return (
    <Pressable
      style={({ pressed }) => [
        styles.modelRow,
        {
          backgroundColor: isSelected ? theme.accentSoft : theme.bg,
          borderColor: isSelected ? theme.accent : theme.divider,
          marginBottom: 10,
        },
        pressed && styles.pressed,
      ]}
      onPress={onPick}
    >
      <ProviderIcon provider="default" displayName="默认" size={34} />
      <View style={styles.modelCopy}>
        <Text
          style={{
            color: isSelected ? theme.accent : theme.text,
            fontWeight: '600',
            fontSize: 14,
          }}
        >
          跟随宿主默认
        </Text>
        {defaultSelection ? (
          <Text style={{ color: theme.textMuted, fontSize: 12, marginTop: 2 }} numberOfLines={1}>
            {defaultSelection.provider}/{defaultSelection.model}
            {defaultSelection.reasoningEffort
              ? ` · ${formatEffortLabel(defaultSelection.reasoningEffort)}`
              : ''}
          </Text>
        ) : null}
      </View>
      {isSelected ? <DshIcon name="Check" size={18} color={theme.accent} /> : null}
    </Pressable>
  );
});

const HeaderRow = React.memo(function HeaderRow({
  provider,
  title,
  textMuted,
}: {
  provider: string;
  title: string;
  textMuted: string;
}) {
  return (
    <View style={styles.groupTitleRow}>
      <ProviderIcon provider={provider} displayName={title} size={22} />
      <Text style={[styles.groupTitle, { color: textMuted }]}>{title}</Text>
    </View>
  );
});

const ModelRow = React.memo(function ModelRow({
  model,
  meta,
  displayName,
  isActive,
  theme,
  onPick,
}: {
  model: ModelInfo;
  meta: string;
  displayName: string | undefined;
  isActive: boolean;
  theme: AppTheme;
  onPick: (model: ModelInfo) => void;
}) {
  return (
    <Pressable
      style={({ pressed }) => [
        styles.modelRow,
        {
          backgroundColor: isActive ? theme.accentSoft : theme.bg,
          borderColor: isActive ? theme.accent : theme.divider,
          marginBottom: 6,
        },
        pressed && styles.pressed,
      ]}
      onPress={() => onPick(model)}
    >
      <ProviderIcon
        provider={model.provider}
        displayName={displayName}
        modelId={model.id}
        modelName={model.name}
        size={36}
      />
      <View style={styles.modelCopy}>
        <Text
          style={{
            color: isActive ? theme.accent : theme.text,
            fontSize: 14,
            fontWeight: '600',
          }}
          numberOfLines={1}
        >
          {model.name}
        </Text>
        <Text style={{ color: theme.textMuted, fontSize: 11.5, marginTop: 2 }} numberOfLines={1}>
          {meta}
        </Text>
      </View>
      {isActive ? <DshIcon name="Check" size={18} color={theme.accent} /> : null}
    </Pressable>
  );
});

/**
 * Zero-latency UI-thread Model & Reasoning Effort sheet.
 * - Controlled imperatively via ref so opening/closing NEVER re-renders ChatScreen.
 * - Drops renderToHardwareTextureAndroid so the live ReasoningEffortSlider never forces
 *   full-sheet 10MB offscreen Vulkan texture re-rasterization per frame.
 * - Defers slider frame clock until the slide-up finishes so frame 1–N stay locked at 144Hz.
 */
export const ModelPickerModal = React.memo(
  forwardRef<OverlayHandle, Props>(function ModelPickerModal(
    { theme, providers, selected, defaultSelection, onSelect, onVisibilityChange },
    ref,
  ) {
    const insets = useSafeAreaInsets();
    const [query, setQuery] = useState('');
    const [interactive, setInteractive] = useState(false);
    const [sliderActive, setSliderActive] = useState(false);

    const progress = useSharedValue(0);
    const openFlag = useSharedValue(0);

    const notifyOpen = useCallback(
      (next: boolean) => {
        setInteractive(next);
        if (!next) setSliderActive(false);
        onVisibilityChange?.(next);
      },
      [onVisibilityChange],
    );

    const open = useCallback(() => {
      if (openFlag.value === 1) return;
      openFlag.value = 1;
      // Start UI-thread spring immediately; activate slider starlight clock after sheet settles.
      progress.value = withSpring(1, OPEN_SPRING, finished => {
        if (finished && openFlag.value === 1) {
          runOnJS(setSliderActive)(true);
        }
      });
      setInteractive(true);
      onVisibilityChange?.(true);
    }, [onVisibilityChange, openFlag, progress]);

    const close = useCallback(() => {
      if (openFlag.value === 0) return;
      openFlag.value = 0;
      setSliderActive(false);
      progress.value = withTiming(0, CLOSE_TIMING, finished => {
        if (finished && openFlag.value === 0) {
          runOnJS(notifyOpen)(false);
        }
      });
    }, [notifyOpen, openFlag, progress]);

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

    const handlePickEffort = useCallback(
      (effort: string | undefined) => {
        if (!effectiveSelection) return;
        onSelect({
          provider: effectiveSelection.provider,
          model: effectiveSelection.model,
          ...(effort ? { reasoningEffort: effort } : {}),
        });
      },
      [effectiveSelection, onSelect],
    );

    const handlePickModel = useCallback(
      (model: ModelInfo) => {
        const supported = model.reasoningEfforts;
        let nextEffort: string | undefined;
        if (supported && supported.length > 0) {
          if (currentEffort && supported.includes(currentEffort)) {
            nextEffort = currentEffort;
          } else {
            nextEffort = model.defaultReasoningEffort || supported[supported.length - 1];
          }
        }
        onSelect({
          provider: model.provider,
          model: model.id,
          ...(nextEffort ? { reasoningEffort: nextEffort } : {}),
        });
      },
      [currentEffort, onSelect],
    );

    const handlePickDefault = useCallback(() => {
      onSelect(null);
      close();
    }, [close, onSelect]);

    const rows = useMemo<ListRow[]>(() => {
      const q = query.trim().toLowerCase();
      const out: ListRow[] = [{ kind: 'default', key: '__default__' }];
      for (const p of providers) {
        const matched = q
          ? p.models.filter(m =>
              `${p.displayName} ${p.provider} ${m.name} ${m.id}`.toLowerCase().includes(q),
            )
          : p.models;
        if (matched.length === 0) continue;
        out.push({
          kind: 'header',
          key: `hdr:${p.provider}`,
          title: p.displayName,
          provider: p.provider,
        });
        for (const m of matched) {
          const meta =
            `${m.provider}/${m.id}` +
            (m.reasoningEfforts?.length
              ? ` · ${m.reasoningEfforts.map(formatEffortLabel).join('/')}`
              : '') +
            (m.inputModalities?.includes('image') ? ' · 视觉' : '');
          out.push({ kind: 'model', key: `m:${m.provider}:${m.id}`, model: m, meta });
        }
      }
      return out;
    }, [providers, query]);

    const providerDisplayNames = useMemo(
      () => new Map(providers.map(provider => [provider.provider, provider.displayName])),
      [providers],
    );

    const keyExtractor = useCallback((item: ListRow) => item.key, []);

    const renderItem = useCallback(
      ({ item }: { item: ListRow }) => {
        if (item.kind === 'default') {
          return (
            <DefaultRow
              isSelected={selected === null}
              defaultSelection={defaultSelection}
              theme={theme}
              onPick={handlePickDefault}
            />
          );
        }
        if (item.kind === 'header') {
          return (
            <HeaderRow
              provider={item.provider}
              title={item.title}
              textMuted={theme.textMuted}
            />
          );
        }
        const m = item.model;
        const isActive =
          effectiveSelection?.provider === m.provider && effectiveSelection?.model === m.id;
        return (
          <ModelRow
            model={m}
            meta={item.meta}
            displayName={providerDisplayNames.get(m.provider)}
            isActive={isActive}
            theme={theme}
            onPick={handlePickModel}
          />
        );
      },
      [
        defaultSelection,
        effectiveSelection?.model,
        effectiveSelection?.provider,
        handlePickDefault,
        handlePickModel,
        providerDisplayNames,
        selected,
        theme,
      ],
    );

    const listEmpty = useMemo(
      () => (
        <Text style={{ color: theme.textMuted, textAlign: 'center', marginTop: 24 }}>
          没有找到匹配的模型
        </Text>
      ),
      [theme.textMuted],
    );

    const backdropStyle = useAnimatedStyle(() => ({
      opacity: interpolate(progress.value, [0, 1], [0, 0.48]),
    }));

    const sheetStyle = useAnimatedStyle(() => ({
      opacity: interpolate(progress.value, [0, 0.06, 1], [0, 1, 1]),
      transform: [
        { translateY: interpolate(progress.value, [0, 1], [SHEET_MAX_HEIGHT + 48, 0]) },
      ],
    }));

    return (
      <View style={styles.overlayRoot} pointerEvents={interactive ? 'auto' : 'none'}>
        <Animated.View style={[styles.backdrop, backdropStyle]}>
          <Pressable style={StyleSheet.absoluteFill} onPress={close} />
        </Animated.View>

        <Animated.View
          style={[
            styles.sheet,
            {
              maxHeight: SHEET_MAX_HEIGHT,
              backgroundColor: theme.surface,
              borderColor: theme.border,
              paddingBottom: Math.max(insets.bottom, 12),
            },
            sheetStyle,
          ]}
        >
          <View style={styles.handleWrap}>
            <View style={[styles.handle, { backgroundColor: theme.border }]} />
          </View>

          <View style={[styles.header, { borderBottomColor: theme.menuHairline }]}>
            <Text style={[styles.title, { color: theme.text }]}>
              {availableEfforts.length > 0 ? '模型与推理等级' : '选择模型'}
            </Text>
            <Pressable
              onPress={close}
              hitSlop={{ top: 8, bottom: 8, left: 12, right: 12 }}
              style={({ pressed }) => pressed && styles.pressed}
            >
              <Text style={{ color: theme.accent, fontSize: 15, fontWeight: '600' }}>完成</Text>
            </Pressable>
          </View>

          {availableEfforts.length > 0 ? (
            <ReasoningEffortSlider
              visible={sliderActive}
              theme={theme}
              efforts={availableEfforts}
              value={currentEffort}
              onChange={handlePickEffort}
            />
          ) : null}

          <View style={styles.searchWrap}>
            <TextInput
              style={[styles.searchInput, { backgroundColor: theme.surfaceAlt, color: theme.text }]}
              value={query}
              onChangeText={setQuery}
              placeholder="搜索模型或提供方..."
              placeholderTextColor={theme.textMuted}
              autoCapitalize="none"
            />
          </View>

          <FlatList
            data={rows}
            keyExtractor={keyExtractor}
            renderItem={renderItem}
            contentContainerStyle={styles.body}
            showsVerticalScrollIndicator={false}
            initialNumToRender={12}
            maxToRenderPerBatch={12}
            windowSize={5}
            updateCellsBatchingPeriod={16}
            keyboardShouldPersistTaps="handled"
            ListEmptyComponent={listEmpty}
          />
        </Animated.View>
      </View>
    );
  }),
);

const styles = StyleSheet.create({
  overlayRoot: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 60,
    elevation: 60,
    justifyContent: 'flex-end',
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#000000',
  },
  sheet: {
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderTopWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  handleWrap: { alignItems: 'center', paddingTop: 8, paddingBottom: 2 },
  handle: { width: 38, height: 4, borderRadius: 2 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: { fontSize: 16.5, fontWeight: '700' },
  searchWrap: { paddingHorizontal: 16, paddingTop: 10, paddingBottom: 4 },
  searchInput: {
    borderRadius: 11,
    paddingHorizontal: 12,
    paddingVertical: 8.5,
    fontSize: 14,
  },
  body: { padding: 16, paddingBottom: 24 },
  groupTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 10,
    marginBottom: 7,
    paddingHorizontal: 2,
  },
  groupTitle: { fontSize: 12, fontWeight: '700' },
  modelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 10,
    minHeight: 60,
  },
  modelCopy: { flex: 1, minWidth: 0 },
  pressed: { opacity: 0.65 },
});
