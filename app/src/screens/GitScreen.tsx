import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  BackHandler,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import type { DshBridgeClient } from '../core/client.ts';
import {
  getSyntaxPalette,
  highlightCodeLines,
  type CodeToken,
  type SyntaxPalette,
} from '../core/codeHighlight.ts';
import { classifyFileEntry, classifyFileReadError } from '../core/fileUtils.ts';
import { pathBasename } from '../core/sync.ts';
import type { GitBranchInfo, GitCommitInfo, GitOverviewResponse } from '../core/types.ts';
import type { AppTheme } from '../theme.ts';
import { TextPromptModal } from '../components/ActionSheet.tsx';
import { DshIcon } from '../components/DshIcon.tsx';

type GitTab = 'changes' | 'history' | 'branches' | 'overview';

interface Props {
  theme: AppTheme;
  cwd: string;
  client: DshBridgeClient;
  onBack: () => void;
}

interface DiffOverlayState {
  title: string;
  content: string;
  truncated: boolean;
  isUntrackedPreview?: boolean;
  filePathHint?: string;
}

type DiffRowItem =
  | {
      kind: 'fileHeader';
      id: string;
      fileIndex: number;
      filePath: string;
      additions: number;
      deletions: number;
    }
  | {
      kind: 'hunk' | 'add' | 'del' | 'context' | 'meta';
      id: string;
      fileIndex: number;
      oldLine: number | null;
      newLine: number | null;
      sign: string;
      text: string;
      tokens?: CodeToken[];
    };

function parseDiffToRows(
  rawContent: string,
  filePathHint?: string,
  isUntrackedPreview = false,
): { rows: DiffRowItem[]; fileCount: number } {
  const lines = rawContent.split('\n');

  if (isUntrackedPreview) {
    const lang = filePathHint
      ? classifyFileEntry({ name: pathBasename(filePathHint), kind: 'file' }).language
      : 'plain';
    const tokenized =
      lang !== 'plain' && lines.length <= 1500 && rawContent.length <= 200_000
        ? highlightCodeLines(rawContent, lang)
        : null;
    const rows: DiffRowItem[] = lines.map((text, idx) => ({
      kind: 'add',
      id: `u-${idx}`,
      fileIndex: 0,
      oldLine: null,
      newLine: idx + 1,
      sign: '+',
      text,
      tokens: tokenized ? tokenized[idx] : undefined,
    }));
    return { rows, fileCount: 1 };
  }

  interface ParsedSection {
    fileIndex: number;
    filePath: string;
    additions: number;
    deletions: number;
    bodyLines: Array<{
      kind: 'hunk' | 'add' | 'del' | 'context' | 'meta';
      oldLine: number | null;
      newLine: number | null;
      sign: string;
      text: string;
    }>;
  }

  const sections: ParsedSection[] = [];
  let current: ParsedSection | null = null;
  let oldNum = 0;
  let newNum = 0;

  const ensureSection = (fallbackPath: string) => {
    if (!current) {
      current = {
        fileIndex: sections.length,
        filePath: fallbackPath,
        additions: 0,
        deletions: 0,
        bodyLines: [],
      };
      sections.push(current);
    }
    return current;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.startsWith('diff --git ')) {
      const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      const parsedPath = m ? m[2] : line.slice('diff --git '.length);
      current = {
        fileIndex: sections.length,
        filePath: parsedPath,
        additions: 0,
        deletions: 0,
        bodyLines: [],
      };
      sections.push(current);
      oldNum = 0;
      newNum = 0;
      continue;
    }

    const sec = ensureSection(filePathHint || '工作区变更');

    if (line.startsWith('@@')) {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      if (m) {
        oldNum = Number.parseInt(m[1], 10);
        newNum = Number.parseInt(m[2], 10);
      }
      sec.bodyLines.push({
        kind: 'hunk',
        oldLine: null,
        newLine: null,
        sign: '@@',
        text: line,
      });
    } else if (
      line.startsWith('+++ ') ||
      line.startsWith('--- ') ||
      line.startsWith('index ') ||
      line.startsWith('new file mode') ||
      line.startsWith('deleted file mode') ||
      line.startsWith('rename ') ||
      line.startsWith('Binary files ')
    ) {
      sec.bodyLines.push({
        kind: 'meta',
        oldLine: null,
        newLine: null,
        sign: '',
        text: line,
      });
    } else if (line.startsWith('+')) {
      sec.additions += 1;
      sec.bodyLines.push({
        kind: 'add',
        oldLine: null,
        newLine: newNum > 0 ? newNum : null,
        sign: '+',
        text: line.slice(1),
      });
      if (newNum > 0) newNum += 1;
    } else if (line.startsWith('-')) {
      sec.deletions += 1;
      sec.bodyLines.push({
        kind: 'del',
        oldLine: oldNum > 0 ? oldNum : null,
        newLine: null,
        sign: '-',
        text: line.slice(1),
      });
      if (oldNum > 0) oldNum += 1;
    } else {
      const stripped = line.startsWith(' ') ? line.slice(1) : line;
      sec.bodyLines.push({
        kind: 'context',
        oldLine: oldNum > 0 ? oldNum : null,
        newLine: newNum > 0 ? newNum : null,
        sign: ' ',
        text: stripped,
      });
      if (oldNum > 0) oldNum += 1;
      if (newNum > 0) newNum += 1;
    }
  }

  const rows: DiffRowItem[] = [];
  const allowSyntax = lines.length <= 2000 && rawContent.length <= 220_000;

  for (const sec of sections) {
    if (sections.length > 1 || rawContent.includes('diff --git ')) {
      rows.push({
        kind: 'fileHeader',
        id: `fh-${sec.fileIndex}`,
        fileIndex: sec.fileIndex,
        filePath: sec.filePath,
        additions: sec.additions,
        deletions: sec.deletions,
      });
    }

    const lang = classifyFileEntry({ name: pathBasename(sec.filePath), kind: 'file' }).language;
    const shouldTokenize = allowSyntax && lang !== 'plain';
    const codeIndices: number[] = [];
    const codeTexts: string[] = [];
    if (shouldTokenize) {
      sec.bodyLines.forEach((bl, idx) => {
        if (bl.kind === 'add' || bl.kind === 'del' || bl.kind === 'context') {
          codeIndices.push(idx);
          codeTexts.push(bl.text);
        }
      });
    }
    const tokenizedMap = new Map<number, CodeToken[]>();
    if (shouldTokenize && codeTexts.length > 0) {
      const tokenized = highlightCodeLines(codeTexts.join('\n'), lang);
      codeIndices.forEach((bodyIdx, tokIdx) => {
        if (tokenized[tokIdx]) tokenizedMap.set(bodyIdx, tokenized[tokIdx]);
      });
    }

    sec.bodyLines.forEach((bl, idx) => {
      rows.push({
        kind: bl.kind,
        id: `dl-${sec.fileIndex}-${idx}`,
        fileIndex: sec.fileIndex,
        oldLine: bl.oldLine,
        newLine: bl.newLine,
        sign: bl.sign,
        text: bl.text,
        tokens: tokenizedMap.get(idx),
      });
    });
  }

  return { rows, fileCount: sections.length };
}

const DiffRowView = React.memo(function DiffRowView({
  item,
  theme,
  palette,
  collapsed,
  onToggleFile,
}: {
  item: DiffRowItem;
  theme: AppTheme;
  palette: SyntaxPalette;
  collapsed: boolean;
  onToggleFile: (fileIndex: number) => void;
}) {
  if (item.kind === 'fileHeader') {
    return (
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel={`${collapsed ? '展开' : '折叠'}文件 ${item.filePath}，新增 ${item.additions} 行，删除 ${item.deletions} 行`}
        accessibilityState={{ expanded: !collapsed }}
        style={[
          styles.diffFileHeader,
          { backgroundColor: theme.surface, borderColor: theme.divider },
        ]}
        onPress={() => onToggleFile(item.fileIndex)}
        activeOpacity={0.72}
      >
        <DshIcon
          name={collapsed ? 'ChevronRight' : 'ChevronDown'}
          size={15}
          color={theme.textSecondary}
        />
        <Text style={[styles.diffFilePath, { color: theme.text }]} numberOfLines={1} ellipsizeMode="head">
          {item.filePath}
        </Text>
        <View style={styles.diffStatPills}>
          {item.additions > 0 ? (
            <Text style={[styles.diffStatAdd, { color: theme.success }]}>+{item.additions}</Text>
          ) : null}
          {item.deletions > 0 ? (
            <Text style={[styles.diffStatDel, { color: theme.danger }]}>−{item.deletions}</Text>
          ) : null}
        </View>
      </TouchableOpacity>
    );
  }

  const isAdd = item.kind === 'add';
  const isDel = item.kind === 'del';
  const isHunk = item.kind === 'hunk';
  const isMeta = item.kind === 'meta';

  const rowBg = isAdd
    ? theme.successSoft
    : isDel
      ? theme.dangerSoft
      : isHunk
        ? theme.accentSoft
        : 'transparent';

  const signColor = isAdd
    ? theme.success
    : isDel
      ? theme.danger
      : isHunk
        ? theme.accent
        : theme.textMuted;

  return (
    <View style={[styles.diffLineRow, { backgroundColor: rowBg }]}>
      <Text style={[styles.diffLineNum, { color: theme.textMuted }]}>
        {item.oldLine ?? ''}
      </Text>
      <Text style={[styles.diffLineNum, { color: theme.textMuted }]}>
        {item.newLine ?? ''}
      </Text>
      <Text style={[styles.diffSign, { color: signColor }]}>
        {isHunk ? '' : item.sign}
      </Text>
      <Text
        selectable
        style={[
          styles.diffCodeText,
          {
            color: isHunk ? theme.accent : isMeta ? theme.textMuted : palette.plain,
            fontWeight: isHunk ? '600' : '400',
          },
        ]}
      >
        {item.tokens
          ? item.tokens.map((tok, idx) => (
              <Text key={idx} style={{ color: palette[tok.kind] }}>
                {tok.text}
              </Text>
            ))
          : item.text}
      </Text>
    </View>
  );
});

export function GitScreen({ theme, cwd, client, onBack }: Props) {
  const insets = useSafeAreaInsets();
  const [tab, setTab] = useState<GitTab>('changes');
  const [overview, setOverview] = useState<GitOverviewResponse | null>(null);
  const [commits, setCommits] = useState<GitCommitInfo[]>([]);
  const [branches, setBranches] = useState<GitBranchInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [commitMsg, setCommitMsg] = useState('');
  const [busyOp, setBusyOp] = useState<string | null>(null);
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [diffOverlay, setDiffOverlay] = useState<DiffOverlayState | null>(null);
  const [collapsedFiles, setCollapsedFiles] = useState<Record<number, boolean>>({});
  const [showNewBranch, setShowNewBranch] = useState(false);

  const opLockRef = useRef(false);
  const loadSeqRef = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);
  const diffSeqRef = useRef(0);
  const diffAbortRef = useRef<AbortController | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(''), 2200);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      if (loadAbortRef.current) loadAbortRef.current.abort();
      if (diffAbortRef.current) diffAbortRef.current.abort();
    };
  }, []);

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (showNewBranch) {
        setShowNewBranch(false);
        return true;
      }
      if (diffOverlay) {
        setDiffOverlay(null);
        return true;
      }
      onBack();
      return true;
    });
    return () => sub.remove();
  }, [diffOverlay, onBack, showNewBranch]);

  const load = useCallback(
    async (isRefresh = false) => {
      if (loadAbortRef.current) loadAbortRef.current.abort();
      const controller = new AbortController();
      loadAbortRef.current = controller;
      const seq = ++loadSeqRef.current;

      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setError('');
      try {
        const ov = await client.gitOverview(cwd, controller.signal);
        if (seq !== loadSeqRef.current || controller.signal.aborted) return;
        setOverview(ov);
        if (ov.isRepo) {
          const [logRes, brRes] = await Promise.allSettled([
            client.gitLog({ cwd, limit: 30 }, controller.signal),
            client.gitBranches(cwd, controller.signal),
          ]);
          if (seq !== loadSeqRef.current || controller.signal.aborted) return;
          if (logRes.status === 'fulfilled') setCommits(logRes.value.commits || []);
          if (brRes.status === 'fulfilled') setBranches(brRes.value.branches || []);
        } else {
          setCommits([]);
          setBranches([]);
        }
      } catch (err) {
        if (seq !== loadSeqRef.current || controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : '读取 Git 状态失败');
      } finally {
        if (seq === loadSeqRef.current) {
          loadAbortRef.current = null;
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [client, cwd],
  );

  useEffect(() => {
    setOverview(null);
    setCommits([]);
    setBranches([]);
    setDiffOverlay(null);
    void load();
  }, [load]);

  const runGitWrite = useCallback(
    async (opName: string, fn: () => Promise<void>) => {
      if (opLockRef.current) return;
      opLockRef.current = true;
      setBusyOp(opName);
      setError('');
      try {
        await fn();
      } catch (err) {
        setError(err instanceof Error ? err.message : `${opName}失败`);
      } finally {
        opLockRef.current = false;
        setBusyOp(null);
      }
    },
    [],
  );

  const openDiff = useCallback(
    async (filePath?: string, staged = false) => {
      if (diffAbortRef.current) diffAbortRef.current.abort();
      const controller = new AbortController();
      diffAbortRef.current = controller;
      const seq = ++diffSeqRef.current;
      setLoadingDiff(true);
      try {
        const res = await client.gitDiff({ cwd, path: filePath, staged }, controller.signal);
        if (seq !== diffSeqRef.current || controller.signal.aborted) return;
        setCollapsedFiles({});
        setDiffOverlay({
          title: filePath ? `${staged ? '[已暂存] ' : ''}${filePath}` : staged ? '全部已暂存 Diff' : '工作区 Diff',
          content: res.diff || '(无文本差异)',
          truncated: Boolean(res.truncated),
          filePathHint: filePath,
        });
      } catch (err) {
        if (seq !== diffSeqRef.current || controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : '读取 Diff 失败');
      } finally {
        if (seq === diffSeqRef.current) {
          diffAbortRef.current = null;
          setLoadingDiff(false);
        }
      }
    },
    [client, cwd],
  );

  const openUntrackedPreview = useCallback(
    async (filePath: string) => {
      if (diffAbortRef.current) diffAbortRef.current.abort();
      const controller = new AbortController();
      diffAbortRef.current = controller;
      const seq = ++diffSeqRef.current;
      setLoadingDiff(true);
      try {
        const res = await client.fileRead({ cwd, path: filePath }, controller.signal);
        if (seq !== diffSeqRef.current || controller.signal.aborted) return;
        setCollapsedFiles({});
        setDiffOverlay({
          title: `[未跟踪] ${filePath}`,
          content: res.content,
          truncated: false,
          isUntrackedPreview: true,
          filePathHint: filePath,
        });
      } catch (err) {
        if (seq !== diffSeqRef.current || controller.signal.aborted) return;
        const failure = classifyFileReadError(err);
        Alert.alert(
          '未跟踪文件预览',
          `「${filePath}」尚未加入 Git 跟踪，无法生成 Diff。\n\n${failure.title}：${failure.detail}`,
        );
      } finally {
        if (seq === diffSeqRef.current) {
          diffAbortRef.current = null;
          setLoadingDiff(false);
        }
      }
    },
    [client, cwd],
  );

  const handleStage = useCallback(
    (paths?: string[], all = false) =>
      runGitWrite('暂存', async () => {
        await client.gitStage({ cwd, ...(all ? { all: true } : { paths }) });
        await load(true);
        showToast(all ? '已全部暂存' : '已暂存');
      }),
    [client, cwd, load, runGitWrite, showToast],
  );

  const handleUnstage = useCallback(
    (paths?: string[], all = false) =>
      runGitWrite('取消暂存', async () => {
        await client.gitUnstage({ cwd, ...(all ? { all: true } : { paths }) });
        await load(true);
        showToast(all ? '已全部取消暂存' : '已取消暂存');
      }),
    [client, cwd, load, runGitWrite, showToast],
  );

  const staged = overview?.staged || [];
  const unstaged = overview?.unstaged || [];
  const untracked = overview?.untracked || [];

  const { uniqueFileCount, totalChangeEntries } = useMemo(() => {
    const unique = new Set<string>();
    for (const f of staged) unique.add(f.path);
    for (const f of unstaged) unique.add(f.path);
    for (const f of untracked) unique.add(f.path);
    return {
      uniqueFileCount: unique.size,
      totalChangeEntries: staged.length + unstaged.length + untracked.length,
    };
  }, [staged, unstaged, untracked]);

  const canCommit = staged.length > 0 && commitMsg.trim().length > 0 && busyOp === null;

  const handleCommit = useCallback(() => {
    const msg = commitMsg.trim();
    if (!msg || staged.length === 0) return;
    void runGitWrite('提交', async () => {
      await client.gitCommit({ cwd, message: msg });
      setCommitMsg('');
      await load(true);
      showToast('提交成功');
    });
  }, [client, commitMsg, cwd, load, runGitWrite, showToast, staged.length]);

  const executeCheckout = useCallback(
    (branch: string, create = false) => {
      setShowNewBranch(false);
      void runGitWrite(create ? '创建分支' : '切换分支', async () => {
        await client.gitCheckout({ cwd, branch, create });
        await load(true);
        showToast(create ? `已新建并切换到 ${branch}` : `已切换到 ${branch}`);
      });
    },
    [client, cwd, load, runGitWrite, showToast],
  );

  const confirmSwitchBranch = useCallback(
    (branchName: string) => {
      if (busyOp !== null) return;
      const dirtyHint =
        uniqueFileCount > 0
          ? `\n\n注意：当前工作区有 ${uniqueFileCount} 个未提交修改，切换分支可能带入目标分支或产生冲突。`
          : '';
      Alert.alert(
        '切换分支',
        `确定从「${overview?.branch || '当前分支'}」切换到「${branchName}」吗？${dirtyHint}`,
        [
          { text: '取消', style: 'cancel' },
          { text: '确认切换', onPress: () => executeCheckout(branchName, false) },
        ],
      );
    },
    [busyOp, executeCheckout, overview?.branch, uniqueFileCount],
  );

  const syntaxPalette = useMemo(() => getSyntaxPalette(theme.mode), [theme.mode]);
  const parsedDiff = useMemo(
    () =>
      diffOverlay
        ? parseDiffToRows(diffOverlay.content, diffOverlay.filePathHint, diffOverlay.isUntrackedPreview)
        : { rows: [], fileCount: 0 },
    [diffOverlay],
  );

  const visibleDiffRows = useMemo(() => {
    if (parsedDiff.rows.length === 0) return [];
    return parsedDiff.rows.filter(
      row => row.kind === 'fileHeader' || !collapsedFiles[row.fileIndex],
    );
  }, [collapsedFiles, parsedDiff.rows]);

  const toggleDiffFile = useCallback((fileIndex: number) => {
    setCollapsedFiles(prev => ({ ...prev, [fileIndex]: !prev[fileIndex] }));
  }, []);

  const isWriting = busyOp !== null;
  const hasOverlay = Boolean(diffOverlay);

  return (
    <View style={[styles.container, { backgroundColor: theme.bg }]}>
      <View
        style={styles.container}
        accessibilityElementsHidden={hasOverlay}
        importantForAccessibility={hasOverlay ? 'no-hide-descendants' : 'auto'}
      >
        {/* Header */}
        <View style={[styles.header, { backgroundColor: theme.surface, borderBottomColor: theme.divider }]}>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="返回"
            onPress={onBack}
            style={styles.touchIconBtn}
            activeOpacity={0.65}
          >
            <DshIcon name="ArrowLeft" size={21} color={theme.text} />
          </TouchableOpacity>
          <View style={{ flex: 1, paddingHorizontal: 4 }}>
            <Text style={[styles.headerTitle, { color: theme.text }]} numberOfLines={1}>
              Git · {pathBasename(cwd)}
            </Text>
            {overview?.branch ? (
              <View style={styles.branchMetaRow}>
                <DshIcon name="Branch" size={12} color={theme.textMuted} />
                <Text style={{ color: theme.textMuted, fontSize: 12 }} numberOfLines={1}>
                  {overview.branch}
                  {overview.ahead ? `  ↑${overview.ahead}` : ''}
                  {overview.behind ? `  ↓${overview.behind}` : ''}
                </Text>
              </View>
            ) : null}
          </View>
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel="刷新 Git 状态"
            accessibilityState={{ disabled: refreshing || isWriting }}
            disabled={refreshing || isWriting}
            onPress={() => void load(true)}
            style={styles.touchIconBtn}
            activeOpacity={0.7}
          >
            {refreshing || isWriting ? (
              <ActivityIndicator size="small" color={theme.accent} />
            ) : (
              <DshIcon name="Reload" size={18} color={theme.accent} />
            )}
          </TouchableOpacity>
        </View>

        {overview?.isRepo && (
          <View
            accessibilityRole="tablist"
            style={[styles.tabRow, { backgroundColor: theme.surface, borderBottomColor: theme.divider }]}
          >
            {(
              [
                { key: 'changes', label: `变更 ${uniqueFileCount}` },
                { key: 'history', label: '历史' },
                { key: 'branches', label: `分支 ${branches.length}` },
                { key: 'overview', label: '概览' },
              ] as Array<{ key: GitTab; label: string }>
            ).map(t => {
              const active = tab === t.key;
              return (
                <TouchableOpacity
                  key={t.key}
                  accessibilityRole="tab"
                  accessibilityLabel={t.label}
                  accessibilityState={{ selected: active }}
                  style={[styles.tabBtn, active && { borderBottomColor: theme.accent, borderBottomWidth: 2 }]}
                  onPress={() => setTab(t.key)}
                  activeOpacity={0.7}
                >
                  <Text
                    style={{
                      color: active ? theme.accent : theme.textMuted,
                      fontSize: 13,
                      fontWeight: active ? '700' : '500',
                    }}
                  >
                    {t.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        )}

        {busyOp || loadingDiff ? (
          <View style={[styles.busyBanner, { backgroundColor: theme.accentSoft, borderBottomColor: theme.divider }]}>
            <ActivityIndicator size="small" color={theme.accent} />
            <Text style={{ color: theme.accent, fontSize: 12.5, fontWeight: '600' }}>
              {loadingDiff ? '正在读取差异...' : `正在执行${busyOp}...`}
            </Text>
          </View>
        ) : null}

        {error && overview ? (
          <View style={[styles.errorBar, { backgroundColor: theme.dangerSoft }]}>
            <Text style={{ color: theme.danger, fontSize: 13, flex: 1 }}>{error}</Text>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="关闭错误提示"
              style={styles.errorDismissBtn}
              onPress={() => setError('')}
            >
              <DshIcon name="X" size={16} color={theme.danger} />
            </TouchableOpacity>
          </View>
        ) : null}

        {loading && !overview ? (
          <View style={styles.center} accessibilityRole="progressbar" accessibilityLabel="正在加载 Git 仓库信息">
            <ActivityIndicator color={theme.accent} />
            <Text style={{ color: theme.textMuted, fontSize: 13, marginTop: 10 }}>正在读取仓库状态...</Text>
          </View>
        ) : error && !overview ? (
          /* Error takes strict priority over "not a git repo" empty state (P1-35) */
          <View style={styles.center}>
            <View style={[styles.stateCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
              <DshIcon name="StopCircle" size={28} color={theme.danger} />
              <Text style={{ color: theme.text, fontSize: 16, fontWeight: '700', marginTop: 12 }}>
                读取 Git 状态失败
              </Text>
              <Text style={{ color: theme.textSecondary, fontSize: 13, textAlign: 'center', marginTop: 6 }}>
                {error}
              </Text>
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel="重新读取 Git 状态"
                style={[styles.retryBtn, { backgroundColor: theme.accent }]}
                onPress={() => void load()}
                activeOpacity={0.8}
              >
                <DshIcon name="Reload" size={15} color={theme.accentText} />
                <Text style={{ color: theme.accentText, fontSize: 14, fontWeight: '700' }}>重新加载</Text>
              </TouchableOpacity>
            </View>
          </View>
        ) : !overview?.isRepo ? (
          <View style={styles.center}>
            <View style={[styles.stateCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
              <DshIcon name="Branch" size={28} color={theme.textMuted} />
              <Text style={{ color: theme.text, fontSize: 16, fontWeight: '700', marginTop: 12 }}>
                当前目录不是 Git 仓库
              </Text>
              <Text style={{ color: theme.textMuted, fontSize: 12.5, marginTop: 6, textAlign: 'center' }}>
                {cwd}
              </Text>
              <Text style={{ color: theme.textSecondary, marginTop: 12, fontSize: 14, textAlign: 'center' }}>
                在项目工作区打开会话后，可在这里查看变更和历史。
              </Text>
              <TouchableOpacity accessibilityRole="button" onPress={onBack}
                style={[styles.retryBtn, { backgroundColor: theme.accentSoft }]}>
                <Text style={{ color: theme.accent, fontWeight: '600' }}>返回会话</Text>
              </TouchableOpacity>
            </View>
          </View>
        ) : (
          <KeyboardAvoidingView
            style={styles.container}
            behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          >
            <ScrollView
              key={tab}
              style={styles.container}
              keyboardDismissMode="on-drag"
              contentContainerStyle={styles.body}
              keyboardShouldPersistTaps="handled"
              refreshControl={
                <RefreshControl
                  refreshing={refreshing}
                  onRefresh={() => void load(true)}
                  tintColor={theme.accent}
                />
              }
            >
              {tab === 'changes' ? (
                <View style={{ gap: 14 }}>
                  {totalChangeEntries > uniqueFileCount ? (
                    <Text style={{ color: theme.textMuted, fontSize: 12, paddingHorizontal: 4 }}>
                      共 {uniqueFileCount} 个变更文件（含同时已暂存与未暂存，共 {totalChangeEntries} 项）
                    </Text>
                  ) : null}

                  {/* Staged */}
                  {staged.length > 0 ? (
                    <View>
                      <View style={styles.secHeader}>
                        <Text style={[styles.secTitle, { color: theme.success }]}>
                          已暂存 ({staged.length})
                        </Text>
                        <TouchableOpacity
                          accessibilityRole="button"
                          accessibilityLabel="全部取消暂存"
                          accessibilityState={{ disabled: isWriting }}
                          disabled={isWriting}
                          style={styles.secActionBtn}
                          onPress={() => void handleUnstage(undefined, true)}
                        >
                          <Text style={{ color: theme.textSecondary, fontSize: 13, fontWeight: '600' }}>
                            全部取消
                          </Text>
                        </TouchableOpacity>
                      </View>
                      <View style={[styles.listCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
                        {staged.map((f, idx) => (
                          <View
                            key={`s-${f.path}`}
                            style={[
                              styles.fileRow,
                              idx < staged.length - 1 && {
                                borderBottomColor: theme.divider,
                                borderBottomWidth: StyleSheet.hairlineWidth,
                              },
                            ]}
                          >
                            <TouchableOpacity
                              accessibilityRole="button"
                              accessibilityLabel={`查看已暂存文件 ${f.path} 差异`}
                              style={styles.fileMainHit}
                              onPress={() => void openDiff(f.path, true)}
                              activeOpacity={0.7}
                            >
                              <View style={[styles.statusTag, { backgroundColor: theme.successSoft }]}>
                                <Text style={{ color: theme.success, fontSize: 11, fontWeight: '700' }}>
                                  {f.status}
                                </Text>
                              </View>
                              <Text style={{ color: theme.text, fontSize: 14, flex: 1 }} numberOfLines={1} ellipsizeMode="middle">
                                {f.path}
                              </Text>
                            </TouchableOpacity>
                            <TouchableOpacity
                              accessibilityRole="button"
                              accessibilityLabel={`取消暂存 ${f.path}`}
                              accessibilityState={{ disabled: isWriting }}
                              disabled={isWriting}
                              onPress={() => void handleUnstage([f.path])}
                              style={[styles.rowActBtn, isWriting && { opacity: 0.4 }]}
                            >
                              <Text style={{ color: theme.textSecondary, fontSize: 16, fontWeight: '700' }}>−</Text>
                            </TouchableOpacity>
                          </View>
                        ))}
                      </View>
                    </View>
                  ) : null}

                  {/* Unstaged + Untracked */}
                  {unstaged.length + untracked.length > 0 ? (
                    <View>
                      <View style={styles.secHeader}>
                        <Text style={[styles.secTitle, { color: theme.warning }]}>
                          未暂存 ({unstaged.length + untracked.length})
                        </Text>
                        <TouchableOpacity
                          accessibilityRole="button"
                          accessibilityLabel="全部暂存"
                          accessibilityState={{ disabled: isWriting }}
                          disabled={isWriting}
                          style={styles.secActionBtn}
                          onPress={() => void handleStage(undefined, true)}
                        >
                          <Text style={{ color: theme.accent, fontSize: 13, fontWeight: '600' }}>
                            全部暂存
                          </Text>
                        </TouchableOpacity>
                      </View>
                      <View style={[styles.listCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
                        {[...unstaged, ...untracked].map((f, idx, arr) => {
                          const isUntracked = f.status === '?' || f.status === '??';
                          return (
                            <View
                              key={`u-${f.path}-${f.status}`}
                              style={[
                                styles.fileRow,
                                idx < arr.length - 1 && {
                                  borderBottomColor: theme.divider,
                                  borderBottomWidth: StyleSheet.hairlineWidth,
                                },
                              ]}
                            >
                              <TouchableOpacity
                                accessibilityRole="button"
                                accessibilityLabel={
                                  isUntracked
                                    ? `预览未跟踪文件 ${f.path}`
                                    : `查看未暂存文件 ${f.path} 差异`
                                }
                                style={styles.fileMainHit}
                                onPress={() =>
                                  isUntracked
                                    ? void openUntrackedPreview(f.path)
                                    : void openDiff(f.path, false)
                                }
                                activeOpacity={0.7}
                              >
                                <View style={[styles.statusTag, { backgroundColor: theme.warningSoft }]}>
                                  <Text style={{ color: theme.warning, fontSize: 11, fontWeight: '700' }}>
                                    {f.status}
                                  </Text>
                                </View>
                                <View style={{ flex: 1 }}>
                                  <Text style={{ color: theme.text, fontSize: 14 }} numberOfLines={1} ellipsizeMode="middle">
                                    {f.path}
                                  </Text>
                                  {isUntracked ? (
                                    <Text style={{ color: theme.textMuted, fontSize: 11, marginTop: 1 }}>
                                      未跟踪 · 点击预览文件内容
                                    </Text>
                                  ) : null}
                                </View>
                              </TouchableOpacity>
                              <TouchableOpacity
                                accessibilityRole="button"
                                accessibilityLabel={`暂存 ${f.path}`}
                                accessibilityState={{ disabled: isWriting }}
                                disabled={isWriting}
                                onPress={() => void handleStage([f.path])}
                                style={[styles.rowActBtn, isWriting && { opacity: 0.4 }]}
                              >
                                <DshIcon name="Plus" size={17} color={theme.accent} />
                              </TouchableOpacity>
                            </View>
                          );
                        })}
                      </View>
                    </View>
                  ) : null}

                  {uniqueFileCount === 0 ? (
                    <View style={[styles.stateCard, { backgroundColor: theme.surface, borderColor: theme.border, alignSelf: 'center', marginTop: 24 }]}>
                      <DshIcon name="CheckCircle" size={26} color={theme.success} />
                      <Text style={{ color: theme.text, fontSize: 15, fontWeight: '600', marginTop: 10 }}>
                        工作区干净
                      </Text>
                      <Text style={{ color: theme.textMuted, fontSize: 13, marginTop: 4 }}>
                        当前没有未提交的更改
                      </Text>
                    </View>
                  ) : null}
                </View>
              ) : tab === 'history' ? (
                <View style={{ gap: 8 }}>
                  {commits.map(c => (
                    <TouchableOpacity
                      key={c.hash}
                      accessibilityRole="button"
                      accessibilityLabel={`提交 ${c.subject}，哈希 ${c.shortHash}，长按复制`}
                      style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}
                      onLongPress={() => {
                        void Clipboard.setStringAsync(c.hash);
                        showToast('已复制 Commit Hash');
                      }}
                      activeOpacity={0.75}
                    >
                      <Text style={{ color: theme.text, fontSize: 14, lineHeight: 20, fontWeight: '600' }}>
                        {c.subject}
                      </Text>
                      <View style={styles.commitMetaRow}>
                        <Text style={{ color: theme.accent, fontFamily: 'monospace', fontSize: 12 }}>
                          {c.shortHash}
                        </Text>
                        <Text style={{ color: theme.textMuted, fontSize: 12 }} numberOfLines={1}>
                          · {c.author} · {c.relativeDate}
                        </Text>
                      </View>
                    </TouchableOpacity>
                  ))}
                  {commits.length === 0 ? (
                    <Text style={{ color: theme.textMuted, textAlign: 'center', marginTop: 28, fontSize: 14 }}>
                      暂无提交记录
                    </Text>
                  ) : null}
                </View>
              ) : tab === 'branches' ? (
                <View style={{ gap: 8 }}>
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel="新建分支"
                    accessibilityState={{ disabled: isWriting }}
                    disabled={isWriting}
                    style={[
                      styles.wideBtn,
                      { backgroundColor: theme.accentSoft, borderColor: theme.accent, opacity: isWriting ? 0.5 : 1 },
                    ]}
                    onPress={() => setShowNewBranch(true)}
                    activeOpacity={0.75}
                  >
                    <DshIcon name="Plus" size={16} color={theme.accent} />
                    <Text style={{ color: theme.accent, fontSize: 15, fontWeight: '700' }}>新建分支</Text>
                  </TouchableOpacity>
                  {branches.map(b => (
                    <TouchableOpacity
                      key={b.name}
                      accessibilityRole="button"
                      accessibilityLabel={b.current ? `当前分支 ${b.name}` : `切换到分支 ${b.name}`}
                      accessibilityState={{ selected: b.current, disabled: b.current || isWriting }}
                      disabled={b.current || isWriting}
                      style={[
                        styles.branchRow,
                        {
                          backgroundColor: b.current ? theme.accentSoft : theme.surface,
                          borderColor: b.current ? theme.accent : theme.border,
                        },
                      ]}
                      onPress={() => confirmSwitchBranch(b.name)}
                      activeOpacity={0.75}
                    >
                      <DshIcon
                        name="Branch"
                        size={16}
                        color={b.current ? theme.accent : theme.textMuted}
                      />
                      <View style={{ flex: 1, marginLeft: 10 }}>
                        <Text
                          style={{
                            color: b.current ? theme.accent : theme.text,
                            fontSize: 15,
                            fontWeight: '600',
                          }}
                          numberOfLines={1}
                        >
                          {b.name}
                        </Text>
                        {b.upstream ? (
                          <Text style={{ color: theme.textMuted, fontSize: 12, marginTop: 2 }} numberOfLines={1}>
                            上游：{b.upstream}
                          </Text>
                        ) : null}
                      </View>
                      {b.current ? (
                        <Text style={{ color: theme.accent, fontSize: 12.5, fontWeight: '700' }}>当前</Text>
                      ) : (
                        <Text style={{ color: theme.textMuted, fontSize: 13 }}>切换</Text>
                      )}
                    </TouchableOpacity>
                  ))}
                </View>
              ) : (
                <View style={{ gap: 12 }}>
                  <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
                    <Text style={[styles.cardLabel, { color: theme.textMuted }]}>仓库路径</Text>
                    <Text selectable style={{ color: theme.text, fontSize: 13, fontFamily: 'monospace' }}>
                      {overview.repoRoot || cwd}
                    </Text>
                    <View style={styles.statGrid}>
                      <View style={[styles.statBox, { backgroundColor: theme.bg }]}>
                        <Text style={{ color: theme.accent, fontSize: 16, fontWeight: '700' }} numberOfLines={1}>
                          {overview.branch || '-'}
                        </Text>
                        <Text style={{ color: theme.textMuted, fontSize: 12, marginTop: 3 }}>当前分支</Text>
                      </View>
                      <View style={[styles.statBox, { backgroundColor: theme.bg }]}>
                        <Text style={{ color: theme.success, fontSize: 18, fontWeight: '700' }}>
                          {staged.length}
                        </Text>
                        <Text style={{ color: theme.textMuted, fontSize: 12, marginTop: 3 }}>已暂存</Text>
                      </View>
                      <View style={[styles.statBox, { backgroundColor: theme.bg }]}>
                        <Text style={{ color: theme.warning, fontSize: 18, fontWeight: '700' }}>
                          {unstaged.length + untracked.length}
                        </Text>
                        <Text style={{ color: theme.textMuted, fontSize: 12, marginTop: 3 }}>未暂存</Text>
                      </View>
                    </View>
                    {totalChangeEntries > uniqueFileCount ? (
                      <Text style={{ color: theme.textMuted, fontSize: 12, marginTop: 10 }}>
                        涉及 {uniqueFileCount} 个独立文件（{totalChangeEntries} 项变更记录）
                      </Text>
                    ) : null}
                  </View>
                  <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel="查看全部工作区差异"
                    style={[styles.wideBtn, { backgroundColor: theme.surface, borderColor: theme.border }]}
                    onPress={() => void openDiff(undefined, false)}
                    activeOpacity={0.75}
                  >
                    <Text style={{ color: theme.accent, fontSize: 15, fontWeight: '600' }}>查看全部工作区 Diff</Text>
                  </TouchableOpacity>
                  {staged.length > 0 ? (
                    <TouchableOpacity
                      accessibilityRole="button"
                      accessibilityLabel="查看全部已暂存差异"
                      style={[styles.wideBtn, { backgroundColor: theme.surface, borderColor: theme.border }]}
                      onPress={() => void openDiff(undefined, true)}
                      activeOpacity={0.75}
                    >
                      <Text style={{ color: theme.success, fontSize: 15, fontWeight: '600' }}>
                        查看全部已暂存 Diff
                      </Text>
                    </TouchableOpacity>
                  ) : null}
                </View>
              )}
            </ScrollView>

            {/* Fixed bottom commit bar on Changes tab (Report 6.11 + P1-33) */}
            {tab === 'changes' ? (
              <View
                style={[
                  styles.commitFooter,
                  { backgroundColor: theme.surface, borderTopColor: theme.divider },
                ]}
              >
                <TextInput
                  accessibilityLabel="输入提交说明"
                  style={[
                    styles.commitInput,
                    { backgroundColor: theme.bg, color: theme.text, borderColor: theme.border },
                  ]}
                  value={commitMsg}
                  onChangeText={setCommitMsg}
                  placeholder="输入提交说明 (Commit Message)..."
                  placeholderTextColor={theme.textMuted}
                  multiline
                  editable={!isWriting}
                />
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel={
                    staged.length === 0 ? '提交（请先暂存文件）' : `提交 ${staged.length} 个已暂存文件`
                  }
                  accessibilityState={{ disabled: !canCommit, busy: busyOp === '提交' }}
                  disabled={!canCommit}
                  style={[
                    styles.commitBtn,
                    { backgroundColor: theme.accent, opacity: canCommit ? 1 : 0.45 },
                  ]}
                  onPress={handleCommit}
                  activeOpacity={0.8}
                >
                  {busyOp === '提交' ? (
                    <ActivityIndicator size="small" color={theme.accentText} />
                  ) : (
                    <Text style={{ color: theme.accentText, fontSize: 15, fontWeight: '700' }}>
                      {staged.length === 0 ? '请先暂存文件后再提交' : `提交 ${staged.length} 个文件`}
                    </Text>
                  )}
                </TouchableOpacity>
              </View>
            ) : null}
          </KeyboardAvoidingView>
        )}
      </View>

      {/* In-Tree Virtualized Diff Viewer Overlay (No native Modal -> Toast is always visible above) */}
      {diffOverlay ? (
        <View
          accessibilityViewIsModal
          style={[styles.diffOverlay, { backgroundColor: theme.codeBg }]}
        >
          <View style={[styles.header, { backgroundColor: theme.surface, borderBottomColor: theme.divider }]}>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="关闭差异预览"
              onPress={() => setDiffOverlay(null)}
              style={styles.touchIconBtn}
              activeOpacity={0.65}
            >
              <DshIcon name="ArrowLeft" size={21} color={theme.text} />
            </TouchableOpacity>
            <Text style={[styles.headerTitle, { color: theme.text, flex: 1, paddingHorizontal: 4 }]} numberOfLines={1}>
              {diffOverlay.title}
            </Text>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="复制差异内容"
              onPress={() => {
                void Clipboard.setStringAsync(diffOverlay.content);
                showToast(diffOverlay.isUntrackedPreview ? '已复制文件内容' : '已复制 Diff');
              }}
              style={styles.touchIconBtn}
              activeOpacity={0.7}
            >
              <DshIcon name="Copy" size={18} color={theme.accent} />
            </TouchableOpacity>
          </View>

          {/* Explicit truncation notice (P1-32) */}
          {diffOverlay.truncated ? (
            <View
              style={[
                styles.truncatedBanner,
                { backgroundColor: theme.warningSoft, borderBottomColor: theme.divider },
              ]}
            >
              <Text style={{ color: theme.warning, fontSize: 12.5, fontWeight: '600', flex: 1 }}>
                Diff 内容过长已被截断，仅展示前段差异。建议按单文件查看或使用终端。
              </Text>
            </View>
          ) : null}

          <FlatList
            data={visibleDiffRows}
            keyExtractor={item => item.id}
            style={styles.container}
            contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 28 }}
            initialNumToRender={40}
            maxToRenderPerBatch={32}
            windowSize={11}
            removeClippedSubviews={false}
            renderItem={({ item }) => (
              <DiffRowView
                item={item}
                theme={theme}
                palette={syntaxPalette}
                collapsed={Boolean(collapsedFiles[item.fileIndex])}
                onToggleFile={toggleDiffFile}
              />
            )}
          />
        </View>
      ) : null}

      <TextPromptModal
        visible={showNewBranch}
        title="新建分支"
        placeholder="例如：feat/mobile-ui"
        confirmLabel="创建并切换"
        theme={theme}
        onConfirm={name => executeCheckout(name, true)}
        onClose={() => setShowNewBranch(false)}
      />

      {/* Floating Toast above all overlays */}
      {toast ? (
        <View
          pointerEvents="none"
          accessibilityLiveRegion="polite"
          style={[
            styles.toastBar,
            {
              bottom: 24,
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
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 4,
    minHeight: 56,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  touchIconBtn: {
    minWidth: 48,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 12,
  },
  headerTitle: { fontSize: 17, fontWeight: '700' },
  branchMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 2,
  },
  tabRow: { flexDirection: 'row', borderBottomWidth: StyleSheet.hairlineWidth },
  tabBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 48,
  },
  busyBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  errorBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 16,
    paddingRight: 4,
    minHeight: 48,
    gap: 8,
  },
  errorDismissBtn: {
    minWidth: 48,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  stateCard: {
    width: '100%',
    maxWidth: 340,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 16,
    padding: 22,
    alignItems: 'center',
  },
  retryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 48,
    paddingHorizontal: 20,
    borderRadius: 12,
    gap: 6,
    marginTop: 16,
  },
  body: { padding: 16, paddingBottom: 24 },
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: 14, padding: 14 },
  cardLabel: { fontSize: 12, fontWeight: '600', marginBottom: 4 },
  statGrid: { flexDirection: 'row', gap: 8, marginTop: 12 },
  statBox: { flex: 1, borderRadius: 10, padding: 12, alignItems: 'center' },
  wideBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderRadius: 12,
    minHeight: 48,
    gap: 6,
  },
  secHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    minHeight: 40,
  },
  secTitle: { fontSize: 13, fontWeight: '700', marginLeft: 4 },
  secActionBtn: {
    minHeight: 48,
    paddingHorizontal: 10,
    justifyContent: 'center',
  },
  listCard: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 14,
    overflow: 'hidden',
  },
  fileRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: 12,
    paddingRight: 4,
    minHeight: 54,
  },
  fileMainHit: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 54,
    gap: 10,
    paddingVertical: 8,
  },
  statusTag: {
    minWidth: 24,
    height: 22,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 5,
  },
  rowActBtn: {
    minWidth: 48,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
  commitMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 6,
  },
  branchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    minHeight: 56,
  },
  commitFooter: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 12,
    gap: 10,
  },
  commitInput: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    minHeight: 48,
    maxHeight: 110,
    fontSize: 15,
    textAlignVertical: 'top',
  },
  commitBtn: {
    minHeight: 48,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  diffOverlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 25,
  },
  truncatedBanner: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  diffFileHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    minHeight: 48,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  diffFilePath: {
    flex: 1,
    fontSize: 13,
    fontWeight: '600',
    fontFamily: 'monospace',
  },
  diffStatPills: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  diffStatAdd: {
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  diffStatDel: {
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  diffLineRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  diffLineNum: {
    width: 34,
    textAlign: 'right',
    paddingRight: 6,
    fontFamily: 'monospace',
    fontSize: 11,
    lineHeight: 19,
    fontVariant: ['tabular-nums'],
  },
  diffSign: {
    width: 14,
    textAlign: 'center',
    fontFamily: 'monospace',
    fontSize: 12,
    lineHeight: 19,
    fontWeight: '700',
  },
  diffCodeText: {
    flex: 1,
    fontFamily: 'monospace',
    fontSize: 12.5,
    lineHeight: 19,
    paddingRight: 8,
  },
  toastBar: {
    position: 'absolute',
    alignSelf: 'center',
    paddingHorizontal: 16,
    paddingVertical: 10,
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
