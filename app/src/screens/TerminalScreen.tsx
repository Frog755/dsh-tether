import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { WebView } from 'react-native-webview';
import * as Clipboard from 'expo-clipboard';
import type { DshBridgeClient } from '../core/client.ts';
import type { SessionSummary, TerminalInfo } from '../core/types.ts';
import type { AppTheme } from '../theme.ts';
import { buildTerminalHtml } from '../services/terminalHtml.ts';
import { DshIcon } from '../components/DshIcon.tsx';

interface Props {
  theme: AppTheme;
  session: SessionSummary;
  client: DshBridgeClient;
  onBack: () => void;
}

export function TerminalScreen({ theme, session, client, onBack }: Props) {
  const [terminals, setTerminals] = useState<TerminalInfo[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [attachmentId, setAttachmentId] = useState<string | null>(null);
  const [fontSize, setFontSize] = useState(13);
  const [ctrlArmed, setCtrlArmed] = useState(false);
  const [status, setStatus] = useState('连接中...');
  const [error, setError] = useState('');
  const [webReady, setWebReady] = useState(false);

  const webRef = useRef<WebView>(null);
  const attachmentRef = useRef<string | null>(null);
  attachmentRef.current = attachmentId;

  const html = useMemo(() => buildTerminalHtml(13), []);

  const injectTerm = useCallback((js: string) => {
    webRef.current?.injectJavaScript(`${js}; true;`);
  }, []);

  // Immediately fetch existing terminals on entry; if none is running, auto-create one and connect.
  useEffect(() => {
    let cancelled = false;
    const bootstrapTerminal = async () => {
      setError('');
      setStatus('连接中...');
      try {
        const res = await client.terminals(session.sessionId);
        if (cancelled) return;
        const list = res.items || [];
        const running = list.find(t => t.state === 'running') ?? list[0];
        if (running) {
          setTerminals(list);
          setActiveId(running.id);
          return;
        }
        const created = await client.createTerminal({ sessionId: session.sessionId, cols: 80, rows: 24 });
        if (cancelled) return;
        setTerminals([created.terminal]);
        setActiveId(created.terminal.id);
      } catch (err) {
        if (!cancelled) {
          setStatus('连接失败');
          setError(err instanceof Error ? err.message : '初始化终端失败');
        }
      }
    };
    void bootstrapTerminal();
    return () => {
      cancelled = true;
    };
  }, [client, session.sessionId]);

  useEffect(() => {
    if (!activeId || !webReady) return;
    const abort = new AbortController();
    setStatus('正在附着...');
    setAttachmentId(null);

    void client
      .followTerminal({ sessionId: session.sessionId, terminalId: activeId, signal: abort.signal }, frame => {
        if (frame.type === 'attached') {
          setAttachmentId(frame.attachmentId);
          setStatus('已连接');
        } else if (frame.type === 'snapshot') {
          injectTerm(`window.__dshTerm && window.__dshTerm.reset(${JSON.stringify(frame.screen)})`);
        } else if (frame.type === 'output') {
          injectTerm(`window.__dshTerm && window.__dshTerm.append(${JSON.stringify(frame.data)})`);
        } else if (frame.type === 'state') {
          setTerminals(prev => prev.map(item => (item.id === frame.info.id ? frame.info : item)));
        }
      })
      .catch(() => {
        if (!abort.signal.aborted) setStatus('终端连接已断开');
      });

    return () => {
      abort.abort();
      setAttachmentId(null);
    };
  }, [activeId, client, injectTerm, session.sessionId, webReady]);

  const sendInput = useCallback(
    async (raw: string) => {
      const currentAttachment = attachmentRef.current;
      if (!activeId || !currentAttachment) return;
      let data = raw;
      if (ctrlArmed && raw.length === 1) {
        const code = raw.toUpperCase().charCodeAt(0);
        if (code >= 64 && code <= 95) data = String.fromCharCode(code - 64);
        setCtrlArmed(false);
      }
      try {
        await client.terminalWrite({
          sessionId: session.sessionId,
          terminalId: activeId,
          attachmentId: currentAttachment,
          data,
          typed: true,
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : '输入发送失败');
      }
    },
    [activeId, client, ctrlArmed, session.sessionId],
  );

  const handleCreate = async () => {
    setError('');
    try {
      const res = await client.createTerminal({ sessionId: session.sessionId, cols: 80, rows: 24 });
      setTerminals(prev => [...prev.filter(t => t.id !== res.terminal.id), res.terminal]);
      setActiveId(res.terminal.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : '新建终端失败');
    }
  };

  const handleClose = async () => {
    if (!activeId) return;
    try {
      await client.closeTerminal({ sessionId: session.sessionId, terminalId: activeId });
      const remaining = terminals.filter(t => t.id !== activeId);
      setTerminals(remaining);
      setActiveId(remaining[0]?.id ?? null);
      injectTerm('window.__dshTerm && window.__dshTerm.reset("")');
    } catch (err) {
      setError(err instanceof Error ? err.message : '关闭终端失败');
    }
  };

  const handlePaste = async () => {
    const text = await Clipboard.getStringAsync();
    if (text) await sendInput(text);
  };

  const updateFontSize = (delta: number) => {
    setFontSize(prev => {
      const next = Math.max(10, Math.min(22, prev + delta));
      injectTerm(`window.__dshTerm && window.__dshTerm.setFontSize(${next})`);
      return next;
    });
  };

  return (
    <View style={[styles.container, { backgroundColor: '#0B0E14' }]}>
      <View style={[styles.header, { backgroundColor: theme.surface, borderBottomColor: theme.border }]}>
        <TouchableOpacity style={[styles.hBtn, { flexDirection: 'row', alignItems: 'center', gap: 4 }]} onPress={onBack}>
          <DshIcon name="ArrowLeft" size={18} color={theme.text} />
          <Text style={{ color: theme.text, fontSize: 14, fontWeight: '600' }}>会话</Text>
        </TouchableOpacity>
        <Text style={[styles.hTitle, { color: theme.text }]} numberOfLines={1}>
          终端 · {status}
        </Text>
        <TouchableOpacity style={styles.hBtn} onPress={() => void handleCreate()}>
          <Text style={{ color: theme.accent, fontSize: 13.5, fontWeight: '600' }}>+ 新建</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.tabBar}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          {terminals.map(t => {
            const active = t.id === activeId;
            return (
              <TouchableOpacity
                key={t.id}
                style={[styles.tab, { backgroundColor: active ? '#1F6FEB' : '#161B22' }]}
                onPress={() => setActiveId(t.id)}
              >
                <Text style={{ color: '#fff', fontSize: 12 }}>
                  {t.title || t.id.slice(0, 8)} {t.state !== 'running' ? `(${t.state})` : ''}
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      </View>

      <View style={styles.toolbar}>
        <TouchableOpacity style={styles.toolBtn} onPress={() => injectTerm('window.__dshTerm && window.__dshTerm.getSelection()')}>
          <Text style={styles.toolText}>复制</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.toolBtn} onPress={() => void handlePaste()}>
          <Text style={styles.toolText}>粘贴</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.toolBtn} onPress={() => updateFontSize(-1)}>
          <Text style={styles.toolText}>A-</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.toolBtn} onPress={() => updateFontSize(1)}>
          <Text style={styles.toolText}>A+</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.toolBtn} onPress={() => void handleClose()}>
          <Text style={[styles.toolText, { color: '#ff7b72' }]}>关闭</Text>
        </TouchableOpacity>
        <Text style={{ color: '#6e7681', fontSize: 11, marginLeft: 'auto' }}>{fontSize}px</Text>
      </View>

      {error ? <Text style={{ color: '#ff7b72', fontSize: 12, paddingHorizontal: 10 }}>{error}</Text> : null}

      <WebView
        ref={webRef}
        source={{ html }}
        style={{ flex: 1, backgroundColor: '#0B0E14' }}
        originWhitelist={['*']}
        onMessage={event => {
          try {
            const msg = JSON.parse(event.nativeEvent.data) as {
              type: string;
              data?: string;
              cols?: number;
              rows?: number;
              text?: string;
            };
            if (msg.type === 'ready') setWebReady(true);
            else if (msg.type === 'input' && msg.data) void sendInput(msg.data);
            else if (msg.type === 'resize' && msg.cols && msg.rows && activeId && attachmentRef.current) {
              void client.terminalResize({
                sessionId: session.sessionId,
                terminalId: activeId,
                attachmentId: attachmentRef.current,
                cols: msg.cols,
                rows: msg.rows,
              }).catch(() => {});
            } else if (msg.type === 'selection' && msg.text) {
              void Clipboard.setStringAsync(msg.text);
            }
          } catch {
            // Ignore malformed message.
          }
        }}
      />

      <View style={styles.extraKeys}>
        <TouchableOpacity style={styles.keyBtn} onPress={() => void sendInput('\x1b')}>
          <Text style={styles.keyText}>ESC</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.keyBtn} onPress={() => void sendInput('\t')}>
          <Text style={styles.keyText}>TAB</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.keyBtn, ctrlArmed && { backgroundColor: '#1F6FEB' }]}
          onPress={() => setCtrlArmed(prev => !prev)}
        >
          <Text style={styles.keyText}>CTRL</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.keyBtn} onPress={() => void sendInput('\x03')}>
          <Text style={styles.keyText}>^C</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.keyBtn} onPress={() => void sendInput('\x04')}>
          <Text style={styles.keyText}>^D</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.keyBtn} onPress={() => void sendInput('\x1b[A')}>
          <Text style={styles.keyText}>↑</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.keyBtn} onPress={() => void sendInput('\x1b[B')}>
          <Text style={styles.keyText}>↓</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.keyBtn} onPress={() => void sendInput('\x1b[D')}>
          <Text style={styles.keyText}>←</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.keyBtn} onPress={() => void sendInput('\x1b[C')}>
          <Text style={styles.keyText}>→</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 10, paddingVertical: 10, borderBottomWidth: 1 },
  hBtn: { paddingHorizontal: 8, paddingVertical: 4 },
  hTitle: { flex: 1, fontSize: 14, fontWeight: '600', textAlign: 'center' },
  tabBar: { backgroundColor: '#0E1117', paddingHorizontal: 8, paddingVertical: 6 },
  tab: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: 6, marginRight: 6 },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#161B22',
    paddingHorizontal: 8,
    paddingVertical: 6,
    gap: 8,
  },
  toolBtn: { paddingHorizontal: 8, paddingVertical: 4, borderRadius: 5, backgroundColor: '#21262D' },
  toolText: { color: '#e6edf3', fontSize: 12 },
  extraKeys: {
    flexDirection: 'row',
    backgroundColor: '#161B22',
    paddingHorizontal: 6,
    paddingVertical: 6,
    gap: 4,
    justifyContent: 'space-between',
  },
  keyBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 6,
    backgroundColor: '#21262D',
    alignItems: 'center',
  },
  keyText: { color: '#e6edf3', fontSize: 11, fontWeight: '600' },
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.65)', justifyContent: 'center', padding: 20 },
  modalCard: { borderWidth: 1, borderRadius: 12, padding: 18 },
});
