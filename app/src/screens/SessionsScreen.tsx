import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import type { DshBridgeClient } from '../core/client.ts';
import type { HostProfile, SessionSummary } from '../core/types.ts';
import type { AppTheme } from '../theme.ts';

interface Props {
  theme: AppTheme;
  profiles: HostProfile[];
  activeProfile: HostProfile;
  client: DshBridgeClient;
  onSelectHost: (instanceId: string) => void;
  onOpenSession: (session: SessionSummary) => void;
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
  const [items, setItems] = useState<SessionSummary[]>([]);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [newCwd, setNewCwd] = useState('');
  const [newPreset, setNewPreset] = useState('');
  const [creating, setCreating] = useState(false);

  const load = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    setError('');
    try {
      const res = await client.sessions();
      setItems(Array.isArray(res.items) ? res.items : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载会话列表失败');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [client]);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(item =>
      `${item.title || ''} ${item.sessionId} ${item.cwd || ''}`.toLowerCase().includes(q),
    );
  }, [items, query]);

  const handleCreate = async () => {
    setCreating(true);
    setError('');
    try {
      const created = await client.createSession({
        ...(newCwd.trim() ? { cwd: newCwd.trim() } : {}),
        ...(newPreset.trim() ? { agentPreset: newPreset.trim() } : {}),
      });
      setShowCreate(false);
      setNewCwd('');
      setNewPreset('');
      onOpenSession({
        sessionId: created.sessionId,
        cwd: created.cwd,
        agentPreset: created.agentPreset,
        running: false,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建会话失败');
    } finally {
      setCreating(false);
    }
  };

  return (
    <View style={[styles.container, { backgroundColor: theme.bg }]}>
      <View style={[styles.header, { borderBottomColor: theme.border, backgroundColor: theme.surface }]}>
        <View style={{ flex: 1 }}>
          <Text style={[styles.headerTitle, { color: theme.text }]}>会话</Text>
          <Text style={{ color: theme.textMuted, fontSize: 12 }} numberOfLines={1}>
            {activeProfile.label} · {activeProfile.baseUrl}
          </Text>
        </View>
        <TouchableOpacity style={styles.iconBtn} onPress={() => setShowCreate(true)}>
          <Text style={{ color: theme.accent, fontWeight: '600', fontSize: 14 }}>+ 新建</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.iconBtn} onPress={onOpenSettings}>
          <Text style={{ color: theme.text, fontSize: 14 }}>设置</Text>
        </TouchableOpacity>
      </View>

      {profiles.length > 1 ? (
        <View style={[styles.hostBar, { borderBottomColor: theme.border }]}>
          <FlatList
            horizontal
            showsHorizontalScrollIndicator={false}
            data={profiles}
            keyExtractor={item => item.instanceId}
            renderItem={({ item }) => {
              const selected = item.instanceId === activeProfile.instanceId;
              return (
                <TouchableOpacity
                  style={[
                    styles.hostChip,
                    {
                      backgroundColor: selected ? theme.accent : theme.surfaceAlt,
                      borderColor: selected ? theme.accent : theme.border,
                    },
                  ]}
                  onPress={() => onSelectHost(item.instanceId)}
                >
                  <Text style={{ color: selected ? theme.accentText : theme.text, fontSize: 13 }}>
                    {item.label}
                  </Text>
                </TouchableOpacity>
              );
            }}
            ListFooterComponent={
              <TouchableOpacity
                style={[styles.hostChip, { backgroundColor: theme.surface, borderColor: theme.border }]}
                onPress={onAddHost}
              >
                <Text style={{ color: theme.textMuted, fontSize: 13 }}>+ Host</Text>
              </TouchableOpacity>
            }
          />
        </View>
      ) : null}

      <View style={styles.searchWrap}>
        <TextInput
          style={[styles.searchInput, { backgroundColor: theme.surface, borderColor: theme.border, color: theme.text }]}
          value={query}
          onChangeText={setQuery}
          placeholder="搜索会话标题、ID 或目录..."
          placeholderTextColor={theme.textMuted}
        />
      </View>

      {error ? (
        <View style={styles.errorWrap}>
          <Text style={{ color: theme.danger, fontSize: 13 }}>{error}</Text>
        </View>
      ) : null}

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={theme.accent} />
        </View>
      ) : (
        <FlatList
          data={filtered}
          keyExtractor={item => item.sessionId}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void load(true)} />}
          contentContainerStyle={{ paddingHorizontal: 14, paddingBottom: 24 }}
          ListEmptyComponent={
            <View style={styles.center}>
              <Text style={{ color: theme.textMuted }}>暂无会话，点击右上角「+ 新建」开始。</Text>
            </View>
          }
          renderItem={({ item }) => (
            <TouchableOpacity
              style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}
              onPress={() => onOpenSession(item)}
            >
              <View style={styles.cardTop}>
                <Text style={[styles.cardTitle, { color: theme.text }]} numberOfLines={1}>
                  {item.title || item.sessionId}
                </Text>
                {item.running ? (
                  <View style={[styles.badge, { backgroundColor: theme.success + '22' }]}>
                    <Text style={{ color: theme.success, fontSize: 11, fontWeight: '600' }}>运行中</Text>
                  </View>
                ) : null}
              </View>
              <Text style={{ color: theme.textMuted, fontSize: 12, marginTop: 4 }} numberOfLines={1}>
                {item.cwd || item.sessionId}
              </Text>
              {typeof item.updatedAt === 'number' ? (
                <Text style={{ color: theme.textMuted, fontSize: 11, marginTop: 4 }}>
                  {new Date(item.updatedAt).toLocaleString()}
                </Text>
              ) : null}
            </TouchableOpacity>
          )}
        />
      )}

      <Modal visible={showCreate} transparent animationType="fade" onRequestClose={() => setShowCreate(false)}>
        <View style={styles.modalOverlay}>
          <View style={[styles.modalCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
            <Text style={[styles.modalTitle, { color: theme.text }]}>新建会话</Text>
            <Text style={[styles.modalLabel, { color: theme.textMuted }]}>工作目录 cwd（可选）</Text>
            <TextInput
              style={[styles.searchInput, { backgroundColor: theme.bg, borderColor: theme.border, color: theme.text }]}
              value={newCwd}
              onChangeText={setNewCwd}
              placeholder="/home/frog/project"
              placeholderTextColor={theme.textMuted}
              autoCapitalize="none"
            />
            <Text style={[styles.modalLabel, { color: theme.textMuted }]}>Agent Preset（可选）</Text>
            <TextInput
              style={[styles.searchInput, { backgroundColor: theme.bg, borderColor: theme.border, color: theme.text }]}
              value={newPreset}
              onChangeText={setNewPreset}
              placeholder="默认"
              placeholderTextColor={theme.textMuted}
              autoCapitalize="none"
            />
            <View style={styles.modalActions}>
              <TouchableOpacity style={styles.modalBtn} onPress={() => setShowCreate(false)}>
                <Text style={{ color: theme.textMuted }}>取消</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.modalBtn, { backgroundColor: theme.accent, borderRadius: 8 }]}
                onPress={handleCreate}
                disabled={creating}
              >
                <Text style={{ color: theme.accentText, fontWeight: '600' }}>
                  {creating ? '创建中...' : '创建'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderBottomWidth: 1,
    gap: 10,
  },
  headerTitle: { fontSize: 20, fontWeight: '700' },
  iconBtn: { paddingHorizontal: 10, paddingVertical: 6 },
  hostBar: { paddingHorizontal: 12, paddingVertical: 8, borderBottomWidth: 1 },
  hostChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 16,
    borderWidth: 1,
    marginRight: 8,
  },
  searchWrap: { padding: 14, paddingBottom: 8 },
  searchInput: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 14,
  },
  errorWrap: { paddingHorizontal: 14, paddingBottom: 6 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
  card: { borderWidth: 1, borderRadius: 12, padding: 14, marginBottom: 10 },
  cardTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  cardTitle: { fontSize: 16, fontWeight: '600', flex: 1 },
  badge: { borderRadius: 6, paddingHorizontal: 7, paddingVertical: 2 },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  modalCard: { width: '100%', borderWidth: 1, borderRadius: 14, padding: 18 },
  modalTitle: { fontSize: 18, fontWeight: '700', marginBottom: 12 },
  modalLabel: { fontSize: 12, marginTop: 10, marginBottom: 6 },
  modalActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, marginTop: 18 },
  modalBtn: { paddingHorizontal: 16, paddingVertical: 9 },
});
