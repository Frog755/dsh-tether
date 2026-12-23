import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import type { DshBridgeClient } from '../core/client.ts';
import { pathBasename } from '../core/sync.ts';
import type {
  AgentPresetInfo,
  ModelSelection,
  ProviderModels,
  WorkspaceView,
} from '../core/types.ts';
import type { AppTheme } from '../theme.ts';
import { DirectoryPickerModal } from './DirectoryPickerModal.tsx';
import type { OverlayHandle } from './AnchoredMenu.tsx';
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

  useEffect(() => {
    if (!visible) return;
    setError('');
    setSelectedCwd(initialCwd || workspaces[0]?.path || '');
    setLoadingMeta(true);
    let active = true;
    Promise.allSettled([client.agentPresets(), client.models()]).then(([presetRes, modelRes]) => {
      if (!active) return;
      if (presetRes.status === 'fulfilled') {
        const list = presetRes.value.items || [];
        setPresets(list);
        const def = presetRes.value.defaultId || list.find(p => p.isDefault)?.id || list[0]?.id || '';
        setSelectedPresetId(prev => (list.some(p => p.id === prev) ? prev : def));
      } else {
        setPresets([]);
      }
      if (modelRes.status === 'fulfilled') {
        setProviders(modelRes.value.providers || []);
        setDefaultModel(modelRes.value.defaultSelection || null);
        setSelectedModel(null);
      } else {
        setProviders([]);
        setDefaultModel(null);
      }
      setLoadingMeta(false);
    });
    return () => {
      active = false;
    };
  }, [client, initialCwd, visible, workspaces]);

  const modelLabel = useMemo(() => {
    const active = selectedModel ?? defaultModel;
    if (!active) return '跟随宿主默认';
    for (const p of providers) {
      const m = p.models.find(item => item.provider === active.provider && item.id === active.model);
      if (m) return selectedModel ? `${m.name} (${p.displayName})` : `默认 · ${m.name}`;
    }
    return selectedModel ? `${active.model} (${active.provider})` : `默认 · ${active.model}`;
  }, [defaultModel, providers, selectedModel]);

  const handleCreate = async () => {
    setCreating(true);
    setError('');
    try {
      const created = await client.createSession({
        ...(selectedCwd ? { cwd: selectedCwd } : {}),
        ...(selectedPresetId ? { agentPreset: selectedPresetId } : {}),
      });
      if (selectedModel) {
        try {
          await client.selectModel({ sessionId: created.sessionId, ...selectedModel });
        } catch {
          // Non-fatal: session was already created and can switch model in chat.
        }
      }
      // If user picked a new directory not yet registered as a workspace, register it quietly.
      if (selectedCwd && !workspaces.some(w => w.path === selectedCwd)) {
        void client.createWorkspace({ path: selectedCwd }).catch(() => {});
      }
      onCreated({
        sessionId: created.sessionId,
        cwd: created.cwd ?? (selectedCwd || undefined),
        agentPreset: created.agentPreset ?? (selectedPresetId || undefined),
        model: selectedModel ?? undefined,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : '创建会话失败');
    } finally {
      setCreating(false);
    }
  };

  const hasCustomDir = Boolean(selectedCwd) && !workspaces.some(w => w.path === selectedCwd);

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <View style={[styles.backdrop, { backgroundColor: theme.overlay }]}>
        <View style={[styles.sheet, { backgroundColor: theme.surface, borderColor: theme.border }]}>
          <View style={styles.handleWrap}>
            <View style={[styles.handle, { backgroundColor: theme.border }]} />
          </View>
          <View style={[styles.header, { borderBottomColor: theme.divider }]}>
            <Text style={[styles.title, { color: theme.text }]}>新建会话</Text>
            <TouchableOpacity onPress={onClose} hitSlop={{ top: 8, bottom: 8, left: 10, right: 10 }}>
              <Text style={{ color: theme.textMuted, fontSize: 15 }}>取消</Text>
            </TouchableOpacity>
          </View>

          <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
            {/* Workspace / Directory Selection */}
            <View style={styles.sectionHeader}>
              <Text style={[styles.sectionTitle, { color: theme.textMuted }]}>工作区 / 目录</Text>
              <TouchableOpacity onPress={() => setShowDirPicker(true)}>
                <Text style={{ color: theme.accent, fontSize: 13, fontWeight: '600' }}>浏览宿主目录 ›</Text>
              </TouchableOpacity>
            </View>

            <View style={styles.chipGrid}>
              {workspaces.map(ws => {
                const selected = selectedCwd === ws.path;
                return (
                  <TouchableOpacity
                    key={ws.workspaceId}
                    style={[
                      styles.wsCard,
                      {
                        backgroundColor: selected ? theme.accentSoft : theme.bg,
                        borderColor: selected ? theme.accent : theme.border,
                      },
                    ]}
                    onPress={() => setSelectedCwd(ws.path)}
                  >
                    <View style={styles.wsRow}>
                      <Text style={{ fontSize: 14 }}>{selected ? '📂' : '📁'}</Text>
                      <Text
                        style={{
                          color: selected ? theme.accent : theme.text,
                          fontSize: 14,
                          fontWeight: selected ? '700' : '600',
                          flex: 1,
                        }}
                        numberOfLines={1}
                      >
                        {ws.title}
                      </Text>
                      {selected ? (
                        <Text style={{ color: theme.accent, fontSize: 14, fontWeight: '700' }}>✓</Text>
                      ) : null}
                    </View>
                    <Text style={{ color: theme.textMuted, fontSize: 11, marginTop: 2 }} numberOfLines={1}>
                      {ws.path}
                    </Text>
                  </TouchableOpacity>
                );
              })}

              {hasCustomDir ? (
                <TouchableOpacity
                  style={[styles.wsCard, { backgroundColor: theme.accentSoft, borderColor: theme.accent }]}
                  onPress={() => setShowDirPicker(true)}
                >
                  <View style={styles.wsRow}>
                    <Text style={{ fontSize: 14 }}>📂</Text>
                    <Text style={{ color: theme.accent, fontSize: 14, fontWeight: '700', flex: 1 }} numberOfLines={1}>
                      {pathBasename(selectedCwd)}
                    </Text>
                    <Text style={{ color: theme.accent, fontSize: 12 }}>更改</Text>
                  </View>
                  <Text style={{ color: theme.textMuted, fontSize: 11, marginTop: 2 }} numberOfLines={1}>
                    {selectedCwd}
                  </Text>
                </TouchableOpacity>
              ) : null}

              <TouchableOpacity
                style={[
                  styles.browseBtn,
                  { backgroundColor: theme.surfaceAlt, borderColor: theme.border },
                ]}
                onPress={() => setShowDirPicker(true)}
              >
                <Text style={{ color: theme.textSecondary, fontSize: 13, fontWeight: '500' }}>
                  {workspaces.length === 0 ? '＋ 从宿主选择工作目录' : '＋ 选择其他目录'}
                </Text>
              </TouchableOpacity>
            </View>

            {/* Agent Preset Selection */}
            <Text style={[styles.sectionTitle, { color: theme.textMuted, marginTop: 18, marginBottom: 8 }]}>
              Agent 预设
            </Text>
            {loadingMeta ? (
              <View style={styles.loadingRow}>
                <ActivityIndicator size="small" color={theme.accent} />
                <Text style={{ color: theme.textMuted, fontSize: 13 }}>正在从宿主读取预设与模型...</Text>
              </View>
            ) : presets.length === 0 ? (
              <View style={[styles.emptyBox, { backgroundColor: theme.bg, borderColor: theme.border }]}>
                <Text style={{ color: theme.textMuted, fontSize: 13 }}>
                  将使用宿主默认 Agent 预设（当前宿主未返回预设清单）
                </Text>
              </View>
            ) : (
              <View style={styles.presetList}>
                {presets.map(preset => {
                  const selected = selectedPresetId === preset.id;
                  return (
                    <TouchableOpacity
                      key={preset.id}
                      style={[
                        styles.presetCard,
                        {
                          backgroundColor: selected ? theme.accentSoft : theme.bg,
                          borderColor: preset.broken
                            ? theme.warning
                            : selected
                              ? theme.accent
                              : theme.border,
                        },
                      ]}
                      onPress={() => setSelectedPresetId(preset.id)}
                    >
                      <View style={styles.wsRow}>
                        <Text
                          style={{
                            color: selected ? theme.accent : theme.text,
                            fontSize: 14,
                            fontWeight: '600',
                            flex: 1,
                          }}
                          numberOfLines={1}
                        >
                          {preset.name || preset.id}
                        </Text>
                        {preset.isDefault ? (
                          <View style={[styles.tag, { backgroundColor: theme.surfaceAlt }]}>
                            <Text style={{ color: theme.textMuted, fontSize: 10, fontWeight: '600' }}>默认</Text>
                          </View>
                        ) : null}
                        {preset.broken ? (
                          <View style={[styles.tag, { backgroundColor: theme.warningSoft }]}>
                            <Text style={{ color: theme.warning, fontSize: 10, fontWeight: '600' }}>异常</Text>
                          </View>
                        ) : null}
                        {selected ? (
                          <Text style={{ color: theme.accent, fontSize: 14, fontWeight: '700' }}>✓</Text>
                        ) : null}
                      </View>
                      {preset.description ? (
                        <Text style={{ color: theme.textMuted, fontSize: 12, marginTop: 3 }} numberOfLines={2}>
                          {preset.description}
                        </Text>
                      ) : null}
                    </TouchableOpacity>
                  );
                })}
              </View>
            )}

            {/* Model Selection */}
            <Text style={[styles.sectionTitle, { color: theme.textMuted, marginTop: 18, marginBottom: 8 }]}>
              模型
            </Text>
            <TouchableOpacity
              style={[styles.selectorRow, { backgroundColor: theme.bg, borderColor: theme.border }]}
              onPress={() => modelPickerRef.current?.open()}
              disabled={providers.length === 0}
            >
              <Text style={{ color: theme.text, fontSize: 14, flex: 1 }} numberOfLines={1}>
                {modelLabel}
              </Text>
              <Text style={{ color: theme.textMuted, fontSize: 15 }}>
                {providers.length > 0 ? '选择 ›' : '默认'}
              </Text>
            </TouchableOpacity>

            {error ? (
              <View style={[styles.errorBox, { backgroundColor: theme.dangerSoft }]}>
                <Text style={{ color: theme.danger, fontSize: 13 }}>{error}</Text>
              </View>
            ) : null}
          </ScrollView>

          <View style={[styles.footer, { borderTopColor: theme.divider }]}>
            <TouchableOpacity
              style={[styles.primaryBtn, { backgroundColor: theme.accent, opacity: creating ? 0.65 : 1 }]}
              onPress={() => void handleCreate()}
              disabled={creating}
            >
              {creating ? (
                <ActivityIndicator color={theme.accentText} />
              ) : (
                <Text style={{ color: theme.accentText, fontSize: 15, fontWeight: '700' }}>
                  开始新对话
                </Text>
              )}
            </TouchableOpacity>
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
        selected={selectedModel}
        defaultSelection={defaultModel}
        onSelect={model => {
          setSelectedModel(model);
          modelPickerRef.current?.close();
        }}
      />
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'flex-end' },
  sheet: {
    maxHeight: '86%',
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderTopWidth: 1,
    overflow: 'hidden',
  },
  handleWrap: { alignItems: 'center', paddingTop: 10 },
  handle: { width: 38, height: 4, borderRadius: 2 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: { fontSize: 17, fontWeight: '700' },
  body: { padding: 18, paddingBottom: 24 },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  sectionTitle: { fontSize: 12, fontWeight: '600', letterSpacing: 0.4 },
  chipGrid: { gap: 8 },
  wsCard: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10 },
  wsRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  browseBtn: {
    borderWidth: 1,
    borderStyle: 'dashed',
    borderRadius: 12,
    paddingVertical: 11,
    alignItems: 'center',
  },
  loadingRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 10 },
  emptyBox: { borderWidth: 1, borderRadius: 12, padding: 12 },
  presetList: { gap: 8 },
  presetCard: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10 },
  tag: { borderRadius: 6, paddingHorizontal: 6, paddingVertical: 2 },
  selectorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 8,
  },
  errorBox: { marginTop: 14, borderRadius: 10, padding: 10 },
  footer: { padding: 16, borderTopWidth: StyleSheet.hairlineWidth },
  primaryBtn: { borderRadius: 12, paddingVertical: 14, alignItems: 'center' },
});
