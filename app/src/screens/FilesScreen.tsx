import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  BackHandler,
  FlatList,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import type { DshBridgeClient } from '../core/client.ts';
import {
  buildBreadcrumbs,
  classifyFileEntry,
  classifyFileReadError,
  formatFileSize,
  type FileReadFailure,
} from '../core/fileUtils.ts';
import { pathBasename } from '../core/sync.ts';
import type { WorkspaceFileEntry } from '../core/types.ts';
import { AIHUB_LAYOUT, type AppTheme } from '../theme.ts';
import { CodeReaderView, type CodeViewerPayload } from '../components/CodeReaderView.tsx';
import { DshIcon } from '../components/DshIcon.tsx';
import { EyeToggleIcon, FileTypeIcon } from '../components/FileTypeIcon.tsx';

interface Props {
  theme: AppTheme;
  cwd: string;
  client: DshBridgeClient;
  onOpenTerminal?: () => void;
  onBack: () => void;
}

interface DegradationCardState {
  entry: WorkspaceFileEntry;
  failure: FileReadFailure;
}

const FilesSkeleton = React.memo(function FilesSkeleton({ theme }: { theme: AppTheme }) {
  const pulse = useSharedValue(0.45);

  useEffect(() => {
    pulse.value = withRepeat(
      withSequence(
        withTiming(0.92, { duration: 680, easing: Easing.inOut(Easing.ease) }),
        withTiming(0.4, { duration: 680, easing: Easing.inOut(Easing.ease) }),
      ),
      -1,
      false,
    );
  }, [pulse]);

  const animStyle = useAnimatedStyle(() => ({ opacity: pulse.value }));
  const bar = theme.mode === 'dark' ? 'rgba(255,255,255,0.08)' : 'rgba(15,23,42,0.07)';
  const widths = ['52%', '68%', '44%', '60%', '72%', '48%', '56%'] as const;

  return (
    <Animated.View style={[styles.skeletonWrap, animStyle]}>
      {widths.map((w, idx) => (
        <View
          key={idx}
          style={[
            styles.skeletonRow,
            { borderBottomColor: theme.divider, backgroundColor: theme.surface },
          ]}
        >
          <View style={[styles.skeletonTile, { backgroundColor: bar }]} />
          <View style={styles.skeletonLines}>
            <View style={[styles.skeletonBar, { width: w, backgroundColor: bar }]} />
            <View style={[styles.skeletonBarSub, { width: '26%', backgroundColor: bar }]} />
          </View>
          <View style={[styles.skeletonRight, { backgroundColor: bar }]} />
        </View>
      ))}
    </Animated.View>
  );
});

const FileEntryRow = React.memo(function FileEntryRow({
  item,
  theme,
  loadingPath,
  onPress,
}: {
  item: WorkspaceFileEntry;
  theme: AppTheme;
  loadingPath: string | null;
  onPress: (entry: WorkspaceFileEntry) => void;
}) {
  const classification = useMemo(() => classifyFileEntry(item), [item]);
  const isDotfile = item.name.startsWith('.');
  const isReadingThis = loadingPath === item.relativePath;

  return (
    <TouchableOpacity
      style={[
        styles.row,
        {
          borderBottomColor: theme.divider,
          backgroundColor: theme.surface,
        },
      ]}
      onPress={() => onPress(item)}
      activeOpacity={0.68}
    >
      <FileTypeIcon classification={classification} theme={theme} size={36} />
      <View style={styles.rowBody}>
        <Text
          style={[
            styles.rowName,
            {
              color: isDotfile ? theme.textSecondary : theme.text,
              fontWeight: item.kind === 'dir' ? '600' : '400',
            },
          ]}
          numberOfLines={1}
          ellipsizeMode="middle"
        >
          {item.name}
        </Text>
        <Text style={[styles.rowSub, { color: theme.textMuted }]} numberOfLines={1}>
          {item.kind === 'dir' ? '文件夹' : classification.languageLabel}
        </Text>
      </View>

      {isReadingThis ? (
        <ActivityIndicator size="small" color={theme.accent} />
      ) : item.kind === 'dir' ? (
        <DshIcon name="ChevronRight" size={16} color={theme.textMuted} />
      ) : (
        <Text style={[styles.sizeText, { color: theme.textMuted }]}>
          {formatFileSize(item.size)}
        </Text>
      )}
    </TouchableOpacity>
  );
});

export function FilesScreen({ theme, cwd, client, onOpenTerminal, onBack }: Props) {
  const insets = useSafeAreaInsets();
  const [subpath, setSubpath] = useState('');
  const [parentSubpath, setParentSubpath] = useState<string | null>(null);
  const [entries, setEntries] = useState<WorkspaceFileEntry[]>([]);
  const [query, setQuery] = useState('');
  const [showHidden, setShowHidden] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [dirError, setDirError] = useState('');
  const [viewer, setViewer] = useState<CodeViewerPayload | null>(null);
  const [degraded, setDegraded] = useState<DegradationCardState | null>(null);
  const [readingPath, setReadingPath] = useState<string | null>(null);
  const [toast, setToast] = useState('');

  const breadcrumbRef = useRef<ScrollView>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(''), 1800);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const load = useCallback(
    async (nextSub: string, hidden: boolean, isRefresh = false) => {
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setDirError('');
      try {
        const res = await client.filesList({ cwd, subpath: nextSub || undefined, hidden });
        setSubpath(res.relativePath || '');
        setParentSubpath(res.parentRelativePath);
        setEntries(res.entries || []);
      } catch (err) {
        setDirError(err instanceof Error ? err.message : '读取目录失败');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [client, cwd],
  );

  useEffect(() => {
    setQuery('');
    setViewer(null);
    setDegraded(null);
    void load('', showHidden);
  }, [cwd]);

  const handleToggleHidden = useCallback(() => {
    setShowHidden(prev => {
      const next = !prev;
      showToast(next ? '已显示隐藏文件与目录' : '已隐藏点文件');
      void load(subpath, next);
      return next;
    });
  }, [load, showToast, subpath]);

  // Unified in-app back stack: Viewer -> Degradation Card -> Parent Dir -> ChatScreen
  const handleStepBack = useCallback(() => {
    if (viewer) {
      setViewer(null);
      return true;
    }
    if (degraded) {
      setDegraded(null);
      return true;
    }
    if (parentSubpath !== null) {
      setQuery('');
      void load(parentSubpath, showHidden);
      return true;
    }
    onBack();
    return true;
  }, [degraded, load, onBack, parentSubpath, showHidden, viewer]);

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', handleStepBack);
    return () => sub.remove();
  }, [handleStepBack]);

  const rootName = useMemo(() => pathBasename(cwd), [cwd]);
  const breadcrumbs = useMemo(() => buildBreadcrumbs(rootName, subpath), [rootName, subpath]);

  const counts = useMemo(() => {
    let dirs = 0;
    let files = 0;
    for (const e of entries) {
      if (e.kind === 'dir') dirs += 1;
      else files += 1;
    }
    return { dirs, files };
  }, [entries]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(e => e.name.toLowerCase().includes(q));
  }, [entries, query]);

  const handleOpenEntry = useCallback(
    async (entry: WorkspaceFileEntry) => {
      if (entry.kind === 'dir') {
        setQuery('');
        await load(entry.relativePath, showHidden);
        return;
      }
      if (readingPath) return;
      setReadingPath(entry.relativePath);
      try {
        const res = await client.fileRead({ cwd, path: entry.relativePath });
        setDegraded(null);
        setViewer({ relativePath: res.relativePath, content: res.content, size: res.size });
      } catch (err) {
        setDegraded({ entry, failure: classifyFileReadError(err) });
      } finally {
        setReadingPath(null);
      }
    },
    [client, cwd, load, readingPath, showHidden],
  );

  const summarySubtitle = useMemo(() => {
    if (loading && entries.length === 0) return '加载工作区目录...';
    const parts: string[] = [];
    if (counts.dirs > 0) parts.push(`${counts.dirs} 文件夹`);
    if (counts.files > 0) parts.push(`${counts.files} 文件`);
    return parts.length > 0 ? parts.join(' · ') : '空目录';
  }, [counts.dirs, counts.files, entries.length, loading]);

  const degradedClassification = useMemo(
    () => (degraded ? classifyFileEntry(degraded.entry) : null),
    [degraded],
  );

  return (
    <View style={[styles.container, { backgroundColor: theme.bg }]}>
      {/* Edge-to-edge Top Header */}
      <View
        style={[
          styles.headerWrap,
          {
            paddingTop: insets.top,
            backgroundColor: theme.surface,
            borderBottomColor: theme.divider,
          },
        ]}
      >
        <View style={styles.headerRow}>
          <TouchableOpacity
            accessibilityLabel="返回"
            style={styles.backHit}
            onPress={() => handleStepBack()}
            activeOpacity={0.65}
          >
            <DshIcon name="ArrowLeft" size={21} color={theme.text} />
          </TouchableOpacity>

          <View style={styles.headerCenter}>
            <Text style={[styles.headerTitle, { color: theme.text }]} numberOfLines={1}>
              {rootName}
            </Text>
            <Text style={[styles.headerSub, { color: theme.textMuted }]} numberOfLines={1}>
              {summarySubtitle}
            </Text>
          </View>

          <TouchableOpacity
            accessibilityLabel={showHidden ? '隐藏点文件' : '显示隐藏文件'}
            style={[styles.headerAction, showHidden && { backgroundColor: theme.accentSoft }]}
            onPress={handleToggleHidden}
            activeOpacity={0.7}
          >
            <EyeToggleIcon
              visible={showHidden}
              size={18}
              color={showHidden ? theme.accent : theme.textSecondary}
            />
          </TouchableOpacity>

          {onOpenTerminal ? (
            <TouchableOpacity
              accessibilityLabel="打开远程终端"
              style={styles.headerAction}
              onPress={onOpenTerminal}
              activeOpacity={0.7}
            >
              <DshIcon name="Terminal" size={18} color={theme.textSecondary} />
            </TouchableOpacity>
          ) : null}
        </View>

        {/* Interactive Breadcrumb Trail (auto-scrolls to end on directory change) */}
        <ScrollView
          ref={breadcrumbRef}
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.breadcrumbBar}
          onContentSizeChange={() => breadcrumbRef.current?.scrollToEnd({ animated: true })}
        >
          {breadcrumbs.map((seg, idx) => {
            const isLast = idx === breadcrumbs.length - 1;
            const isRoot = idx === 0;
            return (
              <React.Fragment key={`${seg.subpath}:${idx}`}>
                {idx > 0 ? (
                  <View style={styles.crumbSep}>
                    <DshIcon name="ChevronRight" size={12} color={theme.textMuted} />
                  </View>
                ) : null}
                <TouchableOpacity
                  style={[
                    styles.crumbChip,
                    isLast && {
                      backgroundColor: theme.accentSoft,
                    },
                  ]}
                  disabled={isLast}
                  onPress={() => {
                    setQuery('');
                    void load(seg.subpath, showHidden);
                  }}
                  activeOpacity={0.68}
                >
                  {isRoot ? (
                    <DshIcon
                      name="FolderOpen"
                      size={13}
                      color={isLast ? theme.accent : theme.textMuted}
                    />
                  ) : null}
                  <Text
                    style={[
                      styles.crumbText,
                      {
                        color: isLast ? theme.accent : theme.textSecondary,
                        fontWeight: isLast ? '600' : '500',
                      },
                    ]}
                    numberOfLines={1}
                  >
                    {seg.label}
                  </Text>
                </TouchableOpacity>
              </React.Fragment>
            );
          })}
        </ScrollView>
      </View>

      {/* Search Bar */}
      <View style={[styles.searchWrap, { backgroundColor: theme.bg }]}>
        <View
          style={[
            styles.searchPill,
            { backgroundColor: theme.surface, borderColor: theme.border },
          ]}
        >
          <DshIcon name="MagnifyingGlassSearch" size={16} color={theme.textMuted} />
          <TextInput
            style={[styles.searchInput, { color: theme.text }]}
            value={query}
            onChangeText={setQuery}
            placeholder="筛选当前目录..."
            placeholderTextColor={theme.placeholder}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="search"
          />
          {query.trim().length > 0 ? (
            <>
              <View style={[styles.filterBadge, { backgroundColor: theme.surfaceAlt }]}>
                <Text style={[styles.filterBadgeText, { color: theme.textSecondary }]}>
                  {filtered.length}/{entries.length}
                </Text>
              </View>
              <TouchableOpacity
                accessibilityLabel="清空筛选"
                style={styles.clearBtn}
                onPress={() => setQuery('')}
                activeOpacity={0.7}
              >
                <DshIcon name="X" size={14} color={theme.textMuted} />
              </TouchableOpacity>
            </>
          ) : null}
        </View>
      </View>

      {/* Directory Content / Skeleton / Actionable Empty & Error States */}
      {loading && entries.length === 0 ? (
        <FilesSkeleton theme={theme} />
      ) : dirError ? (
        <View style={styles.stateWrap}>
          <View style={[styles.stateCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
            <View style={[styles.stateIconCircle, { backgroundColor: theme.dangerSoft }]}>
              <DshIcon name="StopCircle" size={24} color={theme.danger} />
            </View>
            <Text style={[styles.stateTitle, { color: theme.text }]}>无法读取目录</Text>
            <Text style={[styles.stateDetail, { color: theme.textSecondary }]}>{dirError}</Text>
            <View style={styles.stateActions}>
              <TouchableOpacity
                style={[styles.primaryBtn, { backgroundColor: theme.primary }]}
                onPress={() => void load(subpath, showHidden)}
                activeOpacity={0.8}
              >
                <DshIcon name="Reload" size={15} color="#FFFFFF" />
                <Text style={styles.primaryBtnText}>重新加载</Text>
              </TouchableOpacity>
              {parentSubpath !== null ? (
                <TouchableOpacity
                  style={[styles.secondaryBtn, { backgroundColor: theme.surfaceAlt, borderColor: theme.border }]}
                  onPress={() => void load(parentSubpath, showHidden)}
                  activeOpacity={0.75}
                >
                  <Text style={[styles.secondaryBtnText, { color: theme.text }]}>返回上级</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          </View>
        </View>
      ) : (
        <FlatList
          data={filtered}
          keyExtractor={item => item.path}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void load(subpath, showHidden, true)}
              tintColor={theme.accent}
              colors={[theme.accent]}
            />
          }
          contentContainerStyle={
            filtered.length === 0
              ? styles.emptyListContainer
              : { paddingBottom: Math.max(insets.bottom, 16) + 12 }
          }
          ListEmptyComponent={
            <View style={styles.stateWrap}>
              <View style={[styles.stateCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
                <View style={[styles.stateIconCircle, { backgroundColor: theme.surfaceAlt }]}>
                  <DshIcon
                    name={query.trim() ? 'MagnifyingGlassSearch' : 'FolderOpen'}
                    size={24}
                    color={theme.textMuted}
                  />
                </View>
                <Text style={[styles.stateTitle, { color: theme.text }]}>
                  {query.trim() ? '未找到匹配项' : '当前目录为空'}
                </Text>
                <Text style={[styles.stateDetail, { color: theme.textSecondary }]}>
                  {query.trim()
                    ? `当前目录下没有名称包含 “${query.trim()}” 的文件或文件夹。`
                    : showHidden
                      ? '此目录中没有任何文件或子目录。'
                      : '没有可见文件，可能包含隐藏的点文件或目录。'}
                </Text>
                <View style={styles.stateActions}>
                  {query.trim() ? (
                    <TouchableOpacity
                      style={[styles.primaryBtn, { backgroundColor: theme.primary }]}
                      onPress={() => setQuery('')}
                      activeOpacity={0.8}
                    >
                      <Text style={styles.primaryBtnText}>清空筛选</Text>
                    </TouchableOpacity>
                  ) : !showHidden ? (
                    <TouchableOpacity
                      style={[styles.primaryBtn, { backgroundColor: theme.primary }]}
                      onPress={handleToggleHidden}
                      activeOpacity={0.8}
                    >
                      <Text style={styles.primaryBtnText}>显示隐藏文件</Text>
                    </TouchableOpacity>
                  ) : null}
                  {parentSubpath !== null ? (
                    <TouchableOpacity
                      style={[styles.secondaryBtn, { backgroundColor: theme.surfaceAlt, borderColor: theme.border }]}
                      onPress={() => {
                        setQuery('');
                        void load(parentSubpath, showHidden);
                      }}
                      activeOpacity={0.75}
                    >
                      <Text style={[styles.secondaryBtnText, { color: theme.text }]}>返回上级</Text>
                    </TouchableOpacity>
                  ) : null}
                </View>
              </View>
            </View>
          }
          renderItem={({ item }) => (
            <FileEntryRow
              item={item}
              theme={theme}
              loadingPath={readingPath}
              onPress={entry => void handleOpenEntry(entry)}
            />
          )}
        />
      )}

      {/* Actionable Degradation Card for Binary (415) / Oversized (413) / Read Errors */}
      {degraded && degradedClassification ? (
        <View
          style={[
            styles.degradedOverlay,
            {
              backgroundColor: theme.bg,
              paddingTop: insets.top,
              paddingBottom: Math.max(insets.bottom, 16),
            },
          ]}
        >
          <View style={[styles.degradedHeader, { backgroundColor: theme.surface, borderBottomColor: theme.divider }]}>
            <TouchableOpacity
              accessibilityLabel="返回目录"
              style={styles.backHit}
              onPress={() => setDegraded(null)}
              activeOpacity={0.65}
            >
              <DshIcon name="ArrowLeft" size={21} color={theme.text} />
            </TouchableOpacity>
            <Text style={[styles.headerTitle, { color: theme.text, flex: 1 }]} numberOfLines={1}>
              {degraded.entry.name}
            </Text>
          </View>

          <View style={styles.stateWrap}>
            <View style={[styles.stateCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
              <FileTypeIcon classification={degradedClassification} theme={theme} size={52} />
              <Text style={[styles.stateTitle, { color: theme.text, marginTop: 14 }]}>
                {degraded.failure.title}
              </Text>
              <View style={[styles.metaPillRow, { backgroundColor: theme.surfaceAlt }]}>
                <Text style={[styles.metaPillText, { color: theme.textSecondary }]}>
                  {degradedClassification.languageLabel} · {formatFileSize(degraded.entry.size)}
                </Text>
              </View>
              <Text style={[styles.pathMono, { color: theme.textMuted }]} numberOfLines={2}>
                {degraded.entry.relativePath}
              </Text>
              <Text style={[styles.stateDetail, { color: theme.textSecondary }]}>
                {degraded.failure.detail}
              </Text>

              <View style={styles.stateActionsCol}>
                <TouchableOpacity
                  style={[styles.primaryBtn, styles.fullBtn, { backgroundColor: theme.primary }]}
                  onPress={() => {
                    void Clipboard.setStringAsync(degraded.entry.relativePath);
                    showToast('已复制相对路径');
                  }}
                  activeOpacity={0.8}
                >
                  <DshIcon name="Copy" size={15} color="#FFFFFF" />
                  <Text style={styles.primaryBtnText}>复制相对路径</Text>
                </TouchableOpacity>

                {onOpenTerminal ? (
                  <TouchableOpacity
                    style={[
                      styles.secondaryBtn,
                      styles.fullBtn,
                      { backgroundColor: theme.surfaceAlt, borderColor: theme.border },
                    ]}
                    onPress={() => {
                      void Clipboard.setStringAsync(degraded.entry.relativePath);
                      setDegraded(null);
                      onOpenTerminal();
                    }}
                    activeOpacity={0.75}
                  >
                    <DshIcon name="Terminal" size={15} color={theme.text} />
                    <Text style={[styles.secondaryBtnText, { color: theme.text }]}>
                      复制路径并打开终端
                    </Text>
                  </TouchableOpacity>
                ) : null}

                <TouchableOpacity
                  style={[styles.ghostBtn, styles.fullBtn]}
                  onPress={() => setDegraded(null)}
                  activeOpacity={0.7}
                >
                  <Text style={[styles.ghostBtnText, { color: theme.textSecondary }]}>返回目录</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </View>
      ) : null}

      {/* In-Tree Code Reader (No native Modal) */}
      {viewer ? (
        <CodeReaderView
          theme={theme}
          file={viewer}
          onClose={() => setViewer(null)}
          onOpenTerminal={onOpenTerminal}
          onToast={showToast}
        />
      ) : null}

      {/* Floating Toast (above overlays) */}
      {toast ? (
        <View
          pointerEvents="none"
          style={[
            styles.toastBar,
            {
              bottom: Math.max(insets.bottom, 16) + 20,
              backgroundColor: theme.mode === 'dark' ? '#2A2C33' : '#1F2328',
            },
          ]}
        >
          <Text style={styles.toastText}>{toast}</Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  headerWrap: {
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerRow: {
    height: AIHUB_LAYOUT.topBarHeight + 4,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    gap: 2,
  },
  backHit: {
    width: 42,
    height: 42,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
  },
  headerCenter: {
    flex: 1,
    paddingHorizontal: 4,
  },
  headerTitle: {
    fontSize: 16,
    fontWeight: '700',
  },
  headerSub: {
    fontSize: 11.5,
    marginTop: 1,
    fontVariant: ['tabular-nums'],
  },
  headerAction: {
    width: 36,
    height: 36,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  breadcrumbBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingTop: 2,
    paddingBottom: 10,
  },
  crumbSep: {
    marginHorizontal: 2,
    opacity: 0.7,
  },
  crumbChip: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 7,
    gap: 5,
  },
  crumbText: {
    fontSize: 12.5,
    maxWidth: 160,
  },
  searchWrap: {
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  searchPill: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 40,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    gap: 8,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    paddingVertical: 0,
  },
  filterBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 6,
  },
  filterBadgeText: {
    fontSize: 11,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  clearBtn: {
    width: 24,
    height: 24,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 12,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 11,
    minHeight: 58,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 12,
  },
  rowBody: {
    flex: 1,
    minWidth: 0,
  },
  rowName: {
    fontSize: 14.5,
  },
  rowSub: {
    fontSize: 11.5,
    marginTop: 2,
  },
  sizeText: {
    fontSize: 12,
    fontVariant: ['tabular-nums'],
  },
  skeletonWrap: {
    flex: 1,
  },
  skeletonRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 11,
    minHeight: 58,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 12,
  },
  skeletonTile: {
    width: 36,
    height: 36,
    borderRadius: 9,
  },
  skeletonLines: {
    flex: 1,
    gap: 6,
  },
  skeletonBar: {
    height: 13,
    borderRadius: 6,
  },
  skeletonBarSub: {
    height: 9,
    borderRadius: 4,
  },
  skeletonRight: {
    width: 42,
    height: 11,
    borderRadius: 5,
  },
  emptyListContainer: {
    flexGrow: 1,
  },
  stateWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  stateCard: {
    width: '100%',
    maxWidth: 340,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 22,
    paddingVertical: 26,
    alignItems: 'center',
  },
  stateIconCircle: {
    width: 52,
    height: 52,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  stateTitle: {
    fontSize: 16,
    fontWeight: '700',
    textAlign: 'center',
  },
  stateDetail: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: 'center',
    marginTop: 8,
  },
  metaPillRow: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    marginTop: 10,
  },
  metaPillText: {
    fontSize: 11.5,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  pathMono: {
    fontSize: 11.5,
    fontFamily: 'monospace',
    textAlign: 'center',
    marginTop: 8,
  },
  stateActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 10,
    marginTop: 18,
  },
  stateActionsCol: {
    width: '100%',
    gap: 10,
    marginTop: 20,
  },
  primaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 11,
    gap: 6,
  },
  primaryBtnText: {
    color: '#FFFFFF',
    fontSize: 13.5,
    fontWeight: '600',
  },
  secondaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 11,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 6,
  },
  secondaryBtnText: {
    fontSize: 13.5,
    fontWeight: '600',
  },
  ghostBtn: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 8,
  },
  ghostBtnText: {
    fontSize: 13,
    fontWeight: '500',
  },
  fullBtn: {
    width: '100%',
  },
  degradedOverlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 15,
  },
  degradedHeader: {
    height: AIHUB_LAYOUT.topBarHeight + 4,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 4,
  },
  toastBar: {
    position: 'absolute',
    alignSelf: 'center',
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: 999,
    zIndex: 90,
    elevation: 90,
  },
  toastText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '600',
  },
});
