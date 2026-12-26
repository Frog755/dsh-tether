import { useCallback, useEffect, useRef, useState } from 'react';
import type { DshBridgeClient } from '../../../core/client.ts';
import type {
  AppPreferences,
  ChatDisplayMessage,
  ImageAttachment,
  ModelSelection,
  SessionSummary,
} from '../../../core/types.ts';
import { generateUuid } from '../../../services/secureStore.ts';
import { buildAttachmentSignature, type OutgoingMessageItem } from '../types.ts';

interface UseMessageDeliveryOptions {
  client: DshBridgeClient;
  session: SessionSummary;
  sessionScopeKey: string;
  selectedPresetIdRef: React.MutableRefObject<string | undefined>;
  activeModel: ModelSelection | null;
  defaultModel: ModelSelection | null;
  contextLimit: number | null;
  preferences: AppPreferences;
  onSessionMaterialized: (fromDraftId: string, created: SessionSummary) => void;
  onFlushUi: () => void;
  onTurnStarted: (label?: string) => void;
  onSendResolved: (kind: 'command' | 'prompt') => void;
  onSendFailed: () => void;
  onSendError: (msg: string) => void;
  onClearSendError: () => void;
  onToast: (msg: string) => void;
  onScrollToBottom: () => void;
}

export function useMessageDelivery({
  client,
  session,
  sessionScopeKey,
  selectedPresetIdRef,
  activeModel,
  defaultModel,
  contextLimit,
  preferences,
  onSessionMaterialized,
  onFlushUi,
  onTurnStarted,
  onSendResolved,
  onSendFailed,
  onSendError,
  onClearSendError,
  onToast,
  onScrollToBottom,
}: UseMessageDeliveryOptions) {
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [outgoingList, setOutgoingList] = useState<OutgoingMessageItem[]>([]);

  const sendingRef = useRef(false);
  const epochRef = useRef(0);
  const outgoingRef = useRef<OutgoingMessageItem[]>([]);
  const localCommandsRef = useRef<ChatDisplayMessage[]>([]);
  const sendAbortRef = useRef<AbortController | null>(null);

  const sessionRef = useRef(session);
  sessionRef.current = session;

  // Reset per-session delivery queue on real session switch (scopeKey stays constant on draft materialization).
  useEffect(() => {
    epochRef.current += 1;
    sendAbortRef.current?.abort();
    sendAbortRef.current = null;
    sendingRef.current = false;
    setSending(false);
    setStopping(false);
    outgoingRef.current = [];
    localCommandsRef.current = [];
    setOutgoingList([]);
    return () => {
      epochRef.current++;
      sendAbortRef.current?.abort();
      sendAbortRef.current = null;
    };
  }, [sessionScopeKey]);

  const updateOutgoing = useCallback(
    (updater: (prev: OutgoingMessageItem[]) => OutgoingMessageItem[]) => {
      const next = updater(outgoingRef.current);
      outgoingRef.current = next;
      setOutgoingList(next);
    },
    [],
  );

  const markOutgoingSent = useCallback(
    (matchedIds: Set<string>) => {
      if (matchedIds.size === 0) return;
      updateOutgoing(prev => prev.filter(item => !matchedIds.has(item.id)));
    },
    [updateOutgoing],
  );

  const dismissFailedMessage = useCallback(
    (failedId: string) => {
      updateOutgoing(prev => prev.filter(item => item.id !== failedId));
      onFlushUi();
    },
    [onFlushUi, updateOutgoing],
  );

  const getFailedMessage = useCallback((failedId: string): OutgoingMessageItem | undefined => {
    return outgoingRef.current.find(item => item.id === failedId && item.deliveryState === 'failed');
  }, []);

  const executeSend = useCallback(
    async (opts: {
      text: string;
      images: ImageAttachment[];
      afterSeq?: number;
      existingFailedId?: string;
      existingRequestId?: string;
    }) => {
      const trimmed = opts.text.trim();
      const pendingImages = opts.images;
      if ((!trimmed && pendingImages.length === 0) || sendingRef.current) return false;

      const capturedEpoch = epochRef.current;
      const currentSession = sessionRef.current;
      const attachmentSig = buildAttachmentSignature(pendingImages);

      sendingRef.current = true;
      setSending(true);
      onClearSendError();

      // Only an explicit retry of the same immutable failed item reuses its UUID.
      const requestId = opts.existingRequestId ?? generateUuid();

      const isSlashCmd = trimmed.startsWith('/') && pendingImages.length === 0;
      const now = Date.now();
      const optimisticId = opts.existingFailedId || `optimistic:${now}:${Math.random().toString(36).slice(2, 6)}`;
      const previewText = trimmed || `[图片 × ${pendingImages.length}]`;
      const cmdMsgId = `cmd:${now}`;

      if (isSlashCmd) {
        const cmdEntry: ChatDisplayMessage = {
          id: cmdMsgId,
          role: 'system',
          text: `CMD::${trimmed}::running::正在执行指令…`,
          timestamp: now,
        };
        localCommandsRef.current = [...localCommandsRef.current, cmdEntry];
        onFlushUi();
      } else {
        const nextItem: OutgoingMessageItem = {
          id: optimisticId,
          afterSeq: opts.afterSeq,
          requestId,
          text: trimmed,
          previewText,
          attachments: pendingImages,
          attachmentSignature: attachmentSig,
          timestamp: now,
          deliveryState: 'sending',
        };
        if (opts.existingFailedId) {
          updateOutgoing(prev =>
            prev.map(item => (item.id === opts.existingFailedId ? nextItem : item)),
          );
        } else {
          updateOutgoing(prev => [...prev, nextItem]);
        }
        onTurnStarted('正在发送…');
        onFlushUi();
      }

      onScrollToBottom();

      const ac = new AbortController();
      sendAbortRef.current = ac;

      try {
        let targetSessionId = currentSession.sessionId;
        if (currentSession.isDraft) {
          const fromDraftId = currentSession.sessionId;
          const chosenPreset = selectedPresetIdRef.current;
          const created = await client.createSession(
            {
              ...(currentSession.workspaceId
                ? { workspaceId: currentSession.workspaceId }
                : currentSession.cwd
                  ? { cwd: currentSession.cwd }
                  : {}),
              ...(chosenPreset ? { agentPreset: chosenPreset } : {}),
            },
            ac.signal,
          );
          if (capturedEpoch !== epochRef.current || ac.signal.aborted) return false;
          targetSessionId = created.sessionId;
          const materialized: SessionSummary = {
            sessionId: created.sessionId,
            cwd: created.cwd ?? currentSession.cwd,
            workspaceId: currentSession.workspaceId,
            agentPreset: created.agentPreset ?? chosenPreset,
            updatedAt: Date.now(),
            running: true,
            blank: false,
          };
          onSessionMaterialized(fromDraftId, materialized);
          if (contextLimit !== null) {
            const sel = activeModel ?? defaultModel;
            await client
              .setContextLimit({
                sessionId: targetSessionId,
                ...(sel ? { provider: sel.provider, model: sel.model } : {}),
                limit: contextLimit,
                signal: ac.signal,
              })
              .catch(() => {});
          }
        }

        if (capturedEpoch !== epochRef.current || ac.signal.aborted) return false;
        const res = await client.sendMessage({
          sessionId: targetSessionId,
          text: trimmed,
          ...(pendingImages.length > 0
            ? {
                images: pendingImages.map(img => ({
                  mediaType: img.mediaType,
                  data: img.data,
                  ...(img.name ? { name: img.name } : {}),
                })),
              }
            : {}),
          mode: preferences.defaultSendMode,
          requestId,
          clientTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          ...(activeModel ? { modelSelection: activeModel } : {}),
          signal: ac.signal,
        });
        if (capturedEpoch !== epochRef.current || ac.signal.aborted) return false;

        if (res.kind === 'command') {
          const cmdLabel = trimmed.split(/\s+/)[0] || res.commandId || '/command';
          const detailText =
            typeof (res as { message?: string }).message === 'string' &&
            (res as { message?: string }).message
              ? (res as { message?: string }).message!
              : '指令已执行完成';
          localCommandsRef.current = localCommandsRef.current.map(item =>
            item.id === cmdMsgId ? { ...item, text: `CMD::${trimmed}::ok::${detailText}` } : item,
          );
          onFlushUi();
          onToast(`已执行 ${cmdLabel}`);
          onSendResolved('command');
        } else {
          onSendResolved('prompt');
        }
        return true;
      } catch (err) {
        if (capturedEpoch !== epochRef.current || ac.signal.aborted) return false;
        const errMsg = err instanceof Error ? err.message : '发送失败';
        if (isSlashCmd) {
          localCommandsRef.current = localCommandsRef.current.map(item =>
            item.id === cmdMsgId ? { ...item, text: `CMD::${trimmed}::error::${errMsg}` } : item,
          );
        } else {
          // The stream may have already confirmed the write before HTTP failed.
          if (!outgoingRef.current.some(item => item.id === optimisticId)) return true;
          // P0-02: Keep failed message in chat list — NEVER overwrite composer's current input/attachments.
          updateOutgoing(prev =>
            prev.map(item =>
              item.id === optimisticId
                ? { ...item, deliveryState: 'failed', errorMessage: errMsg }
                : item,
            ),
          );
        }
        onFlushUi();
        onSendFailed();
        onSendError(errMsg);
        return false;
      } finally {
        if (capturedEpoch === epochRef.current) {
          sendingRef.current = false;
          setSending(false);
          onFlushUi();
        }
      }
    },
    [
      activeModel,
      client,
      contextLimit,
      defaultModel,
      onClearSendError,
      onFlushUi,
      onScrollToBottom,
      onSendError,
      onSendFailed,
      onSendResolved,
      onSessionMaterialized,
      onToast,
      onTurnStarted,
      preferences.defaultSendMode,
      selectedPresetIdRef,
      sessionScopeKey,
      updateOutgoing,
    ],
  );

  const retryFailedMessage = useCallback(
    async (failedId: string) => {
      const target = getFailedMessage(failedId);
      if (!target) return;
      await executeSend({
        text: target.text,
        afterSeq: target.afterSeq,
        images: target.attachments,
        existingFailedId: target.id,
        existingRequestId: target.requestId,
      });
    },
    [executeSend, getFailedMessage],
  );

  const handleStop = useCallback(async () => {
    if (stopping || sessionRef.current.isDraft) return;
    const capturedEpoch = epochRef.current;
    setStopping(true);
    try {
      await client.stopSession(sessionRef.current.sessionId);
      if (capturedEpoch !== epochRef.current) return;
      onToast('已请求停止');
    } catch (err) {
      if (capturedEpoch !== epochRef.current) return;
      onSendError(err instanceof Error ? err.message : '停止失败');
    } finally {
      if (capturedEpoch === epochRef.current) {
        setStopping(false);
      }
    }
  }, [client, onSendError, onToast, stopping]);

  return {
    sending,
    stopping,
    sendingRef,
    outgoingList,
    outgoingRef,
    localCommandsRef,
    markOutgoingSent,
    executeSend,
    retryFailedMessage,
    dismissFailedMessage,
    getFailedMessage,
    handleStop,
  };
}
