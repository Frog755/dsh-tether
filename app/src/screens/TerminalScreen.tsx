import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  Vibration,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';
import * as Clipboard from 'expo-clipboard';
import type { DshBridgeClient } from '../core/client.ts';
import { pathBasename } from '../core/sync.ts';
import {
  applyTerminalModifiers,
  EXTRA_KEY_PAGES,
  getTerminalStatusLabel,
  nextModifierOnLongPress,
  nextModifierOnTap,
  resolveTerminalStatusDot,
  type ExtraKeySpec,
  type ModifierMode,
  type TerminalConnectionPhase,
} from '../core/terminalKeys.ts';
import type { SessionSummary, TerminalInfo } from '../core/types.ts';
import { buildTerminalHtml, getTerminalPalette } from '../services/terminalHtml.ts';
import { AIHUB_LAYOUT, type AppTheme } from '../theme.ts';
import type { SheetAction } from '../components/ActionSheet.tsx';
import { AnchoredMenu, type OverlayHandle } from '../components/AnchoredMenu.tsx';
import { DshIcon } from '../components/DshIcon.tsx';
import { StatusDot } from '../components/StatusIndicator.tsx';

interface Props {
  theme: AppTheme;
  session: SessionSummary;
  client: DshBridgeClient;
  onBack: () => void;
}

export function TerminalScreen({ theme, session, client, onBack }: Props) {
  const insets = useSafeAreaInsets();
  const [terminals, setTerminals] = useState<TerminalInfo[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [attachmentId, setAttachmentId] = useState<string | null>(null);
  const [phase, setPhase] = useState<TerminalConnectionPhase>('connecting');
  const [error, setError] = useState('');
  const [fontSize, setFontSize] = useState(13);
  const [dims, setDims] = useState<{ cols: number; rows: number } | null>(null);
  const [ctrlMode, setCtrlMode] = useState<ModifierMode>('off');
  const [altMode, setAltMode] = useState<ModifierMode>('off');
  const [keyPage, setKeyPage] = useState(0);
  const [webReady, setWebReady] = useState(false);
  const [atBottom, setAtBottom] = useState(true);
  const [isAlternate, setIsAlternate] = useState(false);
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  const [reconnectNonce, setReconnectNonce] = useState(0);
  const [busyAction, setBusyAction] = useState(false);
  const [toast, setToast] = useState('');

  const webRef = useRef<WebView>(null);
  const menuRef = useRef<OverlayHandle>(null);
  const attachmentRef = useRef<string | null>(null);
  const activeIdRef = useRef<string | null>(null);
  const ctrlRef = useRef<ModifierMode>('off');
  const altRef = useRef<ModifierMode>('off');
  const latestDimsRef = useRef<{ cols: number; rows: number } | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  attachmentRef.current = attachmentId;
  activeIdRef.current = activeId;
  ctrlRef.current = ctrlMode;
  altRef.current = altMode;

  const terminalPalette = useMemo(() => getTerminalPalette(theme.mode), [theme.mode]);
  // Build HTML once per mount; live theme & font updates are pushed via JS without reloading WebView.
  const initialModeRef = useRef(theme.mode);
  const html = useMemo(() => buildTerminalHtml(13, initialModeRef.current), []);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(''), 1800);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const injectTerm = useCallback((js: string) => {
    webRef.current?.injectJavaScript(`${js}; true;`);
  }, []);

  // Push live theme changes into xterm.js without reloading the WebView.
  useEffect(() => {
    if (!webReady) return;
    injectTerm(`window.__dshTerm && window.__dshTerm.setTheme(${JSON.stringify(theme.mode)})`);
  }, [injectTerm, theme.mode, webReady]);

  // Synchronize soft keyboard visibility (remove bottom inset gap when IME is open, re-fit PTY).
  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    let fitTimer1: ReturnType<typeof setTimeout> | null = null;
    let fitTimer2: ReturnType<typeof setTimeout> | null = null;

    const triggerRefit = () => {
      if (fitTimer1) clearTimeout(fitTimer1);
      if (fitTimer2) clearTimeout(fitTimer2);
      fitTimer1 = setTimeout(() => injectTerm('window.__dshTerm && window.__dshTerm.fit(false)'), 60);
      fitTimer2 = setTimeout(() => injectTerm('window.__dshTerm && window.__dshTerm.fit(false)'), 220);
    };

    const showSub = Keyboard.addListener(showEvent, () => {
      setKeyboardVisible(true);
      triggerRefit();
    });
    const hideSub = Keyboard.addListener(hideEvent, () => {
      setKeyboardVisible(false);
      triggerRefit();
    });

    return () => {
      if (fitTimer1) clearTimeout(fitTimer1);
      if (fitTimer2) clearTimeout(fitTimer2);
      showSub.remove();
      hideSub.remove();
    };
  }, [injectTerm]);

  const sendResize = useCallback(
    (cols: number, rows: number, targetTerminalId?: string | null, targetAttachmentId?: string | null) => {
      const tid = targetTerminalId ?? activeIdRef.current;
      const aid = targetAttachmentId ?? attachmentRef.current;
      if (!tid || !aid) return;
      void client
        .terminalResize({
          sessionId: session.sessionId,
          terminalId: tid,
          attachmentId: aid,
          cols,
          rows,
        })
        .catch(() => {});
    },
    [client, session.sessionId],
  );

  // Bootstrap existing terminals on entry (or on explicit reconnect when none is active).
  const bootstrapTerminals = useCallback(async () => {
    setError('');
    setPhase('connecting');
    try {
      const res = await client.terminals(session.sessionId);
      const list = res.items || [];
      const running = list.find(t => t.state === 'running') ?? list[0];
      if (running) {
        setTerminals(list);
        setActiveId(running.id);
        return;
      }
      const dimsNow = latestDimsRef.current;
      const created = await client.createTerminal({
        sessionId: session.sessionId,
        cols: dimsNow?.cols ?? 80,
        rows: dimsNow?.rows ?? 24,
      });
      setTerminals([created.terminal]);
      setActiveId(created.terminal.id);
    } catch (err) {
      setPhase('error');
      setError(err instanceof Error ? err.message : '初始化远程终端失败');
    }
  }, [client, session.sessionId]);

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      if (cancelled) return;
      await bootstrapTerminals();
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [bootstrapTerminals]);

  // Attach SSE terminal stream for the active terminal.
  useEffect(() => {
    if (!activeId) {
      if (terminals.length === 0 && phase !== 'connecting' && phase !== 'error') {
        setPhase('empty');
      }
      return;
    }
    if (!webReady) return;

    const abort = new AbortController();
    setPhase('attaching');
    setError('');
    setAttachmentId(null);
    setAtBottom(true);
    setIsAlternate(false);

    void client
      .followTerminal({ sessionId: session.sessionId, terminalId: activeId, signal: abort.signal }, frame => {
        if (frame.type === 'attached') {
          setAttachmentId(frame.attachmentId);
          setPhase('connected');
          const measured = latestDimsRef.current;
          if (measured) {
            sendResize(measured.cols, measured.rows, activeId, frame.attachmentId);
          } else {
            injectTerm('window.__dshTerm && window.__dshTerm.fit(true)');
          }
        } else if (frame.type === 'snapshot') {
          setTerminals(prev => prev.map(item => (item.id === frame.info.id ? frame.info : item)));
          injectTerm(`window.__dshTerm && window.__dshTerm.reset(${JSON.stringify(frame.screen)})`);
        } else if (frame.type === 'output') {
          injectTerm(`window.__dshTerm && window.__dshTerm.append(${JSON.stringify(frame.data)})`);
        } else if (frame.type === 'state') {
          setTerminals(prev => prev.map(item => (item.id === frame.info.id ? frame.info : item)));
        }
      })
      .catch(err => {
        if (!abort.signal.aborted) {
          setPhase('disconnected');
          if (err instanceof Error && err.message) {
            setError(err.message);
          }
        }
      });

    return () => {
      abort.abort();
      setAttachmentId(null);
    };
  }, [activeId, client, injectTerm, reconnectNonce, sendResize, session.sessionId, webReady]);

  const sendInput = useCallback(
    async (raw: string, bypassModifiers = false) => {
      const tid = activeIdRef.current;
      const aid = attachmentRef.current;
      if (!tid || !aid) return;

      let payload = raw;
      if (!bypassModifiers) {
        const applied = applyTerminalModifiers(raw, ctrlRef.current, altRef.current);
        payload = applied.data;
        if (applied.nextCtrl !== ctrlRef.current) setCtrlMode(applied.nextCtrl);
        if (applied.nextAlt !== altRef.current) setAltMode(applied.nextAlt);
      }

      try {
        await client.terminalWrite({
          sessionId: session.sessionId,
          terminalId: tid,
          attachmentId: aid,
          data: payload,
          typed: true,
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : '输入发送失败');
      }
    },
    [client, session.sessionId],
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
      setTerminals(prev => [...prev.filter(t => t.id !== res.terminal.id), res.terminal]);
      setActiveId(res.terminal.id);
      showToast('已新建终端');
    } catch (err) {
      setError(err instanceof Error ? err.message : '新建终端失败');
    } finally {
      setBusyAction(false);
    }
  }, [busyAction, client, session.sessionId, showToast]);

  const handleCloseTerminal = useCallback(
    async (targetId?: string) => {
      const idToClose = targetId ?? activeId;
      if (!idToClose || busyAction) return;
      setBusyAction(true);
      try {
        await client.closeTerminal({ sessionId: session.sessionId, terminalId: idToClose });
        const remaining = terminals.filter(t => t.id !== idToClose);
        setTerminals(remaining);
        if (idToClose === activeId) {
          const nextId = remaining[0]?.id ?? null;
          setActiveId(nextId);
          if (!nextId) {
            setPhase('empty');
            setAttachmentId(null);
            injectTerm('window.__dshTerm && window.__dshTerm.reset("")');
          }
        }
        showToast('已关闭终端');
      } catch (err) {
        setError(err instanceof Error ? err.message : '关闭终端失败');
      } finally {
        setBusyAction(false);
      }
    },
    [activeId, busyAction, client, injectTerm, session.sessionId, showToast, terminals],
  );

  const handleReconnect = useCallback(() => {
    setError('');
    if (activeId) {
      setReconnectNonce(prev => prev + 1);
      showToast('正在重新连接...');
    } else {
      void bootstrapTerminals();
    }
  }, [activeId, bootstrapTerminals, showToast]);

  const handlePaste = useCallback(async () => {
    const text = await Clipboard.getStringAsync();
    if (!text) {
      showToast('剪贴板为空');
      return;
    }
    await sendInput(text, true);
    showToast('已粘贴到终端');
  }, [sendInput, showToast]);

  const updateFontSize = useCallback(
    (delta: number) => {
      setFontSize(prev => {
        const next = Math.max(10, Math.min(22, prev + delta));
        injectTerm(`window.__dshTerm && window.__dshTerm.setFontSize(${next})`);
        showToast(`字号 ${next}px`);
        return next;
      });
    },
    [injectTerm, showToast],
  );

  const activeTerminal = useMemo(
    () => terminals.find(t => t.id === activeId) ?? null,
    [activeId, terminals],
  );

  const statusDotKind = useMemo(
    () => resolveTerminalStatusDot(phase, activeTerminal),
    [activeTerminal, phase],
  );

  const statusLabel = useMemo(
    () => getTerminalStatusLabel(phase, activeTerminal),
    [activeTerminal, phase],
  );

  const headerTitle = useMemo(() => {
    if (activeTerminal?.title?.trim()) return activeTerminal.title.trim();
    if (activeTerminal?.shell?.name) return activeTerminal.shell.name;
    if (session.cwd) return pathBasename(session.cwd);
    return '远程终端';
  }, [activeTerminal, session.cwd]);

  const menuActions = useMemo<SheetAction[]>(
    () => [
      {
        label: '复制选中 / 当前屏',
        icon: 'Copy',
        onPress: () => injectTerm('window.__dshTerm && window.__dshTerm.getSelection()'),
      },
      {
        label: '粘贴剪贴板',
        icon: 'PaperclipAttach',
        onPress: () => void handlePaste(),
      },
      {
        label: `增大字号 (${fontSize}px)`,
        icon: 'Plus',
        onPress: () => updateFontSize(1),
      },
      {
        label: `减小字号 (${fontSize}px)`,
        icon: 'X',
        onPress: () => updateFontSize(-1),
      },
      {
        label: '清屏 (Clear)',
        icon: 'Regenerate',
        onPress: () => {
          injectTerm('window.__dshTerm && window.__dshTerm.clear()');
          void sendInput('\x0c', true);
        },
      },
      {
        label: '重新连接',
        icon: 'Reload',
        onPress: handleReconnect,
      },
      ...(activeId
        ? [
            {
              label: '关闭当前终端',
              icon: 'Trash' as const,
              destructive: true,
              onPress: () => void handleCloseTerminal(activeId),
            },
          ]
        : []),
    ],
    [activeId, fontSize, handleCloseTerminal, handlePaste, handleReconnect, injectTerm, sendInput, updateFontSize],
  );

  const handleExtraKeyPress = useCallback(
    (spec: ExtraKeySpec) => {
      Vibration.vibrate(8);
      if (spec.modifier === 'ctrl') {
        const next = nextModifierOnTap(ctrlRef.current);
        setCtrlMode(next);
        return;
      }
      if (spec.modifier === 'alt') {
        const next = nextModifierOnTap(altRef.current);
        setAltMode(next);
        return;
      }
      if (spec.data) {
        // Explicit control shortcuts like ^C / ^D / ^L bypass modifier double-application.
        const isPresetCtrl = spec.data.length === 1 && spec.data.charCodeAt(0) < 32 && spec.id.startsWith('ctrl-');
        void sendInput(spec.data, isPresetCtrl);
      }
    },
    [sendInput],
  );

  const handleExtraKeyLongPress = useCallback(
    (spec: ExtraKeySpec) => {
      if (spec.modifier === 'ctrl') {
        Vibration.vibrate(14);
        const next = nextModifierOnLongPress(ctrlRef.current);
        setCtrlMode(next);
        showToast(next === 'locked' ? '已锁定 CTRL（再次点击解除）' : '已取消锁定 CTRL');
      } else if (spec.modifier === 'alt') {
        Vibration.vibrate(14);
        const next = nextModifierOnLongPress(altRef.current);
        setAltMode(next);
        showToast(next === 'locked' ? '已锁定 ALT（再次点击解除）' : '已取消锁定 ALT');
      }
    },
    [showToast],
  );

  const showEmptyOverlay = phase === 'empty' || (!activeId && phase === 'error');
  const showDisconnectedBanner =
    !showEmptyOverlay && (phase === 'disconnected' || phase === 'error' || activeTerminal?.state === 'exited' || activeTerminal?.state === 'failed');

  const keyCapBg = theme.mode === 'dark' ? '#26282E' : '#EAECEF';
  const keyCapBorder = theme.mode === 'dark' ? 'rgba(255,255,255,0.08)' : 'rgba(17,17,17,0.08)';

  return (
    <KeyboardAvoidingView
      style={[styles.container, { backgroundColor: terminalPalette.background }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      {/* Unified Single-Row Top Header */}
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
          <TouchableOpacity
            accessibilityLabel="返回对话"
            style={styles.backHit}
            onPress={onBack}
            activeOpacity={0.65}
          >
            <DshIcon name="ArrowLeft" size={21} color={theme.text} />
          </TouchableOpacity>

          <View style={styles.headerCenter}>
            <View style={styles.titleLine}>
              <StatusDot kind={statusDotKind} theme={theme} size={7} />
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

          <TouchableOpacity
            accessibilityLabel="新建终端"
            style={styles.headerAction}
            onPress={() => void handleCreate()}
            disabled={busyAction}
            activeOpacity={0.7}
          >
            {busyAction ? (
              <ActivityIndicator size="small" color={theme.accent} />
            ) : (
              <DshIcon name="Plus" size={19} color={theme.textSecondary} />
            )}
          </TouchableOpacity>

          <TouchableOpacity
            accessibilityLabel="更多终端操作"
            style={styles.headerAction}
            onPress={() => menuRef.current?.toggle()}
            activeOpacity={0.7}
          >
            <DshIcon name="DotsHorizontalMoreMenu" size={19} color={theme.textSecondary} />
          </TouchableOpacity>
        </View>

        {/* Progressive Disclosure: Tab strip ONLY shown when >= 2 terminals exist */}
        {terminals.length > 1 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={[styles.tabStrip, { borderTopColor: theme.divider }]}
          >
            {terminals.map((t, idx) => {
              const isActive = t.id === activeId;
              const dotKind =
                t.state === 'failed'
                  ? 'error'
                  : t.state === 'exited'
                    ? 'needs-input'
                    : isActive && phase === 'connected'
                      ? 'completed'
                      : 'idle';
              return (
                <TouchableOpacity
                  key={t.id}
                  style={[
                    styles.tabPill,
                    {
                      backgroundColor: isActive ? theme.accentSoft : theme.surfaceAlt,
                      borderColor: isActive ? theme.accent : 'transparent',
                    },
                  ]}
                  onPress={() => setActiveId(t.id)}
                  activeOpacity={0.75}
                >
                  <StatusDot kind={dotKind} theme={theme} size={6} />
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
                    {t.title || t.shell?.name || `终端 ${idx + 1}`}
                  </Text>
                  {isActive ? (
                    <TouchableOpacity
                      accessibilityLabel="关闭此终端"
                      hitSlop={6}
                      onPress={() => void handleCloseTerminal(t.id)}
                    >
                      <DshIcon name="X" size={12} color={theme.accent} />
                    </TouchableOpacity>
                  ) : null}
                </TouchableOpacity>
              );
            })}
          </ScrollView>
        ) : null}
      </View>

      {/* Actionable Disconnected / Exited Banner */}
      {showDisconnectedBanner ? (
        <View
          style={[
            styles.statusBanner,
            {
              backgroundColor: phase === 'error' || activeTerminal?.state === 'failed' ? theme.dangerSoft : theme.warningSoft,
              borderBottomColor: theme.divider,
            },
          ]}
        >
          <Text
            style={[
              styles.statusBannerText,
              {
                color: phase === 'error' || activeTerminal?.state === 'failed' ? theme.danger : theme.warning,
              },
            ]}
            numberOfLines={2}
          >
            {error ||
              (activeTerminal?.state === 'exited'
                ? '终端进程已退出，可新建一个会话继续操作'
                : '终端连接已断开')}
          </Text>
          <TouchableOpacity
            style={[styles.bannerActionBtn, { backgroundColor: theme.surface }]}
            onPress={activeTerminal?.state === 'exited' ? () => void handleCreate() : handleReconnect}
            activeOpacity={0.75}
          >
            <DshIcon name="Reload" size={13} color={theme.text} />
            <Text style={[styles.bannerActionText, { color: theme.text }]}>
              {activeTerminal?.state === 'exited' ? '新建' : '重连'}
            </Text>
          </TouchableOpacity>
        </View>
      ) : null}

      {/* Main VT100/xterm.js Viewport */}
      <View
        style={[styles.viewportWrap, { backgroundColor: terminalPalette.background }]}
        onLayout={() => {
          if (webReady) injectTerm('window.__dshTerm && window.__dshTerm.fit(false)');
        }}
      >
        <WebView
          ref={webRef}
          source={{ html }}
          style={[styles.webView, { backgroundColor: terminalPalette.background }]}
          originWhitelist={['*']}
          keyboardDisplayRequiresUserAction={false}
          hideKeyboardAccessoryView
          overScrollMode="never"
          onMessage={event => {
            try {
              const msg = JSON.parse(event.nativeEvent.data) as {
                type: string;
                data?: string;
                cols?: number;
                rows?: number;
                text?: string;
                source?: 'selection' | 'screen';
                atBottom?: boolean;
                isAlternate?: boolean;
                fontSize?: number;
              };
              if (msg.type === 'ready') {
                setWebReady(true);
              } else if (msg.type === 'input' && msg.data) {
                void sendInput(msg.data);
              } else if (msg.type === 'resize' && msg.cols && msg.rows) {
                latestDimsRef.current = { cols: msg.cols, rows: msg.rows };
                setDims({ cols: msg.cols, rows: msg.rows });
                sendResize(msg.cols, msg.rows);
              } else if (msg.type === 'scroll') {
                setAtBottom(Boolean(msg.atBottom));
                setIsAlternate(Boolean(msg.isAlternate));
              } else if (msg.type === 'fontSize' && typeof msg.fontSize === 'number') {
                setFontSize(msg.fontSize);
              } else if (msg.type === 'selection') {
                if (msg.text) {
                  void Clipboard.setStringAsync(msg.text);
                  showToast(msg.source === 'selection' ? '已复制选中文本' : '已复制当前屏内容');
                } else {
                  showToast('暂无可复制内容');
                }
              }
            } catch {
              // Ignore malformed message.
            }
          }}
        />

        {/* Sticky-Bottom Floating Pill when user scrolls up through scrollback */}
        {!atBottom && !isAlternate && !showEmptyOverlay ? (
          <TouchableOpacity
            accessibilityLabel="回到底部"
            style={[
              styles.scrollBottomPill,
              {
                backgroundColor: theme.surface,
                borderColor: theme.menuBorder,
              },
            ]}
            onPress={() => injectTerm('window.__dshTerm && window.__dshTerm.scrollToBottom()')}
            activeOpacity={0.8}
          >
            <DshIcon name="ChevronDown" size={14} color={theme.accent} />
            <Text style={[styles.scrollBottomText, { color: theme.text }]}>回到底部</Text>
          </TouchableOpacity>
        ) : null}

        {/* Actionable Empty / Bootstrap Failure State */}
        {showEmptyOverlay ? (
          <View style={[styles.emptyOverlay, { backgroundColor: terminalPalette.background }]}>
            <View style={[styles.emptyCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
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
                <TouchableOpacity
                  style={[styles.primaryBtn, { backgroundColor: theme.primary }]}
                  onPress={phase === 'error' ? handleReconnect : () => void handleCreate()}
                  disabled={busyAction}
                  activeOpacity={0.8}
                >
                  <DshIcon name={phase === 'error' ? 'Reload' : 'Plus'} size={15} color="#FFFFFF" />
                  <Text style={styles.primaryBtnText}>
                    {phase === 'error' ? '重新连接' : '新建终端'}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.secondaryBtn, { backgroundColor: theme.surfaceAlt, borderColor: theme.border }]}
                  onPress={onBack}
                  activeOpacity={0.75}
                >
                  <Text style={[styles.secondaryBtnText, { color: theme.text }]}>返回对话</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        ) : null}
      </View>

      {/* Tactile Paged Extra Keys Row (flush with Android IME when keyboard is open) */}
      {!showEmptyOverlay ? (
        <View
          style={[
            styles.extraKeysWrap,
            {
              backgroundColor: theme.surface,
              borderTopColor: theme.divider,
              paddingBottom: keyboardVisible ? 6 : Math.max(insets.bottom, 8),
            },
          ]}
        >
          <View style={styles.extraKeysRow}>
            {EXTRA_KEY_PAGES[keyPage].map(spec => {
              const modState: ModifierMode =
                spec.modifier === 'ctrl'
                  ? ctrlMode
                  : spec.modifier === 'alt'
                    ? altMode
                    : 'off';
              const isArmed = modState !== 'off';
              const isLocked = modState === 'locked';

              return (
                <TouchableOpacity
                  key={spec.id}
                  accessibilityLabel={spec.accessibilityLabel || spec.label}
                  style={[
                    styles.keyCap,
                    {
                      backgroundColor: isArmed ? theme.accent : keyCapBg,
                      borderColor: isLocked ? theme.text : keyCapBorder,
                    },
                  ]}
                  onPress={() => handleExtraKeyPress(spec)}
                  onLongPress={spec.modifier ? () => handleExtraKeyLongPress(spec) : undefined}
                  delayLongPress={260}
                  activeOpacity={0.68}
                >
                  {isLocked ? <View style={styles.lockDot} /> : null}
                  <Text
                    style={[
                      styles.keyCapText,
                      {
                        color: isArmed
                          ? '#FFFFFF'
                          : spec.danger
                            ? theme.danger
                            : theme.text,
                      },
                    ]}
                    numberOfLines={1}
                  >
                    {spec.label}
                  </Text>
                </TouchableOpacity>
              );
            })}

            {/* Page switcher between Core Nav/Modifiers (0) and Shell Symbols (1) */}
            <TouchableOpacity
              accessibilityLabel={keyPage === 0 ? '切换到符号快捷键' : '切换到方向与控制键'}
              style={[
                styles.keyCap,
                styles.pageSwitchCap,
                {
                  backgroundColor: keyPage === 1 ? theme.accentSoft : keyCapBg,
                  borderColor: keyPage === 1 ? theme.accent : keyCapBorder,
                },
              ]}
              onPress={() => {
                Vibration.vibrate(8);
                setKeyPage(prev => (prev === 0 ? 1 : 0));
              }}
              activeOpacity={0.7}
            >
              <Text
                style={[
                  styles.keyCapText,
                  { color: keyPage === 1 ? theme.accent : theme.textSecondary },
                ]}
              >
                {keyPage === 0 ? '#/' : 'Nav'}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      ) : null}

      {/* Non-Modal Overflow Menu */}
      <AnchoredMenu ref={menuRef} actions={menuActions} theme={theme} />

      {/* Floating Toast (above overlays) */}
      {toast ? (
        <View
          pointerEvents="none"
          style={[
            styles.toastBar,
            {
              bottom: keyboardVisible ? 64 : Math.max(insets.bottom, 12) + 64,
              backgroundColor: theme.mode === 'dark' ? '#2A2C33' : '#1F2328',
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
  headerWrap: {
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerRow: {
    height: AIHUB_LAYOUT.topBarHeight + 4,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    gap: 2,
  },
  backHit: {
    width: 42,
    height: 42,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 10,
  },
  headerCenter: {
    flex: 1,
    paddingHorizontal: 4,
  },
  titleLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  headerTitle: {
    fontSize: 15.5,
    fontWeight: '700',
    flexShrink: 1,
  },
  headerSub: {
    fontSize: 11.5,
    marginTop: 1,
    fontVariant: ['tabular-nums'],
  },
  headerAction: {
    width: 36,
    height: 36,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 7,
    gap: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  tabPill: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 6,
    maxWidth: 160,
  },
  tabText: {
    fontSize: 12,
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
    fontSize: 12.5,
    fontWeight: '500',
  },
  bannerActionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    gap: 5,
  },
  bannerActionText: {
    fontSize: 12,
    fontWeight: '600',
  },
  viewportWrap: {
    flex: 1,
    position: 'relative',
  },
  webView: {
    flex: 1,
  },
  scrollBottomPill: {
    position: 'absolute',
    right: 14,
    bottom: 14,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 5,
    elevation: 6,
    shadowColor: '#000',
    shadowOpacity: 0.22,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 3 },
  },
  scrollBottomText: {
    fontSize: 12,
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
    maxWidth: 336,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 22,
    paddingVertical: 26,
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
    fontSize: 16,
    fontWeight: '700',
    textAlign: 'center',
  },
  emptyDetail: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: 'center',
    marginTop: 8,
  },
  emptyActions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 20,
  },
  primaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 11,
    gap: 6,
  },
  primaryBtnText: {
    color: '#FFFFFF',
    fontSize: 13.5,
    fontWeight: '600',
  },
  secondaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 11,
    borderWidth: StyleSheet.hairlineWidth,
  },
  secondaryBtnText: {
    fontSize: 13.5,
    fontWeight: '600',
  },
  extraKeysWrap: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 6,
    paddingHorizontal: 6,
  },
  extraKeysRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  keyCap: {
    flex: 1,
    height: 36,
    borderRadius: 8,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  pageSwitchCap: {
    flex: 1.05,
  },
  keyCapText: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  lockDot: {
    position: 'absolute',
    top: 4,
    right: 4,
    width: 4,
    height: 4,
    borderRadius: 2,
    backgroundColor: '#FFFFFF',
  },
  toastBar: {
    position: 'absolute',
    alignSelf: 'center',
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: 999,
    zIndex: 90,
    elevation: 90,
  },
  toastText: {
    color: '#FFFFFF',
    fontSize: 13,
    fontWeight: '600',
  },
});
