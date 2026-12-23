import React, { useMemo, useState } from 'react';
import {
  FlatList,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { formatRelativeTime } from '../core/sync.ts';
import type { BookmarkItem } from '../core/types.ts';
import type { AppTheme } from '../theme.ts';
import { MarkdownText } from '../components/MarkdownText.tsx';

interface Props {
  theme: AppTheme;
  bookmarks: BookmarkItem[];
  onRemove: (id: string) => void;
  onOpenSession: (instanceId: string, sessionId: string) => void;
  onBack: () => void;
}

export function BookmarksScreen({ theme, bookmarks, onRemove, onOpenSession, onBack }: Props) {
  const [query, setQuery] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return bookmarks;
    return bookmarks.filter(b => `${b.sessionTitle} ${b.text}`.toLowerCase().includes(q));
  }, [bookmarks, query]);

  return (
    <View style={[styles.container, { backgroundColor: theme.bg }]}>
      <View style={[styles.header, { backgroundColor: theme.surface, borderBottomColor: theme.divider }]}>
        <TouchableOpacity onPress={onBack} style={{ paddingRight: 12 }}>
          <Text style={{ color: theme.accent, fontSize: 16, fontWeight: '600' }}>‹ 返回</Text>
        </TouchableOpacity>
        <Text style={[styles.title, { color: theme.text }]}>收藏 ({bookmarks.length})</Text>
      </View>

      <View style={styles.searchWrap}>
        <TextInput
          style={[styles.searchInput, { backgroundColor: theme.surface, borderColor: theme.border, color: theme.text }]}
          value={query}
          onChangeText={setQuery}
          placeholder="搜索已收藏的回复..."
          placeholderTextColor={theme.textMuted}
        />
      </View>

      <FlatList
        data={filtered}
        keyExtractor={item => item.id}
        contentContainerStyle={{ paddingHorizontal: 14, paddingBottom: 32, gap: 10 }}
        ListEmptyComponent={
          <View style={styles.empty}>
            <Text style={{ color: theme.textMuted, fontSize: 14 }}>
              暂无收藏。在对话中长按 AI 回复即可收藏。
            </Text>
          </View>
        }
        renderItem={({ item }) => (
          <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
            <View style={styles.cardHeader}>
              <TouchableOpacity
                style={{ flex: 1 }}
                onPress={() => onOpenSession(item.instanceId, item.sessionId)}
              >
                <Text style={{ color: theme.accent, fontSize: 13, fontWeight: '700' }} numberOfLines={1}>
                  {item.sessionTitle} ›
                </Text>
              </TouchableOpacity>
              <Text style={{ color: theme.textMuted, fontSize: 11 }}>{formatRelativeTime(item.createdAt)}</Text>
            </View>
            <View style={{ maxHeight: 220, overflow: 'hidden', marginTop: 6 }}>
              <MarkdownText text={item.text} theme={theme} fontSize={14} />
            </View>
            <View style={[styles.cardFooter, { borderTopColor: theme.divider }]}>
              <TouchableOpacity
                onPress={() => {
                  void Clipboard.setStringAsync(item.text);
                  setCopiedId(item.id);
                  setTimeout(() => setCopiedId(prev => (prev === item.id ? null : prev)), 1500);
                }}
              >
                <Text style={{ color: copiedId === item.id ? theme.success : theme.accent, fontSize: 12.5, fontWeight: '600' }}>
                  {copiedId === item.id ? '已复制' : '复制全文'}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={() => onRemove(item.id)}>
                <Text style={{ color: theme.danger, fontSize: 12.5 }}>删除</Text>
              </TouchableOpacity>
            </View>
          </View>
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: { fontSize: 17, fontWeight: '700' },
  searchWrap: { padding: 12 },
  searchInput: { borderWidth: 1, borderRadius: 11, paddingHorizontal: 12, paddingVertical: 9, fontSize: 14 },
  empty: { padding: 40, alignItems: 'center' },
  card: { borderWidth: 1, borderRadius: 14, padding: 12 },
  cardHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  cardFooter: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 16,
    marginTop: 10,
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
