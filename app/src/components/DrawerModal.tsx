import { workspacePreview } from '../core/chatPresentation.ts';
import type { ArchiveAction } from '../runtime/useArchiveUndo.tsx';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  BackHandler,
  FlatList,
  Image,
  Keyboard,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  Vibration,
  View,
  type ViewToken,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  Extrapolation,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { DshBridgeClient } from '../core/client.ts';
import {
  formatRelativeTime,
  getSessionTitle,
  pathBasename,
  resolveSessionStatus,
  type SessionStatusKind,
} from '../core/sync.ts';
import type { HostProfile, SessionSummary, WorkspaceView } from '../core/types.ts';
import type { ThemeToggleOrigin } from '../services/themeTransition.ts';
import { UI, type AppTheme } from '../theme.ts';
import { useSessionMenu } from './SessionMenu.tsx';
import { ActionSheetModal, TextPromptModal, type SheetAction } from './ActionSheet.tsx';
import { DshIcon } from './DshIcon.tsx';
import { StatusDot, getStatusLabel } from './StatusIndicator.tsx';

export const getDrawerWidth = (width: number) => Math.min(Math.round(width * 0.85), 380);

const RECENT_WINDOW_MS = 30 * 60_000;
const RECENT_MAX_ITEMS = 3;
const HOST_ROW_HEIGHT = 56;
const WS_ROW_HEIGHT = 48;
const SESSION_ROW_HEIGHT = 48;
const EXPAND_ROW_HEIGHT = 44;
const EMPTY_ROW_HEIGHT = 84;
const AUTO_SCROLL_EDGE = 56;
const AUTO_SCROLL_STEP = 28;
const AUTO_SCROLL_INTERVAL_MS = 80;

export interface DrawerCacheData {
  sessions: SessionSummary[];
  workspaces: WorkspaceView[];
  archivedIds: string[];
  pinnedIds: string[];
  pingMs: number | null;
  online: boolean | null;
  loaded: boolean;
}

interface Props {
  onArchive: ArchiveAction;
  open: boolean;
  progress: SharedValue<number>;
  theme: AppTheme;
  activeProfile: HostProfile;
  profiles?: HostProfile[];
  allCaches?: Record<string, DrawerCacheData>;
  currentSessionId?: string;
  client: DshBridgeClient;
  cache: DrawerCacheData;
  onRefreshCache: () => Promise<void>;
  onRefreshHost?: (instanceId: string) => Promise<void>;
  onReorderHosts?: (fromIndex: number, toIndex: number) => void;
  onSessionMenuChange: (visible: boolean) => void;
  hostDragActiveSV?: SharedValue<number>;
  onSelectSession: (session: SessionSummary) => void;
  onSelectHostSession?: (instanceId: string, session: SessionSummary) => void;
  onQuickNewChat: (cwd?: string, workspaceId?: string) => Promise<void>;
  onQuickNewChatOnHost?: (instanceId: string, cwd?: string, workspaceId?: string) => Promise<void>;
  onToggleTheme: (origin?: ThemeToggleOrigin) => void;
  onOpenSettings: () => void;
  onClose: () => void;
}

type DrawerTab = 'workspaces' | 'archived';

interface HostSectionLayout {
  y: number;
  height: number;
}

interface HostGroupResult {
  sessions: SessionSummary[];
  groups: Array<{ workspace: WorkspaceView; sessions: SessionSummary[] }>;
  ungrouped: SessionSummary[];
}

type DrawerRow =
  | {
      kind: 'host-header';
      key: string;
      host: HostProfile;
      hostIdx: number;
      isActiveHost: boolean;
      isExpanded: boolean;
      hostCache: DrawerCacheData | undefined;
      showTopDivider: boolean;
      estHeight: number;
    }
  | {
      kind: 'host-loading';
      key: string;
      hostIdx: number;
      estHeight: number;
    }
  | {
      kind: 'ws-header';
      key: string;
      host: HostProfile;
      hostIdx: number;
      isActiveHost: boolean;
      workspace: WorkspaceView;
      displayTitle: string;
      wsKey: string;
      sessionCount: number;
      isCollapsed: boolean;
      estHeight: number;
    }
  | {
      kind: 'ungrouped-header';
      key: string;
      host: HostProfile;
      hostIdx: number;
      isActiveHost: boolean;
      estHeight: number;
    }
  | {
      kind: 'session';
      key: string;
      host: HostProfile;
      hostIdx: number;
      isActiveHost: boolean;
      session: SessionSummary;
      indented: boolean;
      estHeight: number;
    }
  | {
      kind: 'ws-toggle-more';
      key: string;
      hostIdx: number;
      wsKey: string;
      hiddenCount: number;
      estHeight: number;
    }
  | {
      kind: 'host-empty';
      key: string;
      host: HostProfile;
      hostIdx: number;
      isActiveHost: boolean;
      offline: boolean;
      estHeight: number;
    }
  | {
      kind: 'archived-session';
      key: string;
      session: SessionSummary;
      estHeight: number;
    }
  | {
      kind: 'archived-empty';
      key: string;
      estHeight: number;
    };

function buildHostGroups(hostCache: DrawerCacheData | undefined, q: string): HostGroupResult {
  const archivedSetForHost = new Set(hostCache?.archivedIds || []);
  const pinnedForHost = new Map((hostCache?.pinnedIds || []).map((id, i) => [id, i]));
  const sessions = [...(hostCache?.sessions || [])]
    .filter(s => {
      if (archivedSetForHost.has(s.sessionId)) return false;
      if (s.blank || s.origin === 'subagent' || s.parentSessionId) return false;
      if (!q) return true;
      return `${getSessionTitle(s)} ${s.cwd || ''} ${s.sessionId}`.toLowerCase().includes(q);
    })
    .sort((a, b) => {
      const pa = pinnedForHost.get(a.sessionId);
      const pb = pinnedForHost.get(b.sessionId);
      if (pa !== undefined && pb !== undefined) return pa - pb;
      if (pa !== undefined) return -1;
      if (pb !== undefined) return 1;
      return (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
    });

  const normPath = (p?: string) => (p ? p.replace(/\/+$/, '') : '');
  const claimed = new Set<string>();
  const groups = (hostCache?.workspaces || []).map(ws => {
    const byId = new Set(ws.sessionIds || []);
    const wsNorm = normPath(ws.path);
    const members = sessions.filter(s => {
      if (byId.has(s.sessionId)) return true;
      const projCwd =
        typeof s.projections?.values?.workingDirectory === 'string'
          ? s.projections.values.workingDirectory
          : undefined;
      const scwd = normPath(s.cwd || projCwd);
      return Boolean(wsNorm && scwd && scwd === wsNorm);
    });
    for (const m of members) claimed.add(m.sessionId);
    return { workspace: ws, sessions: members };
  });
  const ungrouped = sessions.filter(s => !claimed.has(s.sessionId));
  return { sessions, groups, ungrouped };
}

function getSignalQuality(
  online: boolean | null | undefined,
  pingMs: number | null | undefined,
  theme: AppTheme,
): { litBars: number; color: string; label: string } {
  if (online === false || pingMs === null || pingMs === undefined) {
    return { litBars: 0, color: theme.border, label: '离线' };
  }
  if (pingMs <= 80) {
    return { litBars: 3, color: theme.success, label: '信号良好' };
  }
  if (pingMs <= 220) {
    return { litBars: 2, color: theme.warning, label: '信号一般' };
  }
  return { litBars: 1, color: theme.danger, label: '信号较弱' };
}

function resolveSessionDot(
  session: SessionSummary,
  completedAt: number,
  now: number,
): SessionStatusKind {
  const isRunning = Boolean(session.running);
  const completedRecently = !isRunning && completedAt > 0 && now - completedAt <= RECENT_WINDOW_MS;
  return resolveSessionStatus({
    running: isRunning,
    hasPendingInput: Boolean(session.hasPendingInput),
    hasError: Boolean(session.hasError),
    completedRecently,
  });
}

const HostAnimatedRow = React.memo(function HostAnimatedRow({
  hostIdx,
  dragFromIdxSV,
  dragToIdxSV,
  dragTranslateYSV,
  hostLayoutsSV,
  isDraggingThis,
  theme,
  children,
}: {
  hostIdx: number;
  dragFromIdxSV: SharedValue<number>;
  dragToIdxSV: SharedValue<number>;
  dragTranslateYSV: SharedValue<number>;
  hostLayoutsSV: SharedValue<HostSectionLayout[]>;
  isDraggingThis: boolean;
  theme: AppTheme;
  children: React.ReactNode;
}) {
  const animStyle = useAnimatedStyle(() => {
    const from = dragFromIdxSV.value;
    const to = dragToIdxSV.value;
    if (from < 0) {
      return {
        transform: [{ translateY: 0 }, { scale: 1 }],
        zIndex: 0,
      };
    }
    if (hostIdx === from) {
      return {
        transform: [{ translateY: dragTranslateYSV.value }, { scale: 1.01 }],
        zIndex: 30,
      };
    }
    const fromLayout = hostLayoutsSV.value[from];
    const shift = fromLayout ? fromLayout.height : HOST_ROW_HEIGHT;
    let targetOffset = 0;
    if (from < to && hostIdx > from && hostIdx <= to) {
      targetOffset = -shift;
    } else if (from > to && hostIdx >= to && hostIdx < from) {
      targetOffset = shift;
    }
    return {
      transform: [{ translateY: withTiming(targetOffset, { duration: 150 }) }, { scale: 1 }],
      zIndex: 1,
    };
  });

  return (
    <Animated.View
      style={[
        isDraggingThis && {
          backgroundColor: theme.elevated,
        },
        animStyle,
      ]}
    >
      {children}
    </Animated.View>
  );
});

const HostDragHandle = React.memo(function HostDragHandle({
  hostId,
  hostIdx,
  hostCount,
  hostLabel,
  enabled,
  theme,
  dragFromIdxSV,
  dragToIdxSV,
  dragTranslateYSV,
  hostLayoutsSV,
  hostDragActiveSV,
  onDragStart,
  onDragStepHaptic,
  onDragEdgeAutoScroll,
  onDragCommit,
  onDragEndCleanup,
}: {
  hostId: string;
  hostIdx: number;
  hostCount: number;
  hostLabel: string;
  enabled: boolean;
  theme: AppTheme;
  dragFromIdxSV: SharedValue<number>;
  dragToIdxSV: SharedValue<number>;
  dragTranslateYSV: SharedValue<number>;
  hostLayoutsSV: SharedValue<HostSectionLayout[]>;
  hostDragActiveSV?: SharedValue<number>;
  onDragStart: (hostId: string) => void;
  onDragStepHaptic: () => void;
  onDragEdgeAutoScroll: (absoluteY: number) => void;
  onDragCommit: (hostId: string, toIdx: number) => void;
  onDragEndCleanup: () => void;
}) {
  const panGesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(enabled)
        .activateAfterLongPress(300)
        .onStart(() => {
          'worklet';
          dragFromIdxSV.value = hostIdx;
          dragToIdxSV.value = hostIdx;
          dragTranslateYSV.value = 0;
          if (hostDragActiveSV) hostDragActiveSV.value = 1;
          runOnJS(onDragStart)(hostId);
        })
        .onUpdate(e => {
          'worklet';
          if (dragFromIdxSV.value !== hostIdx) return;
          dragTranslateYSV.value = e.translationY;
          runOnJS(onDragEdgeAutoScroll)(e.absoluteY);
          const layouts = hostLayoutsSV.value;
          const fromLayout = layouts[hostIdx];
          if (!fromLayout) return;
          const dragTop = fromLayout.y + e.translationY;
          const dragBottom = dragTop + fromLayout.height;
          let nextTarget = hostIdx;
          if (e.translationY < 0) {
            for (let k = hostIdx - 1; k >= 0; k -= 1) {
              const item = layouts[k];
              if (item && dragTop < item.y + item.height * 0.5) {
                nextTarget = k;
              }
            }
          } else if (e.translationY > 0) {
            for (let k = hostIdx + 1; k < hostCount; k += 1) {
              const item = layouts[k];
              if (item && dragBottom > item.y + item.height * 0.5) {
                nextTarget = k;
              }
            }
          }
          if (nextTarget !== dragToIdxSV.value) {
            dragToIdxSV.value = nextTarget;
            runOnJS(onDragStepHaptic)();
          }
        })
        .onEnd((_, success) => {
          'worklet';
          if (dragFromIdxSV.value !== hostIdx) return;
          const from = dragFromIdxSV.value;
          const to = dragToIdxSV.value;
          dragFromIdxSV.value = -1;
          dragToIdxSV.value = -1;
          dragTranslateYSV.value = 0;
          if (hostDragActiveSV) hostDragActiveSV.value = 0;
          if (success && from !== to && to >= 0) {
            runOnJS(onDragCommit)(hostId, to);
          }
        })
        .onFinalize(() => {
          'worklet';
          if (dragFromIdxSV.value === hostIdx) {
            dragFromIdxSV.value = -1;
            dragToIdxSV.value = -1;
            dragTranslateYSV.value = 0;
          }
          if (hostDragActiveSV) hostDragActiveSV.value = 0;
          runOnJS(onDragEndCleanup)();
        }),
    [
      dragFromIdxSV,
      dragToIdxSV,
      dragTranslateYSV,
      enabled,
      hostCount,
      hostDragActiveSV,
      hostId,
      hostIdx,
      hostLayoutsSV,
      onDragCommit,
      onDragEdgeAutoScroll,
      onDragEndCleanup,
      onDragStart,
      onDragStepHaptic,
    ],
  );

  return (
    <GestureDetector gesture={panGesture}>
      <View
        collapsable={false}
        accessible
        accessibilityRole="button"
        accessibilityLabel={`长按拖动排序宿主 ${hostLabel}`}
        style={styles.dragHandleBtn}
      >
        <DshIcon name="Menu" size={16} color={theme.textMuted} />
      </View>
    </GestureDetector>
  );
});

export const DrawerModal = React.memo(function DrawerModal({
  onArchive,
  open,
  progress,
  theme,
  activeProfile,
  profiles,
  allCaches: liveCaches,
  currentSessionId,
  client,
  cache: liveCache,
  onRefreshCache,
  onRefreshHost,
  onReorderHosts,
  onSessionMenuChange,
  hostDragActiveSV,
  onSelectSession,
  onSelectHostSession,
  onQuickNewChat,
  onQuickNewChatOnHost,
  onToggleTheme,
  onOpenSettings,
  onClose,
}: Props) {
  const insets = useSafeAreaInsets();
  const { width: windowWidth } = useWindowDimensions();
  const reducedMotion = useReducedMotion();
  const drawerWidth = getDrawerWidth(windowWidth);
  const drawerWidthSV = useSharedValue(drawerWidth);

  useEffect(() => {
    drawerWidthSV.value = drawerWidth;
  }, [drawerWidth, drawerWidthSV]);

  const [tab, setTab] = useState<DrawerTab>('workspaces');
  const [attentionOpen, setAttentionOpen] = useState(true);
  const [clock, setClock] = useState(Date.now);
  useEffect(() => {
    if (!open) return;
    setClock(Date.now());
    const timer = setInterval(() => setClock(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [open]);
  const [showSearch, setShowSearch] = useState(false);
  const [query, setQuery] = useState('');
  const [creatingCwd, setCreatingCwd] = useState<string | null>(null);
  const [drawerError, setDrawerError] = useState<string>('');
  const [collapsedWs, setCollapsedWs] = useState<Record<string, boolean>>({});
  const [expandedWsAll, setExpandedWsAll] = useState<Record<string, boolean>>({});
  const [hostExpanded, setHostExpanded] = useState<Record<string, boolean>>({});
  const [dismissedRecent, setDismissedRecent] = useState<Record<string, number>>({});
  const prevRunningRef = useRef<Record<string, boolean>>({});
  const [completedRecentAt, setCompletedRecentAt] = useState<Record<string, number>>({});
  const { selection, bindRow, dismiss } = useSessionMenu(activeProfile.instanceId, open);
  const menuSession = selection?.session;
  useEffect(() => {
    onSessionMenuChange(!!selection);
  }, [onSessionMenuChange, selection]);
  const [renameTarget, setRenameTarget] = useState<SessionSummary | null>(null);
  const [menuWorkspace, setMenuWorkspace] = useState<WorkspaceView | null>(null);
  const [renameWsTarget, setRenameWsTarget] = useState<WorkspaceView | null>(null);
  const [draggingHostId, setDraggingHostId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const flatListRef = useRef<FlatList<DrawerRow>>(null);
  const listContainerRef = useRef<View>(null);
  const listBoundsRef = useRef<{ y: number; height: number }>({ y: 0, height: 0 });
  const scrollOffsetRef = useRef(0);
  const lastAutoScrollAtRef = useRef(0);

  const dragFromIdxSV = useSharedValue(-1);
  const dragToIdxSV = useSharedValue(-1);
  const dragTranslateYSV = useSharedValue(0);
  const hostLayoutsSV = useSharedValue<HostSectionLayout[]>([]);
  const isDraggingRef = useRef(false);

  const themeBtnRef = useRef<View>(null);
  const themeIconSpinSV = useSharedValue(0);
  const prevThemeModeRef = useRef(theme.mode);

  const reportError = useCallback((err: unknown, fallback: string) => {
    setDrawerError(err instanceof Error && err.message ? err.message : fallback);
  }, []);

  useEffect(() => {
    if (prevThemeModeRef.current === theme.mode) return;
    prevThemeModeRef.current = theme.mode;
    if (reducedMotion) {
      themeIconSpinSV.value = 0;
      return;
    }
    themeIconSpinSV.value = -90;
    themeIconSpinSV.value = withSpring(0, { damping: 16, stiffness: 260, mass: 0.7 });
  }, [reducedMotion, theme.mode, themeIconSpinSV]);

  const themeIconAnimStyle = useAnimatedStyle(() => ({
    transform: [
      { rotate: `${themeIconSpinSV.value}deg` },
      { scale: interpolate(Math.abs(themeIconSpinSV.value), [0, 90], [1, 0.78], Extrapolation.CLAMP) },
    ],
  }));

  const handlePressThemeToggle = useCallback(() => {
    const node = themeBtnRef.current;
    if (node && typeof node.measureInWindow === 'function') {
      node.measureInWindow((x, y, width, height) => {
        if (width > 0 && height > 0) {
          onToggleTheme({ x: x + width / 2, y: y + height / 2 });
        } else {
          onToggleTheme();
        }
      });
    } else {
      onToggleTheme();
    }
  }, [onToggleTheme]);

  // Android hardware back button closes drawer when no child sheet is open
  useEffect(() => {
    if (!open || menuSession) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (showSearch) {
        setShowSearch(false);
        setQuery('');
      } else {
        onClose();
      }
      return true;
    });
    return () => sub.remove();
  }, [open, onClose, menuSession, showSearch]);

  const allHosts = useMemo(
    () => (profiles && profiles.length > 0 ? profiles : [activeProfile]),
    [activeProfile, profiles],
  );
  const allHostsRef = useRef(allHosts);
  allHostsRef.current = allHosts;

  // Keep the tree and recent section on the same snapshot through a fling.
  const [held, setHeld] = useState<{
    host: string; now: number; cache: DrawerCacheData; allCaches: Props['allCaches'];
  } | null>(null);
  // Keep the native scroll anchor mounted even if the next refresh would
  // push it beyond a collapsed workspace's preview.
  const firstSession = useRef<Extract<DrawerRow, { kind: 'session' }> | null>(null);
  const [retained, setRetained] = useState<{ host: string; id: string } | null>(null);
  const onVisibleRows = useRef(({ viewableItems }: { viewableItems: ViewToken<DrawerRow>[] }) => {
    const first = viewableItems.find(token => token.item.kind === 'session')?.item;
    firstSession.current = first?.kind === 'session' ? first : null;
  }).current;
  const releaseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelRelease = useCallback(() => {
    if (releaseTimer.current) clearTimeout(releaseTimer.current);
    releaseTimer.current = null;
  }, []);
  const releaseRows = useCallback(() => {
    cancelRelease();
    const row = firstSession.current;
    setRetained(row ? { host: row.host.instanceId, id: row.session.sessionId } : null);
    setHeld(null);
  }, [cancelRelease]);
  useEffect(() => {
    firstSession.current = null;
    releaseRows();
    return cancelRelease;
  }, [activeProfile.instanceId, open, tab, query, releaseRows, cancelRelease]);
  const frozen = open && held?.host === activeProfile.instanceId ? held : null;
  const now = frozen?.now ?? clock;
  const cache = frozen ? frozen.cache : liveCache;
  const allCaches = frozen ? frozen.allCaches : liveCaches;

  const archivedSet = useMemo(() => new Set(cache.archivedIds), [cache.archivedIds]);
  const pinnedOrder = useMemo(
    () => new Map(cache.pinnedIds.map((id, i) => [id, i])),
    [cache.pinnedIds],
  );
  const normalizedQuery = query.trim().toLowerCase();

  const archivedSessions = useMemo(() => {
    return [...cache.sessions]
      .filter(s => {
        if (!archivedSet.has(s.sessionId)) return false;
        if (!normalizedQuery) return true;
        return `${getSessionTitle(s)} ${s.cwd || ''} ${s.sessionId}`
          .toLowerCase()
          .includes(normalizedQuery);
      })
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  }, [cache.sessions, archivedSet, normalizedQuery]);

  const handlePullRefresh = useCallback(async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      const tasks: Array<Promise<unknown>> = [onRefreshCache()];
      if (onRefreshHost) {
        for (const host of allHosts) {
          if (host.instanceId !== activeProfile.instanceId) {
            tasks.push(onRefreshHost(host.instanceId));
          }
        }
      }
      await Promise.allSettled(tasks);
    } finally {
      setRefreshing(false);
    }
  }, [activeProfile.instanceId, allHosts, onRefreshCache, onRefreshHost, refreshing]);

  // Detect running -> completed transitions across all paired devices.
  useEffect(() => {
    const prev = prevRunningRef.current;
    const nextRunning: Record<string, boolean> = {};
    const newlyCompleted: string[] = [];
    for (const host of allHosts) {
      const hCache =
        host.instanceId === activeProfile.instanceId ? cache : allCaches?.[host.instanceId];
      for (const s of hCache?.sessions || []) {
        const key = `${host.instanceId}:${s.sessionId}`;
        const isRun = Boolean(s.running);
        nextRunning[key] = isRun;
        if (prev[key] && !isRun) newlyCompleted.push(key);
      }
    }
    prevRunningRef.current = nextRunning;
    if (newlyCompleted.length > 0) {
      const now = Date.now();
      setCompletedRecentAt(cur => {
        const merged = { ...cur };
        for (const k of newlyCompleted) merged[k] = now;
        return merged;
      });
    }
  }, [activeProfile.instanceId, allCaches, allHosts, cache]);

  // 最近对话：最多展示 3 条，状态严格使用 resolveSessionStatus，不把非运行统一标绿
  const recentSessions = useMemo(() => {
    const list: Array<{
      host: HostProfile;
      session: SessionSummary;
      key: string;
      statusKind: SessionStatusKind;
    }> = [];
    for (const host of allHosts) {
      const hCache =
        host.instanceId === activeProfile.instanceId ? cache : allCaches?.[host.instanceId];
      const hostArchived = new Set(hCache?.archivedIds || []);
      for (const s of hCache?.sessions || []) {
        if (hostArchived.has(s.sessionId)) continue;
        if (s.blank || s.origin === 'subagent' || s.parentSessionId) continue;
        const key = `${host.instanceId}:${s.sessionId}`;
        const updatedAt = s.updatedAt ?? 0;
        const completedAt = completedRecentAt[key] ?? 0;
        const statusKind = resolveSessionDot(s, completedAt, now);
        const isActiveStatus =
          statusKind === 'running' ||
          statusKind === 'needs-input' ||
          statusKind === 'error' ||
          statusKind === 'completed';
        const isWithin30m = updatedAt > 0 && now - updatedAt <= RECENT_WINDOW_MS;
        if (!isActiveStatus && !isWithin30m) continue;
        const dismissedAt = dismissedRecent[key];
        if (
          statusKind !== 'running' &&
          statusKind !== 'needs-input' &&
          dismissedAt !== undefined &&
          Math.max(updatedAt, completedAt) <= dismissedAt
        ) {
          continue;
        }
        list.push({ host, session: s, key, statusKind });
      }
    }
    const priority: Record<SessionStatusKind, number> = {
      'needs-input': 0,
      error: 1,
      running: 2,
      completed: 3,
      idle: 4,
    };
    return list
      .sort((a, b) => {
        if (priority[a.statusKind] !== priority[b.statusKind]) {
          return priority[a.statusKind] - priority[b.statusKind];
        }
        return (b.session.updatedAt ?? 0) - (a.session.updatedAt ?? 0);
      })
      .slice(0, RECENT_MAX_ITEMS);
  }, [activeProfile.instanceId, allCaches, allHosts, cache, completedRecentAt, dismissedRecent, now]);

  // Per-host memoized groups; skip grouping computation for collapsed hosts.
  const hostGroupsCacheRef = useRef<
    Map<string, { hostCache: DrawerCacheData | undefined; q: string; result: HostGroupResult }>
  >(new Map());

  const { rows: flatRows, hostLayouts } = useMemo(() => {
    if (tab === 'archived') {
      const archivedRows: DrawerRow[] =
        archivedSessions.length === 0
          ? [{ kind: 'archived-empty', key: '__archived_empty__', estHeight: EMPTY_ROW_HEIGHT }]
          : archivedSessions.map(session => ({
              kind: 'archived-session' as const,
              key: `arch:${session.sessionId}`,
              session,
              estHeight: SESSION_ROW_HEIGHT,
            }));
      return { rows: archivedRows, hostLayouts: [] as HostSectionLayout[] };
    }

    const out: DrawerRow[] = [];
    const layouts: HostSectionLayout[] = [];
    let cursorY = 0;

    allHosts.forEach((host, hostIdx) => {
      const isActiveHost = host.instanceId === activeProfile.instanceId;
      const hostCache = isActiveHost ? cache : allCaches?.[host.instanceId];
      const isExpanded =
        Boolean(normalizedQuery) || (hostExpanded[host.instanceId] ?? isActiveHost);
      const sectionStartY = cursorY;

      out.push({
        kind: 'host-header',
        key: `host:${host.instanceId}`,
        host,
        hostIdx,
        isActiveHost,
        isExpanded,
        hostCache,
        showTopDivider: hostIdx > 0,
        estHeight: HOST_ROW_HEIGHT,
      });
      cursorY += HOST_ROW_HEIGHT;

      if (isExpanded) {
        const cached = hostGroupsCacheRef.current.get(host.instanceId);
        let groupResult: HostGroupResult;
        if (cached && cached.hostCache === hostCache && cached.q === normalizedQuery) {
          groupResult = cached.result;
        } else {
          groupResult = buildHostGroups(hostCache, normalizedQuery);
          hostGroupsCacheRef.current.set(host.instanceId, {
            hostCache,
            q: normalizedQuery,
            result: groupResult,
          });
        }

        const { sessions: hostSessions, groups: hostWsGroups, ungrouped: hostUngrouped } =
          groupResult;

        if (!hostCache?.loaded && hostSessions.length === 0) {
          out.push({
            kind: 'host-loading',
            key: `host-loading:${host.instanceId}`,
            hostIdx,
            estHeight: 48,
          });
          cursorY += 48;
        } else {
          const names = new Map<string, number>();
          for (const { workspace } of hostWsGroups) {
            names.set(workspace.title, (names.get(workspace.title) ?? 0) + 1);
          }
          for (const { workspace, sessions } of hostWsGroups) {
            const wsKey = `${host.instanceId}:${workspace.workspaceId}`;
            const isCollapsed = !normalizedQuery && Boolean(collapsedWs[wsKey]);
            const showAll = Boolean(normalizedQuery) || Boolean(expandedWsAll[wsKey]);
            const preview = workspacePreview(sessions, isActiveHost ? currentSessionId : undefined,
              retained?.host === host.instanceId ? retained.id : undefined);
            const visibleMembers = isCollapsed ? [] : showAll ? sessions : preview;
            const hiddenCount = isCollapsed ? 0 : sessions.length - visibleMembers.length;

            out.push({
              kind: 'ws-header',
              key: `ws:${wsKey}`,
              host,
              hostIdx,
              isActiveHost,
              workspace,
              displayTitle: (names.get(workspace.title) ?? 0) > 1 && workspace.path
                ? workspace.title + ' · ' + workspace.path : workspace.title,
              wsKey,
              sessionCount: sessions.length,
              isCollapsed,
              estHeight: WS_ROW_HEIGHT,
            });
            cursorY += WS_ROW_HEIGHT;

            for (const session of visibleMembers) {
              out.push({
                kind: 'session',
                key: `s:${host.instanceId}:${workspace.workspaceId}:${session.sessionId}`,
                host,
                hostIdx,
                isActiveHost,
                session,
                indented: true,
                estHeight: SESSION_ROW_HEIGHT,
              });
              cursorY += SESSION_ROW_HEIGHT;
            }

            if (!isCollapsed && !normalizedQuery && sessions.length > preview.length) {
              out.push({
                kind: 'ws-toggle-more',
                key: `more:${wsKey}`,
                hostIdx,
                wsKey,
                hiddenCount,
                estHeight: EXPAND_ROW_HEIGHT,
              });
              cursorY += EXPAND_ROW_HEIGHT;
            }
          }

          if (hostUngrouped.length > 0) {
            out.push({
              kind: 'ungrouped-header',
              key: `ungrouped:${host.instanceId}`,
              host,
              hostIdx,
              isActiveHost,
              estHeight: WS_ROW_HEIGHT,
            });
            cursorY += WS_ROW_HEIGHT;

            for (const session of hostUngrouped) {
              out.push({
                kind: 'session',
                key: `s:${host.instanceId}:ungrouped:${session.sessionId}`,
                host,
                hostIdx,
                isActiveHost,
                session,
                indented: true,
                estHeight: SESSION_ROW_HEIGHT,
              });
              cursorY += SESSION_ROW_HEIGHT;
            }
          }

          if (hostSessions.length === 0 && hostWsGroups.length === 0) {
            out.push({
              kind: 'host-empty',
              key: `empty:${host.instanceId}`,
              host,
              hostIdx,
              isActiveHost,
              offline: hostCache?.online === false,
              estHeight: EMPTY_ROW_HEIGHT,
            });
            cursorY += EMPTY_ROW_HEIGHT;
          }
        }
      }

      layouts.push({ y: sectionStartY, height: Math.max(HOST_ROW_HEIGHT, cursorY - sectionStartY) });
    });

    return { rows: out, hostLayouts: layouts };
  }, [
    activeProfile.instanceId,
    allCaches,
    allHosts,
    archivedSessions,
    cache,
    currentSessionId,
    retained,
    collapsedWs,
    expandedWsAll,
    hostExpanded,
    normalizedQuery,
    tab,
  ]);

  // Freeze host section layouts while actively dragging.
  useEffect(() => {
    if (isDraggingRef.current) return;
    hostLayoutsSV.value = hostLayouts;
  }, [hostLayouts, hostLayoutsSV]);

  const handleHostDragStart = useCallback((hostId: string) => {
    isDraggingRef.current = true;
    setDraggingHostId(hostId);
    Vibration.vibrate(14);
    const node = listContainerRef.current;
    if (node && typeof node.measureInWindow === 'function') {
      node.measureInWindow((_x, y, _w, h) => {
        listBoundsRef.current = { y, height: h };
      });
    }
  }, []);

  const handleHostDragStepHaptic = useCallback(() => {
    Vibration.vibrate(8);
  }, []);

  const handleHostDragEdgeAutoScroll = useCallback((absoluteY: number) => {
    const now = Date.now();
    if (now - lastAutoScrollAtRef.current < AUTO_SCROLL_INTERVAL_MS) return;
    const { y, height } = listBoundsRef.current;
    if (height <= 0) return;
    if (absoluteY < y + AUTO_SCROLL_EDGE && scrollOffsetRef.current > 0) {
      lastAutoScrollAtRef.current = now;
      const nextOffset = Math.max(0, scrollOffsetRef.current - AUTO_SCROLL_STEP);
      scrollOffsetRef.current = nextOffset;
      flatListRef.current?.scrollToOffset({ offset: nextOffset, animated: true });
    } else if (absoluteY > y + height - AUTO_SCROLL_EDGE) {
      lastAutoScrollAtRef.current = now;
      const nextOffset = scrollOffsetRef.current + AUTO_SCROLL_STEP;
      scrollOffsetRef.current = nextOffset;
      flatListRef.current?.scrollToOffset({ offset: nextOffset, animated: true });
    }
  }, []);

  const handleHostDragCommit = useCallback(
    (hostId: string, toIdx: number) => {
      const fromIdx = allHostsRef.current.findIndex(h => h.instanceId === hostId);
      if (fromIdx >= 0 && toIdx >= 0 && fromIdx !== toIdx) {
        onReorderHosts?.(fromIdx, toIdx);
      }
    },
    [onReorderHosts],
  );

  const handleHostDragEndCleanup = useCallback(() => {
    isDraggingRef.current = false;
    setDraggingHostId(null);
  }, []);

  const handleNewChatIn = useCallback(
    async (cwd?: string, workspaceId?: string) => {
      const key = workspaceId || cwd || '__default__';
      if (creatingCwd) return;
      setCreatingCwd(key);
      setDrawerError('');
      try {
        await onQuickNewChat(cwd, workspaceId);
        onClose();
      } catch (err) {
        reportError(err, '新建对话失败');
      } finally {
        setCreatingCwd(null);
      }
    },
    [creatingCwd, onClose, onQuickNewChat, reportError],
  );

  const handleNewOnHost = useCallback(
    async (host: HostProfile, isActiveHost: boolean, cwd?: string, workspaceId?: string) => {
      if (isActiveHost) {
        await handleNewChatIn(cwd, workspaceId);
      } else if (onQuickNewChatOnHost) {
        try {
          onClose();
          await onQuickNewChatOnHost(host.instanceId, cwd, workspaceId);
        } catch (err) {
          reportError(err, '新建对话失败');
        }
      }
    },
    [handleNewChatIn, onClose, onQuickNewChatOnHost, reportError],
  );

  const runClientAction = useCallback(
    (task: Promise<unknown>, fallbackError: string) => {
      void task
        .then(() => onRefreshCache())
        .catch(err => reportError(err, fallbackError));
    },
    [onRefreshCache, reportError],
  );

  const sessionActions: SheetAction[] = menuSession
    ? [
        {
          label: pinnedOrder.has(menuSession.sessionId) ? '取消置顶' : '置顶会话',
          icon: pinnedOrder.has(menuSession.sessionId) ? 'PinFilled' : 'Pin',
          onPress: () => {
            const target = menuSession;
            runClientAction(
              pinnedOrder.has(target.sessionId)
                ? client.unpinSession(target.sessionId)
                : client.pinSession(target.sessionId),
              '更新置顶状态失败',
            );
          },
        },
        {
          label: '重命名',
          icon: 'Edit',
          onPress: () => setRenameTarget(menuSession),
        },
        {
          label: archivedSet.has(menuSession.sessionId) ? '恢复会话' : '归档会话',
          icon: 'Archive',
          destructive: !archivedSet.has(menuSession.sessionId),
          onPress: () => {
            const target = menuSession;
            if (archivedSet.has(target.sessionId)) {
              runClientAction(client.unarchiveSession(target.sessionId), '恢复会话失败');
            } else {
              onArchive(target, pinnedOrder.has(target.sessionId));
            }
          },
        },
      ]
    : [];

  const wsActions: SheetAction[] = menuWorkspace
    ? [
        {
          label: '在此工作区新建对话',
          icon: 'PlusCircle',
          onPress: () => void handleNewChatIn(menuWorkspace.path, menuWorkspace.workspaceId),
        },
        {
          label: '重命名工作区',
          icon: 'Edit',
          onPress: () => setRenameWsTarget(menuWorkspace),
        },
        {
          label: '移除工作区',
          icon: 'Trash',
          destructive: true,
          onPress: () => {
            const target = menuWorkspace;
            runClientAction(client.deleteWorkspace(target.workspaceId), '移除工作区失败');
          },
        },
      ]
    : [];

  const handleToggleSearch = useCallback(() => {
    if (showSearch) {
      Keyboard.dismiss();
      setQuery('');
    }
    setShowSearch(!showSearch);
  }, [showSearch]);

  const handleScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    scrollOffsetRef.current = e.nativeEvent.contentOffset.y;
  }, []);

  const renderActiveOrPeerSession = useCallback(
    (host: HostProfile, isActiveHost: boolean, item: SessionSummary, indented: boolean) => {
      const isActive = isActiveHost && item.sessionId === currentSessionId;
      const isPinned = isActiveHost && pinnedOrder.has(item.sessionId);
      const sKey = `${host.instanceId}:${item.sessionId}`;
      const completedAt = completedRecentAt[sKey] ?? 0;
      const dotKind = resolveSessionDot(item, completedAt, now);
      const title = getSessionTitle(item);
      const statusText = getStatusLabel(dotKind);
      const row = bindRow(item);

      return (
        <View ref={row.ref} collapsable={false}
          style={[
            styles.sessionRowOuter,
            indented && styles.sessionRowIndented,
            isActive && { backgroundColor: theme.accentSoft },
          ]}
        >
          {isActive ? (
            <View style={[styles.activeIndicatorBar, { backgroundColor: theme.accent }]} />
          ) : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${title}${statusText ? `，${statusText}` : ''}`}
            accessibilityState={{ selected: isActive }}
            style={({ pressed }) => [
              styles.sessionHitArea,
              pressed && { opacity: 0.65 },
            ]}
            onPress={() => {
              Keyboard.dismiss();
              onClose();
              if (isActiveHost) {
                onSelectSession(item);
              } else if (onSelectHostSession) {
                onSelectHostSession(host.instanceId, item);
              }
            }}
            onLongPress={isActiveHost ? row.open : undefined}
          >
            <View style={styles.dotSlot}>
              <StatusDot kind={dotKind} theme={theme} size={7} active={open} />
            </View>
            <Text
              style={[
                styles.sessionTitle,
                {
                  color: theme.text,
                  fontWeight: isActive ? '600' : '400',
                },
              ]}
              numberOfLines={2}
            >
              {title}
            </Text>
            <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.timeText,
              { color: dotKind === 'needs-input' ? theme.warning : theme.textMuted }]}>
              {dotKind === 'needs-input' ? statusText : formatRelativeTime(item.updatedAt, now)}
            </Text>
          </Pressable>
          {isPinned ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`取消置顶 ${title}`}
              style={({ pressed }) => [styles.pinActionBtn, pressed && { opacity: 0.6 }]}
              onPress={() => runClientAction(client.unpinSession(item.sessionId), '取消置顶失败')}
            >
              <DshIcon name="PinFilled" size={14} color={theme.accent} />
            </Pressable>
          ) : null}
        </View>
      );
    },
    [
      bindRow,
      client,
      completedRecentAt,
      now,
      currentSessionId,
      onClose,
      onSelectHostSession,
      onSelectSession,
      open,
      pinnedOrder,
      runClientAction,
      theme,
    ],
  );

  const multiHostDragAllowed =
    allHosts.length > 1 && Boolean(onReorderHosts) && !normalizedQuery;

  const renderRow = useCallback(
    ({ item }: { item: DrawerRow }) => {
      if (item.kind === 'archived-empty') {
        return (
          <View style={styles.emptyBlock}>
            <Text style={[styles.emptyText, { color: theme.textMuted }]}>{normalizedQuery ? '没有匹配的已归档会话' : '暂无已归档会话'}</Text>
          </View>
        );
      }

      if (item.kind === 'archived-session') {
        return renderActiveOrPeerSession(activeProfile, true, item.session, false);
      }

      const wrapHostRow = (content: React.ReactElement): React.ReactElement => {
        if (allHosts.length <= 1) return content;
        const isDraggingThis =
          draggingHostId !== null && allHosts[item.hostIdx]?.instanceId === draggingHostId;
        return (
          <HostAnimatedRow
            hostIdx={item.hostIdx}
            dragFromIdxSV={dragFromIdxSV}
            dragToIdxSV={dragToIdxSV}
            dragTranslateYSV={dragTranslateYSV}
            hostLayoutsSV={hostLayoutsSV}
            isDraggingThis={isDraggingThis}
            theme={theme}
          >
            {content}
          </HostAnimatedRow>
        );
      };

      if (item.kind === 'host-header') {
        const { host, hostIdx, isActiveHost, isExpanded, hostCache, showTopDivider } = item;
        const signal = getSignalQuality(hostCache?.online, hostCache?.pingMs, theme);
        const isDraggingThis = draggingHostId === host.instanceId;

        return wrapHostRow(
          <View
            style={[
              styles.peerHostHeader,
              showTopDivider && !isDraggingThis
                ? { borderTopColor: theme.divider, borderTopWidth: StyleSheet.hairlineWidth }
                : null,
              isDraggingThis && {
                borderColor: theme.accent,
                borderWidth: 1,
                borderRadius: UI.radius.control,
              },
            ]}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`宿主 ${host.label}${isActiveHost && allHosts.length > 1 ? '，当前宿主' : ''}，${signal.label}`}
              accessibilityState={{ expanded: isExpanded }}
              style={({ pressed }) => [styles.peerHostHit, pressed && { opacity: 0.68 }]}
              onPress={() => {
                if (draggingHostId !== null) return;
                const nextOpen = !isExpanded;
                setHostExpanded(prev => ({ ...prev, [host.instanceId]: nextOpen }));
                if (nextOpen && onRefreshHost) {
                  void onRefreshHost(host.instanceId).catch(err =>
                    reportError(err, `刷新宿主 ${host.label} 失败`),
                  );
                }
              }}
            >
              <DshIcon
                name={isExpanded ? 'ChevronDown' : 'ChevronRight'}
                size={15}
                color={theme.textMuted}
              />
              <View
                style={[
                  styles.deviceStatusDot,
                  {
                    backgroundColor:
                      hostCache?.online === false
                        ? theme.warning
                        : hostCache?.online === true
                          ? theme.success
                          : theme.textMuted,
                  },
                ]}
              />
              <Text style={[styles.deviceName, { color: theme.text }]} numberOfLines={1}>
                {host.label}
              </Text>
              {isActiveHost && allHosts.length > 1 ? (
                <View style={[styles.currentHostBadge, { backgroundColor: theme.accentSoft }]}>
                  <Text style={[styles.currentHostText, { color: theme.accent }]}>当前</Text>
                </View>
              ) : null}
            </Pressable>

            {hostCache?.pingMs !== null && hostCache?.pingMs !== undefined ? (
              <View
                style={styles.latencyBox}
                accessible
                accessibilityLabel={`延迟 ${hostCache.pingMs} 毫秒，${signal.label}`}
              >
                <Text style={[styles.latencyText, { color: theme.textSecondary }]}>
                  {hostCache.pingMs} ms
                </Text>
                <View style={styles.signalBars}>
                  <View
                    style={[
                      styles.bar,
                      { height: 4, backgroundColor: signal.litBars >= 1 ? signal.color : theme.border },
                    ]}
                  />
                  <View
                    style={[
                      styles.bar,
                      { height: 7, backgroundColor: signal.litBars >= 2 ? signal.color : theme.border },
                    ]}
                  />
                  <View
                    style={[
                      styles.bar,
                      { height: 10, backgroundColor: signal.litBars >= 3 ? signal.color : theme.border },
                    ]}
                  />
                </View>
              </View>
            ) : null}

            {multiHostDragAllowed ? (
              <HostDragHandle
                hostId={host.instanceId}
                hostIdx={hostIdx}
                hostCount={allHosts.length}
                hostLabel={host.label}
                enabled={multiHostDragAllowed}
                theme={theme}
                dragFromIdxSV={dragFromIdxSV}
                dragToIdxSV={dragToIdxSV}
                dragTranslateYSV={dragTranslateYSV}
                hostLayoutsSV={hostLayoutsSV}
                hostDragActiveSV={hostDragActiveSV}
                onDragStart={handleHostDragStart}
                onDragStepHaptic={handleHostDragStepHaptic}
                onDragEdgeAutoScroll={handleHostDragEdgeAutoScroll}
                onDragCommit={handleHostDragCommit}
                onDragEndCleanup={handleHostDragEndCleanup}
              />
            ) : null}
          </View>,
        );
      }

      if (item.kind === 'host-loading') {
        return wrapHostRow(
          <View style={styles.hostLoadingRow} accessibilityState={{ busy: true }}>
            <ActivityIndicator size="small" color={theme.accent} />
          </View>,
        );
      }

      if (item.kind === 'ws-header') {
        const { host, isActiveHost, workspace, wsKey, sessionCount, isCollapsed } = item;
        const isCreating =
          creatingCwd === workspace.workspaceId || creatingCwd === workspace.path;
        return wrapHostRow(
          <View style={styles.wsHeader}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`工作区 ${item.displayTitle}${sessionCount > 0 ? `，${sessionCount} 条会话` : ''}`}
              accessibilityState={{ expanded: !isCollapsed }}
              style={({ pressed }) => [styles.wsTitleHit, pressed && { opacity: 0.65 }]}
              onPress={() => setCollapsedWs(prev => ({ ...prev, [wsKey]: !prev[wsKey] }))}
            >
              <DshIcon
                name={isCollapsed ? 'ChevronRight' : 'ChevronDown'}
                size={14}
                color={theme.textMuted}
              />
              <DshIcon name="Folder" size={16} color={theme.textSecondary} />
              <Text style={[styles.wsTitle, { color: theme.text }]} numberOfLines={1} ellipsizeMode="middle">
                {item.displayTitle}
              </Text>
              {isCollapsed && sessionCount > 0 ? (
                <Text style={[styles.wsCountText, { color: theme.textMuted }]}>{sessionCount}</Text>
              ) : null}
            </Pressable>

            {isActiveHost ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`工作区 ${workspace.title} 更多操作`}
                style={({ pressed }) => [styles.wsActionBtn, pressed && { opacity: 0.6 }]}
                onPress={() => setMenuWorkspace(workspace)}
              >
                <DshIcon name="DotsHorizontalMoreMenu" size={16} color={theme.textMuted} />
              </Pressable>
            ) : null}

            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`在 ${workspace.title} 新建对话`}
              accessibilityState={{ disabled: Boolean(creatingCwd), busy: isCreating }}
              style={({ pressed }) => [styles.wsActionBtn, pressed && { opacity: 0.6 }]}
              onPress={() => void handleNewOnHost(host, isActiveHost, workspace.path, workspace.workspaceId)}
              disabled={Boolean(creatingCwd)}
            >
              {isCreating ? (
                <ActivityIndicator size="small" color={theme.accent} />
              ) : (
                <DshIcon name="PlusCircle" size={17} color={theme.textSecondary} />
              )}
            </Pressable>
          </View>,
        );
      }

      if (item.kind === 'ungrouped-header') {
        const { host, isActiveHost } = item;
        return wrapHostRow(
          <View style={styles.wsHeader}>
            <View style={[styles.wsTitleHit, { paddingLeft: 22 }]}>
              <DshIcon name="Chat" size={16} color={theme.textMuted} />
              <Text style={[styles.wsTitle, { color: theme.textMuted }]} numberOfLines={1}>
                其他会话
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="新建对话"
              accessibilityState={{ disabled: Boolean(creatingCwd) }}
              style={({ pressed }) => [styles.wsActionBtn, pressed && { opacity: 0.6 }]}
              onPress={() => void handleNewOnHost(host, isActiveHost, undefined)}
              disabled={Boolean(creatingCwd)}
            >
              <DshIcon name="PlusCircle" size={17} color={theme.textSecondary} />
            </Pressable>
          </View>,
        );
      }

      if (item.kind === 'session') {
        return wrapHostRow(
          renderActiveOrPeerSession(item.host, item.isActiveHost, item.session, item.indented),
        );
      }

      if (item.kind === 'ws-toggle-more') {
        const expanding = item.hiddenCount > 0;
        return wrapHostRow(
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={expanding ? `展开其余 ${item.hiddenCount} 条会话` : '收起会话列表'}
            style={({ pressed }) => [styles.expandMoreRow, pressed && { opacity: 0.65 }]}
            onPress={() =>
              setExpandedWsAll(prev => ({ ...prev, [item.wsKey]: expanding }))
            }
          >
            <Text style={[styles.expandMoreText, { color: theme.textMuted }]}>
              {expanding ? `展开其余 ${item.hiddenCount} 条` : '收起'}
            </Text>
            <DshIcon
              name={expanding ? 'ChevronDown' : 'ChevronUp'}
              size={14}
              color={theme.textMuted}
            />
          </Pressable>,
        );
      }

      if (item.kind === 'host-empty') {
        return wrapHostRow(
          <View style={styles.hostEmptyBlock}>
            <Text style={[styles.emptyText, { color: theme.textMuted }]}>
              {normalizedQuery ? '没有匹配的会话' : item.offline ? '设备暂不可达' : '暂无会话'}
            </Text>
            {normalizedQuery ? (
              <Pressable accessibilityRole="button" onPress={() => setQuery('')} style={styles.emptyNewBtn}>
                <Text style={{ color: theme.accent }}>清除搜索</Text>
              </Pressable>
            ) : !item.offline ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="新建对话"
                style={({ pressed }) => [
                  styles.emptyNewBtn,
                  { backgroundColor: theme.accent },
                  pressed && { opacity: 0.8 },
                ]}
                onPress={() => void handleNewOnHost(item.host, item.isActiveHost, undefined)}
              >
                <DshIcon name="Plus" size={14} color={theme.accentText} />
                <Text style={[styles.emptyNewText, { color: theme.accentText }]}>新建对话</Text>
              </Pressable>
            ) : null}
          </View>,
        );
      }

      return null;
    },
    [
      activeProfile,
      allHosts,
      normalizedQuery,
      creatingCwd,
      dragFromIdxSV,
      dragToIdxSV,
      dragTranslateYSV,
      draggingHostId,
      handleHostDragCommit,
      handleHostDragEdgeAutoScroll,
      handleHostDragEndCleanup,
      handleHostDragStart,
      handleHostDragStepHaptic,
      handleNewOnHost,
      hostDragActiveSV,
      hostLayoutsSV,
      multiHostDragAllowed,
      onRefreshHost,
      renderActiveOrPeerSession,
      reportError,
      theme,
    ],
  );

  const keyExtractor = useCallback((item: DrawerRow) => item.key, []);

  const panelAnimStyle = useAnimatedStyle(() => ({
    transform: [
      {
        translateX: interpolate(
          progress.value,
          [0, 1],
          [-drawerWidthSV.value, 0],
          Extrapolation.CLAMP,
        ),
      },
    ],
  }));

  const backdropAnimStyle = useAnimatedStyle(() => ({
    opacity: interpolate(progress.value, [0, 1], [0, 0.45], Extrapolation.CLAMP),
  }));

  // Render list header as a React element so FlatList keeps TextInput mounted & focused while typing.
  const listHeaderElement = (
    <View>
      {/* 1. 最近对话（可随主列表一起滚动，默认最多 3 条） */}
      <View style={[styles.attentionWrap, { borderBottomColor: theme.divider }, showSearch && { display: 'none' }]}>
        <View style={styles.attentionHeaderRow}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`最近对话${recentSessions.length > 0 ? `，${recentSessions.length} 条` : '，近半小时暂无'}`}
            disabled={!recentSessions.length}
            accessibilityState={{ expanded: attentionOpen, disabled: !recentSessions.length }}
            style={({ pressed }) => [styles.attentionHeader, pressed && { opacity: 0.7 }]}
            onPress={() => setAttentionOpen(v => !v)}
          >
            <Text style={[styles.attentionTitle, { color: theme.text }]}>
              最近对话{recentSessions.length > 0 ? ` (${recentSessions.length})` : ''}
            </Text>
            {recentSessions.length ? <DshIcon
              name={attentionOpen ? 'ChevronDown' : 'ChevronRight'}
              size={15}
              color={theme.textMuted}
            /> : <Text style={[styles.emptyRecentText, { color: theme.textMuted }]}>近半小时暂无</Text>}
          </Pressable>
          {attentionOpen &&
          recentSessions.some(item => item.statusKind !== 'running' && item.statusKind !== 'needs-input') ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="清空最近对话"
              style={({ pressed }) => [styles.clearRecentBtn, pressed && { opacity: 0.65 }]}
              onPress={() => {
                const now = Date.now();
                setDismissedRecent(prev => {
                  const next = { ...prev };
                  for (const item of recentSessions) {
                    if (item.statusKind !== 'running' && item.statusKind !== 'needs-input') {
                      next[item.key] = Math.max(
                        item.session.updatedAt ?? 0,
                        completedRecentAt[item.key] ?? 0,
                        now,
                      );
                    }
                  }
                  return next;
                });
              }}
            >
              <Text style={[styles.clearRecentText, { color: theme.textMuted }]}>清空</Text>
            </Pressable>
          ) : null}
        </View>

        {attentionOpen && recentSessions.length > 0 ? (
          <View style={styles.attentionList}>
            {recentSessions.map(entry => {
              const { host, session: item, key, statusKind } = entry;
              const row = bindRow(item);
              const isOtherHost = host.instanceId !== activeProfile.instanceId;
              const title = getSessionTitle(item);
              const current = !isOtherHost && item.sessionId === currentSessionId;
              const canDismiss = statusKind !== 'running' && statusKind !== 'needs-input';
              const statusLabel = getStatusLabel(statusKind);
              const trailingText =
                statusKind === 'running' || statusKind === 'needs-input' || statusKind === 'error'
                  ? statusLabel
                  : formatRelativeTime(item.updatedAt, now);
              const trailingColor =
                statusKind === 'needs-input'
                  ? theme.warning
                  : statusKind === 'error'
                    ? theme.danger
                    : statusKind === 'running'
                      ? theme.accent
                      : theme.textMuted;

              return (
                <View key={`recent-${key}`} ref={row.ref} collapsable={false} style={[
                  styles.attentionRow, current && { backgroundColor: theme.accentSoft },
                ]}>
                  {current && <View style={[styles.activeIndicatorBar, { backgroundColor: theme.accent }]} />}
                  <Pressable
                    accessibilityState={{ selected: current }}
                    accessibilityRole="button"
                    accessibilityLabel={`${title}${statusLabel ? `，${statusLabel}` : ''}`}
                    onLongPress={isOtherHost ? undefined : row.open}
                    style={({ pressed }) => [styles.attentionItemHit, pressed && { opacity: 0.65 }]}
                    onPress={() => {
                      Keyboard.dismiss();
                      onClose();
                      if (isOtherHost && onSelectHostSession) {
                        onSelectHostSession(host.instanceId, item);
                      } else {
                        onSelectSession(item);
                      }
                    }}
                  >
                    <View style={styles.dotSlot}>
                      {statusKind === 'idle' ? (
                        <View style={[styles.neutralRecentDot, { backgroundColor: theme.border }]} />
                      ) : (
                        <StatusDot kind={statusKind} theme={theme} size={7} active={open} />
                      )}
                    </View>
                    <View style={styles.attentionCopy}>
                      <Text style={[styles.attTitle, { color: theme.text, fontWeight: current ? '600' : '500' }]} numberOfLines={2}>
                        {title}
                      </Text>
                      <Text style={[styles.attSub, { color: theme.textMuted }]} numberOfLines={1}>
                        {allHosts.length > 1
                          ? `${host.label} · ${pathBasename(item.cwd) || '会话'}`
                          : pathBasename(item.cwd) || host.label}
                      </Text>
                    </View>
                    <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.timeText, { color: trailingColor }]}>{trailingText}</Text>
                  </Pressable>

                  {canDismiss ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`从最近对话移除 ${title}`}
                      style={({ pressed }) => [styles.dismissBtn, pressed && { opacity: 0.6 }]}
                      onPress={() =>
                        setDismissedRecent(prev => ({
                          ...prev,
                          [key]: Math.max(
                            item.updatedAt ?? 0,
                            completedRecentAt[key] ?? 0,
                            Date.now(),
                          ),
                        }))
                      }
                    >
                      <DshIcon name="CloseBold" size={13} color={theme.textMuted} />
                    </Pressable>
                  ) : null}
                </View>
              );
            })}
          </View>
        ) : null}
      </View>

      {/* 2. Tabs: 工作区 | 已归档 + Search */}
      <View
        style={[styles.tabBar, { borderBottomColor: theme.divider }]}
        accessibilityRole="tablist"
      >
        <Pressable
          accessibilityRole="tab"
          accessibilityLabel="工作区"
          accessibilityState={{ selected: tab === 'workspaces' }}
          style={[
            styles.tabItem,
            tab === 'workspaces' && {
              borderBottomColor: theme.accent,
              borderBottomWidth: 2,
            },
          ]}
          onPress={() => setTab('workspaces')}
        >
          <Text
            style={[
              styles.tabText,
              { color: tab === 'workspaces' ? theme.accent : theme.textMuted },
            ]}
          >
            工作区
          </Text>
        </Pressable>
        <View style={[styles.tabSep, { backgroundColor: theme.divider }]} />
        <Pressable
          accessibilityRole="tab"
          accessibilityLabel="已归档"
          accessibilityState={{ selected: tab === 'archived' }}
          style={[
            styles.tabItem,
            tab === 'archived' && {
              borderBottomColor: theme.accent,
              borderBottomWidth: 2,
            },
          ]}
          onPress={() => setTab('archived')}
        >
          <Text
            style={[
              styles.tabText,
              { color: tab === 'archived' ? theme.accent : theme.textMuted },
            ]}
          >
            已归档
          </Text>
        </Pressable>
        <View style={styles.flexSpacer} />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={showSearch ? '关闭搜索' : '搜索会话'}
          accessibilityState={{ expanded: showSearch }}
          style={({ pressed }) => [styles.searchToggleBtn, pressed && { opacity: 0.6 }]}
          onPress={handleToggleSearch}
        >
          <DshIcon
            name={showSearch ? 'CloseBold' : 'MagnifyingGlassSearch'}
            size={showSearch ? 15 : 18}
            color={showSearch ? theme.accent : theme.textSecondary}
          />
        </Pressable>
      </View>

      {showSearch ? (
        <View style={[styles.searchRow, { borderBottomColor: theme.divider }]}>
          <View
            style={[
              styles.searchField,
              { backgroundColor: theme.surfaceAlt, borderColor: theme.divider },
            ]}
          >
            <TextInput
              accessibilityLabel="搜索会话标题或目录"
              style={[styles.searchInput, { color: theme.text }]}
              value={query}
              onChangeText={setQuery}
              placeholder="搜索标题或目录"
              autoCorrect={false}
              autoCapitalize="none"
              placeholderTextColor={theme.placeholder}
              autoFocus
              returnKeyType="search"
            />
            {query.length > 0 ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="清空搜索"
                style={styles.clearSearchBtn}
                onPress={() => setQuery('')}
              >
                <DshIcon name="CloseBold" size={14} color={theme.textMuted} />
              </Pressable>
            ) : null}
          </View>
        </View>
      ) : null}
    </View>
  );

  return (
    <View
      style={styles.overlayRoot}
      pointerEvents={open ? 'auto' : 'none'}
      accessibilityElementsHidden={!open}
      importantForAccessibility={open ? 'auto' : 'no-hide-descendants'}
    >
      {/* Smooth backdrop */}
      <Animated.View
        style={[styles.backdrop, backdropAnimStyle]}
        pointerEvents={open ? 'auto' : 'none'}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="关闭侧边栏"
          style={StyleSheet.absoluteFill}
          onPress={onClose}
        />
      </Animated.View>

      {/* Edge-to-edge full-height sliding panel */}
      <Animated.View
        accessibilityViewIsModal={open}
        style={[
          styles.panel,
          {
            width: drawerWidth,
            backgroundColor: theme.surface,
            borderRightColor: theme.divider,
            paddingTop: insets.top + 4,
          },
          panelAnimStyle,
        ]}
      >
        {drawerError ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`错误提示：${drawerError}，点击关闭`}
            accessibilityLiveRegion="polite"
            style={[styles.errorBanner, { backgroundColor: theme.dangerSoft }]}
            onPress={() => setDrawerError('')}
          >
            <Text style={[styles.errorBannerText, { color: theme.danger }]} numberOfLines={2}>
              {drawerError}
            </Text>
            <DshIcon name="CloseBold" size={14} color={theme.danger} />
          </Pressable>
        ) : null}

        {/* Scrollable virtualized body (Recent + Tabs + Search + Device/Workspace/Session tree) */}
        {!cache.loaded && cache.sessions.length === 0 && allHosts.length === 1 ? (
          <View style={styles.flexContainer}>
            {listHeaderElement}
            <View style={styles.center} accessibilityState={{ busy: true }}>
              <ActivityIndicator color={theme.accent} />
            </View>
          </View>
        ) : (
          <View ref={listContainerRef} collapsable={false} style={styles.flexContainer}>
            <FlatList
              ref={flatListRef}
              data={flatRows}
              keyExtractor={keyExtractor}
              renderItem={renderRow}
              ListHeaderComponent={listHeaderElement}
              scrollEnabled={draggingHostId === null}
              maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
              onScrollBeginDrag={() => {
                cancelRelease();
                setHeld({ host: activeProfile.instanceId, now, cache, allCaches });
              }}
              onScrollEndDrag={() => {
                cancelRelease();
                releaseTimer.current = setTimeout(releaseRows, 120);
              }}
              onMomentumScrollBegin={() => {
                cancelRelease();
                // An interrupted Android fling can omit momentum-end.
                releaseTimer.current = setTimeout(releaseRows, 4000);
              }}
              onMomentumScrollEnd={releaseRows}
              onViewableItemsChanged={onVisibleRows}
              onScroll={handleScroll}
              scrollEventThrottle={32}
              contentContainerStyle={styles.treeBody}
              showsVerticalScrollIndicator={false}
              keyboardDismissMode="on-drag"
              keyboardShouldPersistTaps="handled"
              initialNumToRender={16}
              maxToRenderPerBatch={14}
              windowSize={7}
              refreshControl={
                <RefreshControl
                  refreshing={refreshing}
                  onRefresh={() => void handlePullRefresh()}
                  tintColor={theme.accent}
                  colors={[theme.accent]}
                  progressBackgroundColor={theme.elevated}
                />
              }
            />
          </View>
        )}

        {/* Bottom Footer: Tether app branding + theme/settings buttons (48dp hit targets) */}
        <View
          style={[
            styles.footer,
            {
              borderTopColor: theme.divider,
              backgroundColor: theme.surface,
              paddingBottom: Math.max(insets.bottom, 10),
            },
          ]}
        >
          <View style={styles.footerBrand}>
            <Image
              source={require('../../assets/icon.png')}
              style={[styles.footerLogo, { borderColor: theme.divider }]}
              resizeMode="cover"
            />
            <Text style={[styles.footerName, { color: theme.text }]} numberOfLines={1}>
              Tether
            </Text>
          </View>
          <View style={styles.flexSpacer} />
          <View ref={themeBtnRef} collapsable={false}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={theme.mode === 'dark' ? '切换为浅色主题' : '切换为深色主题'}
              style={({ pressed }) => [styles.footerIconHit, pressed && { opacity: 0.7 }]}
              onPress={handlePressThemeToggle}
            >
              <View style={[styles.footerCircleVisual, { backgroundColor: theme.surfaceAlt }]}>
                <Animated.View style={themeIconAnimStyle}>
                  <DshIcon
                    name={theme.mode === 'dark' ? 'Sun' : 'Moon'}
                    size={18}
                    color={theme.text}
                  />
                </Animated.View>
              </View>
            </Pressable>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="打开设置"
            style={({ pressed }) => [styles.footerIconHit, pressed && { opacity: 0.7 }]}
            onPress={() => {
              onClose();
              onOpenSettings();
            }}
          >
            <View style={[styles.footerCircleVisual, { backgroundColor: theme.surfaceAlt }]}>
              <DshIcon name="SettingsCog" size={18} color={theme.text} />
            </View>
          </Pressable>
        </View>
      </Animated.View>

      <ActionSheetModal
        visible={Boolean(menuSession)}
        anchor={selection?.anchor}
        edgeToEdge
        title={menuSession ? getSessionTitle(menuSession) : undefined}
        subtitle={menuSession?.cwd}
        actions={sessionActions}
        theme={theme}
        onClose={dismiss}
      />

      <TextPromptModal
        visible={Boolean(renameTarget)}
        title="重命名会话"
        initialValue={renameTarget ? getSessionTitle(renameTarget) : ''}
        placeholder="输入新标题"
        theme={theme}
        onConfirm={val => {
          if (!renameTarget) return;
          const target = renameTarget;
          setRenameTarget(null);
          runClientAction(
            client.renameSession({ sessionId: target.sessionId, title: val }),
            '重命名会话失败',
          );
        }}
        onClose={() => setRenameTarget(null)}
      />

      <ActionSheetModal
        visible={Boolean(menuWorkspace)}
        title={menuWorkspace?.title}
        subtitle={menuWorkspace?.path}
        actions={wsActions}
        theme={theme}
        onClose={() => setMenuWorkspace(null)}
      />

      <TextPromptModal
        visible={Boolean(renameWsTarget)}
        title="重命名工作区"
        initialValue={renameWsTarget?.title || ''}
        placeholder="输入工作区名称"
        theme={theme}
        onConfirm={val => {
          if (!renameWsTarget) return;
          const target = renameWsTarget;
          setRenameWsTarget(null);
          runClientAction(
            client.renameWorkspace({ workspaceId: target.workspaceId, title: val }),
            '重命名工作区失败',
          );
        }}
        onClose={() => setRenameWsTarget(null)}
      />
    </View>
  );
});

const styles = StyleSheet.create({
  overlayRoot: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 50,
    elevation: 50,
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: '#000000',
  },
  panel: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
    borderRightWidth: StyleSheet.hairlineWidth,
    shadowColor: '#000',
    shadowOffset: { width: 4, height: 0 },
    shadowOpacity: 0.18,
    shadowRadius: 16,
    elevation: 12,
  },
  flexContainer: {
    flex: 1,
  },
  flexSpacer: {
    flex: 1,
  },
  errorBanner: {
    paddingHorizontal: UI.pagePadding,
    paddingVertical: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  errorBannerText: {
    ...UI.typography.meta,
    flex: 1,
  },
  attentionWrap: {
    paddingHorizontal: UI.pagePadding,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  attentionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: UI.hit,
  },
  attentionHeader: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: UI.hit,
    gap: 6,
  },
  attentionTitle: {
    ...UI.typography.sectionTitle,
  },
  clearRecentBtn: {
    minHeight: UI.hit,
    minWidth: UI.hit,
    alignItems: 'flex-end',
    justifyContent: 'center',
  },
  clearRecentText: {
    ...UI.typography.meta,
  },
  attentionList: {
    gap: 2,
  },
  attentionRow: {
    marginHorizontal: -6,
    paddingLeft: 8,
    borderRadius: UI.radius.control,
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: UI.hit,
  },
  attentionItemHit: {
    paddingVertical: 5,
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: UI.hit,
    gap: 10,
    minWidth: 0,
  },
  attentionCopy: {
    flex: 1,
    minWidth: 0,
  },
  neutralRecentDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    flexShrink: 0,
  },
  attTitle: {
    ...UI.typography.menu,
    fontWeight: '500',
  },
  attSub: {
    ...UI.typography.meta,
  },
  dismissBtn: {
    width: UI.hit,
    height: UI.hit,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: -12,
  },
  emptyRecentText: {
    ...UI.typography.meta,
    flexShrink: 1,
  },
  tabBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: UI.pagePadding,
    paddingRight: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
    minHeight: UI.hit,
    gap: 10,
  },
  tabItem: {
    minHeight: UI.hit,
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  tabText: {
    ...UI.typography.sectionTitle,
  },
  tabSep: {
    width: 1,
    height: 14,
  },
  searchToggleBtn: {
    width: UI.hit,
    height: UI.hit,
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchRow: {
    paddingHorizontal: UI.pagePadding,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  searchField: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: UI.hit,
    borderRadius: UI.radius.control,
    borderWidth: StyleSheet.hairlineWidth,
    paddingLeft: 12,
    paddingRight: 2,
  },
  searchInput: {
    flex: 1,
    minHeight: 44,
    ...UI.typography.menu,
    paddingVertical: 8,
  },
  clearSearchBtn: {
    width: UI.hit,
    height: UI.hit,
    alignItems: 'center',
    justifyContent: 'center',
  },
  treeBody: {
    paddingBottom: 24,
  },
  peerHostHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: HOST_ROW_HEIGHT,
    paddingLeft: UI.pagePadding,
    paddingRight: 6,
    gap: 4,
  },
  peerHostHit: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: HOST_ROW_HEIGHT,
    gap: 8,
    minWidth: 0,
  },
  deviceStatusDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
    flexShrink: 0,
  },
  deviceName: {
    ...UI.typography.sectionTitle,
    fontWeight: '700',
    flexShrink: 1,
  },
  currentHostBadge: {
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  currentHostText: {
    ...UI.typography.meta,
    fontWeight: '600',
  },
  latencyBox: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 4,
    paddingRight: 6,
  },
  latencyText: {
    ...UI.typography.meta,
    fontWeight: '500',
  },
  signalBars: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 1.5,
    paddingBottom: 3,
  },
  bar: {
    width: 2.5,
    borderRadius: 1,
  },
  dragHandleBtn: {
    width: UI.hit,
    height: UI.hit,
    alignItems: 'center',
    justifyContent: 'center',
  },
  hostLoadingRow: {
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  wsHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: WS_ROW_HEIGHT,
    paddingLeft: UI.pagePadding + 8,
    paddingRight: 4,
  },
  wsTitleHit: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: WS_ROW_HEIGHT,
    gap: 8,
    minWidth: 0,
  },
  wsTitle: {
    ...UI.typography.sectionTitle,
    flexShrink: 1,
  },
  wsCountText: {
    ...UI.typography.meta,
  },
  wsActionBtn: {
    width: UI.hit,
    height: UI.hit,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sessionRowOuter: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: SESSION_ROW_HEIGHT,
    marginHorizontal: 10,
    borderRadius: UI.radius.control,
    overflow: 'hidden',
  },
  dotSlot: { width: 12, alignItems: 'center' },
  sessionRowIndented: {
    // Match workspace label after its chevron and folder icons.
    marginLeft: UI.pagePadding + 12 + 12,
  },
  activeIndicatorBar: {
    position: 'absolute', left: 0, top: 9, bottom: 9,
    width: 3,
    borderRadius: 1.5,
  },
  sessionHitArea: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: SESSION_ROW_HEIGHT,
    paddingHorizontal: 10,
    gap: 8,
    minWidth: 0,
  },
  sessionTitle: {
    ...UI.typography.menu,
    flex: 1,
  },
  timeText: {
    ...UI.typography.meta,
    width: 56,
    textAlign: 'right',
    fontVariant: ['tabular-nums'],
    flexShrink: 0,
  },
  pinActionBtn: {
    width: UI.hit,
    height: UI.hit,
    alignItems: 'center',
    justifyContent: 'center',
  },
  expandMoreRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: EXPAND_ROW_HEIGHT,
    paddingLeft: 34,
    gap: 4,
  },
  expandMoreText: {
    ...UI.typography.secondary,
  },
  hostEmptyBlock: {
    minHeight: EMPTY_ROW_HEIGHT,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
    gap: 8,
  },
  emptyBlock: {
    minHeight: EMPTY_ROW_HEIGHT,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 24,
  },
  emptyText: {
    ...UI.typography.secondary,
  },
  emptyNewBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: UI.hit,
    borderRadius: UI.radius.pill,
    paddingHorizontal: 18,
    gap: 6,
  },
  emptyNewText: {
    ...UI.typography.primaryButton,
  },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 32,
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: UI.pagePadding,
    paddingRight: 8,
    paddingTop: 6,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  footerBrand: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flexShrink: 1,
  },
  footerLogo: {
    width: 28,
    height: 28,
    borderRadius: 8,
    backgroundColor: '#FFFFFF',
    borderWidth: StyleSheet.hairlineWidth,
  },
  footerName: {
    ...UI.typography.sectionTitle,
    fontWeight: '700',
    letterSpacing: 0.2,
    flexShrink: 1,
  },
  footerIconHit: {
    width: UI.hit,
    height: UI.hit,
    alignItems: 'center',
    justifyContent: 'center',
  },
  footerCircleVisual: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
