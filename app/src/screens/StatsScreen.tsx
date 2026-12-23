import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import type { DshBridgeClient } from '../core/client.ts';
import { computeSessionStats } from '../core/sessionStats.ts';
import type { SessionSummary, WorkspaceView } from '../core/types.ts';
import type { AppTheme } from '../theme.ts';

interface Props {
  theme: AppTheme;
  client: DshBridgeClient;
  onBack: () => void;
}

export function StatsScreen({ theme, client, onBack }: Props) {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [workspaces, setWorkspaces] = useState<WorkspaceView[]>([]);
  const [archivedIds, setArchivedIds] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setError('');
    try {
      const [sessionRes, wsRes] = await Promise.allSettled([client.sessions(), client.workspaces()]);
      if (sessionRes.status === 'fulfilled') setSessions(sessionRes.value.items || []);
      else throw sessionRes.reason;
      if (wsRes.status === 'fulfilled') {
        setWorkspaces(wsRes.value.items || []);
        setArchivedIds(wsRes.value.archivedSessionIds || []);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [client]);

  useEffect(() => {
    void load();
  }, [load]);

  const stats = useMemo(
    () => computeSessionStats(sessions, workspaces, archivedIds),
    [sessions, workspaces, archivedIds],
  );

  const maxDay = Math.max(1, ...stats.byDay.map(d => d.count));

  return (
    <View style={[styles.container, { backgroundColor: theme.bg }]}>
      <View style={[styles.header, { backgroundColor: theme.surface, borderBottomColor: theme.divider }]}>
        <TouchableOpacity onPress={onBack} style={{ paddingRight: 12 }}>
          <Text style={{ color: theme.accent, fontSize: 16, fontWeight: '600' }}>‹ 返回</Text>
        </TouchableOpacity>
        <Text style={[styles.title, { color: theme.text }]}>统计</Text>
        <View style={{ flex: 1 }} />
        <TouchableOpacity onPress={() => void load()}>
          <Text style={{ color: theme.accent, fontSize: 14, fontWeight: '600' }}>刷新</Text>
        </TouchableOpacity>
      </View>

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={theme.accent} />
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={{ padding: 14, paddingBottom: 40, gap: 12 }}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true);
                void load();
              }}
              tintColor={theme.accent}
            />
          }
        >
          {error ? (
            <View style={[styles.errorBox, { backgroundColor: theme.dangerSoft, borderColor: theme.danger }]}>
              <Text style={{ color: theme.danger, fontSize: 13 }}>统计没取到：{error}</Text>
            </View>
          ) : null}

          <View style={styles.grid}>
            {[
              { label: '会话总数', value: stats.total },
              { label: '24 小时内更新', value: stats.active24h },
              { label: '7 天内更新', value: stats.active7d },
              { label: '运行中', value: stats.running },
              { label: '已归档', value: stats.archived },
              { label: '已归入工作区', value: stats.withWorkspace },
            ].map(cell => (
              <View key={cell.label} style={[styles.statCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
                <Text style={{ color: theme.text, fontSize: 22, fontWeight: '800' }}>{cell.value}</Text>
                <Text style={{ color: theme.textMuted, fontSize: 11.5, marginTop: 4 }}>{cell.label}</Text>
              </View>
            ))}
          </View>

          <Text style={[styles.section, { color: theme.textMuted }]}>最近 7 天活跃（按会话更新时间）</Text>
          <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
            <View style={styles.chart}>
              {stats.byDay.map(day => (
                <View key={day.day} style={styles.barCol}>
                  <Text style={{ color: theme.textSecondary, fontSize: 10, marginBottom: 3 }}>{day.count}</Text>
                  <View
                    style={{
                      width: 18,
                      height: Math.max(3, Math.round((day.count / maxDay) * 88)),
                      borderRadius: 5,
                      backgroundColor: theme.accent,
                    }}
                  />
                  <Text style={{ color: theme.textMuted, fontSize: 9.5, marginTop: 4 }}>
                    {day.day.slice(5)}
                  </Text>
                </View>
              ))}
            </View>
          </View>

          <Text style={[styles.section, { color: theme.textMuted }]}>按工作区分布</Text>
          <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
            {stats.perWorkspace.length === 0 ? (
              <Text style={{ color: theme.textMuted, fontSize: 13, padding: 14 }}>还没有工作区数据。</Text>
            ) : (
              stats.perWorkspace.map((ws, idx) => (
                <View
                  key={ws.workspaceId}
                  style={[
                    styles.wsRow,
                    idx < stats.perWorkspace.length - 1 && {
                      borderBottomColor: theme.divider,
                      borderBottomWidth: StyleSheet.hairlineWidth,
                    },
                  ]}
                >
                  <Text style={{ color: theme.text, fontSize: 13.5, flex: 1 }} numberOfLines={1}>
                    {ws.title}
                  </Text>
                  <Text style={{ color: theme.textSecondary, fontSize: 13, fontWeight: '700' }}>
                    {ws.count} 条
                  </Text>
                </View>
              ))
            )}
          </View>

          <Text style={{ color: theme.textMuted, fontSize: 11.5, lineHeight: 17, paddingHorizontal: 4 }}>
            以上为手机端基于宿主返回的会话/工作区列表计算的本地概览，不含 token 用量明细。
          </Text>
        </ScrollView>
      )}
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
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: { fontSize: 17, fontWeight: '700' },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  errorBox: { borderWidth: 1, borderRadius: 10, padding: 10 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  statCard: {
    width: '31%',
    flexGrow: 1,
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 14,
    paddingHorizontal: 10,
  },
  section: { fontSize: 12, fontWeight: '700', marginTop: 6, marginLeft: 2 },
  card: { borderWidth: 1, borderRadius: 12, overflow: 'hidden' },
  chart: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 12,
  },
  barCol: { alignItems: 'center', width: 38 },
  wsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 11,
    gap: 10,
  },
});
