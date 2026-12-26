import { useCallback, useEffect, useRef, useState } from 'react';
import type { DshBridgeClient } from '../../../core/client.ts';
import type { NotificationDeduplicator } from '../../../core/notifications.ts';
import { getSessionTitle } from '../../../core/sync.ts';
import type {
  NotificationSettings,
  PendingInteraction,
  QuestionAnswerEntry,
  SessionSummary,
} from '../../../core/types.ts';
import { presentLocalNotification } from '../../../services/notifications.ts';
import type { InteractionCardState } from '../types.ts';

interface UseInteractionsOptions {
  client: DshBridgeClient;
  instanceId: string;
  session: SessionSummary;
  sessionScopeKey: string;
  dedup: NotificationDeduplicator;
  notificationSettings: NotificationSettings;
  onError: (msg: string) => void;
  onToast: (msg: string) => void;
}

export function useInteractions({
  client,
  instanceId,
  session,
  sessionScopeKey,
  dedup,
  notificationSettings,
  onError,
  onToast,
}: UseInteractionsOptions) {
  const [interactions, setInteractions] = useState<PendingInteraction[]>([]);
  const [cardStates, setCardStates] = useState<Record<string, InteractionCardState>>({});
  const [selectedAnswers, setSelectedAnswers] = useState<Record<string, Record<string, string[]>>>({});
  const [customAnswers, setCustomAnswers] = useState<Record<string, string>>({});

  const epochRef = useRef(0);
  const submittingIdsRef = useRef<Set<string>>(new Set());
  const resolvedIdsRef = useRef<Set<string>>(new Set());
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const notifSettingsRef = useRef(notificationSettings);
  notifSettingsRef.current = notificationSettings;

  // Complete reset on logical session switch (NOT on draft materialization when sessionScopeKey is stable).
  useEffect(() => {
    epochRef.current += 1;
    submittingIdsRef.current.clear();
    resolvedIdsRef.current.clear();
    setInteractions([]);
    setCardStates({});
    setSelectedAnswers({});
    setCustomAnswers({});
  }, [sessionScopeKey]);

  // Poll pending interactions for real sessions without overwriting submitting or resolved cards.
  useEffect(() => {
    if (session.isDraft) {
      setInteractions([]);
      return;
    }
    const capturedEpoch = epochRef.current;
    const ac = new AbortController();
    let cancelled = false;
    let inFlight = false;
    let pollTimer: ReturnType<typeof setTimeout> | null = null;

    const scheduleNext = () => {
      if (cancelled) return;
      pollTimer = setTimeout(() => void pollOnce(), 3_500);
    };

    const pollOnce = async () => {
      if (cancelled || inFlight || capturedEpoch !== epochRef.current) return;
      inFlight = true;
      try {
        const res = await client.interactions(session.sessionId, ac.signal);
        if (cancelled || capturedEpoch !== epochRef.current) return;
        const incoming = (res.items || []).filter(
          item => !resolvedIdsRef.current.has(item.interactionId),
        );
        const incomingById = new Map(incoming.map(item => [item.interactionId, item]));

        // Merge with existing list so currently-submitting cards are never clobbered by a poll response.
        setInteractions(prev => {
          const next: PendingInteraction[] = [];
          const seen = new Set<string>();
          for (const existing of prev) {
            if (resolvedIdsRef.current.has(existing.interactionId)) continue;
            if (submittingIdsRef.current.has(existing.interactionId)) {
              next.push(incomingById.get(existing.interactionId) ?? existing);
              seen.add(existing.interactionId);
            } else if (incomingById.has(existing.interactionId)) {
              next.push(incomingById.get(existing.interactionId)!);
              seen.add(existing.interactionId);
            }
          }
          for (const item of incoming) {
            if (!seen.has(item.interactionId)) {
              next.push(item);
            }
          }
          return next;
        });

        for (const item of incoming) {
          if (submittingIdsRef.current.has(item.interactionId)) continue;
          const note = dedup.evaluateInteraction(
            instanceId,
            session.sessionId,
            item,
            notifSettingsRef.current,
            Date.now(),
            getSessionTitle(sessionRef.current),
          );
          if (note) {
            void presentLocalNotification(note).catch(() => {});
          }
        }
      } catch {
        // Keep current cards until next poll.
      } finally {
        inFlight = false;
        scheduleNext();
      }
    };

    void pollOnce();

    return () => {
      cancelled = true;
      ac.abort();
      if (pollTimer) clearTimeout(pollTimer);
    };
  }, [client, dedup, instanceId, session.isDraft, session.sessionId]);

  const clearAnswersForInteraction = useCallback((interactionId: string) => {
    setSelectedAnswers(prev => {
      if (!(interactionId in prev)) return prev;
      const next = { ...prev };
      delete next[interactionId];
      return next;
    });
    setCustomAnswers(prev => {
      const prefix = `${interactionId}:`;
      let changed = false;
      const next: Record<string, string> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (k.startsWith(prefix)) {
          changed = true;
        } else {
          next[k] = v;
        }
      }
      return changed ? next : prev;
    });
  }, []);

  const handleApproval = useCallback(
    async (interactionId: string, outcome: 'allowed-once' | 'rejected') => {
      if (submittingIdsRef.current.has(interactionId) || resolvedIdsRef.current.has(interactionId)) {
        return;
      }
      const capturedEpoch = epochRef.current;
      submittingIdsRef.current.add(interactionId);
      setCardStates(prev => ({
        ...prev,
        [interactionId]: { status: 'submitting', submittingAction: outcome },
      }));
      try {
        await client.respondApproval({
          sessionId: sessionRef.current.sessionId,
          interactionId,
          outcome,
        });
        if (capturedEpoch !== epochRef.current) return;
        submittingIdsRef.current.delete(interactionId);
        resolvedIdsRef.current.add(interactionId);
        setCardStates(prev => ({
          ...prev,
          [interactionId]: { status: 'resolved' },
        }));
        setInteractions(prev => prev.filter(item => item.interactionId !== interactionId));
        onToast(outcome === 'allowed-once' ? '已允许执行' : '已拒绝操作');
      } catch (err) {
        if (capturedEpoch !== epochRef.current) return;
        submittingIdsRef.current.delete(interactionId);
        const msg = err instanceof Error ? err.message : '审批回复失败，请重试';
        setCardStates(prev => ({
          ...prev,
          [interactionId]: { status: 'failed', error: msg },
        }));
        onError(msg);
      }
    },
    [client, onError, onToast],
  );

  const toggleQuestionOption = useCallback(
    (interactionId: string, questionId: string, label: string, multiSelect?: boolean) => {
      if (submittingIdsRef.current.has(interactionId)) return;
      setSelectedAnswers(prev => {
        const forInteraction = prev[interactionId] ?? {};
        const current = forInteraction[questionId] ?? [];
        const next = multiSelect
          ? current.includes(label)
            ? current.filter(x => x !== label)
            : [...current, label]
          : current.includes(label)
            ? []
            : [label];
        return {
          ...prev,
          [interactionId]: { ...forInteraction, [questionId]: next },
        };
      });
    },
    [],
  );

  const setCustomAnswer = useCallback((interactionId: string, questionId: string, value: string) => {
    if (submittingIdsRef.current.has(interactionId)) return;
    setCustomAnswers(prev => ({ ...prev, [`${interactionId}:${questionId}`]: value }));
  }, []);

  const handleQuestionSubmit = useCallback(
    async (
      interaction: PendingInteraction,
    ): Promise<{ ok: boolean; firstUnansweredQuestionId?: string }> => {
      const id = interaction.interactionId;
      if (submittingIdsRef.current.has(id) || resolvedIdsRef.current.has(id)) {
        return { ok: false };
      }
      const questions = interaction.questions || [];
      if (!questions.length) return { ok: false };

      const forInteraction = selectedAnswers[id] ?? {};
      const answers: QuestionAnswerEntry[] = questions.map(q => {
        const custom = customAnswers[`${id}:${q.id}`]?.trim();
        return {
          id: q.id,
          selected: forInteraction[q.id] ?? [],
          ...(custom ? { custom } : {}),
        };
      });
      const firstUnanswered = answers.find(a => a.selected.length === 0 && !a.custom);
      if (firstUnanswered) {
        setCardStates(prev => ({
          ...prev,
          [id]: { status: 'failed', error: '请先选择或填写每一题的回答' },
        }));
        return { ok: false, firstUnansweredQuestionId: firstUnanswered.id };
      }

      const capturedEpoch = epochRef.current;
      submittingIdsRef.current.add(id);
      setCardStates(prev => ({
        ...prev,
        [id]: { status: 'submitting', submittingAction: 'submit' },
      }));
      try {
        await client.respondQuestion({
          sessionId: sessionRef.current.sessionId,
          interactionId: id,
          answers,
        });
        if (capturedEpoch !== epochRef.current) return { ok: false };
        submittingIdsRef.current.delete(id);
        resolvedIdsRef.current.add(id);
        setCardStates(prev => ({
          ...prev,
          [id]: { status: 'resolved' },
        }));
        setInteractions(prev => prev.filter(item => item.interactionId !== id));
        clearAnswersForInteraction(id);
        onToast('已提交回答');
        return { ok: true };
      } catch (err) {
        if (capturedEpoch !== epochRef.current) return { ok: false };
        submittingIdsRef.current.delete(id);
        const msg = err instanceof Error ? err.message : '回答提交失败，请重试';
        setCardStates(prev => ({
          ...prev,
          [id]: { status: 'failed', error: msg },
        }));
        onError(msg);
        return { ok: false };
      }
    },
    [clearAnswersForInteraction, client, customAnswers, onError, onToast, selectedAnswers],
  );

  return {
    interactions,
    cardStates,
    selectedAnswers,
    customAnswers,
    handleApproval,
    toggleQuestionOption,
    setCustomAnswer,
    handleQuestionSubmit,
  };
}
