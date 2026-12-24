import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import type { DshBridgeClient } from '../core/client.ts';
import {
  formatRelativeTime,
  getSessionPreset,
  getSessionTitle,
  pathBasename,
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
import { ActionSheetModal, TextPromptModal, type SheetAction } from '../components/ActionSheet.tsx';
import { StatusDot } from '../components/StatusIndicator.tsx';

type ViewMode = 'workspaces' | 'sessions' | 'archived';

interface Props {
  theme: AppTheme;
  profiles: HostProfile[];
  activeProfile: HostProfile;
  client: DshBridgeClient;
  onSelectHost: (instanceId: string) => void;
  onOpenSession: (session: SessionSummary, initialModel?: ModelSelection) => void;
  onOpenSettings: () => void;
  onAddHost: () => void;
}

export function SessionsScreen({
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

  const [activeSessionMenu, setActiveSessionMenu] = useState<SessionSummary | null>(null);
  const [renameTarget, setRenameTarget] = useState<SessionSummary | null>(null);
  const [activeWsMenu, setActiveWsMenu] = useState<WorkspaceView | null>(null);
  const [renameWsTarget, setRenameWsTarget] = useState<WorkspaceView | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(prev => (prev === msg ? '' : prev)), 2200);
  }, []);

  const load = useCallback(
    async (isRefresh = false) => {
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setError('');
      try {
        const [sessionRes, wsRes, pingRes] = await Promise.allSettled([
          client.sessions(),
          client.workspaces(),
          client.ping(4000),
        ]);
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
        setError(err instanceof Error ? err.message : '无法连接宿主或读取会话');
        setPingState({ ok: false });
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [client],
  );

  useEffect(() => {
    void load();
  }, [load]);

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

  const activeSessions = useMemo(
    () => sortSessions(sessions.filter(s => !archivedSet.has(s.sessionId) && matchesQuery(s))),
    [archivedSet, matchesQuery, sessions, sortSessions],
  );

  const archivedSessions = useMemo(
    () => sortSessions(sessions.filter(s => archivedSet.has(s.sessionId) && matchesQuery(s))),
    [archivedSet, matchesQuery, sessions, sortSessions],
  );

  const workspaceGroups = useMemo(() => {
    const claimed = new Set<string>();
    const groups = workspaces.map(ws => {
      const byId = new Set(ws.sessionIds || []);
      const members = activeSessions.filter(s => byId.has(s.sessionId) || s.cwd === ws.path);
      for (const m of members) claimed.add(m.sessionId);
      return { workspace: ws, sessions: members };
    });
    const ungrouped = activeSessions.filter(s => !claimed.has(s.sessionId));
    return { groups, ungrouped };
  }, [activeSessions, workspaces]);

  const openNewIn = (cwd?: string) => {
    setCreateInitialCwd(cwd);
    setShowCreate(true);
  };

  const handleRenameSession = async (session: SessionSummary, title: string) => {
    setRenameTarget(null);
    try {
      await client.renameSession({ sessionId: session.sessionId, title });
      setSessions(prev =>
        prev.map(s => (s.sessionId === session.sessionId ? { ...s, title } : s)),
      );
      showToast('已重命名');
    } catch (err) {
      setError(err instanceof Error ? err.message : '重命名失败');
    }
  };

  const handleTogglePin = async (session: SessionSummary) => {
    const isPinned = pinnedOrder.has(session.sessionId);
    try {
      const res = isPinned
        ? await client.unpinSession(session.sessionId)
        : await client.pinSession(session.sessionId);
      setPinnedIds(res.pinnedSessionIds || []);
      showToast(isPinned ? '已取消置顶' : '已置顶');
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败');
    }
  };

  const handleToggleArchive = async (session: SessionSummary) => {
    const isArchived = archivedSet.has(session.sessionId);
    try {
      const res = isArchived
        ? await client.unarchiveSession(session.sessionId)
        : await client.archiveSession(session.sessionId, true);
      setArchivedIds(res.archivedSessionIds || []);
      showToast(isArchived ? '已恢复会话' : '已归档');
    } catch (err) {
      setError(err instanceof Error ? err.message : '归档操作失败');
    }
  };

  const handleFork = async (session: SessionSummary) => {
    try {
      const forked = await client.forkSession({ sessionId: session.sessionId });
      showToast('已创建分支会话');
      onOpenSession({ sessionId: forked.sessionId, cwd: session.cwd, running: false });
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建分支失败');
    }
  };

  const handleAddWorkspace = async (dirPath: string) => {
    setShowAddWorkspace(false);
    try {
      const res = await client.createWorkspace({ path: dirPath });
      await load(true);
      showToast(res.created ? `已添加工作区「${res.workspace.title}」` : '该目录已在工作区列表中');
    } catch (err) {
      setError(err instanceof Error ? err.message : '添加工作区失败');
    }
  };

  const handleRenameWorkspace = async (ws: WorkspaceView, title: string) => {
    setRenameWsTarget(null);
    try {
      const res = await client.renameWorkspace({ workspaceId: ws.workspaceId, title });
      setWorkspaces(prev => prev.map(w => (w.workspaceId === ws.workspaceId ? res.workspace : w)));
      showToast('工作区已重命名');
    } catch (err) {
      setError(err instanceof Error ? err.message : '重命名工作区失败');
    }
  };

  const handleDeleteWorkspace = async (ws: WorkspaceView) => {
    try {
      await client.deleteWorkspace(ws.workspaceId);
      setWorkspaces(prev => prev.filter(w => w.workspaceId !== ws.workspaceId));
      showToast('已移除工作区（未删除本地文件）');
    } catch (err) {
      setError(err instanceof Error ? err.message : '移除工作区失败');
    }
  };

  const renderSessionCard = (item: SessionSummary, compact = false) => {
    const isPinned = pinnedOrder.has(item.sessionId);
    const preset = getSessionPreset(item);
    const folder = pathBasename(item.cwd);
    const title = getSessionTitle(item);
    const timeText = formatRelativeTime(item.updatedAt);

    return (
      <TouchableOpacity
        key={item.sessionId}
        style={[
          styles.sessionCard,
          compact && styles.sessionCardCompact,
          { backgroundColor: theme.surface, borderColor: item.running ? theme.accent : theme.border },
        ]}
        onPress={() => onOpenSession(item)}
        onLongPress={() => setActiveSessionMenu(item)}
        activeOpacity={0.75}
      >
        <View style={styles.sessionTop}>
          {isPinned ? <Text style={{ fontSize: 12 }}>📌</Text> : null}
          <Text style={[styles.sessionTitle, { color: theme.text }]} numberOfLines={1}>
            {title}
          </Text>
          {item.running ? (
            <View style={[styles.statusBadge, { backgroundColor: theme.accentSoft }]}>
              <StatusDot kind="running" theme={theme} size={6} />
              <Text style={{ color: theme.accent, fontSize: 10.5, fontWeight: '700' }}>进行中</Text>
            </View>
          ) : null}
          <TouchableOpacity
            hitSlop={{ top: 8, bottom: 8, left: 10, right: 6 }}
            onPress={() => setActiveSessionMenu(item)}
          >
            <Text style={{ color: theme.textMuted, fontSize: 16, paddingHorizontal: 4 }}>⋯</Text>
          </TouchableOpacity>
        </View>
        <View style={styles.sessionMeta}>
          {!compact && folder ? (
            <View style={[styles.metaChip, { backgroundColor: theme.surfaceAlt }]}>
              <Text style={{ color: theme.textSecondary, fontSize: 11 }} numberOfLines={1}>
                📁 {folder}
              </Text>
            </View>
          ) : null}
          {preset ? (
            <View style={[styles.metaChip, { backgroundColor: theme.accentSoft }]}>
              <Text style={{ color: theme.accent, fontSize: 11 }} numberOfLines={1}>
                {preset}
              </Text>
            </View>
          ) : null}
          <Text style={{ color: theme.textMuted, fontSize: 11, marginLeft: 'auto' }}>{timeText}</Text>
        </View>
      </TouchableOpacity>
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
          label: archivedSet.has(activeSessionMenu.sessionId) ? '恢复会话' : '归档会话',
          destructive: !archivedSet.has(activeSessionMenu.sessionId),
          onPress: () => void handleToggleArchive(activeSessionMenu),
        },
        {
          label: '复制会话 ID',
          onPress: () => {
            void Clipboard.setStringAsync(activeSessionMenu.sessionId);
            showToast('已复制会话 ID');
          },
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
      {/* Top header (AI-HUB style) */}
      <View style={[styles.header, { backgroundColor: theme.bg, borderBottomColor: theme.divider }]}>
        <View style={{ flex: 1 }}>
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
          <Text style={{ color: theme.textMuted, fontSize: 11.5, marginTop: 1 }} numberOfLines={1}>
            {pingState?.ok
              ? `局域网 · ${pingState.latencyMs ?? 0}ms · ${activeSessions.length} 条会话`
              : pingState?.ok === false
                ? '连接中断 · 下拉重试'
                : '正在连接宿主...'}
          </Text>
        </View>
        <TouchableOpacity
          style={[styles.newBtn, { backgroundColor: theme.accent }]}
          onPress={() => openNewIn(undefined)}
        >
          <Text style={{ color: theme.accentText, fontSize: 13.5, fontWeight: '700' }}>＋ 新对话</Text>
        </TouchableOpacity>
        <TouchableOpacity style={[styles.settingsBtn, { backgroundColor: theme.surfaceAlt }]} onPress={onOpenSettings}>
          <Text style={{ color: theme.text, fontSize: 16 }}>⚙</Text>
        </TouchableOpacity>
      </View>

      {/* Multi-host switcher */}
      {profiles.length > 1 ? (
        <View style={[styles.hostBar, { borderBottomColor: theme.divider, backgroundColor: theme.surface }]}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 12 }}>
            {profiles.map(p => {
              const selected = p.instanceId === activeProfile.instanceId;
              return (
                <TouchableOpacity
                  key={p.instanceId}
                  style={[
                    styles.hostChip,
                    {
                      backgroundColor: selected ? theme.accentSoft : theme.surfaceAlt,
                      borderColor: selected ? theme.accent : theme.border,
                    },
                  ]}
                  onPress={() => onSelectHost(p.instanceId)}
                >
                  <Text style={{ color: selected ? theme.accent : theme.textSecondary, fontSize: 12.5, fontWeight: '600' }}>
                    {p.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
            <TouchableOpacity
              style={[styles.hostChip, { backgroundColor: theme.bg, borderColor: theme.border }]}
              onPress={onAddHost}
            >
              <Text style={{ color: theme.textMuted, fontSize: 12.5 }}>+ 设备</Text>
            </TouchableOpacity>
          </ScrollView>
        </View>
      ) : null}

      {/* Segmented pill tabs (AI-HUB style: Sessions | Workspaces | Archived) */}
      <View style={styles.tabWrap}>
        <View style={[styles.tabRow, { backgroundColor: theme.surfaceAlt }]}>
          {(
            [
              { key: 'sessions', label: `会话 (${activeSessions.length})` },
              { key: 'workspaces', label: `工作区 (${workspaces.length})` },
              { key: 'archived', label: `已归档 (${archivedSessions.length})` },
            ] as Array<{ key: ViewMode; label: string }>
          ).map(tab => {
            const active = viewMode === tab.key;
            return (
              <TouchableOpacity
                key={tab.key}
                style={[
                  styles.tabBtn,
                  active && { backgroundColor: theme.elevated },
                ]}
                onPress={() => setViewMode(tab.key)}
              >
                <Text
                  style={{
                    color: active ? theme.text : theme.textMuted,
                    fontSize: 12.5,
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
          <Text style={{ color: theme.textMuted, fontSize: 13, marginRight: 6 }}>🔍</Text>
          <TextInput
            style={[styles.searchInput, { color: theme.text }]}
            value={query}
            onChangeText={setQuery}
            placeholder="搜索标题、目录或预设..."
            placeholderTextColor={theme.textMuted}
          />
          {query ? (
            <TouchableOpacity onPress={() => setQuery('')}>
              <Text style={{ color: theme.textMuted, fontSize: 14, paddingHorizontal: 4 }}>✕</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      </View>

      {error ? (
        <TouchableOpacity
          style={[styles.errorBar, { backgroundColor: theme.dangerSoft, borderColor: theme.danger }]}
          onPress={() => void load(true)}
        >
          <Text style={{ color: theme.danger, fontSize: 12.5, flex: 1 }} numberOfLines={2}>
            {error}
          </Text>
          <Text style={{ color: theme.danger, fontSize: 12, fontWeight: '700' }}>重试</Text>
        </TouchableOpacity>
      ) : null}

      {toast ? (
        <View style={[styles.toastBar, { backgroundColor: theme.elevated, borderColor: theme.border }]}>
          <Text style={{ color: theme.text, fontSize: 12.5 }}>{toast}</Text>
        </View>
      ) : null}

      {/* Main Content */}
      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={theme.accent} />
          <Text style={{ color: theme.textMuted, fontSize: 13, marginTop: 10 }}>正在同步工作区与会话...</Text>
        </View>
      ) : viewMode === 'workspaces' ? (
        <ScrollView
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void load(true)} />}
          contentContainerStyle={styles.scrollBody}
        >
          {workspaceGroups.groups.map(({ workspace, sessions: members }) => {
            const isOpen = expandedWs[workspace.workspaceId] !== false;
            return (
              <View key={workspace.workspaceId} style={styles.wsSection}>
                <View style={[styles.wsHeader, { backgroundColor: theme.surface, borderColor: theme.border }]}>
                  <TouchableOpacity
                    style={styles.wsTitleBtn}
                    onPress={() =>
                      setExpandedWs(prev => ({ ...prev, [workspace.workspaceId]: !isOpen }))
                    }
                  >
                    <Text style={{ color: theme.textMuted, fontSize: 12, width: 16 }}>
                      {isOpen ? '▾' : '▸'}
                    </Text>
                    <Text style={{ fontSize: 14, marginRight: 6 }}>📁</Text>
                    <View style={{ flex: 1 }}>
                      <Text style={{ color: theme.text, fontSize: 14.5, fontWeight: '700' }} numberOfLines={1}>
                        {workspace.title}
                      </Text>
                      <Text style={{ color: theme.textMuted, fontSize: 11 }} numberOfLines={1}>
                        {workspace.path} · {members.length} 个会话
                      </Text>
                    </View>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.wsActionBtn, { backgroundColor: theme.accentSoft }]}
                    onPress={() => openNewIn(workspace.path)}
                  >
                    <Text style={{ color: theme.accent, fontSize: 15, fontWeight: '700' }}>＋</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.wsMoreBtn}
                    onPress={() => setActiveWsMenu(workspace)}
                  >
                    <Text style={{ color: theme.textMuted, fontSize: 16 }}>⋯</Text>
                  </TouchableOpacity>
                </View>

                {isOpen ? (
                  <View style={styles.wsChildren}>
                    {members.length === 0 ? (
                      <Text style={{ color: theme.textMuted, fontSize: 12, paddingVertical: 8, paddingLeft: 12 }}>
                        暂无会话，点右上角 ＋ 开始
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
            style={[styles.addWsBtn, { backgroundColor: theme.surface, borderColor: theme.border }]}
            onPress={() => setShowAddWorkspace(true)}
          >
            <Text style={{ color: theme.accent, fontSize: 14, fontWeight: '600' }}>
              ＋ 浏览宿主目录并添加工作区
            </Text>
          </TouchableOpacity>
        </ScrollView>
      ) : viewMode === 'sessions' ? (
        <FlatList
          data={activeSessions}
          keyExtractor={item => item.sessionId}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void load(true)} />}
          contentContainerStyle={styles.scrollBody}
          ItemSeparatorComponent={() => <View style={{ height: 8 }} />}
          ListEmptyComponent={
            <View style={styles.center}>
              <Text style={{ color: theme.textMuted, fontSize: 14 }}>暂无会话，点右上角「＋ 新对话」开始。</Text>
            </View>
          }
          renderItem={({ item }) => renderSessionCard(item, false)}
        />
      ) : (
        <FlatList
          data={archivedSessions}
          keyExtractor={item => item.sessionId}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void load(true)} />}
          contentContainerStyle={styles.scrollBody}
          ItemSeparatorComponent={() => <View style={{ height: 8 }} />}
          ListEmptyComponent={
            <View style={styles.center}>
              <Text style={{ color: theme.textMuted, fontSize: 14 }}>没有已归档的会话</Text>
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
        title={activeSessionMenu ? getSessionTitle(activeSessionMenu) : undefined}
        subtitle={activeSessionMenu?.cwd}
        actions={sessionActions}
        theme={theme}
        onClose={() => setActiveSessionMenu(null)}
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
    paddingHorizontal: 16,
    paddingVertical: 10,
    minHeight: 54,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  hostRow: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  onlineDot: { width: 8, height: 8, borderRadius: 4 },
  headerTitle: { fontSize: 17.5, fontWeight: '700', flexShrink: 1 },
  newBtn: { paddingHorizontal: 13, paddingVertical: 8, borderRadius: 18 },
  settingsBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  hostBar: { paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  hostChip: {
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 16,
    borderWidth: 1,
    marginRight: 8,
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
    paddingVertical: 7,
    borderRadius: 9,
  },
  searchWrap: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 6 },
  searchBox: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 12,
    paddingHorizontal: 12,
  },
  searchInput: { flex: 1, paddingVertical: 8.5, fontSize: 14 },
  errorBar: {
    flexDirection: 'row',
    alignItems: 'center',
    marginHorizontal: 14,
    marginBottom: 6,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    gap: 10,
  },
  toastBar: {
    position: 'absolute',
    bottom: 20,
    alignSelf: 'center',
    zIndex: 20,
    borderWidth: 1,
    borderRadius: 20,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 36 },
  scrollBody: { paddingHorizontal: 14, paddingTop: 6, paddingBottom: 32 },
  wsSection: { marginBottom: 14 },
  wsHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 12,
    paddingLeft: 10,
    paddingRight: 6,
    paddingVertical: 9,
    gap: 6,
  },
  wsTitleBtn: { flex: 1, flexDirection: 'row', alignItems: 'center' },
  wsActionBtn: {
    width: 28,
    height: 28,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  wsMoreBtn: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center' },
  wsChildren: { marginTop: 6, paddingLeft: 10, gap: 6 },
  ungroupedTitle: { fontSize: 12, fontWeight: '600', marginBottom: 8, marginLeft: 4 },
  sessionCard: { borderWidth: 1, borderRadius: 13, paddingHorizontal: 13, paddingVertical: 11 },
  sessionCardCompact: { borderRadius: 11, paddingVertical: 9 },
  sessionTop: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  sessionTitle: { fontSize: 14.5, fontWeight: '600', flex: 1 },
  statusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    borderRadius: 10,
    paddingHorizontal: 7,
    paddingVertical: 2,
    gap: 4,
  },
  statusDot: { width: 6, height: 6, borderRadius: 3 },
  sessionMeta: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6 },
  metaChip: { borderRadius: 6, paddingHorizontal: 7, paddingVertical: 2, maxWidth: 160 },
  addWsBtn: {
    marginTop: 4,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: 'center',
  },
});
