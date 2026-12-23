import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import type { DshBridgeClient } from '../core/client.ts';
import {
  backfillFromCut,
  buildDisplayMessages,
  createSessionSyncState,
  filterSlashCommands,
  ingestFollowFrame,
} from '../core/sync.ts';
import { NotificationDeduplicator } from '../core/notifications.ts';
import type {
  ChatDisplayMessage,
  CommandEntry,
  HostProfile,
  NotificationSettings,
  PendingInteraction,
  QuestionAnswerEntry,
  SessionSummary,
} from '../core/types.ts';
import type { AppTheme } from '../theme.ts';
import { generateUuid } from '../services/secureStore.ts';
import { presentLocalNotification } from '../services/notifications.ts';

interface Props {
  theme: AppTheme;
  profile: HostProfile;
  session: SessionSummary;
  client: DshBridgeClient;
  notificationSettings: NotificationSettings;
  onBack: () => void;
  onOpenTerminal: () => void;
}

export function ChatScreen({
  theme,
  profile,
  session,
  client,
  notificationSettings,
  onBack,
  onOpenTerminal,
}: Props) {
  const [messages, setMessages] = useState<ChatDisplayMessage[]>([]);
  const [commands, setCommands] = useState<CommandEntry[]>([]);
  const [interactions, setInteractions] = useState<PendingInteraction[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [statusText, setStatusText] = useState('连接中...');
  const [error, setError] = useState('');
  const [expandedThinking, setExpandedThinking] = useState<Record<string, boolean>>({});
  const [customAnswers, setCustomAnswers] = useState<Record<string, string>>({});

  const syncRef = useRef(createSessionSyncState(profile.instanceId, session.sessionId));
  const dedupRef = useRef(new NotificationDeduplicator(5_000));
  const listRef = useRef<FlatList<ChatDisplayMessage>>(null);

  const flushUi = useCallback(() => {
    setMessages(buildDisplayMessages(syncRef.current));
  }, []);

  useEffect(() => {
    syncRef.current = createSessionSyncState(profile.instanceId, session.sessionId);
    let cancelled = false;
    let attempt = 0;
    let activeAbort: AbortController | null = null;

    const loadCommands = async () => {
      try {
        const res = await client.commands(session.sessionId);
        if (!cancelled) setCommands(res.items || []);
      } catch {
        // Commands catalog is helpful but non-fatal on initial open.
      }
    };
    void loadCommands();

    const pollInteractions = async () => {
      try {
        const res = await client.interactions(session.sessionId);
        if (!cancelled) setInteractions(res.items || []);
      } catch {
        // Keep current cards until next successful poll.
      }
    };
    const pollTimer = setInterval(() => void pollInteractions(), 2000);
    void pollInteractions();

    const runFollow = async () => {
      while (!cancelled) {
        activeAbort = new AbortController();
        setStatusText(attempt === 0 ? '连接中...' : `重连中 (#${attempt})...`);
        try {
          await client.followSession(
            { sessionId: session.sessionId, maxMessages: 50, signal: activeAbort.signal },
            frame => {
              const info = ingestFollowFrame(syncRef.current, frame);
              if (info.needsBackfill) {
                void backfillFromCut(
                  syncRef.current,
                  params => client.messages({ sessionId: session.sessionId, ...params }),
                  { throughSeq: info.throughSeq, afterSeq: info.afterSeq },
                )
                  .then(() => {
                    if (!cancelled) flushUi();
                  })
                  .catch(() => {});
              } else {
                flushUi();
                if (frame.type === 'event' && frame.event) {
                  const note = dedupRef.current.evaluate(
                    profile.instanceId,
                    session.sessionId,
                    { type: 'event', event: frame.event },
                    notificationSettings,
                  );
                  if (note) void presentLocalNotification(note).catch(() => {});
                }
              }
              setStatusText('已同步');
            },
          );
          attempt = 0;
        } catch {
          if (cancelled) break;
          attempt++;
          setStatusText('已断开，等待重连...');
          const delayMs = Math.min(15_000, 1000 * 2 ** Math.min(attempt, 4));
          await new Promise(resolve => setTimeout(resolve, delayMs));
        }
      }
    };
    void runFollow();

    return () => {
      cancelled = true;
      clearInterval(pollTimer);
      activeAbort?.abort();
    };
  }, [client, flushUi, notificationSettings, profile.instanceId, session.sessionId]);

  const slashSuggestions = useMemo(() => filterSlashCommands(commands, input), [commands, input]);

  const handleSend = async (overrideMode?: 'queue' | 'steer') => {
    const text = input.trim();
    if (!text || sending) return;
    setSending(true);
    setError('');
    try {
      const res = await client.sendMessage({
        sessionId: session.sessionId,
        text,
        mode: overrideMode ?? 'queue',
        requestId: generateUuid(),
        clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
      setInput('');
      if (res.kind === 'command') {
        setStatusText(`命令已执行 (${res.commandId || 'ok'})`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '发送失败');
    } finally {
      setSending(false);
    }
  };

  const handleStop = async () => {
    try {
      await client.stopSession(session.sessionId);
      setStatusText('已请求停止');
    } catch (err) {
      setError(err instanceof Error ? err.message : '停止失败');
    }
  };

  const handleApproval = async (interactionId: string, outcome: 'allowed-once' | 'rejected') => {
    try {
      await client.respondApproval({ sessionId: session.sessionId, interactionId, outcome });
      setInteractions(prev => prev.filter(item => item.interactionId !== interactionId));
    } catch (err) {
      setError(err instanceof Error ? err.message : '审批回复失败');
    }
  };

  const handleQuestionReply = async (interaction: PendingInteraction, selectedById: Record<string, string[]>) => {
    if (!interaction.questions?.length) return;
    const answers: QuestionAnswerEntry[] = interaction.questions.map(q => ({
      id: q.id,
      selected: selectedById[q.id] ?? [],
      ...(customAnswers[`${interaction.interactionId}:${q.id}`]?.trim()
        ? { custom: customAnswers[`${interaction.interactionId}:${q.id}`].trim() }
        : {}),
    }));
    try {
      await client.respondQuestion({
        sessionId: session.sessionId,
        interactionId: interaction.interactionId,
        answers,
      });
      setInteractions(prev => prev.filter(item => item.interactionId !== interaction.interactionId));
    } catch (err) {
      setError(err instanceof Error ? err.message : '回答提交失败');
    }
  };

  return (
    <KeyboardAvoidingView
      style={[styles.container, { backgroundColor: theme.bg }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <View style={[styles.header, { backgroundColor: theme.surface, borderBottomColor: theme.border }]}>
        <TouchableOpacity style={styles.headerBtn} onPress={onBack}>
          <Text style={{ color: theme.accent, fontSize: 15 }}>‹ 返回</Text>
        </TouchableOpacity>
        <View style={{ flex: 1 }}>
          <Text style={[styles.headerTitle, { color: theme.text }]} numberOfLines={1}>
            {session.title || session.sessionId}
          </Text>
          <Text style={{ color: theme.textMuted, fontSize: 11 }}>{statusText}</Text>
        </View>
        <TouchableOpacity style={styles.headerBtn} onPress={onOpenTerminal}>
          <Text style={{ color: theme.accent, fontSize: 14, fontWeight: '600' }}>终端</Text>
        </TouchableOpacity>
      </View>

      {error ? (
        <View style={[styles.errorBar, { backgroundColor: theme.danger + '22' }]}>
          <Text style={{ color: theme.danger, fontSize: 12 }}>{error}</Text>
        </View>
      ) : null}

      <FlatList
        ref={listRef}
        data={messages}
        keyExtractor={item => item.id}
        contentContainerStyle={{ padding: 12, paddingBottom: 18 }}
        onContentSizeChange={() => listRef.current?.scrollToEnd({ animated: false })}
        ListEmptyComponent={
          <Text style={{ color: theme.textMuted, textAlign: 'center', marginTop: 40 }}>
            暂无消息。输入内容发送，或输入 `/` 调用 DSH 斜杠命令。
          </Text>
        }
        renderItem={({ item }) => {
          if (item.role === 'user') {
            return (
              <View style={[styles.userBubble, { backgroundColor: theme.userBubble }]}>
                <Text style={{ color: theme.userText, fontSize: 15, lineHeight: 21 }}>{item.text}</Text>
              </View>
            );
          }
          if (item.role === 'tool') {
            return (
              <View style={[styles.toolCard, { backgroundColor: theme.codeBg, borderColor: theme.border }]}>
                <Text style={{ color: theme.accent, fontSize: 12, fontWeight: '600' }}>
                  工具: {item.toolName}
                </Text>
                <Text style={{ color: theme.textMuted, fontSize: 12, marginTop: 4, fontFamily: 'monospace' }}>
                  {item.text}
                </Text>
              </View>
            );
          }
          if (item.role === 'system') {
            return (
              <Text style={{ color: theme.textMuted, fontSize: 12, textAlign: 'center', marginVertical: 6 }}>
                {item.text}
              </Text>
            );
          }
          const isThinkingOpen = Boolean(expandedThinking[item.id]);
          return (
            <View
              style={[
                styles.assistantBubble,
                { backgroundColor: theme.assistantBubble, borderColor: theme.border },
              ]}
            >
              {item.thinking ? (
                <TouchableOpacity
                  style={styles.thinkingToggle}
                  onPress={() =>
                    setExpandedThinking(prev => ({ ...prev, [item.id]: !prev[item.id] }))
                  }
                >
                  <Text style={{ color: theme.textMuted, fontSize: 12 }}>
                    {isThinkingOpen ? '▾ 隐藏思考过程' : '▸ 展开思考过程'}
                  </Text>
                </TouchableOpacity>
              ) : null}
              {item.thinking && isThinkingOpen ? (
                <Text style={{ color: theme.textMuted, fontSize: 12, marginBottom: 8, fontStyle: 'italic' }}>
                  {item.thinking}
                </Text>
              ) : null}
              <Text style={{ color: theme.text, fontSize: 15, lineHeight: 22 }}>
                {item.text}
                {item.streaming ? ' ▍' : ''}
              </Text>
            </View>
          );
        }}
      />

      {interactions.map(item => (
        <View
          key={item.interactionId}
          style={[styles.interactionCard, { backgroundColor: theme.surfaceAlt, borderColor: theme.warning }]}
        >
          {item.kind === 'approval' ? (
            <>
              <Text style={{ color: theme.warning, fontWeight: '700', fontSize: 14 }}>
                需要审批：{item.toolName || '工具调用'}
              </Text>
              {item.reason ? (
                <Text style={{ color: theme.text, fontSize: 13, marginTop: 4 }}>{item.reason}</Text>
              ) : null}
              <View style={styles.interactionActions}>
                <TouchableOpacity
                  style={[styles.smallBtn, { backgroundColor: theme.success }]}
                  onPress={() => void handleApproval(item.interactionId, 'allowed-once')}
                >
                  <Text style={{ color: '#fff', fontWeight: '600' }}>允许一次</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.smallBtn, { backgroundColor: theme.danger }]}
                  onPress={() => void handleApproval(item.interactionId, 'rejected')}
                >
                  <Text style={{ color: '#fff', fontWeight: '600' }}>拒绝</Text>
                </TouchableOpacity>
              </View>
            </>
          ) : (
            <>
              <Text style={{ color: theme.warning, fontWeight: '700', fontSize: 14 }}>DSH 提问</Text>
              {(item.questions || []).map(q => (
                <View key={q.id} style={{ marginTop: 6 }}>
                  <Text style={{ color: theme.text, fontSize: 13 }}>{q.question}</Text>
                  <View style={styles.optionRow}>
                    {(q.options || []).map(opt => (
                      <TouchableOpacity
                        key={opt.label}
                        style={[styles.optionChip, { borderColor: theme.accent, backgroundColor: theme.surface }]}
                        onPress={() => void handleQuestionReply(item, { [q.id]: [opt.label] })}
                      >
                        <Text style={{ color: theme.accent, fontSize: 12 }}>{opt.label}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                  <TextInput
                    style={[styles.customReply, { borderColor: theme.border, color: theme.text, backgroundColor: theme.bg }]}
                    value={customAnswers[`${item.interactionId}:${q.id}`] || ''}
                    onChangeText={val =>
                      setCustomAnswers(prev => ({ ...prev, [`${item.interactionId}:${q.id}`]: val }))
                    }
                    placeholder="自定义回答..."
                    placeholderTextColor={theme.textMuted}
                  />
                </View>
              ))}
              <TouchableOpacity
                style={[styles.smallBtn, { backgroundColor: theme.accent, marginTop: 8, alignSelf: 'flex-end' }]}
                onPress={() => void handleQuestionReply(item, {})}
              >
                <Text style={{ color: '#fff', fontWeight: '600' }}>提交回答</Text>
              </TouchableOpacity>
            </>
          )}
        </View>
      ))}

      {slashSuggestions.length > 0 ? (
        <View style={[styles.slashMenu, { backgroundColor: theme.surface, borderTopColor: theme.border }]}>
          {slashSuggestions.slice(0, 6).map(cmd => (
            <TouchableOpacity
              key={cmd.definitionId || cmd.name}
              style={styles.slashItem}
              onPress={() => setInput(`/${cmd.name} `)}
            >
              <Text style={{ color: theme.accent, fontWeight: '600', fontSize: 14 }}>/{cmd.name}</Text>
              {cmd.description ? (
                <Text style={{ color: theme.textMuted, fontSize: 12, marginLeft: 8, flex: 1 }} numberOfLines={1}>
                  {cmd.description}
                </Text>
              ) : null}
            </TouchableOpacity>
          ))}
        </View>
      ) : null}

      <View style={[styles.composer, { backgroundColor: theme.surface, borderTopColor: theme.border }]}>
        <TextInput
          style={[styles.composerInput, { backgroundColor: theme.bg, color: theme.text, borderColor: theme.border }]}
          value={input}
          onChangeText={setInput}
          multiline
          placeholder="发送消息，或输入 / 使用命令..."
          placeholderTextColor={theme.textMuted}
        />
        <TouchableOpacity
          style={[styles.sendBtn, { backgroundColor: theme.surfaceAlt }]}
          onPress={() => void handleStop()}
        >
          <Text style={{ color: theme.danger, fontWeight: '700', fontSize: 12 }}>停</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.sendBtn, { backgroundColor: theme.accent, opacity: sending ? 0.6 : 1 }]}
          onPress={() => void handleSend('queue')}
          onLongPress={() => void handleSend('steer')}
          disabled={sending}
        >
          <Text style={{ color: theme.accentText, fontWeight: '700', fontSize: 13 }}>发</Text>
        </TouchableOpacity>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 10,
    borderBottomWidth: 1,
    gap: 8,
  },
  headerBtn: { paddingHorizontal: 8, paddingVertical: 6 },
  headerTitle: { fontSize: 16, fontWeight: '700' },
  errorBar: { paddingHorizontal: 12, paddingVertical: 6 },
  userBubble: {
    alignSelf: 'flex-end',
    maxWidth: '84%',
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 10,
    marginBottom: 10,
  },
  assistantBubble: {
    alignSelf: 'flex-start',
    maxWidth: '92%',
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 10,
    marginBottom: 10,
  },
  thinkingToggle: { marginBottom: 6 },
  toolCard: {
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
    marginBottom: 10,
  },
  interactionCard: {
    marginHorizontal: 10,
    marginBottom: 6,
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
  },
  interactionActions: { flexDirection: 'row', gap: 10, marginTop: 8 },
  smallBtn: { paddingHorizontal: 14, paddingVertical: 7, borderRadius: 8 },
  optionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6 },
  optionChip: { borderWidth: 1, borderRadius: 14, paddingHorizontal: 10, paddingVertical: 4 },
  customReply: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6, marginTop: 6, fontSize: 13 },
  slashMenu: { borderTopWidth: 1, paddingHorizontal: 12, paddingVertical: 6 },
  slashItem: { flexDirection: 'row', alignItems: 'center', paddingVertical: 7 },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    padding: 8,
    borderTopWidth: 1,
    gap: 6,
  },
  composerInput: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
    maxHeight: 110,
    fontSize: 15,
  },
  sendBtn: {
    width: 40,
    height: 40,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
