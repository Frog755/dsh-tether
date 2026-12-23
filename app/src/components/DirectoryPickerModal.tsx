import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import type { DshBridgeClient } from '../core/client.ts';
import type { DirectoryEntry, DirectoryRoot } from '../core/types.ts';
import type { AppTheme } from '../theme.ts';

interface Props {
  visible: boolean;
  theme: AppTheme;
  client: DshBridgeClient;
  initialPath?: string;
  onSelect: (path: string) => void;
  onClose: () => void;
}

export function DirectoryPickerModal({ visible, theme, client, initialPath, onSelect, onClose }: Props) {
  const [currentPath, setCurrentPath] = useState(initialPath || '');
  const [parentPath, setParentPath] = useState<string | null>(null);
  const [roots, setRoots] = useState<DirectoryRoot[]>([]);
  const [entries, setEntries] = useState<DirectoryEntry[]>([]);
  const [showHidden, setShowHidden] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');

  const loadDir = useCallback(
    async (targetPath?: string, hidden = showHidden) => {
      setLoading(true);
      setError('');
      try {
        const res = await client.directories({ path: targetPath || undefined, hidden });
        setCurrentPath(res.currentPath);
        setParentPath(res.parentPath);
        setRoots(res.roots || []);
        setEntries(res.entries || []);
      } catch (err) {
        setError(err instanceof Error ? err.message : '无法读取宿主目录');
      } finally {
        setLoading(false);
      }
    },
    [client, showHidden],
  );

  useEffect(() => {
    if (visible) {
      setCreatingFolder(false);
      setNewFolderName('');
      void loadDir(initialPath || undefined, showHidden);
    }
  }, [initialPath, loadDir, showHidden, visible]);

  const handleCreateFolder = async () => {
    const name = newFolderName.trim();
    if (!name || !currentPath) return;
    setError('');
    try {
      const res = await client.createDirectory({ path: currentPath, name });
      setCreatingFolder(false);
      setNewFolderName('');
      await loadDir(res.path, showHidden);
    } catch (err) {
      setError(err instanceof Error ? err.message : '新建文件夹失败');
    }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={[styles.backdrop, { backgroundColor: theme.overlay }]}>
        <View style={[styles.sheet, { backgroundColor: theme.surface, borderColor: theme.border }]}>
          <View style={[styles.header, { borderBottomColor: theme.divider }]}>
            <TouchableOpacity onPress={onClose} style={styles.headerBtn}>
              <Text style={{ color: theme.textMuted, fontSize: 15 }}>取消</Text>
            </TouchableOpacity>
            <Text style={[styles.title, { color: theme.text }]}>浏览宿主目录</Text>
            <TouchableOpacity
              onPress={() => setCreatingFolder(prev => !prev)}
              style={styles.headerBtn}
            >
              <Text style={{ color: theme.accent, fontSize: 14, fontWeight: '600' }}>+ 文件夹</Text>
            </TouchableOpacity>
          </View>

          {roots.length > 0 ? (
            <View style={[styles.rootsBar, { borderBottomColor: theme.divider }]}>
              <FlatList
                horizontal
                showsHorizontalScrollIndicator={false}
                data={roots}
                keyExtractor={(item, idx) => `${item.path}-${idx}`}
                renderItem={({ item }) => {
                  const active = currentPath === item.path;
                  return (
                    <TouchableOpacity
                      style={[
                        styles.rootChip,
                        {
                          backgroundColor: active ? theme.accentSoft : theme.surfaceAlt,
                          borderColor: active ? theme.accent : theme.border,
                        },
                      ]}
                      onPress={() => void loadDir(item.path, showHidden)}
                    >
                      <Text
                        style={{ color: active ? theme.accent : theme.textSecondary, fontSize: 12, fontWeight: '500' }}
                        numberOfLines={1}
                      >
                        {item.kind === 'home' ? '🏠 ' : '📁 '}
                        {item.label}
                      </Text>
                    </TouchableOpacity>
                  );
                }}
              />
            </View>
          ) : null}

          <View style={[styles.pathBar, { backgroundColor: theme.bg, borderBottomColor: theme.divider }]}>
            <TouchableOpacity
              disabled={!parentPath}
              onPress={() => parentPath && void loadDir(parentPath, showHidden)}
              style={[styles.upBtn, { opacity: parentPath ? 1 : 0.35, backgroundColor: theme.surfaceAlt }]}
            >
              <Text style={{ color: theme.text, fontSize: 13 }}>↑ 上级</Text>
            </TouchableOpacity>
            <Text style={[styles.pathText, { color: theme.textSecondary }]} numberOfLines={2}>
              {currentPath || '加载中...'}
            </Text>
            <TouchableOpacity
              onPress={() => setShowHidden(prev => !prev)}
              style={[
                styles.hiddenBtn,
                { backgroundColor: showHidden ? theme.accentSoft : theme.surfaceAlt },
              ]}
            >
              <Text style={{ color: showHidden ? theme.accent : theme.textMuted, fontSize: 11 }}>
                {showHidden ? '隐藏点' : '显示点'}
              </Text>
            </TouchableOpacity>
          </View>

          {creatingFolder ? (
            <View style={[styles.createBar, { borderBottomColor: theme.divider, backgroundColor: theme.surfaceAlt }]}>
              <TextInput
                style={[styles.createInput, { backgroundColor: theme.bg, color: theme.text, borderColor: theme.border }]}
                value={newFolderName}
                onChangeText={setNewFolderName}
                placeholder="输入新文件夹名称"
                placeholderTextColor={theme.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
              />
              <TouchableOpacity
                style={[styles.createConfirm, { backgroundColor: theme.accent }]}
                onPress={() => void handleCreateFolder()}
              >
                <Text style={{ color: theme.accentText, fontSize: 13, fontWeight: '600' }}>创建</Text>
              </TouchableOpacity>
            </View>
          ) : null}

          {error ? (
            <View style={[styles.errorBox, { backgroundColor: theme.dangerSoft }]}>
              <Text style={{ color: theme.danger, fontSize: 12 }}>{error}</Text>
            </View>
          ) : null}

          {loading ? (
            <View style={styles.center}>
              <ActivityIndicator color={theme.accent} />
            </View>
          ) : (
            <FlatList
              data={entries}
              keyExtractor={item => item.path}
              style={styles.list}
              ListEmptyComponent={
                <View style={styles.center}>
                  <Text style={{ color: theme.textMuted, fontSize: 13 }}>当前目录下没有子文件夹</Text>
                </View>
              }
              renderItem={({ item }) => (
                <TouchableOpacity
                  style={[styles.row, { borderBottomColor: theme.divider }]}
                  onPress={() => void loadDir(item.path, showHidden)}
                >
                  <Text style={{ fontSize: 16, marginRight: 10 }}>📁</Text>
                  <Text style={{ color: theme.text, fontSize: 15, flex: 1 }} numberOfLines={1}>
                    {item.name}
                  </Text>
                  <Text style={{ color: theme.textMuted, fontSize: 16 }}>›</Text>
                </TouchableOpacity>
              )}
            />
          )}

          <View style={[styles.footer, { borderTopColor: theme.divider }]}>
            <TouchableOpacity
              disabled={!currentPath}
              style={[styles.selectBtn, { backgroundColor: theme.accent, opacity: currentPath ? 1 : 0.5 }]}
              onPress={() => {
                if (currentPath) onSelect(currentPath);
              }}
            >
              <Text style={{ color: theme.accentText, fontSize: 15, fontWeight: '700' }}>
                选择此目录
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'flex-end' },
  sheet: {
    height: '82%',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderTopWidth: 1,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerBtn: { minWidth: 62 },
  title: { fontSize: 16, fontWeight: '700' },
  rootsBar: { paddingHorizontal: 12, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  rootChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 16,
    borderWidth: 1,
    marginRight: 8,
    maxWidth: 180,
  },
  pathBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  upBtn: { paddingHorizontal: 9, paddingVertical: 5, borderRadius: 8 },
  pathText: { flex: 1, fontSize: 12, fontFamily: 'monospace' },
  hiddenBtn: { paddingHorizontal: 8, paddingVertical: 5, borderRadius: 8 },
  createBar: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 10,
    gap: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  createInput: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
    fontSize: 14,
  },
  createConfirm: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 8 },
  errorBox: { paddingHorizontal: 12, paddingVertical: 8 },
  list: { flex: 1 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 13,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  center: { padding: 36, alignItems: 'center', justifyContent: 'center' },
  footer: { padding: 14, borderTopWidth: StyleSheet.hairlineWidth },
  selectBtn: { borderRadius: 12, paddingVertical: 13, alignItems: 'center' },
});
