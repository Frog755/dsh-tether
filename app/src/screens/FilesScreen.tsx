import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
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
import type { WorkspaceFileEntry } from '../core/types.ts';
import type { AppTheme } from '../theme.ts';

interface Props {
  theme: AppTheme;
  cwd: string;
  client: DshBridgeClient;
  onBack: () => void;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function FilesScreen({ theme, cwd, client, onBack }: Props) {
  const [subpath, setSubpath] = useState('');
  const [parentSubpath, setParentSubpath] = useState<string | null>(null);
  const [entries, setEntries] = useState<WorkspaceFileEntry[]>([]);
  const [query, setQuery] = useState('');
  const [showHidden, setShowHidden] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [viewer, setViewer] = useState<{ title: string; content: string; size: number } | null>(null);
  const [reading, setReading] = useState(false);
  const [copied, setCopied] = useState(false);

  const load = useCallback(
    async (nextSub = subpath, hidden = showHidden) => {
      setLoading(true);
      setError('');
      try {
        const res = await client.filesList({ cwd, subpath: nextSub || undefined, hidden });
        setSubpath(res.relativePath || '');
        setParentSubpath(res.parentRelativePath);
        setEntries(res.entries || []);
      } catch (err) {
        setError(err instanceof Error ? err.message : '读取目录失败');
      } finally {
        setLoading(false);
      }
    },
    [client, cwd, showHidden, subpath],
  );

  useEffect(() => {
    void load('', showHidden);
  }, [cwd, showHidden]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(e => e.name.toLowerCase().includes(q));
  }, [entries, query]);

  const handleOpenFile = async (entry: WorkspaceFileEntry) => {
    if (entry.kind === 'dir') {
      setQuery('');
      await load(entry.relativePath, showHidden);
      return;
    }
    setReading(true);
    setError('');
    try {
      const res = await client.fileRead({ cwd, path: entry.relativePath });
      setViewer({ title: res.relativePath, content: res.content, size: res.size });
    } catch (err) {
      setError(err instanceof Error ? err.message : '无法打开文件');
    } finally {
      setReading(false);
    }
  };

  return (
    <View style={[styles.container, { backgroundColor: theme.bg }]}>
      <View style={[styles.header, { backgroundColor: theme.surface, borderBottomColor: theme.divider }]}>
        <TouchableOpacity onPress={onBack} style={styles.hBtn}>
          <Text style={{ color: theme.accent, fontSize: 16, fontWeight: '600' }}>‹ 返回</Text>
        </TouchableOpacity>
        <View style={{ flex: 1 }}>
          <Text style={[styles.title, { color: theme.text }]} numberOfLines={1}>
            文件 · {pathBasename(cwd)}
          </Text>
          <Text style={{ color: theme.textMuted, fontSize: 11 }} numberOfLines={1}>
            /{subpath}
          </Text>
        </View>
        <TouchableOpacity onPress={() => setShowHidden(prev => !prev)} style={styles.hBtn}>
          <Text style={{ color: showHidden ? theme.accent : theme.textMuted, fontSize: 12 }}>
            {showHidden ? '隐藏点' : '显示点'}
          </Text>
        </TouchableOpacity>
      </View>

      <View style={styles.searchBar}>
        {parentSubpath !== null ? (
          <TouchableOpacity
            style={[styles.upBtn, { backgroundColor: theme.surfaceAlt }]}
            onPress={() => void load(parentSubpath, showHidden)}
          >
            <Text style={{ color: theme.text, fontSize: 13 }}>↑ 上级</Text>
          </TouchableOpacity>
        ) : null}
        <TextInput
          style={[styles.searchInput, { backgroundColor: theme.surface, borderColor: theme.border, color: theme.text }]}
          value={query}
          onChangeText={setQuery}
          placeholder="筛选当前目录文件..."
          placeholderTextColor={theme.textMuted}
        />
      </View>

      {error ? (
        <View style={[styles.errorBar, { backgroundColor: theme.dangerSoft }]}>
          <Text style={{ color: theme.danger, fontSize: 12.5 }}>{error}</Text>
        </View>
      ) : null}

      {loading || reading ? (
        <View style={styles.center}>
          <ActivityIndicator color={theme.accent} />
        </View>
      ) : (
        <FlatList
          data={filtered}
          keyExtractor={item => item.path}
          ListEmptyComponent={
            <View style={styles.center}>
              <Text style={{ color: theme.textMuted }}>空目录</Text>
            </View>
          }
          renderItem={({ item }) => (
            <TouchableOpacity
              style={[styles.row, { borderBottomColor: theme.divider, backgroundColor: theme.surface }]}
              onPress={() => void handleOpenFile(item)}
            >
              <Text style={{ fontSize: 16, marginRight: 10 }}>{item.kind === 'dir' ? '📁' : '📄'}</Text>
              <Text style={{ color: theme.text, fontSize: 14.5, flex: 1 }} numberOfLines={1}>
                {item.name}
              </Text>
              <Text style={{ color: theme.textMuted, fontSize: 11.5 }}>
                {item.kind === 'dir' ? '›' : formatSize(item.size)}
              </Text>
            </TouchableOpacity>
          )}
        />
      )}

      {/* File Viewer */}
      <Modal visible={Boolean(viewer)} animationType="slide" onRequestClose={() => setViewer(null)}>
        <View style={[styles.container, { backgroundColor: theme.bg }]}>
          <View style={[styles.header, { backgroundColor: theme.surface, borderBottomColor: theme.divider }]}>
            <TouchableOpacity onPress={() => setViewer(null)} style={styles.hBtn}>
              <Text style={{ color: theme.accent, fontSize: 15, fontWeight: '600' }}>关闭</Text>
            </TouchableOpacity>
            <View style={{ flex: 1 }}>
              <Text style={[styles.title, { color: theme.text }]} numberOfLines={1}>
                {viewer?.title}
              </Text>
              {viewer ? (
                <Text style={{ color: theme.textMuted, fontSize: 11 }}>{formatSize(viewer.size)}</Text>
              ) : null}
            </View>
            <TouchableOpacity
              onPress={() => {
                if (viewer) {
                  void Clipboard.setStringAsync(viewer.content);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                }
              }}
              style={styles.hBtn}
            >
              <Text style={{ color: copied ? theme.success : theme.accent, fontSize: 13, fontWeight: '600' }}>
                {copied ? '已复制' : '复制'}
              </Text>
            </TouchableOpacity>
          </View>
          <ScrollView style={{ flex: 1, backgroundColor: theme.codeBg }} contentContainerStyle={{ padding: 12 }}>
            <ScrollView horizontal>
              <View>
                {(viewer?.content || '').split('\n').map((line, idx) => (
                  <View key={idx} style={{ flexDirection: 'row' }}>
                    <Text style={{ color: theme.textMuted, fontFamily: 'monospace', fontSize: 11.5, width: 38 }}>
                      {idx + 1}
                    </Text>
                    <Text selectable style={{ color: theme.text, fontFamily: 'monospace', fontSize: 12, lineHeight: 18 }}>
                      {line}
                    </Text>
                  </View>
                ))}
              </View>
            </ScrollView>
          </ScrollView>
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
    paddingHorizontal: 10,
    paddingVertical: 11,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  hBtn: { paddingHorizontal: 6, paddingVertical: 4 },
  title: { fontSize: 15.5, fontWeight: '700' },
  searchBar: { flexDirection: 'row', alignItems: 'center', padding: 10, gap: 8 },
  upBtn: { paddingHorizontal: 10, paddingVertical: 9, borderRadius: 10 },
  searchInput: { flex: 1, borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, fontSize: 14 },
  errorBar: { paddingHorizontal: 12, paddingVertical: 8 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 13,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
});
