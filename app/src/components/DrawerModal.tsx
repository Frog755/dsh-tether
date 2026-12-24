import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  BackHandler,
  Dimensions,
  Image,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  Vibration,
  View,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  Extrapolation,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { DshBridgeClient } from '../core/client.ts';
import { formatRelativeTime, getSessionTitle, pathBasename, resolveSessionStatus } from '../core/sync.ts';
import type { HostProfile, SessionSummary, WorkspaceView } from '../core/types.ts';
import type { AppTheme } from '../theme.ts';
import type { ThemeToggleOrigin } from '../services/themeTransition.ts';
import { ActionSheetModal, TextPromptModal, type SheetAction } from './ActionSheet.tsx';
import { DshIcon } from './DshIcon.tsx';
import { StatusDot } from './StatusIndicator.tsx';

const SCREEN_WIDTH = Dimensions.get('window').width;
export const DRAWER_WIDTH = Math.min(Math.round(SCREEN_WIDTH * 0.82), 340);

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

interface DraggableHostSectionProps {
  hostIdx: number;
  hostCount: number;
  dragEnabled: boolean;
  isDraggingThis: boolean;
  showTopDivider: boolean;
  theme: AppTheme;
  dragFromIdxSV: SharedValue<number>;
  dragToIdxSV: SharedValue<number>;
  dragTranslateYSV: SharedValue<number>;
  hostLayoutsSV: SharedValue<HostSectionLayout[]>;
  hostDragActiveSV?: SharedValue<number>;
  onLayoutSection: (idx: number, y: number, height: number) => void;
  onDragStart: (idx: number) => void;
  onDragStepHaptic: () => void;
  onDragCommit: (fromIdx: number, toIdx: number) => void;
  onDragEndCleanup: () => void;
  header: React.ReactNode;
  children?: React.ReactNode;
}

const DraggableHostSection = React.memo(function DraggableHostSection({
  hostIdx,
  hostCount,
  dragEnabled,
  isDraggingThis,
  showTopDivider,
  theme,
  dragFromIdxSV,
  dragToIdxSV,
  dragTranslateYSV,
  hostLayoutsSV,
  hostDragActiveSV,
  onLayoutSection,
  onDragStart,
  onDragStepHaptic,
  onDragCommit,
  onDragEndCleanup,
  header,
  children,
}: DraggableHostSectionProps) {
  const panGesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(dragEnabled)
        .activateAfterLongPress(260)
        .onStart(() => {
          dragFromIdxSV.value = hostIdx;
          dragToIdxSV.value = hostIdx;
          dragTranslateYSV.value = 0;
          if (hostDragActiveSV) hostDragActiveSV.value = 1;
          runOnJS(onDragStart)(hostIdx);
        })
        .onUpdate(e => {
          if (dragFromIdxSV.value !== hostIdx) return;
          dragTranslateYSV.value = e.translationY;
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
        .onEnd(() => {
          if (dragFromIdxSV.value !== hostIdx) return;
          const from = dragFromIdxSV.value;
          const to = dragToIdxSV.value;
          dragFromIdxSV.value = -1;
          dragToIdxSV.value = -1;
          dragTranslateYSV.value = 0;
          if (hostDragActiveSV) hostDragActiveSV.value = 0;
          if (from !== to && to >= 0) {
            runOnJS(onDragCommit)(from, to);
          }
        })
        .onFinalize(() => {
          if (dragFromIdxSV.value === hostIdx) {
            dragFromIdxSV.value = -1;
            dragToIdxSV.value = -1;
            dragTranslateYSV.value = 0;
          }
          if (hostDragActiveSV) hostDragActiveSV.value = 0;
          runOnJS(onDragEndCleanup)();
        }),
    [
      dragEnabled,
      dragFromIdxSV,
      dragToIdxSV,
      dragTranslateYSV,
      hostCount,
      hostDragActiveSV,
      hostIdx,
      hostLayoutsSV,
      onDragCommit,
      onDragEndCleanup,
      onDragStart,
      onDragStepHaptic,
    ],
  );

  const sectionAnimStyle = useAnimatedStyle(() => {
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
        transform: [{ translateY: dragTranslateYSV.value }, { scale: 1.02 }],
        zIndex: 30,
      };
    }
    const fromLayout = hostLayoutsSV.value[from];
    const shift = fromLayout ? fromLayout.height : 48;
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
      onLayout={e => {
        const { y, height } = e.nativeEvent.layout;
        onLayoutSection(hostIdx, y, height);
      }}
      style={[
        styles.peerHostSection,
        showTopDivider
          ? { borderTopColor: theme.divider, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 10 }
          : null,
        isDraggingThis
          ? [
              styles.peerHostSectionDragging,
              {
                backgroundColor: theme.elevated,
                borderColor: theme.accent,
              },
            ]
          : null,
        sectionAnimStyle,
      ]}
    >
      <GestureDetector gesture={panGesture}>
        <View collapsable={false}>{header}</View>
      </GestureDetector>
      {children}
    </Animated.View>
  );
});

export const DrawerModal = React.memo(function DrawerModal({
  open,
  progress,
  theme,
  activeProfile,
  profiles,
  allCaches,
  currentSessionId,
  client,
  cache,
  onRefreshCache,
  onRefreshHost,
  onReorderHosts,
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
  const [tab, setTab] = useState<DrawerTab>('workspaces');
  const [attentionOpen, setAttentionOpen] = useState(true);
  const [showSearch, setShowSearch] = useState(false);
  const [query, setQuery] = useState('');
  const [creatingCwd, setCreatingCwd] = useState<string | null>(null);
  const [drawerError, setDrawerError] = useState<string>('');
  const [collapsedWs, setCollapsedWs] = useState<Record<string, boolean>>({});
  const [expandedWsAll, setExpandedWsAll] = useState<Record<string, boolean>>({});
  // Peer-level device expand/collapse: active host defaults expanded; others default collapsed.
  const [hostExpanded, setHostExpanded] = useState<Record<string, boolean>>({});
  // Track sessions removed from "最近对话" (keyed by `${instanceId}:${sessionId}` -> updatedAt when dismissed).
  const [dismissedRecent, setDismissedRecent] = useState<Record<string, number>>({});
  // Track sessions that recently transitioned from running -> completed (green dot marker).
  const prevRunningRef = useRef<Record<string, boolean>>({});
  const [completedRecentAt, setCompletedRecentAt] = useState<Record<string, number>>({});
  const [menuSession, setMenuSession] = useState<SessionSummary | null>(null);
  const [renameTarget, setRenameTarget] = useState<SessionSummary | null>(null);
  const [menuWorkspace, setMenuWorkspace] = useState<WorkspaceView | null>(null);
  const [renameWsTarget, setRenameWsTarget] = useState<WorkspaceView | null>(null);
  const [draggingHostIdx, setDraggingHostIdx] = useState<number | null>(null);
  const scrollRef = useRef<ScrollView>(null);
  const dragFromIdxSV = useSharedValue(-1);
  const dragToIdxSV = useSharedValue(-1);
  const dragTranslateYSV = useSharedValue(0);
  const hostLayoutsRef = useRef<HostSectionLayout[]>([]);
  const hostLayoutsSV = useSharedValue<HostSectionLayout[]>([]);
  const isDraggingRef = useRef(false);
  const themeBtnRef = useRef<View>(null);
  const themeIconSpinSV = useSharedValue(0);
  const prevThemeModeRef = useRef(theme.mode);

  useEffect(() => {
    if (prevThemeModeRef.current === theme.mode) return;
    prevThemeModeRef.current = theme.mode;
    themeIconSpinSV.value = -90;
    themeIconSpinSV.value = withSpring(0, { damping: 16, stiffness: 260, mass: 0.7 });
  }, [theme.mode, themeIconSpinSV]);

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

  // Android hardware back button closes drawer smoothly
  useEffect(() => {
    if (!open) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => sub.remove();
  }, [open, onClose]);

  const archivedSet = useMemo(() => new Set(cache.archivedIds), [cache.archivedIds]);
  const pinnedOrder = useMemo(() => new Map(cache.pinnedIds.map((id, i) => [id, i])), [cache.pinnedIds]);

  const activeSessions = useMemo(() => {
    const q = query.trim().toLowerCase();
    return [...cache.sessions]
      .filter(s => {
        if (archivedSet.has(s.sessionId)) return false;
        // Match desktop DSH Web UI: hide blank (unstarted) sessions and subagent child sessions.
        if (s.blank || s.origin === 'subagent' || s.parentSessionId) return false;
        if (!q) return true;
        return `${getSessionTitle(s)} ${s.cwd || ''} ${s.sessionId}`.toLowerCase().includes(q);
      })
      .sort((a, b) => {
        const pa = pinnedOrder.get(a.sessionId);
        const pb = pinnedOrder.get(b.sessionId);
        if (pa !== undefined && pb !== undefined) return pa - pb;
        if (pa !== undefined) return -1;
        if (pb !== undefined) return 1;
        return (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
      });
  }, [cache.sessions, archivedSet, query, pinnedOrder]);

  const archivedSessions = useMemo(() => {
    const q = query.trim().toLowerCase();
    return [...cache.sessions]
      .filter(s => {
        if (!archivedSet.has(s.sessionId)) return false;
        if (!q) return true;
        return `${getSessionTitle(s)} ${s.cwd || ''} ${s.sessionId}`.toLowerCase().includes(q);
      })
      .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  }, [cache.sessions, archivedSet, query]);

  const RECENT_WINDOW_MS = 30 * 60_000;

  const allHosts = useMemo(
    () => (profiles && profiles.length > 0 ? profiles : [activeProfile]),
    [activeProfile, profiles],
  );

  useEffect(() => {
    hostLayoutsRef.current = hostLayoutsRef.current.slice(0, allHosts.length);
  }, [allHosts.length]);

  const handleLayoutHostSection = useCallback(
    (idx: number, y: number, height: number) => {
      if (isDraggingRef.current) return;
      const next = hostLayoutsRef.current.slice();
      next[idx] = { y, height };
      hostLayoutsRef.current = next;
      hostLayoutsSV.value = next;
    },
    [hostLayoutsSV],
  );

  const handleHostDragStart = useCallback((idx: number) => {
    isDraggingRef.current = true;
    setDraggingHostIdx(idx);
    Vibration.vibrate(14);
  }, []);

  const handleHostDragStepHaptic = useCallback(() => {
    Vibration.vibrate(8);
  }, []);

  const handleHostDragCommit = useCallback(
    (fromIdx: number, toIdx: number) => {
      onReorderHosts?.(fromIdx, toIdx);
    },
    [onReorderHosts],
  );

  const handleHostDragEndCleanup = useCallback(() => {
    isDraggingRef.current = false;
    setDraggingHostIdx(null);
  }, []);

  // Detect running -> completed transitions across all paired devices.
  useEffect(() => {
    const prev = prevRunningRef.current;
    const nextRunning: Record<string, boolean> = {};
    const newlyCompleted: string[] = [];
    for (const host of allHosts) {
      const hCache = host.instanceId === activeProfile.instanceId ? cache : allCaches?.[host.instanceId];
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

  // Helper to build workspace groups for ANY device (active or secondary).
  const buildHostGroups = (
    hostCache: DrawerCacheData | undefined,
    q: string,
  ) => {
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
  };

  // 最近对话：仅保留 30 分钟内活跃、运行中、刚刚完成任务或有特殊状态的对话（跨所有设备）
  const recentSessions = useMemo(() => {
    const now = Date.now();
    const list: Array<{
      host: HostProfile;
      session: SessionSummary;
      key: string;
      status: 'running' | 'completed';
    }> = [];
    for (const host of allHosts) {
      const hCache = host.instanceId === activeProfile.instanceId ? cache : allCaches?.[host.instanceId];
      const hostArchived = new Set(hCache?.archivedIds || []);
      for (const s of hCache?.sessions || []) {
        if (hostArchived.has(s.sessionId)) continue;
        if (s.blank || s.origin === 'subagent' || s.parentSessionId) continue;
        const key = `${host.instanceId}:${s.sessionId}`;
        const updatedAt = s.updatedAt ?? 0;
        const isRunning = Boolean(s.running);
        const completedAt = completedRecentAt[key] ?? 0;
        const isRecentlyCompleted = completedAt > 0 && now - completedAt <= RECENT_WINDOW_MS;
        const isWithin30m = updatedAt > 0 && now - updatedAt <= RECENT_WINDOW_MS;
        if (!isRunning && !isRecentlyCompleted && !isWithin30m) continue;
        const dismissedAt = dismissedRecent[key];
        // Reappear automatically if the session received new activity after dismissal.
        if (!isRunning && dismissedAt !== undefined && Math.max(updatedAt, completedAt) <= dismissedAt) {
          continue;
        }
        list.push({
          host,
          session: s,
          key,
          status: isRunning ? 'running' : 'completed',
        });
      }
    }
    return list
      .sort((a, b) => {
        if ((a.status === 'running') !== (b.status === 'running')) return a.status === 'running' ? -1 : 1;
        return (b.session.updatedAt ?? 0) - (a.session.updatedAt ?? 0);
      })
      .slice(0, 6);
  }, [activeProfile.instanceId, allCaches, allHosts, cache, completedRecentAt, dismissedRecent]);

  const workspaceGroups = useMemo(() => {
    const normPath = (p?: string) => (p ? p.replace(/\/+$/, '') : '');
    const claimed = new Set<string>();
    const groups = cache.workspaces.map(ws => {
      const byId = new Set(ws.sessionIds || []);
      const wsNorm = normPath(ws.path);
      const members = activeSessions.filter(s => {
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
    const ungrouped = activeSessions.filter(s => !claimed.has(s.sessionId));
    return { groups, ungrouped };
  }, [activeSessions, cache.workspaces]);

  const handleNewChatIn = async (cwd?: string, workspaceId?: string) => {
    const key = workspaceId || cwd || '__default__';
    if (creatingCwd) return;
    setCreatingCwd(key);
    setDrawerError('');
    try {
      await onQuickNewChat(cwd, workspaceId);
      onClose();
    } catch (err) {
      setDrawerError(err instanceof Error ? err.message : '新建对话失败');
    } finally {
      setCreatingCwd(null);
    }
  };

  const sessionActions: SheetAction[] = menuSession
    ? [
        {
          label: pinnedOrder.has(menuSession.sessionId) ? '取消置顶' : '置顶会话',
          onPress: () => {
            const target = menuSession;
            void (pinnedOrder.has(target.sessionId)
              ? client.unpinSession(target.sessionId)
              : client.pinSession(target.sessionId)
            ).then(() => onRefreshCache());
          },
        },
        {
          label: '重命名',
          onPress: () => setRenameTarget(menuSession),
        },
        {
          label: archivedSet.has(menuSession.sessionId) ? '恢复会话' : '归档会话',
          destructive: !archivedSet.has(menuSession.sessionId),
          onPress: () => {
            const target = menuSession;
            void (archivedSet.has(target.sessionId)
              ? client.unarchiveSession(target.sessionId)
              : client.archiveSession(target.sessionId, true)
            ).then(() => onRefreshCache());
          },
        },
      ]
    : [];

  const wsActions: SheetAction[] = menuWorkspace
    ? [
        {
          label: '在此工作区新建对话',
          onPress: () => void handleNewChatIn(menuWorkspace.path, menuWorkspace.workspaceId),
        },
        {
          label: '重命名工作区',
          onPress: () => setRenameWsTarget(menuWorkspace),
        },
        {
          label: '移除工作区',
          destructive: true,
          onPress: () => {
            const target = menuWorkspace;
            void client.deleteWorkspace(target.workspaceId).then(() => onRefreshCache());
          },
        },
      ]
    : [];

  const renderSessionRow = (item: SessionSummary, indented = true) => {
    const isActive = item.sessionId === currentSessionId;
    const isPinned = pinnedOrder.has(item.sessionId);
    const sKey = `${activeProfile.instanceId}:${item.sessionId}`;
    const completedAt = completedRecentAt[sKey] ?? 0;
    const completedRecently = !item.running && completedAt > 0 && Date.now() - completedAt <= RECENT_WINDOW_MS;
    const dotKind = resolveSessionStatus({
      running: Boolean(item.running),
      completedRecently,
    });
    return (
      <TouchableOpacity
        key={item.sessionId}
        style={[
          styles.sessionRow,
          indented && styles.sessionRowIndented,
          isActive && { backgroundColor: theme.surfaceAlt },
        ]}
        onPress={() => {
          onClose();
          onSelectSession(item);
        }}
        onLongPress={() => setMenuSession(item)}
        activeOpacity={0.65}
      >
        <StatusDot kind={dotKind} theme={theme} size={6.5} />
        <Text
          style={[
            styles.sessionTitle,
            { color: isActive ? theme.accent : theme.text, fontWeight: isActive ? '700' : '600' },
          ]}
          numberOfLines={1}
        >
          {getSessionTitle(item)}
        </Text>
        <Text style={[styles.timeText, { color: theme.textMuted }]}>{formatRelativeTime(item.updatedAt)}</Text>
        {isPinned ? (
          <TouchableOpacity
            accessibilityLabel="取消置顶"
            hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
            onPress={() => void client.unpinSession(item.sessionId).then(() => onRefreshCache())}
          >
            <View style={{ marginLeft: 4 }}>
              <DshIcon name="PinFilled" size={13} color={theme.accent} />
            </View>
          </TouchableOpacity>
        ) : null}
      </TouchableOpacity>
    );
  };

  const panelAnimStyle = useAnimatedStyle(() => ({
    transform: [
      {
        translateX: interpolate(
          progress.value,
          [0, 1],
          [-DRAWER_WIDTH, 0],
          Extrapolation.CLAMP,
        ),
      },
    ],
  }));

  const backdropAnimStyle = useAnimatedStyle(() => ({
    opacity: interpolate(progress.value, [0, 1], [0, 0.45], Extrapolation.CLAMP),
  }));

  return (
    <View style={styles.overlayRoot} pointerEvents={open ? 'auto' : 'none'}>
      {/* Smooth UI-thread backdrop */}
      <Animated.View
        style={[styles.backdrop, backdropAnimStyle]}
        pointerEvents={open ? 'auto' : 'none'}
      >
        <TouchableOpacity style={StyleSheet.absoluteFill} activeOpacity={1} onPress={onClose} />
      </Animated.View>

      {/* Edge-to-edge full-height sliding panel */}
      <Animated.View
        style={[
          styles.panel,
          {
            width: DRAWER_WIDTH,
            backgroundColor: theme.surface,
            borderRightColor: theme.divider,
            paddingTop: insets.top + 6,
          },
          panelAnimStyle,
        ]}
      >
        {/* 1. 关注会话 (Attention) */}
        {drawerError ? (
          <TouchableOpacity
            style={{ backgroundColor: theme.dangerSoft, paddingHorizontal: 14, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', gap: 6 }}
            onPress={() => setDrawerError('')}
          >
            <Text style={{ color: theme.danger, fontSize: 12, flex: 1 }} numberOfLines={2}>
              {drawerError}
            </Text>
            <DshIcon name="CloseBold" size={14} color={theme.danger} />
          </TouchableOpacity>
        ) : null}
        <View style={[styles.attentionWrap, { borderBottomColor: theme.divider }]}>
          <View style={styles.attentionHeaderRow}>
            <TouchableOpacity
              style={styles.attentionHeader}
              onPress={() => setAttentionOpen(v => !v)}
              activeOpacity={0.7}
            >
              <Text style={[styles.attentionTitle, { color: theme.text }]}>
                最近对话{recentSessions.length > 0 ? ` (${recentSessions.length})` : ''}
              </Text>
              <DshIcon
                name={attentionOpen ? 'ChevronDown' : 'ChevronRight'}
                size={15}
                color={theme.textMuted}
              />
            </TouchableOpacity>
            {attentionOpen && recentSessions.length >= 2 ? (
              <TouchableOpacity
                hitSlop={{ top: 6, bottom: 6, left: 8, right: 8 }}
                onPress={() => {
                  const now = Date.now();
                  setDismissedRecent(prev => {
                    const next = { ...prev };
                    for (const item of recentSessions) {
                      if (item.status !== 'running') {
                        next[item.key] = Math.max(item.session.updatedAt ?? 0, completedRecentAt[item.key] ?? 0, now);
                      }
                    }
                    return next;
                  });
                }}
              >
                <Text style={{ color: theme.textMuted, fontSize: 11.5 }}>清空</Text>
              </TouchableOpacity>
            ) : null}
          </View>
          {attentionOpen && recentSessions.length > 0 ? (
            <View style={styles.attentionList}>
              {recentSessions.map(entry => {
                const { host, session: item, key, status } = entry;
                const isOtherHost = host.instanceId !== activeProfile.instanceId;
                return (
                  <View key={`recent-${key}`} style={styles.attentionRow}>
                    <TouchableOpacity
                      style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 9 }}
                      onPress={() => {
                        onClose();
                        if (isOtherHost && onSelectHostSession) {
                          onSelectHostSession(host.instanceId, item);
                        } else {
                          onSelectSession(item);
                        }
                      }}
                      activeOpacity={0.65}
                    >
                      <StatusDot
                        kind={status === 'running' ? 'running' : 'completed'}
                        theme={theme}
                        size={7}
                      />
                      <View style={{ flex: 1 }}>
                        <Text style={[styles.attTitle, { color: theme.text }]} numberOfLines={1}>
                          {getSessionTitle(item)}
                        </Text>
                        <Text style={[styles.attSub, { color: theme.textMuted }]} numberOfLines={1}>
                          {allHosts.length > 1
                            ? `${host.label} · ${pathBasename(item.cwd) || '会话'}`
                            : pathBasename(item.cwd) || host.label}
                        </Text>
                      </View>
                      <Text style={[styles.timeText, { color: status === 'running' ? theme.accent : theme.textMuted }]}>
                        {status === 'running' ? '进行中' : formatRelativeTime(item.updatedAt)}
                      </Text>
                    </TouchableOpacity>
                    {status !== 'running' ? (
                      <TouchableOpacity
                        accessibilityLabel="从最近对话移除"
                        style={styles.dismissBtn}
                        hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
                        onPress={() =>
                          setDismissedRecent(prev => ({
                            ...prev,
                            [key]: Math.max(item.updatedAt ?? 0, completedRecentAt[key] ?? 0, Date.now()),
                          }))
                        }
                      >
                        <Text style={{ color: theme.textMuted, fontSize: 13 }}>✕</Text>
                      </TouchableOpacity>
                    ) : null}
                  </View>
                );
              })}
            </View>
          ) : attentionOpen ? (
            <Text style={{ color: theme.textMuted, fontSize: 12, paddingTop: 2, paddingBottom: 4 }}>
              30 分钟内暂无活跃或刚完成的对话
            </Text>
          ) : null}
        </View>

        {/* 2. Tabs: 工作区 | 已归档 + Search */}
        <View style={[styles.tabBar, { borderBottomColor: theme.divider }]}>
          <TouchableOpacity
            style={[styles.tabItem, tab === 'workspaces' && { borderBottomColor: theme.accent, borderBottomWidth: 2 }]}
            onPress={() => setTab('workspaces')}
          >
            <Text style={[styles.tabText, { color: tab === 'workspaces' ? theme.accent : theme.textMuted }]}>
              工作区
            </Text>
          </TouchableOpacity>
          <View style={[styles.tabSep, { backgroundColor: theme.divider }]} />
          <TouchableOpacity
            style={[styles.tabItem, tab === 'archived' && { borderBottomColor: theme.accent, borderBottomWidth: 2 }]}
            onPress={() => setTab('archived')}
          >
            <Text style={[styles.tabText, { color: tab === 'archived' ? theme.accent : theme.textMuted }]}>
              已归档
            </Text>
          </TouchableOpacity>
          <View style={{ flex: 1 }} />
          <TouchableOpacity style={styles.iconBtn} onPress={() => setShowSearch(v => !v)}>
            <DshIcon name="MagnifyingGlassSearch" size={18} color={theme.textSecondary} />
          </TouchableOpacity>
          <TouchableOpacity style={styles.iconBtn} onPress={() => void onRefreshCache()}>
            <DshIcon name="Reload" size={18} color={theme.textSecondary} />
          </TouchableOpacity>
        </View>

        {showSearch ? (
          <View style={[styles.searchRow, { borderBottomColor: theme.divider }]}>
            <TextInput
              style={[styles.searchInput, { backgroundColor: theme.surfaceAlt, color: theme.text }]}
              value={query}
              onChangeText={setQuery}
              placeholder="搜索会话标题或目录..."
              placeholderTextColor={theme.textMuted}
              autoFocus
            />
            {query ? (
              <TouchableOpacity onPress={() => setQuery('')}>
                <Text style={{ color: theme.textMuted, paddingHorizontal: 6 }}>✕</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        ) : null}

        {/* 3. Peer-level Device -> Workspace -> Session Tree */}
        {!cache.loaded && cache.sessions.length === 0 && allHosts.length === 1 ? (
          <View style={styles.center}>
            <ActivityIndicator color={theme.accent} />
          </View>
        ) : (
          <ScrollView
            ref={scrollRef}
            scrollEnabled={draggingHostIdx === null}
            contentContainerStyle={styles.treeBody}
            showsVerticalScrollIndicator={false}
          >
            {tab === 'workspaces' ? (
              <>
                {allHosts.map((host, hostIdx) => {
                  const isActiveHost = host.instanceId === activeProfile.instanceId;
                  const hostCache = isActiveHost ? cache : allCaches?.[host.instanceId];
                  const q = query.trim().toLowerCase();
                  const isHostExpanded = Boolean(q) || (hostExpanded[host.instanceId] ?? isActiveHost);
                  const { sessions: hostSessions, groups: hostWsGroups, ungrouped: hostUngrouped } =
                    buildHostGroups(hostCache, q);

                  const handleSelectAnySession = (s: SessionSummary) => {
                    onClose();
                    if (isActiveHost) onSelectSession(s);
                    else if (onSelectHostSession) onSelectHostSession(host.instanceId, s);
                  };

                  const handleNewOnHost = async (cwd?: string, workspaceId?: string) => {
                    if (isActiveHost) {
                      await handleNewChatIn(cwd, workspaceId);
                    } else if (onQuickNewChatOnHost) {
                      onClose();
                      await onQuickNewChatOnHost(host.instanceId, cwd, workspaceId);
                    }
                  };

                  const renderPeerSession = (s: SessionSummary, indented: boolean) => {
                    if (isActiveHost) return renderSessionRow(s, indented);
                    const sKey = `${host.instanceId}:${s.sessionId}`;
                    const completedAt = completedRecentAt[sKey] ?? 0;
                    const showDoneDot = !s.running && completedAt > 0 && Date.now() - completedAt <= RECENT_WINDOW_MS;
                    const peerKind = resolveSessionStatus({
                      running: Boolean(s.running),
                      completedRecently: showDoneDot,
                    });
                    return (
                      <TouchableOpacity
                        key={sKey}
                        style={[styles.sessionRow, indented && styles.sessionRowIndented]}
                        activeOpacity={0.65}
                        onPress={() => handleSelectAnySession(s)}
                      >
                        <StatusDot kind={peerKind} theme={theme} size={6.5} />
                        <Text style={[styles.sessionTitle, { color: theme.text }]} numberOfLines={1}>
                          {getSessionTitle(s)}
                        </Text>
                        <Text style={[styles.timeText, { color: theme.textMuted }]}>
                          {formatRelativeTime(s.updatedAt)}
                        </Text>
                      </TouchableOpacity>
                    );
                  };

                  const hostHeader = (
                    <View style={styles.peerHostHeader}>
                      <TouchableOpacity
                        style={styles.peerHostHit}
                        activeOpacity={0.65}
                        onPress={() => {
                          if (draggingHostIdx !== null) return;
                          const nextOpen = !isHostExpanded;
                          setHostExpanded(prev => ({ ...prev, [host.instanceId]: nextOpen }));
                          if (nextOpen && onRefreshHost) void onRefreshHost(host.instanceId);
                        }}
                      >
                        <DshIcon
                          name={isHostExpanded ? 'ChevronDown' : 'ChevronRight'}
                          size={14}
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
                            <Text style={{ color: theme.accent, fontSize: 10, fontWeight: '700' }}>当前</Text>
                          </View>
                        ) : null}
                      </TouchableOpacity>
                      {hostCache?.pingMs !== null && hostCache?.pingMs !== undefined ? (
                        <View style={styles.latencyBox}>
                          <Text style={{ color: theme.textSecondary, fontSize: 11.5, fontWeight: '600' }}>
                            {hostCache.pingMs} ms
                          </Text>
                          <View style={styles.signalBars}>
                            <View style={[styles.bar, { height: 4, backgroundColor: theme.success }]} />
                            <View style={[styles.bar, { height: 7, backgroundColor: theme.success }]} />
                            <View style={[styles.bar, { height: 10, backgroundColor: theme.success }]} />
                          </View>
                        </View>
                      ) : null}
                    </View>
                  );

                  return (
                    <DraggableHostSection
                      key={host.instanceId}
                      hostIdx={hostIdx}
                      hostCount={allHosts.length}
                      dragEnabled={allHosts.length > 1 && Boolean(onReorderHosts) && !q}
                      isDraggingThis={draggingHostIdx === hostIdx}
                      showTopDivider={hostIdx > 0 && draggingHostIdx !== hostIdx}
                      theme={theme}
                      dragFromIdxSV={dragFromIdxSV}
                      dragToIdxSV={dragToIdxSV}
                      dragTranslateYSV={dragTranslateYSV}
                      hostLayoutsSV={hostLayoutsSV}
                      hostDragActiveSV={hostDragActiveSV}
                      onLayoutSection={handleLayoutHostSection}
                      onDragStart={handleHostDragStart}
                      onDragStepHaptic={handleHostDragStepHaptic}
                      onDragCommit={handleHostDragCommit}
                      onDragEndCleanup={handleHostDragEndCleanup}
                      header={hostHeader}
                    >

                      {isHostExpanded ? (
                        <View style={styles.peerHostBody}>
                          {!hostCache?.loaded && hostSessions.length === 0 ? (
                            <View style={{ paddingVertical: 14, alignItems: 'center' }}>
                              <ActivityIndicator size="small" color={theme.accent} />
                            </View>
                          ) : (
                            <>
                              {hostWsGroups.map(({ workspace, sessions }) => {
                                const wsKey = `${host.instanceId}:${workspace.workspaceId}`;
                                const isCreating = creatingCwd === workspace.workspaceId || creatingCwd === workspace.path;
                                const isCollapsed = !q && Boolean(collapsedWs[wsKey]);
                                const showAll = Boolean(q) || Boolean(expandedWsAll[wsKey]);
                                const visibleMembers = isCollapsed ? [] : showAll ? sessions : sessions.slice(0, 6);
                                const hiddenCount = isCollapsed ? 0 : sessions.length - visibleMembers.length;
                                return (
                                  <View key={wsKey} style={styles.wsBlock}>
                                    <View style={styles.wsHeader}>
                                      <TouchableOpacity
                                        accessibilityLabel={`展开或收起工作区 ${workspace.title}`}
                                        style={styles.wsTitleHit}
                                        activeOpacity={0.65}
                                        onPress={() =>
                                          setCollapsedWs(prev => ({ ...prev, [wsKey]: !prev[wsKey] }))
                                        }
                                      >
                                        <View style={{ marginRight: 5 }}>
                                          <DshIcon
                                            name={isCollapsed ? 'ChevronRight' : 'ChevronDown'}
                                            size={13}
                                            color={theme.textMuted}
                                          />
                                        </View>
                                        <View style={{ marginRight: 6 }}>
                                          <DshIcon name="Folder" size={15} color={theme.textSecondary} />
                                        </View>
                                        <Text style={[styles.wsTitle, { color: theme.text }]} numberOfLines={1}>
                                          {workspace.title}
                                        </Text>
                                        {isCollapsed && sessions.length > 0 ? (
                                          <Text style={{ color: theme.textMuted, fontSize: 11.5, marginLeft: 5 }}>
                                            {sessions.length}
                                          </Text>
                                        ) : null}
                                      </TouchableOpacity>
                                      {isActiveHost ? (
                                        <TouchableOpacity
                                          accessibilityLabel={`工作区 ${workspace.title} 更多操作`}
                                          style={styles.wsMoreBtn}
                                          onPress={() => setMenuWorkspace(workspace)}
                                        >
                                          <DshIcon name="DotsHorizontalMoreMenu" size={16} color={theme.textMuted} />
                                        </TouchableOpacity>
                                      ) : null}
                                      <TouchableOpacity
                                        accessibilityLabel={`在 ${workspace.title} 新建对话`}
                                        style={[styles.newChatPill, { flexDirection: 'row', alignItems: 'center', gap: 4 }]}
                                        onPress={() => void handleNewOnHost(workspace.path, workspace.workspaceId)}
                                        disabled={Boolean(creatingCwd)}
                                      >
                                        {isCreating ? (
                                          <ActivityIndicator size="small" color={theme.accent} />
                                        ) : (
                                          <>
                                            <DshIcon name="PlusCircle" size={14} color={theme.textSecondary} />
                                            <Text style={{ color: theme.textSecondary, fontSize: 12.5, fontWeight: '500' }}>
                                              对话
                                            </Text>
                                          </>
                                        )}
                                      </TouchableOpacity>
                                    </View>
                                    {visibleMembers.map(s => renderPeerSession(s, true))}
                                    {!isCollapsed && hiddenCount > 0 ? (
                                      <TouchableOpacity
                                        style={styles.expandMoreRow}
                                        onPress={() => setExpandedWsAll(prev => ({ ...prev, [wsKey]: true }))}
                                      >
                                        <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>
                                          展开其余 {hiddenCount} 条 ⌄
                                        </Text>
                                      </TouchableOpacity>
                                    ) : !isCollapsed && sessions.length > 6 && !q ? (
                                      <TouchableOpacity
                                        style={styles.expandMoreRow}
                                        onPress={() => setExpandedWsAll(prev => ({ ...prev, [wsKey]: false }))}
                                      >
                                        <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>收起 ⌃</Text>
                                      </TouchableOpacity>
                                    ) : null}
                                  </View>
                                );
                              })}

                              {hostUngrouped.length > 0 ? (
                                <View style={styles.wsBlock}>
                                  <View style={styles.wsHeader}>
                                    <View style={{ marginRight: 7 }}>
                                      <DshIcon name="Chat" size={15} color={theme.textMuted} />
                                    </View>
                                    <Text style={[styles.wsTitle, { color: theme.textMuted }]}>其他会话</Text>
                                    <TouchableOpacity
                                      accessibilityLabel="新建对话"
                                      style={[styles.newChatPill, { flexDirection: 'row', alignItems: 'center', gap: 4 }]}
                                      onPress={() => void handleNewOnHost(undefined)}
                                      disabled={Boolean(creatingCwd)}
                                    >
                                      <DshIcon name="PlusCircle" size={14} color={theme.textSecondary} />
                                      <Text style={{ color: theme.textSecondary, fontSize: 12.5, fontWeight: '500' }}>对话</Text>
                                    </TouchableOpacity>
                                  </View>
                                  {hostUngrouped.map(s => renderPeerSession(s, true))}
                                </View>
                              ) : null}

                              {hostSessions.length === 0 && hostWsGroups.length === 0 ? (
                                <View style={{ paddingVertical: 14, alignItems: 'center' }}>
                                  <Text style={{ color: theme.textMuted, fontSize: 13, marginBottom: 8 }}>
                                    {hostCache?.online === false ? '设备暂不可达' : '暂无会话'}
                                  </Text>
                                  {hostCache?.online !== false ? (
                                    <TouchableOpacity
                                      style={[styles.emptyNewBtn, { backgroundColor: theme.accent }]}
                                      onPress={() => void handleNewOnHost(undefined)}
                                    >
                                      <Text style={{ color: theme.accentText, fontWeight: '700', fontSize: 13 }}>＋ 新建对话</Text>
                                    </TouchableOpacity>
                                  ) : null}
                                </View>
                              ) : null}
                            </>
                          )}
                        </View>
                      ) : null}
                    </DraggableHostSection>
                  );
                })}
              </>
            ) : (
              <>
                {archivedSessions.length === 0 ? (
                  <Text style={{ color: theme.textMuted, textAlign: 'center', marginTop: 36, fontSize: 13.5 }}>
                    暂无已归档会话
                  </Text>
                ) : (
                  archivedSessions.map(s => renderSessionRow(s, false))
                )}
              </>
            )}
          </ScrollView>
        )}

        {/* 5. Bottom Footer: Tether app branding + theme/settings buttons */}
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
          <View style={{ flex: 1 }} />
          <View ref={themeBtnRef} collapsable={false}>
            <TouchableOpacity
              accessibilityLabel="切换深浅色主题"
              style={[styles.footerCircleBtn, { backgroundColor: theme.surfaceAlt }]}
              onPress={handlePressThemeToggle}
              activeOpacity={0.7}
            >
              <Animated.View style={themeIconAnimStyle}>
                <DshIcon name={theme.mode === 'dark' ? 'Sun' : 'Moon'} size={17} color={theme.text} />
              </Animated.View>
            </TouchableOpacity>
          </View>
          <TouchableOpacity
            accessibilityLabel="设置"
            style={[styles.footerCircleBtn, { backgroundColor: theme.surfaceAlt }]}
            onPress={() => {
              onClose();
              onOpenSettings();
            }}
            activeOpacity={0.7}
          >
            <DshIcon name="SettingsCog" size={17} color={theme.text} />
          </TouchableOpacity>
        </View>
      </Animated.View>

      <ActionSheetModal
        visible={Boolean(menuSession)}
        title={menuSession ? getSessionTitle(menuSession) : undefined}
        subtitle={menuSession?.cwd}
        actions={sessionActions}
        theme={theme}
        onClose={() => setMenuSession(null)}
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
          void client.renameSession({ sessionId: target.sessionId, title: val }).then(() => onRefreshCache());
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
          void client.renameWorkspace({ workspaceId: target.workspaceId, title: val }).then(() => onRefreshCache());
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
  attentionWrap: {
    paddingHorizontal: 16,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  attentionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 6,
  },
  attentionTitle: { fontSize: 14, fontWeight: '600' },
  attentionList: { marginTop: 4, gap: 10 },
  attentionRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  attDot: { width: 8, height: 8, borderRadius: 4 },
  attTitle: { fontSize: 14, fontWeight: '600' },
  attSub: { fontSize: 12, marginTop: 1 },
  tabBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    borderBottomWidth: StyleSheet.hairlineWidth,
    height: 44,
    gap: 10,
  },
  tabItem: { height: 44, justifyContent: 'center', paddingHorizontal: 2 },
  tabText: { fontSize: 14, fontWeight: '600' },
  tabSep: { width: 1, height: 14 },
  iconBtn: { padding: 6 },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  searchInput: {
    flex: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 6,
    fontSize: 13.5,
  },
  deviceRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 11,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  deviceStatusDot: { width: 7, height: 7, borderRadius: 3.5 },
  deviceName: { fontSize: 14.5, fontWeight: '700', flexShrink: 1 },
  latencyBox: { flexDirection: 'row', alignItems: 'flex-end', gap: 4, marginRight: 4 },
  signalBars: { flexDirection: 'row', alignItems: 'flex-end', gap: 1.5, paddingBottom: 2 },
  bar: { width: 2.5, borderRadius: 1 },
  treeBody: { paddingHorizontal: 14, paddingTop: 10, paddingBottom: 24 },
  wsBlock: { marginBottom: 14 },
  wsHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 6,
    paddingHorizontal: 2,
  },
  wsTitleHit: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 2,
    marginRight: 4,
  },
  wsTitle: { fontSize: 15, fontWeight: '700', flexShrink: 1 },
  wsMoreBtn: { paddingHorizontal: 6, paddingVertical: 4 },
  newChatPill: { paddingHorizontal: 8, paddingVertical: 4 },
  sessionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 8.5,
    paddingHorizontal: 10,
    borderRadius: 10,
    gap: 6,
  },
  sessionRowIndented: { marginLeft: 12 },
  expandMoreRow: { marginLeft: 22, paddingVertical: 7 },
  liveDot: { width: 6, height: 6, borderRadius: 3 },
  sessionTitle: { fontSize: 14.5, flex: 1 },
  timeText: { fontSize: 12 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
  emptyNewBtn: { borderRadius: 18, paddingHorizontal: 18, paddingVertical: 9 },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  footerBrand: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    flexShrink: 1,
  },
  footerLogo: {
    width: 28,
    height: 28,
    borderRadius: 8,
    backgroundColor: '#FFFFFF',
    borderWidth: StyleSheet.hairlineWidth,
  },
  footerName: { fontSize: 15, fontWeight: '700', letterSpacing: 0.2, flexShrink: 1 },
  footerCircleBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  otherHostBlock: {
    marginTop: 8,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  otherHostHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 7,
    paddingHorizontal: 2,
    gap: 7,
  },
  otherHostName: {
    fontSize: 14.5,
    fontWeight: '700',
    flexShrink: 1,
  },
  attentionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  dismissBtn: {
    paddingHorizontal: 6,
    paddingVertical: 4,
    marginLeft: 2,
  },
  peerHostSection: {
    marginBottom: 8,
  },
  peerHostSectionDragging: {
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 6,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.22,
    shadowRadius: 12,
    elevation: 10,
  },
  peerHostHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 6,
    gap: 4,
  },
  peerHostHit: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingVertical: 3,
    minWidth: 0,
  },
  peerHostBody: {
    paddingLeft: 10,
    paddingTop: 4,
  },
  currentHostBadge: {
    borderRadius: 5,
    paddingHorizontal: 5,
    paddingVertical: 1.5,
  },
});
