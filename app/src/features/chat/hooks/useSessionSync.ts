import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, InteractionManager } from 'react-native';
import type { DshBridgeClient } from '../../../core/client.ts';
import type { NotificationDeduplicator } from '../../../core/notifications.ts';
import {
  backfillFromCut,
  buildDisplayMessages,
  createSessionSyncState,
  deriveTurnActivity,
  getSessionTitle,
  ingestFollowFrame,
  prependOlderPage,
  type SessionSyncState,
  type TurnActivityState,
} from '../../../core/sync.ts';
import type {
  AgentPresetInfo,
  ChatDisplayMessage,
  CommandEntry,
  NotificationSettings,
  SessionEventRecord,
  SessionSummary,
  SkillEntry,
} from '../../../core/types.ts';
import { presentLocalNotification } from '../../../services/notifications.ts';
import { sessionMessagesCache } from '../messageCache.ts';
import type {
  HistoryLoadState,
  OutgoingMessageItem,
  PendingBackfillRange,
  SyncPhase,
} from '../types.ts';

const STREAM_FLUSH_ACTIVE_MS = 40;
const STREAM_FLUSH_SCROLLED_AWAY_MS = 110;
const HISTORY_LOAD_TIMEOUT_MS = 8_000;

function readSyncPhase(state: SessionSyncState): SyncPhase | undefined {
  return (state as SessionSyncState & { phase?: SyncPhase }).phase;
}

function extractEventRequestId(record: SessionEventRecord): string | undefined {
  const data = record.event?.data;
  if (!data) return undefined;
  const raw =
    typeof data.requestId === 'string'
      ? data.requestId
      : typeof data.clientRequestId === 'string'
        ? data.clientRequestId
        : undefined;
  return raw?.trim() || undefined;
}

function sameDisplayMessage(a: ChatDisplayMessage, b: ChatDisplayMessage): boolean {
  if (a === b) return true;
  if (
    a.id !== b.id ||
    a.role !== b.role ||
    a.text !== b.text ||
    a.thinking !== b.thinking ||
    a.streaming !== b.streaming ||
    a.pending !== b.pending ||
    a.failed !== b.failed ||
    a.isError !== b.isError ||
    a.totalTokens !== b.totalTokens ||
    a.toolName !== b.toolName ||
    a.toolArgs !== b.toolArgs ||
    a.timestamp !== b.timestamp
  ) {
    return false;
  }
  const aSteps = a.traceSteps;
  const bSteps = b.traceSteps;
  if (aSteps === bSteps) return true;
  if (!aSteps || !bSteps || aSteps.length !== bSteps.length) return false;
  for (let i = 0; i < aSteps.length; i++) {
    if (
      aSteps[i].title !== bSteps[i].title ||
      aSteps[i].detail !== bSteps[i].detail ||
      aSteps[i].isError !== bSteps[i].isError
    ) {
      return false;
    }
  }
  return true;
}

function reconcileMessageRefs(
  prev: ChatDisplayMessage[],
  next: ChatDisplayMessage[],
): ChatDisplayMessage[] {
  if (prev.length === 0) return next;
  const prevById = new Map<string, ChatDisplayMessage>();
  for (const m of prev) prevById.set(m.id, m);
  let allSame = prev.length === next.length;
  const reconciled = next.map((item, idx) => {
    const old = prevById.get(item.id);
    if (old && sameDisplayMessage(old, item)) {
      if (allSame && prev[idx] !== old) allSame = false;
      return old;
    }
    allSame = false;
    return item;
  });
  return allSame ? prev : reconciled;
}

interface UseSessionSyncOptions {
  client: DshBridgeClient;
  instanceId: string;
  session: SessionSummary;
  sessionScopeKey: string;
  dedup: NotificationDeduplicator;
  notificationSettings: NotificationSettings;
  outgoingRef: React.MutableRefObject<OutgoingMessageItem[]>;
  localCommandsRef: React.MutableRefObject<ChatDisplayMessage[]>;
  sendingRef: React.MutableRefObject<boolean>;
  awayFromBottomRef: React.MutableRefObject<boolean>;
  onMarkOutgoingSent: (matchedIds: Set<string>) => void;
  onRefreshDrawer: () => Promise<void>;
  onNetworkError: (msg: string) => void;
  onClearNetworkError: () => void;
  onActionError: (msg: string) => void;
  onToast: (msg: string) => void;
}

export function useSessionSync({
  client,
  instanceId,
  session,
  sessionScopeKey,
  dedup,
  notificationSettings,
  outgoingRef,
  localCommandsRef,
  sendingRef,
  awayFromBottomRef,
  onMarkOutgoingSent,
  onRefreshDrawer,
  onNetworkError,
  onClearNetworkError,
  onActionError,
  onToast,
}: UseSessionSyncOptions) {
  const cacheKey = `${instanceId}:${session.sessionId}`;

  const [messages, setMessages] = useState<ChatDisplayMessage[]>(
    () => (!session.isDraft ? sessionMessagesCache.get(cacheKey) ?? [] : []),
  );
  const [historyLoadState, setHistoryLoadState] = useState<HistoryLoadState>(() => {
    if (session.isDraft) return 'loaded';
    return (sessionMessagesCache.get(cacheKey)?.length ?? 0) > 0 ? 'loaded' : 'loading';
  });
  const [historySyncingBackground, setHistorySyncingBackground] = useState<boolean>(
    () => !session.isDraft && (sessionMessagesCache.get(cacheKey)?.length ?? 0) > 0,
  );
  const [historyError, setHistoryError] = useState('');
  const [hasMoreHistory, setHasMoreHistory] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);

  const [turnActivity, setTurnActivity] = useState<TurnActivityState>({
    active: false,
    phase: 'thinking',
    label: '',
  });
  const [turnStartedAt, setTurnStartedAt] = useState<number>(Date.now());
  const [turnHasError, setTurnHasError] = useState(false);
  const [turnCompletedRecent, setTurnCompletedRecent] = useState(false);

  const [connState, setConnState] = useState<'connecting' | 'live' | 'reconnecting'>(
    session.isDraft ? 'live' : 'connecting',
  );
  const [statusNote, setStatusNote] = useState(session.isDraft ? '新对话草稿' : '连接中...');
  const [syncIncomplete, setSyncIncomplete] = useState(false);
  const [continuingSync, setContinuingSync] = useState(false);

  const [commands, setCommands] = useState<CommandEntry[]>([]);
  const [skills, setSkills] = useState<SkillEntry[]>([]);
  const [agentPresets, setAgentPresets] = useState<AgentPresetInfo[]>([]);
  const [selectedPresetId, setSelectedPresetId] = useState<string | undefined>(session.agentPreset);
  const [reconnectTick, setReconnectTick] = useState(0);

  const syncRef = useRef<SessionSyncState>(createSessionSyncState(instanceId, session.sessionId));
  const epochRef = useRef(0);
  const lastScopeKeyRef = useRef(sessionScopeKey);
  const lastFrameAtRef = useRef<number>(Date.now());
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadOlderAbortRef = useRef<AbortController | null>(null);
  const continueSyncAbortRef = useRef<AbortController | null>(null);
  const pendingBackfillRef = useRef<PendingBackfillRange | null>(null);
  const keyAliasMapRef = useRef<Map<string, string>>(new Map());
  const activeStreamKeyRef = useRef<string | null>(null);
  const turnActiveRef = useRef(false);
  const prevMessagesRef = useRef<ChatDisplayMessage[]>(messages);
  prevMessagesRef.current = messages;

  const sessionRef = useRef(session);
  sessionRef.current = session;
  const notifSettingsRef = useRef(notificationSettings);
  notifSettingsRef.current = notificationSettings;

  const clearFlushTimer = useCallback(() => {
    if (flushTimerRef.current) {
      clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
  }, []);

  // Build durable requestId -> messageId map from raw records for P1-01 identity matching.
  const collectDurableUserRequestIds = useCallback((): Map<string, string> => {
    const map = new Map<string, string>();
    for (const rec of syncRef.current.records) {
      const ev = rec.event;
      if (!ev || ev.type !== 'user/message') continue;
      const reqId = extractEventRequestId(rec);
      if (reqId) {
        const realId = `${instanceId}:${sessionRef.current.sessionId}:${ev.seq}`;
        map.set(reqId, realId);
        // Host namespaces a client UUID with native-<device>-.
        if (reqId.startsWith('native-')) map.set(reqId.slice(-36), realId);
      }
    }
    return map;
  }, [instanceId]);

  const flushUi = useCallback(() => {
    clearFlushTimer();
    const currentSession = sessionRef.current;
    const base = buildDisplayMessages(syncRef.current);

    // Match pending outgoing messages against confirmed durable user messages:
    // Priority 1: requestId match; Priority 2: exact text match on recent unmatched user messages.
    const activeSending = outgoingRef.current;
    if (activeSending.length > 0 && base.length > 0) {
      const reqIdToMsgId = collectDurableUserRequestIds();
      const withRequestId = new Set(reqIdToMsgId.values());
      const recentUsers = base.slice(-32).filter(m => m.role === 'user');
      const matchedRealIds = new Set<string>();
      const matchedOutgoingIds = new Set<string>();

      for (const opt of activeSending) {
        // 1. Prefer server requestId correlation.
        const byReqId = reqIdToMsgId.get(opt.requestId);
        if (byReqId && !matchedRealIds.has(byReqId)) {
          matchedRealIds.add(byReqId);
          matchedOutgoingIds.add(opt.id);
          keyAliasMapRef.current.set(byReqId, opt.id);
          continue;
        }
        // Legacy hosts may omit requestId. Never consume an older identical message.
        if (opt.deliveryState === 'failed') continue;
        const optTrim = opt.previewText.trim();
        const optRawTrim = opt.text.trim();
        const match = recentUsers.find(
          m =>
            !matchedRealIds.has(m.id) &&
            !keyAliasMapRef.current.has(m.id) &&
            (m.text.trim() === optTrim || (optRawTrim.length > 0 && m.text.trim() === optRawTrim) ||
              (opt.attachments.length > 0 && m.text.split('[图片]').length - 1 === opt.attachments.length &&
               m.text.replaceAll('[图片]', '').trim() === optRawTrim)) &&
            !withRequestId.has(m.id) &&
            (m.seq ?? -1) > (opt.afterSeq ?? -1) &&
            (opt.afterSeq !== undefined && opt.afterSeq >= 0 || !m.timestamp || m.timestamp >= opt.timestamp - 2_000),
        );
        if (match) {
          matchedRealIds.add(match.id);
          matchedOutgoingIds.add(opt.id);
          keyAliasMapRef.current.set(match.id, opt.id);
        }
      }

      if (matchedOutgoingIds.size > 0) {
        onMarkOutgoingSent(matchedOutgoingIds);
      }
    }

    // Preserve stable React key across streaming -> finalized assistant message transition.
    const streamingMsg = base.find(m => m.role === 'assistant' && m.streaming);
    if (streamingMsg) {
      if (!activeStreamKeyRef.current) {
        activeStreamKeyRef.current = `stream:${Date.now()}:${Math.random().toString(36).slice(2, 6)}`;
      }
      keyAliasMapRef.current.set(streamingMsg.id, activeStreamKeyRef.current);
    } else if (activeStreamKeyRef.current) {
      const lastAssistant = [...base].reverse().find(m => m.role === 'assistant' && !m.streaming);
      if (lastAssistant && !keyAliasMapRef.current.has(lastAssistant.id)) {
        keyAliasMapRef.current.set(lastAssistant.id, activeStreamKeyRef.current);
      }
      activeStreamKeyRef.current = null;
    }

    const outgoingDisplay: ChatDisplayMessage[] = outgoingRef.current
      .filter(item => item.deliveryState !== 'sent')
      .map(item => ({
        id: item.id,
        role: 'user' as const,
        text: item.previewText,
        timestamp: item.timestamp,
        pending: item.deliveryState === 'sending',
        failed: item.deliveryState === 'failed',
      }));

    const mergedRaw: ChatDisplayMessage[] =
      outgoingDisplay.length > 0 || localCommandsRef.current.length > 0
        ? [...base, ...localCommandsRef.current, ...outgoingDisplay].sort(
            (a, b) => (a.timestamp || 0) - (b.timestamp || 0),
          )
        : base;

    const merged = reconcileMessageRefs(prevMessagesRef.current, mergedRaw);

    if (!currentSession.isDraft && base.length > 0) {
      sessionMessagesCache.set(`${instanceId}:${currentSession.sessionId}`, base);
    }

    setMessages(merged);
    setHasMoreHistory(syncRef.current.hasMoreHistory);

    // Sync phase inspection for Core P0-02 (`phase === 'incomplete'`).
    const phase = readSyncPhase(syncRef.current);
    if (phase === 'incomplete') {
      setSyncIncomplete(true);
    } else if (phase === 'live' && !pendingBackfillRef.current) {
      setSyncIncomplete(false);
    }

    const hasPendingSending = outgoingRef.current.some(o => o.deliveryState === 'sending');
    const nextActivity = deriveTurnActivity(syncRef.current, {
      sending: sendingRef.current,
      hasPendingOptimistic: hasPendingSending,
    });

    if (nextActivity.active && !turnActiveRef.current) {
      turnActiveRef.current = true;
      setTurnStartedAt(Date.now());
      setTurnCompletedRecent(false);
    } else if (!nextActivity.active && turnActiveRef.current) {
      turnActiveRef.current = false;
      const lastEv = syncRef.current.records[syncRef.current.records.length - 1]?.event;
      const lastStatus =
        typeof lastEv?.data?.status === 'string'
          ? lastEv.data.status
          : typeof (lastEv?.data?.reason as { kind?: string } | undefined)?.kind === 'string'
            ? (lastEv?.data?.reason as { kind?: string }).kind
            : undefined;
      if (
        lastEv?.type === 'turn/end' &&
        (lastStatus === 'error' || lastStatus === 'failed' || lastStatus === 'aborted')
      ) {
        setTurnHasError(true);
        setTurnCompletedRecent(false);
      } else {
        setTurnHasError(false);
        setTurnCompletedRecent(lastEv?.type === 'turn/end' && (lastStatus === 'completed' || lastStatus === 'success'));
      }
    }

    setTurnActivity(prev =>
      prev.active === nextActivity.active &&
      prev.phase === nextActivity.phase &&
      prev.label === nextActivity.label
        ? prev
        : nextActivity,
    );
  }, [
    clearFlushTimer,
    collectDurableUserRequestIds,
    instanceId,
    localCommandsRef,
    onMarkOutgoingSent,
    outgoingRef,
    sendingRef,
  ]);

  const scheduleFlushUi = useCallback(() => {
    if (flushTimerRef.current) return;
    const delayMs = awayFromBottomRef.current
      ? STREAM_FLUSH_SCROLLED_AWAY_MS
      : STREAM_FLUSH_ACTIVE_MS;
    flushTimerRef.current = setTimeout(() => {
      flushTimerRef.current = null;
      flushUi();
    }, delayMs);
  }, [awayFromBottomRef, flushUi]);

  // Reset all session-scoped state when switching to a genuinely different session scope.
  useEffect(() => {
    if (lastScopeKeyRef.current === sessionScopeKey) return;
    lastScopeKeyRef.current = sessionScopeKey;
    epochRef.current += 1;
    clearFlushTimer();
    loadOlderAbortRef.current?.abort();
    loadOlderAbortRef.current = null;
    continueSyncAbortRef.current?.abort();
    continueSyncAbortRef.current = null;
    pendingBackfillRef.current = null;
    keyAliasMapRef.current.clear();
    activeStreamKeyRef.current = null;
    turnActiveRef.current = false;

    setTurnHasError(false);
    setTurnCompletedRecent(false);
    setTurnActivity({ active: false, phase: 'thinking', label: '' });
    setHasMoreHistory(false);
    setLoadingOlder(false);
    setSyncIncomplete(false);
    setContinuingSync(false);
    setHistoryError('');
    setCommands([]);
    setSkills([]);
    setSelectedPresetId(session.agentPreset);
  }, [clearFlushTimer, session.agentPreset, sessionScopeKey]);

  // Foreground resume: refresh drawer & reconnect if idle > 12s.
  useEffect(() => {
    const sub = AppState.addEventListener('change', nextState => {
      if (nextState === 'active') {
        void onRefreshDrawer();
        if (!sessionRef.current.isDraft && Date.now() - lastFrameAtRef.current > 12_000) {
          setReconnectTick(t => t + 1);
        }
      }
    });
    return () => sub.remove();
  }, [onRefreshDrawer]);

  // Main sync effect: draft metadata OR real session HTTP + SSE lifecycle.
  useEffect(() => {
    const capturedEpoch = epochRef.current;
    const currentCacheKey = `${instanceId}:${session.sessionId}`;
    syncRef.current = createSessionSyncState(instanceId, session.sessionId);

    if (session.isDraft) {
      turnActiveRef.current = false;
      setTurnActivity({ active: false, phase: 'thinking', label: '' });
      setMessages([]);
      setHistoryLoadState('loaded');
      setHistorySyncingBackground(false);
      setHistoryError('');
      setHasMoreHistory(false);
      setSyncIncomplete(false);
      setConnState('live');
      setStatusNote('新对话草稿');

      const ac = new AbortController();
      let cancelled = false;
      void client
        .agentPresets(ac.signal)
        .then(res => {
          if (cancelled || capturedEpoch !== epochRef.current) return;
          const items = (res.items || []).filter(p => !p.broken);
          setAgentPresets(items);
          setSelectedPresetId(
            prev => prev ?? res.defaultId ?? items.find(p => p.isDefault)?.id ?? items[0]?.id,
          );
        })
        .catch(() => {});

      return () => {
        cancelled = true;
        ac.abort();
        clearFlushTimer();
      };
    }

    const cached = sessionMessagesCache.get(currentCacheKey) ?? [];
    const hasActiveOutgoing = outgoingRef.current.length > 0;
    const isMaterializingDraft = hasActiveOutgoing && cached.length === 0;

    if (isMaterializingDraft) {
      flushUi();
      setHistoryLoadState('loaded');
      setHistorySyncingBackground(false);
      setHistoryError('');
    } else if (cached.length > 0) {
      setMessages(cached);
      setHistoryLoadState('loaded');
      setHistorySyncingBackground(true);
      setHistoryError('');
    } else {
      setMessages([]);
      setHistoryLoadState('loading');
      setHistorySyncingBackground(false);
      setHistoryError('');
    }

    setHasMoreHistory(false);
    let cancelled = false;
    let attempt = 0;
    let sseLive = false;
    let httpHealthy = false;
    let initialHistorySettled = isMaterializingDraft;
    const isActivelySynced = () =>
      httpHealthy || sseLive || Date.now() - lastFrameAtRef.current < 10_000;

    const sessionAbort = new AbortController();
    let activeAbort: AbortController | null = null;
    let fallbackPollTimer: ReturnType<typeof setInterval> | null = null;
    let deferredMetaTimer: ReturnType<typeof setTimeout> | null = null;
    let fallbackInFlight = false;

    // P1-08: Timeout transitions uncached loading into explicit retryable 'timeout' state instead of welcome screen.
    const loadingTimeoutTimer = setTimeout(() => {
      if (cancelled || capturedEpoch !== epochRef.current) return;
      if (!initialHistorySettled) {
        if (prevMessagesRef.current.length === 0) {
          setHistoryLoadState('timeout');
          setHistoryError('加载对话超时，请检查网络或主机连接');
        }
        setHistorySyncingBackground(false);
      }
    }, HISTORY_LOAD_TIMEOUT_MS);

    const notifyEventRecord = (record: SessionEventRecord) => {
      const note = dedup.evaluate(
        instanceId,
        session.sessionId,
        record,
        notifSettingsRef.current,
        Date.now(),
        getSessionTitle(sessionRef.current),
      );
      if (note) {
        void presentLocalNotification(note).catch(() => {});
      }
    };

    const runBackfill = async (range: PendingBackfillRange, shouldNotify: boolean) => {
      const backfilled: SessionEventRecord[] = [];
      try {
        const res = await backfillFromCut(
          syncRef.current,
          params => client.messages({ sessionId: session.sessionId, ...params }, sessionAbort.signal),
          {
            throughSeq: range.throughSeq,
            afterSeq: range.afterSeq,
            onInserted: rec => backfilled.push(rec),
          },
        );
        if (cancelled || capturedEpoch !== epochRef.current) return;
        initialHistorySettled = true;
        setHistoryLoadState('loaded');
        setHistorySyncingBackground(false);
        setHistoryError('');
        const phase = readSyncPhase(syncRef.current);
        if (res.truncated || phase === 'incomplete') {
          // Keep original (throughSeq, afterSeq) so sync.ts resumes its in-memory recovery cursor.
          pendingBackfillRef.current = !res.truncated ? null : {
            throughSeq: range.throughSeq,
            afterSeq: range.afterSeq,
          };
          setSyncIncomplete(true);
        } else {
          pendingBackfillRef.current = null;
          setSyncIncomplete(false);
        }
        flushUi();
        if (shouldNotify) {
          for (const rec of backfilled) {
            if (rec.event) notifyEventRecord({ type: 'event', event: rec.event });
          }
        }
      } catch {
        if (cancelled || capturedEpoch !== epochRef.current) return;
        pendingBackfillRef.current = range;
        setSyncIncomplete(true);
        flushUi();
      }
    };

    const syncViaHttp = async () => {
      if (cancelled || fallbackInFlight || capturedEpoch !== epochRef.current) return;
      fallbackInFlight = true;
      const shouldNotifyNew = initialHistorySettled;
      try {
        const page = await client.messages(
          { sessionId: session.sessionId, maxMessages: 50 },
          sessionAbort.signal,
        );
        if (cancelled || capturedEpoch !== epochRef.current || !Array.isArray(page.records)) return;
        httpHealthy = true;
        lastFrameAtRef.current = Date.now();
        let insertedAny = false;
        for (const rec of [...page.records].sort((a,b) => (a.event?.seq ?? 0) - (b.event?.seq ?? 0))) {
          const info = ingestFollowFrame(syncRef.current, { type: 'event', event: rec.event });
          if (info.inserted) {
            insertedAny = true;
            if (shouldNotifyNew && rec.event) {
              notifyEventRecord({ type: 'event', event: rec.event });
            }
          }
        }
        initialHistorySettled = true;
        clearTimeout(loadingTimeoutTimer);
        if (typeof page.hasMore === 'boolean') syncRef.current.hasMoreHistory = page.hasMore;
        setHistoryLoadState('loaded');
        setHistorySyncingBackground(false);
        setHistoryError('');
        if (insertedAny || prevMessagesRef.current.length === 0) {
          flushUi();
        }
        if (!cancelled && !sseLive) {
          setConnState('live');
          setStatusNote('实时同步');
          onClearNetworkError();
        }
      } catch (err) {
        if (cancelled || capturedEpoch !== epochRef.current) return;
        httpHealthy = false;
        if (!initialHistorySettled && prevMessagesRef.current.length === 0) {
          const msg = err instanceof Error ? err.message : '加载历史消息失败';
          setHistoryLoadState('error');
          setHistoryError(msg);
        }
        setHistorySyncingBackground(false);
      } finally {
        fallbackInFlight = false;
      }
    };

    void syncViaHttp();
    fallbackPollTimer = setInterval(() => {
      if (!sseLive) void syncViaHttp();
    }, 3_000);

    const interactionHandle = InteractionManager.runAfterInteractions(() => {
      if (cancelled || capturedEpoch !== epochRef.current) return;

      deferredMetaTimer = setTimeout(() => {
        if (cancelled || capturedEpoch !== epochRef.current) return;
        void client
          .commands(session.sessionId, sessionAbort.signal)
          .then(res => {
            if (cancelled || capturedEpoch !== epochRef.current) return;
            setCommands(res.items || []);
            if (Array.isArray(res.skills)) setSkills(res.skills);
          })
          .catch(() => {});
      }, 320);

      const runFollow = async () => {
        while (!cancelled && capturedEpoch === epochRef.current) {
          activeAbort = new AbortController();
          if (!isActivelySynced()) {
            setConnState(attempt === 0 ? 'connecting' : 'reconnecting');
            setStatusNote(attempt === 0 ? '连接中...' : `重连中 (#${attempt})`);
          }
          try {
            await client.followSession(
              { sessionId: session.sessionId, maxMessages: 50, signal: activeAbort.signal },
              frame => {
                if (cancelled || capturedEpoch !== epochRef.current) return;
                lastFrameAtRef.current = Date.now();
                if (frame.type === 'session/heartbeat') {
                  sseLive = true;
                  setConnState('live');
                  setStatusNote('实时同步');
                  // P1-06: Only clear network error channel, never clearing send/action errors.
                  onClearNetworkError();
                  attempt = 0;
                  return;
                }
                if (frame.type === 'unknown') return;
                const info = ingestFollowFrame(syncRef.current, frame);
                if (frame.type === 'snapshot' && !info.needsBackfill) {
                  initialHistorySettled = true;
                  clearTimeout(loadingTimeoutTimer);
                  setHistoryLoadState('loaded');
                  setHistorySyncingBackground(false);
                  setHistoryError('');
                }
                if (info.needsBackfill) {
                  const shouldNotifyBackfill = initialHistorySettled;
                  void runBackfill(
                    { throughSeq: info.throughSeq, afterSeq: info.afterSeq },
                    shouldNotifyBackfill,
                  );
                } else {
                  if (frame.type === 'assistant-stream') {
                    scheduleFlushUi();
                  } else {
                    flushUi();
                  }
                  if (frame.type === 'event' && frame.event && info.inserted) {
                    notifyEventRecord({ type: 'event', event: frame.event });
                  }
                }
                sseLive = true;
                setConnState('live');
                setStatusNote('实时同步');
                onClearNetworkError();
                attempt = 0;
              },
            );
            if (!cancelled && capturedEpoch === epochRef.current) {
              sseLive = false;
              attempt++;
              if (!isActivelySynced()) {
                setConnState('reconnecting');
                setStatusNote('流已断开，重连中...');
              }
              await new Promise(resolve => setTimeout(resolve, Math.min(8_000, 800 * attempt)));
            }
          } catch (err) {
            if (cancelled || capturedEpoch !== epochRef.current) break;
            sseLive = false;
            attempt++;
            if (!isActivelySynced()) {
              setConnState('reconnecting');
              const msg = err instanceof Error ? err.message : '连接断开';
              setStatusNote(attempt <= 2 ? '重连中...' : '已断开 · 点此查看');
              if (attempt >= 3) onNetworkError(msg);
            }
            const delayMs = Math.min(15_000, 1000 * 2 ** Math.min(attempt, 4));
            await new Promise(resolve => setTimeout(resolve, delayMs));
          }
        }
      };
      void runFollow();
    });

    return () => {
      cancelled = true;
      clearFlushTimer();
      sessionAbort.abort();
      interactionHandle.cancel();
      if (deferredMetaTimer) clearTimeout(deferredMetaTimer);
      if (fallbackPollTimer) clearInterval(fallbackPollTimer);
      clearTimeout(loadingTimeoutTimer);
      activeAbort?.abort();
    };
  }, [
    clearFlushTimer,
    client,
    dedup,
    flushUi,
    instanceId,
    onClearNetworkError,
    onNetworkError,
    outgoingRef,
    reconnectTick,
    scheduleFlushUi,
    session.isDraft,
    session.sessionId,
  ]);

  // P1-04: Load older history with AbortController & epoch protection.
  const handleLoadOlder = useCallback(async () => {
    if (loadingOlder || !hasMoreHistory) return;
    const capturedEpoch = epochRef.current;
    loadOlderAbortRef.current?.abort();
    const ac = new AbortController();
    loadOlderAbortRef.current = ac;
    setLoadingOlder(true);
    try {
      await prependOlderPage(
        syncRef.current,
        params => client.messages({ sessionId: sessionRef.current.sessionId, ...params }, ac.signal),
        40,
      );
      if (capturedEpoch !== epochRef.current || ac.signal.aborted) return;
      flushUi();
    } catch (err) {
      if (capturedEpoch !== epochRef.current || ac.signal.aborted) return;
      onActionError(err instanceof Error ? err.message : '加载更早消息失败');
    } finally {
      if (capturedEpoch === epochRef.current) {
        setLoadingOlder(false);
      }
    }
  }, [client, flushUi, hasMoreHistory, loadingOlder, onActionError]);

  // Core P0-02: Continue sync when sync phase is 'incomplete'.
  const continueSync = useCallback(async () => {
    if (continuingSync || sessionRef.current.isDraft) return;
    const capturedEpoch = epochRef.current;
    continueSyncAbortRef.current?.abort();
    const ac = new AbortController();
    continueSyncAbortRef.current = ac;
    setContinuingSync(true);
    try {
      const range = pendingBackfillRef.current;
      const firstGap = syncRef.current.gaps[0];
      const targetThrough =
        range?.throughSeq ??
        syncRef.current.snapshotCut ??
        (firstGap ? firstGap.actualNext - 1 : undefined);
      const targetAfter =
        range?.afterSeq ??
        (firstGap ? firstGap.expectedFrom - 1 : syncRef.current.confirmedCursor);

      if (targetThrough !== undefined && targetThrough >= 0) {
        const res = await backfillFromCut(
          syncRef.current,
          params => client.messages({ sessionId: sessionRef.current.sessionId, ...params }, ac.signal),
          { throughSeq: targetThrough, afterSeq: targetAfter },
        );
        if (capturedEpoch !== epochRef.current || ac.signal.aborted) return;
        const phase = readSyncPhase(syncRef.current);
        if (res.truncated || phase === 'incomplete') {
          pendingBackfillRef.current = !res.truncated ? null : {
            throughSeq: targetThrough,
            afterSeq: targetAfter,
          };
          setSyncIncomplete(true);
          onToast('已继续补齐部分消息，可再次点击继续');
        } else {
          pendingBackfillRef.current = null;
          setSyncIncomplete(false);
          onToast('消息已同步完成');
        }
        flushUi();
      } else {
        setReconnectTick(t => t + 1);
      }
    } catch (err) {
      if (capturedEpoch !== epochRef.current || ac.signal.aborted) return;
      onNetworkError(err instanceof Error ? err.message : '继续同步失败，请稍后重试');
    } finally {
      if (capturedEpoch === epochRef.current) {
        setContinuingSync(false);
      }
    }
  }, [client, continuingSync, flushUi, onNetworkError, onToast]);

  const triggerReconnect = useCallback(() => {
    setReconnectTick(t => t + 1);
  }, []);

  const retryHistoryLoad = useCallback(() => {
    if (sessionRef.current.isDraft) return;
    setHistoryLoadState('loading');
    setHistoryError('');
    setReconnectTick(t => t + 1);
  }, []);

  const markTurnStartedOptimistic = useCallback((label = '正在发送…') => {
    turnActiveRef.current = true;
    setTurnStartedAt(Date.now());
    setTurnHasError(false);
    setTurnCompletedRecent(false);
    setTurnActivity({ active: true, phase: 'sending', label });
  }, []);

  // P1-03: Reconcile after sendMessage without overwriting already-progressed SSE stream/end state.
  const reconcileAfterSendResolved = useCallback((kind: 'command' | 'prompt') => {
    if (kind === 'command') {
      turnActiveRef.current = false;
      setTurnActivity({ active: false, phase: 'thinking', label: '' });
      return;
    }
    const derived = deriveTurnActivity(syncRef.current, {
      sending: false,
      hasPendingOptimistic: outgoingRef.current.some(o => o.deliveryState === 'sending'),
    });
    // Only show 'thinking' if sync hasn't already moved into streaming/tool or finished the turn.
    if (!derived.active && syncRef.current.records.length === 0) {
      setTurnActivity({ active: true, phase: 'thinking', label: '思考中' });
    } else {
      setTurnActivity(derived);
    }
  }, [outgoingRef]);

  const markTurnSendFailed = useCallback(() => {
    const derived = deriveTurnActivity(syncRef.current, {
      sending: false,
      hasPendingOptimistic: outgoingRef.current.some(o => o.deliveryState === 'sending'),
    });
    turnActiveRef.current = derived.active;
    setTurnHasError(true);
    setTurnActivity(derived);
  }, [outgoingRef]);

  return {
    syncRef,
    messages,
    historyLoadState,
    historySyncingBackground,
    historyError,
    hasMoreHistory,
    loadingOlder,
    turnActivity,
    turnStartedAt,
    turnHasError,
    turnCompletedRecent,
    connState,
    statusNote,
    syncIncomplete,
    continuingSync,
    commands,
    skills,
    agentPresets,
    selectedPresetId,
    setSelectedPresetId,
    keyAliasMapRef,
    flushUi,
    handleLoadOlder,
    continueSync,
    triggerReconnect,
    retryHistoryLoad,
    markTurnStartedOptimistic,
    reconcileAfterSendResolved,
    markTurnSendFailed,
  };
}
