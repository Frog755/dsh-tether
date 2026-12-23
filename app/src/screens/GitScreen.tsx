import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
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
import { pathBasename } from '../core/sync.ts';
import type { GitBranchInfo, GitCommitInfo, GitOverviewResponse } from '../core/types.ts';
import type { AppTheme } from '../theme.ts';
import { TextPromptModal } from '../components/ActionSheet.tsx';

type GitTab = 'overview' | 'changes' | 'history' | 'branches';

interface Props {
  theme: AppTheme;
  cwd: string;
  client: DshBridgeClient;
  onBack: () => void;
}

export function GitScreen({ theme, cwd, client, onBack }: Props) {
  const [tab, setTab] = useState<GitTab>('changes');
  const [overview, setOverview] = useState<GitOverviewResponse | null>(null);
  const [commits, setCommits] = useState<GitCommitInfo[]>([]);
  const [branches, setBranches] = useState<GitBranchInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [commitMsg, setCommitMsg] = useState('');
  const [committing, setCommitting] = useState(false);
  const [diffModal, setDiffModal] = useState<{ title: string; content: string; truncated: boolean } | null>(null);
  const [showNewBranch, setShowNewBranch] = useState(false);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(prev => (prev === msg ? '' : prev)), 2000);
  };

  const load = useCallback(
    async (isRefresh = false) => {
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setError('');
      try {
        const ov = await client.gitOverview(cwd);
        setOverview(ov);
        if (ov.isRepo) {
          const [logRes, brRes] = await Promise.allSettled([
            client.gitLog({ cwd, limit: 30 }),
            client.gitBranches(cwd),
          ]);
          if (logRes.status === 'fulfilled') setCommits(logRes.value.commits || []);
          if (brRes.status === 'fulfilled') setBranches(brRes.value.branches || []);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : '读取 Git 状态失败');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [client, cwd],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const openDiff = async (filePath?: string, staged = false) => {
    try {
      const res = await client.gitDiff({ cwd, path: filePath, staged });
      setDiffModal({
        title: filePath ? `${staged ? '[已暂存] ' : ''}${filePath}` : staged ? '全部已暂存 Diff' : '工作区 Diff',
        content: res.diff || '(无文本差异)',
        truncated: res.truncated,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取 Diff 失败');
    }
  };

  const handleStage = async (paths?: string[], all = false) => {
    try {
      await client.gitStage({ cwd, ...(all ? { all: true } : { paths }) });
      await load(true);
      showToast(all ? '已全部暂存' : '已暂存');
    } catch (err) {
      setError(err instanceof Error ? err.message : '暂存失败');
    }
  };

  const handleUnstage = async (paths?: string[], all = false) => {
    try {
      await client.gitUnstage({ cwd, ...(all ? { all: true } : { paths }) });
      await load(true);
      showToast(all ? '已全部取消暂存' : '已取消暂存');
    } catch (err) {
      setError(err instanceof Error ? err.message : '取消暂存失败');
    }
  };

  const handleCommit = async () => {
    const msg = commitMsg.trim();
    if (!msg || committing) return;
    setCommitting(true);
    setError('');
    try {
      await client.gitCommit({ cwd, message: msg });
      setCommitMsg('');
      await load(true);
      showToast('提交成功');
    } catch (err) {
      setError(err instanceof Error ? err.message : '提交失败');
    } finally {
      setCommitting(false);
    }
  };

  const handleCheckout = async (branch: string, create = false) => {
    setShowNewBranch(false);
    try {
      await client.gitCheckout({ cwd, branch, create });
      await load(true);
      showToast(create ? `已新建并切换到 ${branch}` : `已切换到 ${branch}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : '切换分支失败');
    }
  };

  const staged = overview?.staged || [];
  const unstaged = overview?.unstaged || [];
  const untracked = overview?.untracked || [];
  const totalChanges = staged.length + unstaged.length + untracked.length;

  return (
    <View style={[styles.container, { backgroundColor: theme.bg }]}>
      <View style={[styles.header, { backgroundColor: theme.surface, borderBottomColor: theme.divider }]}>
        <TouchableOpacity onPress={onBack} style={styles.backBtn}>
          <Text style={{ color: theme.accent, fontSize: 16, fontWeight: '600' }}>‹ 返回</Text>
        </TouchableOpacity>
        <View style={{ flex: 1 }}>
          <Text style={[styles.headerTitle, { color: theme.text }]} numberOfLines={1}>
            Git · {pathBasename(cwd)}
          </Text>
          {overview?.branch ? (
            <Text style={{ color: theme.textMuted, fontSize: 11.5 }} numberOfLines={1}>
              分支 {overview.branch}
              {overview.ahead ? ` ↑${overview.ahead}` : ''}
              {overview.behind ? ` ↓${overview.behind}` : ''}
            </Text>
          ) : null}
        </View>
        <TouchableOpacity onPress={() => void load(true)} style={styles.backBtn}>
          <Text style={{ color: theme.accent, fontSize: 13, fontWeight: '600' }}>刷新</Text>
        </TouchableOpacity>
      </View>

      {/* Tabs */}
      <View style={[styles.tabRow, { backgroundColor: theme.surface, borderBottomColor: theme.divider }]}>
        {(
          [
            { key: 'overview', label: '概览' },
            { key: 'changes', label: `变更 (${totalChanges})` },
            { key: 'history', label: '历史' },
            { key: 'branches', label: `分支 (${branches.length})` },
          ] as Array<{ key: GitTab; label: string }>
        ).map(t => {
          const active = tab === t.key;
          return (
            <TouchableOpacity
              key={t.key}
              style={[styles.tabBtn, active && { borderBottomColor: theme.accent, borderBottomWidth: 2 }]}
              onPress={() => setTab(t.key)}
            >
              <Text style={{ color: active ? theme.accent : theme.textMuted, fontSize: 13, fontWeight: active ? '700' : '500' }}>
                {t.label}
              </Text>
            </TouchableOpacity>
          );
        })}
      </View>

      {error ? (
        <TouchableOpacity style={[styles.errorBar, { backgroundColor: theme.dangerSoft }]} onPress={() => setError('')}>
          <Text style={{ color: theme.danger, fontSize: 12, flex: 1 }}>{error}</Text>
          <Text style={{ color: theme.danger, fontSize: 12 }}>✕</Text>
        </TouchableOpacity>
      ) : null}

      {toast ? (
        <View style={[styles.toastBar, { backgroundColor: theme.elevated, borderColor: theme.border }]}>
          <Text style={{ color: theme.text, fontSize: 12.5 }}>{toast}</Text>
        </View>
      ) : null}

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={theme.accent} />
        </View>
      ) : !overview?.isRepo ? (
        <View style={styles.center}>
          <Text style={{ color: theme.text, fontSize: 16, fontWeight: '700' }}>当前目录不是 Git 仓库</Text>
          <Text style={{ color: theme.textMuted, fontSize: 12.5, marginTop: 6 }}>{cwd}</Text>
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={styles.body}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void load(true)} />}
        >
          {tab === 'overview' ? (
            <View style={{ gap: 12 }}>
              <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
                <Text style={[styles.cardLabel, { color: theme.textMuted }]}>仓库路径</Text>
                <Text selectable style={{ color: theme.text, fontSize: 13, fontFamily: 'monospace' }}>
                  {overview.repoRoot || cwd}
                </Text>
                <View style={styles.statGrid}>
                  <View style={[styles.statBox, { backgroundColor: theme.bg }]}>
                    <Text style={{ color: theme.accent, fontSize: 18, fontWeight: '800' }}>{overview.branch || '-'}</Text>
                    <Text style={{ color: theme.textMuted, fontSize: 11, marginTop: 2 }}>当前分支</Text>
                  </View>
                  <View style={[styles.statBox, { backgroundColor: theme.bg }]}>
                    <Text style={{ color: theme.success, fontSize: 18, fontWeight: '800' }}>{staged.length}</Text>
                    <Text style={{ color: theme.textMuted, fontSize: 11, marginTop: 2 }}>已暂存</Text>
                  </View>
                  <View style={[styles.statBox, { backgroundColor: theme.bg }]}>
                    <Text style={{ color: theme.warning, fontSize: 18, fontWeight: '800' }}>
                      {unstaged.length + untracked.length}
                    </Text>
                    <Text style={{ color: theme.textMuted, fontSize: 11, marginTop: 2 }}>未暂存</Text>
                  </View>
                </View>
              </View>
              <TouchableOpacity
                style={[styles.wideBtn, { backgroundColor: theme.surface, borderColor: theme.border }]}
                onPress={() => void openDiff(undefined, false)}
              >
                <Text style={{ color: theme.accent, fontSize: 14, fontWeight: '600' }}>查看全部工作区 Diff</Text>
              </TouchableOpacity>
            </View>
          ) : tab === 'changes' ? (
            <View style={{ gap: 14 }}>
              {/* Commit Box */}
              <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
                <TextInput
                  style={[styles.commitInput, { backgroundColor: theme.bg, color: theme.text, borderColor: theme.border }]}
                  value={commitMsg}
                  onChangeText={setCommitMsg}
                  placeholder="输入提交说明 (Commit Message)..."
                  placeholderTextColor={theme.textMuted}
                  multiline
                />
                <View style={styles.commitActions}>
                  <TouchableOpacity
                    style={[styles.smallBtn, { backgroundColor: theme.surfaceAlt }]}
                    onPress={() => void handleStage(undefined, true)}
                  >
                    <Text style={{ color: theme.textSecondary, fontSize: 12.5, fontWeight: '600' }}>全部暂存</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[
                      styles.smallBtn,
                      { backgroundColor: theme.accent, opacity: !commitMsg.trim() || committing ? 0.5 : 1 },
                    ]}
                    disabled={!commitMsg.trim() || committing}
                    onPress={() => void handleCommit()}
                  >
                    <Text style={{ color: theme.accentText, fontSize: 12.5, fontWeight: '700' }}>
                      {committing ? '提交中...' : `提交 (${staged.length})`}
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>

              {/* Staged */}
              {staged.length > 0 ? (
                <View>
                  <View style={styles.secHeader}>
                    <Text style={[styles.secTitle, { color: theme.success }]}>已暂存 ({staged.length})</Text>
                    <TouchableOpacity onPress={() => void handleUnstage(undefined, true)}>
                      <Text style={{ color: theme.textMuted, fontSize: 12 }}>全部取消</Text>
                    </TouchableOpacity>
                  </View>
                  <View style={[styles.listCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
                    {staged.map(f => (
                      <View key={`s-${f.path}`} style={[styles.fileRow, { borderBottomColor: theme.divider }]}>
                        <TouchableOpacity style={{ flex: 1 }} onPress={() => void openDiff(f.path, true)}>
                          <Text style={{ color: theme.text, fontSize: 13.5 }} numberOfLines={1}>
                            <Text style={{ color: theme.success, fontWeight: '700' }}>{f.status} </Text>
                            {f.path}
                          </Text>
                        </TouchableOpacity>
                        <TouchableOpacity onPress={() => void handleUnstage([f.path])} style={styles.rowAct}>
                          <Text style={{ color: theme.textMuted, fontSize: 12 }}>取消</Text>
                        </TouchableOpacity>
                      </View>
                    ))}
                  </View>
                </View>
              ) : null}

              {/* Unstaged + Untracked */}
              {unstaged.length + untracked.length > 0 ? (
                <View>
                  <Text style={[styles.secTitle, { color: theme.warning, marginBottom: 6 }]}>
                    未暂存 ({unstaged.length + untracked.length})
                  </Text>
                  <View style={[styles.listCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
                    {[...unstaged, ...untracked].map(f => (
                      <View key={`u-${f.path}`} style={[styles.fileRow, { borderBottomColor: theme.divider }]}>
                        <TouchableOpacity
                          style={{ flex: 1 }}
                          onPress={() => f.status !== '?' && void openDiff(f.path, false)}
                        >
                          <Text style={{ color: theme.text, fontSize: 13.5 }} numberOfLines={1}>
                            <Text style={{ color: theme.warning, fontWeight: '700' }}>{f.status} </Text>
                            {f.path}
                          </Text>
                        </TouchableOpacity>
                        <TouchableOpacity onPress={() => void handleStage([f.path])} style={styles.rowAct}>
                          <Text style={{ color: theme.accent, fontSize: 12, fontWeight: '600' }}>暂存</Text>
                        </TouchableOpacity>
                      </View>
                    ))}
                  </View>
                </View>
              ) : null}

              {totalChanges === 0 ? (
                <Text style={{ color: theme.textMuted, textAlign: 'center', marginTop: 24 }}>
                  工作区干净，没有未提交更改
                </Text>
              ) : null}
            </View>
          ) : tab === 'history' ? (
            <View style={{ gap: 8 }}>
              {commits.map(c => (
                <TouchableOpacity
                  key={c.hash}
                  style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}
                  onLongPress={() => {
                    void Clipboard.setStringAsync(c.hash);
                    showToast('已复制 Commit Hash');
                  }}
                >
                  <Text style={{ color: theme.text, fontSize: 14, fontWeight: '600' }}>{c.subject}</Text>
                  <Text style={{ color: theme.textMuted, fontSize: 12, marginTop: 4 }}>
                    <Text style={{ color: theme.accent, fontFamily: 'monospace' }}>{c.shortHash}</Text> · {c.author} ·{' '}
                    {c.relativeDate}
                  </Text>
                </TouchableOpacity>
              ))}
              {commits.length === 0 ? (
                <Text style={{ color: theme.textMuted, textAlign: 'center', marginTop: 24 }}>暂无提交记录</Text>
              ) : null}
            </View>
          ) : (
            <View style={{ gap: 8 }}>
              <TouchableOpacity
                style={[styles.wideBtn, { backgroundColor: theme.accentSoft, borderColor: theme.accent }]}
                onPress={() => setShowNewBranch(true)}
              >
                <Text style={{ color: theme.accent, fontSize: 14, fontWeight: '700' }}>＋ 新建分支</Text>
              </TouchableOpacity>
              {branches.map(b => (
                <TouchableOpacity
                  key={b.name}
                  style={[
                    styles.branchRow,
                    {
                      backgroundColor: b.current ? theme.accentSoft : theme.surface,
                      borderColor: b.current ? theme.accent : theme.border,
                    },
                  ]}
                  onPress={() => !b.current && void handleCheckout(b.name, false)}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: b.current ? theme.accent : theme.text, fontSize: 14.5, fontWeight: '600' }}>
                      {b.current ? '● ' : ''}
                      {b.name}
                    </Text>
                    {b.upstream ? (
                      <Text style={{ color: theme.textMuted, fontSize: 11.5, marginTop: 2 }}>→ {b.upstream}</Text>
                    ) : null}
                  </View>
                  {b.current ? (
                    <Text style={{ color: theme.accent, fontSize: 12, fontWeight: '700' }}>当前</Text>
                  ) : (
                    <Text style={{ color: theme.textMuted, fontSize: 12 }}>切换</Text>
                  )}
                </TouchableOpacity>
              ))}
            </View>
          )}
        </ScrollView>
      )}

      {/* Diff Viewer Modal */}
      <Modal visible={Boolean(diffModal)} animationType="slide" onRequestClose={() => setDiffModal(null)}>
        <View style={[styles.container, { backgroundColor: theme.bg }]}>
          <View style={[styles.header, { backgroundColor: theme.surface, borderBottomColor: theme.divider }]}>
            <TouchableOpacity onPress={() => setDiffModal(null)} style={styles.backBtn}>
              <Text style={{ color: theme.accent, fontSize: 15, fontWeight: '600' }}>关闭</Text>
            </TouchableOpacity>
            <Text style={[styles.headerTitle, { color: theme.text, flex: 1 }]} numberOfLines={1}>
              {diffModal?.title}
            </Text>
            <TouchableOpacity
              onPress={() => {
                if (diffModal) {
                  void Clipboard.setStringAsync(diffModal.content);
                  showToast('已复制 Diff');
                }
              }}
              style={styles.backBtn}
            >
              <Text style={{ color: theme.accent, fontSize: 13 }}>复制</Text>
            </TouchableOpacity>
          </View>
          <ScrollView style={{ flex: 1, backgroundColor: theme.codeBg }} contentContainerStyle={{ padding: 12 }}>
            <ScrollView horizontal>
              <View>
                {(diffModal?.content || '').split('\n').map((line, i) => {
                  const color = line.startsWith('+') && !line.startsWith('+++')
                    ? theme.success
                    : line.startsWith('-') && !line.startsWith('---')
                      ? theme.danger
                      : line.startsWith('@@')
                        ? theme.accent
                        : theme.textSecondary;
                  return (
                    <Text key={i} style={{ color, fontFamily: 'monospace', fontSize: 12, lineHeight: 18 }}>
                      {line}
                    </Text>
                  );
                })}
              </View>
            </ScrollView>
          </ScrollView>
        </View>
      </Modal>

      <TextPromptModal
        visible={showNewBranch}
        title="新建分支"
        placeholder="例如：feat/mobile-ui"
        confirmLabel="创建并切换"
        theme={theme}
        onConfirm={name => void handleCheckout(name, true)}
        onClose={() => setShowNewBranch(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 11,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  backBtn: { paddingHorizontal: 6, paddingVertical: 4 },
  headerTitle: { fontSize: 16, fontWeight: '700' },
  tabRow: { flexDirection: 'row', borderBottomWidth: StyleSheet.hairlineWidth },
  tabBtn: { flex: 1, alignItems: 'center', paddingVertical: 11 },
  errorBar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 8, gap: 8 },
  toastBar: {
    position: 'absolute',
    bottom: 24,
    alignSelf: 'center',
    zIndex: 20,
    borderWidth: 1,
    borderRadius: 18,
    paddingHorizontal: 14,
    paddingVertical: 7,
  },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
  body: { padding: 14, paddingBottom: 36 },
  card: { borderWidth: 1, borderRadius: 14, padding: 13 },
  cardLabel: { fontSize: 11.5, fontWeight: '600', marginBottom: 4 },
  statGrid: { flexDirection: 'row', gap: 8, marginTop: 12 },
  statBox: { flex: 1, borderRadius: 10, padding: 10, alignItems: 'center' },
  wideBtn: { borderWidth: 1, borderRadius: 12, paddingVertical: 12, alignItems: 'center' },
  commitInput: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 11,
    paddingVertical: 9,
    minHeight: 60,
    fontSize: 14,
    textAlignVertical: 'top',
  },
  commitActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 8, marginTop: 10 },
  smallBtn: { borderRadius: 9, paddingHorizontal: 14, paddingVertical: 8 },
  secHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 },
  secTitle: { fontSize: 12.5, fontWeight: '700', marginLeft: 4 },
  listCard: { borderWidth: 1, borderRadius: 12, overflow: 'hidden' },
  fileRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 11,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  rowAct: { paddingHorizontal: 8, paddingVertical: 4 },
  branchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
});
