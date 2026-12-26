import type { ArchiveAction } from '../runtime/useArchiveUndo.tsx';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Keyboard,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import {
  getProfileEndpoints,
  suggestEndpointLabel,
  type DshBridgeClient,
} from '../core/client.ts';
import {
  formatRelativeTime,
  getSessionPreset,
  getSessionTitle,
  pathBasename,
  resolveSessionStatus,
} from '../core/sync.ts';
import type {
  HostProfile,
  ModelSelection,
  SessionSummary,
  WorkspaceView,
} from '../core/types.ts';
import type { AppTheme } from '../theme.ts';
import { NewSessionSheet } from '../components/NewSessionSheet.tsx';
import { DirectoryPickerModal } from '../components/DirectoryPickerModal.tsx';
import { useSessionMenu } from '../components/SessionMenu.tsx';
import { ActionSheetModal, TextPromptModal, type SheetAction } from '../components/ActionSheet.tsx';
import { DshIcon } from '../components/DshIcon.tsx';
import { getStatusLabel, StatusDot } from '../components/StatusIndicator.tsx';

type ViewMode = 'workspaces' | 'sessions' | 'archived';

interface Props {
  onArchive: ArchiveAction;
  theme: AppTheme;
  profiles: HostProfile[];
  activeProfile: HostProfile;
  client: DshBridgeClient;
  onSelectHost: (instanceId: string) => void;
  onOpenSession: (session: SessionSummary, initialModel?: ModelSelection) => void;
  onOpenSettings: () => void;
  onAddHost: () => void;
}

function normalizeDirPath(p?: string): string {
  return p ? p.replace(/\/+$/, '') : '';
}

function isHiddenSystemSession(s: SessionSummary): boolean {
  return Boolean(s.blank || s.origin === 'subagent' || s.parentSessionId);
}

export function SessionsScreen({
  onArchive,
  theme,
  profiles,
  activeProfile,
  client,
  onSelectHost,
  onOpenSession,
  onOpenSettings,
  onAddHost,
}: Props) {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [workspaces, setWorkspaces] = useState<WorkspaceView[]>([]);
  const [archivedIds, setArchivedIds] = useState<string[]>([]);
  const [pinnedIds, setPinnedIds] = useState<string[]>([]);
  const [viewMode, setViewMode] = useState<ViewMode>('sessions');
  const [expandedWs, setExpandedWs] = useState<Record<string, boolean>>({});
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [pingState, setPingState] = useState<{ ok: boolean; latencyMs?: number } | null>(null);

  const [showCreate, setShowCreate] = useState(false);
  const [createInitialCwd, setCreateInitialCwd] = useState<string | undefined>(undefined);
  const [showAddWorkspace, setShowAddWorkspace] = useState(false);

  const { selection, bindRow, dismiss } = useSessionMenu(activeProfile.instanceId);
  const activeSessionMenu = selection?.session;
  const [renameTarget, setRenameTarget] = useState<SessionSummary | null>(null);
  const [activeWsMenu, setActiveWsMenu] = useState<WorkspaceView | null>(null);
  const [renameWsTarget, setRenameWsTarget] = useState<WorkspaceView | null>(null);

  const loadGenRef = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);
  const activeInstanceRef = useRef(activeProfile.instanceId);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    activeInstanceRef.current = activeProfile.instanceId;
  }, [activeProfile.instanceId]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      if (loadAbortRef.current) loadAbortRef.current.abort();
    };
  }, []);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(''), 2200);
  }, []);

  const activeRouteLabel = useMemo(() => {
    const endpoints = getProfileEndpoints(activeProfile);
    const matched = endpoints.find(
      e => e.id === activeProfile.activeEndpointId || e.url === activeProfile.baseUrl,
    );
    return matched?.label || suggestEndpointLabel(activeProfile.baseUrl);
  }, [activeProfile]);

  const load = useCallback(
    async (isRefresh = false) => {
      if (loadAbortRef.current) {
        loadAbortRef.current.abort();
      }
      const controller = new AbortController();
      loadAbortRef.current = controller;
      const gen = ++loadGenRef.current;
      const hostId = activeProfile.instanceId;

      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setError('');
      try {
        const [sessionRes, wsRes, pingRes] = await Promise.allSettled([
          client.sessions(controller.signal),
          client.workspaces(controller.signal),
          client.ping(4000),
        ]);
        if (
          gen !== loadGenRef.current ||
          controller.signal.aborted ||
          activeInstanceRef.current !== hostId
        ) {
          return;
        }
        if (sessionRes.status === 'fulfilled') {
          setSessions(Array.isArray(sessionRes.value.items) ? sessionRes.value.items : []);
        } else {
          throw sessionRes.reason;
        }
        if (wsRes.status === 'fulfilled') {
          const items = Array.isArray(wsRes.value.items) ? wsRes.value.items : [];
          setWorkspaces(items);
          setArchivedIds(wsRes.value.archivedSessionIds || []);
          setPinnedIds(wsRes.value.pinnedSessionIds || []);
          setExpandedWs(prev => {
            const next = { ...prev };
            for (const ws of items) {
              if (next[ws.workspaceId] === undefined) next[ws.workspaceId] = true;
            }
            return next;
          });
        }
        if (pingRes.status === 'fulfilled') {
          setPingState({ ok: pingRes.value.ok, latencyMs: pingRes.value.latencyMs });
        }
      } catch (err) {
        if (
          gen !== loadGenRef.current ||
          controller.signal.aborted ||
          activeInstanceRef.current !== hostId
        ) {
          return;
        }
        setError(err instanceof Error ? err.message : '无法连接宿主或读取会话');
        setPingState({ ok: false });
      } finally {
        if (gen === loadGenRef.current) {
          loadAbortRef.current = null;
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [activeProfile.instanceId, client],
  );

  // Immediately clear old host state on host/client switch before loading new host (Report 3.5)
  useEffect(() => {
    setSessions([]);
    setWorkspaces([]);
    setArchivedIds([]);
    setPinnedIds([]);
    setExpandedWs({});
    setPingState(null);
    setError('');
    dismiss();
    setRenameTarget(null);
    setActiveWsMenu(null);
    setRenameWsTarget(null);
    setShowCreate(false);
    setShowAddWorkspace(false);
    void load(false);
  }, [activeProfile.instanceId, client, dismiss, load]);

  const archivedSet = useMemo(() => new Set(archivedIds), [archivedIds]);
  const pinnedOrder = useMemo(() => new Map(pinnedIds.map((id, idx) => [id, idx])), [pinnedIds]);

  const matchesQuery = useCallback(
    (item: SessionSummary) => {
      const q = query.trim().toLowerCase();
      if (!q) return true;
      return `${getSessionTitle(item)} ${item.sessionId} ${item.cwd || ''} ${getSessionPreset(item) || ''}`
        .toLowerCase()
        .includes(q);
    },
    [query],
  );

  const sortSessions = useCallback(
    (list: SessionSummary[]) =>
      [...list].sort((a, b) => {
        const pa = pinnedOrder.get(a.sessionId);
        const pb = pinnedOrder.get(b.sessionId);
        if (pa !== undefined && pb !== undefined) return pa - pb;
        if (pa !== undefined) return -1;
        if (pb !== undefined) return 1;
        return (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
      }),
    [pinnedOrder],
  );

  // Unified blank/subagent filtering with DrawerModal
  const activeSessions = useMemo(
    () =>
      sortSessions(
        sessions.filter(
          s => !archivedSet.has(s.sessionId) && !isHiddenSystemSession(s) && matchesQuery(s),
        ),
      ),
    [archivedSet, matchesQuery, sessions, sortSessions],
  );

  const archivedSessions = useMemo(
    () =>
      sortSessions(
        sessions.filter(
          s => archivedSet.has(s.sessionId) && !isHiddenSystemSession(s) && matchesQuery(s),
        ),
      ),
    [archivedSet, matchesQuery, sessions, sortSessions],
  );

  // Unified workspace membership rule matching DrawerModal
  const workspaceGroups = useMemo(() => {
    const claimed = new Set<string>();
    const groups = workspaces.map(ws => {
      const byId = new Set(ws.sessionIds || []);
      const wsNorm = normalizeDirPath(ws.path);
      const members = activeSessions.filter(s => {
        if (byId.has(s.sessionId)) return true;
        const projCwd =
          typeof s.projections?.values?.workingDirectory === 'string'
            ? s.projections.values.workingDirectory
            : undefined;
        const scwd = normalizeDirPath(s.cwd || projCwd);
        return Boolean(wsNorm && scwd && scwd === wsNorm);
      });
      for (const m of members) claimed.add(m.sessionId);
      return { workspace: ws, sessions: members };
    });
    const ungrouped = activeSessions.filter(s => !claimed.has(s.sessionId));
    return { groups: query.trim() ? groups.filter(group => group.sessions.length > 0) : groups, ungrouped };
  }, [activeSessions, workspaces, query]);

  const openNewIn = (cwd?: string) => {
    setCreateInitialCwd(cwd);
    setShowCreate(true);
  };

  const handleRenameSession = async (session: SessionSummary, title: string) => {
    const hostId = activeProfile.instanceId;
    setRenameTarget(null);
    try {
      await client.renameSession({ sessionId: session.sessionId, title });
      if (activeInstanceRef.current !== hostId) return;
      setSessions(prev =>
        prev.map(s => (s.sessionId === session.sessionId ? { ...s, title } : s)),
      );
      showToast('已重命名');
    } catch (err) {
      if (activeInstanceRef.current !== hostId) return;
      setError(err instanceof Error ? err.message : '重命名失败');
    }
  };

  const handleTogglePin = async (session: SessionSummary) => {
    const hostId = activeProfile.instanceId;
    const isPinned = pinnedOrder.has(session.sessionId);
    try {
      const res = isPinned
        ? await client.unpinSession(session.sessionId)
        : await client.pinSession(session.sessionId);
      if (activeInstanceRef.current !== hostId) return;
      setPinnedIds(res.pinnedSessionIds || []);
      showToast(isPinned ? '已取消置顶' : '已置顶');
    } catch (err) {
      if (activeInstanceRef.current !== hostId) return;
      setError(err instanceof Error ? err.message : '操作失败');
    }
  };

  const handleToggleArchive = async (session: SessionSummary) => {
    const hostId = activeProfile.instanceId;
    const isArchived = archivedSet.has(session.sessionId);
    if (!isArchived) {
      onArchive(session, pinnedOrder.has(session.sessionId), archived => {
        if (activeInstanceRef.current !== hostId) return;
        setArchivedIds(prev => archived
          ? [...new Set([...prev, session.sessionId])]
          : prev.filter(id => id !== session.sessionId));
      });
      return;
    }
    try {
      const res = await client.unarchiveSession(session.sessionId);
      if (activeInstanceRef.current !== hostId) return;
      setArchivedIds(res.archivedSessionIds || []);
      showToast('已恢复会话');
    } catch (err) {
      if (activeInstanceRef.current !== hostId) return;
      setError(err instanceof Error ? err.message : '归档操作失败');
    }
  };

  const handleFork = async (session: SessionSummary) => {
    const hostId = activeProfile.instanceId;
    try {
      const forked = await client.forkSession({ sessionId: session.sessionId });
      if (activeInstanceRef.current !== hostId) return;
      showToast('已创建分支会话');
      onOpenSession({ sessionId: forked.sessionId, cwd: session.cwd, running: false });
    } catch (err) {
      if (activeInstanceRef.current !== hostId) return;
      setError(err instanceof Error ? err.message : '创建分支失败');
    }
  };

  const handleAddWorkspace = async (dirPath: string) => {
    const hostId = activeProfile.instanceId;
    setShowAddWorkspace(false);
    try {
      const res = await client.createWorkspace({ path: dirPath });
      if (activeInstanceRef.current !== hostId) return;
      await load(true);
      showToast(res.created ? `已添加工作区「${res.workspace.title}」` : '该目录已在工作区列表中');
    } catch (err) {
      if (activeInstanceRef.current !== hostId) return;
      setError(err instanceof Error ? err.message : '添加工作区失败');
    }
  };

  const handleRenameWorkspace = async (ws: WorkspaceView, title: string) => {
    const hostId = activeProfile.instanceId;
    setRenameWsTarget(null);
    try {
      const res = await client.renameWorkspace({ workspaceId: ws.workspaceId, title });
      if (activeInstanceRef.current !== hostId) return;
      setWorkspaces(prev => prev.map(w => (w.workspaceId === ws.workspaceId ? res.workspace : w)));
      showToast('工作区已重命名');
    } catch (err) {
      if (activeInstanceRef.current !== hostId) return;
      setError(err instanceof Error ? err.message : '重命名工作区失败');
    }
  };

  const handleDeleteWorkspace = async (ws: WorkspaceView) => {
    const hostId = activeProfile.instanceId;
    try {
      await client.deleteWorkspace(ws.workspaceId);
      if (activeInstanceRef.current !== hostId) return;
      setWorkspaces(prev => prev.filter(w => w.workspaceId !== ws.workspaceId));
      showToast('已移除工作区（未删除本地文件）');
    } catch (err) {
      if (activeInstanceRef.current !== hostId) return;
      setError(err instanceof Error ? err.message : '移除工作区失败');
    }
  };

  const renderSessionCard = (item: SessionSummary, compact = false) => {
    const row = bindRow(item);
    const isPinned = pinnedOrder.has(item.sessionId);
    const preset = getSessionPreset(item);
    const folder = pathBasename(item.cwd);
    const title = getSessionTitle(item);
    const timeText = formatRelativeTime(item.updatedAt);
    const statusKind = resolveSessionStatus(item);

    return (
      <View
        key={item.sessionId}
        ref={row.ref}
        collapsable={false}
        style={[
          styles.sessionCard,
          compact && styles.sessionCardCompact,
          { backgroundColor: theme.surface, borderColor: item.running ? theme.accent : theme.border },
        ]}
      >
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel={`会话 ${title}${statusKind !== 'idle' ? '，' + getStatusLabel(statusKind) : ''}${folder ? `，目录 ${folder}` : ''}`}
          style={styles.sessionMainHit}
          onPress={() => { Keyboard.dismiss(); onOpenSession(item); }}
          onLongPress={row.open}
          activeOpacity={0.75}
        >
          <View style={styles.sessionTop}>
            {isPinned ? <DshIcon name="PinFilled" size={13} color={theme.accent} /> : null}
            <Text style={[styles.sessionTitle, { color: theme.text }]} numberOfLines={2}>
              {title}
            </Text>
            {statusKind !== 'idle' ? (
              <View style={[styles.statusBadge, { backgroundColor: theme.accentSoft }]}>
                <StatusDot kind={statusKind} theme={theme} size={6} />
                <Text style={{ color: theme.accent, fontSize: 11, fontWeight: '700' }}>
                  {getStatusLabel(statusKind)}
                </Text>
              </View>
            ) : null}
          </View>
          <View style={styles.sessionMeta}>
            {!compact && folder ? (
              <View style={[styles.metaChip, { backgroundColor: theme.surfaceAlt }]}>
                <DshIcon name="Folder" size={11} color={theme.textSecondary} />
                <Text style={{ color: theme.textSecondary, fontSize: 12 }} numberOfLines={1}>
                  {folder}
                </Text>
              </View>
            ) : null}
            {preset ? (
              <View style={[styles.metaChip, { backgroundColor: theme.accentSoft }]}>
                <Text style={{ color: theme.accent, fontSize: 12 }} numberOfLines={1}>
                  {preset}
                </Text>
              </View>
            ) : null}
            <Text style={{ color: theme.textMuted, fontSize: 12, marginLeft: 'auto' }}>{timeText}</Text>
          </View>
        </TouchableOpacity>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel={`更多会话操作 ${title}`}
          style={styles.touchIconBtn}
          onPress={row.open}
          activeOpacity={0.7}
        >
          <DshIcon name="DotsHorizontalMoreMenu" size={18} color={theme.textMuted} />
        </TouchableOpacity>
      </View>
    );
  };

  const sessionActions: SheetAction[] = activeSessionMenu
    ? [
        {
          label: pinnedOrder.has(activeSessionMenu.sessionId) ? '取消置顶' : '置顶会话',
          onPress: () => void handleTogglePin(activeSessionMenu),
        },
        {
          label: '重命名',
          onPress: () => setRenameTarget(activeSessionMenu),
        },
        {
          label: '创建分支 (Fork)',
          sublabel: '从最近完成回合分叉出新对话',
          onPress: () => void handleFork(activeSessionMenu),
        },
        {
          label: '复制会话 ID',
          onPress: () => {
            void Clipboard.setStringAsync(activeSessionMenu.sessionId);
            showToast('已复制会话 ID');
          },
        },
        {
          label: archivedSet.has(activeSessionMenu.sessionId) ? '恢复会话' : '归档会话',
          destructive: !archivedSet.has(activeSessionMenu.sessionId),
          onPress: () => void handleToggleArchive(activeSessionMenu),
        },
      ]
    : [];

  const wsActions: SheetAction[] = activeWsMenu
    ? [
        {
          label: '在此工作区新建对话',
          onPress: () => openNewIn(activeWsMenu.path),
        },
        {
          label: '重命名工作区',
          onPress: () => setRenameWsTarget(activeWsMenu),
        },
        {
          label: '复制目录路径',
          onPress: () => {
            void Clipboard.setStringAsync(activeWsMenu.path);
            showToast('已复制目录路径');
          },
        },
        {
          label: '移除工作区',
          sublabel: '仅从列表移除，不会删除电脑文件',
          destructive: true,
          onPress: () => void handleDeleteWorkspace(activeWsMenu),
        },
      ]
    : [];

  return (
    <View style={[styles.container, { backgroundColor: theme.bg }]}>
      {/* Top header */}
      <View style={[styles.header, { backgroundColor: theme.bg, borderBottomColor: theme.divider }]}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <View style={styles.hostRow}>
            <View
              style={[
                styles.onlineDot,
                {
                  backgroundColor:
                    pingState === null
                      ? theme.warning
                      : pingState.ok
                        ? theme.success
                        : theme.danger,
                },
              ]}
            />
            <Text style={[styles.headerTitle, { color: theme.text }]} numberOfLines={1}>
              {activeProfile.label}
            </Text>
          </View>
          <Text style={{ color: theme.textMuted, fontSize: 12, marginTop: 2 }} numberOfLines={1}>
            {pingState?.ok
              ? `${activeRouteLabel} · ${pingState.latencyMs ?? 0} ms · ${activeSessions.length} 条会话`
              : pingState?.ok === false
                ? `${activeRouteLabel} · 连接中断，下拉重试`
                : `${activeRouteLabel} · 正在连接宿主...`}
          </Text>
        </View>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="新建对话"
          style={[styles.newBtn, { backgroundColor: theme.accent }]}
          onPress={() => openNewIn(undefined)}
          activeOpacity={0.8}
        >
          <DshIcon name="Plus" size={16} color={theme.accentText} />
          <Text style={{ color: theme.accentText, fontSize: 14, fontWeight: '700' }}>新对话</Text>
        </TouchableOpacity>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="打开设置"
          style={styles.touchIconBtn}
          onPress={onOpenSettings}
          activeOpacity={0.7}
        >
          <View style={[styles.settingsVisual, { backgroundColor: theme.surfaceAlt }]}>
            <DshIcon name="SettingsCog" size={19} color={theme.text} />
          </View>
        </TouchableOpacity>
      </View>

      {/* Multi-host switcher */}
      {profiles.length > 1 ? (
        <View style={[styles.hostBar, { borderBottomColor: theme.divider, backgroundColor: theme.surface }]}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 14 }}>
            {profiles.map(p => {
              const selected = p.instanceId === activeProfile.instanceId;
              return (
                <TouchableOpacity
                  key={p.instanceId}
                  accessibilityRole="button"
                  accessibilityLabel={`切换宿主 ${p.label}`}
                  accessibilityState={{ selected }}
                  style={[
                    styles.hostChip,
                    {
                      backgroundColor: selected ? theme.accentSoft : theme.surfaceAlt,
                      borderColor: selected ? theme.accent : theme.border,
                    },
                  ]}
                  onPress={() => onSelectHost(p.instanceId)}
                  activeOpacity={0.75}
                >
                  <Text
                    style={{
                      color: selected ? theme.accent : theme.textSecondary,
                      fontSize: 13,
                      fontWeight: selected ? '700' : '600',
                    }}
                  >
                    {p.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="配对新设备"
              style={[styles.hostChip, { backgroundColor: theme.bg, borderColor: theme.border }]}
              onPress={onAddHost}
              activeOpacity={0.75}
            >
              <DshIcon name="Plus" size={13} color={theme.textMuted} />
              <Text style={{ color: theme.textMuted, fontSize: 13 }}>设备</Text>
            </TouchableOpacity>
          </ScrollView>
        </View>
      ) : null}

      {/* Segmented tabs */}
      <View style={styles.tabWrap}>
        <View accessibilityRole="tablist" style={[styles.tabRow, { backgroundColor: theme.surfaceAlt }]}>
          {(
            [
              { key: 'sessions', label: `会话 (${activeSessions.length})` },
              { key: 'workspaces', label: `工作区 (${workspaceGroups.groups.length})` },
              { key: 'archived', label: `已归档 (${archivedSessions.length})` },
            ] as Array<{ key: ViewMode; label: string }>
          ).map(tab => {
            const active = viewMode === tab.key;
            return (
              <TouchableOpacity
                key={tab.key}
                accessibilityRole="tab"
                accessibilityLabel={tab.label}
                accessibilityState={{ selected: active }}
                style={[styles.tabBtn, active && { backgroundColor: theme.elevated }]}
                onPress={() => setViewMode(tab.key)}
                activeOpacity={0.75}
              >
                <Text
                  style={{
                    color: active ? theme.text : theme.textMuted,
                    fontSize: 13,
                    fontWeight: active ? '700' : '500',
                  }}
                >
                  {tab.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
      </View>

      {/* Search bar */}
      <View style={styles.searchWrap}>
        <View style={[styles.searchBox, { backgroundColor: theme.surface, borderColor: theme.border }]}>
          <DshIcon name="MagnifyingGlassSearch" size={16} color={theme.textMuted} />
          <TextInput
            accessibilityLabel="搜索会话标题、目录或预设"
            style={[styles.searchInput, { color: theme.text }]}
            value={query}
            onChangeText={text => {
              if (text.trim() && !query.trim()) setExpandedWs({});
              setQuery(text);
            }}
            placeholder="搜索标题、目录或预设"
            autoCorrect={false}
            autoCapitalize="none"
            placeholderTextColor={theme.textMuted}
            returnKeyType="search"
          />
          {query ? (
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="清空搜索"
              style={styles.touchIconBtn}
              onPress={() => setQuery('')}
            >
              <DshIcon name="X" size={16} color={theme.textMuted} />
            </TouchableOpacity>
          ) : null}
        </View>
      </View>

      {error ? (
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel={`加载错误：${error}，点击重试`}
          style={[styles.errorBar, { backgroundColor: theme.dangerSoft, borderColor: theme.danger }]}
          onPress={() => void load(true)}
          activeOpacity={0.75}
        >
          <Text style={{ color: theme.danger, fontSize: 13, flex: 1 }} numberOfLines={2}>
            {error}
          </Text>
          <Text style={{ color: theme.danger, fontSize: 13, fontWeight: '700' }}>重试</Text>
        </TouchableOpacity>
      ) : null}

      {toast ? (
        <View
          pointerEvents="none"
          accessibilityLiveRegion="polite"
          style={[
            styles.toastBar,
            { backgroundColor: theme.mode === 'dark' ? '#2A2C33' : '#1F2328' },
          ]}
        >
          <Text style={{ color: '#FFFFFF', fontSize: 13, fontWeight: '600' }}>{toast}</Text>
        </View>
      ) : null}

      {/* Main Content */}
      {loading ? (
        <View style={styles.center} accessibilityRole="progressbar" accessibilityLabel="正在同步工作区与会话">
          <ActivityIndicator color={theme.accent} />
          <Text style={{ color: theme.textMuted, fontSize: 13, marginTop: 10 }}>正在同步工作区与会话...</Text>
        </View>
      ) : viewMode === 'workspaces' ? (
        <ScrollView
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void load(true)} tintColor={theme.accent} />}
          contentContainerStyle={styles.scrollBody}
        >
          {query.trim() && !activeSessions.length ? (
            <View style={styles.center}><Text style={{ color: theme.textMuted }}>没有匹配的会话</Text></View>
          ) : null}
          {workspaceGroups.groups.map(({ workspace, sessions: members }) => {
            const isOpen = expandedWs[workspace.workspaceId] !== false;
            return (
              <View key={workspace.workspaceId} style={styles.wsSection}>
                <View style={[styles.wsHeader, { backgroundColor: theme.surface, borderColor: theme.border }]}>
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel={`${isOpen ? '收起' : '展开'}工作区 ${workspace.title}，共 ${members.length} 个会话`}
                    accessibilityState={{ expanded: isOpen }}
                    style={styles.wsTitleBtn}
                    onPress={() =>
                      setExpandedWs(prev => ({ ...prev, [workspace.workspaceId]: !isOpen }))
                    }
                    activeOpacity={0.72}
                  >
                    <DshIcon
                      name={isOpen ? 'ChevronDown' : 'ChevronRight'}
                      size={15}
                      color={theme.textMuted}
                    />
                    <DshIcon name={isOpen ? 'FolderOpen' : 'Folder'} size={17} color={theme.accent} />
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={{ color: theme.text, fontSize: 15, fontWeight: '700' }} numberOfLines={1}>
                        {workspace.title}
                      </Text>
                      <Text style={{ color: theme.textMuted, fontSize: 12, marginTop: 1 }} numberOfLines={1}>
                        {workspace.path} · {members.length} 个会话
                      </Text>
                    </View>
                  </TouchableOpacity>
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel={`在工作区 ${workspace.title} 新建对话`}
                    style={styles.touchIconBtn}
                    onPress={() => openNewIn(workspace.path)}
                    activeOpacity={0.7}
                  >
                    <View style={[styles.wsActionVisual, { backgroundColor: theme.accentSoft }]}>
                      <DshIcon name="Plus" size={16} color={theme.accent} />
                    </View>
                  </TouchableOpacity>
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel={`更多工作区操作 ${workspace.title}`}
                    style={styles.touchIconBtn}
                    onPress={() => setActiveWsMenu(workspace)}
                    activeOpacity={0.7}
                  >
                    <DshIcon name="DotsHorizontalMoreMenu" size={18} color={theme.textMuted} />
                  </TouchableOpacity>
                </View>

                {isOpen ? (
                  <View style={styles.wsChildren}>
                    {members.length === 0 ? (
                      <Text style={{ color: theme.textMuted, fontSize: 12.5, paddingVertical: 8, paddingLeft: 12 }}>
                        暂无会话，点右侧新建按钮开始
                      </Text>
                    ) : (
                      members.map(s => renderSessionCard(s, true))
                    )}
                  </View>
                ) : null}
              </View>
            );
          })}

          {workspaceGroups.ungrouped.length > 0 ? (
            <View style={styles.wsSection}>
              <Text style={[styles.ungroupedTitle, { color: theme.textMuted }]}>
                未归属工作区 ({workspaceGroups.ungrouped.length})
              </Text>
              <View style={{ gap: 8 }}>
                {workspaceGroups.ungrouped.map(s => renderSessionCard(s, false))}
              </View>
            </View>
          ) : null}

          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="浏览宿主目录并添加工作区"
            style={[styles.addWsBtn, { backgroundColor: theme.surface, borderColor: theme.border }]}
            onPress={() => setShowAddWorkspace(true)}
            activeOpacity={0.75}
          >
            <DshIcon name="FolderPlus" size={17} color={theme.accent} />
            <Text style={{ color: theme.accent, fontSize: 14, fontWeight: '600' }}>
              浏览宿主目录并添加工作区
            </Text>
          </TouchableOpacity>
        </ScrollView>
      ) : viewMode === 'sessions' ? (
        <FlatList
          data={activeSessions}
          keyExtractor={item => item.sessionId}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void load(true)} tintColor={theme.accent} />}
          contentContainerStyle={styles.scrollBody}
          ItemSeparatorComponent={() => <View style={{ height: 8 }} />}
          ListEmptyComponent={
            <View style={styles.center}>
              <Text style={{ color: theme.textMuted, fontSize: 14 }}>
                {query.trim() ? '未找到匹配的会话' : '暂无会话，点右上角「新对话」开始。'}
              </Text>
            </View>
          }
          renderItem={({ item }) => renderSessionCard(item, false)}
        />
      ) : (
        <FlatList
          data={archivedSessions}
          keyExtractor={item => item.sessionId}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void load(true)} tintColor={theme.accent} />}
          contentContainerStyle={styles.scrollBody}
          ItemSeparatorComponent={() => <View style={{ height: 8 }} />}
          ListEmptyComponent={
            <View style={styles.center}>
              <Text style={{ color: theme.textMuted, fontSize: 14 }}>
                {query.trim() ? '没有匹配的已归档会话' : '没有已归档的会话'}
              </Text>
            </View>
          }
          renderItem={({ item }) => renderSessionCard(item, false)}
        />
      )}

      {/* New Session Picker Sheet */}
      <NewSessionSheet
        visible={showCreate}
        theme={theme}
        client={client}
        workspaces={workspaces}
        initialCwd={createInitialCwd}
        onCreated={created => {
          setShowCreate(false);
          onOpenSession(
            {
              sessionId: created.sessionId,
              cwd: created.cwd,
              agentPreset: created.agentPreset,
              running: false,
              blank: true,
            },
            created.model,
          );
        }}
        onClose={() => setShowCreate(false)}
      />

      {/* Add Workspace Directory Browser */}
      <DirectoryPickerModal
        visible={showAddWorkspace}
        theme={theme}
        client={client}
        onSelect={path => void handleAddWorkspace(path)}
        onClose={() => setShowAddWorkspace(false)}
      />

      {/* Session Actions Sheet */}
      <ActionSheetModal
        visible={Boolean(activeSessionMenu)}
        anchor={selection?.anchor}
        title={activeSessionMenu ? getSessionTitle(activeSessionMenu) : undefined}
        subtitle={activeSessionMenu?.cwd}
        actions={sessionActions}
        theme={theme}
        onClose={dismiss}
      />

      {/* Rename Session Prompt */}
      <TextPromptModal
        visible={Boolean(renameTarget)}
        title="重命名会话"
        initialValue={renameTarget ? getSessionTitle(renameTarget) : ''}
        placeholder="输入新标题"
        theme={theme}
        onConfirm={val => renameTarget && void handleRenameSession(renameTarget, val)}
        onClose={() => setRenameTarget(null)}
      />

      {/* Workspace Actions Sheet */}
      <ActionSheetModal
        visible={Boolean(activeWsMenu)}
        title={activeWsMenu?.title}
        subtitle={activeWsMenu?.path}
        actions={wsActions}
        theme={theme}
        onClose={() => setActiveWsMenu(null)}
      />

      {/* Rename Workspace Prompt */}
      <TextPromptModal
        visible={Boolean(renameWsTarget)}
        title="重命名工作区"
        initialValue={renameWsTarget?.title || ''}
        placeholder="输入新名称"
        theme={theme}
        onConfirm={val => renameWsTarget && void handleRenameWorkspace(renameWsTarget, val)}
        onClose={() => setRenameWsTarget(null)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 16,
    paddingRight: 6,
    minHeight: 56,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 6,
  },
  hostRow: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  onlineDot: { width: 8, height: 8, borderRadius: 4 },
  headerTitle: { fontSize: 18, fontWeight: '700', flexShrink: 1 },
  newBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 48,
    paddingHorizontal: 14,
    borderRadius: 20,
    gap: 5,
  },
  touchIconBtn: {
    minWidth: 48,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 12,
  },
  settingsVisual: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  hostBar: { paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  hostChip: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 48,
    paddingHorizontal: 12,
    borderRadius: 18,
    borderWidth: 1,
    marginRight: 8,
    gap: 4,
  },
  tabWrap: { paddingHorizontal: 16, paddingTop: 10, paddingBottom: 2 },
  tabRow: {
    flexDirection: 'row',
    borderRadius: 12,
    padding: 3,
    gap: 3,
  },
  tabBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 48,
    borderRadius: 9,
  },
  searchWrap: { paddingHorizontal: 16, paddingTop: 10, paddingBottom: 6 },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 12,
    minHeight: 48,
    paddingLeft: 14,
    paddingRight: 4,
    gap: 8,
  },
  searchInput: { flex: 1, paddingVertical: 8, fontSize: 15 },
  errorBar: {
    flexDirection: 'row',
    alignItems: 'center',
    marginHorizontal: 16,
    marginBottom: 8,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    minHeight: 48,
    gap: 10,
  },
  toastBar: {
    position: 'absolute',
    bottom: 24,
    alignSelf: 'center',
    zIndex: 90,
    elevation: 90,
    borderRadius: 999,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 36 },
  scrollBody: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 32 },
  wsSection: { marginBottom: 14 },
  wsHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 14,
    paddingLeft: 12,
    paddingRight: 2,
    minHeight: 56,
  },
  wsTitleBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 56,
    gap: 8,
    paddingVertical: 8,
  },
  wsActionVisual: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  wsChildren: { marginTop: 6, paddingLeft: 10, gap: 6 },
  ungroupedTitle: { fontSize: 12.5, fontWeight: '600', marginBottom: 8, marginLeft: 4 },
  sessionCard: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 14,
    paddingLeft: 14,
    paddingRight: 2,
    minHeight: 62,
  },
  sessionCardCompact: { borderRadius: 12, minHeight: 56 },
  sessionMainHit: {
    flex: 1,
    paddingVertical: 10,
    minWidth: 0,
  },
  sessionTop: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  sessionTitle: { fontSize: 15, fontWeight: '600', flex: 1 },
  statusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 10,
    paddingHorizontal: 7,
    paddingVertical: 2,
    gap: 4,
  },
  sessionMeta: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6 },
  metaChip: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 6,
    paddingHorizontal: 7,
    paddingVertical: 2,
    maxWidth: 160,
    gap: 4,
  },
  addWsBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    marginTop: 6,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderRadius: 12,
    minHeight: 48,
  },
});
