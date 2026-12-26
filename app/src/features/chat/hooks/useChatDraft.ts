import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { loadDraft, saveDraft } from '../../../services/secureStore.ts';

const DRAFT_SAVE_DEBOUNCE_MS = 400;

// Serialize writes per draftKey to prevent concurrent saveDraft calls from overwriting newer content.
const draftWriteChains = new Map<string, Promise<void>>();

function enqueueDraftWrite(draftKey: string, text: string): Promise<void> {
  const prev = draftWriteChains.get(draftKey) ?? Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(() => saveDraft(draftKey, text))
    .catch(() => {});
  draftWriteChains.set(draftKey, next);
  void next.finally(() => {
    if (draftWriteChains.get(draftKey) === next) {
      draftWriteChains.delete(draftKey);
    }
  });
  return next;
}

export interface UseChatDraftResult {
  input: string;
  cursorPos: number;
  cursorPosRef: React.MutableRefObject<number>;
  setInputUser: (value: string, nextCursor?: number) => void;
  updateInputUser: (updater: (prev: string) => { text: string; cursor?: number }) => void;
  clearInputImmediate: () => void;
  setCursorPos: (pos: number) => void;
  flushDraftNow: () => void;
}

export function useChatDraft(draftKey: string, scope: string): UseChatDraftResult {
  const [input, setInput] = useState('');
  const [cursorPos, setCursorPosState] = useState(0);
  const cursorPosRef = useRef(0);

  const activeKeyRef = useRef(draftKey);
  const scopeRef = useRef(scope);
  const latestTextRef = useRef('');
  const dirtyRef = useRef(false);
  const editVersionRef = useRef(0);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const setCursorPos = useCallback((pos: number) => {
    cursorPosRef.current = pos;
    setCursorPosState(pos);
  }, []);

  const flushPendingForKey = useCallback((key: string, text: string, force = false) => {
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (!force && !dirtyRef.current) return;
    dirtyRef.current = false;
    void enqueueDraftWrite(key, text);
  }, []);

  const scheduleSave = useCallback((key: string, text: string) => {
    dirtyRef.current = true;
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
    }
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      if (activeKeyRef.current !== key) return;
      dirtyRef.current = false;
      void enqueueDraftWrite(key, latestTextRef.current);
    }, DRAFT_SAVE_DEBOUNCE_MS);
  }, []);

  // Load draft for current draftKey; never overwrite if user already started editing.
  useEffect(() => {
    const prevKey = activeKeyRef.current;
    if (prevKey !== draftKey) {
      flushPendingForKey(prevKey, latestTextRef.current);
      activeKeyRef.current = draftKey;
      // A draft can become a server session while the user types the next message.
      if (scope === scopeRef.current) {
        void enqueueDraftWrite(prevKey, '');
        void enqueueDraftWrite(draftKey, latestTextRef.current);
        return () => flushPendingForKey(draftKey, latestTextRef.current);
      }
      scopeRef.current = scope;
      latestTextRef.current = '';
      dirtyRef.current = false;
      editVersionRef.current = 0;
      setInput('');
      cursorPosRef.current = 0;
      setCursorPosState(0);
    }

    let active = true;
    const loadVersion = editVersionRef.current;
    void loadDraft(draftKey)
      .then(saved => {
        if (!active) return;
        if (activeKeyRef.current !== draftKey) return;
        if (editVersionRef.current !== loadVersion) return;
        latestTextRef.current = saved;
        setInput(saved);
        cursorPosRef.current = saved.length;
        setCursorPosState(saved.length);
      })
      .catch(() => {});

    return () => {
      active = false;
      flushPendingForKey(draftKey, latestTextRef.current);
    };
  }, [draftKey, scope, flushPendingForKey]);

  // Flush pending draft immediately when app goes to background or inactive.
  useEffect(() => {
    const sub = AppState.addEventListener('change', nextState => {
      if (nextState !== 'active') {
        flushPendingForKey(activeKeyRef.current, latestTextRef.current);
      }
    });
    return () => sub.remove();
  }, [flushPendingForKey]);

  const setInputUser = useCallback(
    (value: string, nextCursor?: number) => {
      editVersionRef.current += 1;
      latestTextRef.current = value;
      setInput(value);
      const pos = nextCursor !== undefined ? nextCursor : value.length;
      cursorPosRef.current = pos;
      setCursorPosState(pos);
      scheduleSave(activeKeyRef.current, value);
    },
    [scheduleSave],
  );

  const updateInputUser = useCallback(
    (updater: (prev: string) => { text: string; cursor?: number }) => {
      editVersionRef.current += 1;
      setInput(prev => {
        const res = updater(prev);
        latestTextRef.current = res.text;
        const pos = res.cursor !== undefined ? res.cursor : res.text.length;
        cursorPosRef.current = pos;
        setCursorPosState(pos);
        scheduleSave(activeKeyRef.current, res.text);
        return res.text;
      });
    },
    [scheduleSave],
  );

  const clearInputImmediate = useCallback(() => {
    editVersionRef.current += 1;
    latestTextRef.current = '';
    setInput('');
    cursorPosRef.current = 0;
    setCursorPosState(0);
    flushPendingForKey(activeKeyRef.current, '', true);
  }, [flushPendingForKey]);

  const flushDraftNow = useCallback(() => {
    flushPendingForKey(activeKeyRef.current, latestTextRef.current);
  }, [flushPendingForKey]);

  return {
    input,
    cursorPos,
    cursorPosRef,
    setInputUser,
    updateInputUser,
    clearInputImmediate,
    setCursorPos,
    flushDraftNow,
  };
}
