import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import * as Clipboard from 'expo-clipboard';
import * as SecureStore from 'expo-secure-store';
import type { DshBridgeClient } from '../core/client.ts';
import { pathBasename } from '../core/sync.ts';
import {
  analyzePasteText,
  applyTerminalModifiers,
  clampTerminalFontSize,
  DEFAULT_TERMINAL_FONT_SIZE,
  DEFAULT_TERMINAL_PREFS,
  getModifierReleaseToast,
  getTerminalStatusLabel,
  hasActiveModifiers,
  isTerminalInputReady,
  MAX_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
  nextModifierOnLongPress,
  nextModifierOnTap,
  parseTerminalBridgeMessage,
  resolveModifierReleaseReason,
  resolveTerminalStatusDot,
  resolveTerminalStatusTone,
  sanitizeTerminalPrefs,
  splitInputIntoChunks,
  TerminalWriteQueue,
  type ExtraKeySpec,
  type ModifierKey,
  type ModifierMode,
  type PasteAnalysis,
  type TerminalConnectionPhase,
  type TerminalModifierLifecycleSnapshot,
  type TerminalPrefs,
  type TerminalWriteResult,
} from '../core/terminalKeys.ts';
import type { SessionSummary, TerminalInfo } from '../core/types.ts';
import { buildTerminalHtml, getTerminalPalette } from '../services/terminalHtml.ts';
import type { AppTheme } from '../theme.ts';
import { DshIcon } from '../components/DshIcon.tsx';
import { StatusDot } from '../components/StatusIndicator.tsx';
import { TerminalConfirmOverlay } from '../components/TerminalConfirmOverlay.tsx';
import { TerminalExtraKeys } from '../components/TerminalExtraKeys.tsx';
import {
  TerminalMenuOverlay,
  type AnchorRect,
  type TerminalMenuAction,
} from '../components/TerminalMenuOverlay.tsx';

interface Props {
  theme: AppTheme;
  session: SessionSummary;
  client: DshBridgeClient;
  onBack: () => void;
  hostLabel?: string;
}

const TERMINAL_PREFS_KEY = 'dsh_terminal_prefs_v1';
const OUTPUT_FLUSH_MS = 24;
const OUTPUT_IMMEDIATE_FLUSH_BYTES = 32_768;
const RESIZE_DEBOUNCE_MS = 80;
const PREFS_SAVE_DEBOUNCE_MS = 400;

interface PendingPasteState {
  text: string;
  analysis: PasteAnalysis;
}

export function TerminalScreen({ theme, session, client, onBack, hostLabel }: Props) {
  const insets = useSafeAreaInsets();
  const [terminals, setTerminals] = useState<TerminalInfo[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [attachmentId, setAttachmentId] = useState<string | null>(null);
  const [phase, setPhase] = useState<TerminalConnectionPhase>('connecting');
  const [isWritable, setIsWritable] = useState(true);
  const [error, setError] = useState('');
  const [dims, setDims] = useState<{ cols: number; rows: number } | null>(null);

  // Persisted terminal preferences (independent from chat typography).
  const [fontSize, setFontSize] = useState(DEFAULT_TERMINAL_PREFS.fontSize);
  const [keyPage, setKeyPage] = useState(DEFAULT_TERMINAL_PREFS.keyPage);
  const [compactKeys, setCompactKeys] = useState(DEFAULT_TERMINAL_PREFS.compactKeys);
  const [hapticsEnabled, setHapticsEnabled] = useState(DEFAULT_TERMINAL_PREFS.hapticsEnabled);
  const [prefsLoaded, setPrefsLoaded] = useState(false);

  // Modifier and UI interaction states.
  const [ctrlMode, setCtrlMode] = useState<ModifierMode>('off');
  const [altMode, setAltMode] = useState<ModifierMode>('off');
  const [extraKeysResetNonce, setExtraKeysResetNonce] = useState(0);
  const [webReady, setWebReady] = useState(false);
  const [webViewKey, setWebViewKey] = useState(0);
  const [atBottom, setAtBottom] = useState(true);
  const [isAlternate, setIsAlternate] = useState(false);
  const [hasSelection, setHasSelection] = useState(false);
  const [keyboardHeight, setKeyboardHeight] = useState(0);
  const [reconnectNonce, setReconnectNonce] = useState(0);
  const [busyAction, setBusyAction] = useState(false);
  const [toast, setToast] = useState('');
  const [fontHud, setFontHud] = useState<number | null>(null);

  // Overlays (non-native in-tree).
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuAnchor, setMenuAnchor] = useState<AnchorRect | null>(null);
  const [pendingPaste, setPendingPaste] = useState<PendingPasteState | null>(null);
  const [pasteSubmitting, setPasteSubmitting] = useState(false);
  const [pendingCloseTarget, setPendingCloseTarget] = useState<TerminalInfo | null>(null);
  const [closeSubmitting, setCloseSubmitting] = useState(false);

  const webRef = useRef<WebView>(null);
  const menuBtnRef = useRef<View>(null);
  const writeQueueRef = useRef(new TerminalWriteQueue());
  const scopeEpochRef = useRef(0);
  const bootstrapAbortRef = useRef<AbortController | null>(null);
  const attachmentRef = useRef<string | null>(null);
  const activeIdRef = useRef<string | null>(null);
  const isInputReadyRef = useRef(false);
  const phaseRef = useRef<TerminalConnectionPhase>('connecting');
  const isWritableRef = useRef(true);
  const activeTerminalRef = useRef<TerminalInfo | null>(null);
  const terminalsRef = useRef<TerminalInfo[]>([]);
  const ctrlRef = useRef<ModifierMode>('off');
  const altRef = useRef<ModifierMode>('off');
  const modifierLifecycleRef = useRef<TerminalModifierLifecycleSnapshot | null>(null);
  const latestDimsRef = useRef<{ cols: number; rows: number } | null>(null);
  const lastSentResizeRef = useRef<{
    terminalId: string;
    attachmentId: string;
    cols: number;
    rows: number;
  } | null>(null);
  const resizeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const outputBufferRef = useRef('');
  const outputFlushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fontHudTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prefsSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestPrefsRef = useRef<TerminalPrefs>(DEFAULT_TERMINAL_PREFS);
  const prefsDirtyRef = useRef(false);

  const activeTerminal = useMemo(
    () => terminals.find(t => t.id === activeId) ?? null,
    [activeId, terminals],
  );

  const isInputReady = useMemo(
    () => isTerminalInputReady(phase, activeTerminal, attachmentId, isWritable),
    [activeTerminal, attachmentId, isWritable, phase],
  );

  attachmentRef.current = attachmentId;
  activeIdRef.current = activeId;
  isInputReadyRef.current = isInputReady;
  phaseRef.current = phase;
  isWritableRef.current = isWritable;
  activeTerminalRef.current = activeTerminal;
  terminalsRef.current = terminals;
  latestPrefsRef.current = { fontSize, keyPage, compactKeys, hapticsEnabled };

  const keyboardVisible = keyboardHeight > 0;
  const terminalPalette = useMemo(() => getTerminalPalette(theme.mode), [theme.mode]);
  const initialModeRef = useRef(theme.mode);
  const html = useMemo(() => buildTerminalHtml(DEFAULT_TERMINAL_FONT_SIZE, initialModeRef.current), []);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(''), 2000);
  }, []);

  const showFontHud = useCallback((px: number) => {
    setFontHud(px);
    if (fontHudTimerRef.current) clearTimeout(fontHudTimerRef.current);
    fontHudTimerRef.current = setTimeout(() => setFontHud(null), 1100);
  }, []);

  const injectTerm = useCallback((js: string) => {
    webRef.current?.injectJavaScript(`${js}; true;`);
  }, []);

  const clearOutputBuffer = useCallback(() => {
    outputBufferRef.current = '';
    if (outputFlushTimerRef.current) {
      clearTimeout(outputFlushTimerRef.current);
      outputFlushTimerRef.current = null;
    }
  }, []);

  const flushOutputBuffer = useCallback(() => {
    if (outputFlushTimerRef.current) {
      clearTimeout(outputFlushTimerRef.current);
      outputFlushTimerRef.current = null;
    }
    const chunk = outputBufferRef.current;
    if (!chunk) return;
    outputBufferRef.current = '';
    injectTerm(`window.__dshTerm && window.__dshTerm.append(${JSON.stringify(chunk)})`);
  }, [injectTerm]);

  const enqueueOutputChunk = useCallback(
    (data: string) => {
      if (!data) return;
      outputBufferRef.current += data;
      if (outputBufferRef.current.length >= OUTPUT_IMMEDIATE_FLUSH_BYTES) {
        flushOutputBuffer();
        return;
      }
      if (!outputFlushTimerRef.current) {
        outputFlushTimerRef.current = setTimeout(flushOutputBuffer, OUTPUT_FLUSH_MS);
      }
    },
    [flushOutputBuffer],
  );

  const setCtrlModeSync = useCallback((next: ModifierMode) => {
    ctrlRef.current = next;
    setCtrlMode(next);
  }, []);

  const setAltModeSync = useCallback((next: ModifierMode) => {
    altRef.current = next;
    setAltMode(next);
  }, []);

  const resetModifiers = useCallback(
    (reasonToast?: string): boolean => {
      const hadActive = hasActiveModifiers(ctrlRef.current, altRef.current);
      ctrlRef.current = 'off';
      altRef.current = 'off';
      setCtrlMode('off');
      setAltMode('off');
      setExtraKeysResetNonce(n => n + 1);
      if (hadActive && reasonToast) {
        showToast(reasonToast);
      }
      return hadActive;
    },
    [showToast],
  );

  const handleClearModifiers = useCallback(() => {
    resetModifiers('已解除全部修饰键');
  }, [resetModifiers]);

  // Safety invariant: always release armed/locked modifiers on terminal switch,
  // disconnect, process exit, or read-only transition so stale modifiers never misfire.
  useEffect(() => {
    const nextSnapshot: TerminalModifierLifecycleSnapshot = {
      sessionId: session.sessionId,
      terminalId: activeId,
      attachmentId,
      phase,
      terminalState: activeTerminal?.state ?? null,
      writable: isWritable,
    };
    const prevSnapshot = modifierLifecycleRef.current;
    modifierLifecycleRef.current = nextSnapshot;

    const releaseReason = resolveModifierReleaseReason(prevSnapshot, nextSnapshot);
    if (releaseReason) {
      resetModifiers(getModifierReleaseToast(releaseReason));
    }
  }, [
    activeId,
    activeTerminal?.state,
    attachmentId,
    isWritable,
    phase,
    resetModifiers,
    session.sessionId,
  ]);

  // Load persisted terminal preferences once on mount.
  useEffect(() => {
    let active = true;
    void SecureStore.getItemAsync(TERMINAL_PREFS_KEY)
      .then(raw => {
        if (!active) return;
        if (raw) {
          try {
            const parsed = sanitizeTerminalPrefs(JSON.parse(raw));
            setFontSize(parsed.fontSize);
            setKeyPage(parsed.keyPage);
            setCompactKeys(parsed.compactKeys);
            setHapticsEnabled(parsed.hapticsEnabled);
          } catch {
            // Keep defaults on malformed JSON.
          }
        }
        setPrefsLoaded(true);
      })
      .catch(() => {
        if (active) setPrefsLoaded(true);
      });
    return () => {
      active = false;
    };
  }, []);

  // Debounced persistence of terminal preferences, flushed on unmount.
  useEffect(() => {
    if (!prefsLoaded) return;
    prefsDirtyRef.current = true;
    if (prefsSaveTimerRef.current) clearTimeout(prefsSaveTimerRef.current);
    prefsSaveTimerRef.current = setTimeout(() => {
      prefsSaveTimerRef.current = null;
      prefsDirtyRef.current = false;
      void SecureStore.setItemAsync(
        TERMINAL_PREFS_KEY,
        JSON.stringify(latestPrefsRef.current),
      ).catch(() => {});
    }, PREFS_SAVE_DEBOUNCE_MS);
  }, [compactKeys, fontSize, hapticsEnabled, keyPage, prefsLoaded]);

  useEffect(() => {
    const queue = writeQueueRef.current;
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      if (fontHudTimerRef.current) clearTimeout(fontHudTimerRef.current);
      if (resizeTimerRef.current) clearTimeout(resizeTimerRef.current);
      if (outputFlushTimerRef.current) clearTimeout(outputFlushTimerRef.current);
      if (prefsSaveTimerRef.current) clearTimeout(prefsSaveTimerRef.current);
      if (prefsDirtyRef.current) {
        prefsDirtyRef.current = false;
        void SecureStore.setItemAsync(
          TERMINAL_PREFS_KEY,
          JSON.stringify(latestPrefsRef.current),
        ).catch(() => {});
      }
      bootstrapAbortRef.current?.abort();
      queue.clearAll('终端页面已关闭');
    };
  }, []);

  // Push live theme and persisted font size into xterm.js without reloading WebView.
  useEffect(() => {
    if (!webReady) return;
    injectTerm(`window.__dshTerm && window.__dshTerm.setTheme(${JSON.stringify(theme.mode)})`);
  }, [injectTerm, theme.mode, webReady]);

  useEffect(() => {
    if (!webReady) return;
    injectTerm(`window.__dshTerm && window.__dshTerm.setFontSize(${fontSize})`);
  }, [fontSize, injectTerm, webReady]);

  // Synchronize WebView stdin gate with connection & modal state.
  const hasOverlayOpen = menuOpen || pendingPaste !== null || pendingCloseTarget !== null;
  const webViewAcceptsInput = isInputReady && !hasOverlayOpen;
  useEffect(() => {
    if (!webReady) return;
    injectTerm(
      `window.__dshTerm && window.__dshTerm.setInputEnabled(${webViewAcceptsInput ? 'true' : 'false'})`,
    );
  }, [injectTerm, webReady, webViewAcceptsInput]);

  // Synchronize soft keyboard height and coalesce WebView re-fit.
  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    let fitTimer: ReturnType<typeof setTimeout> | null = null;

    const triggerRefit = () => {
      if (fitTimer) clearTimeout(fitTimer);
      fitTimer = setTimeout(() => {
        fitTimer = null;
        injectTerm('window.__dshTerm && window.__dshTerm.fit(false)');
      }, 140);
    };

    const showSub = Keyboard.addListener(showEvent, e => {
      const h = e?.endCoordinates?.height ?? 0;
      setKeyboardHeight(h > 0 ? h : 260);
      triggerRefit();
    });
    const hideSub = Keyboard.addListener(hideEvent, () => {
      setKeyboardHeight(0);
      triggerRefit();
    });

    return () => {
      if (fitTimer) clearTimeout(fitTimer);
      showSub.remove();
      hideSub.remove();
    };
  }, [injectTerm]);

  const sendResize = useCallback(
    (
      cols: number,
      rows: number,
      opts?: { immediate?: boolean; targetTerminalId?: string | null; targetAttachmentId?: string | null },
    ) => {
      const tid = opts?.targetTerminalId ?? activeIdRef.current;
      const aid = opts?.targetAttachmentId ?? attachmentRef.current;
      if (!tid || !aid) return;

      const last = lastSentResizeRef.current;
      if (
        last &&
        last.terminalId === tid &&
        last.attachmentId === aid &&
        last.cols === cols &&
        last.rows === rows
      ) {
        return;
      }

      const dispatch = () => {
        const curTid = opts?.targetTerminalId ?? activeIdRef.current;
        const curAid = opts?.targetAttachmentId ?? attachmentRef.current;
        if (!curTid || !curAid || curTid !== tid || curAid !== aid) return;
        lastSentResizeRef.current = { terminalId: tid, attachmentId: aid, cols, rows };
        void client
          .terminalResize({
            sessionId: session.sessionId,
            terminalId: tid,
            attachmentId: aid,
            cols,
            rows,
          })
          .catch(() => {
            // Allow retry on next layout/fit if resize request failed.
            if (
              lastSentResizeRef.current &&
              lastSentResizeRef.current.terminalId === tid &&
              lastSentResizeRef.current.attachmentId === aid
            ) {
              lastSentResizeRef.current = null;
            }
          });
      };

      if (resizeTimerRef.current) {
        clearTimeout(resizeTimerRef.current);
        resizeTimerRef.current = null;
      }

      if (opts?.immediate) {
        dispatch();
      } else {
        resizeTimerRef.current = setTimeout(() => {
          resizeTimerRef.current = null;
          dispatch();
        }, RESIZE_DEBOUNCE_MS);
      }
    },
    [client, session.sessionId],
  );

  // Bootstrap existing terminals on entry or session/client switch with epoch isolation.
  const bootstrapTerminals = useCallback(async () => {
    const epoch = ++scopeEpochRef.current;
    bootstrapAbortRef.current?.abort();
    const abort = new AbortController();
    bootstrapAbortRef.current = abort;

    setError('');
    setPhase('connecting');
    try {
      const res = await client.terminals(session.sessionId, abort.signal);
      if (epoch !== scopeEpochRef.current || abort.signal.aborted) return;
      const list = res.items || [];
      const running = list.find(t => t.state === 'running') ?? list[0];
      if (running) {
        setTerminals(list);
        setActiveId(running.id);
        return;
      }
      const dimsNow = latestDimsRef.current;
      const created = await client.createTerminal(
        {
          sessionId: session.sessionId,
          cols: dimsNow?.cols ?? 80,
          rows: dimsNow?.rows ?? 24,
        },
        abort.signal,
      );
      if (epoch !== scopeEpochRef.current || abort.signal.aborted) return;
      setTerminals([created.terminal]);
      setActiveId(created.terminal.id);
    } catch (err) {
      if (epoch !== scopeEpochRef.current || abort.signal.aborted) return;
      setPhase('error');
      setError(err instanceof Error ? err.message : '初始化远程终端失败');
    }
  }, [client, session.sessionId]);

  // Full lifecycle reset whenever session or client (host) changes.
  useEffect(() => {
    writeQueueRef.current.clearAll('终端会话已切换');
    clearOutputBuffer();
    if (resizeTimerRef.current) {
      clearTimeout(resizeTimerRef.current);
      resizeTimerRef.current = null;
    }
    lastSentResizeRef.current = null;
    setTerminals([]);
    setActiveId(null);
    setAttachmentId(null);
    setIsWritable(true);
    setHasSelection(false);
    setAtBottom(true);
    setIsAlternate(false);
    setMenuOpen(false);
    setPendingPaste(null);
    setPendingCloseTarget(null);
    resetModifiers();
    void bootstrapTerminals();
    return () => {
      bootstrapAbortRef.current?.abort();
    };
  }, [bootstrapTerminals, clearOutputBuffer, resetModifiers]);

  // Attach SSE terminal stream for the active terminal.
  useEffect(() => {
    if (!activeId) {
      if (terminals.length === 0 && phaseRef.current !== 'connecting' && phaseRef.current !== 'error') {
        setPhase('empty');
      }
      return;
    }
    if (!webReady) return;

    const abort = new AbortController();
    const targetTerminalId = activeId;
    clearOutputBuffer();
    lastSentResizeRef.current = null;
    setPhase('attaching');
    setError('');
    setAttachmentId(null);
    setIsWritable(true);
    setHasSelection(false);
    setAtBottom(true);
    setIsAlternate(false);

    void client
      .followTerminal(
        { sessionId: session.sessionId, terminalId: targetTerminalId, signal: abort.signal },
        frame => {
          if (abort.signal.aborted) return;
          if (frame.type === 'attached') {
            attachmentRef.current = frame.attachmentId;
            setAttachmentId(frame.attachmentId);
            setPhase('connected');
            const measured = latestDimsRef.current;
            if (measured) {
              sendResize(measured.cols, measured.rows, {
                immediate: true,
                targetTerminalId,
                targetAttachmentId: frame.attachmentId,
              });
            } else {
              injectTerm('window.__dshTerm && window.__dshTerm.fit(true)');
            }
          } else if (frame.type === 'snapshot') {
            clearOutputBuffer();
            setIsWritable(frame.writable !== false);
            setTerminals(prev =>
              prev.map(item => (item.id === frame.info.id ? frame.info : item)),
            );
            injectTerm(
              `window.__dshTerm && window.__dshTerm.reset(${JSON.stringify(frame.screen)})`,
            );
          } else if (frame.type === 'output') {
            enqueueOutputChunk(frame.data);
          } else if (frame.type === 'state') {
            setIsWritable(frame.writable !== false);
            setTerminals(prev =>
              prev.map(item => (item.id === frame.info.id ? frame.info : item)),
            );
          } else if (frame.type === 'ack' && frame.refusal) {
            if (frame.refusal === 'read-only') {
              setIsWritable(false);
              showToast('当前终端为只读模式，无法输入');
            } else if (frame.refusal === 'not-running') {
              showToast('终端进程未运行，无法接收输入');
            }
          }
        },
      )
      .then(() => {
        if (!abort.signal.aborted) {
          flushOutputBuffer();
          writeQueueRef.current.clearTerminal(targetTerminalId, '终端连接已断开');
          resetModifiers(getModifierReleaseToast('disconnected'));
          setAttachmentId(null);
          setPhase('disconnected');
        }
      })
      .catch(err => {
        if (!abort.signal.aborted) {
          flushOutputBuffer();
          writeQueueRef.current.clearTerminal(targetTerminalId, '终端连接已断开');
          resetModifiers(getModifierReleaseToast('disconnected'));
          setAttachmentId(null);
          setPhase('disconnected');
          if (err instanceof Error && err.message) {
            setError(err.message);
          }
        }
      });

    return () => {
      abort.abort();
      clearOutputBuffer();
      writeQueueRef.current.clearTerminal(targetTerminalId, '终端连接已变更');
      lastSentResizeRef.current = null;
      setAttachmentId(null);
    };
  }, [
    activeId,
    clearOutputBuffer,
    client,
    enqueueOutputChunk,
    flushOutputBuffer,
    injectTerm,
    reconnectNonce,
    resetModifiers,
    sendResize,
    session.sessionId,
    showToast,
    webReady,
  ]);

  const getInputBlockedReason = useCallback((): string => {
    const curTerminal = activeTerminalRef.current;
    if (curTerminal?.state === 'exited') return '终端进程已退出，无法输入';
    if (curTerminal?.state === 'failed') return '终端进程异常，请新建或重连';
    if (!isWritableRef.current) return '当前终端处于只读状态';
    if (phaseRef.current === 'connecting' || phaseRef.current === 'attaching') {
      return '终端正在连接中，请稍候';
    }
    if (phaseRef.current === 'disconnected' || phaseRef.current === 'error') {
      return '终端连接已断开，请先重连';
    }
    return '当前无可用终端连接';
  }, []);

  const sendInput = useCallback(
    async (raw: string, bypassModifiers = false): Promise<TerminalWriteResult> => {
      const tid = activeIdRef.current;
      const aid = attachmentRef.current;
      if (!tid || !aid || !isInputReadyRef.current) {
        return { ok: false, error: getInputBlockedReason() };
      }

      let payload = raw;
      if (!bypassModifiers) {
        const applied = applyTerminalModifiers(raw, ctrlRef.current, altRef.current);
        payload = applied.data;
        if (applied.nextCtrl !== ctrlRef.current) {
          setCtrlModeSync(applied.nextCtrl);
        }
        if (applied.nextAlt !== altRef.current) {
          setAltModeSync(applied.nextAlt);
        }
      }

      const chunks = splitInputIntoChunks(payload, 4096);
      if (chunks.length === 0) return { ok: true };
      const scopeKey = `${session.sessionId}:${tid}:${aid}`;

      return writeQueueRef.current.enqueue(tid, scopeKey, async () => {
        for (const chunk of chunks) {
          if (
            activeIdRef.current !== tid ||
            attachmentRef.current !== aid ||
            !isInputReadyRef.current
          ) {
            throw new Error(getInputBlockedReason());
          }
          await client.terminalWrite({
            sessionId: session.sessionId,
            terminalId: tid,
            attachmentId: aid,
            data: chunk,
            typed: !bypassModifiers,
          });
        }
      });
    },
    [client, getInputBlockedReason, session.sessionId, setAltModeSync, setCtrlModeSync],
  );

  const sendInputWithFeedback = useCallback(
    async (raw: string, bypassModifiers = false) => {
      const res = await sendInput(raw, bypassModifiers);
      if (!res.ok && !res.cancelled && res.error) {
        setError(res.error);
        showToast(res.error);
      }
      return res;
    },
    [sendInput, showToast],
  );

  const handleSelectTerminal = useCallback(
    (nextId: string) => {
      if (nextId === activeIdRef.current) return;
      if (activeIdRef.current) {
        writeQueueRef.current.clearTerminal(activeIdRef.current, '已切换终端');
      }
      clearOutputBuffer();
      resetModifiers(getModifierReleaseToast('terminal-switch'));
      setMenuOpen(false);
      setPendingPaste(null);
      setHasSelection(false);
      setActiveId(nextId);
    },
    [clearOutputBuffer, resetModifiers],
  );

  const handleCreate = useCallback(async () => {
    if (busyAction) return;
    setBusyAction(true);
    setError('');
    try {
      const measured = latestDimsRef.current;
      const res = await client.createTerminal({
        sessionId: session.sessionId,
        cols: measured?.cols ?? 80,
        rows: measured?.rows ?? 24,
      });
      resetModifiers();
      setTerminals(prev => [...prev.filter(t => t.id !== res.terminal.id), res.terminal]);
      setActiveId(res.terminal.id);
      showToast('已新建终端');
    } catch (err) {
      const msg = err instanceof Error ? err.message : '新建终端失败';
      setError(msg);
      showToast(msg);
    } finally {
      setBusyAction(false);
    }
  }, [busyAction, client, resetModifiers, session.sessionId, showToast]);

  const performCloseTerminal = useCallback(
    async (idToClose: string) => {
      if (busyAction || closeSubmitting) return;
      setBusyAction(true);
      setCloseSubmitting(true);
      try {
        writeQueueRef.current.clearTerminal(idToClose, '终端已关闭');
        await client.closeTerminal({ sessionId: session.sessionId, terminalId: idToClose });
        const remaining = terminalsRef.current.filter(t => t.id !== idToClose);
        terminalsRef.current = remaining;
        setTerminals(remaining);
        if (idToClose === activeIdRef.current) {
          resetModifiers();
          clearOutputBuffer();
          const nextId = remaining[0]?.id ?? null;
          setActiveId(nextId);
          if (!nextId) {
            setPhase('empty');
            setAttachmentId(null);
            setHasSelection(false);
            injectTerm('window.__dshTerm && window.__dshTerm.reset("")');
          }
        }
        setPendingCloseTarget(null);
        showToast('已关闭终端');
      } catch (err) {
        const msg = err instanceof Error ? err.message : '关闭终端失败';
        setError(msg);
        showToast(msg);
      } finally {
        setBusyAction(false);
        setCloseSubmitting(false);
      }
    },
    [
      busyAction,
      clearOutputBuffer,
      client,
      closeSubmitting,
      injectTerm,
      resetModifiers,
      session.sessionId,
      showToast,
    ],
  );

  const requestCloseTerminal = useCallback(
    (targetId?: string) => {
      const idToClose = targetId ?? activeIdRef.current;
      if (!idToClose || busyAction) return;
      const target = terminals.find(t => t.id === idToClose);
      if (target && target.state === 'running') {
        Keyboard.dismiss();
        setMenuOpen(false);
        setPendingCloseTarget(target);
        return;
      }
      void performCloseTerminal(idToClose);
    },
    [busyAction, performCloseTerminal, terminals],
  );

  const handleReconnect = useCallback(() => {
    setError('');
    resetModifiers();
    if (activeIdRef.current) {
      setReconnectNonce(prev => prev + 1);
      showToast('正在重新连接…');
    } else {
      void bootstrapTerminals();
    }
  }, [bootstrapTerminals, resetModifiers, showToast]);

  const recoverWebView = useCallback(
    (reason: string) => {
      clearOutputBuffer();
      if (activeIdRef.current) {
        writeQueueRef.current.clearTerminal(activeIdRef.current, reason);
      }
      resetModifiers();
      lastSentResizeRef.current = null;
      setWebReady(false);
      setAttachmentId(null);
      setPhase('connecting');
      setWebViewKey(prev => prev + 1);
      setReconnectNonce(prev => prev + 1);
      showToast(reason);
    },
    [clearOutputBuffer, resetModifiers, showToast],
  );

  const executePaste = useCallback(
    async (text: string, lineCount: number) => {
      const res = await sendInput(text, true);
      if (res.ok) {
        setPendingPaste(null);
        showToast(lineCount > 1 ? `已粘贴 ${lineCount} 行到终端` : '已粘贴到终端');
      } else {
        const msg = res.error || '粘贴失败，终端未接收内容';
        setError(msg);
        showToast(msg);
      }
      return res;
    },
    [sendInput, showToast],
  );

  const handlePasteRequest = useCallback(async () => {
    if (!isInputReadyRef.current) {
      showToast(getInputBlockedReason());
      return;
    }
    let text = '';
    try {
      text = await Clipboard.getStringAsync();
    } catch {
      showToast('读取剪贴板失败');
      return;
    }
    if (!text) {
      showToast('剪贴板为空');
      return;
    }
    const analysis = analyzePasteText(text);
    if (analysis.needsConfirmation) {
      Keyboard.dismiss();
      setPendingPaste({ text, analysis });
      return;
    }
    await executePaste(text, analysis.lineCount);
  }, [executePaste, getInputBlockedReason, showToast]);

  const handleConfirmPaste = useCallback(async () => {
    if (!pendingPaste || pasteSubmitting) return;
    setPasteSubmitting(true);
    try {
      await executePaste(pendingPaste.text, pendingPaste.analysis.lineCount);
    } finally {
      setPasteSubmitting(false);
    }
  }, [executePaste, pasteSubmitting, pendingPaste]);

  const updateFontSize = useCallback(
    (nextOrDelta: number, absolute = false) => {
      setFontSize(prev => {
        const next = clampTerminalFontSize(absolute ? nextOrDelta : prev + nextOrDelta);
        showFontHud(next);
        if (next === prev) {
          showToast(
            next >= MAX_TERMINAL_FONT_SIZE
              ? `已是最大字号 (${MAX_TERMINAL_FONT_SIZE}px)`
              : next <= MIN_TERMINAL_FONT_SIZE
                ? `已是最小字号 (${MIN_TERMINAL_FONT_SIZE}px)`
                : `字号 ${next}px`,
          );
        }
        return next;
      });
    },
    [showFontHud, showToast],
  );

  const handleOpenMenu = useCallback(() => {
    if (menuOpen) {
      setMenuOpen(false);
      return;
    }
    menuBtnRef.current?.measureInWindow((x, y, width, height) => {
      if (width > 0 && height > 0) {
        setMenuAnchor({ x, y, width, height });
      } else {
        setMenuAnchor(null);
      }
      setMenuOpen(true);
    });
  }, [menuOpen]);

  const handleExtraKeyPress = useCallback(
    (spec: ExtraKeySpec) => {
      if (!spec.data) return;
      const isPresetCtrl =
        spec.data.length === 1 && spec.data.charCodeAt(0) < 32 && spec.id.startsWith('ctrl-');
      void sendInputWithFeedback(spec.data, isPresetCtrl);
    },
    [sendInputWithFeedback],
  );

  const handleTapModifier = useCallback(
    (modifier: ModifierKey) => {
      if (modifier === 'ctrl') {
        const prev = ctrlRef.current;
        const next = nextModifierOnTap(prev);
        setCtrlModeSync(next);
        if (prev === 'locked' && next === 'off') {
          showToast('已解除 CTRL 锁定');
        }
      } else {
        const prev = altRef.current;
        const next = nextModifierOnTap(prev);
        setAltModeSync(next);
        if (prev === 'locked' && next === 'off') {
          showToast('已解除 ALT 锁定');
        }
      }
    },
    [setAltModeSync, setCtrlModeSync, showToast],
  );

  const handleLongPressModifier = useCallback(
    (modifier: ModifierKey) => {
      if (modifier === 'ctrl') {
        const next = nextModifierOnLongPress(ctrlRef.current);
        setCtrlModeSync(next);
        showToast(next === 'locked' ? '已锁定 CTRL（轻点解除）' : '已解除 CTRL 锁定');
      } else {
        const next = nextModifierOnLongPress(altRef.current);
        setAltModeSync(next);
        showToast(next === 'locked' ? '已锁定 ALT（轻点解除）' : '已解除 ALT 锁定');
      }
    },
    [setAltModeSync, setCtrlModeSync, showToast],
  );

  const handleWebMessage = useCallback(
    (event: WebViewMessageEvent) => {
      const msg = parseTerminalBridgeMessage(event.nativeEvent.data);
      if (!msg) return;

      switch (msg.type) {
        case 'ready':
          setWebReady(true);
          break;
        case 'input':
          void sendInputWithFeedback(msg.data, false);
          break;
        case 'resize':
          latestDimsRef.current = { cols: msg.cols, rows: msg.rows };
          setDims({ cols: msg.cols, rows: msg.rows });
          sendResize(msg.cols, msg.rows);
          break;
        case 'scroll':
          setAtBottom(msg.atBottom);
          setIsAlternate(msg.isAlternate);
          break;
        case 'fontSize':
          setFontSize(msg.fontSize);
          if (msg.source === 'pinch') {
            showFontHud(msg.fontSize);
          }
          break;
        case 'selectionState':
          setHasSelection(msg.hasSelection);
          break;
        case 'copy': {
          if (!msg.text) {
            showToast(msg.source === 'selection' ? '当前未选中文本' : '当前屏幕暂无可复制内容');
            return;
          }
          void Clipboard.setStringAsync(msg.text)
            .then(() => {
              if (msg.source === 'selection') {
                showToast(
                  msg.lineCount > 1 ? `已复制选中内容 (${msg.lineCount} 行)` : '已复制选中内容',
                );
              } else {
                showToast(
                  msg.lineCount > 0 ? `已复制当前屏幕 (${msg.lineCount} 行)` : '已复制当前屏幕',
                );
              }
            })
            .catch(() => showToast('写入剪贴板失败'));
          break;
        }
        case 'selection': {
          if (!msg.text) {
            showToast('暂无可复制内容');
            return;
          }
          void Clipboard.setStringAsync(msg.text)
            .then(() => {
              showToast(msg.source === 'selection' ? '已复制选中文本' : '已复制当前屏幕');
            })
            .catch(() => showToast('写入剪贴板失败'));
          break;
        }
      }
    },
    [sendInputWithFeedback, sendResize, showFontHud, showToast],
  );

  const statusDotKind = useMemo(
    () => resolveTerminalStatusDot(phase, activeTerminal),
    [activeTerminal, phase],
  );

  const statusTone = useMemo(
    () => resolveTerminalStatusTone(phase, activeTerminal, isWritable),
    [activeTerminal, isWritable, phase],
  );

  const statusLabel = useMemo(
    () => getTerminalStatusLabel(phase, activeTerminal, isWritable),
    [activeTerminal, isWritable, phase],
  );

  const headerTitle = useMemo(() => {
    const base =
      activeTerminal?.title?.trim() ||
      activeTerminal?.shell?.name ||
      (session.cwd ? pathBasename(session.cwd) : '远程终端');
    return hostLabel ? `${base} · ${hostLabel}` : base;
  }, [activeTerminal, hostLabel, session.cwd]);

  const showEmptyOverlay = phase === 'empty' || (!activeId && phase === 'error');
  const showConnectingOverlay =
    !showEmptyOverlay && (phase === 'connecting' || phase === 'attaching');
  const showStatusBanner =
    !showEmptyOverlay &&
    !showConnectingOverlay &&
    (phase === 'disconnected' ||
      phase === 'error' ||
      activeTerminal?.state === 'exited' ||
      activeTerminal?.state === 'failed' ||
      !isWritable);

  const menuActions = useMemo<TerminalMenuAction[]>(
    () => [
      {
        id: 'copy-selection',
        label: '复制选中内容',
        sublabel: hasSelection ? '仅复制当前选区' : '需先在终端选中文本',
        icon: 'Copy',
        disabled: !hasSelection || showEmptyOverlay,
        onPress: () => injectTerm('window.__dshTerm && window.__dshTerm.copySelection()'),
      },
      {
        id: 'copy-screen',
        label: '复制当前屏幕',
        sublabel: '复制当前可见终端区域',
        icon: 'Copy',
        disabled: showEmptyOverlay,
        onPress: () => injectTerm('window.__dshTerm && window.__dshTerm.copyScreen()'),
      },
      {
        id: 'paste',
        label: '粘贴剪贴板',
        sublabel: isInputReady ? '多行内容将先预览确认' : getInputBlockedReason(),
        icon: 'PaperclipAttach',
        disabled: !isInputReady,
        onPress: () => void handlePasteRequest(),
      },
      {
        id: 'font-inc',
        label: `增大字号 (${fontSize}px)`,
        glyph: 'A+',
        dividerBefore: true,
        disabled: fontSize >= MAX_TERMINAL_FONT_SIZE,
        onPress: () => updateFontSize(1),
      },
      {
        id: 'font-dec',
        label: `减小字号 (${fontSize}px)`,
        glyph: 'A−',
        disabled: fontSize <= MIN_TERMINAL_FONT_SIZE,
        onPress: () => updateFontSize(-1),
      },
      {
        id: 'font-reset',
        label: `恢复默认字号 (${DEFAULT_TERMINAL_FONT_SIZE}px)`,
        glyph: 'A0',
        disabled: fontSize === DEFAULT_TERMINAL_FONT_SIZE,
        onPress: () => updateFontSize(DEFAULT_TERMINAL_FONT_SIZE, true),
      },
      {
        id: 'toggle-compact-keys',
        label: compactKeys ? '展开双排快捷键栏' : '折叠为单排快捷键栏',
        icon: compactKeys ? 'ChevronUp' : 'ChevronDown',
        dividerBefore: true,
        onPress: () => {
          setCompactKeys(prev => !prev);
          setKeyPage(0);
        },
      },
      {
        id: 'toggle-haptics',
        label: hapticsEnabled ? '快捷键震动：已开启' : '快捷键震动：已关闭',
        icon: 'SettingsCog',
        onPress: () => {
          setHapticsEnabled(prev => {
            const next = !prev;
            showToast(next ? '已开启快捷键轻震动' : '已关闭快捷键震动');
            return next;
          });
        },
      },
      {
        id: 'clear',
        label: '清屏 (Ctrl+L)',
        icon: 'Regenerate',
        dividerBefore: true,
        disabled: !isInputReady,
        onPress: () => {
          injectTerm('window.__dshTerm && window.__dshTerm.clear()');
          void sendInputWithFeedback('\x0c', true);
        },
      },
      {
        id: 'reconnect',
        label: '重新连接',
        icon: 'Reload',
        onPress: handleReconnect,
      },
      ...(activeId
        ? [
            {
              id: 'close-terminal',
              label: '关闭当前终端',
              icon: 'Trash' as const,
              destructive: true,
              dividerBefore: true,
              onPress: () => requestCloseTerminal(activeId),
            },
          ]
        : []),
    ],
    [
      activeId,
      compactKeys,
      fontSize,
      getInputBlockedReason,
      handlePasteRequest,
      handleReconnect,
      hapticsEnabled,
      hasSelection,
      injectTerm,
      isInputReady,
      requestCloseTerminal,
      sendInputWithFeedback,
      showEmptyOverlay,
      showToast,
      updateFontSize,
    ],
  );

  const bannerIsDanger = statusTone === 'danger';
  const bannerMessage =
    error ||
    (activeTerminal?.state === 'exited'
      ? '终端进程已退出，可新建一个会话继续操作'
      : activeTerminal?.state === 'failed'
        ? '终端进程异常中止，可新建会话或重新连接'
        : !isWritable
          ? '当前终端为只读模式，输入已禁用'
          : '终端连接已断开，输入已禁用');

  const bannerActionLabel =
    activeTerminal?.state === 'exited'
      ? '新建'
      : !isWritable && phase === 'connected'
        ? '重连'
        : '重连';

  const bannerActionPress =
    activeTerminal?.state === 'exited' ? () => void handleCreate() : handleReconnect;

  const activeModifierToastBoost = hasActiveModifiers(ctrlMode, altMode) ? 44 : 0;
  const toastBottomOffset = keyboardVisible
    ? (compactKeys ? 68 : 118) + activeModifierToastBoost
    : Math.max(insets.bottom, 12) + (compactKeys ? 68 : 118) + activeModifierToastBoost;

  return (
    <KeyboardAvoidingView
      style={[styles.container, { backgroundColor: terminalPalette.background }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      {/* Main content hidden from accessibility focus while an overlay dialog/menu is active */}
      <View
        style={styles.container}
        importantForAccessibility={hasOverlayOpen ? 'no-hide-descendants' : 'auto'}
        accessibilityElementsHidden={hasOverlayOpen}
      >
        {/* Top Navigation Header (56dp content height, >=48dp controls) */}
        <View
          style={[
            styles.headerWrap,
            {
              paddingTop: insets.top,
              backgroundColor: theme.surface,
              borderBottomColor: theme.divider,
            },
          ]}
        >
          <View style={styles.headerRow}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="返回对话"
              style={({ pressed }) => [styles.iconHit, pressed && styles.pressedFade]}
              onPress={onBack}
            >
              <DshIcon name="ArrowLeft" size={21} color={theme.text} />
            </Pressable>

            <View
              style={styles.headerCenter}
              accessible
              accessibilityLabel={`${headerTitle}，${statusLabel}${dims ? `，${dims.cols} 列 ${dims.rows} 行` : ''}`}
            >
              <View style={styles.titleLine}>
                <StatusDot kind={statusDotKind} theme={theme} size={8} />
                <Text style={[styles.headerTitle, { color: theme.text }]} numberOfLines={1}>
                  {headerTitle}
                </Text>
              </View>
              <Text style={[styles.headerSub, { color: theme.textMuted }]} numberOfLines={1}>
                {statusLabel}
                {dims ? ` · ${dims.cols}×${dims.rows}` : ''}
                {terminals.length > 1 ? ` · ${terminals.length} 个会话` : ''}
              </Text>
            </View>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel="新建终端"
              accessibilityState={{ disabled: busyAction, busy: busyAction }}
              style={({ pressed }) => [
                styles.iconHit,
                busyAction && styles.disabledFade,
                pressed && !busyAction && styles.pressedFade,
              ]}
              onPress={() => void handleCreate()}
              disabled={busyAction}
            >
              {busyAction ? (
                <ActivityIndicator size="small" color={theme.accent} />
              ) : (
                <DshIcon name="Plus" size={20} color={theme.textSecondary} />
              )}
            </Pressable>

            <View ref={menuBtnRef} collapsable={false}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="更多终端操作"
                accessibilityState={{ expanded: menuOpen }}
                style={({ pressed }) => [styles.iconHit, pressed && styles.pressedFade]}
                onPress={handleOpenMenu}
              >
                <DshIcon name="DotsHorizontalMoreMenu" size={20} color={theme.textSecondary} />
              </Pressable>
            </View>
          </View>

          {/* Progressive Disclosure Tab Strip (shown when >= 2 terminals exist) */}
          {terminals.length > 1 ? (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={[styles.tabStrip, { borderTopColor: theme.divider }]}
            >
              {terminals.map((t, idx) => {
                const isActive = t.id === activeId;
                const tabName = t.title?.trim() || t.shell?.name || `终端 ${idx + 1}`;
                const dotKind =
                  t.state === 'failed'
                    ? 'error'
                    : t.state === 'exited'
                      ? 'needs-input'
                      : isActive && phase === 'connected'
                        ? 'completed'
                        : isActive && (phase === 'connecting' || phase === 'attaching')
                          ? 'running'
                          : 'idle';
                const tabStateText =
                  t.state === 'failed'
                    ? '异常'
                    : t.state === 'exited'
                      ? '已退出'
                      : isActive
                        ? statusLabel
                        : '运行中';

                return (
                  <View
                    key={t.id}
                    style={[
                      styles.tabShell,
                      {
                        backgroundColor: isActive ? theme.accentSoft : theme.surfaceAlt,
                        borderColor: isActive ? theme.accent : theme.border,
                      },
                    ]}
                  >
                    <Pressable
                      accessibilityRole="tab"
                      accessibilityLabel={`${tabName}，${tabStateText}`}
                      accessibilityState={{ selected: isActive }}
                      style={({ pressed }) => [
                        styles.tabSelectHit,
                        pressed && styles.pressedFade,
                      ]}
                      onPress={() => handleSelectTerminal(t.id)}
                    >
                      <StatusDot kind={dotKind} theme={theme} size={7} />
                      <Text
                        style={[
                          styles.tabText,
                          {
                            color: isActive ? theme.accent : theme.textSecondary,
                            fontWeight: isActive ? '600' : '500',
                          },
                        ]}
                        numberOfLines={1}
                      >
                        {tabName}
                      </Text>
                    </Pressable>

                    {isActive ? (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`关闭终端 ${tabName}`}
                        accessibilityState={{ disabled: busyAction }}
                        disabled={busyAction}
                        style={({ pressed }) => [
                          styles.tabCloseHit,
                          { borderLeftColor: theme.divider },
                          pressed && styles.pressedFade,
                        ]}
                        onPress={() => requestCloseTerminal(t.id)}
                      >
                        <DshIcon name="X" size={14} color={theme.accent} />
                      </Pressable>
                    ) : null}
                  </View>
                );
              })}
            </ScrollView>
          ) : null}
        </View>

        {/* Actionable Disconnected / Exited / Read-Only Banner */}
        {showStatusBanner ? (
          <View
            accessibilityLiveRegion="polite"
            style={[
              styles.statusBanner,
              {
                backgroundColor: bannerIsDanger ? theme.dangerSoft : theme.warningSoft,
                borderBottomColor: theme.divider,
              },
            ]}
          >
            <DshIcon
              name={bannerIsDanger ? 'StopCircle' : 'Reload'}
              size={16}
              color={bannerIsDanger ? theme.danger : theme.warning}
            />
            <Text
              style={[
                styles.statusBannerText,
                { color: bannerIsDanger ? theme.danger : theme.warning },
              ]}
              numberOfLines={2}
            >
              {bannerMessage}
            </Text>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={bannerActionLabel === '新建' ? '新建终端' : '重新连接终端'}
              style={({ pressed }) => [
                styles.bannerActionBtn,
                {
                  backgroundColor: theme.surface,
                  borderColor: theme.border,
                  opacity: pressed ? 0.72 : 1,
                },
              ]}
              onPress={bannerActionPress}
            >
              <DshIcon
                name={bannerActionLabel === '新建' ? 'Plus' : 'Reload'}
                size={14}
                color={theme.text}
              />
              <Text style={[styles.bannerActionText, { color: theme.text }]}>
                {bannerActionLabel}
              </Text>
            </Pressable>
          </View>
        ) : null}

        {/* Main Offline VT100/xterm.js Viewport */}
        <View
          style={[styles.viewportWrap, { backgroundColor: terminalPalette.background }]}
          onLayout={() => {
            if (webReady) injectTerm('window.__dshTerm && window.__dshTerm.fit(false)');
          }}
        >
          <WebView
            key={webViewKey}
            ref={webRef}
            source={{ html, baseUrl: 'about:blank' }}
            style={[styles.webView, { backgroundColor: terminalPalette.background }]}
            originWhitelist={['about:blank']}
            onShouldStartLoadWithRequest={req =>
              req.url === 'about:blank' || req.url.startsWith('about:blank#')
            }
            javaScriptCanOpenWindowsAutomatically={false}
            setSupportMultipleWindows={false}
            allowFileAccess={false}
            allowFileAccessFromFileURLs={false}
            allowUniversalAccessFromFileURLs={false}
            mixedContentMode="never"
            geolocationEnabled={false}
            keyboardDisplayRequiresUserAction={false}
            hideKeyboardAccessoryView
            overScrollMode="never"
            onMessage={handleWebMessage}
            onRenderProcessGone={() => recoverWebView('终端渲染进程已重启，正在恢复…')}
            onContentProcessDidTerminate={() => recoverWebView('终端视图已重载，正在恢复…')}
            onError={() => recoverWebView('终端视图异常，正在恢复…')}
          />

          {/* Connecting / Attaching Read-Only Scrim Overlay */}
          {showConnectingOverlay ? (
            <View
              accessibilityLiveRegion="polite"
              style={[
                styles.connectingOverlay,
                {
                  backgroundColor:
                    theme.mode === 'dark' ? 'rgba(18, 19, 22, 0.72)' : 'rgba(250, 250, 251, 0.76)',
                },
              ]}
            >
              <View
                style={[
                  styles.connectingPill,
                  { backgroundColor: theme.surface, borderColor: theme.border },
                ]}
              >
                <ActivityIndicator size="small" color={theme.accent} />
                <Text style={[styles.connectingText, { color: theme.text }]}>
                  {phase === 'connecting' ? '正在连接远程终端…' : '正在附着终端会话（只读）…'}
                </Text>
              </View>
            </View>
          ) : null}

          {/* Floating Font Size HUD on pinch-zoom or +/- */}
          {fontHud !== null && !showEmptyOverlay ? (
            <View
              pointerEvents="none"
              style={[
                styles.fontHudPill,
                {
                  backgroundColor: theme.mode === 'dark' ? 'rgba(29, 31, 38, 0.92)' : 'rgba(25, 29, 37, 0.90)',
                },
              ]}
            >
              <Text style={styles.fontHudText}>{`${fontHud} px`}</Text>
            </View>
          ) : null}

          {/* Sticky-Bottom Floating Pill when user scrolls up through scrollback */}
          {!atBottom && !isAlternate && !showEmptyOverlay && !showConnectingOverlay ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="回到底部"
              style={({ pressed }) => [
                styles.scrollBottomPill,
                {
                  backgroundColor: theme.surface,
                  borderColor: theme.menuBorder,
                  opacity: pressed ? 0.78 : 1,
                },
              ]}
              onPress={() => injectTerm('window.__dshTerm && window.__dshTerm.scrollToBottom()')}
            >
              <DshIcon name="ChevronDown" size={16} color={theme.accent} />
              <Text style={[styles.scrollBottomText, { color: theme.text }]}>回到底部</Text>
            </Pressable>
          ) : null}

          {/* Actionable Empty / Bootstrap Failure State */}
          {showEmptyOverlay ? (
            <View style={[styles.emptyOverlay, { backgroundColor: terminalPalette.background }]}>
              <View
                style={[
                  styles.emptyCard,
                  { backgroundColor: theme.surface, borderColor: theme.border },
                ]}
              >
                <View
                  style={[
                    styles.emptyIconCircle,
                    { backgroundColor: phase === 'error' ? theme.dangerSoft : theme.accentSoft },
                  ]}
                >
                  <DshIcon
                    name={phase === 'error' ? 'StopCircle' : 'Terminal'}
                    size={24}
                    color={phase === 'error' ? theme.danger : theme.accent}
                  />
                </View>
                <Text style={[styles.emptyTitle, { color: theme.text }]}>
                  {phase === 'error' ? '无法连接远程终端' : '暂无活动终端'}
                </Text>
                <Text style={[styles.emptyDetail, { color: theme.textSecondary }]}>
                  {phase === 'error'
                    ? error || '与宿主机终端通道通信失败，请检查网络连接后重试。'
                    : '新建一个远程终端即可在当前会话工作区执行命令或运行交互式工具。'}
                </Text>
                <View style={styles.emptyActions}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={phase === 'error' ? '重新连接终端' : '新建终端'}
                    accessibilityState={{ disabled: busyAction, busy: busyAction }}
                    style={({ pressed }) => [
                      styles.primaryBtn,
                      {
                        backgroundColor: theme.primary,
                        opacity: busyAction ? 0.5 : pressed ? 0.8 : 1,
                      },
                    ]}
                    onPress={phase === 'error' ? handleReconnect : () => void handleCreate()}
                    disabled={busyAction}
                  >
                    <DshIcon
                      name={phase === 'error' ? 'Reload' : 'Plus'}
                      size={16}
                      color="#FFFFFF"
                    />
                    <Text style={styles.primaryBtnText}>
                      {phase === 'error' ? '重新连接' : '新建终端'}
                    </Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="返回对话"
                    style={({ pressed }) => [
                      styles.secondaryBtn,
                      {
                        backgroundColor: theme.surfaceAlt,
                        borderColor: theme.border,
                        opacity: pressed ? 0.72 : 1,
                      },
                    ]}
                    onPress={onBack}
                  >
                    <Text style={[styles.secondaryBtnText, { color: theme.text }]}>返回对话</Text>
                  </Pressable>
                </View>
              </View>
            </View>
          ) : null}
        </View>

        {/* Responsive 2-Row / Collapsible 1-Row Extra Keys Bar (>=48dp touch targets) */}
        {!showEmptyOverlay ? (
          <TerminalExtraKeys
            theme={theme}
            ctrlMode={ctrlMode}
            altMode={altMode}
            keyPage={keyPage}
            compact={compactKeys}
            disabled={!isInputReady}
            hapticsEnabled={hapticsEnabled}
            bottomPadding={keyboardVisible ? 4 : Math.max(insets.bottom, 6)}
            resetNonce={extraKeysResetNonce}
            onPressKey={handleExtraKeyPress}
            onTapModifier={handleTapModifier}
            onLongPressModifier={handleLongPressModifier}
            onClearModifiers={handleClearModifiers}
            onChangePage={setKeyPage}
            onToggleCompact={() => {
              setCompactKeys(prev => !prev);
              setKeyPage(0);
            }}
          />
        ) : null}
      </View>

      {/* Scrollable Anchor-Measured Overflow Menu (Non-Modal) */}
      <TerminalMenuOverlay
        visible={menuOpen}
        actions={menuActions}
        theme={theme}
        anchorRect={menuAnchor}
        keyboardHeight={keyboardHeight}
        onClose={() => setMenuOpen(false)}
      />

      {/* Multiline / Large Paste Preview Confirmation (Non-Modal) */}
      <TerminalConfirmOverlay
        visible={pendingPaste !== null}
        title="确认粘贴到终端"
        description={
          pendingPaste?.analysis.isMultiline
            ? `剪贴板包含 ${pendingPaste.analysis.lineCount} 行（共 ${pendingPaste.analysis.charCount} 字符）。`
            : `剪贴板内容较长（共 ${pendingPaste?.analysis.charCount ?? 0} 字符）。`
        }
        warningText={
          pendingPaste?.analysis.isMultiline
            ? '多行内容中的换行符可能会立即触发终端执行命令，请核对后再粘贴。'
            : undefined
        }
        previewMeta={
          pendingPaste
            ? `${pendingPaste.analysis.lineCount} 行 · ${pendingPaste.analysis.charCount} 字符`
            : undefined
        }
        previewText={pendingPaste?.analysis.preview}
        confirmLabel="确认粘贴"
        busy={pasteSubmitting}
        theme={theme}
        onConfirm={() => void handleConfirmPaste()}
        onCancel={() => {
          if (!pasteSubmitting) setPendingPaste(null);
        }}
      />

      {/* Close Running Terminal Confirmation (Non-Modal) */}
      <TerminalConfirmOverlay
        visible={pendingCloseTarget !== null}
        title="关闭正在运行的终端？"
        description={`将关闭「${
          pendingCloseTarget?.title?.trim() || pendingCloseTarget?.shell?.name || '当前终端'
        }」。`}
        warningText="该终端内正在执行的命令或前台进程将被终止，未保存的会话状态可能丢失。"
        confirmLabel="关闭终端"
        destructive
        busy={closeSubmitting}
        theme={theme}
        onConfirm={() => {
          if (pendingCloseTarget) {
            void performCloseTerminal(pendingCloseTarget.id);
          }
        }}
        onCancel={() => {
          if (!closeSubmitting) setPendingCloseTarget(null);
        }}
      />

      {/* Floating Toast (above overlays) */}
      {toast ? (
        <View
          pointerEvents="none"
          accessibilityLiveRegion="polite"
          style={[
            styles.toastBar,
            {
              bottom: toastBottomOffset,
              backgroundColor: theme.mode === 'dark' ? '#2A2D36' : '#1F2328',
            },
          ]}
        >
          <Text style={styles.toastText}>{toast}</Text>
        </View>
      ) : null}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  pressedFade: { opacity: 0.65 },
  disabledFade: { opacity: 0.4 },
  headerWrap: {
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerRow: {
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 4,
    gap: 2,
  },
  iconHit: {
    width: 48,
    height: 48,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerCenter: {
    flex: 1,
    minWidth: 0,
    paddingHorizontal: 4,
    paddingVertical: 6,
  },
  titleLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  headerTitle: {
    fontSize: 17,
    lineHeight: 23,
    fontWeight: '700',
    flexShrink: 1,
  },
  headerSub: {
    fontSize: 12,
    lineHeight: 17,
    marginTop: 1,
    fontVariant: ['tabular-nums'],
  },
  tabStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 6,
    gap: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  tabShell: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 48,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    maxWidth: 220,
  },
  tabSelectHit: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 48,
    paddingHorizontal: 12,
    gap: 7,
    flexShrink: 1,
  },
  tabCloseHit: {
    width: 48,
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderLeftWidth: StyleSheet.hairlineWidth,
  },
  tabText: {
    fontSize: 13,
    lineHeight: 18,
    flexShrink: 1,
  },
  statusBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 10,
  },
  statusBannerText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 19,
    fontWeight: '500',
  },
  bannerActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 48,
    minWidth: 72,
    paddingHorizontal: 12,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 6,
  },
  bannerActionText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '600',
  },
  viewportWrap: {
    flex: 1,
    position: 'relative',
  },
  webView: {
    flex: 1,
  },
  connectingOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
    zIndex: 10,
  },
  connectingPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    elevation: 6,
    shadowColor: '#000',
    shadowOpacity: 0.2,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
  },
  connectingText: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '500',
  },
  fontHudPill: {
    position: 'absolute',
    top: 14,
    alignSelf: 'center',
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 999,
    zIndex: 20,
  },
  fontHudText: {
    color: '#FFFFFF',
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  scrollBottomPill: {
    position: 'absolute',
    right: 14,
    bottom: 14,
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 6,
    elevation: 6,
    shadowColor: '#000',
    shadowOpacity: 0.22,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
  },
  scrollBottomText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '600',
  },
  emptyOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  emptyCard: {
    width: '100%',
    maxWidth: 360,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 20,
    paddingVertical: 24,
    alignItems: 'center',
  },
  emptyIconCircle: {
    width: 52,
    height: 52,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  emptyTitle: {
    fontSize: 18,
    lineHeight: 25,
    fontWeight: '700',
    textAlign: 'center',
  },
  emptyDetail: {
    fontSize: 14,
    lineHeight: 21,
    textAlign: 'center',
    marginTop: 8,
  },
  emptyActions: {
    flexDirection: 'row',
    gap: 12,
    marginTop: 20,
    width: '100%',
  },
  primaryBtn: {
    flex: 1,
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
    borderRadius: 12,
    gap: 6,
  },
  primaryBtnText: {
    color: '#FFFFFF',
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '600',
  },
  secondaryBtn: {
    flex: 1,
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  secondaryBtnText: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '600',
  },
  toastBar: {
    position: 'absolute',
    alignSelf: 'center',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 999,
    zIndex: 140,
    elevation: 140,
  },
  toastText: {
    color: '#FFFFFF',
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '600',
  },
});
