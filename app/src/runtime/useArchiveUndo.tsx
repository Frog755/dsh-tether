import { queueArchive } from '../core/chatPresentation.ts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import type { DshBridgeClient } from '../core/client.ts';
import { getSessionTitle } from '../core/sync.ts';
import type { SessionSummary } from '../core/types.ts';
import type { AppTheme } from '../theme.ts';

type Update = (archived: boolean) => void;
export type ArchiveAction = (session: SessionSummary, pinned: boolean, update?: Update) => void;
interface Undo {
  host: string;
  id: string;
  title: string;
  pinned: boolean;
  expires: number;
  update?: Update;
}

export function useArchiveUndo(
  host: string | undefined,
  client: DshBridgeClient | null,
  refresh: (host: string, id: string, archived: boolean) => void,
  notify: (message: string, tone: 'warning' | 'success') => void,
) {
  const [items, setItems] = useState<Undo[]>([]);
  const busy = useRef(new Set<string>());
  const generation = useRef(0);
  const latestHost = useRef(host);
  latestHost.current = host;

  useEffect(() => {
    generation.current++;
    setItems([]);
  }, [host]);

  useEffect(() => {
    if (!items.length) return;
    const timer = setTimeout(() => {
      setItems(current => current.filter(item => item.expires > Date.now()));
    }, Math.max(0, items[0].expires - Date.now()));
    return () => clearTimeout(timer);
  }, [items]);

  const archive: ArchiveAction = useCallback((session, pinned, update) => {
    if (!host || !client || session.isDraft) return;
    const id = session.sessionId;
    const key = JSON.stringify([host, id]);
    const epoch = generation.current;
    const current = () => latestHost.current === host && generation.current === epoch;
    const perform = async (stop: boolean) => {
      if (!current() || busy.current.has(key)) return;
      busy.current.add(key);
      try {
        // No optimistic deletion: a failed request cannot move a row or unpin it.
        await client.archiveSession(id, stop);
        if (!current()) return;
        const entry = { host, id, title: getSessionTitle(session), pinned, update, expires: Date.now() + 5000 };
        setItems(prev => queueArchive(prev, entry, Date.now()));
        update?.(true);
        refresh(host, id, true);
      } catch (err) {
        if (current()) notify(err instanceof Error ? err.message : '归档失败，请重试', 'warning');
      } finally {
        busy.current.delete(key);
      }
    };
    if (session.running || session.hasPendingInput) {
      Alert.alert('停止并归档？', '撤销归档可以恢复会话，已停止的任务不会自动继续。', [
        { text: '取消', style: 'cancel' },
        { text: '停止并归档', style: 'destructive', onPress: () => void perform(true) },
      ]);
    } else {
      void perform(false);
    }
  }, [client, host, refresh, notify]);

  const undo = useCallback(async (entry: Undo) => {
    const { id, pinned, update } = entry;
    const key = JSON.stringify([host, id]);
    if (!client || host !== entry.host || latestHost.current !== host || busy.current.has(key) ||
        entry.expires <= Date.now()) return;
    busy.current.add(key);
    const epoch = generation.current;
    const current = () => latestHost.current === host && generation.current === epoch;
    setItems(prev => prev.filter(item => item !== entry));
    try {
      await client.unarchiveSession(id);
      if (!current()) return;
      update?.(false);
      refresh(host, id, false);
      if (pinned) {
        try {
          const state = await client.workspaces();
          if (current() && !state.pinnedSessionIds?.includes(id)) {
            await client.pinSession(id);
            if (current()) refresh(host, id, false);
          }
        } catch {
          if (current()) notify('会话已恢复，置顶状态请在会话列表核对', 'warning');
          return;
        }
      }
      if (current()) notify('已撤销归档', 'success');
    } catch {
      if (current()) notify('撤销失败，请在「已归档」中恢复会话', 'warning');
    } finally {
      busy.current.delete(key);
    }
  }, [client, host, refresh, notify]);

  const latest = items[items.length - 1];
  return { archive, undo, latest: latest?.host === host ? latest : undefined };
}

export function UndoNotice({ item, theme, bottom, onUndo }: {
  item: Undo; theme: AppTheme; bottom: number; onUndo: (item: Undo) => void;
}) {
  return (
    <View style={[styles.notice, { bottom, backgroundColor: theme.elevated, borderColor: theme.menuBorder }]}>
      <Text accessibilityLiveRegion="polite" numberOfLines={1} style={[styles.title, { color: theme.text }]}>
        已归档 · {item.title}
      </Text>
      <Pressable accessibilityRole="button" accessibilityLabel={`撤销归档 ${item.title}`}
        onPress={() => onUndo(item)}
        style={({ pressed }) => [styles.undo, pressed && { backgroundColor: theme.accentSoft }]}>
        <Text style={{ color: theme.accent, fontWeight: '700' }}>撤销</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  notice: { position: 'absolute', zIndex: 310, elevation: 64, left: 14, right: 14, minHeight: 52,
    borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, flexDirection: 'row', alignItems: 'center', paddingLeft: 16 },
  title: { flex: 1, fontSize: 14, fontWeight: '500' },
  undo: { minWidth: 72, minHeight: 48, paddingHorizontal: 12, borderRadius: 12, justifyContent: 'center', alignItems: 'center' },
});
