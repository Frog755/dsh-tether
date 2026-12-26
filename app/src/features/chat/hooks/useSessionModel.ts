import { isCurrentChoice } from '../../../core/chatPresentation.ts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DshBridgeClient } from '../../../core/client.ts';
import { formatContextLimit } from '../../../core/sync.ts';
import type { ModelInfo, ModelSelection, ProviderModels, SessionSummary } from '../../../core/types.ts';
import { getCachedHostModels, setCachedHostModels } from '../messageCache.ts';
import { formatEffortLabel } from '../../../core/reasoningEffort.ts';

interface UseSessionModelOptions {
  client: DshBridgeClient;
  instanceId: string;
  session: SessionSummary;
  sessionScopeKey: string;
  initialModel?: ModelSelection;
  cachedProviders: ProviderModels[];
  cachedDefaultModel: ModelSelection | null;
  onError: (msg: string) => void;
  onToast: (msg: string) => void;
}

export function useSessionModel({
  client,
  instanceId,
  session,
  sessionScopeKey,
  initialModel,
  cachedProviders,
  cachedDefaultModel,
  onError,
  onToast,
}: UseSessionModelOptions) {
  const [providers, setProviders] = useState<ProviderModels[]>(cachedProviders);
  const [defaultModel, setDefaultModel] = useState<ModelSelection | null>(cachedDefaultModel);
  // A session reopened from the drawer can already have a non-default model.
  // Seed once per logical chat so fresh summary objects cannot reset a choice.
  const seed = useMemo<ModelSelection | null>(() => {
    if (initialModel) return initialModel;
    const model = session.projections?.values?.model;
    if (!model?.provider || !model.model) return null;
    return { provider: model.provider, model: model.model, reasoningEffort: model.reasoningEffort };
  }, [initialModel, sessionScopeKey]);
  const [activeModel, setActiveModel] = useState<ModelSelection | null>(seed);
  const [contextLimit, setContextLimit] = useState<number | null>(null);
  const [declaredContextWindow, setDeclaredContextWindow] = useState<number | null>(null);

  const epochRef = useRef(0);
  const modelSelectSeqRef = useRef(0);
  const contextLimitSeqRef = useRef(0);
  const modelSelectAbortRef = useRef<AbortController | null>(null);
  const contextSetAbortRef = useRef<AbortController | null>(null);
  const confirmedModel = useRef<ModelSelection | null>(seed);
  const [modelPending, setModelPending] = useState(false);
  const [failedSelection, setFailedSelection] = useState<{
    selection: ModelSelection | null;
    reason: string;
  } | null>(null);
  const contextLimitRef = useRef<number | null>(contextLimit);
  contextLimitRef.current = contextLimit;

  // Reset per-session model & context limit state only when logical session scope changes.
  useEffect(() => {
    epochRef.current += 1;
    modelSelectSeqRef.current += 1;
    contextLimitSeqRef.current += 1;
    modelSelectAbortRef.current?.abort();
    modelSelectAbortRef.current = null;
    contextSetAbortRef.current?.abort();
    contextSetAbortRef.current = null;
    confirmedModel.current = seed;
    setActiveModel(confirmedModel.current);
    setModelPending(false);
    setFailedSelection(null);
    setContextLimit(null);
    setDeclaredContextWindow(null);
    return () => {
      epochRef.current++;
      modelSelectAbortRef.current?.abort();
      contextSetAbortRef.current?.abort();
    };
  }, [seed, sessionScopeKey]);

  // Sync host providers / default model cache when instance changes.
  useEffect(() => {
    const cached = getCachedHostModels(instanceId);
    if (cached) {
      setProviders(cached.providers);
      setDefaultModel(cached.defaultSelection);
      return;
    }
    if (cachedProviders.length > 0) {
      setProviders(cachedProviders);
      setDefaultModel(cachedDefaultModel);
    }
    const ac = new AbortController();
    let cancelled = false;
    const timer = setTimeout(
      () => {
        if (cancelled) return;
        void client
          .models(ac.signal)
          .then(res => {
            if (cancelled) return;
            const provs = res.providers || [];
            const defSel = res.defaultSelection || null;
            setCachedHostModels(instanceId, provs, defSel);
            setProviders(provs);
            setDefaultModel(defSel);
          })
          .catch(() => {});
      },
      session.isDraft ? 0 : 280,
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
      ac.abort();
    };
  }, [cachedDefaultModel, cachedProviders, client, instanceId, session.isDraft]);

  const effectiveModel = useMemo<ModelSelection | null>(
    () => activeModel ?? defaultModel,
    [activeModel, defaultModel],
  );

  const effectiveModelInfo = useMemo<ModelInfo | null>(() => {
    if (!effectiveModel) return null;
    for (const p of providers) {
      const m = p.models.find(
        item => item.provider === effectiveModel.provider && item.id === effectiveModel.model,
      );
      if (m) return m;
    }
    return null;
  }, [effectiveModel, providers]);

  const activeModelLabel = useMemo(() => {
    if (!effectiveModel) return '模型';
    if (effectiveModelInfo?.name) return effectiveModelInfo.name;
    // Strip verbose provider prefix if present in model ID for compact display.
    const parts = effectiveModel.model.split('/');
    return parts[parts.length - 1] || effectiveModel.model;
  }, [effectiveModel, effectiveModelInfo]);

  // P1-18: Resolve effective model first, then read its own reasoningEffort only if supported.
  const effectiveReasoningEffort = useMemo<string | undefined>(() => {
    if (!effectiveModel) return undefined;
    const effort = effectiveModel.reasoningEffort;
    if (!effort) return undefined;
    // If provider metadata explicitly lists reasoningEfforts and it's empty, do not show stale effort.
    if (
      effectiveModelInfo &&
      Array.isArray(effectiveModelInfo.reasoningEfforts) &&
      effectiveModelInfo.reasoningEfforts.length === 0
    ) {
      return undefined;
    }
    return effort;
  }, [effectiveModel, effectiveModelInfo]);

  // Fetch per-session context window limit whenever session or effective model changes.
  useEffect(() => {
    const sel = effectiveModel;
    const capturedEpoch = epochRef.current;
    const capturedSeq = contextLimitSeqRef.current;
    const ac = new AbortController();
    let alive = true;

    if (session.isDraft) {
      if (!sel) return;
      void client
        .getContextLimit(session.sessionId, sel, ac.signal)
        .then(res => {
          if (!alive || capturedEpoch !== epochRef.current || capturedSeq !== contextLimitSeqRef.current) return;
          setDeclaredContextWindow(res.declared ?? null);
        })
        .catch(() => {});
      return () => {
        alive = false;
        ac.abort();
      };
    }

    void client
      .getContextLimit(session.sessionId, sel, ac.signal)
      .then(res => {
        if (!alive || capturedEpoch !== epochRef.current || capturedSeq !== contextLimitSeqRef.current) return;
        setContextLimit(res.limit ?? null);
        setDeclaredContextWindow(res.declared ?? null);
      })
      .catch(() => {
        if (!alive || capturedEpoch !== epochRef.current || capturedSeq !== contextLimitSeqRef.current) return;
        setContextLimit(null);
      });

    return () => {
      alive = false;
      ac.abort();
    };
  }, [client, effectiveModel, session.isDraft, session.sessionId]);

  // P1-05: Consecutive context limit changes are versioned and abort stale requests.
  const handleSelectContextLimit = useCallback(
    async (nextLimit: number | null) => {
      const sel = effectiveModel;
      const capturedEpoch = epochRef.current;
      const seq = ++contextLimitSeqRef.current;
      contextSetAbortRef.current?.abort();

      if (session.isDraft) {
        setContextLimit(nextLimit);
        onToast(
          nextLimit
            ? `当前会话上下文上限：${formatContextLimit(nextLimit)}`
            : '已恢复模型默认上下文',
        );
        return;
      }

      const prev = contextLimitRef.current;
      setContextLimit(nextLimit);
      const ac = new AbortController();
      contextSetAbortRef.current = ac;
      try {
        const res = await client.setContextLimit({
          sessionId: session.sessionId,
          ...(sel ? { provider: sel.provider, model: sel.model } : {}),
          limit: nextLimit,
          signal: ac.signal,
        });
        if (capturedEpoch !== epochRef.current || contextLimitSeqRef.current !== seq) return;
        setContextLimit(res.limit ?? null);
        if (res.declared !== undefined) setDeclaredContextWindow(res.declared ?? null);
        onToast(
          res.limit
            ? `当前会话上下文上限：${formatContextLimit(res.limit)}`
            : '已恢复模型默认上下文',
        );
      } catch (err) {
        if (capturedEpoch !== epochRef.current || contextLimitSeqRef.current !== seq) return;
        if (ac.signal.aborted) return;
        setContextLimit(prev);
        onError(err instanceof Error ? err.message : '设置上下文上限失败');
      }
    },
    [client, effectiveModel, onError, onToast, session.isDraft, session.sessionId],
  );

  const handleSelectModel = useCallback(
    async (next: ModelSelection | null) => {
      const capturedEpoch = epochRef.current;
      const seq = ++modelSelectSeqRef.current;
      modelSelectAbortRef.current?.abort();

      setFailedSelection(null);
      const target = next ?? defaultModel;
      setModelPending(Boolean(target && !session.isDraft));
      if (!target) {
        confirmedModel.current = null;
        setActiveModel(null);
        onToast('已恢复默认模型');
        return;
      }

      if (session.isDraft) {
        confirmedModel.current = next;
        setActiveModel(next === null ? null : target);
        const eff = formatEffortLabel(target.reasoningEffort);
        onToast(next === null ? '已恢复默认模型' : `已选择：${target.model}${eff ? ` · ${eff}` : ''}`);
        return;
      }

      setActiveModel(next === null ? null : target);
      const ac = new AbortController();
      modelSelectAbortRef.current = ac;
      try {
        const res = await client.selectModel(
          { sessionId: session.sessionId, ...target },
          ac.signal,
        );
        if (!isCurrentChoice(capturedEpoch, seq, epochRef.current, modelSelectSeqRef.current)) return;
        const merged: ModelSelection = {
          ...res.selected,
          ...(target.reasoningEffort ? { reasoningEffort: target.reasoningEffort } : {}),
        };
        confirmedModel.current = next === null ? null : merged;
        setActiveModel(confirmedModel.current);
        setModelPending(false);
        const eff = formatEffortLabel(merged.reasoningEffort);
        onToast(next === null ? '已恢复默认模型' : `已切换：${merged.model}${eff ? ` · ${eff}` : ''}`);
      } catch (err) {
        if (!isCurrentChoice(capturedEpoch, seq, epochRef.current, modelSelectSeqRef.current)) return;
        if (ac.signal.aborted) return;
        setActiveModel(confirmedModel.current);
        setModelPending(false);
        const msg = err instanceof Error ? err.message : '切换模型失败';
        setFailedSelection({ selection: next, reason: msg });
        onToast('模型切换失败，已恢复原选择');
      }
    },
    [client, defaultModel, onToast, session.isDraft, session.sessionId],
  );

  return {
    providers,
    defaultModel,
    activeModel,
    effectiveModel,
    activeModelLabel,
    effectiveReasoningEffort,
    contextLimit,
    declaredContextWindow,
    modelPending,
    failedSelection,
    handleSelectModel,
    handleSelectContextLimit,
  };
}
