import React, { useCallback, useEffect, useRef, useState } from 'react';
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
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { DshBridgeClient } from '../core/client.ts';
import type { DirectoryEntry, DirectoryRoot } from '../core/types.ts';
import type { AppTheme } from '../theme.ts';
import { DshIcon } from './DshIcon.tsx';
import { EyeToggleIcon } from './FileTypeIcon.tsx';

interface Props {
  visible: boolean;
  theme: AppTheme;
  client: DshBridgeClient;
  initialPath?: string;
  onSelect: (path: string) => void;
  onClose: () => void;
}

export function DirectoryPickerModal({
  visible,
  theme,
  client,
  initialPath,
  onSelect,
  onClose,
}: Props) {
  const insets = useSafeAreaInsets();
  const [currentPath, setCurrentPath] = useState(initialPath || '');
  const [parentPath, setParentPath] = useState<string | null>(null);
  const [roots, setRoots] = useState<DirectoryRoot[]>([]);
  const [entries, setEntries] = useState<DirectoryEntry[]>([]);
  const [showHidden, setShowHidden] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');

  const showHiddenRef = useRef(showHidden);
  const currentPathRef = useRef(currentPath);
  const loadSeqRef = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);
  const creatingRef = useRef(false);

  useEffect(() => {
    showHiddenRef.current = showHidden;
  }, [showHidden]);

  useEffect(() => {
    currentPathRef.current = currentPath;
  }, [currentPath]);

  const abortLoad = useCallback(() => {
    loadSeqRef.current += 1;
    if (loadAbortRef.current) {
      loadAbortRef.current.abort();
      loadAbortRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      abortLoad();
    };
  }, [abortLoad]);

  const loadDir = useCallback(
    async (targetPath?: string, hidden = showHiddenRef.current) => {
      if (loadAbortRef.current) {
        loadAbortRef.current.abort();
      }
      const controller = new AbortController();
      loadAbortRef.current = controller;
      const seq = ++loadSeqRef.current;

      setLoading(true);
      setError('');
      try {
        const res = await client.directories(
          { path: targetPath || undefined, hidden },
          controller.signal,
        );
        if (seq !== loadSeqRef.current || controller.signal.aborted) return;
        setCurrentPath(res.currentPath);
        setParentPath(res.parentPath);
        setRoots(res.roots || []);
        setEntries(res.entries || []);
      } catch (err) {
        if (seq !== loadSeqRef.current || controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : '无法读取宿主目录');
      } finally {
        if (seq === loadSeqRef.current) {
          loadAbortRef.current = null;
          setLoading(false);
        }
      }
    },
    [client],
  );

  // Only initialize to initialPath when opening or when initialPath/client changes while open.
  // Toggling showHidden refreshes currentPath directly instead of resetting back to initialPath.
  useEffect(() => {
    if (visible) {
      setCreatingFolder(false);
      setCreating(false);
      creatingRef.current = false;
      setNewFolderName('');
      void loadDir(initialPath || undefined, showHiddenRef.current);
    } else {
      abortLoad();
    }
  }, [abortLoad, initialPath, loadDir, visible]);

  const handleToggleHidden = useCallback(() => {
    const next = !showHiddenRef.current;
    showHiddenRef.current = next;
    setShowHidden(next);
    void loadDir(currentPathRef.current || initialPath || undefined, next);
  }, [initialPath, loadDir]);

  const handleCreateFolder = async () => {
    const name = newFolderName.trim();
    if (!name || !currentPath || creatingRef.current) return;
    creatingRef.current = true;
    setCreating(true);
    setError('');
    try {
      const res = await client.createDirectory({ path: currentPath, name });
      setCreatingFolder(false);
      setNewFolderName('');
      await loadDir(res.path, showHiddenRef.current);
    } catch (err) {
      setError(err instanceof Error ? err.message : '新建文件夹失败');
    } finally {
      creatingRef.current = false;
      setCreating(false);
    }
  };

  const canSelect = Boolean(currentPath) && !loading && !error && !creating;
  const canCreate = Boolean(newFolderName.trim()) && Boolean(currentPath) && !creating && !loading;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={[styles.backdrop, { backgroundColor: theme.overlay }]}>
        <View style={[styles.sheet, { backgroundColor: theme.surface, borderColor: theme.border }]}>
          <View style={[styles.header, { borderBottomColor: theme.divider }]}>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="取消选择目录"
              onPress={onClose}
              style={styles.headerBtn}
              activeOpacity={0.7}
            >
              <Text style={{ color: theme.textMuted, fontSize: 15, fontWeight: '500' }}>取消</Text>
            </TouchableOpacity>
            <Text style={[styles.title, { color: theme.text }]}>浏览宿主目录</Text>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={creatingFolder ? '收起新建文件夹' : '新建文件夹'}
              accessibilityState={{ expanded: creatingFolder, disabled: loading || creating }}
              disabled={loading || creating}
              onPress={() => setCreatingFolder(prev => !prev)}
              style={[styles.headerBtn, styles.headerBtnRight, (loading || creating) && { opacity: 0.45 }]}
              activeOpacity={0.7}
            >
              <DshIcon name="FolderPlus" size={17} color={theme.accent} />
              <Text style={{ color: theme.accent, fontSize: 14, fontWeight: '600' }}>新建</Text>
            </TouchableOpacity>
          </View>

          {roots.length > 0 ? (
            <View style={[styles.rootsBar, { borderBottomColor: theme.divider }]}>
              <FlatList
                keyboardShouldPersistTaps="handled"
                horizontal
                showsHorizontalScrollIndicator={false}
                data={roots}
                keyExtractor={(item, idx) => `${item.path}-${idx}`}
                renderItem={({ item }) => {
                  const active = currentPath === item.path;
                  return (
                    <TouchableOpacity
                      accessibilityRole="button"
                      accessibilityLabel={`快速跳转到 ${item.label}`}
                      accessibilityState={{ selected: active, disabled: loading }}
                      disabled={loading}
                      style={[
                        styles.rootChip,
                        {
                          backgroundColor: active ? theme.accentSoft : theme.surfaceAlt,
                          borderColor: active ? theme.accent : theme.border,
                        },
                      ]}
                      onPress={() => void loadDir(item.path, showHiddenRef.current)}
                      activeOpacity={0.7}
                    >
                      <DshIcon
                        name={item.kind === 'home' ? 'FolderOpen' : 'Folder'}
                        size={14}
                        color={active ? theme.accent : theme.textSecondary}
                      />
                      <Text
                        style={{
                          color: active ? theme.accent : theme.textSecondary,
                          fontSize: 13,
                          fontWeight: active ? '600' : '500',
                        }}
                        numberOfLines={1}
                      >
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
              accessibilityRole="button"
              accessibilityLabel="返回上级目录"
              accessibilityState={{ disabled: !parentPath || loading }}
              disabled={!parentPath || loading}
              onPress={() => parentPath && void loadDir(parentPath, showHiddenRef.current)}
              style={[
                styles.upBtn,
                { opacity: parentPath && !loading ? 1 : 0.35, backgroundColor: theme.surfaceAlt },
              ]}
              activeOpacity={0.7}
            >
              <DshIcon name="ArrowUp" size={15} color={theme.text} />
              <Text style={{ color: theme.text, fontSize: 13, fontWeight: '500' }}>上级</Text>
            </TouchableOpacity>
            <Text style={[styles.pathText, { color: theme.textSecondary }]} numberOfLines={2}>
              {currentPath || '加载中...'}
            </Text>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={showHidden ? '隐藏点文件' : '显示隐藏文件夹'}
              accessibilityState={{ selected: showHidden, disabled: loading }}
              disabled={loading}
              onPress={handleToggleHidden}
              style={[
                styles.hiddenBtn,
                { backgroundColor: showHidden ? theme.accentSoft : theme.surfaceAlt },
              ]}
              activeOpacity={0.7}
            >
              <EyeToggleIcon
                visible={showHidden}
                size={16}
                color={showHidden ? theme.accent : theme.textMuted}
              />
            </TouchableOpacity>
          </View>

          {creatingFolder ? (
            <View style={[styles.createBar, { borderBottomColor: theme.divider, backgroundColor: theme.surfaceAlt }]}>
              <TextInput
                accessibilityLabel="新文件夹名称"
                style={[styles.createInput, { backgroundColor: theme.bg, color: theme.text, borderColor: theme.border }]}
                value={newFolderName}
                onChangeText={setNewFolderName}
                placeholder="输入新文件夹名称"
                placeholderTextColor={theme.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
                editable={!creating}
                returnKeyType="done"
                onSubmitEditing={() => void handleCreateFolder()}
              />
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel="确认创建文件夹"
                accessibilityState={{ disabled: !canCreate, busy: creating }}
                disabled={!canCreate}
                style={[
                  styles.createConfirm,
                  { backgroundColor: theme.accent, opacity: canCreate ? 1 : 0.45 },
                ]}
                onPress={() => void handleCreateFolder()}
                activeOpacity={0.8}
              >
                {creating ? (
                  <ActivityIndicator size="small" color={theme.accentText} />
                ) : (
                  <Text style={{ color: theme.accentText, fontSize: 14, fontWeight: '600' }}>创建</Text>
                )}
              </TouchableOpacity>
            </View>
          ) : null}

          {error ? (
            <View style={[styles.errorBox, { backgroundColor: theme.dangerSoft }]}>
              <Text style={{ color: theme.danger, fontSize: 13, flex: 1 }}>{error}</Text>
              <TouchableOpacity
                accessibilityRole="button"
                accessibilityLabel="重试加载目录"
                onPress={() => void loadDir(currentPath || initialPath || undefined, showHiddenRef.current)}
                style={styles.errorRetryBtn}
              >
                <Text style={{ color: theme.danger, fontSize: 13, fontWeight: '700' }}>重试</Text>
              </TouchableOpacity>
            </View>
          ) : null}

          {loading ? (
            <View style={styles.center} accessibilityRole="progressbar" accessibilityLabel="正在读取宿主目录">
              <ActivityIndicator color={theme.accent} />
              <Text style={{ color: theme.textMuted, fontSize: 13, marginTop: 10 }}>正在读取目录...</Text>
            </View>
          ) : (
            <FlatList
              keyboardDismissMode="on-drag"
              keyboardShouldPersistTaps="handled"
              data={entries}
              keyExtractor={item => item.path}
              style={styles.list}
              ListEmptyComponent={
                <View style={styles.center}>
                  <DshIcon name="FolderOpen" size={26} color={theme.textMuted} />
                  <Text style={{ color: theme.textMuted, fontSize: 13, marginTop: 8 }}>
                    当前目录下没有子文件夹
                  </Text>
                </View>
              }
              renderItem={({ item }) => (
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel={`打开文件夹 ${item.name}`}
                  style={[styles.row, { borderBottomColor: theme.divider }]}
                  onPress={() => void loadDir(item.path, showHiddenRef.current)}
                  activeOpacity={0.68}
                >
                  <DshIcon name="Folder" size={18} color={theme.accent} />
                  <Text style={{ color: theme.text, fontSize: 15, flex: 1, marginLeft: 12 }} numberOfLines={1}>
                    {item.name}
                  </Text>
                  <DshIcon name="ChevronRight" size={16} color={theme.textMuted} />
                </TouchableOpacity>
              )}
            />
          )}

          <View
            style={[
              styles.footer,
              { borderTopColor: theme.divider, paddingBottom: Math.max(insets.bottom, 14) },
            ]}
          >
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel="选择当前目录"
              accessibilityState={{ disabled: !canSelect, busy: loading || creating }}
              disabled={!canSelect}
              style={[styles.selectBtn, { backgroundColor: theme.accent, opacity: canSelect ? 1 : 0.45 }]}
              onPress={() => {
                if (canSelect && currentPath) onSelect(currentPath);
              }}
              activeOpacity={0.8}
            >
              <Text style={{ color: theme.accentText, fontSize: 15, fontWeight: '700' }}>
                {loading ? '目录加载中...' : '选择此目录'}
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
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderTopWidth: 1,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    minHeight: 56,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerBtn: {
    minWidth: 68,
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    gap: 5,
  },
  headerBtnRight: {
    justifyContent: 'flex-end',
  },
  title: { fontSize: 17, fontWeight: '700' },
  rootsBar: { paddingHorizontal: 12, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  rootChip: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 48,
    paddingHorizontal: 12,
    borderRadius: 16,
    borderWidth: 1,
    marginRight: 8,
    maxWidth: 200,
    gap: 6,
  },
  pathBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  upBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 48,
    paddingHorizontal: 12,
    borderRadius: 10,
    gap: 4,
  },
  pathText: { flex: 1, fontSize: 12, lineHeight: 17, fontFamily: 'monospace' },
  hiddenBtn: {
    minWidth: 48,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
  },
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
    borderRadius: 10,
    paddingHorizontal: 12,
    minHeight: 48,
    fontSize: 15,
  },
  createConfirm: {
    minWidth: 64,
    minHeight: 48,
    paddingHorizontal: 16,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 10,
  },
  errorRetryBtn: {
    minHeight: 48,
    paddingHorizontal: 10,
    justifyContent: 'center',
  },
  list: { flex: 1 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    minHeight: 56,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  center: { padding: 36, alignItems: 'center', justifyContent: 'center', flex: 1 },
  footer: { paddingHorizontal: 16, paddingTop: 12, borderTopWidth: StyleSheet.hairlineWidth },
  selectBtn: {
    borderRadius: 12,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
