import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { DshBridgeClient } from '../core/client.ts';
import { pathBasename } from '../core/sync.ts';
import type {
  AgentPresetInfo,
  ModelSelection,
  ProviderModels,
  WorkspaceView,
} from '../core/types.ts';
import { UI, type AppTheme } from '../theme.ts';
import type { OverlayHandle } from './AnchoredMenu.tsx';
import { DirectoryPickerModal } from './DirectoryPickerModal.tsx';
import { DshIcon } from './DshIcon.tsx';
import { formatEffortLabel } from '../core/reasoningEffort.ts';
import { ModelPickerModal } from './ModelPickerModal.tsx';

interface Props {
  visible: boolean;
  theme: AppTheme;
  client: DshBridgeClient;
  workspaces: WorkspaceView[];
  initialCwd?: string;
  onCreated: (session: {
    sessionId: string;
    cwd?: string;
    agentPreset?: string;
    model?: ModelSelection;
  }) => void;
  onClose: () => void;
}

export function NewSessionSheet({
  visible,
  theme,
  client,
  workspaces,
  initialCwd,
  onCreated,
  onClose,
}: Props) {
  const insets = useSafeAreaInsets();
  const [selectedCwd, setSelectedCwd] = useState(initialCwd || '');
  const [presets, setPresets] = useState<AgentPresetInfo[]>([]);
  const [selectedPresetId, setSelectedPresetId] = useState<string>('');
  const [providers, setProviders] = useState<ProviderModels[]>([]);
  const [defaultModel, setDefaultModel] = useState<ModelSelection | null>(null);
  const [selectedModel, setSelectedModel] = useState<ModelSelection | null>(null);
  const [loadingMeta, setLoadingMeta] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState('');
  const [showDirPicker, setShowDirPicker] = useState(false);
  const modelPickerRef = useRef<OverlayHandle>(null);
  const creationEpoch = useRef(0);

  // Keep latest props in refs so changing workspaces array reference while open
  // does not reset user edits in progress.
  const workspacesRef = useRef(workspaces);
  workspacesRef.current = workspaces;
  const initialCwdRef = useRef(initialCwd);
  initialCwdRef.current = initialCwd;

  useEffect(() => {
    if (!visible) return;
    // Reset stale host/session state immediately on open or host switch.
    setCreating(false);
    setError('');
    setSelectedCwd(initialCwdRef.current || workspacesRef.current[0]?.path || '');
    setPresets([]);
    setSelectedPresetId('');
    setProviders([]);
    setDefaultModel(null);
    setSelectedModel(null);
    setLoadingMeta(true);
    let active = true;
    Promise.allSettled([client.agentPresets(), client.models()]).then(([presetRes, modelRes]) => {
      if (!active) return;
      if (presetRes.status === 'fulfilled') {
        const list = presetRes.value.items || [];
        setPresets(list);
        const def = presetRes.value.defaultId || list.find(p => p.isDefault)?.id || list[0]?.id || '';
        setSelectedPresetId(def);
      } else {
        setPresets([]);
        setSelectedPresetId('');
      }
      if (modelRes.status === 'fulfilled') {
        setProviders(modelRes.value.providers || []);
        setDefaultModel(modelRes.value.defaultSelection || null);
        setSelectedModel(null);
      } else {
        setProviders([]);
        setDefaultModel(null);
        setSelectedModel(null);
      }
      setLoadingMeta(false);
    });
    return () => {
      active = false;
      creationEpoch.current++;
    };
  }, [client, visible]);

  const modelLabel = useMemo(() => {
    const active = selectedModel ?? defaultModel;
    if (!active) return '跟随宿主默认';
    const effort = active.reasoningEffort ? ' · ' + formatEffortLabel(active.reasoningEffort) : '';
    for (const p of providers) {
      const m = p.models.find(item => item.provider === active.provider && item.id === active.model);
      if (m) return (selectedModel ? `${m.name} (${p.displayName})` : `默认 · ${m.name}`) + effort;
    }
    return (selectedModel ? `${active.model} (${active.provider})` : `默认 · ${active.model}`) + effort;
  }, [defaultModel, providers, selectedModel]);

  const handleCreate = async () => {
    if (creating || loadingMeta) return;
    const epoch = ++creationEpoch.current;
    setCreating(true);
    setError('');
    try {
      const created = await client.createSession({
        ...(selectedCwd ? { cwd: selectedCwd } : {}),
        ...(selectedPresetId ? { agentPreset: selectedPresetId } : {}),
      });
      if (creationEpoch.current !== epoch) return;
      let appliedModel: ModelSelection | undefined;
      // Retry selection on the same session. Never duplicate the newly created conversation.
      while (selectedModel && !appliedModel) {
        try {
          await client.selectModel({ sessionId: created.sessionId, ...selectedModel });
          appliedModel = selectedModel;
        } catch (error) {
          if (creationEpoch.current !== epoch) return;
          const reason = error instanceof Error ? error.message : '请检查设备连接';
          const retry = await new Promise<boolean>(resolve => {
            Alert.alert('会话已创建，模型切换失败', selectedModel.model + ' · ' + reason, [
              { text: '先进入会话', onPress: () => resolve(false) },
              { text: '重试切换', onPress: () => resolve(true) },
            ], { cancelable: false });
          });
          if (creationEpoch.current !== epoch) return;
          if (!retry) break;
        }
      }
      if (creationEpoch.current !== epoch) return;
      if (selectedCwd && !workspacesRef.current.some(w => w.path === selectedCwd)) {
        void client.createWorkspace({ path: selectedCwd }).catch(() => {});
      }
      onCreated({
        sessionId: created.sessionId,
        cwd: created.cwd ?? (selectedCwd || undefined),
        agentPreset: created.agentPreset ?? (selectedPresetId || undefined),
        model: appliedModel,
      });
    } catch (err) {
      if (creationEpoch.current === epoch) setError(err instanceof Error ? err.message : '创建会话失败');
    } finally {
      if (creationEpoch.current === epoch) setCreating(false);
    }
  };

  const hasCustomDir = Boolean(selectedCwd) && !workspaces.some(w => w.path === selectedCwd);
  const submitDisabled = creating || loadingMeta;

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={() => {
      if (modelPickerRef.current?.isOpen()) modelPickerRef.current.close();
      else onClose();
    }}>
      <GestureHandlerRootView style={{ flex: 1 }}>
        <View style={[styles.backdrop, { backgroundColor: theme.overlay }]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭新建会话"
            style={StyleSheet.absoluteFill}
            onPress={onClose}
          />
          <View
            accessibilityViewIsModal
            style={[
              styles.sheet,
              { backgroundColor: theme.surface, borderColor: theme.border },
            ]}
          >
            <View style={styles.handleWrap}>
              <View style={[styles.handle, { backgroundColor: theme.border }]} />
            </View>
            <View style={[styles.header, { borderBottomColor: theme.divider }]}>
              <Text style={[styles.title, { color: theme.text }]}>新建会话</Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="取消"
                onPress={onClose}
                style={({ pressed }) => [styles.headerActionBtn, pressed && { opacity: 0.6 }]}
              >
                <Text style={[styles.cancelText, { color: theme.textSecondary }]}>取消</Text>
              </Pressable>
            </View>

            <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
              {/* Workspace / Directory Selection */}
              <View style={styles.sectionHeader}>
                <Text style={[styles.sectionTitle, { color: theme.textMuted }]}>工作区 / 目录</Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="浏览宿主目录"
                  style={({ pressed }) => [styles.browseLink, pressed && { opacity: 0.6 }]}
                  onPress={() => setShowDirPicker(true)}
                >
                  <Text style={[styles.browseLinkText, { color: theme.accent }]}>浏览宿主目录</Text>
                  <DshIcon name="ChevronRight" size={14} color={theme.accent} />
                </Pressable>
              </View>

              <View style={styles.chipGrid}>
                {workspaces.map(ws => {
                  const selected = selectedCwd === ws.path;
                  return (
                    <Pressable
                      key={ws.workspaceId}
                      accessibilityRole="radio"
                      accessibilityLabel={`工作区 ${ws.title}，${ws.path}`}
                      accessibilityState={{ selected }}
                      style={({ pressed }) => [
                        styles.wsCard,
                        {
                          backgroundColor: selected ? theme.accentSoft : theme.bg,
                          borderColor: selected ? theme.accent : theme.border,
                        },
                        pressed && { opacity: 0.72 },
                      ]}
                      onPress={() => setSelectedCwd(ws.path)}
                    >
                      <View style={styles.wsRow}>
                        <DshIcon
                          name={selected ? 'FolderOpen' : 'Folder'}
                          size={18}
                          color={selected ? theme.accent : theme.textSecondary}
                        />
                        <Text
                          style={[
                            styles.wsTitle,
                            { color: selected ? theme.accent : theme.text },
                          ]}
                          numberOfLines={1}
                        >
                          {ws.title}
                        </Text>
                        {selected ? <DshIcon name="Check" size={16} color={theme.accent} /> : null}
                      </View>
                      <Text style={[styles.wsPath, { color: theme.textMuted }]} numberOfLines={1}>
                        {ws.path}
                      </Text>
                    </Pressable>
                  );
                })}

                {hasCustomDir ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`自定义目录 ${pathBasename(selectedCwd)}，点击更改`}
                    style={({ pressed }) => [
                      styles.wsCard,
                      { backgroundColor: theme.accentSoft, borderColor: theme.accent },
                      pressed && { opacity: 0.72 },
                    ]}
                    onPress={() => setShowDirPicker(true)}
                  >
                    <View style={styles.wsRow}>
                      <DshIcon name="FolderOpen" size={18} color={theme.accent} />
                      <Text style={[styles.wsTitle, { color: theme.accent }]} numberOfLines={1}>
                        {pathBasename(selectedCwd)}
                      </Text>
                      <Text style={[styles.changeLabel, { color: theme.accent }]}>更改</Text>
                    </View>
                    <Text style={[styles.wsPath, { color: theme.textMuted }]} numberOfLines={1}>
                      {selectedCwd}
                    </Text>
                  </Pressable>
                ) : null}

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={workspaces.length === 0 ? '从宿主选择工作目录' : '选择其他目录'}
                  style={({ pressed }) => [
                    styles.browseBtn,
                    { backgroundColor: theme.surfaceAlt, borderColor: theme.border },
                    pressed && { opacity: 0.72 },
                  ]}
                  onPress={() => setShowDirPicker(true)}
                >
                  <DshIcon name="Plus" size={16} color={theme.textSecondary} />
                  <Text style={[styles.browseBtnText, { color: theme.textSecondary }]}>
                    {workspaces.length === 0 ? '从宿主选择工作目录' : '选择其他目录'}
                  </Text>
                </Pressable>
              </View>

              {/* Agent Preset Selection */}
              <Text style={[styles.sectionTitle, styles.sectionSpaced, { color: theme.textMuted }]}>
                Agent 预设
              </Text>
              {loadingMeta ? (
                <View style={styles.loadingRow} accessibilityState={{ busy: true }}>
                  <ActivityIndicator size="small" color={theme.accent} />
                  <Text style={[styles.secondaryText, { color: theme.textMuted }]}>
                    正在从宿主读取预设与模型…
                  </Text>
                </View>
              ) : presets.length === 0 ? (
                <View style={[styles.emptyBox, { backgroundColor: theme.bg, borderColor: theme.border }]}>
                  <Text style={[styles.secondaryText, { color: theme.textMuted }]}>
                    将使用宿主默认 Agent 预设（当前宿主未返回预设清单）
                  </Text>
                </View>
              ) : (
                <View style={styles.presetList}>
                  {presets.map(preset => {
                    const selected = selectedPresetId === preset.id;
                    return (
                      <Pressable
                        key={preset.id}
                        accessibilityRole="radio"
                        accessibilityLabel={`${preset.name || preset.id}${preset.isDefault ? '，默认' : ''}${preset.broken ? '，异常' : ''}`}
                        accessibilityState={{ selected }}
                        style={({ pressed }) => [
                          styles.presetCard,
                          {
                            backgroundColor: selected ? theme.accentSoft : theme.bg,
                            borderColor: preset.broken
                              ? theme.warning
                              : selected
                                ? theme.accent
                                : theme.border,
                          },
                          pressed && { opacity: 0.72 },
                        ]}
                        onPress={() => setSelectedPresetId(preset.id)}
                      >
                        <View style={styles.wsRow}>
                          <Text
                            style={[
                              styles.wsTitle,
                              { color: selected ? theme.accent : theme.text },
                            ]}
                            numberOfLines={1}
                          >
                            {preset.name || preset.id}
                          </Text>
                          {preset.isDefault ? (
                            <View style={[styles.tag, { backgroundColor: theme.surfaceAlt }]}>
                              <Text style={[styles.tagText, { color: theme.textMuted }]}>默认</Text>
                            </View>
                          ) : null}
                          {preset.broken ? (
                            <View style={[styles.tag, { backgroundColor: theme.warningSoft }]}>
                              <Text style={[styles.tagText, { color: theme.warning }]}>异常</Text>
                            </View>
                          ) : null}
                          {selected ? <DshIcon name="Check" size={16} color={theme.accent} /> : null}
                        </View>
                        {preset.description ? (
                          <Text style={[styles.presetDesc, { color: theme.textMuted }]} numberOfLines={2}>
                            {preset.description}
                          </Text>
                        ) : null}
                      </Pressable>
                    );
                  })}
                </View>
              )}

              {/* Model Selection */}
              <Text style={[styles.sectionTitle, styles.sectionSpaced, { color: theme.textMuted }]}>
                模型
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`模型，${modelLabel}`}
                accessibilityState={{ disabled: loadingMeta || providers.length === 0 }}
                style={({ pressed }) => [
                  styles.selectorRow,
                  { backgroundColor: theme.bg, borderColor: theme.border },
                  (loadingMeta || providers.length === 0) && { opacity: 0.6 },
                  pressed && !loadingMeta && providers.length > 0 && { opacity: 0.72 },
                ]}
                onPress={() => modelPickerRef.current?.open()}
                disabled={loadingMeta || providers.length === 0}
              >
                <Text style={[styles.selectorValue, { color: theme.text }]} numberOfLines={1}>
                  {loadingMeta ? '读取模型中…' : modelLabel}
                </Text>
                <View style={styles.selectorRight}>
                  <Text style={[styles.secondaryText, { color: theme.textMuted }]}>
                    {providers.length > 0 ? '选择' : '默认'}
                  </Text>
                  {providers.length > 0 ? (
                    <DshIcon name="ChevronRight" size={14} color={theme.textMuted} />
                  ) : null}
                </View>
              </Pressable>

              {error ? (
                <View
                  accessibilityLiveRegion="polite"
                  style={[styles.errorBox, { backgroundColor: theme.dangerSoft }]}
                >
                  <Text style={[styles.secondaryText, { color: theme.danger }]}>{error}</Text>
                </View>
              ) : null}
            </ScrollView>

            <View
              style={[
                styles.footer,
                {
                  borderTopColor: theme.divider,
                  paddingBottom: Math.max(insets.bottom, UI.pagePadding),
                },
              ]}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={loadingMeta ? '正在读取配置' : creating ? '正在创建会话' : '开始新对话'}
                accessibilityState={{ disabled: submitDisabled, busy: creating || loadingMeta }}
                style={({ pressed }) => [
                  styles.primaryBtn,
                  {
                    backgroundColor: theme.accent,
                    opacity: submitDisabled ? 0.5 : pressed ? 0.82 : 1,
                  },
                ]}
                onPress={() => void handleCreate()}
                disabled={submitDisabled}
              >
                {creating ? (
                  <ActivityIndicator color={theme.accentText} />
                ) : (
                  <Text style={[styles.primaryBtnText, { color: theme.accentText }]}>
                    {loadingMeta ? '读取宿主配置中…' : '开始新对话'}
                  </Text>
                )}
              </Pressable>
            </View>
          </View>
        </View>

        <DirectoryPickerModal
          visible={showDirPicker}
          theme={theme}
          client={client}
          initialPath={selectedCwd || undefined}
          onSelect={path => {
            setSelectedCwd(path);
            setShowDirPicker(false);
          }}
          onClose={() => setShowDirPicker(false)}
        />

        <ModelPickerModal
          ref={modelPickerRef}
          theme={theme}
          providers={providers}
          pending={false}
          failure={null}
          selected={selectedModel}
          defaultSelection={defaultModel}
          onSelect={setSelectedModel}
        />
      </GestureHandlerRootView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  sheet: {
    maxHeight: '86%',
    borderTopLeftRadius: UI.radius.sheet,
    borderTopRightRadius: UI.radius.sheet,
    borderTopWidth: 1,
    overflow: 'hidden',
  },
  handleWrap: {
    alignItems: 'center',
    paddingTop: 10,
  },
  handle: {
    width: 38,
    height: 4,
    borderRadius: 2,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingLeft: UI.pagePadding,
    paddingRight: 4,
    minHeight: UI.headerHeight,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: {
    ...UI.typography.pageTitle,
  },
  headerActionBtn: {
    minWidth: UI.hit,
    minHeight: UI.hit,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelText: {
    ...UI.typography.menu,
  },
  body: {
    padding: UI.pagePadding,
    paddingBottom: 24,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  sectionTitle: {
    ...UI.typography.secondary,
    fontWeight: '600',
  },
  sectionSpaced: {
    marginTop: 18,
    marginBottom: 8,
  },
  browseLink: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: UI.hit,
    paddingLeft: 8,
    gap: 2,
  },
  browseLinkText: {
    ...UI.typography.secondary,
    fontWeight: '600',
  },
  chipGrid: {
    gap: 8,
  },
  wsCard: {
    borderWidth: 1,
    borderRadius: UI.radius.control,
    paddingHorizontal: 12,
    paddingVertical: 10,
    minHeight: 56,
    justifyContent: 'center',
  },
  wsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  wsTitle: {
    ...UI.typography.sectionTitle,
    flex: 1,
  },
  wsPath: {
    ...UI.typography.meta,
    marginTop: 2,
  },
  changeLabel: {
    ...UI.typography.meta,
    fontWeight: '600',
  },
  browseBtn: {
    flexDirection: 'row',
    borderWidth: 1,
    borderStyle: 'dashed',
    borderRadius: UI.radius.control,
    minHeight: UI.hit,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  browseBtnText: {
    ...UI.typography.secondary,
    fontWeight: '500',
  },
  loadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 12,
  },
  secondaryText: {
    ...UI.typography.secondary,
  },
  emptyBox: {
    borderWidth: 1,
    borderRadius: UI.radius.control,
    padding: 12,
  },
  presetList: {
    gap: 8,
  },
  presetCard: {
    borderWidth: 1,
    borderRadius: UI.radius.control,
    paddingHorizontal: 12,
    paddingVertical: 10,
    minHeight: 52,
    justifyContent: 'center',
  },
  presetDesc: {
    ...UI.typography.meta,
    marginTop: 3,
  },
  tag: {
    borderRadius: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  tagText: {
    ...UI.typography.meta,
    fontWeight: '600',
  },
  selectorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: UI.radius.control,
    paddingHorizontal: 14,
    minHeight: 52,
    gap: 8,
  },
  selectorValue: {
    ...UI.typography.menu,
    flex: 1,
  },
  selectorRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  errorBox: {
    marginTop: 14,
    borderRadius: UI.radius.control,
    padding: 12,
  },
  footer: {
    paddingHorizontal: UI.pagePadding,
    paddingTop: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  primaryBtn: {
    borderRadius: UI.radius.control,
    minHeight: UI.hit,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtnText: {
    ...UI.typography.primaryButton,
  },
});
